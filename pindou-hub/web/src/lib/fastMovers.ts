// 已完成拼豆的高消耗色号分析（纯函数，不碰存储）。
// 主口径复用 forecast.consumeRates 的去退回 consume 流水，确保与真实扣库存严格一致；
// 同时独立统计每个色号自己的消耗事件数与已完成图纸出现次数，并把“已完成但未扣库存”的图纸单独提示，不静默相加。
import type { Counts, Pattern, Txn } from "./model";
import { totalOf } from "./model";
import { compareCodes, refundedIds } from "./inventory";
import { MONTH_MS, RATE_MONTHS, consumeRates, type ConsumeRates } from "./forecast";

const DAY = 86_400_000;

export const DEFAULT_FAST_MIN_MONTHLY = 1200;
export const DEFAULT_FAST_MAX_COVER_DAYS = 60;
export const DEFAULT_FAST_MIN_EVENTS = 2;

export type FastMoverRow = {
  code: string;
  /** 累计消耗颗数（主口径为有效 consume 流水之和；无流水兜底时为已完成图纸之和） */
  consumed: number;
  /** 占全部消耗的比例 0–1 */
  share: number;
  /** 该色号独立的消耗事件数（按 batchId / patternId 去重） */
  consumeEvents: number;
  /** 出现在多少张已完成图纸中 */
  donePatterns: number;
  /** 在已完成图纸中的累计用量（counts × copies），仅供对照，不与流水相加 */
  donePatternBeads: number;
  /** 加权月均消耗（颗）；样本不足（thin）时为 null */
  perMonth: number | null;
  /** 当前现货库存 */
  stock: number;
  /** 按月均消耗预计还够用多少天；无速度或未用过时为 null，无库存且有消耗时为 0 */
  daysOfCover: number | null;
  /** 是否命中“消耗特别快”标记 */
  isFast: boolean;
  /** 一句话说明为什么被标为消耗快（或消耗事实） */
  reason: string;
};

export type UnconsumedDonePattern = {
  id: string;
  name: string;
  beads: number;
};

export type FastMoversResult = {
  /** 数据来源：ledger=去退回 consume 流水（主口径）；done-patterns=无流水时按已完成图纸兜底；none=暂无数据 */
  source: "ledger" | "done-patterns" | "none";
  /** 样本是否不足以估算月均速度（沿用 consumeRates.thin） */
  thin: boolean;
  /** 消耗流水实际跨度天数（不足 30 天时界面明确标注“基于近 N 天”） */
  spanDays: number;
  /** 全部已完成图纸数量 */
  doneTotal: number;
  /** 有效消耗总颗数 */
  totalConsumed: number;
  /** 原始 consumeRates，供下游复用 */
  rates: ConsumeRates;
  /** 一句话口径说明 */
  basis: string;
  /** 已完成但未扣库存的图纸列表（单独提示，绝不静默叠加进消耗） */
  unconsumedDone: UnconsumedDonePattern[];
  /** 全部有消耗记录的色号（消耗快优先，再按速度/用量降序） */
  all: FastMoverRow[];
  /** 命中“消耗特别快”的色号子集 */
  fast: FastMoverRow[];
  /** 快捷索引：code -> FastMoverRow */
  byCode: Record<string, FastMoverRow>;
};

export type FastMoverOptions = {
  now?: number;
  /** 有速度时：月均消耗达到该值即判为消耗快（默认 1200 颗/月） */
  minMonthly?: number;
  /** 有速度时：按月均速度现有库存可用天数 ≤ 该值即判为消耗快（默认 60 天） */
  maxCoverDays?: number;
  /** 至少出现多少次独立消耗事件才判为“消耗特别快”，避免单张大图偶发噪音（默认 2） */
  minEvents?: number;
  /** 最多返回多少条（仅影响 fast/all 截断，不传则返回全部） */
  limit?: number;
};

