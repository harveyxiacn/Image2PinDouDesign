import type { AnalyzeResult } from "../../lib/recognize/types";
import type { Counts } from "../../lib/model";
import type { Matrix } from "../../lib/matrix";
import { countMatrixColors, countsEqual } from "../../lib/matrixEdit";
import { reviewReasonsFor } from "../../lib/batch";

/** 手工改动后回传给批量队列的数据；未改动的项不传。 */
export type RecognizeEditPayload = {
  result: AnalyzeResult;
  counts: Counts;
  matrix: Matrix;
  changedCells: number;
  reasons: string[];
};

/**
 * 构造批量复核回传数据。
 * - 采用用量写进 result.counts；grid.counts 是“网格数出来的”读数，只有格子真的被改过才按新矩阵重算，
 *   仅改数量时保持原网格读数，不拿采用用量冒充。
 * - 没有网格（只有图例/手工用量）时也带回用量修改，不造 grid。
 */
export function buildEditedPayload(result: AnalyzeResult, counts: Counts, matrix: Matrix | null, matrixDirty: boolean, changedCells: number): RecognizeEditPayload | undefined {
  const countsChanged = !countsEqual(counts, result.counts);
  if (!matrixDirty && !countsChanged) return undefined;
  const reasons = [
    matrixDirty ? `已手动修改 ${changedCells} 格，自动检查基于修改前结果` : "已手动修改用量，自动检查基于修改前结果",
    ...reviewReasonsFor(result, counts)
  ];
  const grid = result.grid && matrix
    ? { ...result.grid, matrix, counts: matrixDirty ? countMatrixColors(matrix) : result.grid.counts }
    : result.grid;
  return {
    result: { ...result, counts, adoptedBaseline: result.adoptedBaseline ?? result.counts, grid, colorMatch: matrixDirty ? undefined : result.colorMatch },
    counts,
    matrix: matrix ?? [],
    changedCells: matrixDirty ? changedCells : 0,
    reasons
  };
}
