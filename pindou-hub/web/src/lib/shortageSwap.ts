// 缺色可用库存代替：图纸里某个颜色库存不够时，找“库存足够富余的相近色”来补缺口。纯逻辑，不碰存储。
// 和 lib/recolor.ts 的区别：recolor 处理“不在套装/库存里”的色号（整色替换）；这里处理“库存里有但不够”，
// 并且可以只换缺的那一部分格子。落盘（预览图、撤销记录）复用 recolor 的 applyRecolor / restoreRecolor。
import { ciede2000 } from "@engine/color";
import { compareCodes } from "./inventory";
import type { Matrix } from "./matrix";
import type { Counts, Pattern } from "./model";
import { colorOf } from "./palette";
import { distanceLabel, type DistanceLabel, type RecolorPlan } from "./recolor";

export type SwapStrategy = "all" | "partial";
export const STRATEGY_LABEL: Record<SwapStrategy, string> = { partial: "只换缺的部分", all: "全部换" };

export type SwapInput = {
  /** 每份的用量 */
  counts: Counts;
  /** 每份的格子；没有保存格子的图纸只能按颗数换，不能预览 */
  matrix?: Matrix;
  copies: number;
  /** 当前库存（可为负，按 0 算） */
  stock: Counts;
  /** 其它计划中 / 制作中图纸的合计需求（不含这张图纸自己） */
  otherDemand: Counts;
  /** 压箱底色号（colorStats.slowMovers）：优先消化 */
  slow?: ReadonlySet<string>;
};

/** 候选色的色差上限：只给“几乎一样 / 很接近 / 相近”，不给“差别明显”。 */
export const MAX_DELTA_E = 8;
/** 富余达到这个颗数就标“富余多”。 */
export const PLENTY_SPARE = 600;

export type ShortColor = {
  code: string;
  /** 这张图纸（含份数）要多少 */
  need: number;
  have: number;
  shortfall: number;
  /** 每份用了多少格 */
  perCopy: number;
  /** 这个颜色在图里分成几块（4 连通），最大一块多少格；没有格子数据时为 0 */
  regions: number;
  largest: number;
};

export type Region = { cells: Array<[number, number]> };

/** 把某个颜色的格子按 4 连通分块；块按格数从小到大，同样大的按位置（上到下、左到右）。 */
export function regionsOf(matrix: Matrix, code: string): Region[] {
  const h = matrix.length;
  const seen = matrix.map((row) => row.map(() => false));
  const out: Region[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < matrix[y].length; x++) {
      if (seen[y][x] || matrix[y][x] !== code) continue;
      const cells: Array<[number, number]> = [];
      const queue: Array<[number, number]> = [[y, x]];
      seen[y][x] = true;
      for (let i = 0; i < queue.length; i++) {
        const [cy, cx] = queue[i];
        cells.push([cy, cx]);
        for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const ny = cy + dy, nx = cx + dx;
          if (ny < 0 || ny >= h || nx < 0 || nx >= matrix[ny].length || seen[ny][nx] || matrix[ny][nx] !== code) continue;
          seen[ny][nx] = true;
          queue.push([ny, nx]);
        }
      }
      out.push({ cells });
    }
  }
  return out.sort((a, b) => a.cells.length - b.cells.length);
}

export function shortColors(input: SwapInput): ShortColor[] {
  const copies = Math.max(1, input.copies || 1);
  const out: ShortColor[] = [];
  for (const [code, per] of Object.entries(input.counts)) {
    if (per <= 0) continue;
    const need = per * copies;
    const have = Math.max(0, input.stock[code] ?? 0);
    if (need <= have) continue;
    const regs = input.matrix ? regionsOf(input.matrix, code) : [];
    out.push({ code, need, have, shortfall: need - have, perCopy: per, regions: regs.length, largest: regs.length ? regs[regs.length - 1].cells.length : 0 });
  }
  return out.sort((a, b) => b.shortfall - a.shortfall || compareCodes(a.code, b.code));
}

