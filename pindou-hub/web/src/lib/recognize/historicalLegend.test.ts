import { describe, expect, it } from "vitest";
import { hasDenseSideLegend, readDenseSideLegend, solveDenseCounts } from "./historicalLegend";
import type { GridDetection, PixelSource } from "./types";

const grid: GridDetection = { x0: 20, y0: 25, pitchX: 15, pitchY: 15, cols: 25, rows: 12, score: 0.8 };
const seed = (value: number, cost = 0) => ({ value, cost });

function strip(missing: Set<number>): PixelSource {
  const width = 440, height = 260;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let k = 0; k < 10; k++) {
    if (missing.has(k)) continue;
    for (let dy = 0; dy < 11; dy++) for (let dx = 0; dx < 11; dx++) {
      const p = ((218 + dy) * width + 15 + k * 40 + dx) * 4;
      data.set([42 + 9 * k, 100, 180, 255], p);
    }
  }
  return { width, height, data };
}

describe("dense side legends", () => {
  it("finds an equally spaced swatch strip containing one near-paper swatch", () => {
    const image = strip(new Set([4]));
    expect(hasDenseSideLegend(image, grid)).toBe(true);
    expect(readDenseSideLegend(image, grid, 240, 10, { C1: 150, C2: 90 })).toBeNull();
  });

  it("ignores isolated colored marks without a supported sequence", () => {
    expect(hasDenseSideLegend(strip(new Set([1, 2, 3, 4, 5, 8])), grid)).toBe(false);
  });
});

describe("descending legend counts", () => {
  it("chooses the least-cost observed labels that exactly equal the printed total", () => {
    expect(solveDenseCounts([[seed(28), seed(24, 0.02)], [seed(17)], [seed(12), seed(16, 0.03)]], 53))
      .toEqual([24, 17, 12]);
  });

  it("rejects totals that require an unobserved number or an increasing legend", () => {
    expect(solveDenseCounts([[seed(28)], [seed(17)], [seed(12)]], 56)).toBeNull();
    expect(solveDenseCounts([[seed(17)], [seed(28)]], 45)).toBeNull();
  });
});
