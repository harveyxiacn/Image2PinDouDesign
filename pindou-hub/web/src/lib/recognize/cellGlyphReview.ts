// 格内印刷字形复核：只用同一张图里每个格子自己的像素证据（印刷的色号字形 + 底色），不按图例配额凑矩阵。
//
// 背景：带半透明水印 / 标识的截图里，水印会把格子底色整体拉偏（例如 A26 (250,196,36) 压上水印后成 (243,204,75)，
// 与 A17 的 (251,226,108) 只差一个水印的量；F4 压上水印后落在 F3 与 F4 之间），只看底色会把相近色号互相读串。
// 水印是低频的，格内印的色号文字是高频的：去掉低频后的“墨迹图”只取决于印的是哪几个字符，所以同图字体的模板匹配可以裁决。
// 另一类错误是水印 / 标识压在空白纸面上，被当成近白色号的豆子（羊福字的 H18 多 61 格）：真正的豆子格里一定印着它自己的色号字形，
// 纸面上的水印碎片和该色号的字形模板相关很低，而且周围是空格。
//
// 做法（逐格证据，不看总数）：
//  1. 每个色号当前占有的格子按字形分成几类；跨色号把同一字形的类合并，字形类归“持有其中多数格子”的色号
//     （读错的格子会落进别的色号持有的类，不会污染本色号的模板；即使某色号里读错的比读对的还多也成立）；
//  2. 每个有色格与所有模板求相关；底色只作粗门限（允许水印造成的偏移），字形相关最高者胜出；
//  3. 只有 新标签相关 ≥ ACCEPT 且 比原标签高出 MARGIN 才改；原标签字形相关很低、周围多是空格的才改成空格；
//  4. 结果交给 applyCellReview：它会确认“没有任何色号比原来更偏离已核对的印刷用量”才采纳。
import { AREA, distance, median, medianColor, normalize, sampleCell, similarity } from "./cellInk";
import type { CellSample, Color } from "./cellInk";
import type { Counts, GridReading, LegendReading, PixelSource } from "./types";

/** 两个格子被当成“同一字形”的相关下限（色号内部分类用） */
const PEER = 0.75;
/** 两个字形类的模板（中位数，噪声低）相关达到此值、且底色相近，视为同一个印刷字形（E15 与 F15 字形相关 0.92，靠底色区分） */
const MERGE = 0.9;
const MERGE_COLOR = 60;
/** 合并后的字形类要由某个色号以至少这个倍数压倒其余色号才认领；否则不合并（宁可不裁决） */
const OWNER_RATIO = 2;
/** 同一色号里非主导的字形类若不足主导类的这个比例，视为水印 / 标识碎片自成的“类”，不当模板（否则假豆子会和它自己“相关”） */
const MINOR_RATIO = 0.15;
/** 学到的模板：核心格与模板的典型相关至少这么高，否则该色号不参与裁决 */
const TEMPLATE_QUALITY = 0.55;
/** 改成别的色号：新标签相关下限 / 比原标签至少高出多少 */
export const ACCEPT = 0.55;
export const MARGIN = 0.12;
/** 只有 1~2 个核心格的模板更容易偶然相关，要求更高 */
const WEAK_ACCEPT = 0.75;
/** 底色粗门限（RGB 欧氏距离）：宽到容得下水印造成的偏移，窄到不会把红格判成白格 */
const COLOR_GATE = 75;
/** 改成空格：原标签字形相关低于此值，并且 8 邻域里至少 EMPTY_NEIGHBOURS 个是空格 / 图外 */
export const DROP = 0.3;
const EMPTY_NEIGHBOURS = 5;
const MAX_POOL = 120;

type Template = { code: string; ink: Float32Array; rgb: Color; weak: boolean; size: number };

type GlyphClass = { code: string; ink: Float32Array; rgb: Color; cells: number };

