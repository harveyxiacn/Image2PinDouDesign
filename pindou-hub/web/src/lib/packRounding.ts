// 采购清单的“整包取整”：自动模式按卖家实际在卖的单色补充包（4000 / 1200 颗）搭配，固定模式沿用旧的“每包 N 颗”。
// 单独成文件，避免 inventory.ts 和 purchase.ts 互相引用时改动已有导出。
import type { SharedPrefs } from "./model";
import { isAM, linesCount, optimizeWithOffers, type PackLine } from "./purchase";
import { builtinSeller, type Seller } from "./sellers";

type PackPrefs = Pick<SharedPrefs, "packSize"> & Partial<Pick<SharedPrefs, "packMode" | "packSizes">>;

/** 该色号是否走“自动搭配”：没选固定规格，也没有逐色覆盖。packMode 缺省（旧数据）= 自动。 */
export function isAutoPack(prefs: Pick<SharedPrefs, "packMode"> & Partial<Pick<SharedPrefs, "packSizes">>, code: string): boolean {
  return prefs.packMode !== "fixed" && prefs.packSizes?.[code] == null;
}

/**
 * 至少买 qty 颗时的真实包数搭配（不含 500 颗装，成本容差用优化器默认值，和采购方案页一致）。
 * 卖家没有这个色号能买的包时返回空数组。
 */
export function autoPackLines(qty: number, code: string, seller?: Seller): PackLine[] {
  if (!(qty > 0)) return [];
  return optimizeWithOffers(qty, code, (seller ?? builtinSeller()).packs, { allow500: false }).lines;
}

/** 这个色号最小的一包有多少颗（自动模式下的“参考包”）；卖家没有能买的包时返回 fallback。 */
export function referencePack(code: string, seller?: Seller, fallback = 1000): number {
  const sizes = (seller ?? builtinSeller()).packs.filter((p) => (p.scope !== "A-M" || isAM(code)) && !p.minPacks && p.beads > 0).map((p) => p.beads);
  return sizes.length ? Math.min(...sizes) : Math.max(1, Math.round(fallback));
}

/** 页面上“包装规格”要显示的数：逐色覆盖 > 固定规格 > 自动时的参考包。 */
export function packSizeFor(code: string, prefs: PackPrefs, seller?: Seller): number {
  const own = prefs.packSizes?.[code];
  if (own != null) return Math.max(1, Math.round(own));
  if (prefs.packMode === "fixed") return Math.max(1, Math.round(prefs.packSize || 1));
  return referencePack(code, seller, prefs.packSize || 1);
}

/** 把 qty 颗向上取整到整包。返回买多少颗，以及（自动模式时）具体的包数搭配。 */
export function roundToPacks(qty: number, code: string, prefs: PackPrefs, seller?: Seller): { buy: number; lines?: PackLine[] } {
  if (isAutoPack(prefs, code)) {
    const lines = autoPackLines(qty, code, seller);
    if (lines.length) return { buy: lines.reduce((sum, l) => sum + l.n * l.beads, 0), lines };
  }
  const own = prefs.packSizes?.[code];
  const pack = Math.max(1, Math.round(own ?? (prefs.packSize || 1)));
  return { buy: Math.ceil(qty / pack) * pack };
}

/** 一行要买几包：自动搭配的行取搭配里的包数，固定规格的行按 buy ÷ 包装取整。 */
export function packCountOfRow(row: { code: string; buy: number; packLines?: PackLine[] }, prefs: PackPrefs): number {
  if (row.packLines?.length) return linesCount(row.packLines);
  const pack = Math.max(1, Math.round(prefs.packSizes?.[row.code] ?? (prefs.packSize || 1)));
  return Math.ceil(row.buy / pack);
}

/** “4000 颗 ×1 + 1200 颗 ×1”；没有包返回空串。 */
export function packLinesText(lines: ReadonlyArray<Pick<PackLine, "n" | "beads">> | undefined): string {
  return [...(lines ?? [])].filter((l) => l.n > 0).sort((a, b) => b.beads - a.beads).map((l) => `${l.beads} 颗 ×${l.n}`).join(" + ");
}
