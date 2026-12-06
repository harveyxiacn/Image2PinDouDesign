#!/usr/bin/env node
// Z3：在 Z2 转储基础上加图例色块、各簇格子、近白簇逐格颜色、超分字形原始数据（离线调参用）。
// 簇平均字形调试：node scripts/eval-z3-dump.mjs 图片 --dir 输出目录
// 写出 glyph 叠图 PNG 与每个簇的 OCR 读数 / 候选；结尾强制 process.exit。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const file = args[0];
const dir = opt("--dir") ?? ".";
mkdirSync(dir, { recursive: true });
process.env.PH_OCR_SCALE ??= "auto";
const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); Buffer.from(d).copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
export function png(img) {
  const { width: w, height: h, data } = img;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) { raw[y * (w * 4 + 1)] = 0; Buffer.from(data.buffer, data.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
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
  const dbg = []; let n = 0; const out0 = {};
  globalThis.__phGlyphDebug = (info) => {
    if (info.legendPre) { out0.legendPre = info.legendPre; } else if (info.ordered) { out0.ordered = info.ordered; } else if (info.nwDebug) { (out0.nw ??= []).push(info.nwDebug); } else if (info.stack) { writeFileSync(join(dir, `stack-${n++}.png`), png(info.stack)); } else {
      if (info.sr) {
        const g = info.sr; const px = new Uint8ClampedArray(g.w * g.h * 4);
        for (let i = 0; i < g.w * g.h; i += 1) { const v = Math.round(255 * (1 - g.ink[i])); px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v; px[i * 4 + 3] = 255; }
        writeFileSync(join(dir, `sr-${info.id}.png`), png({ width: g.w, height: g.h, data: px }));
        info.sr = { n: g.n, snr: g.snr, w: g.w, h: g.h, bbox: g.bbox, ink: Array.from(g.ink, (v) => +v.toFixed(3)) };
      }
      dbg.push(info);
    }
  };
  globalThis.__phZ2 = (name, img) => { writeFileSync(join(dir, `${name}.png`), png(img)); };
  const t0 = Date.now();
  const src = Math.max(full.width, full.height) > 2400 ? fx.downscaleArea(full, 2400) : full;
  const res = await assistant.analyzePattern(src, { ocr: true, enhance: "auto", dropWhiteRing: true, ocrSource: src === full ? undefined : full });
  const out = { ...out0, secs: (Date.now() - t0) / 1000, total: Object.values(res.counts).reduce((a, b) => a + b, 0), counts: res.counts, glyphDebug: dbg, legend: (res.legend?.palette ?? []).map((p) => ({ code: p.code, count: p.count, rgb: p.rgb, guessed: !!p.guessed })), legendCounts: res.legend?.counts, grid: res.grid ? { ...res.grid.grid } : null,
    clusters: (res.grid?.clusters ?? []).map((c) => ({ id: c.id, n: c.count, rgb: c.rgb, colorCode: c.colorCode, code: c.code, overridden: c.overridden, cells: c.cells })), steps: res.steps.map((s) => `${s.status} ${s.label}: ${s.detail}`), confidence: res.confidence };
  if (res.grid) {
    const gr = res.grid.grid; const f = src === full ? 1 : full.width / src.width; const cellRgb = [];
    const med = (a) => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
    for (let i = 0; i < gr.cols * gr.rows; i += 1) {
      const cx = i % gr.cols, cy = Math.floor(i / gr.cols);
      const xs = [], ys = [], zs = [];
      for (let v = 0.2; v <= 0.8; v += 0.05) for (let u = 0.2; u <= 0.8; u += 0.05) {
        const X = Math.floor((gr.x0 + (cx + u) * gr.pitchX) * f), Y = Math.floor((gr.y0 + (cy + v) * gr.pitchY) * f);
        if (X < 0 || Y < 0 || X >= full.width || Y >= full.height) continue;
        const p = (Y * full.width + X) * 4; xs.push(full.data[p]); ys.push(full.data[p + 1]); zs.push(full.data[p + 2]);
      }
      cellRgb.push(xs.length ? [med(xs), med(ys), med(zs)] : null);
    }
    out.cellRgb = cellRgb; out.final = res.grid.matrix;
  }
  writeFileSync(join(dir, "dump.json"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
} finally { await ocrMod?.terminateOcr?.().catch(() => {}); await server.close(); setTimeout(() => process.exit(0), 500).unref?.(); }
