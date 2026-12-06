// 小字号色号的模板匹配：簇平均字形（约 7 px 高）OCR 读不准时，把候选色号用参考字形（smallLegendGlyphs）渲染出来，
// 缩放到同一个包围盒，按归一化互相关打分。纯 TypeScript，浏览器与 node 共用。
import { SMALL_LABEL_GLYPHS } from "./smallLegendGlyphs";
import type { Glyph } from "./glyph";

export type Raster = { w: number; h: number; d: Float32Array };

const FONT = new Map<string, Raster & { x0: number; x1: number }>();
function fontGlyph(ch: string): (Raster & { x0: number; x1: number }) | null {
  const hit = FONT.get(ch);
  if (hit) return hit;
  const g = SMALL_LABEL_GLYPHS[ch];
  if (!g) return null;
  const h = g.rows.length, w = g.width;
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) d[y * w + x] = parseInt(g.rows[y][x] ?? "0", 16) / 15;
  let x0 = w, x1 = -1;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (d[y * w + x] > 0.3) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
  const r = { w, h, d, x0: x1 < 0 ? 0 : x0, x1: x1 < 0 ? 0 : x1 };
  FONT.set(ch, r);
  return r;
}

const CODE_TPL = new Map<string, Raster | null>();
/** 一个色号的参考字形图（裁到墨迹包围盒，字间距按字高的 ~8%）。 */
export function codeTemplate(code: string): Raster | null {
  if (CODE_TPL.has(code)) return CODE_TPL.get(code)!;
  const gs = [...code].map(fontGlyph);
  let out: Raster | null = null;
  if (gs.every((g) => g)) {
    const gl = gs as Array<Raster & { x0: number; x1: number }>;
    const H = gl[0].h, gap = 3;
    const wTot = gl.reduce((s, g) => s + (g.x1 - g.x0 + 1), 0) + gap * (gl.length - 1);
    const d = new Float32Array(wTot * H);
    let ox = 0;
    for (const g of gl) {
      const gw = g.x1 - g.x0 + 1;
      for (let y = 0; y < H; y += 1) for (let x = 0; x < gw; x += 1) d[y * wTot + ox + x] = g.d[y * g.w + g.x0 + x];
      ox += gw + gap;
    }
    // 裁上下
    let y0 = H, y1 = -1;
    for (let y = 0; y < H; y += 1) for (let x = 0; x < wTot; x += 1) if (d[y * wTot + x] > 0.3) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const hh = y1 - y0 + 1;
    out = { w: wTot, h: hh, d: d.slice(y0 * wTot, (y1 + 1) * wTot) };
  }
  CODE_TPL.set(code, out);
  return out;
}

function sample(r: Raster, u: number, v: number): number {
  // u,v: 像素中心坐标
  const x = Math.min(r.w - 1, Math.max(0, u - 0.5)), y = Math.min(r.h - 1, Math.max(0, v - 0.5));
  const i = Math.floor(x), j = Math.floor(y), i1 = Math.min(r.w - 1, i + 1), j1 = Math.min(r.h - 1, j + 1);
  const fx = x - i, fy = y - j;
  return (r.d[j * r.w + i] * (1 - fx) + r.d[j * r.w + i1] * fx) * (1 - fy) + (r.d[j1 * r.w + i] * (1 - fx) + r.d[j1 * r.w + i1] * fx) * fy;
}

/** 面积平均缩放到 (W,H)（模板远大于目标，先用盒式平均再双线性，避免走样）。 */
export function resizeArea(r: Raster, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  const sx = r.w / W, sy = r.h / H;
  const ss = 3;
  for (let j = 0; j < H; j += 1) for (let i = 0; i < W; i += 1) {
    let s = 0;
    for (let b = 0; b < ss; b += 1) for (let a = 0; a < ss; a += 1) s += sample(r, (i + (a + 0.5) / ss) * sx, (j + (b + 0.5) / ss) * sy);
    out[j * W + i] = s / (ss * ss);
  }
  return out;
}

function blur3(a: Float32Array, W: number, H: number): Float32Array {
  const o = new Float32Array(a.length);
  for (let j = 0; j < H; j += 1) for (let i = 0; i < W; i += 1) {
    let s = 0, c = 0;
    for (let dj = -1; dj <= 1; dj += 1) for (let di = -1; di <= 1; di += 1) {
      const x = i + di, y = j + dj;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      s += a[y * W + x] * (di === 0 && dj === 0 ? 2 : 1); c += di === 0 && dj === 0 ? 2 : 1;
    }
    o[j * W + i] = s / c;
  }
  return o;
}

