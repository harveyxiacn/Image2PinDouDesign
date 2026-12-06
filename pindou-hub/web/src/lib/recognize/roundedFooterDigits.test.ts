import { expect, it } from "vitest";
import { readRoundedQuantity } from "./roundedFooterDigits";

const glyphs = [
  ["011110", "100001", "000001", "000010", "000100", "001000", "010000", "111111"],
  ["011110", "100001", "100001", "011110", "011110", "100001", "100001", "011110"],
  ["011111", "010000", "010000", "011110", "000011", "000001", "100001", "011110"]
];

it("reads a new quantity assembled from individual printed digits", () => {
  const width = 32, height = 14;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  glyphs.forEach((glyph, i) => glyph.forEach((row, y) => [...row].forEach((pixel, x) => {
    if (pixel === "1") {
      const offset = ((y + 3) * width + x + 4 + i * 8) * 4;
      data.fill(20, offset, offset + 3);
    }
  })));
  const box = { x: 0, y: 0, width, height };
  expect(readRoundedQuantity({ width, height, data }, box)).toBe(285);
  const faded = data.map((v, i) => i % 4 === 3 ? v : 82 + v * 0.46);
  expect(readRoundedQuantity({ width, height, data: faded }, box)).toBe(285);
  data.fill(255);
  expect(readRoundedQuantity({ width, height, data }, box)).toBeNull();
});
