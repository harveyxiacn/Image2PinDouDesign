import { expect, it } from "vitest";
import { reviewCaptionedGrid } from "./captionedGrid";
import { reviewTintedPaperGrid } from "./tintedPaperGrid";
import type { GridReading, PixelSource } from "./types";

const colors = { F15: { r: 209, g: 2, b: 33 }, A8: { r: 251, g: 217, b: 72 } };
const grid = { x0: 0, y0: 0, pitchX: 12, pitchY: 12, cols: 14, rows: 12, score: 1 };
const matrix = Array.from({ length: grid.rows }, (_, y) => Array.from({ length: grid.cols }, (_, x) => {
  if (x < 2 || y < 2 || x >= grid.cols - 1 || y >= grid.rows - 1) return null;
  return x % 3 === 0 ? "A8" as const : "F15" as const;
}));

function render(paper: number[], overlay = false): PixelSource {
  const width = grid.cols * grid.pitchX, height = grid.rows * grid.pitchY;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const row = Math.floor(y / grid.pitchY), col = Math.floor(x / grid.pitchX);
    const code = matrix[row][col];
    const rgb = code ? Object.values(colors[code]) : paper;
    const ink = code && y % 12 === 6 && x % 12 >= 4 && x % 12 <= 7;
    const opacity = overlay && row === 5 && col === 5 ? .56 : 0;
    const at = (y * width + x) * 4;
    for (let k = 0; k < 3; k++) data[at + k] = ink ? 110 : rgb[k] * (1 - opacity) + 255 * opacity;
    data[at + 3] = 255;
  }
  return { width, height, data };
}

it("classifies the entire cell matrix from pixels and swatches without quantities", () => {
  expect(reviewCaptionedGrid(render([255, 255, 255]), grid, colors)).toEqual(matrix);
});

it("recovers a veiled fill while keeping the tinted margin empty", () => {
  const reading: GridReading = { grid, matrix: matrix.map(row => [...row]), counts: {}, colors: [], emptyCells: 0, backgroundHex: null };
  reading.matrix[5][5] = "A8";
  reading.matrix[4][0] = "F15";
  expect(reviewTintedPaperGrid(render([206, 222, 253], true), reading, colors)).toEqual(matrix);
  expect(reviewTintedPaperGrid(render([255, 255, 255], true), reading, colors)).toBeNull();
});
