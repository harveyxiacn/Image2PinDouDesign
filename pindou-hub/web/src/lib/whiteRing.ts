// 去掉白色外圈：比奇堡居民之类的图纸，作者在黑色轮廓外面又加了一圈白豆（“贴纸描边”）。
// 这一圈白豆不是图案本身，做成成品只会让边缘发白；规则是：只拿掉“和外面空白相连、薄薄一圈、而且紧贴深色轮廓”的白格。
// 纯函数、确定性：同样的输入永远得到同样的输出；不改传入的矩阵。
import { MARD_PALETTE } from "@engine/palette";
import type { AnalyzeResult, Counts, WhiteRingInfo } from "./recognize/types";
import { countsNear } from "./recognize/trust";

export type RingMatrix = ReadonlyArray<ReadonlyArray<string | null>>;
type LabLike = { l: number; a: number; b: number };
export type RingPalette = ReadonlyArray<{ code: string; lab: LabLike }>;

/** 白色系：Lab 明度 ≥ 94 且色度 ≤ 10（H1 / H2 / H12 / H18 / H19 / H17 / E16 / P1 / P19 / T1）。浅灰 H9（L 93.7）、H10、象牙以外偏黄的 A2 / H21 不算——它们常用来画阴影 / 高光。 */
export const WHITE_MIN_L = 94;
export const WHITE_MAX_CHROMA = 10;
/** 深色：Lab 明度 ≤ 35（H7 / H16 / H6 / H5 以及深棕深蓝等描边色）。 */
export const DARK_MAX_L = 35;
/** 圈是“薄”的：每个圈格都要紧挨着（8 邻接）外面的空白或非白色的格子（轮廓），也就是最多两格厚（外圈一格 + 凹处里两边各一格）。离两边都远的白格是“一大片白”（图案自己的白色部分，如丧失暴龙兽的白色翅膀、白色背景），不是圈。 */
export const RING_FAT_RADIUS = 1;
/** 一块候选里“一大片白”的格子占比超过它，整块保留。 */
export const MAX_FAT_SHARE = 0.03;
/** 圈后面的非白、非空格子里，深色要占的比例（明显多数）。 */
export const DARK_MAJORITY = 0.6;
/** 圈后面至少要有几个非白格子。 */
export const MIN_BACKING = 2;
/** 圈后面的非白格子数至少是白圈格数的这个比例：圈是贴着轮廓长出来的，两者数量同量级；白色人物上只有几个黑点的不算。 */
export const MIN_BACKING_RATIO = 0.15;

/** 整张图合计至少去掉多少格才算有“圈”：零星一两格（水印残留、图案边缘的白点）不叫圈，不动它们；有圈时圈上断开的小段一并去掉。 */
export const MIN_RING_CELLS = 12;

/** 确认“这张图有外圈”才做第二遍：第一遍至少去掉这么多同一色号的格，且这些格紧贴着人物最外层非白格的这个比例以上。 */
export const RING_ESTABLISHED_MIN = 30;
export const RING_ESTABLISHED_COVER = 0.6;

export type WhiteRingOptions = {
  fatRadius?: number;
  darkMaxL?: number;
  darkMajority?: number;
  minBacking?: number;
  minBackingRatio?: number;
  palette?: RingPalette;
};

export type PerimeterStat = { cells: number; dark: number; white: number };
export type WhiteRingResult = {
  /** 处理后的矩阵（新数组；没有可去的就是原样拷贝） */
  matrix: Array<Array<string | null>>;
  /** 被去掉的格 [行, 列, 色号]，按行列排序 */
  cells: Array<[number, number, string]>;
  removed: Record<string, number>;
  total: number;
  /** 人物最外一层（4 邻接外面空白的非空格）：处理前 / 后 */
  before: PerimeterStat;
  after: PerimeterStat;
  /** 处理后外圈里深色格的占比（没有外圈时 0） */
  darkShareAfter: number;
  /** 其中第二遍（扫尾）去掉的格数；第一遍没有确认“有外圈”时为 0 */
  second: number;
};

