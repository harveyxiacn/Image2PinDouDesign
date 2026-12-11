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
 * 至少买 qty 颗时的真实包数搭配。默认卖家不再启用旧的起购小包；自定义卖家仍按其实际包装计算。
 * 卖家没有这个色号能买的包时返回空数组。
 */
export function autoPackLines(qty: number, code: string, seller?: Seller): PackLine[] {
  if (!(qty > 0)) return [];
  const activeSeller = seller ?? builtinSeller();
  return optimizeWithOffers(qty, code, activeSeller.packs, { allow500: !activeSeller.builtin }).lines;
}

/** 这个色号能单独选择的真实包装规格（不把“至少买 N 包”的活动包装当成逐色规格）。 */
export function availablePackSizes(code: string, seller?: Seller): number[] {
  const sizes = new Set<number>();
  for (const pack of (seller ?? builtinSeller()).packs) {
    if (!(pack.beads > 0) || pack.minPacks || (pack.scope === "A-M" && !isAM(code))) continue;
    sizes.add(Math.round(pack.beads));
  }
  return [...sizes].sort((a, b) => a - b);
}

/** 可作为“全局固定规格”的包装：必须对所有色号都有效。 */
export function availableDefaultPackSizes(seller?: Seller): number[] {
  const sizes = new Set<number>();
  for (const pack of (seller ?? builtinSeller()).packs) {
    if (!(pack.beads > 0) || pack.minPacks || pack.scope === "A-M") continue;
    sizes.add(Math.round(pack.beads));
  }
  return [...sizes].sort((a, b) => a - b);
}

/** 这个色号最小的一包有多少颗（自动模式下的“参考包”）；卖家没有能买的包时返回 fallback。 */
export function referencePack(code: string, seller?: Seller, fallback = 1000): number {
  const sizes = availablePackSizes(code, seller);
  return sizes.length ? Math.min(...sizes) : Math.max(1, Math.round(fallback));
}

/**
 * 旧偏好可能留有 500 / 1000 等已停售规格。只有该卖家真的在卖时，才允许固定/逐色规格生效；
 * 否则回到自动包装，避免默认卖家生成不能下单的订单。
 */
function selectedPackSize(code: string, prefs: PackPrefs, seller?: Seller): number | undefined {
  const requested = prefs.packSizes?.[code] ?? (prefs.packMode === "fixed" ? prefs.packSize : undefined);
  if (requested == null) return undefined;
  const size = Math.max(1, Math.round(requested));
  return availablePackSizes(code, seller).includes(size) ? size : undefined;
}

/** 页面上“包装规格”要显示的数：逐色覆盖 > 固定规格 > 自动时的参考包。 */
export function packSizeFor(code: string, prefs: PackPrefs, seller?: Seller): number {
  const selected = selectedPackSize(code, prefs, seller);
  if (selected != null) return selected;
  return referencePack(code, seller, prefs.packSize || 1);
}

/** 把 qty 颗向上取整到整包。返回买多少颗，以及（自动模式时）具体的包数搭配。 */
export function roundToPacks(qty: number, code: string, prefs: PackPrefs, seller?: Seller): { buy: number; lines?: PackLine[] } {
  const selected = selectedPackSize(code, prefs, seller);
  if (isAutoPack(prefs, code) || selected == null && availablePackSizes(code, seller).length > 0) {
    const lines = autoPackLines(qty, code, seller);
    if (lines.length) return { buy: lines.reduce((sum, l) => sum + l.n * l.beads, 0), lines };
  }
  const pack = selected ?? Math.max(1, Math.round(prefs.packSizes?.[code] ?? (prefs.packSize || 1)));
  return { buy: Math.ceil(qty / pack) * pack };
}

/** 一行要买几包：自动搭配的行取搭配里的包数，固定规格的行按 buy ÷ 包装取整。 */
export function packCountOfRow(row: { code: string; buy: number; packLines?: PackLine[] }, prefs: PackPrefs, seller?: Seller): number {
  if (row.packLines?.length) return linesCount(row.packLines);
  const pack = selectedPackSize(row.code, prefs, seller) ?? referencePack(row.code, seller, prefs.packSize || 1);
  return Math.ceil(row.buy / pack);
}

/** “4000 颗 ×1 + 1200 颗 ×1”；没有包返回空串。 */
export function packLinesText(lines: ReadonlyArray<Pick<PackLine, "n" | "beads">> | undefined): string {
  return [...(lines ?? [])].filter((l) => l.n > 0).sort((a, b) => b.beads - a.beads).map((l) => `${l.beads} 颗 ×${l.n}`).join(" + ");
}