export type StrategyFit = {
  /** 每份换多少格 */
  cells: number;
  /** 总共用掉候选色多少颗（含份数） */
  beads: number;
  spareAfter: number;
  /** 整块换掉的区域数；最后一块只换一部分时 partialRegion = true */
  regions: number;
  partialRegion: boolean;
};

export type Candidate = {
  code: string;
  deltaE: number;
  label: DistanceLabel;
  /** 换之前，扣掉其它图纸、这张图纸自己和前面已采用的换色后，还能动用多少 */
  spare: number;
  slow: boolean;
  plenty: boolean;
  /** 不可行（富余不够）时为 null */
  all: StrategyFit | null;
  partial: StrategyFit | null;
};

function spareOf(input: SwapInput, code: string, claimed: Counts): number {
  const copies = Math.max(1, input.copies || 1);
  const free = (input.stock[code] ?? 0) - (input.otherDemand[code] ?? 0) - (input.counts[code] ?? 0) * copies - (claimed[code] ?? 0);
  return Math.max(0, Math.floor(free));
}

/** 只换缺的部分：整块整块地换，先换最小的块；剩下不够一整块时，在最小的未换块里取一块连在一起的格子。 */
export function pickPartialCells(matrix: Matrix, code: string, cellsNeeded: number): { cells: Array<[number, number]>; regions: number; partialRegion: boolean } {
  const regs = regionsOf(matrix, code);
  const cells: Array<[number, number]> = [];
  let regions = 0;
  let i = 0;
  while (i < regs.length && cells.length + regs[i].cells.length <= cellsNeeded) { cells.push(...regs[i].cells); regions += 1; i += 1; }
  const left = cellsNeeded - cells.length;
  if (left > 0 && i < regs.length) {
    // 块内格子按广度优先从左上角排开，取前 left 个仍然连成一团
    cells.push(...regs[i].cells.slice(0, left));
    return { cells, regions: regions + 1, partialRegion: true };
  }
  return { cells, regions, partialRegion: false };
}

function fitFor(input: SwapInput, short: ShortColor, spare: number, strategy: SwapStrategy): StrategyFit | null {
  const copies = Math.max(1, input.copies || 1);
  const cells = strategy === "all" ? short.perCopy : Math.min(short.perCopy, Math.ceil(short.shortfall / copies));
  if (cells <= 0) return null;
  if (strategy === "partial" && cells >= short.perCopy) return null; // 缺口覆盖了全部用量：和“全部换”一样，不重复列
  const beads = cells * copies;
  if (beads > spare) return null;
  let regions = 0;
  let partialRegion = false;
  if (input.matrix) {
    if (strategy === "all") regions = regionsOf(input.matrix, short.code).length;
    else { const p = pickPartialCells(input.matrix, short.code, cells); regions = p.regions; partialRegion = p.partialRegion; }
  }
  return { cells, beads, spareAfter: spare - beads, regions, partialRegion };
}

/**
 * 某个缺色的候选替代色，已排好序。
 * 取舍（给界面和使用者）：
 *  - 全部换：这个颜色在图里消失，图的颜色最干净，但要用掉更多候选色（需要它的富余 ≥ 整个颜色的用量），颜色整体偏一点；
 *  - 只换缺的部分：只换刚好补上缺口的格子，尽量少动，也更省库存。换的是整块区域（最小的块先换），每块仍是单一颜色，不会碎成斑点；
 *    但同一个颜色会有两种相近色并存。颜色用在大块区域时默认推荐它，零散小点多时默认“全部换”更整齐。
 * 排序：色差四舍五入到整数后从小到大；差不多时，压箱底的在前，再按换后还剩的富余从多到少，最后按色号。
 */