type Info = { white: boolean; dark: boolean };
const infoCache = new WeakMap<object, Map<string, Info>>();
function infoMap(palette: RingPalette, darkMaxL: number): Map<string, Info> {
  const key = palette as object;
  const useCache = darkMaxL === DARK_MAX_L;
  const hit = useCache ? infoCache.get(key) : undefined;
  if (hit) return hit;
  const m = new Map<string, Info>();
  for (const p of palette) m.set(p.code.toUpperCase(), { white: p.lab.l >= WHITE_MIN_L && Math.hypot(p.lab.a, p.lab.b) <= WHITE_MAX_CHROMA, dark: p.lab.l <= darkMaxL });
  if (useCache) infoCache.set(key, m);
  return m;
}

/** 是不是“白色系”色号（用于界面判断，也给测试用）。 */
export function isWhiteFamily(code: string | null | undefined, palette: RingPalette = MARD_PALETTE): boolean {
  return !!code && !!infoMap(palette, DARK_MAX_L).get(code.toUpperCase())?.white;
}

const N4: Array<[number, number]> = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export function dropWhiteRing(matrix: RingMatrix, opts: WhiteRingOptions = {}): WhiteRingResult {
  const rows = matrix.length;
  const cols = matrix.reduce((w, r) => Math.max(w, r.length), 0);
  const fatRadius = Math.max(1, opts.fatRadius ?? RING_FAT_RADIUS);
  const minRatio = opts.minBackingRatio ?? MIN_BACKING_RATIO;
  const majority = opts.darkMajority ?? DARK_MAJORITY;
  const minBacking = opts.minBacking ?? MIN_BACKING;
  const info = infoMap(opts.palette ?? MARD_PALETTE, opts.darkMaxL ?? DARK_MAX_L);
  const out: Array<Array<string | null>> = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => matrix[y][x] ?? null));
  const at = (y: number, x: number): string | null => (y < 0 || x < 0 || y >= rows || x >= cols ? null : out[y][x]);
  const inf = (c: string | null): Info | undefined => (c ? info.get(c.toUpperCase()) : undefined);
  const idx = (y: number, x: number) => y * cols + x;

  const perimeter = (outside: Uint8Array): PerimeterStat => {
    const s: PerimeterStat = { cells: 0, dark: 0, white: 0 };
    for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
      const c = out[y][x];
      if (c === null || !N4.some(([dy, dx]) => { const yy = y + dy, xx = x + dx; return yy >= 0 && xx >= 0 && yy < rows && xx < cols && outside[idx(yy, xx)] === 1; })) continue;
      s.cells += 1;
      if (inf(c)?.dark) s.dark += 1;
      if (inf(c)?.white) s.white += 1;
    }
    return s;
  };
  // 与网格边缘 4 邻接相连的空白格
  const outsideOf = (): Uint8Array => {
    const o = new Uint8Array(rows * cols);
    const q: number[] = [];
    for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
      if ((y === 0 || x === 0 || y === rows - 1 || x === cols - 1) && out[y][x] === null) { o[idx(y, x)] = 1; q.push(idx(y, x)); }
    }
    for (let k = 0; k < q.length; k += 1) {
      const y = Math.floor(q[k] / cols), x = q[k] % cols;
      for (const [dy, dx] of N4) {
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || xx < 0 || yy >= rows || xx >= cols || o[idx(yy, xx)] || out[yy][xx] !== null) continue;
        o[idx(yy, xx)] = 1; q.push(idx(yy, xx));
      }
    }
    return o;
  };

  let outside = outsideOf();
  const before = perimeter(outside);
  const none = (): WhiteRingResult => ({ matrix: out, cells: [], removed: {}, total: 0, before, after: before, darkShareAfter: before.cells ? before.dark / before.cells : 0, second: 0 });
  let hasOutside = false;
  for (let i = 0; i < outside.length; i += 1) if (outside[i]) { hasOutside = true; break; }
  if (!hasOutside) return none(); // 整图铺满（如整片 H2 背景）：没有“外面”，不动

  // “畅通”的白格：所在的 2×2 小块里全是白色系 / 空白 / 网格以外。外圈是一格厚的，贴着外面的空白，满足；
  // 轮廓上只有一格宽的缺口（两边都是轮廓）不满足，白色就不会从缺口漏进图案里去。
  const free = (y: number, x: number) => y < 0 || x < 0 || y >= rows || x >= cols || out[y][x] === null || !!inf(out[y][x])?.white;
  const isOut = (y: number, x: number) => y < 0 || x < 0 || y >= rows || x >= cols || outside[idx(y, x)] === 1;
  const passable = (y: number, x: number) => {
    for (const oy of [-1, 0]) for (const ox of [-1, 0]) {
      const cells: Array<[number, number]> = [[y + oy, x + ox], [y + oy, x + ox + 1], [y + oy + 1, x + ox], [y + oy + 1, x + ox + 1]];
      const nFree = cells.filter(([yy, xx]) => free(yy, xx)).length;
      if (nFree === 4) return true;
      // 斜着走的一格厚外圈：2×2 里有一格是轮廓，但这个小块紧贴外面的空白，也算畅通
      if (nFree === 3 && cells.some(([yy, xx]) => isOut(yy, xx))) return true;
    }
    return false;
  };
  const reachedMark = new Uint8Array(rows * cols);
  const reached: number[] = [];
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
    if (!inf(out[y][x])?.white || !passable(y, x)) continue;
    const touches = N4.some(([dy, dx]) => { const yy = y + dy, xx = x + dx; return yy < 0 || xx < 0 || yy >= rows || xx >= cols || outside[idx(yy, xx)] === 1; });
    if (touches) { reachedMark[idx(y, x)] = 1; reached.push(idx(y, x)); }
  }
  for (let k = 0; k < reached.length; k += 1) {
    const y = Math.floor(reached[k] / cols), x = reached[k] % cols;
    for (const [dy, dx] of N4) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || xx < 0 || yy >= rows || xx >= cols || reachedMark[idx(yy, xx)] || out[yy][xx] !== out[y][x] || !passable(yy, xx)) continue;
      reachedMark[idx(yy, xx)] = 1; reached.push(idx(yy, xx));
    }
  }
  if (!reached.length) return none();
  // 漏口前沿：圈里的白格后面还连着没走到的同色白格（白色从缺口通向图案里面）→ 这一格留下，不往里吃；这也让结果幂等
  const front = new Uint8Array(rows * cols);
  for (const i of reached) {
    const y = Math.floor(i / cols), x = i % cols;
    if (N4.some(([dy, dx]) => { const yy = y + dy, xx = x + dx; return yy >= 0 && xx >= 0 && yy < rows && xx < cols && out[yy][xx] === out[y][x] && !reachedMark[idx(yy, xx)]; })) front[i] = 1;
  }

  // 按 8 邻接分块，逐块判断
  const seen = new Uint8Array(rows * cols);
  const removedCells: Array<[number, number, string]> = [];
  const hugs = (y: number, x: number) => {
    for (let dy = -fatRadius; dy <= fatRadius; dy += 1) for (let dx = -fatRadius; dx <= fatRadius; dx += 1) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || xx < 0 || yy >= rows || xx >= cols || outside[idx(yy, xx)] === 1) return true;
      const c = out[yy][xx];
      if (c !== null && !inf(c)?.white) return true;
    }
    return false;
  };
  for (const start of reached) {
    if (seen[start]) continue;
    const comp = [start];
    seen[start] = 1;
    for (let k = 0; k < comp.length; k += 1) {
      const y = Math.floor(comp[k] / cols), x = comp[k] % cols;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const yy = y + dy, xx = x + dx;
        if ((!dy && !dx) || yy < 0 || xx < 0 || yy >= rows || xx >= cols) continue;
        const j = idx(yy, xx);
        if (reachedMark[j] && !seen[j]) { seen[j] = 1; comp.push(j); }
      }
    }
    if (comp.filter((i) => !hugs(Math.floor(i / cols), i % cols)).length / comp.length > MAX_FAT_SHARE) continue;
    const backing = new Set<number>();
    for (const i of comp) {
      const y = Math.floor(i / cols), x = i % cols;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const c = at(y + dy, x + dx);
        if ((!dy && !dx) || c === null || inf(c)?.white) continue;
        backing.add(idx(y + dy, x + dx));
      }
    }
    if (backing.size < minBacking || backing.size < minRatio * comp.length) continue;
    let dark = 0;
    for (const j of backing) if (inf(out[Math.floor(j / cols)][j % cols])?.dark) dark += 1;
    if (dark / backing.size < majority) continue;
    for (const i of comp) if (!front[i]) removedCells.push([Math.floor(i / cols), i % cols, out[Math.floor(i / cols)][i % cols]!]);
  }
  if (removedCells.length < MIN_RING_CELLS) removedCells.length = 0; // 合计不到一圈的量：零星几格不动
  removedCells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const removed: Record<string, number> = {};
  for (const [y, x, c] of removedCells) { out[y][x] = null; removed[c] = (removed[c] ?? 0) + 1; }

  // 第二遍（扫尾）：只在第一遍确认有外圈（某色号 ≥ RING_ESTABLISHED_MIN 格，且贴着人物最外层 ≥ RING_ESTABLISHED_COVER）时，
  // 对同一色号：与外面相连、又薄的白（离非白格 ≤ 3 格，或紧挨外面）也去掉——悬在外面的小段、两条腿之间被两圈白挤成的窄缝。
  // 不管后面是不是深色；不与外面相连的白（眼睛、身体）不动；通向大片白（图案自己的白色部分）的不动。
  let second = 0;
  const first = removedCells.length;
  let C: string | null = null;
  for (const [c, n] of Object.entries(removed)) if (!C || n > removed[C]) C = c;
  if (C && removed[C] >= RING_ESTABLISHED_MIN) {
    const CC: string = C;
    outside = outsideOf();
    const gone = new Set(removedCells.map(([y, x]) => idx(y, x)));
    const touchesOut = (y: number, x: number) => N4.some(([dy, dx]) => isOut(y + dy, x + dx));
    let per = 0, cov = 0;
    for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
      const c = out[y][x];
      if (c === null || inf(c)?.white) continue;
      let edge = false, hit = false;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const yy = y + dy, xx = x + dx;
        if (!dy && !dx) continue;
        if (yy >= 0 && xx >= 0 && yy < rows && xx < cols && gone.has(idx(yy, xx))) { hit = true; edge = true; }
        else if (yy >= 0 && xx >= 0 && yy < rows && xx < cols && (outside[idx(yy, xx)] === 1 || (out[yy][xx] === CC && touchesOut(yy, xx)))) edge = true;
      }
      if (edge) { per += 1; if (hit) cov += 1; }
    }
    if (per > 0 && cov / per >= RING_ESTABLISHED_COVER) {
      const thin = (y: number, x: number) => {
        for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || xx < 0 || yy >= rows || xx >= cols) { if (Math.abs(dy) <= 1 && Math.abs(dx) <= 1) return true; continue; }
          const c = out[yy][xx];
          if (c !== null && !inf(c)?.white) return true;
          if (outside[idx(yy, xx)] === 1 && Math.abs(dy) <= 1 && Math.abs(dx) <= 1) return true;
        }
        return false;
      };
      const mark = new Uint8Array(rows * cols);
      const q: number[] = [];
      for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
        if (out[y][x] === CC && touchesOut(y, x) && passable(y, x) && thin(y, x)) { mark[idx(y, x)] = 1; q.push(idx(y, x)); }
      }
      for (let k = 0; k < q.length; k += 1) {
        const y = Math.floor(q[k] / cols), x = q[k] % cols;
        for (const [dy, dx] of N4) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || xx < 0 || yy >= rows || xx >= cols || mark[idx(yy, xx)] || out[yy][xx] !== CC || !passable(yy, xx) || !thin(yy, xx)) continue;
          mark[idx(yy, xx)] = 1; q.push(idx(yy, xx));
        }
      }
      // 前沿：后面还连着没走到的同色白格（缺口 / 大片白）→ 留下；前沿占比太高说明是大片白的边，整块不动
      const fr = new Uint8Array(rows * cols);
      for (const i of q) {
        const y = Math.floor(i / cols), x = i % cols;
        if (N4.some(([dy, dx]) => { const yy = y + dy, xx = x + dx; return yy >= 0 && xx >= 0 && yy < rows && xx < cols && out[yy][xx] === CC && !mark[idx(yy, xx)]; })) fr[i] = 1;
      }
      const seen2 = new Uint8Array(rows * cols);
      for (const s of q) {
        if (seen2[s]) continue;
        const comp = [s]; seen2[s] = 1;
        for (let k = 0; k < comp.length; k += 1) {
          const y = Math.floor(comp[k] / cols), x = comp[k] % cols;
          for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
            const yy = y + dy, xx = x + dx;
            if ((!dy && !dx) || yy < 0 || xx < 0 || yy >= rows || xx >= cols) continue;
            const j = idx(yy, xx);
            if (mark[j] && !seen2[j]) { seen2[j] = 1; comp.push(j); }
          }
        }
        if (comp.filter((i) => fr[i]).length / comp.length > 0.1) continue;
        for (const i of comp) if (!fr[i]) removedCells.push([Math.floor(i / cols), i % cols, CC]);
      }
      second = removedCells.length - first;
      for (let k = first; k < removedCells.length; k += 1) { const [y, x, c] = removedCells[k]; out[y][x] = null; removed[c] = (removed[c] ?? 0) + 1; }
      removedCells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    }
  }
  const after = removedCells.length ? perimeter(outsideOf()) : before;
  return { matrix: out, cells: removedCells, removed, total: removedCells.length, before, after, darkShareAfter: after.cells ? after.dark / after.cells : 0, second };
}

