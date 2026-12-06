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
  }, 60_000);
}

const captioned = new URL("../../../拼豆图/小红书12月/线条小狗对联.jpg", import.meta.url);
const rounded = new URL("../../../拼豆图/小红书12月/吉伊招财猫.jpg", import.meta.url);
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
