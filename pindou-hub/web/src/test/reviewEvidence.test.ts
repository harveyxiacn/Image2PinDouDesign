import { expect, it } from "vitest";
import { savedLegendSnapshot, selectResultReviewRows, selectReviewRows, selectSavedReviewRows } from "../lib/recognize/reviewEvidence";
import type { AnalyzeResult } from "../lib/recognize/types";

type Check = NonNullable<AnalyzeResult["checks"]>[number];

it("keeps every evidence colour and preserves zero quantities", () => {
  const checks: Check[] = [
    { code: "A10", legend: 0, read: 0, status: "ok" },
    { code: "A2", legend: 25, read: 21, status: "short", source: "legend", confidence: .85, uncertain: false },
    { code: "A3", legend: null, read: 6, status: "no-legend" },
    { code: "B1", legend: 8, read: 8, status: "ok" },
    { code: "F1", legend: 2, read: 9, status: "over", source: "cell", confidence: .98, uncertain: false },
    { code: "M12", legend: 7, read: 7, status: "ok", uncertain: true }
  ];
  const rows = selectReviewRows({ A2: 21, A10: 0, B1: 8, H2: 0 }, checks, true);
  expect(rows.map((row) => row.code)).toEqual(["A2", "A3", "A10", "B1", "F1", "H2", "M12"]);
  expect(rows.find((row) => row.code === "A10")).toMatchObject({ count: 0, legend: 0, grid: 0, delta: 0, adoptedFrom: "两者一致", needsReview: false });
  expect(rows.find((row) => row.code === "A3")).toMatchObject({ count: 0, legend: null, grid: 6, delta: null, needsReview: true });
  expect(rows.find((row) => row.code === "H2")).toMatchObject({ count: 0, legend: null, grid: null, needsReview: true });
});

it("retains every printed/grid conflict for review, including trusted printed quantities", () => {
  const checks: Check[] = [
    { code: "A1", legend: 30, read: 20, status: "short", source: "legend", confidence: .85, uncertain: false },
    { code: "A2", legend: 30, read: 20, status: "short", source: "legend", confidence: .79, uncertain: false },
    { code: "A3", legend: 30, read: 20, status: "short", source: "legend", confidence: .95, uncertain: true }
  ];
  const rows = selectReviewRows({ A1: 30, A2: 30, A3: 30 }, checks, true);
  expect(rows.map((row) => [row.code, row.needsReview])).toEqual([["A1", true], ["A2", true], ["A3", true]]);
});

it("does not present final-count fallbacks as grid evidence", () => {
  const rows = selectReviewRows({ A1: 12, A2: 9 }, [
    { code: "A1", legend: 12, read: 12, status: "ok" },
    { code: "A2", legend: 10, read: 9, status: "ok" }
  ]);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "A1", count: 12, legend: 12, grid: null, needsReview: true }),
    expect.objectContaining({ code: "A2", count: 9, legend: 10, grid: null, needsReview: true })
  ]));
});

it("prioritizes a verified-print/grid conflict over an uncertain grid reading", () => {
  const result = {
    counts: { A1: 10, A2: 7, F15: 7404, A4: 4, A5: 8, H2: 0 },
    checks: [{ code: "F15", legend: 7404, read: 7325, status: "short", uncertain: true }],
    legend: {
      verifiedPrint: true,
      counts: { A1: 10, A2: 7, F15: 7404, A4: 4, A5: 9, A6: 9 },
      items: [{ code: "A2", count: 7, source: "OCR", alts: [1] }],
      palette: [{ code: "A1", count: 10, rgb: { r: 1, g: 1, b: 1 }, guessed: true }],
      statedTotal: null, rawText: ""
    },
    grid: { counts: { A1: 8, A2: 7, F15: 7325, A4: 4, A5: 7, A6: 7 } },
    diff: [], steps: [], method: "legend+grid", confidence: .8, source: { width: 1, height: 1 }
  } as unknown as AnalyzeResult;
  const rows = selectResultReviewRows({ A1: 9, A2: 7, F15: 7404, A4: 5, A5: 8, H2: 0 }, result);
  expect(rows.find((row) => row.code === "A1")).toMatchObject({ delta: -2, manualChanged: true, adoptedFrom: "手工", reason: "色号按色块推测", needsReview: true });
  expect(rows.find((row) => row.code === "A2")).toMatchObject({ adoptedFrom: "两者一致", reason: "印刷数量存在备选读法", needsReview: true });
  expect(rows.find((row) => row.code === "F15")).toMatchObject({ count: 7404, legend: 7404, grid: 7325, delta: -79, adoptedFrom: "印刷已核实", reason: "印刷已核实，仍需核对网格", needsReview: true });
  expect(rows.find((row) => row.code === "A4")).toMatchObject({ manualChanged: true, adoptedFrom: "手工", reason: "手工数量与识别证据不同", needsReview: true });
  expect(rows.find((row) => row.code === "A5")).toMatchObject({ adoptedFrom: "待确认", needsReview: true });
  expect(rows.find((row) => row.code === "A6")).toMatchObject({ count: 0, adoptedFrom: "未采用", needsReview: true });
  expect(rows.find((row) => row.code === "H2")).toMatchObject({ adoptedFrom: "待确认", needsReview: true });
});

