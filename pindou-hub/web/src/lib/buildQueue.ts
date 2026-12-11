// “接下来拼”队列的纯计算：按顺序给每张图纸分库存，看哪张够、哪张缺、缺的要买几包。不碰存储、不依赖 React。
// 口径与总览 / 采购一致：用量 = 每色用量 × 份数，含损耗向上取整（withLoss）；制作中的图纸拼装进度不扣库存
// （豆子在“标记完成”时才从库存扣），所以制作中的图纸和其他图纸一样按整张用量算。
import type { Counts, Pattern } from "./model";
import { compareCodes, withLoss } from "./inventory";
import { DEFAULT_PRICE_1200, estimateCostForRows, formatMoney, formatPackLines, linesCount, type PackLine } from "./purchase";
import type { Seller } from "./sellers";

export type QueueShort = { code: string; need: number; have: number; gap: number };
export type QueueVerdict = "ready" | "short" | "readyAfterArrival";

export type QueueRow = {
  id: string;
  name: string;
  copies: number;
  /** 每个色号含份数、含损耗的用量 */
  needs: Counts;
  needed: number;
  verdict: QueueVerdict;
  /** 轮到它时库存不够的色号（缺口大的在前）；ready 时为空 */
  short: QueueShort[];
  shortBeads: number;
  /** 轮到它时扣掉前面图纸后剩下的库存够不够（等同 verdict === "ready"） */
  ready: boolean;
};

export type BuyRow = {
  code: string;
  /** 整个队列在这个色号上的缺口（未扣在途） */
  shortfall: number;
  /** 在途订单已覆盖的部分 */
  inTransit: number;
  /** 还要买的颗数 = 缺口 − 在途 */
  need: number;
  lines: PackLine[];
  packText: string;
  /** 实际买到的颗数（整包，可能多于 need） */
  beads: number;
  cost: number;
};

export type LowAfter = { code: string; after: number; floor: number };

export type QueueState = "empty" | "ready" | "partial" | "short" | "transit";

export type QueueResult = {
  rows: QueueRow[];
  /** 从队首起连续“库存直接够”的张数（可以直接开工的前 N 张） */
  readyCount: number;
  state: QueueState;
  /** 整个队列每个色号的缺口（未扣在途） */
  shortfall: Counts;
  /** 在途订单里实际用来补缺口的颗数 */
  transitUsed: Counts;
  /** 扣掉在途之后真正要买的颗数 */
  toBuy: Counts;
  buy: BuyRow[];
  packLines: PackLine[];
  packText: string;
  packCount: number;
  buyBeads: number;
  cost: number;
  /** 整个队列拼完、按建议补货后每个色号剩多少（库存 + 在途 + 买的 − 用的；只列库存里有或队列用到的色号） */
  leftover: Counts;
  /** 队列用到、拼完后会低于最低库存的色号 */
  lowAfter: LowAfter[];
  totalNeeded: number;
};

export type QueueInput = {
  queue: string[] | undefined;
  patterns: Pattern[];
  stock: Counts;
  lossRate: number;
  /** 在途订单还欠的颗数；不传 = 不考虑在途 */
  transit?: Counts;
  lowStock?: number;
  minStock?: Counts;
  price1200?: number;
  seller?: Seller;
};

