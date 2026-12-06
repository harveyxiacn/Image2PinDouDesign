// 图例整体推断（色号全靠猜 / 字形比对的图纸）：
//  1) 图例色块 ↔ 格子颜色组：色块颜色与格子同源，按颜色（再按数量封顶）把各颜色组挂到最近的色块上，同一色块的组合并取证；
//  2) 许多图纸的图例按色号排序（A1 A17 … F3 F4 F14 … M12）：把各色块按版面顺序排好，选一组严格递增的色号，使“字形 + 颜色”总分最高。
//     形近字（E15 / H8、F15 / G8）因此被排序约束拆开；每个色号只会用一次。
//  3) 近白色块（H10）：色块颜色 + 数量一致的若干小簇，从大片纸白（H2）里划出来。
// 只有“按排序约束选出的总分与不约束的逐块最优差不多”时才采用（图例不是按顺序排的就不会满足）。纯函数，浏览器与 node 共用。
import { ciede2000, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import type { TemplateRank } from "./glyph";

type Rgb = { r: number; g: number; b: number };
export type OrderChip = { x: number; y: number; rgb: Rgb; count: number | null; code: string; guessed: boolean };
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
  opts: { maxLoss?: number; groupDe?: number } = {}
): OrderedResult {
  const maxLoss = opts.maxLoss ?? 0.12, groupDe = opts.groupDe ?? 5.5;
  const none: OrderedResult = { used: false, codes: [], order: [], dup: {}, groupsOf: [], loss: 0, note: "" };
  if (chips.length < 6 || chips.some((c) => !Number.isFinite(c.x))) return none;
  // 重复色块（颜色几乎一样，图例里同一块被检出两次）：并成一个，数量取读到的
  const dup: Record<number, number> = {};
  const keep: number[] = [];
  chips.forEach((c, i) => {
    const kk = keep.findIndex((k) => de(chips[k].rgb, c.rgb) < 2.5);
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
        const w = Math.sqrt(g.count);
        wsum += w;
        const m = new Map(g.ranks.map((r) => [r.code, r.comb]));
        for (const code of codes) tot.set(code, (tot.get(code) ?? 0) + w * ((m.get(code) ?? mins[gi]) - lengthPenalty(g.ranks.find((r) => r.code === code)?.ratio)));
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
  type St = { score: number; path: Array<string | null> };
  let dp = new Map<number, St>([[-1, { score: 0, path: [] }]]);
  for (let k = 0; k < n; k += 1) {
    const next = new Map<number, St>();
    const cands = [...scores[k].entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
    for (const [lk, st] of dp) {
      const upd = (key: number, score: number, code: string | null) => {
        const cur = next.get(key);
        if (!cur || score > cur.score) next.set(key, { score, path: [...st.path, code] });
      };
      upd(lk, st.score + nullScore[k], null);
      for (const [code, s] of cands) { const key = codeKey(code); if (key > lk) upd(key, st.score + s, code); }
    }
    // 状态裁剪：只留得分最高的 400 个
    dp = new Map([...next.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 400));
  }
  const best = [...dp.values()].sort((a, b) => b.score - a.score)[0];
  if (!best) return none;
  const codes = best.path;
  const free = scores.map((sc, k) => { const v = [...sc.values()]; return v.length ? Math.max(...v) : nullScore[k]; });
  const got = scores.map((sc, k) => (codes[k] ? sc.get(codes[k]!) ?? nullScore[k] : nullScore[k]));
  const withEvidence = order.map((_, k) => groupsOf[k].length > 0);
  const lossArr = free.map((f, k) => (withEvidence[k] ? f - got[k] : 0));
  const m = Math.max(1, withEvidence.filter(Boolean).length);
  const loss = lossArr.reduce((a, b) => a + b, 0) / m;
  const named = codes.filter(Boolean).length;
  const used = named >= Math.min(n, 6) && loss <= maxLoss && withEvidence.filter(Boolean).length >= 5;
  return { used, codes, order, dup, groupsOf, loss, ratios: groups.map((g) => [g.id, Object.fromEntries(g.ranks.map((r) => [r.code, [+r.corr.toFixed(2), +(r.ratio ?? 0).toFixed(2), +r.de.toFixed(0)]]))]), top: scores.map((sc) => [...sc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([c, v]) => [c, +v.toFixed(3)] as [string, number])), note: `${named}/${n} 个色块有结论，平均分损失 ${loss.toFixed(3)}` };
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
  const paperD = (c: PaperSplitCluster) => de(c.rgb, bigPaper);
  // 数量是主证据：色块颜色与纸白差不了多少（ΔE2000 ≈ 5），颜色只用来圈出候选（比色块更靠近纸白太多的不要）
  const pool = clusters
    .filter((c) => c.count <= n + 2 && de(c.rgb, chip.rgb) <= 8 && de(c.rgb, chip.rgb) < paperD(c) + 3)
    .sort((a, b) => de(a.rgb, chip.rgb) - de(b.rgb, chip.rgb))
    .slice(0, 12);
  let bestMask = 0, bestCost = Infinity, bestSum = 0;
  for (let mask = 1; mask < 1 << pool.length; mask += 1) {
    let sum = 0, dsum = 0;
    for (let k = 0; k < pool.length; k += 1) if (mask & (1 << k)) { sum += pool[k].count; dsum += de(pool[k].rgb, chip.rgb); }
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

export type OrderedApply = { assign: Map<number, string>; dup: number[]; loss: number; note: string; splitCells: Array<{ code: string; cells: number }> };

/**
 * 在簇级投票上套用“图例顺序”推断：改写 votes（簇编号 → 色号），返回图例色块（palette 下标）要改成的色号。图例不像是按序排的就返回 null、不动任何东西。
 */
export function applyOrderedLegend(
  palette: Array<{ code: string; rgb: Rgb; count: number | null; guessed?: boolean; x?: number; y?: number }>,
  groups: Array<{ id: number; rgb: Rgb; count: number; members: number[] }>,
  ranks: Record<number, TemplateRank[]>,
  clusters: Array<{ id: number; count: number; rgb: Rgb; empty: boolean }>,
  votes: Record<number, string>,
  kit: ReadonlySet<string> | null
): OrderedApply | null {
  if (palette.some((p) => p.x === undefined)) return null;
  const chips: OrderChip[] = palette.map((p) => ({ x: p.x!, y: p.y ?? 0, rgb: p.rgb, count: p.count, code: p.code, guessed: !!p.guessed }));
  const gin: OrderGroup[] = groups.filter((g) => ranks[g.id]?.length).map((g) => ({ id: g.id, rgb: g.rgb, count: g.count, ranks: ranks[g.id] }));
  const res = solveOrderedLegend(chips, gin, kit);
  (globalThis as { __phGlyphDebug?: (info: unknown) => void }).__phGlyphDebug?.({ ordered: { used: res.used, loss: res.loss, order: res.order, codes: res.codes, groupsOf: res.groupsOf, top: res.top, ratios: res.ratios, dup: res.dup, groups: groups.map((g) => [g.id, g.count, g.members]), chips: chips.map((c) => [c.x, c.count, c.code, c.guessed]) } });
  if (!res.used) return null;
  const assign = new Map<number, string>();
  const taken = new Set<number>();
  const splitCells: Array<{ code: string; cells: number }> = [];
  const gById = new Map(groups.map((g) => [g.id, g]));
  res.order.forEach((ci, k) => {
    const code = res.codes[k];
    if (!code) return;
    assign.set(ci, code);
    for (const gid of res.groupsOf[k]) for (const m of gById.get(gid)!.members) { votes[m] = code; taken.add(m); }
  });
  // 近白色块（如 H10）：从大片纸白里按颜色 + 数量划出来（这些簇多半被标成“空格”，所以不看 empty）
  const claimed = nearWhiteChipClusters(palette, clusters);
  res.order.forEach((ci) => {
    const code = assign.get(ci);
    const c = chips[ci];
    if (!code || c.guessed || c.count === null || !isPaperLike(c.rgb)) return;
    const ids = splitNearWhiteByChip({ rgb: c.rgb, count: c.count }, [...clusters].sort((a, b) => b.count - a.count)[0].rgb, clusters.filter((x) => claimed.has(x.id) && !taken.has(x.id)));
    if (ids.length) { for (const id of ids) votes[id] = code; splitCells.push({ code, cells: ids.reduce((s, id) => s + (clusters.find((x) => x.id === id)?.count ?? 0), 0) }); }
  });
  // 划出近白色块后，没有投票的纸白簇明确记为 H2（否则会被后面的“碎簇并入最近的已读簇”并进 H10）
  if (claimed.size) {
    const big = [...clusters].sort((a, b) => b.count - a.count)[0];
    for (const c of clusters) if (votes[c.id] === undefined && isPaperLike(c.rgb) && de(c.rgb, big.rgb) <= 8) votes[c.id] = "H2";
  }
  // 近白色块的色号被读到了远比它大的纸白组上（数量对不上）：纸白算 H2
  for (const ci of res.order) {
    const code = assign.get(ci), c = chips[ci];
    if (!code || c.count === null || c.guessed || !isPaperLike(c.rgb) || code === "H2") continue;
    for (const g of groups) {
      if (g.count > c.count * 2.2 + 3 && g.members.some((m) => votes[m] === code)) for (const m of g.members) { if (votes[m] === code) { if (isPaperLike(g.rgb)) votes[m] = "H2"; else delete votes[m]; } }
    }
  }
  return { assign, dup: Object.keys(res.dup).map(Number), loss: res.loss, note: res.note, splitCells };
}
