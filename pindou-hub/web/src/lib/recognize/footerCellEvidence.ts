import { ciede2000, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import { averageGlyph, groupClusters, lumOf, pickGlyphCells, stackGlyphs } from "./glyph";
import { ocrWords } from "./ocr";
import { readRoundedQuantity } from "./roundedFooterDigits";
import type { Mard221FooterSlot } from "./mard221Footer";
import type { GridReading, PixelSource } from "./types";

const palette = new Map(MARD_PALETTE.map(colour => [colour.code, colour.lab]));
const digitAliases: Record<string,string> = { S:"5", O:"0", I:"1", Z:"2", B:"8" };

// Match repeated cell labels to a swatch by the observed fill colour. The
// labels are read without the footer's candidate codes or their ordering.
export async function footerCellEvidence(src: PixelSource, board: GridReading, slots: Mard221FooterSlot[], signal: AbortSignal) {
  const supported = new Map<number, string>();
  if (!board.inkChart || !board.cellInk || slots.some(slot => !slot.rgb)) return supported;
  const anchors = slots.map(slot => slot.rgb!);
  const labs = anchors.map(rgbToLab);
  const groups = groupClusters(board, 5, anchors, 8);
  const quantities = slots.map(slot => readRoundedQuantity(src, slot.quantityRect));
  const matches = new Map<number, number>();
  const lum = lumOf(src);
  const glyphs = groups.flatMap(group => {
    const lab = rgbToLab(group.rgb);
    const nearest = labs.map((anchor, index) => ({ index, distance: ciede2000(anchor, lab) })).sort((a,b) => a.distance-b.distance);
    const cells = pickGlyphCells(board, group, 48);
    if (!cells.length || (cells.length < 2 && group.count > 1)) return [];
    const quantity = quantities[nearest[0].index];
    if (cells.length >= 5 && quantity && Math.abs(group.count - quantity) < 0.3 * quantity &&
        nearest[0].distance <= 5 && nearest[1].distance - nearest[0].distance >= 2) matches.set(group.id, nearest[0].index);
    const glyph = averageGlyph(lum, board.grid, 1, cells);
    return glyph?.bbox ? [{id: group.id, glyph}] : [];
  });
  if (!matches.size || !glyphs.length || glyphs.length > 40) return supported;
  const votes = new Map<number, Set<string>>();
  for (const [lo, span] of [[0.45, 0.3], [0.55, 0.25]]) {
    const stack = stackGlyphs(glyphs, 40, lo, span);
    const result = await ocrWords(stack.image, signal, {scale: 1, psm: "6", whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"});
    for (const row of stack.rows) {
      const slot = matches.get(row.id);
      if (slot === undefined) continue;
      const text = result.words.filter(w => {
        const y = (w.bbox.y0 + w.bbox.y1) / 2;
        return y >= row.y0 && y < row.y1;
      }).map(w => w.text).join("");
      if (!/^[A-Z][0-9]?[0-9SOIZB]$/.test(text)) continue;
      const last = text.at(-1)!;
      const code = text.slice(0,-1) + (digitAliases[last] ?? last);
      const target = palette.get(code);
      if (!target || ciede2000(labs[slot], target) > 14) continue;
      const seen = votes.get(slot) ?? new Set();
      seen.add(code);
      votes.set(slot, seen);
    }
  }
  for (const [slot, seen] of votes) if (seen.size === 1) supported.set(slot, [...seen][0]);
  return supported;
}
