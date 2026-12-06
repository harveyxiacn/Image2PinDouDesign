// Geometry and colour evidence for a one-row MARD footer.  The code reader and
// quantity reader consume the rectangles independently.
import { ciede2000, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import { findFlatBlobs } from "./legend";
import { printedSwatchCodeCost } from "./printedSwatchCode";
import { printedCodeFont } from "./printedCodeFont";
import { readRoundedQuantity } from "./roundedFooterDigits";
import type { Counts, GridDetection, LegendReading, PixelSource } from "./types";

export type Rect = { x: number; y: number; width: number; height: number };
type Rgb = { r: number; g: number; b: number };
export type Mard221FooterSlot = { index: number; centerX: number; chip: Rect; codeRect: Rect; quantityRect: Rect; rgb: Rgb | null; synthetic: boolean };

const median = (values: number[]) => { const a = [...values].sort((x, y) => x - y); return a[a.length >> 1] ?? 0; };
function crop(src: PixelSource, r: Rect): PixelSource {
  const data = new Uint8ClampedArray(r.width * r.height * 4);
  for (let y = 0; y < r.height; y++) data.set(src.data.subarray(((r.y + y) * src.width + r.x) * 4, ((r.y + y) * src.width + r.x + r.width) * 4), y * r.width * 4);
  return { width: r.width, height: r.height, data };
}
function hasInk(src: PixelSource, r: Rect) {
  let n = 0; const x0 = Math.max(0, Math.floor(r.x)), x1 = Math.min(src.width, Math.ceil(r.x + r.width)); const y0 = Math.max(0, Math.floor(r.y)), y1 = Math.min(src.height, Math.ceil(r.y + r.height));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = (y * src.width + x) * 4; if (src.data[p] + src.data[p + 1] + src.data[p + 2] < 570) n++; }
  return n >= Math.max(7, (x1 - x0) * (y1 - y0) * .025);
}
// The printed label sits in the middle of the rounded swatch.  Sampling four
// off-centre patches keeps both dark and white labels out of the colour
// measurement, including swatches that are too pale for flat-blob detection.
function sampleChip(src: PixelSource, chip: Rect): Rgb | null {
  const values = [[], [], []] as number[][];
  const offsets = [[-.23, .26], [.23, .26], [-.23, .74], [.23, .74]];
  const radius = Math.max(1, Math.round(chip.width * .07));
  for (const [ox, oy] of offsets) for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    const x = Math.round(chip.x + chip.width * (.5 + ox) + dx);
    const y = Math.round(chip.y + chip.height * oy + dy);
    if (x < 0 || y < 0 || x >= src.width || y >= src.height) continue;
    const p = (y * src.width + x) * 4;
    values[0].push(src.data[p]); values[1].push(src.data[p + 1]); values[2].push(src.data[p + 2]);
  }
  return values[0].length ? { r: median(values[0]), g: median(values[1]), b: median(values[2]) } : null;
}
function rects(x: number, y: number, size: number, step: number) {
  const chip = { x: Math.round(x - size / 2), y: Math.round(y), width: Math.round(size), height: Math.round(size) };
  return { centerX: x, chip, codeRect: { x: chip.x + Math.max(1, Math.round(size * .08)), y: chip.y + Math.max(1, Math.round(size * .1)), width: chip.width - Math.max(2, Math.round(size * .16)), height: Math.max(5, Math.round(size * .56)) }, quantityRect: { x: Math.round(x - step * .46), y: chip.y + chip.height + 1, width: Math.max(6, Math.round(step * .92)), height: Math.max(5, Math.round(size * .55)) } };
}

