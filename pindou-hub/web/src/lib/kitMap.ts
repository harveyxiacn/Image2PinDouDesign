// 套装对照：这张图纸准备用哪一套豆子拼，图纸里不在这套里的颜色换成套装里最接近的。
// 复用按库存换色的换色记录（stockRecolor），所以“恢复原色”照常能还原。纯逻辑，不碰存储。
import { compareCodes } from "./inventory";
import type { Matrix } from "./matrix";
import type { Counts, Pattern, SharedPrefs } from "./model";
import { colorOf, getPaletteKit, kitCodes, normalizeKitId, selectablePaletteKits } from "./palette";
import { allowedCodes, applyRecolor, distanceLabel, nearestAllowed, planRecolor, type RecolorPlan, type RecolorRow } from "./recolor";
import { ciede2000 } from "@engine/color";

export const DEFAULT_KIT_ID = "mard-221";
export const KIT_MODE_LABEL = "只用所选套装";

export function kitName(kitId: string | null | undefined): string {
  return getPaletteKit(kitId).name;
}

/** 这张图纸实际按哪个套装拼：自己选过的 > 全家默认 > MARD 221 色。 */
export function effectiveKitId(pattern: Pick<Pattern, "buildKitId"> | null | undefined, prefs?: Pick<SharedPrefs, "kitId"> | null): string {
  return normalizeKitId(pattern?.buildKitId || prefs?.kitId || DEFAULT_KIT_ID);
}

export function kitOptions(currentKitId?: string | null): Array<{ id: string; name: string }> {
  return selectablePaletteKits(currentKitId).map((k) => ({ id: k.id, name: k.name }));
}

/** 套装之外的颜色（色卡里没有的色号不算），按色号排序。 */
export function kitOutside(counts: Counts, kitId: string): Array<{ code: string; count: number }> {
  const set = new Set(kitCodes(normalizeKitId(kitId)));
  return Object.entries(counts).filter(([c, n]) => n > 0 && !set.has(c) && !!colorOf(c)).map(([code, count]) => ({ code, count })).sort((a, b) => compareCodes(a.code, b.code));
}

export type KitRow = RecolorRow & {
  /** 自动挑的最接近色号（用户改过 to 时和 to 不同） */
  auto: string;
  overridden: boolean;
  /** 换完以后，这个套装色号还会被另一种颜色用到（两种颜色并成一种） */
  merge: boolean;
};
export type KitPlan = Omit<RecolorPlan, "rows"> & {
  kitId: string;
  rows: KitRow[];
  /** 有几个套装色号接收了不止一种原颜色 */
  merged: number;
  /** 用户改过对照的行数 */
  overrides: number;
};

export type KitOverrides = Record<string, string>;

export function planKitMap(input: { counts: Counts; matrix?: Matrix }, kitIdRaw: string, overrides: KitOverrides = {}): KitPlan {
  const kitId = normalizeKitId(kitIdRaw);
  const allowed = allowedCodes("kit", kitId, {});
  const set = new Set(allowed);
  const base = planRecolor(input, allowed);
  const used: Counts = {};
  for (const [c, n] of Object.entries(input.counts)) if (n > 0) used[c] = n;
  const pairs: Array<{ from: string; to: string; auto: string; overridden: boolean }> = base.rows.map((r) => {
    const o = overrides[r.from];
    const ok = !!o && o !== r.from && set.has(o) && !!colorOf(o);
    return { from: r.from, to: ok ? o : r.to, auto: r.to, overridden: ok && o !== r.to };
  });
  const lookup = new Map(pairs.map((p) => [p.from, p.to]));
  // 接收方：每个套装色号会收到哪些原色（包括本来就在套装里、原样保留的颜色）
  const receivers = new Map<string, number>();
  for (const code of Object.keys(used)) {
    const to = lookup.get(code) ?? code;
    if (lookup.has(code) || set.has(code)) receivers.set(to, (receivers.get(to) ?? 0) + 1);
  }
  const rows: KitRow[] = pairs.map((p) => {
    const src = colorOf(p.from)!;
    const dst = colorOf(p.to);
    const deltaE = dst ? ciede2000(src.lab, dst.lab) : 99;
    return { from: p.from, to: p.to, count: used[p.from], deltaE, label: distanceLabel(deltaE), auto: p.auto, overridden: p.overridden, merge: (receivers.get(p.to) ?? 0) > 1 };
  });
  rows.sort((a, b) => b.count - a.count || compareCodes(a.from, b.from));
  const newCounts: Counts = {};
  for (const [code, n] of Object.entries(used)) { const to = lookup.get(code) ?? code; newCounts[to] = (newCounts[to] ?? 0) + n; }
  const newMatrix = input.matrix?.map((row) => row.map((cell) => (cell ? lookup.get(cell) ?? cell : cell)));
  return {
    kitId, rows, unknown: base.unknown, map: rows.map((r) => [r.from, r.to] as [string, string]),
    newCounts, newMatrix: rows.length ? newMatrix : input.matrix, beads: base.beads,
    changedBeads: rows.reduce((a, r) => a + r.count, 0), changedColors: rows.length,
    noticeable: rows.filter((r) => r.label === "差别明显").length,
    merged: [...receivers.values()].filter((n) => n > 1).length,
    overrides: rows.filter((r) => r.overridden).length,
    reason: rows.length ? undefined : base.reason
  };
}

/** 套装里离 from 最近的色号。 */
export function nearestInKit(from: string, kitId: string): string | null {
  return nearestAllowed(from, kitCodes(normalizeKitId(kitId)))?.to ?? null;
}

export function kitReason(colors: number): string {
  return `按套装换色：${colors} 色`;
}

/**
 * 把套装对照写成图纸补丁：有要换的颜色就走换色记录（可恢复原色），再记下 buildKitId。
 * 没有要换的颜色时只改套装标签。
 */
export function applyKitMap(pattern: Pattern, plan: KitPlan, now: number, preview?: { previewId: string }): Partial<Pattern> {
  if (!plan.rows.length) return { buildKitId: plan.kitId, updatedAt: Math.max(now, pattern.updatedAt + 1) };
  const patch = applyRecolor(pattern, plan, "kit", now, preview);
  const reason = kitReason(plan.rows.length);
  if (patch.stockRecolor) patch.stockRecolor = { ...patch.stockRecolor, addedReasons: [...new Set([...(patch.stockRecolor.addedReasons ?? []), reason])] };
  patch.reviewReasons = [...new Set([...(pattern.reviewReasons ?? []), reason])];
  patch.buildKitId = plan.kitId;
  return patch;
}

/** 给“换成别的”用：套装里离 from 最近的几个色号（从近到远），带色差。 */
export function kitCandidates(from: string, kitId: string, limit = 10): Array<{ code: string; deltaE: number }> {
  const src = colorOf(from);
  if (!src) return [];
  const list: Array<{ code: string; deltaE: number }> = [];
  for (const code of kitCodes(normalizeKitId(kitId))) {
    const c = colorOf(code);
    if (c && code !== from) list.push({ code, deltaE: ciede2000(src.lab, c.lab) });
  }
  list.sort((a, b) => a.deltaE - b.deltaE || compareCodes(a.code, b.code));
  return list.slice(0, limit);
}

/** 换色前后不同的格子：[行, 列, 新色号]，给前后对照图描边用。 */
export function changedCells(before: Matrix, after: Matrix): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  for (let y = 0; y < before.length; y++) for (let x = 0; x < before[y].length; x++) {
    const a = before[y][x], b = after[y]?.[x];
    if (a && b && a !== b) out.push([y, x, b]);
  }
  return out;
}
