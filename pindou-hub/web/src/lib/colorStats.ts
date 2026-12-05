// 单个色号的数据：库存走势、月均用量、能用多久、价格、计划需求；以及“压箱底”的色号。
// 纯计算，复用 forecast.consumeRates（用量）、patternCost.unitPriceByCode（均价）、inventory.stockByCode（库存，含盘点检查点）。
import type { Pattern, Txn } from "./model";
import { MONTH_MS, consumeRates } from "./forecast";
import { demandByCode, isActive, refundedIds, stockByCode } from "./inventory";
import { unitPriceByCode } from "./patternCost";

const DAY = 86_400_000;
const MAX_POINTS = 120;

export type StockPoint = { at: number; qty: number };
export type PriceInfo = {
  /** 最近一次带价格的入库单价（元/颗） */
  last: number;
  lastAt: number;
  /** 加权平均单价（元/颗） */
  avg: number;
  /** 各次入库里最低的单价 */
  min: number;
  /** 带价格的入库次数 */
  count: number;
  /** 按卖家分开的单价（只含记了卖家的入库）；没有记过卖家时为空数组。均价低的在前。 */
  sellers: SellerPrice[];
  /** 没记卖家的带价入库次数（旧记录或没选卖家） */
  unrecordedCount: number;
};
export type SellerPrice = {
  sellerId: string;
  /** 加权平均单价（元/颗） */
  avg: number;
  last: number;
  lastAt: number;
  /** 最低的一次单价 */
  min: number;
  count: number;
};
export type ColorStats = {
  stock: number;
  /** 库存走势（时间升序）；至少 1 个点（现在）。最近 months 个月，起点不早于这个色号的第一条记录。 */
  series: StockPoint[];
  seriesMin: number;
  seriesMax: number;
  /** 走势点太少（不到 3 个不同时刻），图没有意义 */
  thin: boolean;
  /** 月均用量（颗）；null = 全库消耗记录太少，估不出；0 = 估得出但这个色最近没用过 */
  monthlyUse: number | null;
  /** 按月均用量，现有库存还够用约多少天；没有用量、没有库存或估不出时为 null（不用 ∞ 或 0 糊弄） */
  daysOfCover: number | null;
  price: PriceInfo | null;
  /** 计划中 / 制作中图纸合计需要（未含损耗） */
  planned: number;
  lastConsumeAt: number | null;
};

const validPrice = (t: Txn) => !t.deleted && t.kind === "purchase" && t.delta > 0 && typeof t.unitPrice === "number" && Number.isFinite(t.unitPrice) && t.unitPrice > 0;

export function priceInfo(txns: Txn[], code: string): PriceInfo | null {
  const rows = txns.filter((t) => t.code === code && validPrice(t));
  if (!rows.length) return null;
  const last = rows.reduce((a, b) => (b.at > a.at || (b.at === a.at && b.id > a.id) ? b : a));
  const avg = unitPriceByCode(rows).byCode[code];
  return { last: last.unitPrice!, lastAt: last.at, avg, min: Math.min(...rows.map((t) => t.unitPrice!)), count: rows.length, sellers: priceBySeller(rows), unrecordedCount: rows.filter((t) => !t.sellerId).length };
}

/** 一个色号（或任意一组入库流水）按卖家的单价统计；只看记了卖家的带价入库，不猜没记的。 */
export function priceBySeller(txns: Txn[]): SellerPrice[] {
  const groups = new Map<string, Txn[]>();
  for (const t of txns) {
    if (!t.sellerId || !validPrice(t)) continue;
    const list = groups.get(t.sellerId);
    if (list) list.push(t); else groups.set(t.sellerId, [t]);
  }
  const out: SellerPrice[] = [];
  for (const [sellerId, rows] of groups) {
    const last = rows.reduce((a, b) => (b.at > a.at || (b.at === a.at && b.id > a.id) ? b : a));
    const qty = rows.reduce((a, t) => a + t.delta, 0);
    const cost = rows.reduce((a, t) => a + t.delta * t.unitPrice!, 0);
    out.push({ sellerId, avg: cost / qty, last: last.unitPrice!, lastAt: last.at, min: Math.min(...rows.map((t) => t.unitPrice!)), count: rows.length });
  }
  return out.sort((a, b) => a.avg - b.avg || (a.sellerId < b.sellerId ? -1 : 1));
}

/** 没被“放回库存”冲掉的最近一次消耗时间。 */
export function lastConsumeAt(txns: Txn[], code: string, now = Date.now()): number | null {
  const refunded = refundedIds(txns);
  let best: number | null = null;
  for (const t of txns) {
    if (t.code !== code || t.deleted || t.kind !== "consume" || !(t.delta < 0) || t.at > now || refunded.has(t.id)) continue;
    if (best === null || t.at > best) best = t.at;
  }
  return best;
}