export function swapCandidates(input: SwapInput, from: string, claimed: Counts = {}): Candidate[] {
  const short = shortColors(input).find((s) => s.code === from);
  const src = colorOf(from);
  if (!short || !src) return [];
  const shortSet = new Set(shortColors(input).map((s) => s.code));
  const out: Candidate[] = [];
  for (const code of Object.keys(input.stock)) {
    if (code === from || shortSet.has(code)) continue;
    const c = colorOf(code);
    if (!c) continue;
    const spare = spareOf(input, code, claimed);
    if (spare <= 0) continue;
    const deltaE = ciede2000(src.lab, c.lab);
    if (deltaE > MAX_DELTA_E) continue;
    const all = fitFor(input, short, spare, "all");
    const partial = fitFor(input, short, spare, "partial");
    if (!all && !partial) continue;
    out.push({ code, deltaE, label: distanceLabel(deltaE), spare, slow: !!input.slow?.has(code), plenty: spare >= PLENTY_SPARE, all, partial });
  }
  const best = (c: Candidate) => (c.partial ?? c.all)!.spareAfter;
  return out.sort((a, b) =>
    Math.round(a.deltaE) - Math.round(b.deltaE)
    || Number(b.slow) - Number(a.slow)
    || best(b) - best(a)
    || a.deltaE - b.deltaE
    || compareCodes(a.code, b.code));
}

export type SwapChoice = { from: string; to: string; strategy: SwapStrategy };

/** 默认策略：缺的颜色是大块区域（最大一块 ≥ 8 格）或候选色只够补缺口时，只换缺的部分；零散小点且“全部换”可行时全部换。 */
export function defaultStrategy(short: ShortColor, cand: Candidate): SwapStrategy {
  if (!cand.partial) return "all";
  if (!cand.all) return "partial";
  return short.largest >= 8 || short.regions <= 3 ? "partial" : "all";
}

/** 每个缺色选第一个可行的候选，前面用掉的富余不会再给后面的。 */
export function defaultChoices(input: SwapInput): SwapChoice[] {
  const claimed: Counts = {};
  const out: SwapChoice[] = [];
  for (const short of shortColors(input)) {
    const cand = swapCandidates(input, short.code, claimed)[0];
    if (!cand) continue;
    const strategy = defaultStrategy(short, cand);
    const fit = strategy === "all" ? cand.all : cand.partial;
    if (!fit) continue;
    claimed[cand.code] = (claimed[cand.code] ?? 0) + fit.beads;
    out.push({ from: short.code, to: cand.code, strategy });
  }
  return out;
}

export type SwapRow = {
  from: string;
  to: string;
  strategy: SwapStrategy;
  /** 每份换多少格 / 总共用掉候选色多少颗 */
  cells: number;
  beads: number;
  regions: number;
  partialRegion: boolean;
  deltaE: number;
  label: DistanceLabel;
  spareBefore: number;
  spareAfter: number;
  /** 这一步之后，这个缺色的库存是否够了 */
  covered: boolean;
};

export type SwapPlan = {
  rows: SwapRow[];
  /** 没法执行的选择（富余被前面的换色用掉了、候选不再可行等） */
  skipped: Array<{ from: string; to: string; reason: string }>;
  newCounts: Counts;
  newMatrix?: Matrix;
  /** 被改的格子 [y, x]，给预览高亮用 */
  changed: Array<[number, number, string]>;
  changedCells: number;
  /** 执行后这张图纸是否完全被库存覆盖；没覆盖时列出还缺的 */
  fullyCovered: boolean;
  stillShort: Array<{ code: string; gap: number }>;
  /** 全部换的 from→to 对照；写进 StockRecolor.map */
  map: Array<[string, string]>;
};

