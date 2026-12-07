import { AREA, distance, medianColor, median, normalize, sampleCell, similarity } from "./cellInk";
import type { Color } from "./cellInk";
import type { Counts, GridReading, LegendReading, PixelSource } from "./types";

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
