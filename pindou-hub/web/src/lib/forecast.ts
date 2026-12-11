// 补货预告的纯计算：不碰存储、不依赖 React。
// 口径：需求 = 计划拼 / 制作中的图纸（份数 × 每份用量 × (1 + 损耗) 向上取整）；
// 在途 = 所有在途订单（已下单 / 部分到货）里还没到的数量；消耗速度 = 最近 6 个 30 天窗口里 consume 流水的加权平均（越近权重越大）。
import type { Counts, Pattern, SharedPrefs, Txn } from "./model";
import { compareCodes, isActive, refundedIds, withLoss } from "./inventory";
import {
  DEFAULT_PRICE_1200, countsOfLines, estimateCostForRows, formatMoney, formatPurchaseText, packBeads,
  type PackCounts, type PackLine
} from "./purchase";
import { builtinSeller, withPrice1200, type Seller } from "./sellers";
import { readOrders, transitByCode, type Order } from "./orders";

/** 1200 颗装可选的单价（元/包）：采购页的下拉框、采购清单和补货预告共用同一个设置。 */
export const PRICE_1200_CHOICES = [1.26, 1.5] as const;

/** 把任意值规整成可选档位之一，不认识的一律回到 1.26。 */
export function normalizePrice1200(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  return PRICE_1200_CHOICES.find((c) => c === n) ?? DEFAULT_PRICE_1200;
}

/** 当前生效的 1200 颗装单价：用户在偏好里选过的；没选过就是 1.26。 */
export function price1200Of(prefs: { price1200?: number } | null | undefined): number {
  return normalizePrice1200(prefs?.price1200);
}

export type Horizon = 1 | 2 | 3;
export type ForecastStatus = "now" | "plan" | "soon" | "ok";

export const STATUS_TEXT: Record<ForecastStatus, string> = { now: "现在就缺", plan: "拼完计划后不够", soon: "快用完", ok: "够用" };

const DAY = 86_400_000;
/** 一个“月”按 30 天算，避免日历月长短不一。 */
export const MONTH_MS = 30 * DAY;
/** 最多看最近几个月的消耗。 */
export const RATE_MONTHS = 6;
/** 消耗记录少于这个次数（按“一次完成图纸”计）就不估速度。 */
export const MIN_CONSUME_EVENTS = 3;

/** 运输需 3–5 天。耗尽时间只看已入库余量，在途单独列出供跟进。 */
export function deliveryAlerts(stock: Counts, rates: ConsumeRates, transit: Counts) {
  if (rates.thin) return [];
  return Object.entries(rates.perMonth).flatMap(([code, monthly]) => {
    if (!(monthly > 0)) return [];
    const daily = monthly / 30;
    const onHand = Math.max(0, stock[code] ?? 0);
    const daysLeft = onHand / daily;
    if (daysLeft > 5) return [];
    return [{ code, onHand, daily, daysLeft, urgent: daysLeft < 3, incoming: transit[code] ?? 0 }];
  }).sort((a, b) => a.daysLeft - b.daysLeft || compareCodes(a.code, b.code));
}

export type ConsumeRates = {
  /** 每个色号每月平均消耗（颗）；记录太少时为空对象 */
  perMonth: Counts;
  /** 参与统计的窗口数（1–6） */
  months: number;
  /** 不同的“消耗事件”数（按批次 / 图纸 / 流水去重） */
  events: number;
  /** 记录太少，不估速度 */
  thin: boolean;
};

/**
 * 加权月均消耗。窗口 i（0 = 最近 30 天）权重 = 窗口数 − i。
 * 窗口数 = 第一条消耗记录距今多少个 30 天（向上取整，1–6）：开始记录之前的月份不算 0。
 * 消耗事件少于 MIN_CONSUME_EVENTS 时不估速度（thin = true，perMonth 为空）。
 */
