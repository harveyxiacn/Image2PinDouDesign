#!/usr/bin/env node
// 识别评测（真实浏览器版）：同一批图纸，经真实 Edge（headless + CDP）里的真实界面（#/add?mode=recognize 选文件）识别，
// 取回结果对象，输出与 eval-recognition.mjs 同形状的 JSON，指标用同一份 score()。
// 取结果方式：从界面里“重新识别”按钮的 React fiber 向上找到 RecognizePanel 的 AnalyzeResult state（不改 web/src）；
//   若页面提供 window.__pdLastAnalysis（见交接说明的可选钩子）则优先用它。
// 用法（在 pindou-hub 目录）：
//   node scripts/eval-browser.mjs [目录] [--only 关键字] [--truth 路径] [--out 路径] [--resume] [--retry-errors]
//        [--timeout 毫秒(默认 240000)] [--dist 构建目录] [--profile-dir 目录] [--kit omit|套装ID]
//   指定 --kit 时先用 eval-browser-build.mjs 构建临时评测页面。
//   node scripts/eval-browser.mjs --compare nodeEval.json browserEval.json [--top 10]
// 临时 Hub（独立端口 + 临时数据目录）和独立配置的 Edge（独立 CDP 端口）都由本脚本启动，只停自己启动的。
import { spawn } from "node:child_process";
import net from "node:net";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findTruth, loadTruth, score, summarize, walk } from "./eval-recognition.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "..");
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("用法（在 pindou-hub 目录）：\n  node scripts/eval-browser.mjs [目录] [--only 关键字] [--truth 路径] [--out 路径] [--resume] [--retry-errors] [--timeout 毫秒] [--dist 构建目录] [--profile-dir 目录] [--hd off] [--ocr 语言|缩放] [--kit omit|套装ID]\n  node scripts/eval-browser.mjs --compare nodeEval.json browserEval.json [--top 10]\n  --kit 需要用 eval-browser-build.mjs 构建的页面。omit 会省略识别选项中的 kitId。\n  --ocr 例：\"eng|1\" / \"eng+chi_sim|auto\"（写 localStorage pindou.ocrCfg，调试 OCR 配置）");
  process.exit(0);
}
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const sumOf = (c) => Object.values(c ?? {}).reduce((a, b) => a + b, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 与 web/src/lib/recognize/legend.ts 的 normalizeCode 相同（TS 源码在 Node 里不能直接 import）
const mods = { normalizeCode: (code) => { const m = /^(ZG|[A-Z]{1,2})0*(\d+)$/i.exec(String(code).trim()); return m ? `${m[1].toUpperCase()}${Number(m[2])}` : String(code).trim().toUpperCase(); } };

// ------------------------------------------------------------------ compare
function compare(aPath, bPath, top) {
  const A = JSON.parse(readFileSync(aPath, "utf8")); const B = JSON.parse(readFileSync(bPath, "utf8"));
  const bm = new Map(B.map((r) => [r.name, r]));
  const rows = []; let differ = 0; let absA = 0; let absB = 0; let nTruth = 0; const worse = [];
  const cut = (s, n = 150) => (s.length > n ? s.slice(0, n) + "…" : s);
  for (const a of A) {
    const b = bm.get(a.name);
    if (!b) { console.log(`- ${a.name}: 只在 Node 结果里`); continue; }
    const d = [];
    if (b.error) d.push(`浏览器失败: ${b.error}`);
    else {
      if ((a.total ?? null) !== (b.total ?? null)) d.push(`总数 ${a.total}→${b.total}`);
      if (a.method !== b.method) d.push(`方法 ${a.method}→${b.method}`);
      if ((a.cols !== b.cols) || (a.rows !== b.rows)) d.push(`尺寸 ${a.cols}x${a.rows}→${b.cols}x${b.rows}`);
      if (a.isChart !== b.isChart) d.push(`isChart ${a.isChart}→${b.isChart}`);
      const ca = a.counts ?? {}; const cb = b.counts ?? {};
      const diffCodes = [...new Set([...Object.keys(ca), ...Object.keys(cb)])].filter((k) => (ca[k] ?? 0) !== (cb[k] ?? 0));
      if (diffCodes.length) d.push(`${diffCodes.length} 个色号用量不同: ` + diffCodes.slice(0, 8).map((k) => `${k} ${ca[k] ?? 0}→${cb[k] ?? 0}`).join(", ") + (diffCodes.length > 8 ? " …" : ""));
      const la = a.legendCounts ?? {}; const lb = b.legendCounts ?? {};
      const na = Object.keys(la).length; const nb = Object.keys(lb).length;
      const ld = [...new Set([...Object.keys(la), ...Object.keys(lb)])].filter((k) => (la[k] ?? 0) !== (lb[k] ?? 0));
      if (ld.length) d.push(`图例读到 ${na}→${nb} 项，${ld.length} 项不同: ` + ld.slice(0, 6).map((k) => `${k} ${la[k] ?? "-"}→${lb[k] ?? "-"}`).join(", "));
      if ((a.statedTotal ?? null) !== (b.statedTotal ?? null)) d.push(`标注总数 ${a.statedTotal}→${b.statedTotal}`);
    }
    if (d.length) differ++;
    const ea = a.metrics?.absErr; const eb = b.metrics?.absErr;
    if (ea != null && eb != null) { nTruth++; absA += ea; absB += eb; if (eb > ea) worse.push({ a, b, ea, eb }); }
    else if (a.truth && b.error) { nTruth++; }
    if (d.length) rows.push(`- ${a.name}${ea != null && eb != null ? `  [absErr ${ea}→${eb}]` : ""}\n    ` + d.join("\n    "));
  }
  console.log(rows.join("\n") || "（没有差异）");
  console.log(`\n汇总：${A.length} 张，有差异 ${differ} 张；有 truth 且两边都有结果 ${nTruth} 张，absErr 合计 Node ${absA} / 浏览器 ${absB}；浏览器更差 ${worse.length} 张；浏览器失败 ${B.filter((r) => r.error).length} 张。`);
  worse.sort((x, y) => (y.eb - y.ea) - (x.eb - x.ea));
  console.log(`\n浏览器比 Node 更差的前 ${top} 张（步骤差异）：`);
  for (const w of worse.slice(0, top)) {
    const sa = new Set(w.a.steps ?? []); const sb = new Set(w.b.steps ?? []);
    console.log(`* ${w.a.name}  absErr ${w.ea}→${w.eb}  总数 ${w.a.total}→${w.b.total}  真值 ${w.a.truth?.statedTotal ?? w.a.truth?.legendSum ?? "?"}`);
    for (const s of (w.b.steps ?? []).filter((s) => !sa.has(s)).slice(0, 4)) console.log("    浏览器: " + cut(s));
    for (const s of (w.a.steps ?? []).filter((s) => !sb.has(s)).slice(0, 4)) console.log("    Node:   " + cut(s));
  }
}
if (args.includes("--compare")) {
  const i = args.indexOf("--compare");
  compare(args[i + 1], args[i + 2], Number(opt("--top") ?? 10));
  process.exit(0);
}

// ------------------------------------------------------------------ infra
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); s.on("error", rej); });
const dir = resolve(args.find((a, i) => !a.startsWith("--") && !["--only", "--truth", "--out", "--timeout", "--dist", "--profile-dir", "--top", "--hd", "--ocr", "--dump-pixels", "--kit"].includes(args[i - 1])) ?? join(HUB, "拼豆图"));
const truthPath = opt("--truth") ?? join(HUB, "web/src/test/chart-truth.json");
const truth = loadTruth(truthPath);
const outPath = opt("--out") ?? join(tmpdir(), "pindou-eval-browser.json");
const only = opt("--only");
const ocrCfgArg = opt("--ocr");
const kitArg = opt("--kit"); // omit | mard-221 | mard-24, requires eval-browser-build.mjs
const hdMode = opt("--hd"); // off：写 localStorage pindou.hdMode=off（界面“高清化：关”）
const dumpDir = opt("--dump-pixels"); // 把浏览器解码出来的像素（与界面同一路径：缩到长边 2400）存成 .rgba，供 eval-pixels.mjs 在 Node 里复现
const perChartMs = Number(opt("--timeout") ?? 240000);
const distDir = resolve(opt("--dist") ?? join(HUB, "dist"));
const workDir = resolve(opt("--profile-dir") ?? join(tmpdir(), `pd-eval-browser-work-${process.pid}`));
const browserPath = process.env.BROWSER_PATH ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

