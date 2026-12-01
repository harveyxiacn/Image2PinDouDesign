import { ciede2000, rgbToLab } from "@engine/color";
import { findFlatBlobs } from "./legend";
import type { Chip } from "./legend";
import type { Counts, GridDetection, GridReading, LegendReading, PixelSource } from "./types";

export type RoundedLegendSwatch = { x: number; y: number; size: number; step: number };
type Swatch = RoundedLegendSwatch;

function median(a: number[]): number {
  return a.sort((x, y) => x - y)[a.length >> 1];
}

/** Fit a complete square-swatch row, restoring pale chips from the common pitch. */
export function fitRoundedLegendRow(blobs: Chip[], size: number, width: number): RoundedLegendSwatch[] {
  const sorted = [...blobs].sort((a, b) => a.x - b.x);
  let best: { pitch: number; first: number; last: number; score: number } | null = null;
  const positions = sorted.map(b => b.x + b.width / 2);
  for (let a = 0; a < positions.length; a++) for (let b = a + 1; b < positions.length; b++) {
    const gap = positions[b] - positions[a];
    if (gap < 8 * size) continue;
    const cells = Math.round(gap / (1.08 * size));
    for (let n = cells - 2; n <= cells + 2; n++) {
      const pitch = gap / n;
      if (pitch < 0.99 * size || pitch > 1.21 * size) continue;
      const phase = positions[a] - pitch * Math.floor((positions[a] - size * 0.5) / pitch);
      const support = new Map<number, number>();
      for (const x of positions) {
        const k = Math.round((x - phase) / pitch);
        const error = Math.abs(x - phase - k * pitch);
        if (error <= 1.9) support.set(k, Math.min(error, support.get(k) ?? 100));
      }
      const last = Math.max(...support.keys());
      if (last < 11 || support.size < 0.62 * (last + 1) || phase > 1.28 * size) continue;
      const score = support.size - 0.08 * [...support.values()].reduce((x, y) => x + y, 0);
      if (!best || score > best.score) best = { pitch, first: phase, last, score };
    }
  }
  if (!best) return [];
  const y = median(blobs.map(b => b.y));
  return Array.from({ length: best.last + 1 }, (_, k) => ({
    x: best!.first + k * best!.pitch, y, size, step: best!.pitch
  })).filter(s => s.x + s.size * 0.5 < width);
}

/** Locate the square, ruler-aligned footer swatches shared by older exports. */
export function getRoundedLegendRows(src: PixelSource, grid: GridDetection): RoundedLegendSwatch[][] {
  const top = Math.max(0, Math.floor(grid.y0 + grid.rows * grid.pitchY));
  const height = Math.min(src.height - top, Math.ceil(9.5 * grid.pitchY));
  if (height < 38 || grid.pitchY < 8) return [];
  const bottom = { width: src.width, height, data: src.data.subarray(top * src.width * 4, (top + height) * src.width * 4) };
  // Coloured and pale chips may separate at different contrasts.
  const pool = [22, 39, 65].flatMap(threshold => findFlatBlobs(bottom, threshold))
    .filter(b => b.height >= 1.24 * grid.pitchY && b.height <= 2.0 * grid.pitchY &&
      Math.abs(b.width - b.height) <= 0.18 * b.height && b.y >= 0.85 * grid.pitchY);
  const levels = new Map<number, number>();
  for (const b of pool) levels.set(b.y, (levels.get(b.y) ?? 0) + 1);
  const rowY = [...levels].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (rowY === undefined || rowY > 2.4 * grid.pitchY) return [];
  const principal = pool.filter(b => Math.abs(b.y - rowY) <= 2);
  const size = median(principal.map(b => b.height));
  const first = fitRoundedLegendRow(principal, size, src.width);
  if (first.length < 12) return [];
  const row2 = pool.filter(b => Math.abs(b.y - rowY - size * 1.94) < 4.0 && Math.abs(b.height - size) <= 3);
  const result = [first];
  if (row2.length >= 3) {
    const { x: origin, step } = first[0];
    const indices = [...new Set(row2.map(b => Math.round((b.x + b.width / 2 - origin) / step)))];
    const end = Math.max(...indices);
    const y = median(row2.map(b => b.y));
    if (Math.min(...indices) <= 1 && indices.length >= 0.65 * (end + 1)) {
      result.push(Array.from({ length: end + 1 }, (_, k) => ({ x: origin + k * step, y, size, step })));
    }
  }
  return result.map(row => row.map(s => ({ ...s, y: s.y + top })));
}

