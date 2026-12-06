import { expect, it } from "vitest";
import { MARD_PALETTE } from "@engine/palette";
import { analyzePattern } from "../lib/recognize/assistant";
import { reviewReasonsFor } from "../lib/batch";
import { parseHeaderText } from "../lib/recognize/legend";
import { relabelGuessedLegend } from "../lib/recognize/legendRelabel";
import { coerceInvisibleWhiteVotes, renamePaperWhiteToH2 } from "../lib/recognize/nearWhiteVotes";
import { readGlyphCodes } from "../lib/recognize/glyph";
import { applyOrderedLegend, codeKey, solveOrderedLegend } from "../lib/recognize/orderedLegend";
import { capOverallConfidence, legendGridGap } from "../lib/recognize/trust";
import { buildChart } from "./fixtures";
import type { AnalyzeResult, ColorCluster, GridReading, LegendReading } from "../lib/recognize/types";

it("distinguishes a chart's named colours from an explicitly printed kit", () => {
  expect(parseHeaderText("MARD 48 色 · 1806 颗")).toMatchObject({ colors: 48, total: 1806 });
  expect(parseHeaderText("MARD 48 色 · 1806 颗").kit).toBeUndefined();
  expect(parseHeaderText("MARD 221 色").kit).toBeUndefined();
  expect(parseHeaderText("Mard221").kit).toBe("mard-221");
  expect(parseHeaderText("mard 120").kit).toBeUndefined();
  expect(parseHeaderText("Artkal · 48 色 · 1806 颗")).toMatchObject({ nonMard: true, colors: 48 });
});

it("preserves a clearly closer colour absent from the selected kit on a chart without a legend", async () => {
  const chart = buildChart({ cols: 12, rows: 12, pitch: 16, codes: ["ZG6", "M12"], emptyFrac: 0, solidBorder: true });
  const result = await analyzePattern(chart.src, { ocr: false, kitId: "mard-24", forceCols: 12, forceRows: 12, treatBackgroundAsEmpty: false });
  expect(result.counts.ZG6).toBeGreaterThan(0);
  expect(Object.values(result.counts).reduce((a, b) => a + b, 0)).toBe(144);
});

const clean = { confidence: 1, capacityBad: false, headerBad: false, sizeBad: false, comparableDiffs: 0, materialDiffs: 0, cellCoverage: 1, legendUsed: true, reading: true };

it("caps confidence when colour names were inferred", () => {
  const capped = (inferredShare: number, ordered = false) => capOverallConfidence({ ...clean, inferredShare, ordered } as typeof clean);
  expect(capped(0.25)).toBe(0.85);
  expect(capped(0.26)).toBe(0.7);
  expect(capped(0, true)).toBe(0.7);
});

it("includes guesses, renames and the affected paper-white cell count in review reasons", () => {
  const result = {
    ...clean, counts: { H2: 9 }, method: "legend", diff: [], source: { width: 1, height: 1 },
    steps: [{ id: "legend-guessed", detail: "图例靠颜色猜" }, { id: "legend-relabel", detail: "已校正图例" }, { id: "paper-white", detail: "9 格按白豆 H2 计算" }]
  } as unknown as AnalyzeResult;
  const reasons = reviewReasonsFor(result);
  expect(reasons).toHaveLength(3);
  expect(reasons.some((reason) => reason.includes("9 格"))).toBe(true);
});

it("requires at least four paired quantities for a material-share warning", () => {
  const diff = [{ code: "A1", legend: 25, grid: 8 }, { code: "A2", legend: 10, grid: 0 }];
  expect(legendGridGap(diff).materialShare).toBe(0);
});

it("can compare paired quantities without counting missing legend quantities as a total mismatch", () => {
  const diff = Array.from({ length: 4 }, (_, i) => ({ code: `A${i + 1}`, legend: 5, grid: 20 }));
  expect(legendGridGap(diff, null)).toEqual({ materialShare: 1, totalGap: 0 });
});

const sample = MARD_PALETTE.slice().sort((a, b) => codeKey(a.code) - codeKey(b.code));
function orderedInputs(n: number) {
  const selected = sample.filter((_, i) => i % 4 === 0).slice(0, n);
  const chips = selected.map((colour, i) => ({ x: (i % 10) * 35, y: Math.floor(i / 10) * 35, width: 24, height: 24, rgb: colour.rgb, count: 21, code: colour.code, guessed: false }));
  const groups = selected.map((colour, i) => ({
    id: i, rgb: colour.rgb, count: 21, members: [i],
    ranks: [colour, ...selected.filter((item) => item !== colour).slice(0, 13)].map((item, j) => ({ code: item.code, comb: 0.8 - j * 0.01, corr: 0.81 - j * 0.01, de: j * 0.4, ratio: 1.05 }))
  }));
  return { chips, groups, ranks: Object.fromEntries(groups.map((g) => [g.id, g.ranks])) };
}