it("keeps the original adopted baseline after a batch review edit is reopened", async () => {
  const { buildEditedPayload } = await import("../components/pattern/editedPayload");
  const { setWhiteRing } = await import("../lib/whiteRing");
  const base = {
    steps: [], legend: null, grid: { matrix: [["A1", "B2"]], counts: { A1: 1, B2: 1 }, colors: [], emptyCells: 0 }, counts: { A1: 10, B2: 5 }, method: "grid", confidence: 1, diff: [], source: { width: 1, height: 1 },
    checks: [{ code: "A1", legend: 10, read: 10, status: "ok" }, { code: "B2", legend: 5, read: 5, status: "ok" }]
  } as unknown as AnalyzeResult;
  const first = buildEditedPayload(base, { A1: 12 }, null, false, 0)!.result; // A1 改值，B2 删除
  expect(first.adoptedBaseline).toEqual({ A1: 10, B2: 5 });
  expect(first.grid!.counts).toEqual({ A1: 1, B2: 1 });
  // 重复核对：基线不被已编辑 counts 覆盖
  const second = buildEditedPayload(first, { A1: 12, B2: 5 }, null, false, 0)!.result;
  expect(second.adoptedBaseline).toEqual({ A1: 10, B2: 5 });
  const rows = selectResultReviewRows(first.counts, first);
  expect(rows.find((r) => r.code === "A1")).toMatchObject({ manualChanged: true, adoptedFrom: "手工" });
  expect(rows.find((r) => r.code === "B2")).toMatchObject({ manualChanged: true, adoptedFrom: "未采用" });
  // 恢复到基线值后不再算手工
  const restored = selectResultReviewRows({ A1: 10, B2: 5 }, first);
  expect(restored.every((r) => !r.manualChanged)).toBe(true);
  // 切白圈时基线同步
  const ring = { ...first, whiteRing: { applied: false, removed: { A1: 2 }, total: 2, cells: [], countsDelta: { A1: 2 }, legendDelta: {}, headerDelta: 0, statedDelta: 0, darkShareBefore: 0, darkShareAfter: 0 } } as unknown as AnalyzeResult;
  const on = setWhiteRing(ring, true);
  expect(on.adoptedBaseline).toEqual({ A1: 8, B2: 5 });
  expect(on.counts).toEqual({ A1: 10 });
  expect(setWhiteRing(on, false).adoptedBaseline).toEqual({ A1: 10, B2: 5 });
});
it("keeps a removed adopted colour visible when there was no legend or grid for it", () => {
  const result = { counts: {}, adoptedBaseline: { A3: 13 }, grid: null, legend: null } as unknown as AnalyzeResult;
  expect(selectResultReviewRows({}, result)).toMatchObject([
    { code: "A3", count: 0, manualChanged: true, adoptedFrom: "未采用", grid: null, legend: null }
  ]);
});

it("saved-pattern evidence survives edit/cancel/reopen and correction undo without turning hand counts into OCR", async () => {
  const { setLegendCorrection, undoLegendCorrection } = await import("../lib/recognize/legendCorrection");
  const snapshot = { legend: { A1: 6 }, grid: { A1: 6, B2: 5 }, baseline: { A1: 6, B2: 5 } };
  const corrected = setLegendCorrection({ A1: 6, B2: 5 }, {}, "A1", 12, 6);
  expect(selectSavedReviewRows(corrected.counts, { ...snapshot, corrections: corrected.corrections }).find((r) => r.code === "A1"))
    .toMatchObject({ legend: 12, grid: 6, correction: { value: 12, ocr: 6 }, adoptedFrom: "人工图例" });
  // “取消”只丢弃编辑中的 correction state；持久化快照没有被污染。
  const afterCancel = selectSavedReviewRows({ A1: 6, B2: 5 }, snapshot).find((r) => r.code === "A1")!;
  expect(afterCancel).toMatchObject({ legend: 6, grid: 6 });
  expect(afterCancel.correction).toBeUndefined();
  const undone = undoLegendCorrection(corrected.counts, corrected.corrections, "A1");
  const afterUndo = selectSavedReviewRows(undone.counts, { ...snapshot, corrections: undone.corrections }).find((r) => r.code === "A1")!;
  expect(afterUndo).toMatchObject({ legend: 6, grid: 6 });
  expect(afterUndo.correction).toBeUndefined();
  // 旧记录只在 correction.ocr 中保存过读数：第一次详情保存会冻结快照，
  // 后面即使撤回 correction，刷新也仍能展示原图例 6。
  const legacySnapshot = savedLegendSnapshot(undefined, corrected.corrections);
  expect(legacySnapshot).toEqual({ A1: 6 });
  expect(selectSavedReviewRows(undone.counts, { legend: legacySnapshot, grid: snapshot.grid, baseline: snapshot.baseline }).find((r) => r.code === "A1"))
    .toMatchObject({ legend: 6, grid: 6 });
  // 老图没有快照时，当前手填数绝不可伪装成 OCR 图例。
  expect(selectSavedReviewRows({ A3: 13 }, {}).find((r) => r.code === "A3"))
    .toMatchObject({ legend: null, grid: null });
});
