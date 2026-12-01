#!/usr/bin/env node
// 将拼豆仓图库（data/hub.db）中所有识别类图纸（kind === "recognized" 且有原图 blob）
// 按最新识别引擎（含自动背景水印过滤、白圈处理、高清化、OCR）全部重新识别一次，
// 并保留用户全部元数据（名称、状态、份数、标签、备注、完工记录、拼装进度等），
// 通过 store.applyChanges 推进 seq 游标，使浏览器和手机端下次同步自动拉取最新结果。
import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { openStore } from "../server/store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "..");
const DATA_DIR = resolve(process.env.PINDOU_DATA ?? join(HUB, "data"));
const BLOB_DIR = join(DATA_DIR, "blobs");
const PER_IMAGE_TIMEOUT_MS = 45_000;

const require = createRequire(import.meta.url);
const jpeg = require("jpeg-js");

function decodeImageBuffer(buf, decodePng) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return decodePng(buf);
  const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
  return {
    width: j.width,
    height: j.height,
    data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.length)
  };
}

function sumCounts(counts) {
  let s = 0;
  for (const v of Object.values(counts ?? {})) s += Number(v) || 0;
  return s;
}

async function loadViaVite() {
  const { createServer } = await import(pathToFileURL(join(HUB, "node_modules/vite/dist/node/index.js")).href);
  const server = await createServer({
    configFile: join(HUB, "web/vite.config.ts"),
    root: join(HUB, "web"),
    appType: "custom",
    logLevel: "error",
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { dedupe: ["react", "tesseract.js", "jpeg-js", "@capacitor/core"] }
  });
  const ld = (p) => server.ssrLoadModule(p);
  const [assistant, ocr, fx, batch, matrixMod] = await Promise.all([
    ld("/src/lib/recognize/assistant.ts"),
    ld("/src/lib/recognize/ocr.ts"),
    ld("/src/test/fixtures.ts"),
    ld("/src/lib/batch.ts"),
    ld("/src/lib/matrix.ts")
  ]);
  return {
    server,
    mods: {
      analyzePattern: assistant.analyzePattern,
      setOcrBackend: ocr.setOcrBackend,
      terminateOcr: ocr.terminateOcr,
      decodePng: fx.decodePng,
      downscaleArea: fx.downscaleArea,
      createNodeOcrBackend: fx.createNodeOcrBackend,
      reviewReasonsFor: batch.reviewReasonsFor,
      encodeMatrix: matrixMod.encodeMatrix
    }
  };
}