/** Locate full-source code and quantity rectangles under a grid. */
export function locateMard221Footer(src: PixelSource, grid: GridDetection): Mard221FooterSlot[] {
  const bottom = grid.y0 + grid.rows * grid.pitchY;
  const region: Rect = { x: 0, y: Math.max(0, Math.floor(bottom + .55 * grid.pitchY)), width: src.width, height: Math.max(0, Math.min(src.height, Math.ceil(bottom + 5.4 * grid.pitchY)) - Math.max(0, Math.floor(bottom + .55 * grid.pitchY))) };
  if (region.height < 12) return [];
  const blobs = [22, 38, 52].flatMap(threshold => findFlatBlobs(crop(src, region), threshold))
    .filter(b => b.width >= .75 * grid.pitchX && b.width <= 2.1 * grid.pitchX && b.height >= .75 * grid.pitchY && b.height <= 2.1 * grid.pitchY && Math.abs(b.width - b.height) <= .4 * Math.max(b.width, b.height))
    .map(b => ({ ...b, y: b.y + region.y }));
  if (blobs.length < 6) return [];
  const rowY = median(blobs.map(b => b.y + b.height / 2));
  const row = blobs.filter(b => Math.abs(b.y + b.height / 2 - rowY) <= .35 * grid.pitchY).sort((a, b) => a.x - b.x);
  if (row.length < 6) return [];
  const centers = row.map(b => b.x + b.width / 2);
  const step = median(centers.slice(1).map((x, i) => x - centers[i]).filter(gap => gap >= 1.1 * grid.pitchX && gap <= 2.6 * grid.pitchX));
  const size = median(row.map(b => Math.min(b.width, b.height)));
  if (step < 1.05 * grid.pitchX || step > 2.8 * grid.pitchX || size < .7 * grid.pitchX) return [];
  const top = Math.round(rowY - size / 2), first = centers[0], last = centers[centers.length - 1];
  const positions: number[] = [];
  const before = rects(first - step, top, size, step);
  if (before.chip.x >= 0 && (hasInk(src, before.codeRect) || hasInk(src, before.quantityRect))) positions.push(first - step);
  for (let x = first; x <= last + .25 * step; x += step) positions.push(x);
  const after = rects(last + step, top, size, step);
  if (after.chip.x + after.chip.width <= src.width && (hasInk(src, after.codeRect) || hasInk(src, after.quantityRect))) positions.push(last + step);
  const slots = positions.map((x, index) => {
    const r = rects(x, top, size, step); const blob = row.find(b => Math.abs(b.x + b.width / 2 - x) <= .32 * step);
    // Blob colour is a useful fall-back, but not a source of truth: text and
    // JPEG edges make it unavailable for several otherwise valid swatches.
    return { index, ...r, rgb: sampleChip(src, r.chip) ?? (blob ? { r: blob.r, g: blob.g, b: blob.b } : null), synthetic: !blob };
  });
  return slots.length >= 8 && slots.length <= 24 ? slots : [];
}

const codeOrder = (code: string) => {
  const m = /^([A-Z]+)(\d+)$/.exec(code);
  return m ? (m[1].charCodeAt(0) - 65) * 1000 + Number(m[2]) : Infinity;
};

/**
 * The compact labels are only six to seven pixels high after a social-media
 * JPEG round trip.  Evaluate a small geometric neighbourhood instead of
 * repeatedly OCR'ing the same footer; each score remains a comparison against
 * the independent, per-character printed font.
 */
function footerGlyphCosts(src: PixelSource, slots: Mard221FooterSlot[]) {
  // Build each geometric variant once for the full footer.  Calling the
  // character rasterizer per slot *and per palette code* is unnecessarily
  // quadratic and made an otherwise small footer synchronous for seconds.
  const scorers = [-1, 0, 1].flatMap(dx => [-1, 0, 1].flatMap(dy => [.88, 1, 1.12].map(scale =>
    printedSwatchCodeCost(src, slots.map(slot => ({ x: slot.centerX + dx, y: slot.chip.y + dy, size: slot.chip.height * scale }))))));
  const lastDigits = slots.map(slot => footerLastDigit(src, slot));
  return (slot: number, code: string) => {
    const costs = scorers.map(scorer => scorer(slot, code)).filter((cost): cost is number => cost !== null);
    if (!costs.length) return Infinity;
    const last = lastDigits[slot];
    const digit = code.at(-1)!;
    // Independent last-digit fit breaks F15/F19-like ties where the compact
    // full-label crop gives the narrow middle "1" too much influence.
    const penalty = last ? 3.2 * Math.max(0, last.best - (last.scores[digit] ?? -1)) : 0;
    return Math.min(...costs) + penalty;
  };
}

