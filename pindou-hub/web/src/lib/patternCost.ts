// 单作品材料成本核算与拼豆手账统计：
// 根据历史入库流水的移动加权平均单价（元/颗），推算每张图纸的预估材料成本与完工作品集累计花费。
import type { Counts, Pattern, Txn } from "./model";

export type PatternCostEstimate = {
  /** 已定价色号的合计材料成本（元） */
  knownCost: number;
  /** 覆盖了定价的颗数占比（0~1） */
  coverage: number;
  /** 总颗数 */
  totalBeads: number;
  /** 有采购单价记录的颗数 */
  pricedBeads: number;
  /** 全站采购均价兜底估算的总成本（元，若无任何采购单价则为 null） */
  estimatedTotal: number | null;
};

/** 计算每个色号的加权平均单价（元/颗）及全站平均单价。 */
export function unitPriceByCode(txns: Txn[]): { byCode: Record<string, number>; fallbackPrice: number | null } {
  const sumCost = new Map<string, number>();
  const sumQty = new Map<string, number>();
  let totalCost = 0;
  let totalQty = 0;

  for (const t of txns) {
    if (t.deleted || t.kind !== "purchase" || t.delta <= 0) continue;
    if (typeof t.unitPrice !== "number" || !Number.isFinite(t.unitPrice) || t.unitPrice <= 0) continue;
    const cost = t.unitPrice * t.delta;
    sumCost.set(t.code, (sumCost.get(t.code) ?? 0) + cost);
    sumQty.set(t.code, (sumQty.get(t.code) ?? 0) + t.delta);
    totalCost += cost;
    totalQty += t.delta;
  }

  const byCode: Record<string, number> = {};
  for (const [code, qty] of sumQty) {
    if (qty > 0) byCode[code] = (sumCost.get(code) ?? 0) / qty;
  }
  return { byCode, fallbackPrice: totalQty > 0 ? totalCost / totalQty : null };
}

/** 计算单份（或多份）图纸的预估材料成本。 */
export function estimatePatternCost(
  counts: Counts,
  txns: Txn[],
  copies = 1
): PatternCostEstimate {
  const { byCode, fallbackPrice } = unitPriceByCode(txns);
  const mult = Math.max(1, copies || 1);
  let knownCost = 0;
  let totalBeads = 0;
  let pricedBeads = 0;

  for (const [code, rawCount] of Object.entries(counts)) {
    const qty = Math.max(0, rawCount || 0) * mult;
    if (qty <= 0) continue;
    totalBeads += qty;
    const price = byCode[code];
    if (price !== undefined) {
      knownCost += qty * price;
      pricedBeads += qty;
    }
  }

  const coverage = totalBeads > 0 ? pricedBeads / totalBeads : 0;
  const missingBeads = totalBeads - pricedBeads;
  const estimatedTotal = totalBeads === 0
    ? 0
    : pricedBeads === totalBeads
      ? knownCost
      : fallbackPrice !== null
        ? knownCost + missingBeads * fallbackPrice
        : null;

  return {
    knownCost: Math.round(knownCost * 100) / 100,
    coverage,
    totalBeads,
    pricedBeads,
    estimatedTotal: estimatedTotal === null ? null : Math.round(estimatedTotal * 100) / 100
  };
}

/** 汇总所有已完成图纸的累计材料成本（用于作品集/手账）。 */
export function totalCompletedCost(patterns: Pattern[], txns: Txn[]): { works: number; totalCost: number } {
  let works = 0;
  let totalCost = 0;
  for (const p of patterns) {
    if (p.deleted || p.status !== "done") continue;
    const est = estimatePatternCost(p.counts, txns, p.copies);
    works += 1;
    if (est.estimatedTotal !== null) totalCost += est.estimatedTotal;
  }
  return { works, totalCost: Math.round(totalCost * 100) / 100 };
}