let hubChild = null; let browser = null; let ws = null; let seq = 0; let cdpPort = 0; const pending = new Map();

async function startHub() {
  const port = await freePort();
  const data = join(workDir, "hub-data"); rmSync(data, { recursive: true, force: true }); mkdirSync(data, { recursive: true });
  hubChild = spawn(process.execPath, [join(HUB, "server/hub.mjs"), "--port", String(port), "--host", "127.0.0.1", "--data", data, "--dist", distDir], { stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1000) })).ok) return `http://127.0.0.1:${port}/`; } catch { /* starting */ }
    await sleep(150);
  }
  throw new Error("hub did not start");
}
function send(method, params = {}, timeoutMs = 60000) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => {
    const t = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout ${method}`)); }, timeoutMs);
    pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
  });
}
async function startBrowser() {
  cdpPort = await freePort();
  const profile = join(workDir, `profile-${Date.now()}`); rmSync(profile, { recursive: true, force: true });
  browser = spawn(browserPath, ["--headless=new", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--disable-extensions", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      wsUrl = list.find((t) => t.type === "page" && t.url === "about:blank")?.webSocketDebuggerUrl;
    } catch { /* starting */ }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) throw new Error("browser CDP not reachable");
  ws = new WebSocket(wsUrl);
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); const p = pending.get(msg.id); if (!p) return; pending.delete(msg.id); msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result); };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
  await send("Page.enable"); await send("Runtime.enable"); await send("DOM.enable");
  if (kitArg) await send("Page.addScriptToEvaluateOnNewDocument", { source: `if (location.hostname === '127.0.0.1') window.__phEvalKit = ${JSON.stringify(kitArg)};` });
  await send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
}
async function stopBrowser() {
  if (ws) { try { await send("Browser.close", {}, 5000); } catch { /* closing */ } try { ws.close(); } catch { /* */ } ws = null; }
  if (browser) { const b = browser; browser = null; await Promise.race([new Promise((r) => b.once("exit", r)), sleep(4000)]); try { b.kill(); } catch { /* gone */ } }
  pending.clear();
}
async function stopAll() {
  await stopBrowser();
  if (hubChild) { try { hubChild.kill(); } catch { /* gone */ } hubChild = null; }
}
async function ev(expression, timeoutMs = 30000) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}

// 页面内：取出 RecognizePanel 的 AnalyzeResult，抽取评测需要的字段（不含矩阵等大对象）
const EXTRACT = `(() => {
  const find = () => {
    if (window.__pdLastAnalysis) return window.__pdLastAnalysis;
    const el = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '重新识别') ?? document.querySelector('.pt-notchart');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key ? el[key] : null;
    while (f) {
      let h = f.memoizedState; let n = 0;
      while (h && typeof h === 'object' && n < 100) {
        const v = h.memoizedState;
        if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.steps) && 'method' in v && 'counts' in v) return v;
        h = h.next; n++;
      }
      f = f.return;
    }
    return null;
  };
  const res = find();
  if (!res) return null;
  const wr = res.whiteRing;
  const cl = res.grid?.clusters ?? [];
  return {
    cols: res.grid?.grid?.cols ?? null, rows: res.grid?.grid?.rows ?? null, kit: res.kit ?? null,
    isChart: res.isChart, notChartReason: res.notChartReason, header: res.header ?? null, method: res.method, confidence: res.confidence,
    counts: res.counts,
    wr: wr ? { applied: wr.applied, total: wr.total, removed: wr.removed, countsDelta: wr.countsDelta, darkShareBefore: wr.darkShareBefore, darkShareAfter: wr.darkShareAfter } : null,
    gridScore: res.grid?.grid?.score ?? 0, flatFrac: res.grid?.flatFrac ?? 0,
    legendCounts: res.legend?.counts ?? null, statedTotal: res.legend?.statedTotal ?? null,
    paletteWarning: res.paletteWarning ?? null, cellCodesRead: res.cellCodesRead ?? null,
    cellNames: res.cellCodeStats?.names ?? null,
    cellStats: res.cellCodeStats ? res.cellCodeStats.read + '/' + res.cellCodeStats.clusters + ' glyph' + (res.cellCodeStats.glyph ?? '-') + ' merged' + (res.cellCodeStats.merged ?? '-') : null,
    clusterCount: res.grid?.clusters?.length ?? null,
    bgCode: cl.filter((c) => c.cells.length && c.cells.some((i) => res.grid.backgroundMask?.[i])).map((c) => c.colorCode + '/' + c.code + ':' + c.cells.filter((i) => res.grid.backgroundMask[i]).length).join(' '),
    bgInk: res.grid?.backgroundInkFrac ?? null, bgCells: res.grid?.backgroundCells ?? null, bgAssigned: res.grid?.backgroundAssigned ?? null,
    legendPalette: res.legend?.palette?.map((p) => p.code).join(',') ?? null,
    checks: res.checks ? res.checks.filter((c) => c.status === 'ok').length + '/' + res.checks.filter((c) => c.legend !== null).length : null,
    enhance: res.enhance ? res.enhance.method + ' x' + Number(res.enhance.scale.toFixed(2)) + ' ' + res.enhance.level : null,
    steps: res.steps.map((s) => s.status + ' ' + s.label + ': ' + s.detail),
    viaHook: !!window.__pdLastAnalysis
  };
})()`;

function build(raw, ms, rel) {
  const rec = { name: rel, file: rel, ms, via: raw.viaHook ? "hook" : "fiber" };
  const wr = raw.wr;
  rec.cols = raw.cols; rec.rows = raw.rows; rec.isChart = raw.isChart; rec.notChartReason = raw.notChartReason; rec.header = raw.header; rec.method = raw.method; rec.confidence = raw.confidence;
  rec.kit = raw.kit;
  // 与 Node 评测同一口径：counts/total 是“带圈”，去圈后的数字放 rec.ring
  rec.counts = wr?.applied ? Object.fromEntries(Object.entries(raw.counts).map(([k, v]) => [k, v + (wr.countsDelta[k] ?? 0)]).concat(Object.entries(wr.countsDelta).filter(([k]) => !(k in raw.counts)))) : raw.counts;
  rec.total = sumOf(rec.counts);
  rec.ring = wr ? { applied: wr.applied, total: wr.total, removed: wr.removed, darkBefore: Number(wr.darkShareBefore.toFixed(3)), darkAfter: Number(wr.darkShareAfter.toFixed(3)), totalAfter: sumOf(raw.counts), h2After: raw.counts.H2 ?? 0, gridScore: Number(raw.gridScore.toFixed(2)), flatFrac: Number(raw.flatFrac.toFixed(2)) } : null;
  rec.legendTotal = raw.legendCounts ? sumOf(raw.legendCounts) : null;
  for (const k of ["statedTotal", "paletteWarning", "cellCodesRead", "cellNames", "cellStats", "clusterCount", "legendCounts", "bgCode", "bgInk", "legendPalette", "bgCells", "bgAssigned", "checks", "enhance", "steps"]) rec[k] = raw[k];
  rec.sizeCheck = null; // checkSize 在 TS 源码里，此处不重算
  return rec;
}

async function runOne(url, file, rel) {
  await send("Page.navigate", { url: "about:blank" }); await sleep(150);
  if (hdMode || ocrCfgArg) {
    await send("Page.navigate", { url }); await sleep(600);
    if (hdMode) await ev(`localStorage.setItem("pindou.hdMode", ${JSON.stringify(hdMode)})`).catch(() => {});
    if (ocrCfgArg) await ev(`localStorage.setItem("pindou.ocrCfg", ${JSON.stringify(ocrCfgArg)})`).catch(() => {});
  }
  await send("Page.navigate", { url: url + "#/add?mode=recognize" });
  const t0 = Date.now();
  const end = t0 + perChartMs;
  // 等文件输入框
  for (;;) { if (await ev(`!!document.querySelector('input[type="file"]')`).catch(() => false)) break; if (Date.now() > end) throw new Error("timeout: 找不到文件输入框"); await sleep(250); }
  const doc = await send("DOM.getDocument", { depth: -1, pierce: true });
  const q = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: 'input[type="file"]' });
  if (!q.nodeId) throw new Error("file input not found");
  const tSet = Date.now();
  await send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: [file] });
  if (dumpDir) {
    mkdirSync(dumpDir, { recursive: true });
    const d = await ev(`(async () => { const bin = atob(${JSON.stringify(readFileSync(file).toString("base64"))}); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); const bm = await createImageBitmap(new Blob([u8])); const sc = Math.min(1, 2400 / Math.max(bm.width, bm.height)); const w = Math.round(bm.width * sc), h = Math.round(bm.height * sc); const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(bm, 0, 0, w, h); const data = x.getImageData(0, 0, w, h).data; let s = ''; for (let i = 0; i < data.length; i += 32768) s += String.fromCharCode.apply(null, data.subarray(i, i + 32768)); return { w, h, b64: btoa(s) }; })()`, 60000);
    writeFileSync(join(dumpDir, `${rel.replaceAll("/", "__")}.${d.w}x${d.h}.rgba`), Buffer.from(d.b64, "base64"));
  }
  if (dumpDir && args.includes("--dump-only")) return { name: rel, file: rel, ms: 0, method: "dump-only", confidence: 0, counts: {}, total: 0 };
  let raw = null; let lastErr = "";
  while (Date.now() < end) {
    await sleep(400);
    try {
      raw = await ev(EXTRACT, 20000);
      if (raw) {
        const idle = await ev(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === '重新识别' && !b.disabled) || !!document.querySelector('.pt-notchart')`);
        if (idle) break;
        raw = null;
      }
      lastErr = await ev(`(document.querySelector('[role=alert]')?.innerText ?? '').slice(0, 200)`);
      if (lastErr && /失败|错误|无法/.test(lastErr)) throw new Error("页面报错: " + lastErr);
    } catch (e) { if (String(e.message).startsWith("页面报错")) throw e; if (String(e.message).includes("CDP timeout")) throw e; }
  }
  if (!raw) throw new Error(`timeout ${Math.round(perChartMs / 1000)}s 未得到结果`);
  return build(raw, Date.now() - tSet, rel);
}