export type TemplateScore = { code: string; score: number; /** 参考字形自然宽度 / 字形实际宽度（字数不对时明显偏离 1） */ ratio: number };

const STRETCH = [1, 0.92, 1.08];
const resizedTemplates = new Map<string, Float32Array>();
const blurredTemplates = new Map<string, { unit: Float32Array; tail: number }>();

function cached<T>(cache: Map<string, T>, key: string, limit: number, make: () => T): T {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const value = make();
  if (cache.size >= limit) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}

function normalize(pixels: Float32Array) {
  const mean = pixels.reduce((a, b) => a + b, 0) / pixels.length;
  const unit = pixels.map((p) => p - mean);
  const power = unit.reduce((a, b) => a + b * b, 0);
  const norm = Math.sqrt(power) || 1;
  let tail = 0;
  const half = unit.length >>> 1;
  for (let i = 0; i < unit.length; i += 1) {
    unit[i] /= norm;
    if (i >= half) tail += unit[i] * unit[i];
  }
  return { unit, tail };
}

function matchingTemplate(code: string, t: Raster, tw: number, bh: number, W: number, H: number, ox: number, pad: number) {
  const sizeKey = `${code}:${tw}:${bh}`;
  const cacheable = W * H <= 4096;
  const render = () => {
    const base = cacheable ? cached(resizedTemplates, sizeKey, 500, () => resizeArea(t, tw, bh)) : resizeArea(t, tw, bh);
    const img = new Float32Array(W * H);
    const from = Math.max(0, -ox), to = Math.min(tw, W - ox);
    for (let y = 0; y < bh; y += 1) img.set(base.subarray(y * tw + from, y * tw + to), (pad + y) * W + ox + from);
    return normalize(blur3(blur3(img, W, H), W, H));
  };
  return cacheable ? cached(blurredTemplates, `${sizeKey}:${W}:${H}:${ox}`, 1400, render) : render();
}

/**
 * 用参考字形给一张簇平均字形打分（越大越像，约 -1..1）。字形必须有包围盒。
 * 对每个候选：模板缩放到与字形等高、宽度取几个拉伸比例，居中放入含 2px 边的窗口，取归一化互相关最大值。
 */
export function scoreGlyphTemplates(g: Glyph, codes: string[]): TemplateScore[] {
  if (!g.bbox) return [];
  const bw = g.bbox.x1 - g.bbox.x0 + 1, bh = g.bbox.y1 - g.bbox.y0 + 1;
  const pad = 2;
  const W = bw + pad * 2, H = bh + pad * 2;
  const src = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const gx = g.bbox.x0 - pad + x, gy = g.bbox.y0 - pad + y;
    src[y * W + x] = gx < 0 || gy < 0 || gx >= g.w || gy >= g.h ? 0 : g.ink[gy * g.w + gx];
  }
  // 字形多模糊一次（与下面模板的两次模糊对称），对笔画粗细不敏感
  const source = normalize(blur3(src, W, H));
  const half = source.unit.length >>> 1;
  const out: TemplateScore[] = [];
  for (const code of codes) {
    const t = codeTemplate(code);
    if (!t) continue;
    // 模板自然宽高比 → 在字形高度下的宽度
    const natW = (t.w / t.h) * bh;
    let best = -1;
    for (const st of STRETCH) {
      const tw = Math.max(2, Math.round(natW * st));
      if (tw > W + 4 || tw < bw * 0.5) continue;
      for (const dx of [0, -1, 1]) {
        const ox = pad + Math.round((bw - tw) / 2) + dx;
        const template = matchingTemplate(code, t, tw, bh, W, H, ox, pad);
        let s = 0;
        for (let i = 0; i < half; i += 1) s += source.unit[i] * template.unit[i];
        // 剩余半幅的相关性有上界。超过不了已知最佳值的平移不用继续扫描。
        if (s + Math.sqrt(source.tail * template.tail) < best - 1e-7) continue;
        for (let i = half; i < source.unit.length; i += 1) s += source.unit[i] * template.unit[i];
        if (s > best) best = s;
      }
    }
    out.push({ code, score: best, ratio: natW / bw });
  }
  return out.sort((a, b) => b.score - a.score);
}
