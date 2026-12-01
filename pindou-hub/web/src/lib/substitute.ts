// 采购清单：小缺口用手上的相近色代替。纯逻辑，不碰存储和图纸。
// 备选色必须是“扣掉所有图纸自己要用的量之后还有富余”的颜色，且已被别的缺口占用的富余不会再分给第二个缺口。
import { compareCodes } from "./inventory";
import { distanceLabel, nearestAllowed, type DistanceLabel } from "./recolor";

/** 缺口不超过该色号一包颗数的这个比例，才考虑用相近色代替。 */
export const MAX_SHORTFALL_FRACTION = 0.1;
/** 只接受这两档距离；“相近”和“差别明显”不建议直接替换。 */
export const SUBSTITUTE_LABELS: DistanceLabel[] = ["几乎一样", "很接近"];

export type ShortItem = { code: string; shortfall: number; pack: number };
export type SubstituteSuggestion = {
  code: string;
  shortfall: number;
  pack: number;
  to: string;
  deltaE: number;
  label: DistanceLabel;
  /** 分配前代替色号的富余颗数（用来显示“有富余 M 颗”） */
  spare: number;
  /** 已被用户采用（来自 locked） */
  locked: boolean;
  /** 不买这一行可以少买的整包数（至少 1 包）和颗数（缺口本身） */
  packs: number;
};
export type SubstitutePlan = {
  suggestions: SubstituteSuggestion[];
  packsSaved: number;
  beadsSaved: number;
};

export function maxShortfallFor(pack: number, fraction = MAX_SHORTFALL_FRACTION): number {
  return Math.floor(Math.max(1, pack) * fraction + 1e-9);
}

/**
 * spare：色号 → 可以拿去代替别人的颗数（库存 − 所有计划自己的用量，已 ≥ 0）。
 * locked：用户已采用的 缺口色号 → 代替色号；仍然成立（缺口没超限、富余够、距离够近）才先占位，其余忽略。
 * 其余缺口按缺口从大到小、色号顺序依次分配，各取尚有足够富余的最近色。
 */
export function planSubstitutes(input: { shortfalls: ShortItem[]; spare: Record<string, number>; locked?: Record<string, string>; maxFraction?: number }): SubstitutePlan {
  const fraction = input.maxFraction ?? MAX_SHORTFALL_FRACTION;
  const left: Record<string, number> = {};
  for (const [code, n] of Object.entries(input.spare)) if (n > 0) left[code] = Math.floor(n);
  const shortCodes = new Set(input.shortfalls.map((s) => s.code));
  const eligible = input.shortfalls
    .filter((s) => s.shortfall > 0 && s.shortfall <= maxShortfallFor(s.pack, fraction))
    .sort((a, b) => b.shortfall - a.shortfall || compareCodes(a.code, b.code));
  const out: SubstituteSuggestion[] = [];
  const done = new Set<string>();
  const take = (s: ShortItem, to: string, deltaE: number, label: DistanceLabel, locked: boolean) => {
    const spare = left[to] ?? 0;
    left[to] = spare - s.shortfall;
    done.add(s.code);
    out.push({ code: s.code, shortfall: s.shortfall, pack: s.pack, to, deltaE, label, spare, locked, packs: Math.max(1, Math.ceil(s.shortfall / Math.max(1, s.pack))) });
  };
  // 1) 用户已采用的先占位
  for (const s of eligible) {
    const to = input.locked?.[s.code];
    if (!to || to === s.code || shortCodes.has(to) || (left[to] ?? 0) < s.shortfall) continue;
    const near = nearestAllowed(s.code, [to]);
    if (!near) continue;
    const label = distanceLabel(near.deltaE);
    if (!SUBSTITUTE_LABELS.includes(label)) continue;
    take(s, to, near.deltaE, label, true);
  }
  // 2) 其余按缺口从大到小分配
  for (const s of eligible) {
    if (done.has(s.code)) continue;
    const pool = Object.keys(left).filter((c) => left[c] >= s.shortfall && !shortCodes.has(c) && c !== s.code).sort(compareCodes);
    const near = nearestAllowed(s.code, pool);
    if (!near) continue;
    const label = distanceLabel(near.deltaE);
    if (!SUBSTITUTE_LABELS.includes(label)) continue;
    take(s, near.to, near.deltaE, label, false);
  }
  out.sort((a, b) => b.shortfall - a.shortfall || compareCodes(a.code, b.code));
  return { suggestions: out, packsSaved: out.reduce((n, s) => n + s.packs, 0), beadsSaved: out.reduce((n, s) => n + s.shortfall, 0) };
}

/** 只保留还成立的已采用项，返回 缺口色号 → 代替色号。 */
export function validAccepted(plan: SubstitutePlan): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of plan.suggestions) if (s.locked) out[s.code] = s.to;
  return out;
}

export const SUBSTITUTE_KEY = "pindou.shop.substitutes";

function storage(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }

export function loadAccepted(): Record<string, string> {
  try {
    const raw = storage()?.getItem(SUBSTITUTE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const out: Record<string, string> = {};
    if (parsed && typeof parsed === "object") for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    return out;
  } catch { return {}; }
}
export function saveAccepted(map: Record<string, string>): void {
  try { storage()?.setItem(SUBSTITUTE_KEY, JSON.stringify(map)); } catch { /* 隐私模式：忽略 */ }
}
