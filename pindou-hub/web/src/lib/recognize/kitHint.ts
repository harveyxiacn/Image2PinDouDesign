// 图纸抬头可以指定色卡。用户选的拼豆套装只给颜色猜测提供偏好。
import { PALETTE_KITS, getPaletteKit } from "@engine/paletteKits";

/** 抬头 / 标题文字里的套装：“Mard221”“MARD 221 色”“mard-265”；OCR 常把 1 读成 l / I、把 0 读成 O。 */
export function kitFromText(text: string, allowColourCount = true): string | null {
  const t = text.normalize("NFKC");
  for (const m of t.matchAll(/m\s*a\s*r\s*d\s*[-_·.:：|]?\s*([0-9OoIl]{3})(?![0-9A-Za-z])/gi)) {
    const n = Number(m[1].replace(/[Oo]/g, "0").replace(/[Il]/g, "1"));
    if (n !== 221 && n !== 265 && n !== 291) continue;
    if (!allowColourCount && /^\s*(?:色|种|colou?rs?\b)/i.test(t.slice((m.index ?? 0) + m[0].length))) continue;
    return `mard-${n}`;
  }
  return null;
}

export function knownKit(id: string | null | undefined): id is string {
  return PALETTE_KITS.some((k) => k.id === id);
}

export const KIT_PREFERENCE_GAP = 4;

/** 套装 id → 色号集合；未知 id 返回 null（不限制）。291 色全集也不限制。 */
export function kitCodeSet(kitId: string | null | undefined): Set<string> | null {
  if (!knownKit(kitId)) return null;
  const kit = getPaletteKit(kitId);
  return kit.id === "mard-291" ? null : new Set(kit.codes);
}
