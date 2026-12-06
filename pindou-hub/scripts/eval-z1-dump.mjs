#!/usr/bin/env node
// 单张图的识别阶段转储（调试用）：网格 / 抬头 OCR / 图例色块 + OCR 文字 + 数量 / 颜色簇。
// 用法（在 pindou-hub 目录）：node scripts/eval-z1-dump.mjs 图片路径 [--out 输出.json] [--header-rect x,y,w,h]
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const file = args.find((a, i) => !a.startsWith("--") && !["--out", "--header-rect", "--legend-rect"].includes(args[i - 1]));
process.env.PH_OCR_SCALE ??= "auto";
const href = (p) => new URL(`file:///${p.replaceAll("\\", "/").replace(/^\//, "")}`).href;
const { createServer } = await import(href(join(HUB, "node_modules/vite/dist/node/index.js")));
const server = await createServer({
  configFile: join(HUB, "web/vite.config.ts"), root: join(HUB, "web"), appType: "custom", logLevel: "error",
  server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { dedupe: ["react", "tesseract.js", "jpeg-js", "@capacitor/core"] }
});
let ocrMod = null;
try {
  const ld = (p) => server.ssrLoadModule(p);
  const [assistant, ocr, fx] = await Promise.all([ld("/src/lib/recognize/assistant.ts"), ld("/src/lib/recognize/ocr.ts"), ld("/src/test/fixtures.ts")]);
  ocrMod = ocr; ocr.setOcrBackend(fx.createNodeOcrBackend());
  const jpeg = createRequire(join(HUB, "package.json"))("jpeg-js");
  const j = jpeg.decode(readFileSync(file), { useTArray: true, formatAsRGBA: true });
  const full = { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.length) };
  const out = {};
  const hr = opt("--header-rect");
  if (hr) {
    const [x, y, w, h] = hr.split(",").map(Number);
    const crop = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r += 1) crop.set(full.data.subarray(((y + r) * full.width + x) * 4, ((y + r) * full.width + x + w) * 4), r * w * 4);
    const res = await ocr.ocrWords({ width: w, height: h, data: crop }, new AbortController().signal, { scale: 3, psm: "7" });
    out.headerCropText = res.text;
  }
  const lr = opt("--legend-rect");
  if (lr) {
    const [x, y, w, h] = lr.split(",").map(Number);
    const crop = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r += 1) crop.set(full.data.subarray(((y + r) * full.width + x) * 4, ((y + r) * full.width + x + w) * 4), r * w * 4);
    const lc = await ld("/src/lib/recognize/legendchips.ts");
    const cl = await lc.readChipLegend({ width: w, height: h, data: crop }, new AbortController().signal);
    out.chipLegend = cl && { chipCount: cl.chipCount, confirmed: cl.confirmed, counts: cl.counts, rawText: cl.rawText, entries: cl.entries, palette: cl.palette }; if (out.chipLegend) for (const e of out.chipLegend.entries) { delete e.cands; };
  }
  const res = await assistant.analyzePattern(full, { ocr: true, enhance: "auto" });
  out.steps = res.steps.map((s) => `${s.status} ${s.label}: ${s.detail}`);
  out.confidence = res.confidence; out.method = res.method; out.total = Object.values(res.counts).reduce((a, b) => a + b, 0);
  out.counts = res.counts; out.header = res.header ?? null; out.consistency = res.consistency ?? null;
  out.grid = res.grid ? { ...res.grid.grid, empty: res.grid.emptyCells, bgCells: res.grid.backgroundCells } : null;
  const lg = res.legend;
  out.legend = lg ? { counts: lg.counts, statedTotal: lg.statedTotal, rawText: lg.rawText, chipCount: lg.chipCount, confirmed: lg.confirmed, entries: lg.entries, palette: lg.palette, unread: lg.unread } : null;
  out.clusters = (res.grid?.clusters ?? []).slice(0, 40).map((c) => ({ id: c.id, n: c.count, ink: c.inkCells, rgb: c.rgb, colorCode: c.colorCode, code: c.code, empty: c.empty }));
  out.inkChart = res.grid?.inkChart; out.flatFrac = res.grid?.flatFrac; out.backgroundHex = res.grid?.backgroundHex;
  out.checks = res.checks;
  out.diff = res.diff;
  if (opt("--out")) writeFileSync(opt("--out"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
} finally { await ocrMod?.terminateOcr?.().catch(() => {}); await server.close(); setTimeout(() => process.exit(0), 500).unref?.(); }