export function analyzeFastMovers(
  patterns: Pattern[],
  txns: Txn[],
  stock: Counts,
  opts: FastMoverOptions = {}
): FastMoversResult {
  const now = opts.now ?? Date.now();
  const minMonthly = Math.max(1, opts.minMonthly ?? DEFAULT_FAST_MIN_MONTHLY);
  const maxCoverDays = Math.max(1, opts.maxCoverDays ?? DEFAULT_FAST_MAX_COVER_DAYS);
  const minEvents = Math.max(1, opts.minEvents ?? DEFAULT_FAST_MIN_EVENTS);

  const rates = consumeRates(txns, now);
  const refunded = refundedIds(txns);

  const ledgerRows = txns.filter(
    (t) => !t.deleted && t.kind === "consume" && t.delta < 0 && t.at <= now && !refunded.has(t.id)
  );
  // 与 consumeRates 保持完全一致的最近 6 个月统计窗口，避免用陈年历史凑够 2 次事件门槛或误报时间跨度
  const recentLedgerRows = ledgerRows.filter((t) => now - t.at < RATE_MONTHS * MONTH_MS);
  const consumedPatternIds = new Set<string>();
  const ledgerByCode: Counts = {};
  const recentEventsByCode = new Map<string, Set<string>>();
  const allEventsByCode = new Map<string, Set<string>>();
  let earliestRecentAt = Infinity;

  for (const t of ledgerRows) {
    const qty = -t.delta;
    ledgerByCode[t.code] = (ledgerByCode[t.code] ?? 0) + qty;
    if (t.patternId) consumedPatternIds.add(t.patternId);
    const evKey = t.batchId ?? t.patternId ?? t.id;
    let allSet = allEventsByCode.get(t.code);
    if (!allSet) {
      allSet = new Set<string>();
      allEventsByCode.set(t.code, allSet);
    }
    allSet.add(evKey);
  }

  for (const t of recentLedgerRows) {
    const evKey = t.batchId ?? t.patternId ?? t.id;
    let set = recentEventsByCode.get(t.code);
    if (!set) {
      set = new Set<string>();
      recentEventsByCode.set(t.code, set);
    }
    set.add(evKey);
    if (t.at < earliestRecentAt) earliestRecentAt = t.at;
  }

  // 跨度从最近 6 个月窗口内最早一条有效消耗算到 now，避免“62-64 天前的三条流水”被误写成“基于近 2 天”
  const spanDays = recentLedgerRows.length > 0 ? Math.max(1, Math.round((now - earliestRecentAt) / DAY)) : 0;

  const donePatterns = patterns.filter((p) => !p.deleted && p.status === "done");
  const doneTotal = donePatterns.length;
  const doneCountByCode: Counts = {};
  const doneBeadsByCode: Counts = {};
  const unconsumedDone: UnconsumedDonePattern[] = [];

  for (const p of donePatterns) {
    const copies = Math.max(1, p.copies || 1);
    let patBeads = 0;
    for (const [code, n] of Object.entries(p.counts)) {
      if (!(n > 0)) continue;
      doneCountByCode[code] = (doneCountByCode[code] ?? 0) + 1;
      doneBeadsByCode[code] = (doneBeadsByCode[code] ?? 0) + n * copies;
      patBeads += n * copies;
    }
    if (!p.consumed && !consumedPatternIds.has(p.id) && patBeads > 0) {
      unconsumedDone.push({ id: p.id, name: p.name, beads: patBeads });
    }
  }

  const hasLedger = ledgerRows.length > 0;
  const hasDone = doneTotal > 0 && Object.keys(doneBeadsByCode).length > 0;
  const source: FastMoversResult["source"] = hasLedger ? "ledger" : hasDone ? "done-patterns" : "none";

  const primaryCounts = source === "ledger" ? ledgerByCode : source === "done-patterns" ? doneBeadsByCode : {};
  const totalConsumed = totalOf(primaryCounts);
  const codes = Object.keys(primaryCounts).filter((c) => primaryCounts[c] > 0);

  const all: FastMoverRow[] = codes.map((code) => {
    const consumed = primaryCounts[code] ?? 0;
    const share = totalConsumed > 0 ? consumed / totalConsumed : 0;
    // 逐色事件门槛统一取最近 6 个月窗口，防止稀少流水时 6 个月外的陈年记录触发“消耗快”
    const consumeEvents = source === "ledger" ? (recentEventsByCode.get(code)?.size ?? 0) : (doneCountByCode[code] ?? 0);
    const donePatCount = doneCountByCode[code] ?? 0;
    const donePatBeads = doneBeadsByCode[code] ?? 0;
    const have = Math.max(0, stock[code] ?? 0);
    const perMonth = source === "ledger" && !rates.thin ? (rates.perMonth[code] ?? 0) : null;
    const daysOfCover =
      perMonth !== null && perMonth > 0
        ? have > 0
          ? Math.max(1, Math.round(have / (perMonth / 30)))
          : 0
        : null;

    let isFast = false;
    let reason = "";
    if (perMonth !== null) {
      const hitMonthly = perMonth >= minMonthly;
      const hitCover = daysOfCover !== null && daysOfCover <= maxCoverDays;
      isFast = consumeEvents >= minEvents && (hitMonthly || hitCover);
      if (hitMonthly && hitCover && daysOfCover !== null) {
        reason = `月均 ${Math.round(perMonth)} 颗，现货仅够约 ${daysOfCover} 天`;
      } else if (hitMonthly) {
        reason = `月均 ${Math.round(perMonth)} 颗（${consumeEvents} 次消耗）`;
      } else if (hitCover && daysOfCover !== null) {
        reason = daysOfCover === 0 ? "现货已空，近期有持续消耗" : `现货仅够约 ${daysOfCover} 天`;
      } else {
        reason = `累计消耗 ${consumed} 颗`;
      }
    } else {
      // 样本不足时不做速度外推，只按事实标记高频高量（且要求至少出现在 2 张/2 次中）
      isFast = consumeEvents >= minEvents && consumed >= 300;
      reason = donePatCount > 0
        ? `累计 ${consumed} 颗 · ${donePatCount}/${doneTotal} 张已完成`
        : `累计 ${consumed} 颗（${consumeEvents} 次）`;
    }

    return {
      code,
      consumed,
      share,
      consumeEvents,
      donePatterns: donePatCount,
      donePatternBeads: donePatBeads,
      perMonth,
      stock: have,
      daysOfCover,
      isFast,
      reason
    };
  });

  all.sort((a, b) => {
    if (a.isFast !== b.isFast) return a.isFast ? -1 : 1;
    const rateDiff = (b.perMonth ?? -1) - (a.perMonth ?? -1);
    if (Math.abs(rateDiff) > 1e-6) return rateDiff;
    if (b.consumed !== a.consumed) return b.consumed - a.consumed;
    if (b.consumeEvents !== a.consumeEvents) return b.consumeEvents - a.consumeEvents;
    return compareCodes(a.code, b.code);
  });

  const fast = all.filter((r) => r.isFast);
  const byCode: Record<string, FastMoverRow> = {};
  for (const r of all) byCode[r.code] = r;

  let basis = "还没有已完成拼豆或消耗记录。";
  if (source === "ledger" && !rates.thin) {
    basis =
      rates.months === 1 && spanDays < 30
        ? `基于近 ${spanDays} 天共 ${rates.events} 次扣库存记录估算（不足 1 个月，月均仅供参考）`
        : `基于最近 ${rates.months} 个月共 ${rates.events} 次扣库存记录估算`;
  } else if (source === "ledger") {
    basis = `消耗记录还少（${rates.events} 次），暂按累计消耗展示，不外推月均速度`;
  } else if (source === "done-patterns") {
    basis = `暂无扣库存流水，暂按 ${doneTotal} 张已完成图纸的用量展示`;
  }

  return {
    source,
    thin: source !== "ledger" || rates.thin,
    spanDays,
    doneTotal,
    totalConsumed,
    rates,
    basis,
    unconsumedDone,
    all: opts.limit ? all.slice(0, opts.limit) : all,
    fast: opts.limit ? fast.slice(0, opts.limit) : fast,
    byCode
  };
}
