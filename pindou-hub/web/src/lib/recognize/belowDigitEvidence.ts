import type { Counts, PixelSource, Rect } from "./types";

type Row = { code: string | null; count: number | null; where: string | null; countRect: Rect | null };

// Separate dark printed digits on white paper. Reject joined characters and noisy margins.
function digits(src: PixelSource, rect: Rect): Uint8Array[] {
  const left = Math.max(0, Math.ceil(rect.x)), right = Math.min(src.width, Math.floor(rect.x + rect.width));
  const top = Math.max(0, Math.ceil(rect.y)), bottom = Math.min(src.height, Math.floor(rect.y + rect.height));
  const ink = (x: number, y: number) => {
    const i = (y * src.width + x) * 4;
    return src.data[i] + src.data[i + 1] + src.data[i + 2] < 320;
  };
  const spans: { start: number; end: number; minY: number; maxY: number }[] = [];
  for (let x = left; x < right; x++) {
    let minY = bottom, maxY = -1;
    for (let y = top; y < bottom; y++) if (ink(x, y)) { minY = Math.min(minY, y); maxY = y; }
    if (maxY < 0) continue;
    const last = spans[spans.length - 1];
    if (last && last.end === x - 1) {
      last.end = x; last.minY = Math.min(last.minY, minY); last.maxY = Math.max(last.maxY, maxY);
    } else spans.push({ start: x, end: x, minY, maxY });
  }
  if (spans.length > 5 || spans.some(s => s.maxY - s.minY < 8 || s.end - s.start < 2)) return [];
  return spans.map(s => {
    const mask = new Uint8Array(16 * 24);
    for (let j = 0; j < 24; j++) for (let i = 0; i < 16; i++) {
      const x = s.start + Math.floor((i + 0.5) * (s.end - s.start + 1) / 16);
      const y = s.minY + Math.floor((j + 0.5) * (s.maxY - s.minY + 1) / 24);
      mask[j * 16 + i] = Number(ink(x, y));
    }
    return mask;
  });
}

export type QuantityGlyphs = Record<string, Uint8Array[]>;

export function sampleBelowDigits(src: PixelSource, entries: Row[]): QuantityGlyphs | undefined {
  if (entries.length < 4 || entries.length > 80 || !entries.every(e => e.where === "below" && e.countRect)) return;
  const samples: QuantityGlyphs = {};
  for (const row of entries) {
    if (!row.code || !row.count || !row.countRect) continue;
    const glyphs = digits(src, row.countRect);
    if (glyphs.length === String(row.count).length) samples[row.code] = glyphs;
  }
  return samples;
}

/** Read the disputed positions with labelled examples from the other, independently
 * confirmed quantities. Verify the alternative against a rival digit as well. */
export function verifyBelowDigits(samples: QuantityGlyphs, counts: Counts, code: string, candidate: number): boolean {
  const old = String(counts[code]), next = String(candidate), subject = samples[code];
  if (!subject || next.length !== old.length || next.length !== subject.length || old === next) return false;
  for (let j = 0; j < next.length; j++) {
    if (old[j] === next[j]) continue;
    let best = Infinity, rival = Infinity;
    for (const [other, glyphs] of Object.entries(samples)) {
      const label = String(counts[other]);
      if (other === code || label.length !== glyphs.length) continue;
      glyphs.forEach((glyph,k) => {
        let diff = 0;
        for (let i = 0; i < glyph.length; i++) diff += subject[j][i] ^ glyph[i];
        if (label[k] === next[j]) best = Math.min(best, diff / glyph.length);
        else rival = Math.min(rival, diff / glyph.length);
      });
    }
    if (best >= 0.10 || !Number.isFinite(rival) || rival - best <= 0.055) return false;
  }
  return true;
}
