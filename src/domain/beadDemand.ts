type Counts = Record<string, number>;

export const DEFAULT_LOSS_RATE = 0.05;
export const DEFAULT_STOCK_FLOOR = 200;

/** 含损耗向上取整。1e-9 容差避免浮点误差多买一颗：100 × (1 + 0.1) = 110.00000000000001 → 仍是 110。 */
export function withLoss(n: number, rate: number): number {
  const base = Number.isFinite(n) ? n : 0;
  const r = Math.max(0, Number.isFinite(rate) ? rate : 0);
  return Math.max(0, Math.ceil(base * (1 + r) - 1e-9));
}

export type NeedOptions = {
  /** 是否同时保护安全底线（默认 false 保持老调用兼容；采购清单/方案传 true） */
  includeLowStock?: boolean;
  /** 默认最低库存安全底线（颗），通常为 prefs.lowStock（默认 200） */
  floor?: number;
  /** 逐色自定义最低库存，覆盖 floor */
  minStock?: Counts;
};

/**
 * 含损耗需求 − 现有库存（负库存按 0），扣完为 0 的色号不返回。
 * 当 includeLowStock=true 且 floor>0 时，与采购清单保持同一套安全底线口径：
 *   - 有计划需求或有历史库存（>=0）的色号，只要拼完计划后剩余不足 floor（默认 200 颗），都需要补到至少剩 floor 颗。
 * 供采购清单、采购方案和补货预告三处共用。
 */
export function needAfterStock(demand: Counts, stock: Counts, lossRate: number, opts?: NeedOptions): Counts {
  const out: Counts = {};
  const loss = Math.max(0, lossRate || 0);
  const includeLow = !!opts?.includeLowStock;
  const defaultFloor = Math.max(0, opts?.floor ?? 0);
  const minStock = opts?.minStock;
  const codes = includeLow ? new Set([...Object.keys(demand), ...Object.keys(stock)]) : new Set(Object.keys(demand));

  for (const code of codes) {
    const rawDemand = demand[code] ?? 0;
    const needWithLoss = rawDemand > 0 ? withLoss(rawDemand, loss) : 0;
    const have = stock[code] ?? 0;
    const clampedHave = Math.max(0, have);
    const shortfall = Math.max(0, needWithLoss - clampedHave);
    const floor = includeLow ? Math.max(0, minStock?.[code] ?? defaultFloor) : 0;

    if (shortfall > 0) {
      out[code] = shortfall + floor;
    } else if (includeLow && floor > 0 && have >= 0 && have - needWithLoss < floor) {
      out[code] = floor - (have - needWithLoss);
    }
  }
  return out;
}

const SERIES_ORDER = ["A", "B", "C", "D", "E", "F", "G", "H", "M", "P", "Q", "R", "T", "Y", "ZG"];

/** 色号排序：系列（A–H、M、P…）优先，再按数字。 */
export function compareCodes(a: string, b: string): number {
  const pa = /^([A-Z]+)(\d+)$/.exec(a);
  const pb = /^([A-Z]+)(\d+)$/.exec(b);
  if (!pa || !pb) return a.localeCompare(b);
  const sa = SERIES_ORDER.indexOf(pa[1]);
  const sb = SERIES_ORDER.indexOf(pb[1]);
  if (sa !== sb) return (sa < 0 ? 99 : sa) - (sb < 0 ? 99 : sb);
  return Number(pa[2]) - Number(pb[2]);
}
