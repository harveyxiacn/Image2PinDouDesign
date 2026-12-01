import { describe, expect, it } from "vitest";
import { hasIncompleteRoundedLegend, preserveRoundedLegendCounts } from "./rulerSwatchLegend";
import type { GridReading, LegendReading, PixelSource } from "./types";

function fixture(printed: boolean): { source: PixelSource; reading: GridReading; legend: LegendReading } {
  const width = 480, height = 395;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let slot = 0; slot < 15; slot++) {
    const x = 8 + 28 * slot;
    for (let y = 346; y < 372; y++) for (let i = x; i < x + 26; i++) {
      data.set([60 + slot * 5, 110, 130, 255], (y * width + i) * 4);
    }
    if (printed) for (let y = 377; y < 383; y++) for (let i = x + 10; i < x + 14; i++) {
      data.set([22, 22, 22, 255], (y * width + i) * 4);
    }
  }
  const reading: GridReading = {
    grid: { x0: 0, y0: 0, pitchX: 16, pitchY: 16, cols: 30, rows: 20, score: 0.8 },
    counts: { H2: 420, H7: 179 }, inkChart: true, backgroundInkFrac: 0.95,
    backgroundAssigned: { code: "H2", cells: 420 },
    matrix: [], colors: [], emptyCells: 1, backgroundHex: "#ffffff"
  };
  const legend: LegendReading = { counts: { H2: 5, H7: 170 }, items: [], statedTotal: null, rawText: "" };
  return { source: { width, height, data }, reading, legend };
}

describe("incomplete rounded swatch legends", () => {
  it("flags an OCR tally far below a printed grid when the swatches have a separate quantity line", () => {
    const { source, reading, legend } = fixture(true);
    expect(hasIncompleteRoundedLegend(source, reading, legend)).toBe(true);
  });

  it("preserves a reliable tally and a palette with no printed quantity line", () => {
    const { source, reading, legend } = fixture(true);
    expect(hasIncompleteRoundedLegend(source, reading, { ...legend, statedTotal: 175 })).toBe(false);
    expect(hasIncompleteRoundedLegend(source, reading, { ...legend, counts: { H2: 420, H7: 179 } })).toBe(false);
    expect(hasIncompleteRoundedLegend(source, reading, legend, { H2: 420, H7: 170 })).toBe(false);
    expect(hasIncompleteRoundedLegend(fixture(false).source, reading, legend)).toBe(false);
  });

  it("preserves an observed quantity only when the isolated shape under its matching swatch supports it", () => {
    const { source, reading, legend } = fixture(false);
    const glyph = ["01110", "10001", "00001", "00010", "00100", "01000", "11111"];
    for (let y = 0; y < glyph.length; y++) for (let x = 0; x < glyph[0].length; x++) {
      if (glyph[y][x] === "1") source.data.set([14, 14, 14, 255], ((377 + y) * source.width + 18 + x) * 4);
    }
    const colors = { C12: { r: 60, g: 110, b: 130 } };
    expect(preserveRoundedLegendCounts(source, reading, { ...legend, colors, counts: { C12: 2 } }).C12).toBe(2);
    expect(preserveRoundedLegendCounts(source, reading, { ...legend, colors, counts: { C12: 42 } }).C12).toBeUndefined();
  });
});
