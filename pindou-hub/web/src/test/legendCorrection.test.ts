import { describe, expect, it } from "vitest";
import { legendCorrectionReasons, setLegendCorrection, undoAllLegendCorrections, undoLegendCorrection } from "../lib/recognize/legendCorrection";
import { selectResultReviewRows } from "../lib/recognize/reviewEvidence";
import type { AnalyzeResult } from "../lib/recognize/types";

const result = {
  steps: [], legend: { items: [], counts: { A1: 6, B2: 5 }, statedTotal: null, rawText: "", verifiedPrint: true }, grid: { matrix: [], counts: { A1: 6, B2: 5, C3: 3 }, colors: [], emptyCells: 0 },
  counts: { A1: 6, B2: 5 }, method: "legend+grid", confidence: 1, diff: [], source: { width: 1, height: 1 },
  checks: [{ code: "A1", legend: 6, read: 6, status: "ok" }, { code: "B2", legend: 5, read: 5, status: "ok" }]
} as unknown as AnalyzeResult;

describe("校正图例", () => {
  it("绝对替换：A1 6→12 并采用，重复提交幂等", () => {
    const a = setLegendCorrection(result.counts, {}, "A1", 12, 6);
    const b = setLegendCorrection(a.counts, a.corrections, "A1", 12, 6);
    expect(b.counts).toEqual({ A1: 12, B2: 5 });
    expect(b.corrections.A1).toEqual({ value: 12, prior: 6, ocr: 6 });
  });
  it("补漏：新色号设值并采用；撤回恢复未采用", () => {
    const a = setLegendCorrection(result.counts, {}, "C3", 3, null);
    expect(a.counts).toEqual({ A1: 6, B2: 5, C3: 3 });
    expect(undoLegendCorrection(a.counts, a.corrections, "C3").counts).toEqual({ A1: 6, B2: 5 });
  });
  it("0 从采用量移除；撤回恢复原值；多次校正 prior 仍是最初值", () => {
    const a = setLegendCorrection(result.counts, {}, "B2", 0, 5);
    expect(a.counts).toEqual({ A1: 6 });
    const b = setLegendCorrection(a.counts, a.corrections, "B2", 9, 5);
    expect(b.corrections.B2.prior).toBe(5);
    expect(undoLegendCorrection(b.counts, b.corrections, "B2").counts).toEqual({ A1: 6, B2: 5 });
  });
  it("拒绝负数、小数、不安全整数", () => {
    for (const bad of [-1, 1.5, 2 ** 60]) expect(setLegendCorrection(result.counts, {}, "A1", bad, 6).counts).toBe(result.counts);
  });
  it("全部撤回回到原采用量", () => {
    let s = setLegendCorrection(result.counts, {}, "A1", 12, 6);
    s = setLegendCorrection(s.counts, s.corrections, "B2", 0, 5);
    expect(undoAllLegendCorrections(s.counts, s.corrections)).toEqual({ counts: { A1: 6, B2: 5 }, corrections: {} });
  });
  it("复核行：保留原 OCR，标人工，不算印刷核实；与网格不同仍待核对", () => {
    const a = setLegendCorrection(result.counts, {}, "A1", 12, 6);
    const row = selectResultReviewRows(a.counts, result, a.corrections).find((r) => r.code === "A1")!;
    expect(row).toMatchObject({ count: 12, legend: 12, grid: 6, delta: -6, adoptedFrom: "人工图例", verifiedPrint: false, manualChanged: false, needsReview: true, correction: { value: 12, ocr: 6 } });
    const ok = setLegendCorrection(result.counts, {}, "A1", 6, 6);
    expect(selectResultReviewRows(ok.counts, result, ok.corrections).find((r) => r.code === "A1")).toMatchObject({ adoptedFrom: "人工图例", needsReview: false });
  });
  it("0 行仍在表里显示为未采用；校正后又手改回普通手工", () => {
    const z = setLegendCorrection(result.counts, {}, "B2", 0, 5);
    expect(selectResultReviewRows(z.counts, result, z.corrections).find((r) => r.code === "B2")).toMatchObject({ count: 0, legend: 0, grid: 5, delta: 5, adoptedFrom: "未采用", needsReview: true });
    const edited = { ...setLegendCorrection(result.counts, {}, "A1", 12, 6).counts, A1: 13 };
    const a = setLegendCorrection(result.counts, {}, "A1", 12, 6);
    const row = selectResultReviewRows(edited, result, a.corrections).find((r) => r.code === "A1")!;
    expect(row.adoptedFrom).toBe("手工");
    expect(row).toMatchObject({ legend: 12, grid: 6, delta: -6, correction: { value: 12, ocr: 6 } });
    expect(undoLegendCorrection(edited, a.corrections, "A1").counts.A1).toBe(13);
  });
  it("没有校正时行为不变；说明文字保留原识别并声明非印刷核实", () => {
    expect(selectResultReviewRows(result.counts, result).every((r) => r.correction === undefined)).toBe(true);
    const a = setLegendCorrection(result.counts, {}, "A1", 12, 6);
    expect(legendCorrectionReasons(a.corrections)[0]).toContain("原识别图例 6");
    expect(legendCorrectionReasons(a.corrections)[0]).toContain("非印刷核实");
  });
});
