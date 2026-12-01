import type { PixelSource } from "./types";
import { printedCodeFont } from "./printedCodeFont";

type Patch = { x: number; y: number; size: number };
type Ink = { width: number; height: number; values: number[] };

function unit(pixels: number[]): number[] {
  const mean = pixels.reduce((a, b) => a + b, 0) / pixels.length;
  const centered = pixels.map(value => value - mean);
  const length = Math.hypot(...centered) || 1;
  return centered.map(value => value / length);
}

const fonts = Object.entries(printedCodeFont).map(([ch, samples]) => ({
  ch, examples: samples.map(hex => unit(Array.from(hex, digit => parseInt(digit, 16))))
}));

function readInk(src: PixelSource, patch: Patch): Ink | null {
  const { x, y, size } = patch;
  const left = Math.max(0, Math.round(x - size * .4)), top = Math.max(0, Math.round(y + size * .3));
  const width = Math.min(src.width, Math.round(x + size * .4)) - left;
  const height = Math.min(src.height, Math.round(y + size * .74)) - top;
  if (width < 3 || height < 3) return null;
  const cells: number[] = [];
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const p = ((top + j) * src.width + left + i) * 4;
    cells.push(.299 * src.data[p] + .587 * src.data[p + 1] + .114 * src.data[p + 2]);
  }
  const sorted = [...cells].sort((a, b) => a - b);
  const paper = sorted[sorted.length >> 1];
  const ink = cells.map(v => Math.abs(v - paper));
  const peak = Math.max(...ink);
  if (peak < 16) return null;
  let x0 = width, x1 = -1, y0 = height, y1 = -1;
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    if (ink[j * width + i] < Math.max(15, .28 * peak)) continue;
    x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j);
  }
  if (x1 <= x0 || y1 <= y0) return null;
  const values: number[] = [];
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) values.push(Math.max(0, ink[j * width + i] / peak - .05));
  return { width: x1 - x0 + 1, height: y1 - y0 + 1, values };
}

function scoreCharacter(ink: Ink, index: number, count: number): Record<string, number> {
  const left = Math.round(index * ink.width / count), right = Math.max(left + 1, Math.round((index + 1) * ink.width / count));
  const pixels: number[] = [];
  for (let j = 0; j < 9; j++) for (let i = 0; i < 7; i++) {
    const x = Math.max(left, Math.min(right - 1, left + (i + .5) * (right-left)/7 - .5));
    const y = Math.max(0, Math.min(ink.height - 1, (j + .5) * ink.height/9 - .5));
    const x0 = Math.floor(x), x1 = Math.ceil(x), y0 = Math.floor(y), y1 = Math.ceil(y);
    const off = x - x0;
    const upper = ink.values[y0 * ink.width + x0] * (1-off) + ink.values[y0 * ink.width + x1] * off;
    const lower = ink.values[y1 * ink.width + x0] * (1-off) + ink.values[y1 * ink.width + x1] * off;
    pixels.push(upper + (lower-upper) * (y-y0));
  }
  const normalized = unit(pixels);
  const out: Record<string,number> = {};
  for (const {ch,examples} of fonts) {
    if ((index > 0) !== /[0-9]/.test(ch)) continue;
    out[ch] = Math.max(...examples.map(sample => sample.reduce((acc, v, i) => acc + v * normalized[i], 0)));
  }
  return out;
}

/** Compare ink in the printed code against single-character exemplars.
 * Templates give supporting evidence to the palette alignment only. */
export function printedSwatchCodeCost(src: PixelSource, patches: Patch[]) {
  const readings = patches.map(patch => {
    const ink = readInk(src, patch);
    if (!ink) return null;
    const characters = [2,3].map(n => Array.from({length:n}, (_, i) => scoreCharacter(ink, i, n)));
    return { ink, characters };
  });
  return (slot: number, code: string): number | null => {
    const reading = readings[slot];
    if (!reading || (code.length !== 2 && code.length !== 3)) return null;
    const similarity = Array.from(code, (ch,i) => reading.characters[code.length-2][i][ch] ?? 0);
    const aspect = reading.ink.width / (code.length * reading.ink.height);
    const shape = Math.max(0, .63-aspect, aspect-1.08);
    return 12 * (1 - similarity.reduce((a,b) => a+b,0) / code.length + shape);
  };
}
