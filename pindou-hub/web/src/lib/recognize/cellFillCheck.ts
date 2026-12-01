import { ciede2000, rgbToHex, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import type { Rgb } from "@engine/types";
import type { Counts, GridReading, LegendReading, PixelSource } from "./types";

const palette = new Map(MARD_PALETTE.map(c => [c.code, c]));

// Sample across the interior. The median rejects narrow printed letters and grid lines.
function interiorColor(src: PixelSource, x: number, y: number, dx: number, dy: number): Rgb {
  const channels: number[][] = [[], [], []];
  for (let j = 0; j < 5; j++) {
    for (let i = 0; i < 5; i++) {
      const px = Math.min(src.width - 1, Math.max(0, Math.floor(x + dx * (.15 + i * .175))));
      const py = Math.min(src.height - 1, Math.max(0, Math.floor(y + dy * (.15 + j * .175))));
      const offset = (py * src.width + px) * 4;
      for (let c = 0; c < 3; c++) channels[c].push(src.data[offset + c]);
    }
  }
  const [r, g, b] = channels.map(values => values.sort((a, b) => a - b)[12]);
  return { r, g, b };
}

/** Correct visibly incompatible cell labels on a registered lattice. Each move must also
 * reduce a per-colour surplus and deficit against the independently read legend. */
export function checkCellFills(src: PixelSource, reading: GridReading, legend: LegendReading, totals: Counts): number {
  const codes = Object.keys(totals);
  if (codes.length < 2 || codes.length > 64 || codes.length !== Object.keys(legend.counts).length ||
      codes.some(code => !palette.has(code) || totals[code] !== legend.counts[code])) return 0;
  const deficit = new Map(codes.map(code => [code, totals[code] - (reading.counts[code] ?? 0)]));
  if (![...deficit.values()].some(n => n > 0)) return 0;
  const colors = codes.map(code => {
    const standard = palette.get(code)!;
    const chip = legend.colors?.[code];
    const measured = chip && rgbToLab(chip);
    return { code, lab: measured && ciede2000(measured, standard.lab) <= 10 ? measured : standard.lab };
  });
  const moves: { x: number; y: number; from: string | null; to: string; rgb: Rgb; margin: number }[] = [];
  const { grid, matrix, counts } = reading;
  const totalNeeded = Object.values(totals).reduce((a, b) => a + b, 0);
  let fillBudget = totalNeeded - Object.values(counts).reduce((a, b) => a + b, 0);
  for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) {
    const from = matrix[y][x];
    if (from ? (counts[from] ?? 0) <= (totals[from] ?? 0) : fillBudget <= 0) continue;
    const rgb = interiorColor(src, grid.x0 + x * grid.pitchX, grid.y0 + y * grid.pitchY, grid.pitchX, grid.pitchY);
    const sample = rgbToLab(rgb);
    if (!from && Math.hypot(sample.a, sample.b) < 25) continue;
    let best = Infinity, second = Infinity, to = "";
    for (const c of colors) {
      const distance = ciede2000(c.lab, sample);
      if (distance < best) { second = best; best = distance; to = c.code; }
      else if (distance < second) second = distance;
    }
    if (best > 8 || second - best < 3 || !((deficit.get(to) ?? 0) > 0)) continue;
    // A label absent from the legend may still be visually indistinguishable from the target.
    const oldColor = from && palette.get(from);
    if (oldColor && ciede2000(oldColor.lab, sample) - best < 4) continue;
    moves.push({ x, y, from, to, rgb, margin: second - best });
  }
  const observed = new Map<string, Rgb>();
  let changed = 0;
  for (const m of moves.sort((a,b) => b.margin - a.margin)) {
    if (counts[m.to] >= totals[m.to]) continue;
    if (m.from) {
      if (counts[m.from] <= (totals[m.from] ?? 0)) continue;
      if (--counts[m.from] === 0) delete counts[m.from];
    } else {
      if (fillBudget <= 0) continue;
      fillBudget--;
      reading.emptyCells--;
      const index = m.y * grid.cols + m.x;
      if (reading.backgroundMask?.[index]) {
        reading.backgroundMask[index] = 0;
        reading.backgroundCells = Math.max(0, (reading.backgroundCells ?? 1) - 1);
      }
    }
    matrix[m.y][m.x] = m.to;
    counts[m.to] = (counts[m.to] ?? 0) + 1;
    observed.set(m.to, m.rgb);
    changed++;
  }
  if (changed) {
    reading.colors = reading.colors.filter(c => counts[c.code] > 0);
    for (const code of Object.keys(counts)) {
      const stat = reading.colors.find(c => c.code === code);
      if (stat) stat.count = counts[code];
      else {
        const sample = observed.get(code);
        if (sample) reading.colors.push({
          code, count: counts[code], deltaE: ciede2000(rgbToLab(sample), palette.get(code)!.lab), sampleHex: rgbToHex(sample)
        });
      }
    }
  }
  return changed;
}
