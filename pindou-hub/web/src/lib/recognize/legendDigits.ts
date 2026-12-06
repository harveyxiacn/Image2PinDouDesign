import type { PixelSource } from "@engine/types";
import { averageGlyph, lumOf, type Glyph } from "./glyph";
import type { Chip } from "./legend";
import { resizeArea } from "./glyphTemplate";

export type LegendSwatches = { image: PixelSource; chips: ReadonlyMap<number, Chip> };

/** 比较紧凑色号的末位数字。按列找靠近预期字间距的墨迹谷，再统一尺寸与对比度。 */
export function lastDigitSignature(glyph: Glyph, code: string): Float32Array | null {
  const box = glyph.bbox;
  if (!box || !/^[A-Z]\d{1,2}$/.test(code)) return null;
  const w = box.x1 - box.x0 + 1, h = box.y1 - box.y0 + 1;
  if (h < 12 || w / h < code.length * 0.55 || w / h > code.length * 1.05) return null;
  const at = (x: number, y: number) => glyph.ink[(box.y0 + y) * glyph.w + box.x0 + x];
  const columns = Array.from({ length: w }, (_, x) => {
    let sum = 0;
    for (let y = 0; y < h; y += 1) sum += at(x, y);
    return sum;
  });
  const [start, end] = code.length === 3 ? [0.57, 0.77] : [0.36, 0.61];
  let cut = Math.round(start * w);
  for (let x = cut + 1; x < Math.round(end * w); x += 1) if (columns[x] < columns[cut]) cut = x;
  if (columns[cut] > 0.35 * Math.max(...columns)) return null;

  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y += 1) for (let x = cut + 1; x < w; x += 1) {
    if (at(x, y) < 0.4) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (right <= left || bottom - top + 1 < h * 0.75) return null;
  left = Math.max(cut + 1, left - 1); right = Math.min(w - 1, right + 1);
  top = Math.max(0, top - 1); bottom = Math.min(h - 1, bottom + 1);
  const dw = right - left + 1, dh = bottom - top + 1;
  const d = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y += 1) for (let x = 0; x < dw; x += 1) d[y * dw + x] = at(left + x, top + y);
  const out = resizeArea({ w: dw, h: dh, d }, 12, 16);
  const mean = out.reduce((sum, v) => sum + v, 0) / out.length;
  const centered = out.map((v) => v - mean);
  const norm = Math.hypot(...centered);
  return norm > 0 ? centered.map((v) => v / norm) : null;
}

/** 读取色块中央的单行色号，外圈与下方数量留在采样范围之外。 */
export function swatchGlyphReader(swatches: LegendSwatches): (index: number) => Glyph | null {
  const lum = lumOf(swatches.image);
  return (index) => {
    const c = swatches.chips.get(index);
    if (!c) return null;
    const glyph = averageGlyph(lum, { x0: c.x, y0: c.y, pitchX: c.width, pitchY: c.height, cols: 1 }, 1, [0], { margin: 0.21, scale: 3 });
    const box = glyph?.bbox;
    if (!glyph || !box || box.y0 < glyph.h * 0.1 || box.y1 >= glyph.h * 0.9) return null;
    return glyph;
  };
}

export function rankLastDigit(signature: Float32Array, examples: ReadonlyMap<string, Float32Array[]>): Array<[string, number]> {
  return [...examples].map(([digit, samples]): [string, number] => [digit, Math.max(...samples.map((sample) => {
    let corr = 0;
    for (let i = 0; i < sample.length; i += 1) corr += signature[i] * sample[i];
    return corr;
  }))]).sort((a, b) => b[1] - a[1]);
}
