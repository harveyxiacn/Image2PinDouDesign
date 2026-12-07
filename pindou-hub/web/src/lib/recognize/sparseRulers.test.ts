import { expect, it } from "vitest";
import { gridFromSparseRulers } from "./sparseRulers";

const detected = { cols: 42, rows: 53, pitchX: 10, pitchY: 10, x0: 52, y0: 70, score: .62 };

function chart(uniform: boolean, bottom = true) {
  const width = 680, height = 680;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const label = (cx: number, cy: number, digits: number) => {
    const w = uniform ? 5 : digits === 1 ? 5 : 11;
    for (let y = cy - 3; y <= cy + 3; y++) for (let x = cx - (w >> 1); x <= cx + (w >> 1); x++) {
      if (digits > 1 && !uniform && x === cx) continue;
      const at = 4 * (width * y + x);
      data.fill(145, at, at + 3);
    }
  };
  for (const value of [...Array.from({ length: 16 }, (_, i) => i * 4 + 1), 64]) {
    const pos = 25 + 10 * (value - 1), digits = String(value).length;
    label(pos, 9, digits);
    if (bottom) label(pos, 670, digits);
    label(9, pos, digits);
    label(670, pos, digits);
  }
  return { data, width, height };
}

it("rebuilds both axes from opposite sparse ruler labels with an off-cadence endpoint", () => {
  const corrected = gridFromSparseRulers(chart(false), detected);
  expect(corrected).toMatchObject({ cols: 64, rows: 64, pitchX: 10, pitchY: 10 });
  expect(corrected?.x0).toBeCloseTo(20.5);
  expect(corrected?.y0).toBeCloseTo(20.5);
});

it("rejects a single border and repeated decorative marks", () => {
  expect(gridFromSparseRulers(chart(false, false), detected)).toBeNull();
  expect(gridFromSparseRulers(chart(true), detected)).toBeNull();
});
