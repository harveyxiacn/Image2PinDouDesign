// 整体可信度的封顶规则。拆成纯函数，便于单测，也避免 assistant 里一处改动影响所有分支。
import type { AnalyzeResult } from "./types";

/** 图例 / 网格的两份数量是否在容差内（与 reconcile 的 near 同一口径：较大值的 3%，至少 2 颗）。 */
export function countsNear(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(2, Math.round(0.03 * Math.max(a, b)));
}

/** 图例和网格双方都读到数字、且不完全相等的色号数（图例漏读后由网格补上的不算）。 */
export function comparableLegendDiffCount(diff: AnalyzeResult["diff"]): number {
  return diff.filter((d) => d.legend > 0 && d.grid > 0 && d.legend !== d.grid).length;
}

/** 上述差异中有实质差异的色号数；容差内的少量读数字差不算硬问题。 */
export function materialLegendDiffCount(diff: AnalyzeResult["diff"]): number {
  return diff.filter((d) => d.legend > 0 && d.grid > 0 && d.legend !== d.grid && !countsNear(d.legend, d.grid)).length;
}

export type ConfidenceInput = {
  /** 进入封顶前的可信度 */
  confidence: number;
  capacityBad: boolean;
  headerBad: boolean;
  sizeBad: boolean;
  /** 图例与网格双方都有数、但不完全相等的色号数（含容差内） */
  comparableDiffs: number;
  /** 其中超出容差、算实质差异的色号数 */
  materialDiffs: number;
  paletteWarning?: string | null;
  cellCoverage: number;
  /** 图例条目足够多、本次确实用了图例 */
  legendUsed: boolean;
  /** 网格读数是否存在 */
  reading: boolean;
  /** 图例合计与网格合计的相对差（较大值为分母）；没有可比的两边时不传 */
  totalGap?: number;
  /** 图例 / 网格都有数的色号里，超出容差的占比 */
  materialShare?: number;
  /** 最终用量中由图例改名、字形模板或纸白规则推断的色号占比。 */
  inferredShare?: number;
  ordered?: boolean;
};

/** 图例与网格合计差超过这个比例，就是“数目对不上”，不能给高分。 */
export const TOTAL_GAP_LIMIT = 0.1;
/** 实质差异的色号占比超过这个比例，说明色号对应关系整体不可信。 */
export const MATERIAL_SHARE_LIMIT = 0.3;
/** 数目对不上 / 色号大面积对不上时的可信度上限。 */
export const BROKEN_CONFIDENCE_CAP = 0.45;

/** 图例与网格的合计差、实质差异占比（diff 里双方都有数的色号）。 */
export function legendGridGap(diff: AnalyzeResult["diff"], printedTotal?: number | null): { totalGap: number; materialShare: number } {
  const lt = printedTotal ?? diff.reduce((a, d) => a + d.legend, 0), gt = diff.reduce((a, d) => a + d.grid, 0);
  const both = diff.filter((d) => d.legend > 0 && d.grid > 0);
  return {
    totalGap: printedTotal === null ? 0 : Math.abs(lt - gt) / Math.max(lt, gt, 1),
    materialShare: both.length >= 4 ? both.filter((d) => !countsNear(d.legend, d.grid)).length / both.length : 0
  };
}

export function brokenReason(gap: { totalGap: number; materialShare: number }): string | null {
  const bits: string[] = [];
  if (gap.totalGap > TOTAL_GAP_LIMIT) bits.push(`图例合计与网格合计相差 ${Math.round(gap.totalGap * 100)}%`);
  if (gap.materialShare > MATERIAL_SHARE_LIMIT) bits.push(`${Math.round(gap.materialShare * 100)}% 的色号图例与网格对不上`);
  return bits.length ? bits.join("，") : null;
}

/**
 * 有任何实质疑点 → 最高 69%；没有实质疑点但证据不完整（格内色号覆盖 < 90% / 没有图例 / 没有网格）
 * → 最高 99%；证据完整且无实质疑点才允许 100%。容差内的少量图例/网格差不再触发 69% 封顶。
 */
export function capOverallConfidence(input: ConfidenceInput): number {
  const { confidence, capacityBad, headerBad, sizeBad, comparableDiffs, materialDiffs, paletteWarning, cellCoverage, legendUsed, reading, totalGap = 0, materialShare = 0, inferredShare = 0, ordered } = input;
  let out = confidence;
  if (ordered || inferredShare > 0.25) out = Math.min(out, 0.7);
  else if (inferredShare > 0) out = Math.min(out, 0.85);
  if (totalGap > TOTAL_GAP_LIMIT || materialShare > MATERIAL_SHARE_LIMIT) out = Math.min(out, BROKEN_CONFIDENCE_CAP);
  if (capacityBad || headerBad || sizeBad || materialDiffs > 0 || paletteWarning) {
    out = Math.min(out, 0.69);
  } else if (comparableDiffs > 0 || !(cellCoverage >= 0.9 && legendUsed && reading)) {
    // 容差内的差异不再是“硬问题”，但也不配 100%（100% 只留给逐颗完全一致的图纸）。
    out = Math.min(out, 0.99);
  }
  return Math.max(0, Math.min(1, out));
}
