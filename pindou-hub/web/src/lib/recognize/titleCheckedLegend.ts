import { MARD_PALETTE } from "@engine/palette";
import { deltaE } from "./legend";
import { upscaleBilinear } from "./scaleOcrImage";
import { cropPixelSource } from "@engine/crop";
import { ocrWords } from "./ocr";
import { readChipLegend } from "./legendchips";
import type { PixelSource } from "./types";

type Span = { start: number; end: number };
function runs(profile: Uint8Array): Span[] {
  const out: Span[] = [];
  for (let i = 0; i < profile.length; i++) {
    if (!profile[i]) continue;
    const start = i;
    while (profile[i + 1]) i++;
    out.push({start, end: i + 1});
  }
  return out;
}

// In a title ending in “/N色/共M颗]”, full-width Chinese characters
// delimit narrow numeric fields. Read the digits separately from those labels.
export async function readTitleQuantities(src: PixelSource, capacity: number, signal: AbortSignal) {
  const limit = Math.min(src.height, Math.ceil(src.height * 0.09));
  const lines = new Uint8Array(limit);
  const dark = (x: number, y: number) => {
    const i = (y * src.width + x) * 4;
    return src.data[i] + src.data[i + 1] + src.data[i + 2] < 400;
  };
  for (let y = 0; y < limit; y++) {
    let n = 0;
    for (let x = 0; x < src.width; x += 2) if (dark(x, y)) n++;
    if (n > 4) lines[y] = 1;
  }
  const line = runs(lines).find(({start, end}) => end - start >= 14 && end < limit);
  if (!line) return null;
  const height = line.end - line.start, columns = new Uint8Array(src.width);
  for (let x = 0; x < src.width; x++) for (let y = line.start; y < line.end; y++) {
    if (dark(x,y)) { columns[x] = 1; break; }
  }
  const glyphs = runs(columns);
  const wide = glyphs.flatMap((g,i) => g.end - g.start >= 0.80 * height ? [i] : []);
  const [colorUnit, prefix, totalUnit] = wide.slice(-3);
  if (colorUnit == null || prefix !== colorUnit + 2 || totalUnit <= prefix + 1 ||
      totalUnit !== glyphs.length - 2 || glyphs.length < 9) return null;
  const isSlash = (index: number) => {
    const glyph = glyphs[index];
    if (!glyph || glyph.end - glyph.start > 0.55 * height) return false;
    let upper = 0, lower = 0, nu = 0, nl = 0;
    for (let x = glyph.start; x < glyph.end; x++) for (let y = line.start; y < line.end; y++) {
      if (!dark(x,y)) continue;
      if (y < line.start + height * 0.35) { upper += x; nu++; }
      if (y > line.end - height * 0.35) { lower += x; nl++; }
    }
    return nu > 0 && nl > 0 && upper / nu - lower / nl > 0.13 * height;
  };
  if (!isSlash(colorUnit + 1)) return null;
  let separator = colorUnit - 2;
  while (separator >= 0 && colorUnit - separator <= 4 && !isSlash(separator)) separator--;
  if (separator < 0 || !isSlash(separator)) return null;
  const read = async (a: number, b: number) => {
    const x = glyphs[a].start - 2;
    const img = cropPixelSource(src, {x, y: line.start - 3, width: glyphs[b].end - x + 2, height: height + 6});
    const result = await ocrWords(img, signal, {scale: 1, psm: "7", whitelist: "0123456789"});
    const text = result.text.trim();
    return /^\d+$/.test(text) && text.length === b - a + 1 ? Number(text) : 0;
  };
  const colors = await read(separator + 1, colorUnit - 1);
  const total = await read(prefix + 1,totalUnit - 1);
  return colors >= 1 && total >= colors && total <= capacity ? { colors, total } : null;
}

type Chip = NonNullable<NonNullable<Awaited<ReturnType<typeof readChipLegend>>>["palette"]>[number];
const swatchColors = new Map(MARD_PALETTE.map(item => [item.code, item.rgb]));

// Put pale and dark swatches on the same white background before reading a
// single field. Padding keeps Tesseract from treating edge strokes as borders.
function fieldImage(src: PixelSource, chip: Chip, left: number, right: number, background: number) {
  const cut = cropPixelSource(src, {x: Math.round(left), y: Math.round(chip.y! - chip.height! * 0.37),
    width: Math.max(1, Math.round(right) - Math.round(left)), height: Math.max(4, Math.round(chip.height! * 0.76))});
  const width = cut.width + 8, height = cut.height + 8;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < cut.height; y++) for (let x = 0; x < cut.width; x++) {
    const p = (y * cut.width + x) * 4, dest = ((y + 4) * width + x + 4) * 4;
    const lum = 0.299 * cut.data[p] + 0.587 * cut.data[p + 1] + 0.114 * cut.data[p + 2];
    const ink = background < 120 ? (lum - background) / (255 - background) : (background - lum) / background;
    data.fill(255 * (1 - Math.max(0, ink)), dest, dest + 3);
  }
  return {width, height, data};
}

