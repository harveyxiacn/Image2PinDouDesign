import { cropPixelSource } from "@engine/crop";
import { MARD_PALETTE } from "@engine/palette";
import { codeCandidates, deltaE, findFlatBlobs } from "./legend";
import type { Chip, HeaderInfo } from "./legend";
import { upscaleBilinear } from "./scaleOcrImage";
import { ocrWords } from "./ocr";
import type { LegendReading, PixelSource } from "./types";

const palette = new Map(MARD_PALETTE.map(c => [c.code, c.rgb]));
const valid = new Set(palette.keys());
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

// Cards separated by equal gaps, with a specification panel to their left.
// White swatches may disappear against the paper. Fill only interior gaps,
// and require printed text at every reconstructed position.
function locateRow(image: PixelSource) {
  const blocks = findFlatBlobs(image).filter(b => b.width >= 0.018 * image.width &&
    b.width > 1.15 * b.height && b.width < 2.4 * b.height);
  for (const base of blocks) {
    const row = blocks.filter(b => Math.abs(b.y - base.y) < 0.12 * base.height &&
      Math.abs(b.width - base.width) < 0.18 * base.width && Math.abs(b.height - base.height) < 0.18 * base.height)
      .sort((a, b) => a.x - b.x);
    if (row.length < 5 || row[0].x < image.width * 0.1) continue;
    const centers = row.map(b => b.x + b.width / 2);
    const gaps = centers.slice(1).map((x, i) => x - centers[i]);
    const pitch = median([...gaps]);
    if (pitch < base.width || pitch > 1.7 * base.width ||
      gaps.some(g => Math.round(g / pitch) > 3 || Math.abs(g / pitch - Math.round(g / pitch)) > 0.09)) continue;
    const n = Math.round((centers.at(-1)! - centers[0]) / pitch) + 1;
    const step = (centers.at(-1)! - centers[0]) / (n - 1);
    return { centers: Array.from({length: n}, (_, i) => centers[0] + i * step), step,
      bottom: median(row.map(b => b.y + b.height)), height: median(row.map(b => b.height)), row };
  }
  return null;
}