export function consumeRates(txns: Txn[], now = Date.now()): ConsumeRates {
  // 已被“放回库存”冲掉的消耗（图纸重新打开）不算日常用量
  const refunded = refundedIds(txns);
  const rows = txns.filter((t) => !t.deleted && t.kind === "consume" && t.delta < 0 && t.at <= now && !refunded.has(t.id));
  const recent = rows.filter((t) => now - t.at < RATE_MONTHS * MONTH_MS);
  const events = new Set(recent.map((t) => t.batchId ?? t.patternId ?? t.id)).size;
  if (!rows.length) return { perMonth: {}, months: 0, events: 0, thin: true };
  const first = rows.reduce((earliest, t) => Math.min(earliest, t.at), now);
  const months = Math.min(RATE_MONTHS, 1 + Math.floor((now - first) / MONTH_MS));
  if (events < MIN_CONSUME_EVENTS) return { perMonth: {}, months, events, thin: true };
  const weightSum = (months * (months + 1)) / 2;
  const sums: Counts = {};
  for (const t of recent) {
    const i = Math.floor((now - t.at) / MONTH_MS);
    if (i >= months) continue;
    sums[t.code] = (sums[t.code] ?? 0) + -t.delta * (months - i);
  }
  const perMonth: Counts = {};
  for (const [code, s] of Object.entries(sums)) perMonth[code] = s / weightSum;
  return { perMonth, months, events, thin: false };
}

export type ForecastRow = {
  code: string;
  stock: number;
  /** 已下单、还没入库的数量 */
  incoming: number;
  /** 计划图纸含损耗需求 */
  committed: number;
  /** 计划拼完后还差多少（已算上现有库存和在途） */
  shortfall: number;
  /** 拼完计划后的预计库存（可为负） */
  projected: number;
  /** 每月平均消耗；没有估计时为 0 */
  perMonth: number;
  /** 按消耗速度预计用完的时间；没有速度时为 null；已经没了 = now */
  runOutAt: number | null;
  runOutDays: number | null;
  status: ForecastStatus;
  label: string;
  /** 为覆盖计划 + 所选周期的日常消耗，至少要买的颗数（取整成包之前） */
  wanted: number;
  packs: PackCounts;
  /** 实际规格包明细（含自定义规格，如 700 颗包） */
  lines?: PackLine[];
  /** 实际买到的颗数（整包） */
  buyBeads: number;
  cost: number;
  /** 当前卖家没有可用包规格，无法履约该色号 */
  unfulfilled?: boolean;
};

export type ForecastResult = {
  inventoryReady: boolean;
  horizon: Horizon;
  /** 本次估价用的 1200 颗装单价（元/包） */
  price1200: number;
  /** 本次估价所用卖家名称 */
  sellerName?: string;
  sellerBuiltin?: boolean;
  /** 当前卖家无法履约的色号列表 */
  unfulfilledCodes?: string[];
  thin: boolean;
  /** 一句话说明数据够不够 */
  basis: string;
  rates: ConsumeRates;
  /** 按紧急程度排序、需要关注的色号（够用的不在里面） */
  rows: ForecastRow[];
  okCount: number;
  totals: { colors: number; beads: number; cost: number; packs: PackCounts };
};

export const FORMULA_NOTE = "建议数量 = 计划图纸含损耗用量 + 所选周期的日常消耗 − 现有库存 − 已下单未入库，再凑成整包。日常消耗取最近 6 个月的加权平均，近期权重更大。";

/** “2×1200 + 1×500”→ 给人看的包装说明，优先使用真实规格 lines（支持任意自定义规格如 700 颗）。 */
export function formatPackText(packs: PackCounts, lines?: PackLine[]): string {
  if (lines?.length) {
    const customParts = lines.filter((l) => l.n > 0).map((l) => `${l.beads}颗×${l.n}`);
    if (customParts.length) return customParts.join(" + ");
  }
  const parts: string[] = [];
  if (packs.p4000) parts.push(`4000颗×${packs.p4000}`);
  if (packs.p1200) parts.push(`1200颗×${packs.p1200}`);
  if (packs.p500) parts.push(`500颗×${packs.p500}`);
  return parts.length ? parts.join(" + ") : "—";
}

export function horizonLabel(h: Horizon): string {
  return `${h} 个月`;
}

