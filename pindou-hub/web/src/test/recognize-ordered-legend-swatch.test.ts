import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { analyzePattern } from "../lib/recognize/assistant";
import { setOcrBackend, terminateOcr } from "../lib/recognize/ocr";
import { createNodeOcrBackend, downscaleArea } from "./fixtures";

const chart = new URL("../../../拼豆图/招财猫-mard221-镜像.jpg", import.meta.url);

it.skipIf(!existsSync(chart))("distinguishes the two ambiguous codes using the printed legend", async () => {
  vi.stubEnv("PH_OCR_SCALE", "auto");
  setOcrBackend(createNodeOcrBackend());
  try {
    const jpeg = createRequire(import.meta.url)("jpeg-js");
    const decoded = jpeg.decode(readFileSync(chart), { useTArray: true, formatAsRGBA: true });
    const full = { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data) };
    const result = await analyzePattern(downscaleArea(full, 2400), {
      ocr: true, enhance: "auto", dropWhiteRing: true, ocrSource: full
    });
    const { E15, E17, G5, G9 } = result.counts;
    expect({ E15, E17, G5, G9 }).toEqual({ E15: 38, E17: undefined, G5: expect.any(Number), G9: undefined });
    expect(Math.abs(G5 - 26)).toBeLessThanOrEqual(1);
  } finally {
    await terminateOcr();
    setOcrBackend(null);
    vi.unstubAllEnvs();
  }
}, 60_000);