// Kept as a named export for the analysis probes that predate the descriptive
// public name above. Production callers use getRoundedLegendRows.
export { getRoundedLegendRows as getRows };

export function hasPrintedQuantity(src: PixelSource, swatch: Swatch): boolean {
  const { x, y, size, step } = swatch;
  const x0 = Math.max(0, Math.round(x - 0.45 * step));
  const x1 = Math.min(src.width, Math.round(x + 0.45 * step));
  const y0 = Math.max(0, Math.round(y + 1.09 * size));
  const y1 = Math.min(src.height, Math.round(y + 1.56 * size));
  let dark = 0, light = 0, band = 0;
  for (let j = y0; j < y1; j++) {
    let line = 0;
    for (let i = x0; i < x1; i++) {
      const p = (j * src.width + i) * 4;
      const rgb = src.data[p] + src.data[p + 1] + src.data[p + 2];
      if (rgb < 590) line++;
      if (rgb > 695) light++;
    }
    if (line >= 2) band++;
    dark += line;
  }
  const pixels = (x1 - x0) * (y1 - y0);
  return band >= 3 && dark >= 8 && light > 0.58 * pixels && dark < 0.38 * pixels;
}

/** A severely incomplete boxed legend must not override a nearly full, printed grid. */
export function hasIncompleteRoundedLegend(src: PixelSource, reading: GridReading, legend: LegendReading, mergedCounts: Counts = legend.counts): boolean {
  const area = reading.grid.cols * reading.grid.rows;
  const occupied = Object.values(reading.counts).reduce((total, n) => total + n, 0);
  // A missing background swatch may already have been restored from the grid.
  // Assess the tally being replaced, including recovered colors.
  const reported = Object.values(mergedCounts).reduce((total, n) => total + n, 0);
  if (!reading.inkChart || !reading.backgroundAssigned || (reading.backgroundInkFrac ?? 0) < 0.9 ||
      reading.grid.score < 0.62 || occupied < 0.98 * area || reported <= 0 || reported >= 0.4 * occupied ||
      legend.statedTotal !== null) return false;
  const rows = getRoundedLegendRows(src, reading.grid);
  if (!rows.length) return false;
  const swatches = rows.flat();
  const supporting = swatches.filter(swatch => hasPrintedQuantity(src, swatch)).length;
  return supporting >= 12 && supporting >= 0.9 * swatches.length;
}

const DIGIT_STROKES = [
  "01110 10001 10001 10001 10001 10001 01110",
  "00100 01100 00100 00100 00100 00100 01110",
  "01110 10001 00001 00010 00100 01000 11111",
  "01110 10001 00001 00110 00001 10001 01110",
  "10010 10010 10010 11111 00010 00010 00010",
  "11111 10000 10000 11110 00001 10001 01110",
  "01110 10001 10000 11110 10001 10001 01110",
  "11111 00001 00010 00010 00100 01000 01000",
  "01110 10001 10001 01110 10001 10001 01110",
  "01110 10001 10001 01111 00001 10001 01110"
].map(pattern => {
  const pixels = [...pattern.replaceAll(" ", "")].map(Number);
  const mean = pixels.reduce((a, b) => a + b, 0) / pixels.length;
  const centered = pixels.map(p => p - mean);
  const norm = Math.hypot(...centered);
  return centered.map(p => p / norm);
});

function swatchColor(src: PixelSource, box: Swatch) {
  const channels: number[][] = [[], [], []];
  const r = Math.max(2, Math.floor(box.size * 0.20));
  const x0 = Math.round(box.x), y0 = Math.round(box.y + box.size * 0.26);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const p = ((y0 + dy) * src.width + x0 + dx) * 4;
    for (let c = 0; c < 3; c++) channels[c].push(src.data[p + c]);
  }
  return { r: median(channels[0]), g: median(channels[1]), b: median(channels[2]) };
}

type Ink = { pixels: Float32Array; width: number; height: number; x0: number; x1: number; y0: number; y1: number };

