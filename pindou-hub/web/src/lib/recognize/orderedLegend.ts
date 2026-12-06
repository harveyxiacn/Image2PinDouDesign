// 图例整体推断（色号全靠猜 / 字形比对的图纸）：
//  1) 图例色块 ↔ 格子颜色组：色块颜色与格子同源，按颜色（再按数量封顶）把各颜色组挂到最近的色块上，同一色块的组合并取证；
//  2) 许多图纸的图例按色号排序（A1 A17 … F3 F4 F14 … M12）：把各色块按版面顺序排好，选一组严格递增的色号，使“字形 + 颜色”总分最高。
//     形近字（E15 / H8、F15 / G8）因此被排序约束拆开；每个色号只会用一次。
//  3) 近白色块（H10）：色块颜色 + 数量一致的若干小簇，从大片纸白（H2）里划出来。
// 只有“按排序约束选出的总分与不约束的逐块最优差不多”时才采用（图例不是按顺序排的就不会满足）。纯函数，浏览器与 node 共用。
import { ciede2000, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import type { Glyph, TemplateRank } from "./glyph";
import { lastDigitSignature, rankLastDigit, swatchGlyphReader, type LegendSwatches } from "./legendDigits";

type Rgb = { r: number; g: number; b: number };
export type OrderChip = { x: number; y: number; width?: number; height?: number; rgb: Rgb; count: number | null; code: string; guessed: boolean };
export type OrderGroup = { id: number; rgb: Rgb; count: number; ranks: TemplateRank[] };

/** 色号的排序键：字母，再数字（F3 < F4 < F14 < F21）。 */
export function codeKey(code: string): number {
  const m = /^([A-Z]+)(\d+)$/.exec(code);
  if (!m) return NaN;
  let k = 0;
  for (const ch of m[1]) k = k * 27 + (ch.charCodeAt(0) - 64);
  return k * 1000 + Number(m[2]);
}

const labCache = new Map<string, ReturnType<typeof rgbToLab>>();
const palLab = (code: string) => {
  let l = labCache.get(code);
  if (!l) { l = MARD_PALETTE.find((p) => p.code === code)?.lab; if (l) labCache.set(code, l); }
  return l ?? null;
};
/** 字数不对（参考字形比实际字形明显窄 / 宽）的扣分：这张图里正确色号的比值都在 0.9~1.2 之间 */
const lengthPenalty = (ratio: number | undefined) => (ratio ? 3 * Math.max(0, Math.abs(Math.log(ratio / 1.06)) - 0.1) : 0);
const isPaperLike = (rgb: Rgb) => { const l = rgbToLab(rgb); return l.l >= 85 && Math.hypot(l.a, l.b) <= 10; };
const de = (a: Rgb, b: Rgb) => ciede2000(rgbToLab(a), rgbToLab(b));

export type OrderedResult = {
  /** 采用了排序约束 */
  used: boolean;
  /** 每个（去重后的）色块的色号，没有结论为 null */
  codes: Array<string | null>;
  /** 去重 + 排序后的色块下标（指回传入的 chips） */
  order: number[];
  /** 与被去掉的重复色块对应：下标 → 保留的下标 */
  dup: Record<number, number>;
  /** 每个色块挂到的颜色组 */
  groupsOf: number[][];
  /** 约束带来的平均分损失（越小越像按序排列） */
  loss: number;
  /** 一个色块读不出（缺组、也没有颜色证据）的个数 */
  note: string;
  confirmedOrder?: boolean;
  boundedLoss?: boolean;
  /** 调试：每块的前几名候选 */
  top?: Array<Array<[string, number]>>;
  ratios?: unknown;
};

/** 版面顺序：先按行（y 相差超过行高的一半就换行），行内按 x。 */
export function legendOrder(chips: Array<{ x: number; y: number }>, idx: number[]): number[] {
  if (idx.length < 2) return [...idx];
  const xs = idx.map((i) => chips[i].x).sort((a, b) => a - b);
  const gaps = xs.slice(1).map((v, k) => v - xs[k]).filter((g) => g > 0.5).sort((a, b) => a - b);
  const s = gaps.length ? gaps[gaps.length >> 1] : 20;
  const byY = [...idx].sort((a, b) => chips[a].y - chips[b].y);
  const rows: number[][] = [];
  let y0 = -1e9;
  for (const i of byY) {
    if (chips[i].y - y0 > Math.max(6, 0.6 * s) || !rows.length) { rows.push([i]); y0 = chips[i].y; } else rows[rows.length - 1].push(i);
  }
  return rows.flatMap((r) => r.sort((a, b) => chips[a].x - chips[b].x));
}

export function solveOrderedLegend(
  chips: OrderChip[], groups: OrderGroup[], kit: ReadonlySet<string> | null,
  opts: { maxLoss?: number; groupDe?: number; details?: boolean; debug?: boolean } = {}
): OrderedResult {
  const maxLoss = opts.maxLoss ?? 0.12, groupDe = opts.groupDe ?? 5.5;
  const none: OrderedResult = { used: false, codes: [], order: [], dup: {}, groupsOf: [], loss: 0, note: "" };
  if (chips.length < 6 || chips.some((c) => !Number.isFinite(c.x))) return none;
  // 重复色块（颜色几乎一样，图例里同一块被检出两次）：并成一个，数量取读到的
  const dup: Record<number, number> = {};
  const keep: number[] = [];
  chips.forEach((c, i) => {
    const kk = keep.findIndex((k) => {
      const other = chips[k];
      const size = Math.min(c.width ?? 8, c.height ?? 8, other.width ?? 8, other.height ?? 8);
      return Math.hypot(other.x - c.x, other.y - c.y) < size / 2 && de(other.rgb, c.rgb) < 2.5;
    });
    if (kk < 0) { keep.push(i); return; }
    // 留下读到数量的那块
    if (chips[keep[kk]].count === null && c.count !== null) { dup[keep[kk]] = i; keep[kk] = i; } else dup[i] = keep[kk];
  });
  const order = legendOrder(chips, keep);
  const n = order.length;
  // 颜色组 → 最近的色块（ΔE2000 ≤ groupDe）；组比色块数量大得多（大片纸白）不挂
  const groupsOf: number[][] = order.map(() => []);
  for (const g of groups) {
    // 大片纸白（H2，图例里没有色块）不挂到任何色块上
    const gl = rgbToLab(g.rgb);
    if (g.count >= 100 && gl.l >= 90 && Math.hypot(gl.a, gl.b) <= 4) continue;
    let bi = -1, bd = groupDe;
    order.forEach((ci, k) => {
      const c = chips[ci];
      // 数量只用来挡掉“大片纸白”：近白色块的数量小，而纸白组大得多（其它色块的数量常被 OCR 读错，不能拿来挡）
      if (isPaperLike(c.rgb) && c.count !== null && c.count > 0 && g.count > c.count * 2.2 + 3) return;
      const d = de(g.rgb, c.rgb);
      if (d < bd) { bd = d; bi = k; }
    });
    if (bi >= 0 && g.ranks.length) groupsOf[bi].push(g.id);
  }
  const byId = new Map(groups.map((g) => [g.id, g]));
  // 每块的候选分数
  const scores: Array<Map<string, number>> = [];
  const nullScore: number[] = [];
  order.forEach((ci, k) => {
    const c = chips[ci];
    const gs = groupsOf[k].map((id) => byId.get(id)!);
    const sc = new Map<string, number>();
    if (gs.length) {
      let wsum = 0;
      const tot = new Map<string, number>();
      const mins = gs.map((g) => Math.min(...g.ranks.map((r) => r.comb)) - 0.05);
      const codes = new Set<string>();
      for (const g of gs) for (const r of g.ranks.slice(0, 14)) codes.add(r.code);
      gs.forEach((g, gi) => {
        const support = Math.sqrt(g.count);
        wsum += support;
        const w = support * (g.ranks[0].corr < 0.42 || g.count < 3 ? 0.65 : 1);
        const m = new Map(g.ranks.map((r) => [r.code, r]));
        for (const code of codes) {
          const rank = m.get(code);
          tot.set(code, (tot.get(code) ?? 0) + w * ((rank?.comb ?? mins[gi]) - lengthPenalty(rank?.ratio)));
        }
      });
      for (const [code, t] of tot) sc.set(code, t / wsum);
    } else {
      // 没有格子证据（只有一两格 / 白色块）：只看颜色，权重低
      const lab = rgbToLab(c.rgb);
      for (const p of MARD_PALETTE) {
        if (kit && !kit.has(p.code)) continue;
        const d = ciede2000(lab, p.lab);
        if (d <= 18) sc.set(p.code, -d / 40 - 0.1);
      }
    }
    // 色块上的文字读出且在套装里的色号：给一点加分（它自己也要服从排序）
    if (!c.guessed && (!kit || kit.has(c.code)) && palLab(c.code) && ciede2000(rgbToLab(c.rgb), palLab(c.code)!) <= 14) {
      sc.set(c.code, (sc.get(c.code) ?? -0.5) + 0.1);
    }
    for (const code of [...sc.keys()]) if (!Number.isFinite(codeKey(code)) || (kit && !kit.has(code))) sc.delete(code);
    scores.push(sc);
    const vals = [...sc.values()];
    nullScore.push((vals.length ? Math.min(...vals) : -0.6) - 0.1);
  });
  // 动态规划：严格递增的色号序列，某块可以“不给结论”
  const rankedSlots = scores.map((sc) => [...sc.entries()].sort((a, b) => b[1] - a[1]));
  type St = { score: number; code: string | null; prev: St | null };
  let dp = new Map<number, St>([[-1, { score: 0, code: null, prev: null }]]);
  for (let k = 0; k < n; k += 1) {
    const next = new Map<number, St>();
    const cands = rankedSlots[k].slice(0, 14).map(([code, score]) => ({ code, score, key: codeKey(code) }));
    for (const [lk, st] of dp) {
      const upd = (key: number, score: number, code: string | null) => {
        const cur = next.get(key);
        if (!cur || score > cur.score) next.set(key, { score, code, prev: st });
      };
      upd(lk, st.score + nullScore[k], null);
      for (const { code, score, key } of cands) if (key > lk) upd(key, st.score + score, code);
    }
    // MARD 全色卡的排序键远少于上限。仅对外部候选列表限制内存。
    dp = next.size <= 1000 ? next : new Map([...next.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 1000));
  }
  const best = [...dp.values()].sort((a, b) => b.score - a.score)[0];
  if (!best) return none;
  const codes: Array<string | null> = [];
  for (let state: St | null = best; state?.prev; state = state.prev) codes.push(state.code);
  codes.reverse();
  const free = scores.map((sc, k) => { const v = [...sc.values()]; return v.length ? Math.max(...v) : nullScore[k]; });
  const got = scores.map((sc, k) => (codes[k] ? sc.get(codes[k]!) ?? nullScore[k] : nullScore[k]));
  const withEvidence = order.map((_, k) => groupsOf[k].length > 0);
  const lossArr = free.map((f, k) => (withEvidence[k] ? f - got[k] : 0));
  const m = Math.max(1, withEvidence.filter(Boolean).length);
  const loss = lossArr.reduce((a, b) => a + b, 0) / m;
  const named = codes.filter(Boolean).length;
  const used = named >= Math.min(n, 6) && loss <= maxLoss && m >= 5;
  const boundedLoss = Math.max(...lossArr) <= 0.3 && lossArr.filter((l) => l > 0.08).length <= Math.max(2, Math.floor(0.15 * n));
  const confirmedOrder = independentOrder(chips, order, rankedSlots, groupsOf, kit);
  const ratios = opts.debug ? groups.map((g) => [g.id, Object.fromEntries(g.ranks.map((r) => [r.code, [+r.corr.toFixed(2), +(r.ratio ?? 0).toFixed(2), +r.de.toFixed(0)]]))]) : undefined;
  const top = opts.details || opts.debug ? rankedSlots.map((slot) => slot.slice(0, 25)) : undefined;
  return { used, confirmedOrder, boundedLoss, codes, order, dup, groupsOf, loss, ratios, top, note: `${named}/${n} 个色块有结论，平均分损失 ${loss.toFixed(3)}` };
}

/** 用色块印字和未经顺序约束的格内首选验证版面顺序。强烈冲突的印字只算可疑读数。 */
function independentOrder(chips: OrderChip[], order: number[], ranked: Array<Array<[string, number]>>, groupsOf: number[][], kit: ReadonlySet<string> | null): boolean {
  const printed: number[] = [], cell: number[] = [];
  let plausiblePrints = 0;
  order.forEach((i, k) => {
    const chip = chips[i], ranks = ranked[k], best = ranks[0];
    const key = codeKey(chip.code);
    if (groupsOf[k].length && best) cell.push(codeKey(best[0]));
    if (chip.guessed || !Number.isFinite(key) || (kit && !kit.has(chip.code))) return;
    plausiblePrints += 1;
    const support = ranks.find(([code]) => code === chip.code)?.[1];
    if (groupsOf[k].length && best && best[1] >= 0.3 && best[1] - (support ?? -0.5) > 0.22) return;
    printed.push(key);
  });
  if (printed.some((key, i) => i > 0 && key <= printed[i - 1])) return false;
  if (printed.length >= 3) return true;
  if (printed.length < 2 || printed.length * 2 < plausiblePrints || cell.length < 5) return false;
  let ordered = 0, pairs = 0;
  for (let i = 0; i < cell.length; i += 1) for (let j = i + 1; j < cell.length; j += 1) {
    pairs += 1;
    if (cell[i] < cell[j]) ordered += 1;
  }
  return ordered / pairs >= 0.85;
}

export type PaperSplitCluster = { id: number; count: number; rgb: Rgb };

/**
 * 近白色块（色块文字读出 H10 / 数量 37）与纸白 H2 同在一个大颜色组里：按色块颜色 + 数量，
 * 把与色块更近、数量加起来对得上的小簇划出来。返回这些簇的编号（找不到合适的组合为空）。
 */
export function splitNearWhiteByChip(chip: { rgb: Rgb; count: number }, bigPaper: Rgb, clusters: PaperSplitCluster[]): number[] {
  const n = chip.count;
  if (!(n >= 3)) return [];
  (globalThis as { __phGlyphDebug?: (info: unknown) => void }).__phGlyphDebug?.({ nwDebug: clusters.filter((c) => c.count <= n + 2).map((c) => [c.id, c.count, +de(c.rgb, chip.rgb).toFixed(1), +de(c.rgb, bigPaper).toFixed(1)]) });
  // 数量是主证据：色块颜色与纸白差不了多少（ΔE2000 ≈ 5），颜色只用来圈出候选（比色块更靠近纸白太多的不要）
  const pool = clusters.filter((c) => c.count <= n + 2)
    .map((c) => ({ ...c, distance: de(c.rgb, chip.rgb) }))
    .filter((c) => c.distance <= 8 && c.distance < de(c.rgb, bigPaper) + 3)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 12);
  let bestMask = 0, bestCost = Infinity, bestSum = 0;
  for (let mask = 1; mask < 1 << pool.length; mask += 1) {
    let sum = 0, dsum = 0;
    for (let k = 0; k < pool.length; k += 1) if (mask & (1 << k)) { sum += pool[k].count; dsum += pool[k].distance; }
    const cost = Math.abs(sum - n) + 0.15 * dsum;
    if (cost < bestCost) { bestCost = cost; bestMask = mask; bestSum = sum; }
  }
  if (!bestMask || Math.abs(bestSum - n) > Math.max(2, n * 0.1)) return [];
  return pool.filter((_, k) => bestMask & (1 << k)).map((c) => c.id);
}

