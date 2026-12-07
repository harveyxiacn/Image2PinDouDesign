import { ciede2000, rgbToHex, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import { countMatrixColors } from "../matrixEdit";
import { cellPaperRgb } from "./glyph";
import type { Counts, GridReading, PixelSource } from "./types";

const palette = new Map(MARD_PALETTE.map(entry => [entry.code, entry]));

/** Accept a pixel-based review only if no colour moves further from its accepted usage. */
export function applyCellReview(src: PixelSource, reading: GridReading, totals: Counts,
  review: { matrix: GridReading["matrix"]; changed: number } | null): number {
  if (!review?.changed) return 0;
  const { matrix } = review;
  const { cols, rows } = reading.grid;
  if (matrix.length !== rows || matrix.some(row => row.length !== cols)) return 0;
  const counts = countMatrixColors(matrix);
  for (const code of new Set([...Object.keys(counts), ...Object.keys(reading.counts)])) {
    const target = totals[code] ?? 0;
    if (Math.abs((counts[code] ?? 0) - target) > Math.abs((reading.counts[code] ?? 0) - target)) return 0;
  }
  return commitCellMatrix(src, reading, matrix, counts);
}

/** Update the grid and its derived quantities together, including the preview overlay. */
export function commitCellMatrix(src: PixelSource, reading: GridReading, matrix: GridReading["matrix"], counts = countMatrixColors(matrix)): number {
  const { rows, cols } = reading.grid;
  let changed = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const code = matrix[y][x];
    if (code === reading.matrix[y][x]) continue;
    changed++;
    const index = y * cols + x;
    if (reading.backgroundMask) reading.backgroundMask[index] = code === null ? 1 : 0;
    if (code && !reading.colors.some(c => c.code === code)) {
      const color = palette.get(code);
      const sample = cellPaperRgb(src, 1, reading.grid, index);
      if (color && sample) reading.colors.push({
        code, count: counts[code], sampleHex: rgbToHex(sample), deltaE: ciede2000(rgbToLab(sample), color.lab)
      });
    }
  }
  reading.matrix = matrix;
  reading.counts = counts;
  reading.emptyCells = rows * cols - Object.values(counts).reduce((a, b) => a + b, 0);
  if (reading.backgroundMask) reading.backgroundCells = reading.backgroundMask.reduce((a, b) => a + b, 0);
  reading.colors = reading.colors.filter(c => counts[c.code]).map(c => ({ ...c, count: counts[c.code] }));
  return changed;
}
