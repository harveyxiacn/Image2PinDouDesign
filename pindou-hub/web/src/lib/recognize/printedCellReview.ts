import type { Counts, GridDetection, GridReading, LegendReading, PixelSource } from "./types";

const SIZE = 18;
const AREA = SIZE * SIZE;
const GAUSSIAN = Array.from({ length: 17 }, (_, i) => Math.exp(-((i - 8) ** 2) / 8));
const GAUSSIAN_SUM = GAUSSIAN.reduce((a, b) => a + b, 0);
type Color = [number, number, number];
type CellSample = { rgb: Color; ink: Float32Array };

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

function medianColor(cells: CellSample[]): Color {
  return [0, 1, 2].map(channel => median(cells.map(c => c.rgb[channel]))) as Color;
}

function distance(a: Color, b: Color): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function normalize(ink: Float32Array): Float32Array {
  const magnitude = Math.sqrt(ink.reduce((sum, value) => sum + value * value, 0));
  if (magnitude > 1e-3) {
    for (let i = 0; i < ink.length; i++) ink[i] /= magnitude;
  }
  return ink;
}

function sampleCell(src: PixelSource, grid: GridDetection, x: number, y: number): CellSample {
  const channels: Color[] = [];
  const luminance = new Float32Array(AREA);
  const horizontalBlur = new Float32Array(AREA);
  const ink = new Float32Array(AREA);
  for (let row = 0; row < SIZE; row++) {
    const py = Math.min(src.height - 1, Math.max(0, grid.y0 + (y + 0.1 + 0.8 * row / (SIZE - 1)) * grid.pitchY));
    const iy = Math.min(src.height - 2, Math.floor(py));
    const fy = py - iy;
    for (let col = 0; col < SIZE; col++) {
      const px = Math.min(src.width - 1, Math.max(0, grid.x0 + (x + 0.1 + 0.8 * col / (SIZE - 1)) * grid.pitchX));
      const ix = Math.min(src.width - 2, Math.floor(px));
      const fx = px - ix;
      const p = (iy * src.width + ix) * 4;
      const below = p + 4 * src.width;
      const rgb: Color = [0, 0, 0];
      for (let c = 0; c < rgb.length; c++) {
        const top = src.data[p + c] * (1 - fx) + src.data[p + c + 4] * fx;
        const bottom = src.data[below + c] * (1 - fx) + src.data[below + c + 4] * fx;
        rgb[c] = top * (1 - fy) + bottom * fy;
      }
      channels.push(rgb);
      luminance[row * SIZE + col] = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    }
  }
  // Subtract low-frequency lighting and watermark variation. Exclude the grid lines.
  const reflect = (v: number) => v < 0 ? -1 - v : v >= SIZE ? 2 * SIZE - 1 - v : v;
  for (let row = 0; row < SIZE; row++) for (let col = 2; col < SIZE - 2; col++) {
    let sum = 0;
    for (let k = -8; k <= 8; k++) sum += GAUSSIAN[k + 8] * luminance[row * SIZE + reflect(col + k)];
    horizontalBlur[row * SIZE + col] = sum / GAUSSIAN_SUM;
  }
  for (let row = 3; row < SIZE - 3; row++) for (let col = 2; col < SIZE - 2; col++) {
    let sum = 0;
    for (let k = -8; k <= 8; k++) sum += GAUSSIAN[k + 8] * horizontalBlur[reflect(row + k) * SIZE + col];
    ink[row * SIZE + col] = luminance[row * SIZE + col] - sum / GAUSSIAN_SUM;
  }
  const rgb = [0, 1, 2].map(channel => median(channels.map(c => c[channel]))) as Color;
  return { rgb, ink: normalize(ink) };
}

function similarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

const paleNeutral = ([r, g, b]: Color) => r + g + b > 420 && Math.max(r, g, b) - Math.min(r, g, b) < 32;

/**
 * Learn printed labels from consensus cells on the same image. Trust a revised
 * matrix only when the independently read legend validates every colour total.
 */
export function reviewPrintedCells(src: PixelSource, reading: GridReading, legend: LegendReading, totals: Counts): {
  matrix: GridReading["matrix"]; changed: number;
} | null {
  const { grid } = reading;
  const codes = Object.keys(totals);
  const size = grid.cols * grid.rows;
  if (Math.min(grid.pitchX, grid.pitchY) < 11 || size > 12000 || codes.length < 2 || codes.length > 32 ||
      codes.length !== Object.keys(legend.counts).length || codes.some(code => totals[code] !== legend.counts[code])) return null;
  const groups = new Map<string | null, number[]>();
  for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) {
    const code = reading.matrix[y][x];
    const group = groups.get(code) ?? [];
    group.push(y * grid.cols + x);
    groups.set(code, group);
  }
  const blankCells = groups.get(null);
  if (!blankCells || blankCells.length < 8 || codes.some(code => (groups.get(code)?.length ?? 0) < 3)) return null;
  // The reported totals may come from the legend. Count the actual matrix cells.
  const expectedEmpty = size - codes.reduce((sum, code) => sum + totals[code], 0);
  if (blankCells.length === expectedEmpty && codes.every(code => groups.get(code)!.length === totals[code])) return null;
  const samples = reading.matrix.map((row, y) => row.map((_, x) => sampleCell(src, grid, x, y))).flat();
  if (!paleNeutral(medianColor(blankCells.map(i => samples[i])))) return null;
  const templates: Array<{ code: string; rgb: Color; ink: Float32Array }> = [];
  for (const code of codes) {
    const group = groups.get(code)!.map(i => samples[i]);
    const center = medianColor(group);
    const seeds = group.map(cell => ({ cell, delta: distance(center, cell.rgb) }))
      .sort((a, b) => a.delta - b.delta)
      .slice(0, Math.max(3, Math.floor(group.length * 0.65)))
      .map(s => s.cell);
    const template = normalize(Float32Array.from({ length: AREA }, (_, i) => median(seeds.map(seed => seed.ink[i]))));
    if (median(seeds.map(seed => similarity(seed.ink, template))) < 0.55) return null;
    templates.push({ code, rgb: medianColor(seeds), ink: template });
  }
  const darkOrColor = templates.filter(t => !paleNeutral(t.rgb));
  const pale = templates.filter(t => paleNeutral(t.rgb));
  if (!darkOrColor.length || !pale.length) return null;
  const counts: Counts = {};
  let changed = 0;
  const matrix = reading.matrix.map((row, y) => row.map((original, x) => {
    const sample = samples[y * grid.cols + x];
    const nearBlank = paleNeutral(sample.rgb);
    let best = Infinity;
    let choice: string | null = null;
    for (const t of nearBlank ? pale : templates) {
      const correlation = similarity(sample.ink, t.ink);
      const delta = distance(sample.rgb, t.rgb);
      if (nearBlank && correlation < 0.65) continue;
      // JPEG chroma bleed from adjacent cells may tint a printed white cell.
      if (!nearBlank && paleNeutral(t.rgb) && (correlation < 0.75 || delta > 90)) continue;
      const score = delta - 125 * correlation;
      if (score < best) {
        best = score;
        choice = t.code;
      }
    }
    if (choice !== null) counts[choice] = (counts[choice] ?? 0) + 1;
    if (choice !== original) changed++;
    return choice;
  }));
  return changed > 0 && codes.every(code => counts[code] === totals[code]) ? { matrix, changed } : null;
}
