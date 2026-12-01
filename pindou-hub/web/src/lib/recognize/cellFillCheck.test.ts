import { expect, it } from "vitest";
import { MARD_PALETTE } from "@engine/palette";
import { checkCellFills } from "./cellFillCheck";
import type { GridReading, LegendReading } from "./types";

it("only transfers a surplus when the printed cell independently supports the deficit", () => {
  const reading: GridReading = {
    grid: { x0: 0, y0: 0, pitchX: 10, pitchY: 10, cols: 2, rows: 1, score: 1 },
    matrix: [["H7", "H7"]], counts: { H7: 2 }, colors: [], emptyCells: 0, backgroundHex: null
  };
  const legend: LegendReading = { items: [], counts: { H7: 1, B8: 1 }, statedTotal: null, rawText: "" };
  const data = new Uint8ClampedArray(20 * 10 * 4);
  const rgb = MARD_PALETTE.find(c => c.code === "B8")!.rgb;
  const src = { width: 20, height: 10, data };
  expect(checkCellFills(src, reading, legend, legend.counts)).toBe(0);
  for (let y = 0; y < 10; y++) for (let x = 10; x < 20; x++) {
    data.set([rgb.r, rgb.g, rgb.b, 255], (y * 20 + x) * 4);
  }
  expect(checkCellFills(src, reading, legend, { H7: 2, B8: 1 })).toBe(0);
  expect(checkCellFills(src, reading, legend, legend.counts)).toBe(1);
  expect(reading.matrix).toEqual([["H7", "B8"]]);
  expect(reading.counts).toEqual(legend.counts);
  expect(checkCellFills(src, reading, legend, legend.counts)).toBe(0);
});