/** 日期 MM-DD，本地时区。 */
export function dayText(at: number): string {
  const d = new Date(at);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function statusLabel(status: ForecastStatus, runOutDays: number | null): string {
  if (status === "soon" && runOutDays != null) return `约 ${Math.max(1, Math.round(runOutDays / 7))} 周后用完`;
  return STATUS_TEXT[status];
}

/** 给每个要买的色号取整成整包：统一经由 estimateCostForRows，保证与采购清单/方案同一套阶梯与 500 颗规则。 */
export function roundToPacks(
  wanted: Array<{ code: string; qty: number }>,
  price1200 = DEFAULT_PRICE_1200,
  seller?: Seller
): Array<{ code: string; packs: PackCounts; lines: PackLine[]; beads: number; cost: number }> {
  const valid = wanted.filter((w) => w.qty > 0);
  if (!valid.length) return [];
  const sel = withPrice1200(seller ?? builtinSeller(price1200), price1200);
  const est = estimateCostForRows(valid, price1200, sel);
  return valid.map((w) => {
    const r = est.byCode[w.code];
    const lines = r?.lines ?? [];
    const packs = lines.length ? countsOfLines(lines) : { p4000: 0, p1200: 0, p500: 0 };
    return { code: w.code, packs, lines, beads: r?.beads ?? 0, cost: r?.cost ?? 0 };
  });
}

export type ForecastInput = {
  patterns: Pattern[];
  txns: Txn[];
  /** orders / lastOrder 只在没传 orders 参数时用来读出在途订单（旧偏好里的 lastOrder 会自动折成一张订单） */
  prefs: Pick<SharedPrefs, "lossRate" | "inventoryStartedAt"> & {
    price1200?: number;
    orders?: SharedPrefs["orders"];
    lastOrder?: SharedPrefs["lastOrder"];
    lowStock?: number;
    minStock?: Counts;
  };
  /** 所有订单；不传就从 prefs 里读 */
  orders?: Order[];
  /** 仍然有效的入库批次（撤销过的批次不算到货）；不传表示都有效 */
  liveBatches?: ReadonlySet<string>;
  horizon?: Horizon;
  now?: number;
  price1200?: number;
  /** 可选卖家报价；不传则用内置默认卖家 */
  seller?: Seller;
};

export function forecastNeeds(input: ForecastInput): ForecastResult {
  const now = input.now ?? Date.now();
  const horizon: Horizon = input.horizon ?? 2;
  const price1200 = input.price1200 != null ? normalizePrice1200(input.price1200) : price1200Of(input.prefs);
  const loss = input.prefs.lossRate;
  const live = input.txns.filter((t) => !t.deleted);
  const inventoryReady = !!input.prefs.inventoryStartedAt || live.length > 0;
  const rates = consumeRates(input.txns, now);
  const emptyPacks: PackCounts = { p4000: 0, p1200: 0, p500: 0 };
  const basis = rates.thin
    ? "消耗记录还少，暂时只按计划图纸预告"
    : `按最近 ${rates.months} 个月共 ${rates.events} 次消耗记录估算日常用量`;
  const base: ForecastResult = { inventoryReady, horizon, price1200, thin: rates.thin, basis, rates, rows: [], okCount: 0, totals: { colors: 0, beads: 0, cost: 0, packs: emptyPacks } };
  if (!inventoryReady) return base;

  const stock: Counts = {};
  const seen = new Set<string>();
  for (const t of live) {
    stock[t.code] = (stock[t.code] ?? 0) + t.delta;
    seen.add(t.code);
  }
  const raw: Counts = {};
  for (const p of input.patterns) {
    if (!isActive(p)) continue;
    const copies = Math.max(1, p.copies || 1);
    for (const [code, n] of Object.entries(p.counts)) if (n > 0) raw[code] = (raw[code] ?? 0) + n * copies;
  }
  const incoming: Counts = transitByCode(input.orders ?? readOrders(input.prefs), input.liveBatches);

  // 只看“用过 / 存过 / 计划要用”的色号；从没碰过的色号不会被当成快用完。
  const codes = new Set<string>([...seen, ...Object.keys(raw)]);
  const rows: ForecastRow[] = [];
  const wantedList: Array<{ code: string; qty: number }> = [];
  let okCount = 0;
  for (const code of codes) {
    const have = Math.max(0, stock[code] ?? 0);
    const inc = incoming[code] ?? 0;
    const committed = raw[code] ? withLoss(raw[code], loss) : 0;
    const perMonth = rates.perMonth[code] ?? 0;
    const floor = input.prefs.lowStock != null ? Math.max(0, input.prefs.minStock?.[code] ?? input.prefs.lowStock) : 0;
    const effective = have + inc;
    const projected = effective - committed;
    const shortfall = Math.max(0, -projected);
    const runOutDays = perMonth > 0 ? Math.max(0, projected) / (perMonth / 30) : null;
    const projectedAfterHorizon = projected - perMonth * horizon;
    let status: ForecastStatus = "ok";
    if ((committed > 0 || perMonth > 0) && effective <= 0) status = "now";
    else if (committed > 0 && projected < 0) status = "plan";
    else if (floor > 0 && (committed > 0 || seen.has(code)) && projected < floor) status = "plan";
    else if (runOutDays != null && runOutDays <= horizon * 30) status = "soon";
    else if (floor > 0 && perMonth > 0 && projectedAfterHorizon < floor) status = "soon";
    const wanted = Math.max(0, Math.ceil(committed + floor + perMonth * horizon - effective - 1e-9));
    if (status === "ok") { okCount += 1; continue; }
    const runOutAt = status === "now" ? now : runOutDays != null ? now + runOutDays * DAY : null;
    rows.push({
      code, stock: have, incoming: inc, committed, shortfall, projected, perMonth, runOutAt,
      runOutDays: status === "now" ? 0 : runOutDays, status, label: statusLabel(status, runOutDays), wanted,
      packs: emptyPacks, buyBeads: 0, cost: 0
    });
    if (wanted > 0) wantedList.push({ code, qty: wanted });
  }

  const sel = withPrice1200(input.seller ?? builtinSeller(price1200), price1200);
  const est = estimateCostForRows(wantedList, price1200, sel);
  const rounded = new Map(roundToPacks(wantedList, price1200, sel).map((r) => [r.code, r]));
  let totalPacks: PackCounts = { ...emptyPacks };
  const unfulfilledCodes: string[] = [];
  for (const row of rows) {
    const r = rounded.get(row.code);
    if (!r) continue;
    if (row.wanted > 0 && r.beads <= 0) {
      row.unfulfilled = true;
      unfulfilledCodes.push(row.code);
      continue;
    }
    row.packs = r.packs; row.lines = r.lines; row.buyBeads = r.beads; row.cost = r.cost;
    totalPacks = { p4000: totalPacks.p4000 + r.packs.p4000, p1200: totalPacks.p1200 + r.packs.p1200, p500: totalPacks.p500 + r.packs.p500 };
  }
  const order: Record<ForecastStatus, number> = { now: 0, plan: 1, soon: 2, ok: 3 };
  rows.sort((a, b) => order[a.status] - order[b.status]
    || (a.status === "soon" ? (a.runOutDays ?? 0) - (b.runOutDays ?? 0) : b.shortfall - a.shortfall)
    || compareCodes(a.code, b.code));
  base.rows = rows;
  base.okCount = okCount;
  base.sellerName = sel.name;
  base.sellerBuiltin = !!sel.builtin;
  if (unfulfilledCodes.length) base.unfulfilledCodes = unfulfilledCodes.sort(compareCodes);
  base.totals = {
    colors: rows.filter((r) => r.buyBeads > 0).length,
    beads: est.beads,
    cost: est.cost,
    packs: totalPacks
  };
  return base;
}

/** 给卖家看的纯文本（复用采购页的格式，支持任意自定义包装规格），没有要买的返回空串。 */
export function forecastPurchaseText(rows: ForecastRow[], price1200 = DEFAULT_PRICE_1200): string {
  const items = rows
    .filter((r) => r.buyBeads > 0)
    .map((r) => ({ code: r.code, packs: r.packs, ...(r.lines?.length ? { lines: r.lines } : {}), remaining: r.wanted, singlesBeads: r.buyBeads }));
  if (!items.length) return "";
  return formatPurchaseText({ items } as unknown as Parameters<typeof formatPurchaseText>[0], price1200);
}

/** 复制用的完整文字：标题 + 清单 + 合计。 */
export function forecastCopyText(result: ForecastResult, price1200 = result.price1200): string {
  const body = forecastPurchaseText(result.rows, price1200);
  if (!body) return "";
  return [`补货清单（预计未来 ${horizonLabel(result.horizon)}）`, body, `合计约 ${result.totals.beads} 颗，${formatMoney(result.totals.cost)}`].join("\n");
}
