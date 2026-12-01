#!/usr/bin/env node
// 在 Node 里用“浏览器解码出来的像素”（eval-browser.mjs --dump-pixels 目录）跑识别，隔离“解码差异”与“OCR 差异”。
// 用法（在 pindou-hub 目录）：node scripts/eval-pixels.mjs <rgba目录> [--only 关键字] [--out 结果.json] [--truth 路径] [--enhance auto|off|force] [--steps]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findTruth, loadTruth, score } from "./eval-recognition.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const dir = resolve(args[0]);
const only = opt("--only");
const sumOf = (c) => Object.values(c ?? {}).reduce((a, b) => a + b, 0);
// 默认每张图一个子进程（tesseract wasm 偶尔直接崩进程）；--child 是子进程
if (!args.includes("--child")) {
  const all = [];
  for (const f of readdirSync(dir).sort()) {
    const m = /^(.*)\.(\d+)x(\d+)\.rgba$/.exec(f);
    if (!m) continue;
    const name = m[1].replaceAll("__", "/");
    if (only && !name.includes(only)) continue;
    const tmp = join(tmpdir(), `pd-eval-pixels-one-${process.pid}.json`);
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), dir, "--child", "--exact", name, "--out", tmp, ...(opt("--enhance") ? ["--enhance", opt("--enhance")] : []), ...(args.includes("--no-retry") ? ["--no-retry"] : [])], { encoding: "utf8", timeout: 180000 });
    let one = null;
    try { one = JSON.parse(readFileSync(tmp, "utf8"))[0]; } catch { one = { name, file: name, method: "error", error: "子进程失败 " + r.status, ms: 0, metrics: {} }; }
    all.push(one);
    console.log(`${one.name} ${one.cols}x${one.rows} total ${one.total} ${one.method} absErr ${one.metrics?.absErr ?? "-"} ${one.ms}ms${one.error ? " ERROR " + one.error : ""}`);
  }
  writeFileSync(opt("--out") ?? join(tmpdir(), "pd-eval-pixels.json"), JSON.stringify(all, null, 1));
  const t = all.filter((r) => r.metrics?.absErr != null);
  console.log(`absErr sum (truth ${t.length}) = ${t.reduce((a, r) => a + r.metrics.absErr, 0)}`);
  process.exit(0);
}
const exact = opt("--exact");
const url = (p) => new URL(`file:///${p.replaceAll("\\", "/").replace(/^\//, "")}`).href;
const { createServer } = await import(url(join(HUB, "node_modules/vite/dist/node/index.js")));
const server = await createServer({ configFile: join(HUB, "web/vite.config.ts"), root: join(HUB, "web"), appType: "custom", logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
const ld = (p) => server.ssrLoadModule(p);
const [assistant, ocr, fx, legend] = await Promise.all([ld("/src/lib/recognize/assistant.ts"), ld("/src/lib/recognize/ocr.ts"), ld("/src/test/fixtures.ts"), ld("/src/lib/recognize/legend.ts")]);
const mods = { normalizeCode: legend.normalizeCode };
ocr.setOcrBackend(fx.createNodeOcrBackend());
const truth = loadTruth(opt("--truth") ?? join(HUB, "web/src/test/chart-truth.json"));
const results = [];
for (const f of readdirSync(dir).sort()) {
  const m = /^(.*)\.(\d+)x(\d+)\.rgba$/.exec(f);
  if (!m) continue;
  const name = m[1].replaceAll("__", "/");
  if (exact ? name !== exact : only && !name.includes(only)) continue;
  const w = Number(m[2]); const h = Number(m[3]);
  const buf = readFileSync(join(dir, f));
  const src = { width: w, height: h, data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.length) };
  const t0 = performance.now();
  const rec = { name, file: name };
  try {
    const res = await assistant.analyzePattern(src, { ocr: true, enhance: opt("--enhance") ?? "auto", dropWhiteRing: true, retry: !args.includes("--no-retry") });
    const wr = res.whiteRing;
    rec.counts = wr?.applied ? Object.fromEntries(Object.entries(res.counts).map(([k, v]) => [k, v + (wr.countsDelta[k] ?? 0)]).concat(Object.entries(wr.countsDelta).filter(([k]) => !(k in res.counts)))) : res.counts;
    rec.total = sumOf(rec.counts); rec.cols = res.grid?.grid.cols ?? null; rec.rows = res.grid?.grid.rows ?? null;
    rec.isChart = res.isChart; rec.method = res.method; rec.legendCounts = res.legend?.counts ?? null; rec.statedTotal = res.legend?.statedTotal ?? null;
    rec.steps = res.steps.map((s) => `${s.status} ${s.label}: ${s.detail}`);
    rec.cellNames = res.cellCodeStats?.names ?? null;
    rec.consistency = res.consistency ?? null;
    rec.header = res.header ?? null; rec.legendTotal = res.legend ? sumOf(res.legend.counts) : null; rec.cellStats = res.cellCodeStats ? `${res.cellCodeStats.read}/${res.cellCodeStats.clusters}` : null; rec.ring = wr ? { gridScore: res.grid?.grid.score ?? 0 } : null;
  } catch (e) { rec.error = String(e?.message ?? e); rec.method = "error"; }
  rec.ms = Math.round(performance.now() - t0);
  rec.truth = findTruth(truth, name); rec.metrics = score(mods, rec, rec.truth);
  results.push(rec);
  console.log(`${name} ${rec.cols}x${rec.rows} total ${rec.total} ${rec.method} absErr ${rec.metrics.absErr ?? "-"} ${rec.ms}ms`);
  if (args.includes("--steps")) console.log(rec.steps?.map((s) => "   " + s).join("\n"));
}
writeFileSync(opt("--out") ?? join(tmpdir(), "pd-eval-pixels.json"), JSON.stringify(results, null, 1));
const t = results.filter((r) => r.metrics.absErr != null);
console.log(`absErr sum (truth ${t.length}) = ${t.reduce((a, r) => a + r.metrics.absErr, 0)}`);
await ocr.terminateOcr?.(); await server.close(); process.exit(0);