async function runSingle(blobPath, useOcr, outPath) {
  const { server, mods } = await loadViaVite();
  let backend = null;
  try {
    if (useOcr) {
      backend = mods.createNodeOcrBackend(2);
      mods.setOcrBackend(backend);
    }
    const buf = readFileSync(blobPath);
    const full = decodeImageBuffer(buf, mods.decodePng);
    const src = Math.max(full.width, full.height) > 2400 ? mods.downscaleArea(full, 2400) : full;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PER_IMAGE_TIMEOUT_MS);
    const t0 = performance.now();
    let res;
    try {
      res = await mods.analyzePattern(src, {
        ocr: useOcr,
        legendOcr: useOcr,
        cellCodes: useOcr,
        treatBackgroundAsEmpty: true,
        dropWhiteRing: true,
        enhance: "auto",
        ocrSource: src === full ? undefined : full,
        signal: ac.signal
      });
    } finally {
      clearTimeout(timer);
    }
    const ms = Math.round(performance.now() - t0);
    const wmStep = (res.steps ?? []).find((s) => s.id === "watermark");
    const payload = {
      ok: true,
      ms,
      method: res.method === "none" ? "manual" : res.method,
      counts: res.counts ?? {},
      width: res.grid?.grid?.cols ?? null,
      height: res.grid?.grid?.rows ?? null,
      matrixRle: res.grid?.matrix ? mods.encodeMatrix(res.grid.matrix) : null,
      confidence: res.confidence,
      colorMatch: res.colorMatch,
      statedTotal: res.legend?.statedTotal ?? res.header?.total ?? null,
      reviewReasons: mods.reviewReasonsFor(res),
      watermarkDetail: wmStep?.detail ?? null
    };
    writeFileSync(outPath, JSON.stringify(payload), "utf8");
  } finally {
    try { await mods.terminateOcr?.(); } catch { /* ignore */ }
    try { await backend?.terminate?.(); } catch { /* ignore */ }
    await server.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--single")) {
    const blobPath = args[args.indexOf("--blob") + 1];
    const outPath = args[args.indexOf("--out") + 1];
    const useOcr = !args.includes("--no-ocr");
    await runSingle(blobPath, useOcr, outPath);
    return;
  }

  // 1) 自动备份 hub.db
  const dbPath = join(DATA_DIR, "hub.db");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const backupPath = join(DATA_DIR, `hub.db.bak-${stamp}`);
  copyFileSync(dbPath, backupPath);
  console.log(`[reanalyze] 已自动备份数据库 -> ${backupPath}`);

  const store = openStore(DATA_DIR);
  const all = store.exportAll();
  const targets = all.filter(
    (r) => r.collection === "patterns" && !r.deleted && r.data?.kind === "recognized" && r.data?.imageId
  );
  console.log(`[reanalyze] 共找到 ${targets.length} 张可重新识别的图纸，开始逐张处理...\n`);

  let updated = 0;
  let failed = 0;
  let watermarkHits = 0;
  let totalDiffChanged = 0;
  const changes = [];

  for (let i = 0; i < targets.length; i += 1) {
    const rec = targets[i];
    const pat = rec.data;
    const blobPath = join(BLOB_DIR, pat.imageId);
    if (!existsSync(blobPath)) {
      console.log(`[${i + 1}/${targets.length}] ${pat.name} — 跳过（缺少原图文件）`);
      failed += 1;
      continue;
    }
    const tmp = join(tmpdir(), `pindou-reanalyze-${process.pid}-${i}.json`);
    const invoke = (extra) => spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), "--single", "--blob", blobPath, "--out", tmp, ...extra],
      { encoding: "utf8", timeout: 120_000 }
    );

    let parsed = null;
    let ocrFallback = false;
    try {
      invoke([]);
      try { parsed = JSON.parse(readFileSync(tmp, "utf8")); } catch { parsed = null; }
      if (!parsed?.ok) {
        ocrFallback = true;
        invoke(["--no-ocr"]);
        try { parsed = JSON.parse(readFileSync(tmp, "utf8")); } catch { parsed = null; }
      }
    } finally {
      try { unlinkSync(tmp); } catch { /* ignore */ }
    }

    if (!parsed?.ok || !Object.keys(parsed.counts ?? {}).length) {
      console.log(`[${i + 1}/${targets.length}] ${pat.name} — 识别失败（保留原记录）`);
      failed += 1;
      continue;
    }

    const oldTotal = sumCounts(pat.counts);
    const newTotal = sumCounts(parsed.counts);
    if (oldTotal !== newTotal) totalDiffChanged += 1;
    if (parsed.watermarkDetail) watermarkHits += 1;

    const now = Math.max(Date.now(), (pat.updatedAt ?? 0) + 1000);
    const nextPat = {
      ...pat,
      method: parsed.method,
      counts: parsed.counts,
      ...(parsed.width ? { width: parsed.width } : {}),
      ...(parsed.height ? { height: parsed.height } : {}),
      ...(parsed.matrixRle ? { matrixRle: parsed.matrixRle } : {}),
      confidence: parsed.confidence,
      ...(parsed.colorMatch != null ? { colorMatch: parsed.colorMatch } : {}),
      ...(parsed.statedTotal != null ? { statedTotal: parsed.statedTotal } : {}),
      reviewReasons: parsed.reviewReasons?.length ? parsed.reviewReasons : undefined,
      updatedAt: now
    };
    delete nextPat.matrix; // 统一使用压缩后的 matrixRle

    changes.push({
      collection: "patterns",
      id: rec.id,
      data: nextPat,
      updatedAt: now,
      deleted: false
    });
    updated += 1;
    const wmTag = parsed.watermarkDetail ? " [已清水印]" : "";
    const fbTag = ocrFallback ? " [无OCR兜底]" : "";
    console.log(
      `[${String(i + 1).padStart(2, " ")}/${targets.length}] ${pat.name}  ${parsed.ms}ms  ${parsed.method}  ` +
      `置信度 ${Math.round((parsed.confidence ?? 0) * 100)}%  颗数 ${oldTotal} → ${newTotal}${wmTag}${fbTag}`
    );
  }

  if (changes.length > 0) {
    const accepted = store.applyChanges(changes, "reanalyze-cli");
    console.log(`\n[reanalyze] 写入完成：共更新 ${accepted} / ${targets.length} 张图纸（失败/跳过 ${failed} 张，颗数有变化 ${totalDiffChanged} 张，自动过滤水印 ${watermarkHits} 张）。`);
  }
  store.close();
}

await main();
