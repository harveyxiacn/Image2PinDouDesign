import type { CellSample, Color } from "./cellInk";
import type { GridDetection, PixelSource } from "./types";

// A fixed sampling scale lets cells at different subpixel phases share glyph templates.
const side = 24;
const center = (side - 1) / 2;
const radius = 10;
const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-.5 * ((i - radius) / 2.5) ** 2));
const kernelSum = kernel.reduce((sum, value) => sum + value, 0);
const reflect = (p: number) => p < 0 ? -1 - p : p >= side ? 2 * side - 1 - p : p;
const neighbours = Array.from({ length: side }, (_, i) => kernel.map((_, k) => reflect(i + k - radius)));

/** Measure the base fill around the label and align its high-frequency strokes on their ink centroid. */
export function sampleFramedSurface(src: PixelSource, grid: GridDetection, x: number, y: number): CellSample {
  const light = new Float32Array(side * side);
  const horizontal = new Float32Array(light.length);
  const detail = new Float32Array(light.length);
  const bands = [new Float32Array(64), new Float32Array(64), new Float32Array(64)];
  let bandIndex = 0;
  for (let row = 0; row < side; row++) {
    const fy = Math.max(0, Math.min(src.height - 1, grid.y0 + (y + (row + .5) / side) * grid.pitchY - .5));
    const iy = Math.floor(fy), dy = fy - iy;
    const inBand = row === 5 || row === 6 || row === 17 || row === 18;
    for (let col = 0; col < side; col++) {
      const fx = Math.max(0, Math.min(src.width - 1, grid.x0 + (x + (col + .5) / side) * grid.pitchX - .5));
      const ix = Math.floor(fx), dx = fx - ix;
      const top = 4 * (iy * src.width + ix);
      const bottom = top + (iy + 1 < src.height ? 4 * src.width : 0);
      const right = ix + 1 < src.width ? 4 : 0;
      const sample = (k: number) => (1 - dy) * ((1 - dx) * src.data[top + k] + dx * src.data[top + right + k])
        + dy * ((1 - dx) * src.data[bottom + k] + dx * src.data[bottom + right + k]);
      const r = sample(0), g = sample(1), b = sample(2);
      light[row * side + col] = .299 * r + .587 * g + .114 * b;
      if (inBand && col >= 4 && col < 20) {
        bands[0][bandIndex] = r; bands[1][bandIndex] = g; bands[2][bandIndex] = b;
        bandIndex++;
      }
    }
  }
  const rgb = bands.map(band => { band.sort(); return (band[31] + band[32]) / 2; }) as Color;
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) {
    const offset = row * side;
    let blurred = 0;
    for (let k = 0; k < kernel.length; k++) blurred += kernel[k] * light[offset + neighbours[col][k]];
    horizontal[offset + col] = blurred / kernelSum;
  }
  let mass = 0, mx = 0, my = 0;
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) {
    const i = row * side + col;
    let blurred = 0;
    for (let k = 0; k < kernel.length; k++) blurred += kernel[k] * horizontal[neighbours[row][k] * side + col];
    detail[i] = light[i] - blurred / kernelSum;
    if (Math.abs(row - center) < 5.5 && Math.abs(col - center) < 9.5) {
      const weight = Math.abs(detail[i]) ** 1.6;
      mass += weight; mx += weight * (col - center); my += weight * (row - center);
    }
  }
  const cx = center + Math.max(-2, Math.min(2, mx / (mass || 1)));
  const cy = center + Math.max(-2, Math.min(2, my / (mass || 1)));
  const ink = new Float32Array(12 * 22);
  let energy = 0;
  for (let row = 0; row < 12; row++) for (let col = 0; col < 22; col++) {
    const fx = cx - 9 + col * .85, fy = cy - 5 + row * .85;
    const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx - ix, dy = fy - iy;
    const at = iy * side + ix;
    const value = (1 - dy) * ((1 - dx) * detail[at] + dx * detail[at + 1])
      + dy * ((1 - dx) * detail[at + side] + dx * detail[at + side + 1]);
    ink[row * 22 + col] = value;
    energy += value * value;
  }
  const magnitude = Math.max(1, Math.sqrt(energy));
  for (let i = 0; i < ink.length; i++) ink[i] /= magnitude;
  return { rgb, ink };
}
