// 套装先验：抬头写着“Mard221 / MARD 221 色”，或界面传入用户选的套装时，色号只会出自这一套。
// 颜色猜号（图例色块没读出文字、或没有图例时的格子匹配）先在这一套里找，避免冒出套装之外的色号（ZG / R / P / Q 系列）。
import { PALETTE_KITS, getPaletteKit } from "@engine/paletteKits";

/** 抬头 / 标题文字里的套装：“Mard221”“MARD 221 色”“mard-265”；OCR 常把 1 读成 l / I、把 0 读成 O。 */
export function kitFromText(text: string): string | null {
  const t = text.normalize("NFKC");
  const m = /m\s*a\s*r\s*d\s*[-_·.:：|]?\s*([0-9OoIl]{2,3})(?![0-9A-Za-z])/i.exec(t);
  if (!m) return null;
  const n = Number(m[1].replace(/[Oo]/g, "0").replace(/[Il]/g, "1"));
  const id = `mard-${n}`;
  return PALETTE_KITS.some((k) => k.id === id) ? id : null;
}

/** 套装 id → 色号集合；未知 id 返回 null（不限制）。291 色全集也不限制。 */
export function kitCodeSet(kitId: string | null | undefined): Set<string> | null {
  if (!kitId) return null;
  if (!PALETTE_KITS.some((k) => k.id === kitId)) return null;
  const kit = getPaletteKit(kitId);
  return kit.id === "mard-291" ? null : new Set(kit.codes);
}