export function buildSwapPlan(input: SwapInput, choices: SwapChoice[]): SwapPlan {
  const copies = Math.max(1, input.copies || 1);
  const shorts = new Map(shortColors(input).map((s) => [s.code, s] as const));
  const claimed: Counts = {};
  const rows: SwapRow[] = [];
  const skipped: SwapPlan["skipped"] = [];
  const newCounts: Counts = { ...input.counts };
  const matrix = input.matrix?.map((row) => row.slice());
  const changed: SwapPlan["changed"] = [];
  const done = new Set<string>();
  for (const ch of choices) {
    const short = shorts.get(ch.from);
    if (!short || done.has(ch.from)) { skipped.push({ ...ch, reason: "这个颜色现在不缺" }); continue; }
    const cand = swapCandidates(input, ch.from, claimed).find((c) => c.code === ch.to);
    const fit = cand ? (ch.strategy === "all" ? cand.all : cand.partial) : null;
    if (!cand || !fit) { skipped.push({ ...ch, reason: `${ch.to} 的富余不够了` }); continue; }
    if (matrix && input.matrix) {
      const cells = ch.strategy === "all"
        ? regionsOf(input.matrix, ch.from).flatMap((r) => r.cells)
        : pickPartialCells(input.matrix, ch.from, fit.cells).cells;
      for (const [y, x] of cells) { matrix[y][x] = ch.to; changed.push([y, x, ch.to]); }
    }
    newCounts[ch.from] = (newCounts[ch.from] ?? 0) - fit.cells;
    if (newCounts[ch.from] <= 0) delete newCounts[ch.from];
    newCounts[ch.to] = (newCounts[ch.to] ?? 0) + fit.cells;
    claimed[ch.to] = (claimed[ch.to] ?? 0) + fit.beads;
    done.add(ch.from);
    rows.push({
      from: ch.from, to: ch.to, strategy: ch.strategy, cells: fit.cells, beads: fit.beads, regions: fit.regions, partialRegion: fit.partialRegion,
      deltaE: cand.deltaE, label: cand.label, spareBefore: cand.spare, spareAfter: fit.spareAfter,
      covered: (newCounts[ch.from] ?? 0) * copies <= Math.max(0, input.stock[ch.from] ?? 0)
    });
  }
  const stillShort: SwapPlan["stillShort"] = [];
  for (const [code, per] of Object.entries(newCounts)) {
    const gap = per * copies - Math.max(0, input.stock[code] ?? 0);
    if (per > 0 && gap > 0) stillShort.push({ code, gap });
  }
  stillShort.sort((a, b) => b.gap - a.gap || compareCodes(a.code, b.code));
  return {
    rows, skipped, newCounts, newMatrix: matrix, changed, changedCells: rows.reduce((a, r) => a + r.cells, 0),
    fullyCovered: rows.length > 0 && stillShort.length === 0, stillShort,
    map: rows.filter((r) => r.strategy === "all").map((r) => [r.from, r.to] as [string, string])
  };
}

/** 复盘记录用的一句话：“按库存换色：A26→A6 120 格”。 */
export function swapReason(rows: SwapRow[]): string {
  return `按库存换色：${rows.map((r) => `${r.from}→${r.to} ${r.cells} 格`).join("、")}`;
}

/** 交给 applyRecolor / buildRecolored 的计划（它们只用 newCounts / newMatrix / map）。 */
export function toRecolorPlan(plan: SwapPlan, pattern: Pick<Pattern, "counts">): RecolorPlan {
  const beads = Object.values(pattern.counts).reduce((a, b) => a + b, 0);
  return { rows: [], unknown: [], map: plan.map, newCounts: plan.newCounts, newMatrix: plan.newMatrix, beads, changedBeads: plan.changedCells, changedColors: plan.rows.length, noticeable: 0 };
}

/** applyRecolor 之后补上换色明细和复查说明：swaps 累计，reviewReasons 追加一条（恢复原色时按 addedReasons 拿掉）。 */
export function withSwapRecord(next: Pattern, plan: SwapPlan): Pattern {
  const rec = next.stockRecolor;
  if (!rec) return next;
  const reason = swapReason(plan.rows);
  const swaps = [...(rec.swaps ?? []), ...plan.rows.map((r) => ({ from: r.from, to: r.to, cells: r.cells, strategy: r.strategy }))];
  return {
    ...next,
    reviewReasons: [...(next.reviewReasons ?? []), reason],
    stockRecolor: { ...rec, swaps, addedReasons: [...(rec.addedReasons ?? []), reason] }
  };
}