function countInk(src: PixelSource, box: Swatch): Ink | null {
  const left = Math.max(0, Math.round(box.x - 0.48 * box.step));
  const right = Math.min(src.width, Math.round(box.x + 0.48 * box.step));
  const top = Math.round(box.y + 1.08 * box.size);
  const bottom = Math.min(src.height, Math.round(box.y + 1.58 * box.size));
  const width = right - left, height = bottom - top;
  if (width < 6 || height < 5) return null;
  const pixels = new Float32Array(width * height);
  let peak = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = ((top + y) * src.width + left + x) * 4;
    const ink = Math.max(0, 230 - (src.data[p] + src.data[p + 1] + src.data[p + 2]) / 3);
    pixels[y * width + x] = ink;
    peak = Math.max(peak, ink);
  }
  if (peak < 55) return null;
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (pixels[y * width + x] < 0.34 * peak) continue;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  return y1 - y0 >= 4 ? { pixels, width, height, x0, x1, y0, y1 } : null;
}

function inkAt(ink: Ink, x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const at = (px: number, py: number) => px < 0 || py < 0 || px >= ink.width || py >= ink.height ? 0 : ink.pixels[py * ink.width + px];
  return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) +
    (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
}

/** A generic five-column digit template corroborates a previously observed OCR
 * value. It supplies evidence only and never supplies an unobserved count. */
function quantityFit(ink: Ink, value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 9999) return 0;
  const digits = [...String(value)].map(d => DIGIT_STROKES[Number(d)]);
  const w = ink.x1 - ink.x0, h = ink.y1 - ink.y0;
  if (w < 2.35 * digits.length || w > 1.12 * h * digits.length + 1) return 0;
  const pixels = new Float64Array(35);
  let best = 0;
  for (const advance of [0.6, 0.67, 0.74, 0.81, 0.89].map(s => s * h)) {
    if (Math.abs(advance * digits.length - w) > 3.0) continue;
    for (const offset of [-0.7, 0, 0.7]) {
      let score = 0;
      for (let n = 0; n < digits.length; n++) {
        let sum = 0, squared = 0, dot = 0;
        const x0 = ink.x0 + offset + n * advance;
        for (let y = 0; y < 7; y++) for (let x = 0; x < 5; x++) {
          const i = y * 5 + x;
          const p = inkAt(ink, x0 + x * (0.9 * advance - 0.4) / 4, ink.y0 + y * (h - 1) / 6);
          pixels[i] = p;
          sum += p; squared += p * p; dot += p * digits[n][i];
        }
        const norm = Math.sqrt(Math.max(1, squared - sum * sum / pixels.length));
        score += dot / norm;
      }
      const shape = score / digits.length - 0.03 * Math.abs(advance * digits.length - w);
      best = Math.max(best, shape);
    }
  }
  return best;
}

/** Retain a locally corroborated quantity even if the same legend missed many
 * other entries. The grid count still supplies the remainder of the inventory. */
export function preserveRoundedLegendCounts(src: PixelSource, reading: GridReading, legend: LegendReading): Counts {
  const swatches = getRoundedLegendRows(src, reading.grid).flat().map(swatch => ({
    ink: countInk(src, swatch), color: rgbToLab(swatchColor(src, swatch))
  }));
  const result = { ...reading.counts };
  const observed = new Set(legend.items.map(item => item.code));
  const area = reading.grid.cols * reading.grid.rows;
  for (const [code, previous] of Object.entries(legend.counts)) {
    if (previous === reading.counts[code] || !legend.colors?.[code]) continue;
    const expected = rgbToLab(legend.colors[code]);
    const nearby = swatches.map(s => ({ ...s, delta: ciede2000(s.color, expected) }))
      .filter(s => s.ink && s.delta < 5.5)
      .sort((a, b) => a.delta - b.delta);
    let gridShape = 0;
    let confirmed = false;
    for (const { ink, delta } of nearby) {
      const score = quantityFit(ink!, previous);
      const alternative = quantityFit(ink!, reading.counts[code] ?? 0);
      gridShape = Math.max(gridShape, alternative - 0.014 * delta);
      if (score >= 0.435 + 0.014 * delta && score > alternative + 0.055) confirmed = true;
    }
    const gridCount = reading.counts[code] ?? 0;
    // Preserve an existing value if the proposed replacement cannot be found in
    // the local print. The independently identified full background is exempt.
    const unsupported = observed.has(code) && code !== reading.backgroundAssigned?.code && nearby.length > 0 &&
      gridShape < 0.34 && (gridCount === 0 || Math.abs(gridCount - previous) > Math.max(4, previous * 0.3));
    if (confirmed || unsupported) result[code] = previous;
  }
  const combined = Object.values(result).reduce((a, b) => a + b, 0);
  return Math.abs(combined - area) <= 0.035 * area ? result : { ...reading.counts };
}