/** 队列里仍然有效的图纸 id：去重、保持顺序，已删除 / 已完成 / 不存在的去掉。 */
export function validQueue(queue: string[] | undefined, patterns: Pattern[]): string[] {
  const byId = new Map(patterns.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of Array.isArray(queue) ? queue : []) {
    if (typeof id !== "string" || seen.has(id)) continue;
    const p = byId.get(id);
    if (!p || p.deleted || p.status === "done") continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 在队尾加入（已在队列里的不重复）。返回新队列。 */
export function addToQueue(queue: string[], ids: string[]): string[] {
  const out = [...queue];
  for (const id of ids) if (!out.includes(id)) out.push(id);
  return out;
}

export function removeFromQueue(queue: string[], id: string): string[] {
  return queue.filter((x) => x !== id);
}

/** 上移 / 下移一位；已在两端时原样返回。 */
export function moveInQueue(queue: string[], id: string, dir: -1 | 1): string[] {
  const i = queue.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= queue.length) return queue;
  const out = [...queue];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

export function analyzeQueue(input: QueueInput): QueueResult {
  const { patterns, lossRate } = input;
  const price1200 = input.price1200 ?? DEFAULT_PRICE_1200;
  const ids = validQueue(input.queue, patterns);
  const byId = new Map(patterns.map((p) => [p.id, p]));

  const remaining: Counts = {};
  for (const [code, n] of Object.entries(input.stock)) remaining[code] = Math.max(0, n || 0);
  const transitLeft: Counts = {};
  for (const [code, n] of Object.entries(input.transit ?? {})) if (n > 0) transitLeft[code] = n;
  const used: Counts = {};
  const shortfall: Counts = {};
  const transitUsed: Counts = {};
  const rows: QueueRow[] = [];

  for (const id of ids) {
    const p = byId.get(id)!;
    const copies = Math.max(1, p.copies || 1);
    const needs: Counts = {};
    let needed = 0;
    for (const [code, n] of Object.entries(p.counts)) {
      if (!(n > 0)) continue;
      const need = withLoss(n * copies, lossRate);
      if (need <= 0) continue;
      needs[code] = need;
      needed += need;
    }
    const short: QueueShort[] = [];
    let coveredByTransit = true;
    for (const code of Object.keys(needs).sort(compareCodes)) {
      const need = needs[code];
      used[code] = (used[code] ?? 0) + need;
      const have = remaining[code] ?? 0;
      const take = Math.min(have, need);
      remaining[code] = have - take; // 缺的这张也先拿走手上有的，后面的图纸看到的是剩下的
      const gap = need - take;
      if (gap <= 0) continue;
      short.push({ code, need, have, gap });
      shortfall[code] = (shortfall[code] ?? 0) + gap;
      const fromTransit = Math.min(transitLeft[code] ?? 0, gap);
      if (fromTransit > 0) {
        transitLeft[code] -= fromTransit;
        transitUsed[code] = (transitUsed[code] ?? 0) + fromTransit;
      }
      if (fromTransit < gap) coveredByTransit = false;
    }
    short.sort((a, b) => b.gap - a.gap || compareCodes(a.code, b.code));
    rows.push({
      id, name: p.name, copies, needs, needed, short,
      shortBeads: short.reduce((s, x) => s + x.gap, 0),
      ready: !short.length,
      verdict: !short.length ? "ready" : coveredByTransit ? "readyAfterArrival" : "short"
    });
  }

  let readyCount = 0;
  while (readyCount < rows.length && rows[readyCount].ready) readyCount++;

  const toBuy: Counts = {};
  const needsByCode: Array<{ code: string; shortfall: number; inTransit: number; need: number }> = [];
  for (const code of Object.keys(shortfall).sort(compareCodes)) {
    const left = shortfall[code] - (transitUsed[code] ?? 0);
    if (left > 0) toBuy[code] = left;
    needsByCode.push({ code, shortfall: shortfall[code], inTransit: transitUsed[code] ?? 0, need: Math.max(0, left) });
  }
  // 按整单报价，不把每个色号各自的 4000 颗参考价简单相加；同时沿用卖家的色系和起购限制。
  const estimate = estimateCostForRows(needsByCode.filter((b) => b.need > 0).map((b) => ({ code: b.code, qty: b.need })), price1200, input.seller);
  const buy: BuyRow[] = needsByCode.map((b) => {
    const estimated = estimate.byCode[b.code];
    const lines = estimated?.lines ?? [];
    return {
      code: b.code, shortfall: b.shortfall, inTransit: b.inTransit, need: b.need,
      lines, packText: formatPackLines(lines), beads: estimated?.beads ?? 0, cost: estimated?.cost ?? 0
    };
  });
  const packLines = estimate.lines;
  const bought: Counts = {};
  for (const b of buy) bought[b.code] = b.beads;

  const leftover: Counts = {};
  for (const code of new Set([...Object.keys(input.stock), ...Object.keys(used)])) {
    leftover[code] = Math.max(0, input.stock[code] ?? 0) + (transitUsed[code] ?? 0) + (bought[code] ?? 0) - (used[code] ?? 0);
  }
  const lowAfter: LowAfter[] = [];
  for (const code of Object.keys(used).sort(compareCodes)) {
    const floor = Math.max(0, input.minStock?.[code] ?? input.lowStock ?? 0);
    const after = leftover[code] ?? 0;
    if (floor > 0 && after < floor) lowAfter.push({ code, after, floor });
  }

  const toBuyColors = Object.keys(toBuy).length;
  const state: QueueState = !rows.length ? "empty"
    : readyCount === rows.length ? "ready"
    : !toBuyColors ? "transit"
    : readyCount === 0 ? "short" : "partial";

  return {
    rows, readyCount, state, shortfall, transitUsed, toBuy, buy, packLines,
    packText: formatPackLines(packLines), packCount: linesCount(packLines),
    buyBeads: estimate.beads, cost: estimate.cost, leftover, lowAfter,
    totalNeeded: rows.reduce((s, r) => s + r.needed, 0)
  };
}

/** 顶部那一句话：库存够 / 前 K 张可以直接拼 / 第一张就缺 / 在途的货到了就够。 */
export function verdictText(r: QueueResult): string {
  const n = r.rows.length;
  const colors = Object.keys(r.toBuy).length;
  switch (r.state) {
    case "empty": return "还没有选要拼的图纸";
    case "ready": return `库存够，这 ${n} 张都可以直接拼`;
    case "transit": return "在途的货到了就够";
    case "short":
      if (r.rows[0].verdict === "short") return `第一张就缺 ${r.rows[0].short.length} 个色号，先补货`;
      return `第一张等在途的货到了才够，后面要补 ${colors} 个色号（买 ${r.packCount} 包，约 ${formatMoney(r.cost)}）`;
    default: return `前 ${r.readyCount} 张可以直接拼，后面 ${n - r.readyCount} 张要补 ${colors} 个色号（买 ${r.packCount} 包，约 ${formatMoney(r.cost)}）`;
  }
}

/** 复制用的补货清单：每行“色号 颗数 包数”，颗数是还要买的缺口，最后一行合计。没有要买的返回空串。 */
export function restockText(r: QueueResult): string {
  const rows = r.buy.filter((b) => b.need > 0);
  if (!rows.length) return "";
  return [...rows.map((b) => `${b.code} ${b.need} ${b.packText}`), `合计 ${r.packCount} 包 ${r.buyBeads} 颗 ${formatMoney(r.cost)}`].join("\n");
}
