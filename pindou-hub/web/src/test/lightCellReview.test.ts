import { describe, expect, it } from "vitest";
import { reviewLightCells } from "../lib/recognize/lightCellReview";
import type { Counts, GridReading, LegendReading } from "../lib/recognize/types";

const PITCH = 24;
const COLORS = {
  H2: { r: 251, g: 251, b: 251 },
  H21: { r: 252, g: 248, b: 227 },
  D16: { r: 226, g: 224, b: 238 },
  H7: { r: 12, g: 12, b: 12 },
  C7: { r: 70, g: 112, b: 190 }
};
type Swatch = keyof typeof COLORS;
type Tile = Swatch | "paper" | "watermark";

function makeReading(art: Tile[][], matrix: GridReading["matrix"], totals: Counts) {
  const cols = art[0].length, rows = art.length;
  const width = cols * PITCH, height = rows * PITCH;
  const data = new Uint8ClampedArray(width * height * 4);
  art.forEach((row, cy) => row.forEach((tile, cx) => {
    const rgb = tile === "paper" || tile === "watermark" ? { r: 237, g: 238, b: 241 } : COLORS[tile];
    for (let y = 0; y < PITCH; y += 1) for (let x = 0; x < PITCH; x += 1) {
      const dark = tile === "H21" ? y >= 10 && y <= 13 && x >= 6 && x <= 18
        : tile === "H2" || tile === "D16" ? x >= 10 && x <= 13 && y >= 6 && y <= 18 : false;
      const marked = tile === "watermark" && Math.abs(x - y) < 2;
      const at = ((cy * PITCH + y) * width + cx * PITCH + x) * 4;
      data.set(dark ? [35, 35, 35, 255] : marked ? [185, 185, 187, 255] : [rgb.r, rgb.g, rgb.b, 255], at);
    }
  }));
  const counts: Counts = {};
  for (const code of matrix.flat()) if (code) counts[code] = (counts[code] ?? 0) + 1;
  const reading: GridReading = {
    grid: { cols, rows, x0: 0, y0: 0, pitchX: PITCH, pitchY: PITCH, score: 0.85 },
    matrix, counts, colors: [], emptyCells: rows * cols - Object.values(counts).reduce((sum, n) => sum + n, 0),
    backgroundHex: "#e2f1f9", inkChart: true
  };
  const legend: LegendReading = { counts: totals, colors: COLORS, items: [], statedTotal: null, rawText: "" };
  return { src: { width, height, data }, reading, legend };
}

describe("reviewLightCells", () => {
  it("uses the majority glyph for similar swatches and keeps the input matrix intact", () => {
    const art: Swatch[][] = [Array<Swatch>(12).fill("H2"), Array<Swatch>(12).fill("H21"), Array<Swatch>(12).fill("H7")];
    const matrix = art.map((row) => [...row]);
    matrix[0][1] = "H21";
    matrix[1][2] = matrix[1][3] = "H2";
    const totals = { H2: 12, H21: 12, H7: 12 };
    const { src, reading, legend } = makeReading(art, matrix, totals);
    expect(reviewLightCells(src, reading, legend, totals)).toEqual({ matrix: art, changed: 3 });
    expect(reading.matrix[1][2]).toBe("H2");
    expect(reviewLightCells(src, reading, legend, { ...totals, H2: 11, H21: 13 })).toBeNull();
  });

  it("drops low contrast watermark ink on adjacent paper only when the number of cells closes", () => {
    const art: Tile[][] = [
      Array<Tile>(12).fill("D16"),
      ["paper", "paper", "paper", "watermark", "paper", "paper", "paper", "paper", "paper", "paper", "H7", "C7"],
      Array<Tile>(12).fill("paper")
    ];
    const matrix = art.map((row) => row.map((c) => c === "paper" ? null : c === "watermark" ? "D16" : c));
    const totals = { D16: 12, H7: 1, C7: 1 };
    const { src, reading, legend } = makeReading(art, matrix, totals);
    const result = reviewLightCells(src, reading, legend, totals);
    expect(result?.changed).toBe(1);
    expect(result?.matrix[1][3]).toBeNull();
    const unsupported = { ...totals, D16: 11 };
    expect(reviewLightCells(src, reading, { ...legend, counts: unsupported }, unsupported)).toBeNull();
  });
});
