import { DEFAULT_LOSS_RATE, DEFAULT_STOCK_FLOOR, needAfterStock, withLoss } from "./beadDemand";
import { optimizeTierBundle } from "./bundleOptimizer";
import { builtinSeller } from "./refillPricing";

type BeadCounts = Record<string, number>;

/** 拼豆速度（颗/分钟），含挑色与对格。 */
export const BEADS_PER_MINUTE: Record<2.6 | 5, number> = { 2.6: 22, 5: 16 };
const COLOR_SETUP_MINUTES = 0.4;
const BOARD_SETUP_MINUTES = 2;

type PatternEstimateOptions = {
  width?: number;
  height?: number;
  pins?: number;
  pitch?: 2.6 | 5;
  owned?: BeadCounts;
};

/** 工坊只做当前图纸的整单补货预算。历史消耗、在途和多图计划由豆仓处理。 */
export function estimatePattern(counts: BeadCounts, options: PatternEstimateOptions = {}) {
  const pitch = options.pitch === 5 ? 5 : 2.6;
  const width = Math.max(0, Math.round(options.width ?? 0));
  const height = Math.max(0, Math.round(options.height ?? 0));
  const pins = Math.max(1, Math.round(options.pins ?? 1));
  const demand: BeadCounts = {};
  const stock: BeadCounts = {};
  const hasStock = Object.values(options.owned ?? {}).some((n) => n > 0);
  for (const [code, n] of Object.entries(counts)) {
    if (!Number.isFinite(n) || Math.round(n) <= 0) continue;
    demand[code] = Math.round(n);
    // 底线只适用于本图用到的颜色，避免顺带购买无关的低库存色号。
    stock[code] = Math.max(0, options.owned?.[code] ?? 0);
  }
  const needs = needAfterStock(demand, stock, DEFAULT_LOSS_RATE, {
    includeLowStock: hasStock,
    floor: DEFAULT_STOCK_FLOOR
  });
  const inputs = Object.entries(needs).map(([code, requiredNeed]) => ({
    code, requiredNeed,
    afterPlan: stock[code] - withLoss(demand[code], DEFAULT_LOSS_RATE),
    monthlyUse: 0
  }));
  const { cheapest: quote, narrowed, allSmallCost } = optimizeTierBundle(inputs, builtinSeller(), { thinRates: true });
  const totalBeads = Object.values(demand).reduce((sum, n) => sum + n, 0);
  const colors = Object.keys(demand).length;
  const boards = width > 0 && height > 0
    ? Math.ceil(width / pins) * Math.ceil(height / pins)
    : colors > 0 ? 1 : 0;
  const minutes = totalBeads > 0
    ? totalBeads / BEADS_PER_MINUTE[pitch] + colors * COLOR_SETUP_MINUTES + boards * BOARD_SETUP_MINUTES
    : 0;
  return { totalBeads, colors, boards, minutes, stock, hasStock, quote, narrowed, allSmallCost };
}
