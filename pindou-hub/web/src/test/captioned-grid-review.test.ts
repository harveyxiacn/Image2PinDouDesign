import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it } from "vitest";
import { countMatrixColors } from "../lib/matrixEdit";
import { analyzePattern } from "../lib/recognize/assistant";
import { setOcrBackend, terminateOcr } from "../lib/recognize/ocr";
import type { GridDetection, PixelSource } from "../lib/recognize/types";
import { createNodeOcrBackend } from "./fixtures";

const jpeg = createRequire(import.meta.url)("jpeg-js");
const dog = new URL("../../../拼豆图/小红书12月/线条小狗对联.jpg", import.meta.url);

const printed = {
  F15: 3071, H7: 2101, A8: 1024, H2: 887, A18: 330,
  A26: 282, H16: 201, G10: 168, H9: 144, A13: 115,
  F11: 53, F8: 52, F6: 36, B5: 22, B23: 21
};

const options = { ocr: true, kitId: "mard-221", dropWhiteRing: true } as const;

function decoded(): PixelSource {
  const image = jpeg.decode(readFileSync(dog), { useTArray: true, formatAsRGBA: true });
  return { ...image, data: new Uint8ClampedArray(image.data) };
}

/** Replace just the bead interior. Rulers, footer and all printed quantities are untouched. */
function replaceInterior(source: PixelSource, grid: GridDetection, target: [number, number], donor: [number, number]): PixelSource {
  const data = new Uint8ClampedArray(source.data);
  const [targetRow, targetCol] = target;
  const [donorRow, donorCol] = donor;
  const x0 = Math.ceil(0.12 * grid.pitchX), x1 = Math.floor(0.88 * grid.pitchX);
  const y0 = Math.ceil(0.12 * grid.pitchY), y1 = Math.floor(0.88 * grid.pitchY);
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
    const sx = Math.round(grid.x0 + donorCol * grid.pitchX + x);
    const sy = Math.round(grid.y0 + donorRow * grid.pitchY + y);
    const tx = Math.round(grid.x0 + targetCol * grid.pitchX + x);
    const ty = Math.round(grid.y0 + targetRow * grid.pitchY + y);
    const from = (sy * source.width + sx) * 4;
    const to = (ty * source.width + tx) * 4;
    data.set(source.data.subarray(from, from + 4), to);
  }
  return { ...source, data };
}

beforeAll(() => setOcrBackend(createNodeOcrBackend()));
afterAll(async () => {
  await terminateOcr();
  setOcrBackend(null);
});

it.skipIf(!existsSync(dog))("keeps a sparse-ruler chart in grid mode when its footer is cropped off", async () => {
  const original = decoded();
  const height = 1455;
  const source = { ...original, height, data: original.data.slice(0, original.width * height * 4) };
  const result = await analyzePattern(source, options);
  expect(result.isChart).not.toBe(false);
  expect(result.method).toBe("grid");
  expect(result.legend).toBeNull();
  expect(result.grid?.grid).toMatchObject({ cols: 104, rows: 104 });
  const counts = countMatrixColors(result.grid!.matrix);
  expect(result.grid!.counts).toEqual(counts);
  expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(8507);
}, 120_000);

it.skipIf(!existsSync(dog))("keeps the captioned dog grid independently countable after a single real-cell edit", async () => {
  const source = decoded();
  const original = await analyzePattern(source, options);
  expect(original.counts).toEqual(printed);
  expect(original.legend?.counts).toEqual(printed);
  expect(original.grid?.grid).toMatchObject({ cols: 104, rows: 104 });
  expect(original.grid).not.toBeNull();

  const grid = original.grid!;
  expect(grid.matrix).toHaveLength(104);
  expect(grid.matrix.every(row => row.length === 104)).toBe(true);
  expect(countMatrixColors(grid.matrix)).toEqual(grid.counts);
  expect(grid.counts).toEqual(printed);
  // Independent, visible cells across the top, body and edge of the printed grid (zero-based row/column).
  expect([
    grid.matrix[2][31], grid.matrix[1][30], grid.matrix[5][22],
    grid.matrix[32][15], grid.matrix[7][22]
  ]).toEqual(["F15", "H7", "A8", "H2", "B23"]);
  expect(original.checks).toHaveLength(Object.keys(printed).length);
  for (const check of original.checks ?? []) {
    expect(check.legend).toBe(printed[check.code as keyof typeof printed]);
    expect(check.read).toBe(printed[check.code as keyof typeof printed]);
    expect(check.status).toBe("ok");
  }

  const f15: [number, number] = [2, 31];
  const h7: [number, number] = [1, 30];
  const changed = await analyzePattern(replaceInterior(source, grid.grid, f15, h7), options);
  expect(changed.legend?.counts).toEqual(printed);
  expect(changed.grid?.grid).toMatchObject({ cols: 104, rows: 104 });
  expect(changed.grid).not.toBeNull();
  expect(changed.grid!.matrix[f15[0]][f15[1]]).toBe("H7");
  expect(changed.grid!.counts.F15).toBe(printed.F15 - 1);
  expect(changed.grid!.counts.H7).toBe(printed.H7 + 1);
  for (const code of Object.keys(printed).filter(code => code !== "F15" && code !== "H7")) {
    expect(changed.grid!.counts[code]).toBe(printed[code as keyof typeof printed]);
  }
  expect(countMatrixColors(changed.grid!.matrix)).toEqual(changed.grid!.counts);
  const changedChecks = Object.fromEntries((changed.checks ?? []).map(check => [check.code, check]));
  expect(changedChecks.F15).toMatchObject({ legend: printed.F15, read: printed.F15 - 1 });
  expect(changedChecks.H7).toMatchObject({ legend: printed.H7, read: printed.H7 + 1 });
}, 180_000);