/** 近白色块（文字读出、有数量）认领的簇编号（分组前先排除，免得被相邻色块吞掉）。 */
export function nearWhiteChipClusters(
  palette: Array<{ rgb: Rgb; count: number | null; guessed?: boolean }>,
  clusters: Array<{ id: number; count: number; rgb: Rgb; empty: boolean }>
): Set<number> {
  const out = new Set<number>();
  const live = clusters; // 纸白附近的簇多半被标成“空格”（背景），H10 的簇也在其中
  const big = [...live].sort((a, b) => b.count - a.count)[0];
  if (!big) return out;
  for (const p of palette) {
    if (p.guessed || p.count === null || !isPaperLike(p.rgb)) continue;
    for (const id of splitNearWhiteByChip({ rgb: p.rgb, count: p.count }, big.rgb, live.filter((x) => !out.has(x.id)))) out.add(id);
  }
  return out;
}

export type OrderedApply = { assign: Map<number, string>; dup: number[]; loss: number; note: string; splitCells: Array<{ code: string; cells: number }>; paperClusters: Set<number> };

type DigitEvidence = { cells: ReadonlyMap<number, Glyph>; swatches: LegendSwatches };

/** 同一张图的格内字形可作数字模板。只有格内末位和独立的色块印字一致时才修正顺序解。 */
function refineOrderedDigits(res: OrderedResult, chips: OrderChip[], groups: OrderGroup[], evidence: DigitEvidence) {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const primary = res.groupsOf.map((ids) => ids.reduce<OrderGroup | undefined>((best, id) => {
    const group = byId.get(id)!;
    return !best || group.count > best.count ? group : best;
  }, undefined));
  const examples = new Map<string, Float32Array[]>();
  res.codes.forEach((code, k) => {
    const group = primary[k], best = group?.ranks[0];
    if (!code || !group || best?.code !== code || best.corr < 0.5 || best.ratio === undefined || best.ratio < 0.85 || best.ratio > 1.25) return;
    const glyph = evidence.cells.get(group.id);
    if (!glyph || glyph.n < 8) return;
    const sample = lastDigitSignature(glyph, code);
    if (sample) {
      const digit = code.slice(-1);
      examples.set(digit, [...(examples.get(digit) ?? []), sample]);
    }
  });
  const corrections: Array<{ from: string; to: string; group: number; cell: Array<[string, number]>; swatch: Array<[string, number]> }> = [];
  if (examples.size < 3) return corrections;
  const readSwatch = swatchGlyphReader(evidence.swatches);
  for (const [k, ci] of res.order.entries()) {
    const code = res.codes[k], chip = chips[ci], group = primary[k];
    if (!code || !chip.guessed || !group || chip.count === null || !examples.has(code.slice(-1))) continue;
    if (Math.abs(group.count - chip.count) > Math.max(2, 0.1 * chip.count)) continue;
    const current = group.ranks.find((r) => r.code === code);
    if (!current || current.corr >= 0.45) continue;
    const glyph = evidence.cells.get(group.id);
    if (!glyph || glyph.n < 8) continue;
    const cell = lastDigitSignature(glyph, code);
    if (!cell) continue;
    const cellRank = rankLastDigit(cell, examples);
    const [digit, similarity] = cellRank[0];
    if (digit === code.slice(-1) || similarity < 0.88 || similarity - cellRank[1][1] < 0.08) continue;

    const replacement = code.slice(0, -1) + digit;
    const candidate = group.ranks.find((r) => r.code === replacement);
    const candidates = new Map(res.top?.[k]);
    const fromScore = candidates.get(code), toScore = candidates.get(replacement);
    if (!candidate || candidate.de > 14 || fromScore === undefined || toScore === undefined || fromScore - toScore > 0.15) continue;
    const before = res.codes.slice(0, k).reverse().find((name) => name !== null);
    const after = res.codes.slice(k + 1).find((name) => name !== null);
    if ((before && codeKey(replacement) <= codeKey(before)) || (after && codeKey(replacement) >= codeKey(after))) continue;

    const swatch = readSwatch(ci);
    const signature = swatch && lastDigitSignature(swatch, code);
    if (!signature) continue;
    const swatchRank = rankLastDigit(signature, examples);
    if (swatchRank[0][0] !== digit || swatchRank[0][1] < 0.88 || swatchRank[0][1] - swatchRank[1][1] < 0.08) continue;
    res.codes[k] = replacement;
    corrections.push({ from: code, to: replacement, group: group.id, cell: cellRank, swatch: swatchRank });
  }
  return corrections;
}