export function stockSeries(txns: Txn[], code: string, now = Date.now(), months = 12): StockPoint[] {
  const mine = txns.filter((t) => t.code === code && !t.deleted && t.at <= now);
  const current = stockByCode(mine)[code] ?? 0;
  if (!mine.length) return [{ at: now, qty: current }];
  const first = mine.reduce((m, t) => Math.min(m, t.at), Infinity);
  const start = Math.max(first, now - months * MONTH_MS);
  const times = [...new Set(mine.filter((t) => t.at > start).map((t) => t.at))].sort((a, b) => a - b);
  const pick = times.length > MAX_POINTS ? times.filter((_, i) => i % Math.ceil(times.length / MAX_POINTS) === 0 || i === times.length - 1) : times;
  const at = (ms: number) => stockByCode(mine.filter((t) => t.at <= ms))[code] ?? 0;
  const out: StockPoint[] = [{ at: start, qty: at(start) }];
  for (const ms of pick) out.push({ at: ms, qty: at(ms) });
  if (out[out.length - 1].at < now) out.push({ at: now, qty: current });
  return out;
}

export function colorStats(code: string, txns: Txn[], patterns: Pattern[], now = Date.now(), months = 12): ColorStats {
  const series = stockSeries(txns, code, now, months);
  const stock = series[series.length - 1].qty;
  const rates = consumeRates(txns, now);
  const monthlyUse = rates.thin ? null : rates.perMonth[code] ?? 0;
  const daysOfCover = monthlyUse && monthlyUse > 0 && stock > 0 ? Math.max(1, Math.round(stock / (monthlyUse / 30))) : null;
  const qtys = series.map((p) => p.qty);
  return {
    stock,
    series,
    seriesMin: Math.min(...qtys),
    seriesMax: Math.max(...qtys),
    thin: new Set(series.map((p) => p.at)).size < 3,
    monthlyUse,
    daysOfCover,
    price: priceInfo(txns, code),
    planned: demandByCode(patterns, isActive)[code] ?? 0,
    lastConsumeAt: lastConsumeAt(txns, code, now)
  };
}

export const SLOW_DAYS = 90;
/** 库存低于这个颗数不算“压箱底”：几十颗不值得专门提。 */
export const SLOW_MIN_STOCK = 200;

export type SlowMover = {
  code: string;
  stock: number;
  /** 多久没动：距最近一次消耗 / 入库（都没有就从第一条记录算）的天数 */
  idleDays: number;
  lastConsumeAt: number | null;
  unitPrice: number | null;
  /** 估值（元）：优先本色号均价，没有用全站均价，都没有为 null */
  value: number | null;
  /** 估值用的是全站均价而不是本色号自己的价格 */
  estimated: boolean;
};

/**
 * 压箱底：库存 ≥ minStock，最近 days 天既没有消耗也没有新入库，且没有计划拼 / 制作中的图纸要用。
 * 只看已录入流水的色号；按估值从高到低（没有价格的排后面，按颗数）。
 */
export function slowMovers(txns: Txn[], patterns: Pattern[], now = Date.now(), opts: { days?: number; minStock?: number } = {}): SlowMover[] {
  const days = opts.days ?? SLOW_DAYS;
  const minStock = opts.minStock ?? SLOW_MIN_STOCK;
  const stock = stockByCode(txns.filter((t) => t.at <= now));
  const demand = demandByCode(patterns, isActive);
  const refunded = refundedIds(txns);
  const { byCode, fallbackPrice } = unitPriceByCode(txns);
  const first = new Map<string, number>();
  const lastBuy = new Map<string, number>();
  const lastUse = new Map<string, number>();
  for (const t of txns) {
    if (t.deleted || t.at > now) continue;
    first.set(t.code, Math.min(first.get(t.code) ?? t.at, t.at));
    if (t.kind === "purchase" && t.delta > 0 && t.at > (lastBuy.get(t.code) ?? -Infinity)) lastBuy.set(t.code, t.at);
    if (t.kind === "consume" && t.delta < 0 && !refunded.has(t.id) && t.at > (lastUse.get(t.code) ?? -Infinity)) lastUse.set(t.code, t.at);
  }
  const rows: SlowMover[] = [];
  for (const [code, raw] of Object.entries(stock)) {
    const qty = Math.round(raw);
    if (qty < minStock || (demand[code] ?? 0) > 0) continue;
    const anchor = Math.max(first.get(code) ?? 0, lastBuy.get(code) ?? 0, lastUse.get(code) ?? 0);
    const idleDays = Math.floor((now - anchor) / DAY);
    if (idleDays < days) continue;
    const own = byCode[code];
    const price = own ?? fallbackPrice;
    rows.push({ code, stock: qty, idleDays, lastConsumeAt: lastUse.get(code) ?? null, unitPrice: price, value: price == null ? null : qty * price, estimated: own == null && price != null });
  }
  return rows.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || b.stock - a.stock || a.code.localeCompare(b.code));
}
