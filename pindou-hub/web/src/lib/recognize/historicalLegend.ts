import { ciede2000, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import { findFlatBlobs } from "./legend";
import type { Chip } from "./legend";
import { SMALL_LABEL_GLYPHS } from "./smallLegendGlyphs";
import type { Counts, GridDetection, LegendReading, PixelSource } from "./types";

const glyphs = Object.fromEntries(Object.entries(SMALL_LABEL_GLYPHS).map(([c, g]) =>
  [c, { width: g.width, pixels: Float32Array.from(g.rows.join(""), n => parseInt(n, 16) / 15) }]));
type Fit = { x: number; y: number; width: number; height: number; score: number };
type Candidate = { value: number; cost: number; fit: Fit };
type Patch = { width: number; height: number; ink: Float32Array; energy: number };

function crop(src: PixelSource, x0: number, y0: number, x1: number, y1: number): PixelSource {
  const width = x1 - x0, height = y1 - y0;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = ((y0 + y) * src.width + x0) * 4;
    data.set(src.data.subarray(start, start + width * 4), y * width * 4);
  }
  return { width, height, data };
}

function patch(src: PixelSource, x0: number, y0: number, x1: number, y1: number, white = 220): Patch {
  const { width, height, data } = crop(src, x0, y0, x1, y1);
  const ink = new Float32Array(width * height);
  let energy = 0;
  for (let p = 0; p < ink.length; p++) {
    const i = p * 4;
    const v = Math.max(0, white - 0.299 * data[i] - 0.587 * data[i + 1] - 0.114 * data[i + 2]);
    ink[p] = v;
    energy += v * v;
  }
  return { width, height, ink, energy };
}

function labelPixels(text: string) {
  const chars = [...text].map(c => glyphs[c]);
  if (chars.some(c => !c)) return null;
  const w = chars.reduce((n, c) => n + c.width, 0);
  const canvas = new Float32Array(w * 30);
  let start = 0;
  for (const { width, pixels } of chars) {
    for (let y = 0; y < 30; y++) canvas.set(pixels.subarray(y * width, (y + 1) * width), y * w + start);
    start += width;
  }
  let t = 30, b = 0;
  for (let y = 0; y < 30; y++) for (let x = 0; x < w; x++) {
    if (canvas[y * w + x] <= 0) continue;
    t = Math.min(t, y); b = Math.max(b, y + 1);
  }
  return { canvas, stride: w, l: 0, r: w, t, b };
}

function scaledLabel(shape: NonNullable<ReturnType<typeof labelPixels>>, width: number, height: number) {
  const out = new Float32Array(width * height);
  const { canvas, stride, l, r, t, b } = shape;
  const dx = (r - l) / width, dy = (b - t) / height;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = l + x * dx, y0 = t + y * dy, x1 = x0 + dx, y1 = y0 + dy;
    let sum = 0;
    for (let j = Math.floor(y0); j < y1; j++) for (let i = Math.floor(x0); i < x1; i++) {
      if (i >= r || j >= b) continue;
      sum += canvas[j * stride + i] * (Math.min(i + 1, x1) - Math.max(i, x0)) * (Math.min(j + 1, y1) - Math.max(j, y0));
    }
    out[y * width + x] = sum / (dx * dy);
  }
  return out;
}

type Template = { width: number; height: number; pixels: Float32Array; power: number };

function buildTemplates(text: string, nominal: number, widthMin: number, widthMax: number): Template[] {
  const shape = labelPixels(text);
  if (!shape) return [];
  const templates: Template[] = [];
  for (let height = Math.max(3, nominal - 1); height <= nominal + 1; height++) {
    for (let width = widthMin; width <= widthMax; width++) {
      const pixels = scaledLabel(shape, width, height);
      const power = pixels.reduce((s, v) => s + v * v, 0);
      templates.push({ width, height, pixels, power });
    }
  }
  return templates;
}

