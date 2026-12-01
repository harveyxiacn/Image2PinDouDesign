import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { buildDigitPrototypes, readSwatchQuantities, type QuantitySwatch } from "./swatchQuantities";
import type { PixelSource } from "./types";
import { locateYugiFooterSwatches } from "./yugiSwatchCodes";

const jpeg = createRequire(import.meta.url)("jpeg-js") as { decode: (bytes: Uint8Array, options: object) => { width: number; height: number; data: Uint8Array } };

const strokes = [
  "01110 10001 10001 10001 10001 10001 01110", "00100 01100 00100 00100 00100 00100 01110",
  "01110 10001 00001 00010 00100 01000 11111", "01110 10001 00001 00110 00001 10001 01110",
  "10010 10010 10010 11111 00010 00010 00010", "11111 10000 10000 11110 00001 10001 01110",
  "01110 10001 10000 11110 10001 10001 01110", "11111 00001 00010 00010 00100 01000 01000",
  "01110 10001 10001 01110 10001 10001 01110", "01110 10001 10001 01111 00001 10001 01110"
].map((row) => row.replaceAll(" ", ""));

function fixture(values: number[]): { source: PixelSource; swatches: QuantitySwatch[] } {
  const width = 260, height = 75, data = new Uint8ClampedArray(width * height * 4).fill(255);
  const put = (x: number, y: number, v: number) => data.set([v, v, v, 255], (y * width + x) * 4);
  const swatches = values.map((value, index) => {
    const x = 24 + index * 52;
    for (let y = 12; y < 32; y++) for (let xx = x - 10; xx <= x + 10; xx++) put(xx, y, 110);
    const text = String(value);
    for (let n = 0; n < text.length; n++) for (let y = 0; y < 7; y++) for (let xx = 0; xx < 5; xx++) if (strokes[Number(text[n])][y * 5 + xx] === "1") put(x - Math.round(text.length * 3) + n * 6 + xx, 37 + y, 10);
    return { x, y: 12, size: 20, step: 48 };
  });
  return { source: { width, height, data }, swatches };
}

describe("swatch quantities", () => {
  it("reads aligned one- to three-digit printed quantities", () => {
    const { source, swatches } = fixture([7, 42, 319]);
    const result = readSwatchQuantities(source, swatches, []);
    expect(result.map((item) => item.alternatives[0])).toEqual([7, 42, 319]);
    expect(result.map((item) => item.value)).toEqual([7, 42, 319]);
  });

  it("does not invent a number from an empty quantity crop", () => {
    const { source, swatches } = fixture([7]);
    for (let y = 37; y < 45; y++) for (let x = 0; x < source.width; x++) source.data.set([255, 255, 255, 255], (y * source.width + x) * 4);
    expect(readSwatchQuantities(source, swatches, [])[0].value).toBeNull();
  });

  it.skipIf(!existsSync(new URL("../../../../../analysis/gallery31-20261118/final/candidate.json", import.meta.url)))("reports conservative quantity evidence for the eight audited game-card footers", () => {
    const hub = fileURLToPath(new URL("../../../../", import.meta.url));
    const run = JSON.parse(readFileSync(resolve(hub, "../analysis/gallery31-20261118/final/candidate.json"), "utf8")) as Array<{ name: string; file: string; gridGeometry?: import("./types").GridDetection }>;
    const audits = JSON.parse(readFileSync(resolve(hub, "../analysis/gallery31-20261118/yugioh.json"), "utf8")) as Record<string, { counts: Record<string, number> }>;
    const calibration = JSON.parse(readFileSync(resolve(hub, "../analysis/gallery31-20261118/final/00r-reference.json"), "utf8")) as Record<string, { counts: Record<string, number> }>;
    const reference = Object.entries(calibration)[0];
    const calibrationRow = run.find((candidate) => candidate.file.startsWith(reference[0]));
    expect(calibrationRow?.gridGeometry).toBeTruthy();
    const calibrationImage = jpeg.decode(readFileSync(resolve(hub, "data/blobs", calibrationRow!.file)), { useTArray: true, formatAsRGBA: true });
    const calibrationSource = { width: calibrationImage.width, height: calibrationImage.height, data: new Uint8ClampedArray(calibrationImage.data.buffer, calibrationImage.data.byteOffset, calibrationImage.data.length) };
    const prototypes = buildDigitPrototypes(calibrationSource, locateYugiFooterSwatches(calibrationSource, calibrationRow!.gridGeometry!), Object.values(reference[1].counts));
    expect(prototypes.filter(Boolean)).toHaveLength(10);
    const summary: Array<{ file: string; located: number; audited: number; accepted: number; hits: number; trainedAccepted: number; trainedHits: number; trainedStrictAccepted: number; trainedStrictHits: number; strictAccepted: number; strictHits: number; misses: Array<[number, number, number, number]> }> = [];
    for (const [prefix, audit] of Object.entries(audits)) {
      const row = run.find((candidate) => candidate.file.startsWith(prefix));
      expect(row?.gridGeometry).toBeTruthy();
      const decoded = jpeg.decode(readFileSync(resolve(hub, "data/blobs", row!.file)), { useTArray: true, formatAsRGBA: true });
      const source = { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.length) };
      const readings = readSwatchQuantities(source, locateYugiFooterSwatches(source, row!.gridGeometry!));
      const trained = readSwatchQuantities(source, locateYugiFooterSwatches(source, row!.gridGeometry!), prototypes);
      expect(readings.map((reading) => reading.value)).toEqual(trained.map((reading) => reading.value));
      const expected = Object.values(audit.counts);
      const accepted = readings.filter((reading) => reading.confident);
      const hits = readings.filter((reading) => reading.confident && reading.value === expected[reading.index]).length;
      const strict = readings.filter((reading) => reading.confidence >= .9);
      const strictHits = strict.filter((reading) => reading.alternatives[0] === expected[reading.index]).length;
      const misses = readings.filter((reading) => reading.confident && reading.value !== expected[reading.index])
        .map((reading) => [reading.index, reading.value!, expected[reading.index], Math.round(reading.confidence * 100)] as [number, number, number, number]);
      const trainedAccepted = trained.filter((reading) => reading.confident);
      const trainedHits = trained.filter((reading) => reading.confident && reading.value === expected[reading.index]).length;
      const trainedStrict = trained.filter((reading) => reading.confidence >= .9);
      const trainedStrictHits = trainedStrict.filter((reading) => reading.alternatives[0] === expected[reading.index]).length;
      summary.push({ file: prefix, located: readings.length, audited: expected.length, accepted: accepted.length, hits, trainedAccepted: trainedAccepted.length, trainedHits, trainedStrictAccepted: trainedStrict.length, trainedStrictHits, strictAccepted: strict.length, strictHits, misses });
    }
    console.info("yugi footer quantity probe", JSON.stringify(summary));
    const strictAccepted = summary.reduce((total, row) => total + row.trainedStrictAccepted, 0);
    const strictHits = summary.reduce((total, row) => total + row.trainedStrictHits, 0);
    // The typeface source is the independently transcribed 00R export. This
    // guards the only mode consumers may auto-apply: high-confidence evidence.
    expect(strictAccepted).toBeGreaterThanOrEqual(100);
    expect(strictHits).toBe(strictAccepted);
  });
});
