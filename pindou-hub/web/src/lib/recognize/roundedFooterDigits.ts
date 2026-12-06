import { roundedFooterDigitFont } from "./roundedFooterDigitFont";
import type { PixelSource, Rect } from "./types";

const font = roundedFooterDigitFont.map(([digit, aspect, hex]) => ({
  digit, aspect, pixels: Float32Array.from(hex, c => parseInt(c, 16) / 15)
}));

// Area average each candidate into the reference glyph's 6 × 9 raster.
function normalizeGlyph(ink: Float32Array, stride: number, start: number, width: number, height: number) {
  const out = new Float32Array(54);
  for (let y = 0; y < 9; y++) for (let x = 0; x < 6; x++) {
    const left = x * width / 6, right = (x + 1) * width / 6;
    const top = y * height / 9, bottom = (y + 1) * height / 9;
    let sum = 0;
    for (let j = Math.floor(top); j < bottom; j++) for (let i = Math.floor(left); i < right; i++) {
      const area = (Math.min(bottom, j + 1) - Math.max(top, j)) * (Math.min(right, i + 1) - Math.max(left, i));
      sum += area * ink[j * stride + start + i];
    }
    out[y * 6 + x] = sum * 54 / (width * height);
  }
  return out;
}

function glyphError(pixels: Float32Array, model: Float32Array) {
  let error = 0;
  for (let i = 0; i < pixels.length; i++) error += (pixels[i] - model[i]) ** 2;
  // The lower-left stroke distinguishes 8 from 9 even when compression shifts
  // its exact column. Compare stroke presence as well as individual pixels.
  let stroke = 0;
  for (const i of [30, 36]) {
    const actual = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    const expected = Math.max(model[i], model[i + 1], model[i + 2]);
    stroke += (actual - expected) ** 2;
  }
  return error / pixels.length + stroke / 8;
}

/** Read the dark numeral beneath a single swatch. The caller verifies the
 * complete row against independent grid evidence before using the result. */
export function readRoundedQuantity(src: PixelSource, box: Rect): number | null {
  const left = Math.max(0, Math.floor(box.x)), right = Math.min(src.width, Math.ceil(box.x + box.width));
  const top = Math.max(0, Math.floor(box.y)), bottom = Math.min(src.height, Math.ceil(box.y + box.height));
  const gray = (x: number, y: number) => {
    const p = 4 * (y * src.width + x);
    return 0.299 * src.data[p] + 0.587 * src.data[p + 1] + 0.114 * src.data[p + 2];
  };
  if (right <= left || bottom <= top) return null;
  const samples: number[] = [];
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) samples.push(gray(x, y));
  samples.sort((a,b) => a-b);
  const paper = samples[Math.floor(samples.length * 0.90)];
  const darkest = samples[Math.floor(samples.length * 0.02)];
  if (paper - darkest < 55) return null;
  const white = Math.min(235, paper);
  const range = Math.min(215, white - Math.max(0, darkest - 25));
  const threshold = white - (90 / 215) * range;
  let x0 = right, x1 = left, y0 = bottom, y1 = top;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    if (gray(x,y) >= threshold) continue;
    x0 = Math.min(x0,x); x1 = Math.max(x1,x);
    y0 = Math.min(y0,y); y1 = Math.max(y1,y);
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (h < 5 || h > 32 || w < 2 || w > 5 * h) return null;
  const ink = new Float32Array(w * h), peak = new Float32Array(w), energy = new Float32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const value = Math.max(0, Math.min(1, (white - gray(x0 + x,y0 + y)) / range));
    ink[y * w + x] = value;
    peak[x] = Math.max(peak[x], value);
    energy[x] += value * value / h;
  }
  // Fit digit boundaries jointly. The price of skipping an inked column
  // prevents a touching pair from silently losing a stroke.
  const costs = new Float32Array(w + 1), text = Array<string>(w + 1).fill("");
  for (let x = w - 1; x >= 0; x--) {
    costs[x] = energy[x] + costs[x + 1];
    text[x] = text[x + 1];
    for (let span = 1; span <= Math.min(w - x, Math.round(1.02 * h)); span++) {
      if (peak[x + span - 1] < 0.35) break;
      if (span < Math.round(0.23 * h)) continue;
      const pixels = normalizeGlyph(ink, w, x, span, h);
      for (const model of font) {
        const fit = glyphError(pixels, model.pixels) * span + Math.abs(model.aspect - span / h) * 0.23 + 0.04;
        const cost = fit + costs[x + span];
        if (cost < costs[x]) {
          costs[x] = cost;
          text[x] = model.digit + text[x + span];
        }
      }
    }
  }
  return /^[1-9]\d{0,4}$/.test(text[0]) && costs[0] / w < 0.14 ? Number(text[0]) : null;
}