function labelFit(img: Patch, templates: Template[], xMin: number, xMax: number, yMin: number, yMax: number, fraction: number): Fit {
  let best: Fit = { x: 0, y: 0, width: 0, height: 0, score: 0 };
  if (!img.energy) return best;
  for (const { height: h, width: w, pixels, power } of templates) {
    for (let y = yMin; y <= yMax && y + h <= img.height; y++) for (let x = xMin; x <= xMax && x + w <= img.width; x++) {
      let dot = 0, local = 0;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const val = img.ink[(y + j) * img.width + x + i];
        dot += val * pixels[j * w + i];
        local += val * val;
      }
      const score = dot / Math.sqrt(power * (fraction * local + (1 - fraction) * img.energy));
      if (score > best.score) best = { x, y, width: w, height: h, score };
    }
  }
  return best;
}

function median(values: number[]): number {
  return [...values].sort((a, b) => a - b)[values.length >> 1];
}

function chipRow(src: PixelSource): { start: number; step: number; y: number; side: number; count: number } | null {
  const blobs = findFlatBlobs(src, 25).filter(b => b.width >= 8 && b.height >= 8 && b.width <= 1.4 * b.height && b.height <= 1.25 * b.width);
  let result: ReturnType<typeof chipRow> = null;
  let best = 0;
  for (const seed of blobs) {
    const neighbors = blobs.filter(b => Math.abs(b.y - seed.y) <= 2 && Math.abs(b.height - seed.height) <= 2).sort((a, b) => a.x - b.x);
    if (neighbors.length < 8) continue;
    const side = median(neighbors.map(b => b.height));
    for (let i = 1; i < neighbors.length; i++) {
      const step = neighbors[i].x - neighbors[0].x;
      for (let gaps = 1; gaps <= 4; gaps++) {
        const pitch = step / gaps;
        if (pitch < 2.8 * side || pitch > 5.5 * side) continue;
        const support = neighbors.filter(b => Math.abs((b.x - neighbors[0].x) / pitch - Math.round((b.x - neighbors[0].x) / pitch)) <= 0.075);
        if (support.length < 8) continue;
        const count = Math.round((support.at(-1)!.x - support[0].x) / pitch) + 1;
        if (count < 10 || count > 24 || support.length < 0.68 * count) continue;
        const quality = support.length + support.length / count;
        if (quality <= best) continue;
        const intervals: number[] = [];
        for (let a = 0; a < support.length; a++) for (let b = a + 1; b < support.length; b++) {
          const distance = support[b].x - support[a].x;
          const span = Math.round(distance / pitch);
          if (span >= 4) intervals.push(distance / span);
        }
        if (!intervals.length) continue;
        const refined = median(intervals);
        const origin = median(support.map(b => b.x - Math.round((b.x - support[0].x) / pitch) * refined));
        best = quality;
        result = { start: origin, step: refined, y: median(support.map(b => b.y)), side, count };
      }
    }
  }
  return result;
}

function chipRgb(src: PixelSource, x: number, y: number, side: number): Pick<Chip, "r" | "g" | "b"> {
  const channels: number[][] = [[], [], []];
  for (let j = 3; j < side - 2; j++) for (let i = 2; i < side - 2; i++) {
    const p = ((y + j) * src.width + x + i) * 4;
    for (let c = 0; c < 3; c++) channels[c].push(src.data[p + c]);
  }
  return { r: median(channels[0]), g: median(channels[1]), b: median(channels[2]) };
}

function denseSideStrip(src: PixelSource, grid: GridDetection) {
  const y = Math.max(0, Math.floor(grid.y0 + grid.rows * grid.pitchY));
  const height = Math.min(src.height - y, Math.ceil(4.5 * grid.pitchY));
  if (height < 24 || height > 140) return null;
  const strip = crop(src, 0, y, src.width, y + height);
  const row = chipRow(strip);
  if (!row || row.side < 9 || row.side > 16) return null;
  return { strip, row };
}

