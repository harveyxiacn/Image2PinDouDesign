import { describe, expect, it } from "vitest";
import { reviewPrintedCells } from "./printedCellReview";
import type { GridReading, LegendReading, PixelSource } from "./types";

function chart() {
  const pitch = 16, rows = 4, cols = 6;
  const width = cols * pitch, height = rows * pitch;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const truth = Array.from({ length: rows }, (_, y) =>
    Array.from({ length: cols }, (_, x) => y === 0 ? "F5" : y === 1 && x < 5 ? "H2" : null));
  const paint = (x: number, y: number, rgb: number[]) => data.set(rgb, (y * width + x) * 4);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const code = truth[y][x];
    for (let j = 0; j < pitch; j++) for (let i = 0; i < pitch; i++) {
      const horizontal = i >= 5 && i <= 10 && (j === 5 || j === 8);
      const vertical = j >= 5 && j <= 10 && (i === 5 || (code === "H2" && i === 10));
      const ink = horizontal || vertical;
      const rgb = code === "F5"
        ? ink ? [255, 178, 200] : [215, 19, 63]
        : code === "H2" && ink ? [62, 62, 62] : [235, 235, 235];
      paint(x * pitch + i, y * pitch + j, rgb);
    }
  }
  // A broad shadow on blank paper contains contrast but cannot match a code.
  for (let y = 2 * pitch; y < 3 * pitch; y++) {
    for (let x = 0; x < 2 * pitch; x++) if ((x + y) % 16 < 8) paint(x, y, [198, 198, 198]);
  }
  const matrix = truth.map(row => [...row]);
  matrix[0][0] = null;
  matrix[2][0] = "H2";
  const totals = { F5: 6, H2: 5 };
  const source: PixelSource = { width, height, data };
  const reading: GridReading = {
    grid: { x0: 0, y0: 0, cols, rows, pitchX: pitch, pitchY: pitch, score: 1 },
    matrix, counts: { F5: 5, H2: 6 }, colors: [], emptyCells: 13, backgroundHex: "#ebebeb"
  };
  const legend: LegendReading = { items: [], counts: totals, rawText: "", statedTotal: 11 };
  return { source, reading, legend, totals, truth };
}

describe("reviewPrintedCells", () => {
  it("distinguishes a printed white cell from a shadow on blank paper and recovers a dropped printed color", () => {
    const { source, reading, legend, totals, truth } = chart();
    expect(reviewPrintedCells(source, reading, legend, totals)).toEqual({ matrix: truth, changed: 2 });
    expect(reading.matrix[0][0]).toBeNull();
    expect(reading.matrix[2][0]).toBe("H2");
  });

  it("rejects a candidate when an independently read color count disagrees", () => {
    const { source, reading, legend } = chart();
    const badTotals = { F5: 7, H2: 4 };
    expect(reviewPrintedCells(source, reading, { ...legend, counts: badTotals }, badTotals)).toBeNull();
  });

  it("skips a matrix that already agrees with the legend", () => {
    const { source, reading, legend, totals, truth } = chart();
    expect(reviewPrintedCells(source, { ...reading, matrix: truth }, legend, totals)).toBeNull();
  });
});
