import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it } from "vitest";
import { countMatrixColors } from "../matrixEdit";
import { analyzePattern } from "./assistant";
import { reviewFramedPrototypeGrid } from "./framedGrid";
import { setOcrBackend, terminateOcr } from "./ocr";
import type { GridDetection, GridReading, PixelSource } from "./types";
import { createNodeOcrBackend } from "../../test/fixtures";

const jpeg = createRequire(import.meta.url)("jpeg-js");
const apple = new URL("../../../../../testimage/apple-chiikawa-paired-footer.jpg", import.meta.url);
const options = { ocr: true, kitId: "mard-221", dropWhiteRing: true } as const;

function decode(): PixelSource {
  const image = jpeg.decode(readFileSync(apple), { useTArray: true, formatAsRGBA: true });
  return { ...image, data: new Uint8ClampedArray(image.data) };
}

function first(matrix: Array<Array<string | null>>, code: string): [number, number] {
  for (let y = 0; y < matrix.length; y += 1) {
    const x = matrix[y].indexOf(code);
    if (x >= 0) return [y, x];
  }
  throw new Error(`missing ${code}`);
}

/** Copy only the printed bead interior: rulers and the footer evidence remain untouched. */
function replaceInterior(src: PixelSource, grid: GridDetection, target: [number, number], donor: [number, number]): PixelSource {
  const data = new Uint8ClampedArray(src.data);
  for (let fy = 0.14; fy < 0.86; fy += 0.07) for (let fx = 0.14; fx < 0.86; fx += 0.07) {
    const sx = Math.round(grid.x0 + (donor[1] + fx) * grid.pitchX);
    const sy = Math.round(grid.y0 + (donor[0] + fy) * grid.pitchY);
    const tx = Math.round(grid.x0 + (target[1] + fx) * grid.pitchX);
    const ty = Math.round(grid.y0 + (target[0] + fy) * grid.pitchY);
    data.set(src.data.subarray((sy * src.width + sx) * 4, (sy * src.width + sx + 1) * 4), (ty * src.width + tx) * 4);
  }
  return { ...src, data };
}

beforeAll(() => setOcrBackend(createNodeOcrBackend()));
afterAll(async () => { await terminateOcr(); setOcrBackend(null); });

it.skipIf(!existsSync(apple))("classifies the framed apple chart from same-image glyphs and observes a one-cell change", async () => {
  const source = decode();
  const result = await analyzePattern(source, options);
  expect(result.grid?.grid).toMatchObject({ cols: 80, rows: 104 });
  expect(result.legend).not.toBeNull();
  expect(result.grid!.counts).toEqual(result.legend!.counts);
  const counts = countMatrixColors(result.grid!.matrix);
  expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(5429);
  expect(Object.keys(counts).sort()).toEqual(Object.keys(result.legend!.counts).sort());
  const h1 = first(result.grid!.matrix, "H1");
  const h2 = first(result.grid!.matrix, "H2");
  const alteredSource = replaceInterior(source, result.grid!.grid, h1, h2);
  const alteredResult = await analyzePattern(alteredSource, options);
  const changedCounts = countMatrixColors(alteredResult.grid!.matrix);
  expect(alteredResult.grid!.matrix[h1[0]][h1[1]]).toBe("H2");
  expect(changedCounts.H1).toBe(counts.H1 - 1);
  expect(changedCounts.H2).toBe(counts.H2 + 1);
}, 180_000);

it.skipIf(!existsSync(apple))("does not run framed OCR when OCR or cell-code reading is disabled", async () => {
  const disabledOcr = await analyzePattern(decode(), { ...options, ocr: false });
  expect(disabledOcr.steps.some(step => step.id === "framed-glyphs")).toBe(false);

  const disabledCells = await analyzePattern(decode(), { ...options, cellCodes: false });
  expect(disabledCells.steps.some(step => step.id === "framed-glyphs")).toBe(false);
}, 120_000);

it("keeps a rare code when a dense framed classifier lacks independent seeds", () => {
  const codes = [...Array.from({ length: 24 }, (_, i) => `C${i}`), "R1"];
  const labels = codes.flatMap(code => Array.from({ length: code === "R1" ? 2 : 24 }, () => code));
  const pitch = 12, width = labels.length * pitch, data = new Uint8ClampedArray(width * pitch * 4).fill(255);
  labels.forEach((code, x) => {
    const i = codes.indexOf(code), rgb = [(37 * i) % 251, (83 * i) % 251, (149 * i) % 251];
    for (let y = 0; y < pitch; y += 1) for (let xx = 0; xx < pitch; xx += 1) {
      const p = (y * width + x * pitch + xx) * 4;
      const ink = y >= 3 && y <= 8 && xx >= 3 && xx <= 7 && ((i + 1) & (1 << (xx - 3))) !== 0;
      for (let channel = 0; channel < 3; channel += 1) {
        data[p + channel] = ink ? 255 - rgb[channel] : rgb[channel];
      }
    }
  });
  const initial = [...labels];
  initial[0] = "C1";
  const reading: GridReading = {
    inkChart: true, counts: countMatrixColors([initial]), colors: [], emptyCells: 0, backgroundHex: null,
    grid: { x0: 0, y0: 0, pitchX: pitch, pitchY: pitch, cols: labels.length, rows: 1, score: 1 }, matrix: [initial]
  };
  const result = reviewFramedPrototypeGrid({ width, height: pitch, data }, reading);
  expect(result?.changed).toBe(1);
  expect(result?.matrix[0]).toEqual(labels);
});