/** 把一个色号当前占有的格子按字形分类（贪心：取同伴最多的格子及其同伴为一类）。 */
export function glyphClasses(code: string, group: CellSample[]): GlyphClass[] {
  const step = Math.max(1, Math.ceil(group.length / MAX_POOL));
  const pool = group.filter((_, i) => i % step === 0);
  const out: GlyphClass[] = [];
  const left = new Set(pool.map((_, i) => i));
  while (left.size) {
    let members: number[] = [];
    for (const i of left) {
      const peers = [...left].filter(j => i === j || similarity(pool[i].ink, pool[j].ink) >= PEER);
      if (peers.length > members.length) members = peers;
    }
    // 只有一个格子的类：仅当整个色号就这么几个格子时才有意义（如用量 1~2 的小色号）
    if (members.length < 2 && group.length > 2) break;
    const cells = members.map(i => pool[i]);
    const ink = normalize(Float32Array.from({ length: AREA }, (_, k) => median(cells.map(c => c.ink[k]))));
    if (cells.length > 1 && median(cells.map(c => similarity(c.ink, ink))) < TEMPLATE_QUALITY) break;
    const rgb = medianColor(cells);
    out.push({ code, ink, rgb, cells: members.length * step });
    for (const i of members) left.delete(i);
  }
  return out;
}

/**
 * 跨色号合并“字形与底色都相同”的类。类里某个色号持有压倒多数的格子，其余色号放进来的格子视为读错，
 * 类归多数方；票数接近就不裁决（各色号保留自己的类）。返回每个色号拥有的模板。
 */
export function ownTemplates(all: GlyphClass[]): Template[] {
  const parent = all.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++)
    if (similarity(all[i].ink, all[j].ink) >= MERGE && distance(all[i].rgb, all[j].rgb) <= MERGE_COLOR) parent[find(i)] = find(j);
  const classes = new Map<number, GlyphClass[]>();
  all.forEach((c, i) => (classes.get(find(i)) ?? classes.set(find(i), []).get(find(i))!).push(c));
  const templates: Template[] = [];
  const own = (m: GlyphClass, size: number) => templates.push({ code: m.code, ink: m.ink, rgb: m.rgb, weak: size < 3, size });
  for (const members of classes.values()) {
    const votes = new Map<string, number>();
    for (const m of members) votes.set(m.code, (votes.get(m.code) ?? 0) + m.cells);
    const ranked = [...votes].sort((a, b) => b[1] - a[1]);
    if (ranked.length === 1 || ranked[0][1] >= OWNER_RATIO * ranked[1][1]) {
      const top = members.filter(m => m.code === ranked[0][0]).sort((a, b) => b.cells - a.cells)[0];
      own(top, ranked[0][1]);
    } else for (const m of members) own(m, votes.get(m.code)!);
  }
  const dominant = new Map<string, number>();
  for (const t of templates) dominant.set(t.code, Math.max(dominant.get(t.code) ?? 0, t.size));
  return templates.filter(t => t.size >= MINOR_RATIO * dominant.get(t.code)!);
}

/**
 * 只对“已核实且完整”的印刷用量生效：用量来自独立核对（verifiedPrint）、没有读不出色号 / 数量的缺口、
 * 没有按颜色猜的色号、色号集合与采用的用量一致、图上写明的总数与逐色之和一致。
 * 缺损或未核实的图例上，复核的参照本身可能是错的，那里不做任何改动。
 */
export function isVerifiedCompleteLegend(legend: LegendReading, totals: Counts): boolean {
  if (legend.verifiedPrint !== true || legend.unresolvedSlots?.length) return false;
  if ((legend.palette ?? []).some(p => p.count === null || p.guessed || p.unmatched)) return false;
  const codes = Object.keys(legend.counts);
  if (codes.length < 2 || codes.length !== Object.keys(totals).length || codes.some(code => totals[code] !== legend.counts[code])) return false;
  const sum = codes.reduce((a, code) => a + legend.counts[code], 0);
  return legend.statedTotal === null || legend.statedTotal === sum;
}

export type CellDecision = { y: number; x: number; from: string; to: string | null; best: number; own: number };

/**
 * 逐格复核有色格。返回修订后的矩阵（不修改 reading）；没有可靠字形证据、或矩阵已与印刷用量逐色一致时返回 null。
 * decisions 只用于测试 / 诊断。
 */
