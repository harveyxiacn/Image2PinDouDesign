import { describe, expect, it } from "vitest";
import { extendGridToRulers, hasMatchingGridRulers } from "./rulerGeometry";
import type { GridDetection, PixelSource } from "./types";

const pitch = 20;
const grid: GridDetection = { x0: 60, y0: 60, pitchX: pitch, pitchY: pitch, cols: 10, rows: 10, score: 0.75 };
const glyphs = [
  ["01110", "00001", "01110", "10000", "11111"],
  ["10001", "10001", "11111", "00001", "00001"]
];

function rulerImage(horizontal: boolean, repeated = false, lined = true, extend = true): PixelSource {
  const width = 340, height = 340;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const point = (x: number, y: number, value: number) => data.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3);
  if (lined) {
    for (let across = 60; across <= 260; across += pitch) {
      for (let along = 20; along <= 320; along += 1) {
        point(horizontal ? along : across, horizontal ? across : along, 220);
      }
    }
  }
  for (let k = extend ? -2 : 0; k < (extend ? 13 : 10); k += 1) {
    const along = 60 + k * pitch;
    const glyph = glyphs[repeated ? 0 : Math.abs(k) % glyphs.length];
    for (const side of [40, 260]) {
      // A digit near the outer boundary can be lost to a watermark on one side.
      if (k === 11 && side === 260) continue;
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          if (glyph[y][x] === "0") continue;
          for (let dy = 0; dy < 2; dy += 1) {
            for (let dx = 0; dx < 2; dx += 1) {
              const px = (horizontal ? along : side) + 5 + 2 * x + dx;
              const py = (horizontal ? side : along) + 5 + 2 * y + dy;
              point(px, py, 45);
            }
          }
        }
      }
    }
  }
  return { width, height, data };
}

describe("extendGridToRulers", () => {
  it("restores missing columns from matching top and bottom labels", () => {
    expect(extendGridToRulers(rulerImage(true), grid)).toEqual({ ...grid, x0: 20, cols: 15 });
  });

  it("restores missing rows from matching left and right labels", () => {
    expect(extendGridToRulers(rulerImage(false), grid)).toEqual({ ...grid, y0: 20, rows: 15 });
  });

  it("keeps the detected bounds when both sides repeat a single code", () => {
    expect(extendGridToRulers(rulerImage(true, true), grid)).toEqual(grid);
  });

  it("keeps the detected bounds when matching marks extend outside the grid lines", () => {
    expect(extendGridToRulers(rulerImage(true, false, false), grid)).toEqual(grid);
  });
});

describe("hasMatchingGridRulers", () => {
  it("validates the origin independently of dimension hints using both ruler pairs", () => {
    const horizontal = rulerImage(true, false, true, false);
    const vertical = rulerImage(false, false, true, false);
    const data = horizontal.data.map((p, i) => Math.min(p, vertical.data[i]));
    const chart = { ...horizontal, data };
    expect(hasMatchingGridRulers(chart, grid)).toBe(true);
    expect(hasMatchingGridRulers(chart, { ...grid, x0: grid.x0 + pitch })).toBe(false);
    expect(hasMatchingGridRulers(horizontal, grid)).toBe(false);
  });
});