function footerLastDigit(src: PixelSource, slot: Mard221FooterSlot) {
  const size = slot.chip.height, left = Math.max(0, Math.round(slot.centerX - size * .4)), right = Math.min(src.width, Math.round(slot.centerX + size * .4));
  const top = Math.max(0, Math.round(slot.chip.y + size * .3)), bottom = Math.min(src.height, Math.round(slot.chip.y + size * .74));
  const width = right - left, height = bottom - top, lums: number[] = [];
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) { const p = (y * src.width + x) * 4; lums.push(.299 * src.data[p] + .587 * src.data[p + 1] + .114 * src.data[p + 2]); }
  if (!lums.length) return null;
  const paper = median(lums), ink = lums.map(value => Math.abs(value - paper)), peak = Math.max(...ink);
  if (peak < 16) return null;
  let x0 = width, x1 = -1, y0 = height, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (ink[y * width + x] >= Math.max(15, peak * .28)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 <= x0 || y1 <= y0) return null;
  // All MARD footer labels have one letter and one or two digits. The final
  // third of the ink box is therefore the final digit, independent of code.
  const from = x0 + (x1 - x0 + 1) * .68, to = x1 + 1;
  const normalize = (values: number[]) => { const mean = values.reduce((sum, value) => sum + value, 0) / values.length; const norm = Math.hypot(...values.map(value => value - mean)) || 1; return values.map(value => (value - mean) / norm); };
  const probe = normalize(Array.from({ length: 63 }, (_, index) => {
    const x = Math.min(x1, Math.max(x0, Math.floor(from + ((index % 7) + .5) * (to - from) / 7)));
    const y = Math.min(y1, Math.max(y0, Math.floor(y0 + (Math.floor(index / 7) + .5) * (y1 - y0 + 1) / 9)));
    return ink[y * width + x] / peak;
  }));
  const scores: Record<string, number> = {};
  for (const digit of "0123456789") scores[digit] = Math.max(...printedCodeFont[digit].map(sample => {
    const reference = normalize([...sample].map(value => parseInt(value, 16)));
    return reference.reduce((sum, value, index) => sum + value * probe[index], 0);
  }));
  return { scores, best: Math.max(...Object.values(scores)) };
}

type Path = { cost: number; previous: number };
export type Mard221CellCodeSupport = (index: number, code: string) => boolean;

function orderedPathCost(costs: number[][]) {
  if (!costs.length) return Infinity;
  let previous = [...costs[0]];
  for (let row = 1; row < costs.length; row++) {
    const next = new Array<number>(previous.length).fill(Infinity);
    let best = Infinity;
    for (let col = 0; col < previous.length; col++) {
      if (best < Infinity) next[col] = best + costs[row][col];
      if (previous[col] < best) best = previous[col];
    }
    previous = next;
  }
  return Math.min(...previous);
}

/**
 * Read a single-row MARD-221 rounded footer.  This is deliberately scoped to
 * the geometry exported by this chart family: a complete, evenly spaced row
 * with one printed code and one independently read quantity under every chip.
 * Any incomplete or non-monotonic evidence returns null rather than replacing
 * a general OCR result.
 */
