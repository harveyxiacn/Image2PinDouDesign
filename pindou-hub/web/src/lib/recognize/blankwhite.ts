// 空白格被读成“白豆”的收尾清理。
// 白底图纸的空白格（白 + 浅灰格线）上常压着水印 / Logo / 导出站的署名，字迹会让格子被当成“有字的白色豆子”（H2 / H12 / H19 / H8…）。
// 真正的白豆（H2 描边、图形里的白色部分）一定和图案连在一起；水印压出来的假豆子是孤零零落在空白里的一两格。
import { rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import type { Counts, GridReading } from "./types";

const NEAR_WHITE = new Set(
  MARD_PALETTE.filter((p) => { const l = rgbToLab(p.rgb); return l.l >= 85 && Math.hypot(l.a, l.b) <= 12; }).map((p) => p.code)
);

/** 色号是不是“近白”色（白 / 象牙白 / 米白 / 浅灰 / 粉白）。 */
export const isNearWhiteCode = (code: string | null | undefined): boolean => !!code && NEAR_WHITE.has(code.toUpperCase());

export type DetachedWhiteOptions = {
  /** 图例写明的各色号数量：删掉后某近白色号会低于图例数量时，保留（图例说有这么多颗） */
  legendCounts?: Counts | null;
  /** 孤岛最大格数（默认 3） */
  maxIsland?: number;
};

/**
 * 白底图纸上与图案完全断开、只由近白色号组成的小孤岛（≤ maxIsland 格，8 邻域都是空格）→ 当成空格。
 * 返回被清掉的格 [行, 列, 色号]，并原地更新 reading.matrix / counts / colors / emptyCells。
 * 只在背景本身是浅色中性（白底）、且确实去掉过背景时启用：非白底图纸、整片背景算作豆子的图纸都不受影响。
 */
export function dropDetachedWhiteIslands(reading: GridReading, opts: DetachedWhiteOptions = {}): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  const { cols, rows } = reading.grid;
  if (!reading.backgroundHex || (reading.backgroundCells ?? 0) < 8 || reading.backgroundAssigned) return out;
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(reading.backgroundHex);
  if (!m) return out;
  const bg = rgbToLab({ r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) });
  if (bg.l < 85 || Math.hypot(bg.a, bg.b) > 8) return out;
  const maxIsland = opts.maxIsland ?? 3;
  const mat = reading.matrix;
  const seen = new Uint8Array(cols * rows);
  const left: Counts = { ...reading.counts };
  for (let y0 = 0; y0 < rows; y0 += 1) for (let x0 = 0; x0 < cols; x0 += 1) {
    if (mat[y0][x0] === null || seen[y0 * cols + x0]) continue;
    const comp: Array<[number, number]> = [[y0, x0]];
    seen[y0 * cols + x0] = 1;
    let big = false;
    for (let k = 0; k < comp.length; k += 1) {
      const [y, x] = comp[k];
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const yy = y + dy, xx = x + dx;
        if ((!dy && !dx) || yy < 0 || xx < 0 || yy >= rows || xx >= cols || mat[yy][xx] === null || seen[yy * cols + xx]) continue;
        seen[yy * cols + xx] = 1;
        comp.push([yy, xx]);
      }
      if (comp.length > maxIsland) big = true;
    }
    if (big) continue;
    // 孤岛如果有任何一格不是近白色（真的彩色小豆子）就整体保留
    if (!comp.every(([y, x]) => isNearWhiteCode(mat[y][x]))) continue;
    // 图例封顶：删了会低于图例数量的色号，那一格保留
    const lc = opts.legendCounts;
    // （图例数量与网格读数差得远——如 OCR 把 H9 读成 H8——说明图例并没有为这一格作证，不算）
    const drop = comp.filter(([y, x]) => { const c = mat[y][x]!; const need = lc?.[c]; return !(need && need > 0 && (left[c] ?? 0) - 1 < need && (left[c] ?? 0) >= 0.8 * need); });
    if (drop.length !== comp.length) continue;
    for (const [y, x] of drop) { const c = mat[y][x]!; left[c] = (left[c] ?? 0) - 1; out.push([y, x, c]); }
  }
  for (const [y, x, c] of out) {
    mat[y][x] = null;
    reading.counts[c] = (reading.counts[c] ?? 0) - 1;
    if (reading.counts[c] <= 0) delete reading.counts[c];
    const st = reading.colors.find((s) => s.code === c);
    if (st) st.count -= 1;
  }
  reading.colors = reading.colors.filter((s) => s.count > 0);
  reading.emptyCells += out.length;
  return out;
}