export function hasDenseSideLegend(src: PixelSource, grid: GridDetection): boolean {
  return denseSideStrip(src, grid) !== null;
}

export function solveDenseCounts(lists: Array<Array<{ value: number; cost: number }>>, total: number): number[] | null {
  if (!Number.isInteger(total) || total <= 0 || total > 10000 || !lists.length || lists.some(list => !list.length)) return null;
  const width = total + 1;
  const sorted = lists.map(list => [...list].sort((a, b) => b.value - a.value));
  const paths: Int16Array[] = [];
  let prior = new Float32Array(width);
  prior.fill(Infinity);
  prior[0] = 0;
  for (let k = 0; k < sorted.length; k++) {
    const list = sorted[k];
    const costs = new Float32Array(width * list.length).fill(Infinity);
    const trace = new Int16Array(costs.length).fill(-1);
    const best = new Float32Array(width).fill(Infinity);
    const previous = new Int16Array(width).fill(-1);
    let r = -1;
    for (let q = 0; q < list.length; q++) {
      const { value, cost } = list[q];
      if (value <= 0 || value > total) continue;
      if (k > 0) {
        while (r + 1 < sorted[k - 1].length && sorted[k - 1][r + 1].value >= value) {
          r++;
          for (let s = 0; s < width; s++) if (prior[r * width + s] < best[s]) {
            best[s] = prior[r * width + s];
            previous[s] = r;
          }
        }
      } else {
        best[0] = 0;
      }
      for (let s = 0; s + value < width; s++) if (Number.isFinite(best[s])) {
        const p = q * width + s + value;
        costs[p] = best[s] + cost;
        trace[p] = previous[s];
      }
    }
    paths.push(trace);
    prior = costs;
  }
  let score = Infinity, pick = -1, remaining = total;
  for (let q = 0; q < sorted.at(-1)!.length; q++) {
    const cost = prior[q * width + total];
    if (cost < score) { score = cost; pick = q; }
  }
  if (pick < 0) return null;
  const out = new Array<number>(sorted.length);
  for (let k = sorted.length - 1; k >= 0; k--) {
    const value = sorted[k][pick].value;
    out[k] = value;
    pick = paths[k][pick * width + remaining];
    remaining -= value;
  }
  return out;
}

function sampleDigits(img: Patch, value: number, fit: Fit): Array<{ digit: string; sample: Float32Array }> {
  const digits = String(value);
  const advances = [...`(${digits})`].map(c => glyphs[c].width);
  const scale = fit.width / advances.reduce((n, w) => n + w, 0);
  let left = fit.x + advances[0] * scale;
  return [...digits].map((digit, k) => {
    const width = advances[k + 1] * scale;
    const sample = new Float32Array(63);
    let average = 0;
    for (let y = 0; y < 9; y++) for (let x = 0; x < 7; x++) {
      const px = left + width * (0.10 + 0.8 * x / 6);
      const py = Math.min(img.height - 1, fit.y + 5 * y / 8);
      const ix = Math.min(img.width - 2, Math.floor(px)), iy = Math.min(img.height - 2, Math.floor(py));
      const fx = px - ix, fy = py - iy;
      const p = iy * img.width + ix;
      const v = img.ink[p] * (1 - fx) * (1 - fy) + img.ink[p + 1] * fx * (1 - fy) +
        img.ink[p + img.width] * (1 - fx) * fy + img.ink[p + img.width + 1] * fx * fy;
      sample[y * 7 + x] = v;
      average += v / sample.length;
    }
    left += width;
    const norm = Math.hypot(...sample.map(v => v - average));
    if (norm > 1) for (let i = 0; i < sample.length; i++) sample[i] = (sample[i] - average) / norm;
    return { digit, sample };
  });
}

