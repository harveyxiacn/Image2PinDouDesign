// 图例色块的色号是“按颜色猜”的（文字没读出来）时，格子里印的色号（格内 OCR / 字形）比猜测可靠得多。
// 这里做两件事：
//  1) legendCodesGuessed：多数色块的色号是猜的 → 图例色号不能当作格子的“封闭色板”（猜错的色号会把格子强行归进去）；
//  2) relabelGuessedLegend：格内色号读出后，把猜错名字的图例条目按“用量 + 色块颜色”改成网格里对应的色号。
import { ciede2000, rgbToLab } from "@engine/color";
import type { GridReading, LegendReading } from "./types";

type Rgb = { r: number; g: number; b: number };

/** 猜号的色块占比超过这个值，就不再把图例色号当封闭色板。 */
export const GUESSED_SHARE_LIMIT = 0.5;

export function guessedShare(legend: LegendReading | null): number {
  const pal = legend?.palette ?? [];
  if (pal.length < 3) return 0;
  return pal.filter((p) => p.guessed).length / pal.length;
}

export function legendCodesGuessed(legend: LegendReading | null): boolean {
  return guessedShare(legend) > GUESSED_SHARE_LIMIT;
}

const hexRgb = (hex: string): Rgb => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });

/**
 * 把猜号的图例条目改成网格里读出的色号。返回 [旧色号, 新色号] 列表（已就地修改 legend）。
 * 匹配只看两样东西：用量（OCR 读出的数量与网格数量相近）和色块颜色（与该色号在格子里的实际颜色相近，同一张图同一渲染，色差应很小）。
 */
export function relabelGuessedLegend(legend: LegendReading, reading: GridReading): Array<[string, string]> {
  const pal = legend.palette;
  if (!pal?.length) return [];
  const gridRgb = new Map(reading.colors.map((c) => [c.code, hexRgb(c.sampleHex)]));
  const taken = new Set(pal.filter((p) => !p.guessed).map((p) => p.code));
  type Cand = { slot: number; code: string; score: number };
  const cands: Cand[] = [];
  pal.forEach((p, slot) => {
    if (!p.guessed) return;
    const lab = rgbToLab(p.rgb);
    for (const [code, n] of Object.entries(reading.counts)) {
      if (taken.has(code) || n <= 0) continue;
      const g = gridRgb.get(code);
      if (!g) continue;
      const de = ciede2000(lab, rgbToLab(g));
      if (de > 12) continue;
      // 用量读到了就要对得上（相对差 ≤ 15% 或 ≤ 3 颗）；没读到就只看颜色
      let countPenalty = 0;
      if (p.count !== null && p.count > 0) {
        const rel = Math.abs(p.count - n) / Math.max(p.count, n);
        // 用量对不上（OCR 数字读错 / 已被网格数字改过）：只在颜色非常吻合时才认，并加罚分
        if (Math.abs(p.count - n) > 3 && rel > 0.15) { if (de > 7) continue; countPenalty = 6; } else countPenalty = rel * 10;
      }
      cands.push({ slot, code, score: de + countPenalty });
    }
  });
  cands.sort((a, b) => a.score - b.score);
  const assign = new Map<number, string>();
  for (const c of cands) {
    if (assign.has(c.slot) || taken.has(c.code)) continue;
    assign.set(c.slot, c.code); taken.add(c.code);
  }
  const assigned = new Set(assign.values());
  const collisions: number[] = [];
  pal.forEach((p, slot) => {
    if (!p.guessed || assign.has(slot)) return;
    if (assigned.has(p.code)) collisions.push(slot);
    else p.unmatched = true;
  });
  return assignLegendSlots(legend, assign, collisions);
}

/**
 * 把图例色块（按 palette 下标）改成指定色号，并同步 counts / items / colors；dup 里的下标是“同一块被检出两次”的重复色块，直接去掉。
 * 返回 [旧色号, 新色号] 列表（已就地修改 legend）。
 */
export function assignLegendSlots(legend: LegendReading, assign: Map<number, string>, dup: number[] = []): Array<[string, string]> {
  const pal = legend.palette ?? [];
  const dropCodes = new Set(dup.map((i) => pal[i]?.code).filter((c): c is string => !!c && !pal.some((p, k) => !dup.includes(k) && p.code === c)));
  if (dropCodes.size) {
    for (const c of dropCodes) delete legend.counts[c];
    legend.items = legend.items.filter((it) => !dropCodes.has(it.code));
    if (legend.colors) for (const c of dropCodes) delete legend.colors[c];
  }
  if (dup.length) legend.palette = pal.filter((_, k) => !dup.includes(k));
  const slots = legend.palette!;
  // 去重后下标要重新对应：assign 的下标是原 palette 的
  const remap = (i: number) => i - dup.filter((d) => d < i).length;
  const assign2 = new Map<number, string>();
  for (const [i, code] of assign) if (!dup.includes(i)) assign2.set(remap(i), code);
  // 先收集再统一改名，避免 A→B、B→C 链式改名时互相覆盖
  const rename = new Map<string, string>();
  for (const [slot, code] of assign2) if (slots[slot] && slots[slot].code !== code) rename.set(slots[slot].code, code);
  const re = (code: string) => rename.get(code) ?? code;
  if (rename.size) {
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(legend.counts)) counts[re(k)] = v;
    legend.counts = counts;
    for (const it of legend.items) it.code = re(it.code);
    if (legend.colors) {
      const colors: Record<string, Rgb> = {};
      for (const [k, v] of Object.entries(legend.colors)) colors[re(k)] = v;
      legend.colors = colors;
    }
  }
  for (const [slot, code] of assign2) { if (slots[slot]) { slots[slot].code = code; delete slots[slot].guessed; delete slots[slot].unmatched; } }
  return [...rename];
}
