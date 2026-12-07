import type { Rgb } from "@engine/types";
import type { GridReading, LegendReading, PixelSource } from "./types";

const distance = (a: Rgb, b: Rgb) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
function center(samples: Rgb[]): Rgb {
  return { r: median(samples.map(p => p.r)), g: median(samples.map(p => p.g)), b: median(samples.map(p => p.b)) };
}

/** Test the original fill under translucent white print. White ink changes
 * brightness along a line from the base colour towards paper white. */
function veilError(pixel: Rgb, base: Rgb): number {
  const r = pixel.r - base.r, g = pixel.g - base.g, b = pixel.b - base.b;
  const vr = 255 - base.r, vg = 255 - base.g, vb = 255 - base.b;
  const mix = Math.min(.9, Math.max(0, (r * vr + g * vg + b * vb) / Math.max(1, vr * vr + vg * vg + vb * vb)));
  return (r - mix * vr) ** 2 + (g - mix * vg) ** 2 + (b - mix * vb) ** 2 + (15 * mix) ** 2;
}

export function reviewTintedPaperGrid(src: PixelSource, reading: GridReading, colors: LegendReading["colors"]) {
  const { grid, matrix } = reading;
  const swatches: Array<{ code: string | null; rgb: Rgb }> = Object.entries(colors ?? {}).map(([code, rgb]) => ({ code, rgb }));
  if (swatches.length < 2 || swatches.length > 16 || grid.rows * grid.cols > 30000 || Math.min(grid.pitchX, grid.pitchY) < 8) return null;
  const samplesAt = (row: number, col: number) => {
    const samples: Rgb[] = [];
    for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) {
      const y = Math.min(src.height - 1, Math.max(0, Math.floor(grid.y0 + (row + .2 + .15 * j) * grid.pitchY)));
      const x = Math.min(src.width - 1, Math.max(0, Math.floor(grid.x0 + (col + .2 + .15 * i) * grid.pitchX)));
      const p = (y * src.width + x) * 4;
      samples.push({ r: src.data[p], g: src.data[p + 1], b: src.data[p + 2] });
    }
    return samples;
  };
  const border: Rgb[] = [];
  for (let row = 0; row < grid.rows; row++) for (let col = 0; col < grid.cols; col++) {
    if (!matrix[row][col] && (!row || !col || row === grid.rows - 1 || col === grid.cols - 1)) {
      border.push(center(samplesAt(row, col)));
    }
  }
  if (border.length < 12) return null;
  const paper = center(border);
  if (Math.max(paper.r, paper.g, paper.b) - Math.min(paper.r, paper.g, paper.b) < 24 ||
      border.filter(p => distance(p, paper) < 20).length < .8 * border.length) return null;
  swatches.push({ code: null, rgb: paper });
  // Near-identical swatches need legible glyphs, which the veil model cannot resolve.
  if (swatches.some((s, i) => swatches.slice(0, i).some(other => distance(s.rgb, other.rgb) < 75))) return null;
  return matrix.map((line, row) => line.map((previous, col) => {
    const samples = samplesAt(row, col);
    const scores = swatches.map(({ code, rgb }) => ({
      code, score: samples.map(p => veilError(p, rgb)).sort((a, b) => a - b)[7]
    })).sort((a, b) => a.score - b.score);
    return scores[0].score < 600 && scores[0].score * 2 < scores[1].score ? scores[0].code : previous;
  }));
}
