// 格内墨迹取样（printedCellReview / cellGlyphReview 共用）：每格的底色（中位数）与去掉低频后的归一化“墨迹图”。
// 水印、光照是低频的，格内印的色号文字是高频的；去掉低频后，墨迹图只取决于印了哪几个字符。
import type { GridDetection, PixelSource } from "./types";

export const SIZE = 18;
export const AREA = SIZE * SIZE;
const GAUSSIAN = Array.from({ length: 17 }, (_, i) => Math.exp(-((i - 8) ** 2) / 8));
const GAUSSIAN_SUM = GAUSSIAN.reduce((a, b) => a + b, 0);

export type Color = [number, number, number];
export type CellSample = { rgb: Color; ink: Float32Array };

/** 中位数（偶数个取中间两数平均）。不修改入参。 */
export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  return (v[Math.floor(v.length / 2)] + v[Math.floor((v.length - 1) / 2)]) / 2;
}

export function medianColor(cells: Array<{ rgb: Color }>): Color {
  return [0, 1, 2].map(channel => median(cells.map(c => c.rgb[channel]))) as Color;
}

export function distance(a: Color, b: Color): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function normalize(ink: Float32Array): Float32Array {
  const magnitude = Math.sqrt(ink.reduce((sum, value) => sum + value * value, 0));
  if (magnitude > 1e-3) for (let i = 0; i < ink.length; i++) ink[i] /= magnitude;
  return ink;
}

/** 两张归一化墨迹图的相关（点积）。 */
export function similarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export function sampleCell(src: PixelSource, grid: GridDetection, x: number, y: number): CellSample {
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
  // 去掉低频光照 / 水印变化；格线不参与。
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