/**
 * 在簇级投票上套用“图例顺序”推断：改写 votes（簇编号 → 色号），返回图例色块（palette 下标）要改成的色号。图例不像是按序排的就返回 null、不动任何东西。
 */
export function applyOrderedLegend(
  palette: Array<{ code: string; rgb: Rgb; count: number | null; guessed?: boolean; x?: number; y?: number; width?: number; height?: number }>,
  groups: Array<{ id: number; rgb: Rgb; count: number; members: number[] }>,
  ranks: Record<number, TemplateRank[]>,
  clusters: Array<{ id: number; count: number; rgb: Rgb; empty: boolean }>,
  votes: Record<number, string>,
  kit: ReadonlySet<string> | null,
  digits?: DigitEvidence,
  confirmed: Readonly<Record<number, string>> = {}
): OrderedApply | null {
  if (palette.some((p) => p.x === undefined)) return null;
  const chips: OrderChip[] = palette.map((p) => ({ x: p.x!, y: p.y ?? 0, width: p.width, height: p.height, rgb: p.rgb, count: p.count, code: p.code, guessed: !!p.guessed }));
  const gin: OrderGroup[] = groups.filter((g) => ranks[g.id]?.length).map((g) => ({ id: g.id, rgb: g.rgb, count: g.count, ranks: ranks[g.id] }));
  const debug = (globalThis as { __phGlyphDebug?: (info: unknown) => void }).__phGlyphDebug;
  const res = solveOrderedLegend(chips, gin, kit, { details: !!digits, debug: !!debug });
  const used = res.used && res.confirmedOrder && res.boundedLoss;
  const corrections = used && digits ? refineOrderedDigits(res, chips, gin, digits) : [];
  debug?.({ ordered: { used, confirmedOrder: res.confirmedOrder, boundedLoss: res.boundedLoss, loss: res.loss, order: res.order, codes: res.codes, groupsOf: res.groupsOf, top: res.top, ratios: res.ratios, dup: res.dup, corrections, groups: groups.map((g) => [g.id, g.count, g.members]), chips: chips.map((c) => [c.x, c.count, c.code, c.guessed]) } });
  if (!used) return null;
  const assign = new Map<number, string>();
  const taken = new Set<number>();
  const splitCells: Array<{ code: string; cells: number }> = [];
  const paperClusters = new Set<number>();
  const gById = new Map(groups.map((g) => [g.id, g]));
  res.order.forEach((ci, k) => {
    const code = res.codes[k];
    if (!code) return;
    assign.set(ci, code);
    for (const gid of res.groupsOf[k]) for (const m of gById.get(gid)!.members) { votes[m] = code; taken.add(m); }
  });
  // 近白色块（如 H10）：从大片纸白里按颜色 + 数量划出来（这些簇多半被标成“空格”，所以不看 empty）
  const claimed = nearWhiteChipClusters(palette, clusters);
  if (claimed.size) {
    const big = [...clusters].sort((a, b) => b.count - a.count)[0];
    const pool = clusters.filter((x) => claimed.has(x.id) && !taken.has(x.id));
    for (const ci of res.order) {
      const code = assign.get(ci), c = chips[ci];
      if (!code || c.guessed || c.count === null || !isPaperLike(c.rgb)) continue;
      const ids = splitNearWhiteByChip({ rgb: c.rgb, count: c.count }, big.rgb, pool);
      if (ids.length) { for (const id of ids) votes[id] = code; splitCells.push({ code, cells: ids.reduce((s, id) => s + (clusters.find((x) => x.id === id)?.count ?? 0), 0) }); }
    }
    // 未投票的纸白簇明确记为 H2，避免随碎簇并进相邻的灰白色号。
    for (const c of clusters) if (votes[c.id] === undefined && !confirmed[c.id] && isPaperLike(c.rgb) && de(c.rgb, big.rgb) <= 8) {
      votes[c.id] = "H2";
      paperClusters.add(c.id);
    }
  }
  // 近白色块的色号被读到了远比它大的纸白组上（数量对不上）：纸白算 H2
  for (const ci of res.order) {
    const code = assign.get(ci), c = chips[ci];
    if (!code || c.count === null || c.guessed || !isPaperLike(c.rgb) || code === "H2") continue;
    for (const g of groups) {
      if (g.count <= c.count * 2.2 + 3) continue;
      for (const m of g.members) {
        if (votes[m] !== code || confirmed[m]) continue;
        if (isPaperLike(g.rgb)) { votes[m] = "H2"; paperClusters.add(m); }
        else delete votes[m];
      }
    }
  }
  const note = corrections.length ? `${res.note}，格内及色块末位字形复核 ${corrections.map(({ from, to }) => `${from}→${to}`).join("、")}` : res.note;
  return { assign, dup: Object.keys(res.dup).map(Number), loss: res.loss, note, splitCells, paperClusters };
}
