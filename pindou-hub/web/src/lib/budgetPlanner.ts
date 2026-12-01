// 多图预算组合推荐器（纯函数）：
// 对候选图纸（idea / planned、未完成）模拟共享库存扣减，
// 按「缺口成本升序 / 性价比（颗数÷补货花费）降序」贪心挑出在预算内最划算能拼出的图纸组合。
import type { Pattern, Txn } from "./model";
import { totalOf } from "./model";
import { unitPriceByCode } from "./patternCost";

export type BudgetPlanOptions = {
  /** 损耗率（如 0.05 表示 5%），默认 0 */
  lossRate?: number;
  /** 无采购单价记录时的兜底单价（元/千颗），默认 ¥1.8 / 千颗 */
  defaultPricePerThousand?: number;
  /** 排除的图纸 id（如已在队列中） */
  excludeIds?: Iterable<string>;
  /** 排序偏好：cost = 缺口成本升序（同成本按性价比降序）；value = 性价比降序（零花费优先） */
  sortBy?: "cost" | "value";
};

export type BudgetPlanItem = {
  pattern: Pattern;
  /** 总需豆子数（含份数与损耗） */
  beads: number;
  /** 相对当前剩余虚拟库存还缺的颗数 */
  gapBeads: number;
  /** 补齐缺口预计花费（元） */
  gapCost: number;
  /** 缺货色号数 */
  shortCodes: number;
  /** 性价比：颗数 ÷ 补货花费（零花费为 Infinity） */
  valueRatio: number;
};

export type BudgetPlanResult = {
  budget: number;
  items: BudgetPlanItem[];
  totalCost: number;
  totalBeads: number;
  remainingBudget: number;
  candidateCount: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function needQty(raw: number, copies: number, lossRate: number): number {
  const base = Math.max(0, raw || 0) * copies;
  if (base <= 0) return 0;
  return lossRate > 0 ? Math.ceil(base * (1 + lossRate)) : base;
}

/**
 * 在预算 budgetYuan 内，利用现有 stock 与历史采购单价 txns，
 * 从未完成的 idea / planned 图纸中贪心挑选最划算的组合（选中后实时扣减虚拟库存）。
 */
export function planPatternsWithinBudget(
  patterns: Pattern[],
  stock: Record<string, number>,
  txns: Txn[],
  budgetYuan: number,
  opts: BudgetPlanOptions = {}
): BudgetPlanResult {
  const budget = Math.max(0, Number.isFinite(budgetYuan) ? budgetYuan : 0);
  const lossRate = Math.max(0, opts.lossRate ?? 0);
  const defaultUnit = Math.max(0.0001, (opts.defaultPricePerThousand ?? 1.8) / 1000);
  const exclude = opts.excludeIds ? new Set(opts.excludeIds) : null;
  const sortBy = opts.sortBy ?? "cost";

  const { byCode, fallbackPrice } = unitPriceByCode(txns);
  const priceOf = (code: string) => byCode[code] ?? fallbackPrice ?? defaultUnit;

  // 仅考虑未删除、未完成、状态为 idea 或 planned 且有用量的图纸
  const pool = patterns.filter(
    (p) =>
      !p.deleted &&
      (p.status === "idea" || p.status === "planned") &&
      totalOf(p.counts) > 0 &&
      (!exclude || !exclude.has(p.id))
  );

  // 虚拟共享库存（深拷贝一份，只保留非负值）
  const virtualStock: Record<string, number> = {};
  for (const [code, qty] of Object.entries(stock)) {
    if (qty > 0) virtualStock[code] = qty;
  }

  const chosenIds = new Set<string>();
  const items: BudgetPlanItem[] = [];
  let remainingBudget = budget;
  let totalCostRaw = 0;
  let totalBeads = 0;

  while (chosenIds.size < pool.length) {
    type Candidate = BudgetPlanItem & { needs: Record<string, number> };
    let best: Candidate | null = null;

    for (const p of pool) {
      if (chosenIds.has(p.id)) continue;
      const copies = Math.max(1, p.copies || 1);
      let beads = 0;
      let gapBeads = 0;
      let gapCost = 0;
      let shortCodes = 0;
      const needs: Record<string, number> = {};

      for (const [code, raw] of Object.entries(p.counts)) {
        const need = needQty(raw, copies, lossRate);
        if (need <= 0) continue;
        needs[code] = need;
        beads += need;
        const have = virtualStock[code] ?? 0;
        if (need > have) {
          const gap = need - have;
          gapBeads += gap;
          gapCost += gap * priceOf(code);
          shortCodes += 1;
        }
      }

      if (beads <= 0) continue;
      if (gapCost > remainingBudget + 1e-9) continue;

      const valueRatio = gapCost <= 1e-9 ? Number.POSITIVE_INFINITY : beads / gapCost;
      const cand: Candidate = {
        pattern: p,
        beads,
        gapBeads,
        gapCost,
        shortCodes,
        valueRatio,
        needs
      };

      if (!best) {
        best = cand;
        continue;
      }

      const isBetter = (() => {
        if (sortBy === "value") {
          const aFree = cand.gapCost <= 1e-9;
          const bFree = best.gapCost <= 1e-9;
          if (aFree !== bFree) return aFree;
          if (!aFree && Math.abs(cand.valueRatio - best.valueRatio) > 1e-6) {
            return cand.valueRatio > best.valueRatio;
          }
          if (Math.abs(cand.gapCost - best.gapCost) > 1e-4) return cand.gapCost < best.gapCost;
          if (cand.beads !== best.beads) return cand.beads > best.beads;
          return cand.pattern.id < best.pattern.id;
        }
        // 默认：缺口成本升序，同成本（差值 <= 0.01 元）按性价比（颗数÷补货花费）降序，再按总颗数降序
        if (Math.abs(cand.gapCost - best.gapCost) > 0.01) {
          return cand.gapCost < best.gapCost;
        }
        if (cand.valueRatio !== best.valueRatio) {
          return cand.valueRatio > best.valueRatio;
        }
        if (cand.beads !== best.beads) return cand.beads > best.beads;
        return cand.pattern.id < best.pattern.id;
      })();

      if (isBetter) best = cand;
    }

    if (!best) break;

    chosenIds.add(best.pattern.id);
    // 扣减虚拟共享库存
    for (const [code, need] of Object.entries(best.needs)) {
      const have = virtualStock[code] ?? 0;
      virtualStock[code] = Math.max(0, have - need);
    }

    totalCostRaw += best.gapCost;
    remainingBudget = Math.max(0, budget - totalCostRaw);
    totalBeads += best.beads;

    items.push({
      pattern: best.pattern,
      beads: best.beads,
      gapBeads: best.gapBeads,
      gapCost: round2(best.gapCost),
      shortCodes: best.shortCodes,
      valueRatio: best.valueRatio
    });
  }

  const totalCost = round2(totalCostRaw);
  return {
    budget: round2(budget),
    items,
    totalCost,
    totalBeads,
    remainingBudget: round2(Math.max(0, budget - totalCost)),
    candidateCount: pool.length
  };
}