function nearestDigit(sample: Float32Array, references: Float32Array[]): number {
  let best = 0;
  for (const other of references) {
    let score = 0;
    for (let i = 0; i < sample.length; i++) score += sample[i] * other[i];
    best = Math.max(best, score);
  }
  return best;
}

type Entry = { code: string; rgb: { r: number; g: number; b: number }; patch: Patch; candidates: Candidate[] };

function preferNativeDigits(entries: Entry[], gridCounts?: Counts): void {
  const learned = new Map<string, Array<{ code: string; sample: Float32Array }>>();
  for (const entry of entries) {
    const [best, alternate] = entry.candidates;
    const matching = entry.candidates.find(c => c.value === gridCounts?.[entry.code]);
    const agreed = matching && matching.cost <= best.cost + 0.018;
    const clear = !alternate || alternate.cost - best.cost >= 0.009;
    if (!agreed && !clear) continue;
    if (!agreed && matching && Math.abs(best.value - matching.value) > 0.4 * matching.value + 10) continue;
    const selected = agreed ? matching : best;
    for (const { digit, sample } of sampleDigits(entry.patch, selected.value, selected.fit)) {
      const examples = learned.get(digit) ?? [];
      examples.push({ code: entry.code, sample });
      learned.set(digit, examples);
    }
  }
  if (learned.size < 8) return;
  for (const entry of entries) {
    const lookup = new Map([...learned].map(([digit, samples]) =>
      [digit, samples.filter(s => s.code !== entry.code).map(s => s.sample)]));
    for (const c of entry.candidates) {
      const parts = sampleDigits(entry.patch, c.value, c.fit);
      const scores = parts.map(({ digit, sample }) => nearestDigit(sample, lookup.get(digit) ?? []));
      const valid = scores.filter(s => s > 0);
      if (valid.length) c.cost += 0.11 * (1 - valid.reduce((n, s) => n + s, 0) / valid.length);
    }
  }
}

function supportedCounts(entries: Entry[], gridCounts?: Counts) {
  const labs = entries.map(e => rgbToLab(e.rgb));
  const fixed = new Map<Entry, number>();
  const fix = (entry: Entry, value: number) => {
    if (fixed.has(entry) && fixed.get(entry) !== value) return false;
    fixed.set(entry, value);
    return true;
  };
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const independent = gridCounts?.[entry.code];
    const match = entry.candidates.find(c => c.value === independent);
    const minimumCost = Math.min(...entry.candidates.map(c => c.cost));
    if (!match || match.cost > minimumCost + 0.031) continue;
    // A distinct swatch gives an independent, reliable cell count.
    if (labs.every((lab, k) => k === i || ciede2000(lab, labs[i]) >= 16)) {
      if (!fix(entry, match.value)) return null;
      continue;
    }
    // If separate swatches print the same count, the two number images should
    // agree digit by digit even when the generic font is ambiguous.
    const reference = sampleDigits(entry.patch, match.value, match.fit);
    for (const other of entries) {
      if (other === entry) continue;
      const same = other.candidates.find(c => c.value === match.value);
      if (!same || same.cost > Math.min(...other.candidates.map(c => c.cost)) + 0.032) continue;
      const otherCount = gridCounts?.[other.code];
      if (otherCount && otherCount !== same.value && other.candidates[0].value === otherCount) continue;
      const compared = sampleDigits(other.patch, same.value, same.fit);
      if (reference.length < 2 || !reference.every(({ sample }, j) => nearestDigit(sample, [compared[j].sample]) > 0.92)) continue;
      if (!fix(entry, match.value) || !fix(other, same.value)) return null;
    }
  }
  if (fixed.size < 3) return null;
  return entries.map(entry => {
    const count = fixed.get(entry);
    return count === undefined ? entry.candidates : entry.candidates.filter(c => c.value === count);
  });
}