it.each([6, 8, 12])("rejects reordered printed legends with %i chips", (count) => {
  const { chips, groups, ranks } = orderedInputs(count);
  const misplaced = chips.map((c, i) => ({ ...c, code: chips[(i + 3) % count].code }));
  expect(applyOrderedLegend(misplaced, groups, ranks, [], {}, null)).toBeNull();
  const shuffled = chips.map(({ x, y }, i) => ({ ...chips[(i + 3) % count], x, y }));
  expect(applyOrderedLegend(shuffled, groups, ranks, [], {}, null)).toBeNull();
});

it("keeps adjacent similar swatches and merges overlapping detections", () => {
  const { chips, groups } = orderedInputs(8);
  chips[1] = { ...chips[1], rgb: chips[0].rgb };
  chips.push({ ...chips[0], x: chips[0].x + 3 });
  const result = solveOrderedLegend(chips, groups, null);
  expect(result.dup).toEqual({ 8: 0 });
});

it("solves a 50-chip sorted legend with a competitive candidate set in under 200 ms", () => {
  const { chips, groups, ranks } = orderedInputs(50);
  const t0 = performance.now();
  expect(applyOrderedLegend(chips, groups, ranks, [], {}, null)?.assign.size).toBe(50);
  expect(performance.now() - t0).toBeLessThan(200);
});

it("preserves independently read near-white codes and updates statistics for renamed cells", () => {
  const paper: ColorCluster = { id: 0, count: 2, rgb: { r: 249, g: 249, b: 251 }, code: "H9", colorCode: "H9", empty: false, overridden: false, inkCells: 2, cells: [0, 1] };
  const votes = { 0: "H9" };
  expect(coerceInvisibleWhiteVotes([paper], votes, ["H10"], { 0: "H9" })).toBe(0);
  const reading = {
    grid: { cols: 2 }, backgroundHex: "#fafafa", matrix: [["H9", "H9"]], counts: { H9: 2 },
    colors: [{ code: "H9", count: 2, sampleHex: "#f9f9fb", deltaE: 4 }], clusters: [paper]
  };
  expect(renamePaperWhiteToH2(reading, ["H10"], {}, { 0: "H9" })).toBe(0);
  expect(renamePaperWhiteToH2(reading, ["H10"])).toBe(2);
  expect(reading.colors).toEqual([expect.objectContaining({ code: "H2", count: 2 })]);
});

it("keeps the paired quantity when an unmatched guess already has the destination code", () => {
  const rgb = { r: 53, g: 95, b: 68 };
  const legend: LegendReading = {
    statedTotal: null, rawText: "", counts: { B7: 19, B9: 123, F4: 15 },
    items: [{ code: "B7", count: 19, source: "图例" }, { code: "B9", count: 123, source: "图例" }, { code: "F4", count: 15, source: "图例" }],
    palette: [{ code: "B7", count: 19, rgb, guessed: true }, { code: "B9", count: 123, rgb: { r: 200, g: 50, b: 50 }, guessed: true }, { code: "F4", count: 15, rgb: { r: 190, g: 70, b: 70 }, guessed: true }]
  };
  const reading: GridReading = {
    counts: { B9: 19 }, colors: [{ code: "B9", count: 19, sampleHex: "#355f44", deltaE: 0 }],
    matrix: [], emptyCells: 0, backgroundHex: null, grid: { x0: 0, y0: 0, cols: 5, rows: 5, pitchX: 12, pitchY: 12, score: 1 }
  };
  expect(relabelGuessedLegend(legend, reading)).toEqual([["B7", "B9"]]);
  expect(legend.counts).toEqual({ B9: 19, F4: 15 });
  expect(legend.palette?.find((p) => p.code === "F4")?.unmatched).toBe(true);
});

it("lets cancellation run between glyph groups before issuing OCR", async () => {
  const chart = buildChart({ cols: 10, rows: 10, pitch: 12 });
  const controller = new AbortController();
  const grid = { x0: chart.x0, y0: chart.y0, pitchX: 12, pitchY: 12, cols: 10 };
  const reading = { grid: { ...grid, rows: 10 }, cellInk: new Uint8Array(100).fill(1) } as GridReading;
  const work = readGlyphCodes(chart.src, 1, grid, reading, [{ id: 0, count: 3, cells: [0, 1, 2], members: [0], rgb: { r: 210, g: 160, b: 140 }, colorCode: "F15" }],
    { templateVotes: true }, controller.signal, async () => { throw new Error("OCR should not run after cancellation"); });
  controller.abort();
  await expect(work).rejects.toMatchObject({ name: "AbortError" });
});
