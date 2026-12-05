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

const round2 = (n: number) => Math.round(n * 100) / 100;

export type ColorValueRow = {
  code: string;
  unitPrice: number;
  stock: number;
  value: number;
};

export type CostStats = {
  /** 是否至少有一条带价格的入库记录 */
  hasPricing: boolean;
  /** 累计采购花费（元） */
  totalSpent: number;
  /** 有价格的采购颗数 */
  purchasedBeads: number;
  /** 平均每千颗价格（元） */
  avgPerThousand: number | null;
  /** 当前库存估值：优先用该色号自己的加权均价，没有时用全站均价（元） */
  stockValue: number;
  /** 用了本色号自己价格的库存颗数 */
  stockPricedBeads: number;
  /** 库存总颗数 */
  stockBeads: number;
  /** 有库存的色号数 */
  stockColors: number;
  /** 库存估值的价格覆盖率 0–1 */
  stockCoverage: number;
  /** 已完成作品数与累计材料成本 */
  completedWorks: number;
  completedCost: number;
  avgCostPerWork: number | null;
  /** 库存里最值钱的色号（只列有自己价格的） */
  topColors: ColorValueRow[];
  /** 按卖家的采购花费（只含带价格的入库）；没记卖家的归到 sellerId=null 那一行，放最后 */
  bySeller: SellerSpend[];
};

export type SellerSpend = {
  /** null = 未记录卖家 */
  sellerId: string | null;
  spent: number;
  beads: number;
  /** 平均每千颗价格（元） */
  perThousand: number;
  /** 带价入库的条数 */
  count: number;
};

/** 带价格的入库按卖家汇总：花了多少、买了多少颗、平均每千颗多少。花得多的在前，“未记录卖家”永远在最后。 */
export function spendBySeller(txns: Txn[]): SellerSpend[] {
  const map = new Map<string | null, { spent: number; beads: number; count: number }>();
  for (const t of txns) {
    if (t.deleted || t.kind !== "purchase" || t.delta <= 0) continue;
    if (typeof t.unitPrice !== "number" || !Number.isFinite(t.unitPrice) || t.unitPrice <= 0) continue;
    const key = t.sellerId || null;
    const row = map.get(key) ?? { spent: 0, beads: 0, count: 0 };
    row.spent += t.delta * t.unitPrice;
    row.beads += t.delta;
    row.count += 1;
    map.set(key, row);
  }
  const rows: SellerSpend[] = [...map].map(([sellerId, r]) => ({ sellerId, spent: round2(r.spent), beads: r.beads, perThousand: round2((r.spent / r.beads) * 1000), count: r.count }));
  return rows.sort((a, b) => (a.sellerId === null ? 1 : 0) - (b.sellerId === null ? 1 : 0) || b.spent - a.spent || String(a.sellerId).localeCompare(String(b.sellerId)));
}

/**
 * 成本与库存估值：只统计未删除、带正单价的入库流水。
 * 库存估值先用每个色号自己的移动加权均价，没有价格记录的色号用全站均价兜底；
 * coverage 表示有多少颗库存是按“自己的价格”算的，用来提示估值精度。
 */
export function costStats(patterns: Pattern[], txns: Txn[], stock: Record<string, number>): CostStats {
  const { byCode, fallbackPrice } = unitPriceByCode(txns);
  let totalSpent = 0;
  let purchasedBeads = 0;
  for (const t of txns) {
    if (t.deleted || t.kind !== "purchase" || t.delta <= 0) continue;
    if (typeof t.unitPrice !== "number" || !Number.isFinite(t.unitPrice) || t.unitPrice <= 0) continue;
    totalSpent += t.delta * t.unitPrice;
    purchasedBeads += t.delta;
  }

  let stockValue = 0;
  let stockBeads = 0;
  let stockPricedBeads = 0;
  let stockColors = 0;
  const rows: ColorValueRow[] = [];
  for (const [code, raw] of Object.entries(stock)) {
    const qty = Math.max(0, Math.round(raw || 0));
    if (qty <= 0) continue;
    stockBeads += qty;
    stockColors += 1;
    const price = byCode[code] ?? fallbackPrice;
    if (price != null) stockValue += qty * price;
    if (byCode[code] != null) {
      stockPricedBeads += qty;
      rows.push({ code, unitPrice: byCode[code], stock: qty, value: qty * byCode[code] });
    }
  }

  const completed = totalCompletedCost(patterns, txns);
  rows.sort((a, b) => b.value - a.value || b.unitPrice - a.unitPrice || a.code.localeCompare(b.code));

  return {
    hasPricing: fallbackPrice !== null,
    totalSpent: round2(totalSpent),
    purchasedBeads,
    avgPerThousand: purchasedBeads > 0 ? round2((totalSpent / purchasedBeads) * 1000) : null,
    stockValue: round2(stockValue),
    stockPricedBeads,
    stockBeads,
    stockColors,
    stockCoverage: stockBeads > 0 ? stockPricedBeads / stockBeads : 0,
    completedWorks: completed.works,
    completedCost: completed.totalCost,
    avgCostPerWork: completed.works > 0 && completed.totalCost > 0 ? round2(completed.totalCost / completed.works) : null,
    topColors: rows.slice(0, 5),
    bySeller: spendBySeller(txns)
  };
}