// ------------------------------------------------------------------ main
if (!existsSync(join(distDir, "index.html"))) { console.error(`缺少构建产物 ${distDir}（先构建；run-eval-browser.ps1 会做）`); process.exit(2); }
mkdirSync(workDir, { recursive: true });
let results = [];
if (args.includes("--resume") && existsSync(outPath)) {
  try { results = JSON.parse(readFileSync(outPath, "utf8")); } catch { results = []; }
  if (args.includes("--retry-errors")) results = results.filter((r) => !r.error);
  console.log(`续跑：已有 ${results.length} 张`);
}
const have = new Set(results.map((r) => r.name));
const files = walk(dir).map((f) => ({ f, rel: relative(dir, f).replaceAll("\\", "/") })).filter((x) => !only || x.rel.includes(only));
console.log(`目录 ${dir}；truth ${truth ? truthPath : "（无）"}；${files.length} 张`);
process.on("SIGINT", async () => { await stopAll(); process.exit(130); });
try {
  const url = await startHub();
  await startBrowser();
  console.log(`hub ${url}  cdp ${cdpPort}`);
  let n = 0;
  for (const { f, rel } of files) {
    n++;
    if (have.has(rel)) continue;
    let rec;
    try { rec = await runOne(url, f, rel); }
    catch (e) {
      rec = { name: rel, file: rel, ms: perChartMs, method: "error", confidence: 0, error: String(e?.message ?? e) };
      if (/CDP|ws error|not reachable/.test(rec.error)) { await stopBrowser(); try { await startBrowser(); } catch (e2) { console.log("浏览器重启失败: " + e2.message); } }
    }
    rec.truth = findTruth(truth, rel);
    rec.metrics = score(mods, rec, rec.truth);
    results = results.filter((r) => r.name !== rel); results.push(rec);
    results.sort((a, b) => a.name.localeCompare(b.name));
    writeFileSync(outPath, JSON.stringify(results, null, 1));
    console.log(`  [${n}/${files.length}] ${rel}  ${rec.ms} ms  ${rec.method}${rec.error ? "  ERROR " + rec.error : ""}${rec.metrics?.absErr != null ? `  absErr ${rec.metrics.absErr}` : ""}`);
  }
  console.log("\n" + summarize(results, mods));
  console.log(`\n结果已写入 ${outPath}`);
} finally {
  await stopAll();
  try { rmSync(workDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
}
process.exit(0);
