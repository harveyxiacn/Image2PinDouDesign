import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { locateYugiFooterSwatches, resolveYugiSwatchCodes, type YugiSwatch } from "./yugiSwatchCodes";
import { colorOf } from "../palette";
import { printedSwatchCodeCost } from "./printedSwatchCode";

const jpeg = createRequire(import.meta.url)("jpeg-js") as { decode: (bytes: Uint8Array, options: object) => { width: number; height: number; data: Uint8Array } };

const swatch = (code: string, hint?: string): YugiSwatch => {
  const rgb = colorOf(code)!.rgb;
  return { x: 0, y: 0, size: 12, step: 13, rgb: { r: rgb.r + 4, g: rgb.g - 3, b: rgb.b + 2 }, codeHint: hint };
};

describe("game-card footer swatch codes", () => {
  it("keeps pale footer positions by fitting the complete ruler-aligned row", () => {
    const width = 480, height = 340;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    // The sixth chip is white.  A flat-colour component finder cannot see it,
    // so it must be restored from the spacing shared by the visible chips.
    for (let slot = 0; slot < 18; slot += 1) {
      if (slot === 5) continue;
      const left = 10 + slot * 17;
      for (let y = 232; y < 247; y += 1) for (let x = left; x < left + 15; x += 1) {
        const pixel = (y * width + x) * 4;
        data.set([20 + slot, 100, 140, 255], pixel);
      }
    }
    const swatches = locateYugiFooterSwatches({ width, height, data }, { x0: 0, y0: 20, pitchX: 10, pitchY: 10, cols: 20, rows: 20, score: 0.9 });
    expect(swatches).toHaveLength(18);
    expect(swatches[5].rgb.r).toBeGreaterThan(240);
  });

  it("uses two independent OCR anchors to remove a page-wide colour cast", () => {
    const codes = resolveYugiSwatchCodes([swatch("A14", "A14"), swatch("B9", "B9"), swatch("F8")]);
    expect(codes.map((entry) => entry.code)).toEqual(["A14", "B9", "F8"]);
    expect(codes[2].source).toBe("colour");
  });

  it("keeps adjacent ambiguous palette colours unassigned", () => {
    const base = colorOf("H2")!.rgb;
    const codes = resolveYugiSwatchCodes([{ x: 0, y: 0, size: 12, step: 13, rgb: base }]);
    expect(codes[0].source).toBe("ambiguous");
    expect(codes[0].code).toBeNull();
  });

  it("does not assign the same palette code to two unlabelled swatches", () => {
    const codes = resolveYugiSwatchCodes([swatch("A14"), swatch("A14")]);
    expect(codes.filter((entry) => entry.code === "A14")).toHaveLength(1);
  });

  it("can constrain label-free exporter rows to their natural palette order", () => {
    const codes = resolveYugiSwatchCodes([swatch("A6"), swatch("B9"), swatch("F8")], { ordered: true });
    expect(codes.map((entry) => entry.code)).toEqual(["A6", "B9", "F8"]);
  });

  it.skipIf(!existsSync(new URL("../../../../../analysis/gallery31-20261118/final/candidate.json", import.meta.url)))("locates and scores each audited game-card footer without using its legend", () => {
    const hub = fileURLToPath(new URL("../../../../", import.meta.url)), root = resolve(hub, "..");
    const run = JSON.parse(readFileSync(resolve(root, "analysis/gallery31-20261118/final/candidate.json"), "utf8")) as Array<{ name: string; file: string; gridGeometry?: { x0: number; y0: number; pitchX: number; pitchY: number; cols: number; rows: number; score: number } }>;
    const audits = JSON.parse(readFileSync(resolve(root, "analysis/gallery31-20261118/yugioh.json"), "utf8")) as Record<string, { counts: Record<string, number> }>;
    const summary: Array<{ name: string; swatches: number; predicted: number; known: number; hits: number; slotHits: number }> = [];
    const thresholds = new Map([1.45, 3, 5].map((margin) => [margin, { predicted: 0, slotHits: 0 }]));
    for (const [prefix, audit] of Object.entries(audits)) {
      const row = run.find((candidate) => candidate.file.startsWith(prefix));
      expect(row?.gridGeometry, `${prefix} grid`).toBeTruthy();
      // Use the same content-addressed original that the local Hub gives the
      // browser, not the illustrative copy in 拼豆图.
      const decoded = jpeg.decode(readFileSync(resolve(hub, "data/blobs", row!.file)), { useTArray: true, formatAsRGBA: true });
      const source = { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.length) };
      const swatches = locateYugiFooterSwatches(source, row!.gridGeometry!);
      const resolved = resolveYugiSwatchCodes(swatches, { ordered: true, glyphCost: printedSwatchCodeCost(source, swatches) });
      const predicted = resolved.map((entry) => entry.code).filter((code): code is string => !!code);
      const orderedTruth = Object.keys(audit.counts);
      const truth = new Set(orderedTruth);
      summary.push({ name: row!.name, swatches: swatches.length, predicted: predicted.length, known: truth.size, hits: predicted.filter((code) => truth.has(code)).length,
        slotHits: resolved.filter((entry, index) => entry.code === orderedTruth[index]).length });
      for (const [margin, score] of thresholds) {
        const strict = resolveYugiSwatchCodes(swatches, { ordered: true, glyphCost: printedSwatchCodeCost(source, swatches), minPathMargin: margin });
        score.predicted += strict.filter((entry) => entry.code).length;
        score.slotHits += strict.filter((entry, index) => entry.code === orderedTruth[index]).length;
      }
      expect(swatches.length, `${row!.name} footer`).toBeGreaterThanOrEqual(12);
    }
    // Reference data is used only after inference for this regression score.
    // The resolver receives the raw footer pixels and full MARD palette only.
    expect(summary.reduce((total, row) => total + row.slotHits, 0)).toBeGreaterThan(200);
    expect(thresholds.get(5)!.slotHits).toBeGreaterThan(270);
  });
});
