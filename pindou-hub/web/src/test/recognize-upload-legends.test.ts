import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it } from "vitest";
import { readCaptionedFooter } from "../lib/recognize/captionedFooter";
import { analyzePattern } from "../lib/recognize/assistant";
import { setOcrBackend, terminateOcr } from "../lib/recognize/ocr";
import { createNodeOcrBackend } from "./fixtures";
import truth from "./chart-truth.json";

const jpeg = createRequire(import.meta.url)("jpeg-js");
const cases = truth.charts.filter(chart => chart.file.startsWith("小红书12月/"));

beforeAll(() => setOcrBackend(createNodeOcrBackend()));
afterAll(async () => {
  await terminateOcr();
  setOcrBackend(null);
});

for (const chart of cases) {
  const image = new URL("../../../拼豆图/" + chart.file, import.meta.url);
  it.skipIf(!existsSync(image))(`matches every printed quantity in ${chart.file}`, async () => {
    const decoded = jpeg.decode(readFileSync(image), { useTArray: true, formatAsRGBA: true });
    const result = await analyzePattern({ ...decoded, data: new Uint8ClampedArray(decoded.data) },
      { ocr: true, kitId: "mard-221", dropWhiteRing: true });
    expect(result.counts).toEqual(chart.legend);
    expect(result.grid?.grid).toMatchObject({ cols: chart.cols, rows: chart.rows });
    if (chart.file.endsWith("/羊年对联.jpg")) {
      expect(result.grid?.counts).toEqual(chart.legend);
      expect(result.grid!.matrix[0]).not.toContain("H2");
      expect(result.grid!.grid.y0).toBeGreaterThan(80);
    }
  }, 60_000);
}

const captioned = new URL("../../../拼豆图/小红书12月/线条小狗对联.jpg", import.meta.url);
const rounded = new URL("../../../拼豆图/小红书12月/吉伊招财猫.jpg", import.meta.url);
const appleTree = new URL("../../../../testimage/apple-chiikawa-paired-footer.jpg", import.meta.url);
it.skipIf(!existsSync(appleTree))("reads both rows of the apple-tree chart without merging nearby colours", async () => {
  const decoded = jpeg.decode(readFileSync(appleTree), { useTArray: true, formatAsRGBA: true });
  const result = await analyzePattern({ ...decoded, data: new Uint8ClampedArray(decoded.data) },
    { ocr: true, kitId: "mard-221", dropWhiteRing: true });
  expect(result.grid?.grid).toMatchObject({ cols: 80, rows: 104 });
  // The labelled ruler itself is one cell wide. First bead starts inside the ruler at (97, 213).
  expect(result.grid!.grid.x0).toBeCloseTo(97, 0);
  expect(result.grid!.grid.y0).toBeCloseTo(213, 0);
  expect(result.counts).toEqual({
    A1: 383, A2: 110, A3: 13, A17: 74, A19: 127, A20: 39, A21: 221, A25: 367, A26: 40,
    B11: 52, B16: 22, B17: 86, B29: 4, C6: 17, C13: 23, C24: 54, E2: 13, E12: 11,
    F2: 6, F3: 1079, F5: 137, F10: 291, F13: 13, F14: 35, F15: 42, F18: 15, F22: 44,
    F25: 179, G1: 47, G3: 162, G6: 4, G7: 50, G18: 113, G20: 454, H1: 499, H2: 477, H18: 126
  });
  expect(result.legend?.counts).toEqual(result.counts);
  expect(result.legend?.verifiedPrint).toBe(true);
}, 60_000);

it.skipIf(!existsSync(rounded))("does not certify an incorrect code when complete footer entries change order", async () => {
  const decoded = jpeg.decode(readFileSync(rounded), { useTArray: true, formatAsRGBA: true });
  const data = new Uint8ClampedArray(decoded.data);
  // Exchange the complete red chips and their quantities. The chart still calls for the same beads.
  for (let y = 1214; y < 1270; y++) {
    const left = (y * decoded.width + 344) * 4;
    const right = left + 37 * 4;
    data.set(decoded.data.subarray(right, right + 37 * 4), left);
    data.set(decoded.data.subarray(left, left + 37 * 4), right);
  }
  const result = await analyzePattern({ ...decoded, data }, { ocr: true, kitId: "mard-221" });
  if (result.legend?.verifiedPrint) expect(result.counts).toEqual(cases.find(chart => chart.file.includes("吉伊"))!.legend);
}, 60_000);

it.skipIf(!existsSync(captioned))("rejects a captioned footer with the printed bead total obscured", async () => {
  const decoded = jpeg.decode(readFileSync(captioned), { useTArray: true, formatAsRGBA: true });
  const data = new Uint8ClampedArray(decoded.data);
  // Mask only the bead-total field on the test image. The stock-kit field below remains legible.
  for (let y = 1578; y < 1599; y++) {
    data.fill(255, (y * decoded.width + 90) * 4, (y * decoded.width + 153) * 4);
  }
  expect(await readCaptionedFooter({ ...decoded, data }, new AbortController().signal)).toBeNull();
}, 60_000);