export function reviewCellGlyphs(
  src: PixelSource, reading: GridReading, legend: LegendReading, totals: Counts, decisions?: CellDecision[]
): { matrix: GridReading["matrix"]; changed: number } | null {
  const { grid } = reading;
  const { cols, rows } = grid;
  const legendCodes = Object.keys(legend.counts);
  if (!isVerifiedCompleteLegend(legend, totals)) return null;
  if (!reading.inkChart || Math.min(grid.pitchX, grid.pitchY) < 11 || cols * rows > 12000 || legendCodes.length < 2) return null;
  // 矩阵已与印刷用量逐色一致：没有需要复核的地方
  const codesNow = new Set([...Object.keys(reading.counts), ...legendCodes]);
  if ([...codesNow].every(code => (reading.counts[code] ?? 0) === (totals[code] ?? 0))) return null;

  const samples = new Map<number, CellSample>();
  const groups = new Map<string, CellSample[]>();
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const code = reading.matrix[y][x];
    if (!code) continue;
    const s = sampleCell(src, grid, x, y);
    samples.set(y * cols + x, s);
    (groups.get(code) ?? groups.set(code, []).get(code)!).push(s);
  }
  const templates = ownTemplates([...groups].flatMap(([code, group]) => glyphClasses(code, group)));
  if (new Set(templates.map(t => t.code)).size < 2) return null;
  const byCode = new Map<string, Template[]>();
  for (const t of templates) (byCode.get(t.code) ?? byCode.set(t.code, []).get(t.code)!).push(t);

  // 1) 改成别的色号：字形证据压倒原标签
  let changed = 0;
  const matrix = reading.matrix.map(row => [...row]);
  const own = new Map<number, number>();     // 格 → 原标签字形相关
  const relabelled = new Set<number>();
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const original = reading.matrix[y][x];
    if (!original) continue;
    const cell = samples.get(y * cols + x)!;
    const mine = byCode.get(original);
    const r0 = mine ? Math.max(...mine.map(t => similarity(cell.ink, t.ink))) : -1;
    own.set(y * cols + x, r0);
    let best: Template | null = null, bestR = -1;
    for (const t of templates) {
      if (distance(cell.rgb, t.rgb) > COLOR_GATE) continue;
      const r = similarity(cell.ink, t.ink);
      if (r > bestR) { bestR = r; best = t; }
    }
    if (best && best.code !== original && bestR >= (best.weak ? WEAK_ACCEPT : ACCEPT) && bestR - r0 >= MARGIN) {
      matrix[y][x] = best.code;
      relabelled.add(y * cols + x);
      changed++;
      decisions?.push({ y, x, from: original, to: best.code, best: bestR, own: r0 });
    }
  }
  // 2) 改成空格：原标签字形相关很低（印的不是它自己的色号），且周围是空格。由外向内逐层剥，
  //    水印 / 标识压出的一小片假豆子会整片被剥掉；字形一致的真豆子块不会被剥。
  const isEmpty = (yy: number, xx: number) => yy < 0 || xx < 0 || yy >= rows || xx >= cols || matrix[yy][xx] === null;
  for (let round = 0; round < 8; round++) {
    const drop: Array<[number, number]> = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = y * cols + x, code = matrix[y][x];
      if (!code || relabelled.has(i)) continue;
      const mine = byCode.get(code);
      if (!mine || mine.every(t => t.weak) || (own.get(i) ?? 1) >= DROP) continue;
      let around = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dy || dx) && isEmpty(y + dy, x + dx)) around++;
      if (around >= EMPTY_NEIGHBOURS) drop.push([y, x]);
    }
    if (!drop.length) break;
    for (const [y, x] of drop) {
      decisions?.push({ y, x, from: matrix[y][x]!, to: null, best: -1, own: own.get(y * cols + x) ?? -1 });
      matrix[y][x] = null;
      changed++;
    }
  }
  return changed > 0 ? { matrix, changed } : null;
}