export async function readCaptionedFooter(src: PixelSource, signal: AbortSignal) {
  const y = Math.floor(src.height * 0.84);
  const strip = cropPixelSource(src, { x: 0, y, width: src.width, height: src.height - y });
  const layout = locateRow(strip);
  if (!layout) return null;
  const { centers, step, bottom, height, row } = layout;
  const x = Math.max(0, Math.round(centers[0] - step / 2));
  const width = Math.round(centers.at(-1)! + step / 2) - x;
  if (bottom + height * 1.29 >= strip.height) return null;
  const scale = Math.min(5, Math.max(1, Math.round(115 / height)));
  const read = (image: PixelSource, whitelist?: string) =>
    ocrWords(upscaleBilinear(image, scale), signal, { scale: 1, psm: "6", whitelist });
  const band = (top: number, h: number) => cropPixelSource(strip,
    { x, y: Math.round(top), width, height: Math.round(h) });
  const labelImage = band(bottom + 1, height * 0.66);
  const readCodes = (factor: number) => ocrWords(upscaleBilinear(labelImage, factor), signal,
    { scale: 1, psm: "6", whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 " });
  const codeLine = await readCodes(scale);
  const codePasses = [{ result: codeLine, factor: scale }];
  if (codeLine.words.length !== centers.length || codeLine.words.some(w => !valid.has(w.text))) {
    const factor = scale > 2 ? scale - 1 : scale + 1;
    codePasses.push({result: await readCodes(factor), factor});
  }
  const panel = cropPixelSource(strip, { x: 0, y: bottom - height, width: x, height: height * 3 });
  const digits = await read(panel, "0123456789Xx.");
  // The specification table prints grid size, physical size, color count and
  // bead total in order. The following kit number cannot validate a quantity.
  const fields = digits.text.trim().split(/\n+/).map(line => line.trim());
  if (fields.length < 4 || !/\d\s*[Xx]\s*\d/.test(fields[0]) ||
      !/\d\s*[Xx]\s*\d/.test(fields[1]) || !/^\d+$/.test(fields[3])) return null;
  let total = Number(fields[3]);
  let isolatedTotal: number | undefined;
  let quantities: number[] | undefined;
  let quantityText = "";
  for (const offset of [0.65, 0.69]) {
    const result = await read(band(bottom + height * offset, height * 0.7), "xX0123456789");
    const text = result.text.replace(/\s/g, "");
    const tokens = text.match(/[xX]+\d+/g);
    if (!tokens || tokens.length !== centers.length || tokens.join("") !== text) continue;
    const counts = tokens.map(token => Number(token.replace(/^[xX]+/, "")));
    if (!counts.every(n => Number.isSafeInteger(n) && n > 0)) continue;
    const sum = counts.reduce((a,b) => a+b, 0);
    if (sum !== total && isolatedTotal === undefined) {
      // The digit whitelist can turn part of a Chinese field label into an
      // extra leading digit. Locate the value column from the two size rows.
      const specification = await read(panel);
      const dimension = specification.words.find((word, i, words) => /^\d+[xX×]\d+$/.test(word.text) || (/^\d+$/.test(word.text) && /^[xX×]$/.test(words[i + 1]?.text ?? "")));
      const left = dimension ? Math.floor(dimension.bbox.x0 / scale) - 2 : 0;
      isolatedTotal = 0;
      if (left > 0 && left < panel.width) {
        const values = cropPixelSource(panel, { x: left, y: 0, width: panel.width - left, height: panel.height });
        const rows = (await read(values, "0123456789Xx.")).text.trim().split(/\n+/).map(line => line.trim());
        if (/^\d+\s*[Xx]\s*\d+$/.test(rows[0]) && /\d\s*[Xx]\s*\d/.test(rows[1]) &&
            rows.length >= 5 && /^\d+$/.test(rows[2]) && /^[1-9]\d*$/.test(rows[3])) isolatedTotal = Number(rows[3]);
      }
    }
    if (sum === total || sum === isolatedTotal) {
      total = sum;
      quantities = counts;
      quantityText = result.text;
      break;
    }
  }
  if (!quantities) return null;
  const legend: LegendReading = { counts: {}, items: [], colors: {}, palette: [], statedTotal: null, rawText: codeLine.text + "\n" + quantityText };
  for (const [i, center] of centers.entries()) {
    const codes = new Set<string>();
    const literal = new Set<string>();
    for (const {result, factor} of codePasses) {
      const words = result.words.filter(w => Math.abs(x + (w.bbox.x0 + w.bbox.x1) / (2 * factor) - center) < step * 0.2);
      if (words.length !== 1) continue;
      if (valid.has(words[0].text)) literal.add(words[0].text);
      for (const code of codeCandidates(words[0].text, valid)) codes.add(code);
    }
    const sample = 4 * (Math.round(bottom - height / 2) * strip.width + Math.round(center));
    const chip: Pick<Chip, "r" | "g" | "b"> = row.find(b => Math.abs(b.x + b.width / 2 - center) < step / 4) ??
      { r: strip.data[sample], g: strip.data[sample + 1], b: strip.data[sample + 2] };
    const candidates = [...codes].map(code => ({ code, distance: deltaE(chip, palette.get(code)!) }))
      .sort((a, b) => a.distance - b.distance);
    const best = candidates[0];
    if (!best || best.distance > 16 || best.code in legend.counts) return null;
    const alternative = candidates[1];
    if (alternative && alternative.distance - best.distance < 2 &&
        (!literal.has(best.code) || literal.has(alternative.code))) return null;
    const { code } = best;
    const count = quantities[i];
    const rgb = { r: chip.r, g: chip.g, b: chip.b };
    legend.counts[code] = count;
    legend.items.push({code, count, source: "页脚色块下方的印刷用量"});
    legend.colors![code] = rgb;
    legend.palette!.push({code, count, rgb});
  }
  const spec = await read(panel);
  const size = /\b(\d{1,3})\s*[xX×]\s*(\d{1,3})\b/.exec(spec.text);
  const cols = Number(size?.[1]), rows = Number(size?.[2]);
  const validSize = cols >= 5 && rows >= 5 && cols <= 400 && rows <= 400 && cols * rows >= total;
  const header: HeaderInfo = { cols: validSize ? cols : null, rows: validSize ? rows : null, total, colors: centers.length };
  legend.statedTotal = total;
  legend.verifiedPrint = true;
  return { header, legend };
}