/** Read a single dense row of square swatches with adjacent parenthesized counts. */
export function readDenseSideLegend(src: PixelSource, grid: GridDetection, total: number, expectedColors?: number, gridCounts?: Counts): LegendReading | null {
  if (!Number.isInteger(total) || total < 100 || total > grid.rows * grid.cols) return null;
  const found = denseSideStrip(src, grid);
  if (!found || (expectedColors && found.row.count !== expectedColors)) return null;
  const { strip, row } = found;
  const { start, step, side, count } = row;
  const nominal = Math.round(side * 0.5);
  const textY = Math.max(0, row.y - 1);
  const textEnd = Math.min(strip.height, row.y + side + 1);
  const list: Entry[] = [];
  const quantityTemplates: Template[][] = [];
  const codeTemplates = new Map<string, Template[]>();
  for (let k = 0; k < count; k++) {
    const x = Math.round(start + k * step);
    const rgb = chipRgb(strip, x, row.y, side);
    const lab = rgbToLab(rgb);
    const codeStart = x + Math.round(side * 1.03);
    const codeEnd = x + Math.round(side * 2.3);
    const countEnd = Math.min(strip.width, x + Math.round(side * 3.52));
    if (codeEnd >= strip.width) return null;
    const label = patch(strip, codeStart, textY, codeEnd, textEnd);
    const ranked = MARD_PALETTE.map(p => ({ code: p.code, de: ciede2000(lab, p.lab) }))
      .filter(p => p.de <= 24)
      .map(p => {
        let templates = codeTemplates.get(p.code);
        if (!templates) {
          const w = Math.round(nominal * 0.63 * p.code.length);
          templates = buildTemplates(p.code, nominal, w - 2, w + 2);
          codeTemplates.set(p.code, templates);
        }
        return { code: p.code, score: labelFit(label, templates, 0, 3, 1, 5, 0.72).score - 0.004 * p.de };
      }).sort((a, b) => b.score - a.score);
    const code = ranked[0]?.code;
    if (!code || ranked[0].score < 0.73 || list.some(v => v.code === code)) return null;
    const countStart = x + Math.round(side * (code.length === 2 ? 1.88 : 2.13));
    if (countStart >= countEnd) return null;
    const quantity = patch(strip, countStart, textY, countEnd, textEnd);
    const candidates = [];
    const maxVal = Math.min(999, total);
    for (let value = 1; value <= maxVal; value++) {
      let templates = quantityTemplates[value];
      if (!templates) {
        const text = `(${value})`;
        const w = Math.round((3 * text.length - 1) * side / 12);
        quantityTemplates[value] = templates = buildTemplates(text, nominal, w - 2, w + 2);
      }
      const baseline = Math.round(side * 0.33);
      const fit = labelFit(quantity, templates, 1, 3, baseline, baseline, 0.55);
      if (fit.score >= 0.74) candidates.push({ value, cost: 1 - fit.score, fit });
    }
    const prior = gridCounts?.[code];
    if (prior && prior >= 40) for (const c of candidates) {
      c.cost += Math.min(0.035, 0.0006 * Math.abs(c.value - prior));
    }
    const choices = candidates.sort((a, b) => a.cost - b.cost).slice(0, 40);
    if (!choices.length) return null;
    list.push({ code, rgb, candidates: choices, patch: quantity });
  }
  preferNativeDigits(list, gridCounts);
  const supported = supportedCounts(list, gridCounts);
  if (!supported) return null;
  const quantities = solveDenseCounts(supported, total);
  if (!quantities) return null;
  const items = list.map(({ code }, i) => ({ code, count: quantities[i], source: "横排色块图例", votes: 2 }));
  return {
    items, counts: Object.fromEntries(items.map(i => [i.code, i.count])), statedTotal: total,
    rawText: items.map(i => `${i.code} (${i.count})`).join("\n"),
    colors: Object.fromEntries(list.map(i => [i.code, i.rgb])),
    palette: list.map((v, i) => ({ code: v.code, rgb: v.rgb, count: quantities[i] }))
  };
}