// ───────────── 识别结果层：检测 + 无损开关（界面不用重新 OCR） ─────────────

const sumC = (c: Counts) => Object.values(c).reduce((a, b) => a + b, 0);
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) / Math.max(1, b) <= tol;
const fmtN = (n: number) => n.toLocaleString("en-US");

/** 步骤里那句人话。 */
export function whiteRingStepDetail(info: WhiteRingInfo): string {
  const by = Object.entries(info.removed).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${fmtN(n)} 格`).join("、");
  const two = info.second ? `（第一遍 ${fmtN(info.total - info.second)} 格，扫尾 ${fmtN(info.second)} 格）` : "";
  return `去掉人物外面一圈白色描边：${by}${two}；外圈现在是黑色轮廓（深色占 ${Math.round(info.darkShareAfter * 100)}%）。原图把它算作豆子，如需保留可以关掉“去掉白色外圈”`;
}

/** 在一份还没去圈的结果上检测白色外圈；没有就返回 null。结果自带“扣多少”的差额，之后用 setWhiteRing 来回切换。 */
export function detectWhiteRing(res: AnalyzeResult): WhiteRingInfo | null {
  const g = res.grid;
  if (!g || !g.matrix.length || res.isChart === false) return null;
  const r = dropWhiteRing(g.matrix);
  if (!r.total) return null;
  const countsDelta: Counts = {};
  const legendDelta: Counts = {};
  for (const [c, n] of Object.entries(r.removed)) {
    const a = Math.min(n, res.counts[c] ?? 0);
    if (a > 0) countsDelta[c] = a;
    const l = Math.min(n, res.legend?.counts[c] ?? 0);
    if (l > 0) legendDelta[c] = l;
  }
  const before = sumC(res.counts);
  const sumDelta = sumC(countsDelta);
  return {
    applied: false, removed: r.removed, total: r.total, cells: r.cells, countsDelta, legendDelta,
    headerDelta: res.header?.total && near(before, res.header.total) ? sumDelta : 0,
    statedDelta: res.legend?.statedTotal && near(before, res.legend.statedTotal) ? sumDelta : 0,
    darkShareBefore: r.before.cells ? r.before.dark / r.before.cells : 0, darkShareAfter: r.darkShareAfter, second: r.second
  };
}

const bump = (c: Counts, delta: Counts, sign: 1 | -1): Counts => {
  const o: Counts = { ...c };
  for (const [k, n] of Object.entries(delta)) { const v = (o[k] ?? 0) + sign * n; if (v > 0 || (sign > 0 && v >= 0)) o[k] = v; else delete o[k]; }
  return o;
};

/** 把结果切到“已去圈 / 未去圈”。不改传入对象，返回新结果；没有 whiteRing 或状态没变就原样返回。 */
export function setWhiteRing(res: AnalyzeResult, on: boolean): AnalyzeResult {
  const wr = res.whiteRing;
  if (!wr || wr.applied === on || !res.grid) return res;
  const s: 1 | -1 = on ? -1 : 1;
  const g = res.grid;
  const matrix = g.matrix.map((row) => row.slice());
  for (const [y, x, c] of wr.cells) if (matrix[y]) matrix[y][x] = on ? null : c;
  const gridCounts = bump(g.counts, wr.removed, s);
  const colors = g.colors.map((c) => ({ ...c, count: Math.max(0, c.count + s * (wr.removed[c.code] ?? 0)) }));
  const counts = bump(res.counts, wr.countsDelta, s);
  const adoptedBaseline = res.adoptedBaseline ? bump(res.adoptedBaseline, wr.countsDelta, s) : undefined;
  const legend = res.legend ? {
    ...res.legend,
    counts: bump(res.legend.counts, wr.legendDelta, s),
    items: res.legend.items.map((i) => (wr.legendDelta[i.code] ? { ...i, count: Math.max(0, i.count + s * wr.legendDelta[i.code]) } : i)),
    palette: res.legend.palette?.map((p) => (wr.legendDelta[p.code] && p.count != null ? { ...p, count: Math.max(0, p.count + s * wr.legendDelta[p.code]) } : p)),
    statedTotal: res.legend.statedTotal != null ? res.legend.statedTotal + s * wr.statedDelta : null
  } : res.legend;
  const header = res.header && res.header.total != null ? { ...res.header, total: res.header.total + s * wr.headerDelta } : res.header;
  const diff = res.diff.map((d) => ((wr.removed[d.code] || wr.legendDelta[d.code]) ? { ...d, legend: Math.max(0, d.legend + s * (wr.legendDelta[d.code] ?? 0)), grid: Math.max(0, d.grid + s * (wr.removed[d.code] ?? 0)) } : d));
  const checks = res.checks?.map((c) => {
    if (!wr.removed[c.code] && !wr.legendDelta[c.code]) return c;
    const read = Math.max(0, c.read + s * (wr.removed[c.code] ?? 0));
    const l = c.legend === null ? null : Math.max(0, c.legend + s * (wr.legendDelta[c.code] ?? 0));
    return { ...c, read, legend: l, status: (l === null ? "no-legend" : countsNear(l, read) ? "ok" : read < l ? "short" : "over") as "ok" | "short" | "over" | "no-legend" };
  });
  const steps = on
    ? [...res.steps.filter((x) => x.id !== "white-ring"), { id: "white-ring", label: "去掉白色外圈", status: "warn" as const, detail: whiteRingStepDetail(wr) }]
    : res.steps.filter((x) => x.id !== "white-ring");
  return {
    ...res, steps, counts, ...(adoptedBaseline ? { adoptedBaseline } : {}), legend, header, diff, checks,
    grid: { ...g, matrix, counts: gridCounts, colors, emptyCells: g.emptyCells - s * wr.total },
    whiteRing: { ...wr, applied: on }
  };
}

/** 供编辑器 / 保存后的图纸用：矩阵里有多少格可以去、去掉后的用量差。 */
export function planWhiteRing(matrix: RingMatrix): { total: number; removed: Record<string, number>; cells: Array<[number, number, string]> } {
  const r = dropWhiteRing(matrix);
  return { total: r.total, removed: r.removed, cells: r.cells };
}