export function readMard221Footer(src: PixelSource, grid: GridDetection, _signal?: AbortSignal,
  cellCodeSupport?: Mard221CellCodeSupport, locatedSlots?: Mard221FooterSlot[]): LegendReading | null {
  const slots = locatedSlots ?? locateMard221Footer(src, grid);
  if (slots.length < 8 || slots.length > 24) return null;
  const quantities = slots.map(slot => readRoundedQuantity(src, slot.quantityRect));
  if (quantities.some((quantity): quantity is null => quantity === null)) return null;
  // These exports sort their footer by MARD code.  The swatch colour is a
  // secondary term: it resolves dark/white glyph polarity without letting a
  // JPEG colour shift invent a code not supported by the printed characters.
  const palette = [...MARD_PALETTE].sort((a, b) => codeOrder(a.code) - codeOrder(b.code));
  const glyphCost = footerGlyphCosts(src, slots);
  const localCosts = slots.map(slot => palette.map(colour => {
    const glyph = glyphCost(slot.index, colour.code);
    if (!Number.isFinite(glyph)) return Infinity;
    const colourCost = slot.rgb ? ciede2000(rgbToLab(slot.rgb), colour.lab) : 14;
    return glyph + .50 * colourCost - (cellCodeSupport?.(slot.index, colour.code) ? 2.5 : 0);
  }));
  const paths: Path[][] = localCosts.map(costs => costs.map(() => ({ cost: Infinity, previous: -1 })));
  paths[0].forEach((path, i) => { path.cost = localCosts[0][i]; });
  for (let row = 1; row < slots.length; row++) {
    let bestCost = Infinity, bestIndex = -1;
    for (let col = 0; col < palette.length; col++) {
      if (bestIndex >= 0) paths[row][col] = { cost: bestCost + localCosts[row][col], previous: bestIndex };
      if (paths[row - 1][col].cost < bestCost) { bestCost = paths[row - 1][col].cost; bestIndex = col; }
    }
  }
  let end = paths.length ? paths[paths.length - 1].reduce((best, path, index, row) => path.cost < row[best].cost ? index : best, 0) : -1;
  if (end < 0 || !Number.isFinite(paths[paths.length - 1][end].cost)) return null;
  const selectedPathCost = paths[paths.length - 1][end].cost;
  const selected = new Array<number>(slots.length);
  for (let row = slots.length - 1; row >= 0; row--) { selected[row] = end; end = paths[row][end].previous; }
  if (selected.some(index => index < 0)) return null;
  // The order constraint must not certify a footer whose complete neighbours
  // were exchanged. Re-run the global strict-order DP after swapping each
  // pair of evidence rows: merely exchanging the chosen indices misses the
  // F2/F3/F4 alternative that the new optimum can select.
  const basePathCost = selectedPathCost;
  for (let index = 0; index + 1 < selected.length; index++) {
    const reordered = [...localCosts];
    [reordered[index], reordered[index + 1]] = [reordered[index + 1], reordered[index]];
    if (orderedPathCost(reordered) < basePathCost - .05) return null;
  }

  const counts: Counts = {};
  const colors: NonNullable<LegendReading["colors"]> = {};
  for (let index = 0; index < slots.length; index++) {
    const code = palette[selected[index]].code;
    const quantity = quantities[index]!;
    // A code cannot appear twice in a sorted footer.  Returning null protects
    // against a partial row accidentally being fitted across unrelated chips.
    if (counts[code] !== undefined || !Number.isInteger(quantity) || quantity < 1) return null;
    if (slots[index].rgb && ciede2000(rgbToLab(slots[index].rgb!), palette[selected[index]].lab) > 15) return null;
    counts[code] = quantity;
    if (slots[index].rgb) colors[code] = slots[index].rgb!;
  }
  const items = Object.entries(counts).map(([code, count]) => ({ code, count, source: "mard221-footer" }));
  return { items, counts, statedTotal: null, rawText: "MARD221 rounded footer", colors,
    palette: items.map(item => ({ code: item.code, rgb: colors[item.code] ?? MARD_PALETTE.find(colour => colour.code === item.code)!.rgb, count: item.count })) };
}