async function readOne(img: PixelSource, signal: AbortSignal, whitelist: string, psm = "7") {
  return (await ocrWords(upscaleBilinear(img, 5), signal, {scale: 1, psm, whitelist})).text.trim();
}

async function readSmallCode(src: PixelSource, chip: Chip, signal: AbortSignal) {
  const {r,g,b} = chip.rgb;
  const img = fieldImage(src, chip, chip.x! - chip.width! / 2 + 0.4, chip.x! + chip.width! / 2 - 0.4,
    0.299 * r + 0.587 * g + 0.114 * b);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const literal = await readOne(img, signal, alphabet + "0123456789");
  const occupied = new Uint8Array(img.width);
  for (let x = 4; x < img.width - 4; x++) for (let y = 4; y < img.height - 4; y++) {
    if (img.data[(y * img.width + x)*4] < 125) occupied[x] = 1;
  }
  const glyphs = runs(occupied);
  if (swatchColors.has(literal) && literal.length === glyphs.length) return literal;
  if (glyphs.length < 2 || glyphs.length > 3) return swatchColors.has(literal) ? literal : null;
  let split = "";
  for (const [i, glyph] of glyphs.entries()) {
    const data = img.data.slice();
    for (let y = 0; y < img.height; y++) {
      data.fill(255, y * img.width * 4, (y * img.width + glyph.start) * 4);
      data.fill(255, (y * img.width + glyph.end) * 4, (y + 1) * img.width * 4);
    }
    const ch = await readOne({...img, data}, signal, i ? "0123456789" : alphabet, "10");
    if (ch.length !== 1) return swatchColors.has(literal) ? literal : null;
    split += ch;
  }
  return swatchColors.has(split) ? split : null;
}

export async function readTitleCheckedLegend(src: PixelSource, gridBottom: number, fields: {colors:number; total:number}, signal: AbortSignal) {
  const y = Math.max(Math.floor(src.height * 0.84), Math.ceil(gridBottom));
  if (src.height - y < 10) return null;
  const footer = cropPixelSource(src, {x:0, y, width:src.width, height:src.height - y});
  const legend = await readChipLegend(footer, signal);
  if (!legend || legend.chipCount !== fields.colors || legend.palette?.length !== fields.colors ||
      legend.items.length !== fields.colors || fields.colors < 2) return null;
  const chips = legend.palette;
  // This layout has a single horizontal row. Let the general legend reader
  // handle wrapped rows, where the next slot cannot bound a quantity field.
  if (chips.some((chip, i) => !chip.width || !chip.height || chip.x == null || chip.y == null ||
      Math.abs(chip.y - chips[0].y!) > chip.height / 2 || (i && chip.x <= chips[i-1].x!))) return null;
  const retryCounts = Object.values(legend.counts).reduce((a,b) => a+b,0) !== fields.total;
  const items = [], palette = [];
  for (const [i, chip] of chips.entries()) {
    const {x, width} = chip;
    if (x == null || !width || !chip.height || chip.y == null) return null;
    const entry = legend.entries[i];
    if (!entry || entry.code !== chip.code || entry.count === null) return null;
    let code = chip.code, count = entry.count;
    if (chip.guessed || retryCounts) {
      const observed = await readSmallCode(footer, chip, signal);
      if (observed && deltaE(chip.rgb, swatchColors.get(observed)!) <= 20) code = observed;
      else if (entry.guessed || entry.dE === null || entry.dE > 11) return null;
    }
    if (retryCounts) {
      const next = chips[i+1];
      const end = next ? next.x! - next.width! / 2 : x + (x - chips[i-1].x!) - width / 2;
      const img = fieldImage(footer, chip, x + width / 2, end - 1, 245);
      const digits = await readOne(img, signal, "0123456789");
      if (/^[1-9]\d{0,4}$/.test(digits)) count = Number(digits);
    }
    items.push({code, count, source: "标题与页脚逐项核对"});
    palette.push({...chip, code, count, guessed: false});
  }
  if (new Set(items.map(i => i.code)).size !== fields.colors || items.reduce((a,b) => a+b.count,0) !== fields.total) return null;
  return {items, palette, counts: Object.fromEntries(items.map(i => [i.code,i.count])),
    colors: Object.fromEntries(palette.map(p => [p.code,p.rgb])), rawText: legend.rawText, statedTotal: fields.total, verifiedPrint: true};
}
