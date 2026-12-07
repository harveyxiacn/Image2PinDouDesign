import { ocrWords } from "./ocr";
import { upscaleBilinear } from "./scaleOcrImage";
import { MARD_PALETTE } from "@engine/palette";
import type { PixelSource, LegendReading } from "./types";

const ocr = (img: PixelSource, psm: number, whitelist: string | undefined, signal: AbortSignal) => ocrWords(upscaleBilinear(img, SCALE), signal, {scale: 1, psm: String(psm), whitelist});

const SCALE = 4;
const COLS = 5, SLOT_W = 88, SLOT_H = 31, SLOT_PAD = 6;
const BORDER_MIN_RGB = 225;      // 边框 run: minRGB < 225
const EDGE_FRAC = 0.5;
const DIGITS = "0123456789";

interface Rect { x0: number; y0: number; x1: number; y1: number }
interface Gray { w: number; h: number; d: Uint8Array } // 白底黑字
type RGB = { r: number; g: number; b: number };

const paletteCodes = new Set<string>(MARD_PALETTE.map(color => color.code));

const median = (a: ArrayLike<number>): number => {
  const s = Array.from(a).sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : 255;
};

// 检测重复的细边框卡片
function detectCards(img: PixelSource, gridBottom: number, expected: number, threshold: number): Rect[] {
  const { width: W, height: H, data } = img;
  const minAt = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return Math.min(data[i], data[i + 1], data[i + 2]);
  };
  const minLen = Math.max(16, Math.round(W * 0.015)), maxLen = Math.round(W * 0.25);
  const bars: Rect[] = [];
  let open: Rect[] = [];
  for (let y = Math.max(0, Math.floor(gridBottom) + 1); y < H; y++) {
    const next: Rect[] = [];
    let x = 0;
    while (x < W) {
      if (minAt(x, y) >= threshold) { x++; continue; }
      const s = x;
      while (x < W && minAt(x, y) < threshold) x++;
      const e = x - 1, len = e - s + 1;
      if (len < minLen || len > maxLen) continue;
      const m = open.find(b => Math.abs(b.x0 - s) <= 2 && Math.abs(b.x1 - e) <= 2);
      if (m) { m.y1 = y; next.push(m); }
      else { const b = { x0: s, x1: e, y0: y, y1: y }; bars.push(b); next.push(b); }
    }
    if (bars.length > Math.min(expected * 50, 4000)) return [];
    open = next;
  }
  const thin = bars.filter(b => b.y1 - b.y0 < 4).sort((a, b) => a.y0 - b.y0);

  // 顶/底横边配对：同 x 范围、最近的下方横边
  const cands: Rect[] = [];
  for (const a of thin) {
    const b = thin.find(c => c.y0 > a.y1 && c.y1 - a.y0 + 1 >= 8 && c.y1 - a.y0 + 1 <= 80 &&
      Math.abs(c.x0 - a.x0) <= 3 && Math.abs(c.x1 - a.x1) <= 3 && (a.x1 - a.x0)/(c.y1-a.y0) >= 2 && (a.x1 - a.x0)/(c.y1-a.y0) <= 5);
    if (!b) continue;
    const r: Rect = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: a.y0, y1: b.y1 };
    if (verticalEdges(img, r, a, b)) cands.push(r);
  }
  // 取最常见尺寸（±2），要求"重复"
  let best: Rect[] = [];
  for (const c of cands) {
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    const grp = cands.filter(o => Math.abs(o.x1 - o.x0 - w) <= 2 && Math.abs(o.y1 - o.y0 - h) <= 2);
    if (grp.length > best.length) best = grp;
  }
  return best.length >= 2 ? best : [];
}

function verticalEdges(img: PixelSource, r: Rect, top: Rect, bot: Rect): boolean {
  const { width: W, data } = img;
  const minAt = (x: number, y: number) => { const i = (y * W + x) * 4; return Math.min(data[i], data[i + 1], data[i + 2]); };
  const ys0 = top.y1 + 2, ys1 = bot.y0 - 2;
  if (ys1 - ys0 < 3) return false;
  const frac = (xc: number) => {
    let n = 0;
    for (let y = ys0; y <= ys1; y++) {
      let m = 255;
      for (let x = xc - 1; x <= xc + 1; x++) if (x >= 0 && x < W) m = Math.min(m, minAt(x, y));
      if (m < BORDER_MIN_RGB) n++;
    }
    return n / (ys1 - ys0 + 1);
  };
  return frac(r.x0) >= EDGE_FRAC && frac(r.x1) >= EDGE_FRAC;
}

/* ───────── 2. 字段裁剪与独立归一化（白底黑字）───────── */
function segment(img: PixelSource, x0: number, y0: number, x1: number, y1: number, white = false) {
  const channels: number[][] = [[], [], []];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const offset = (y * img.width + x) * 4;
      for (let k = 0; k < 3; k++) channels[k].push(img.data[offset + k]);
    }
  }
  const [r, g, b] = channels.map(median);
  const background = white ? 255 : (r + g + b) / 3;
  const lightness = channels[0].map((red, i) => (red + channels[1][i] + channels[2][i]) / 3);
  const darkInk = background - Math.min(...lightness) >= Math.max(...lightness) - background;
  const d = Uint8Array.from(lightness, value => {
    const contrast = darkInk ? (background - value) / (background + 0.001) : (value - background) / (255 - background + 0.001);
    return 255 * (1 - Math.min(1, Math.max(0, contrast)));
  });
  return { w: x1 - x0, h: y1 - y0, d, rgb: {r, g, b} };
}

function splitCard(img: PixelSource, card: Rect) {
  const left = card.x0 + 1, top = card.y0 + 1;
  const split = left + Math.round((card.x1 - left) * 0.42);
  return {
    code: segment(img, left, top, split, card.y1),
    count: segment(img, split + 1, top, card.x1, card.y1, true)
  };
}

function buildSheet(fields: Gray[]) {
  const slotW = Math.max(SLOT_W, ...fields.map(f => f.w + 2 * SLOT_PAD));
  const slotH = Math.max(SLOT_H, ...fields.map(f => f.h + 2 * SLOT_PAD));
  const rows = Math.ceil(fields.length / COLS);
  const width = COLS * slotW, height = rows * slotH;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  fields.forEach((f, i) => {
    const ox = (i % COLS) * slotW + SLOT_PAD, oy = Math.floor(i / COLS) * slotH + SLOT_PAD;
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const v = f.d[y * f.w + x], j = ((oy + y) * width + ox + x) * 4;
      data[j] = data[j + 1] = data[j + 2] = v;
    }
  });
  return { img: { width, height, data }, slotW, slotH };
}

async function readSheet(fields: Gray[], whitelist: string | undefined, signal: AbortSignal) {
  const { img, slotW, slotH } = buildSheet(fields);
  const res = await ocr(img, 6, whitelist, signal);
  const parts: { x: number; t: string }[][] = fields.map(() => []);
  for (const w of res.words) {
    const b = w.bbox;
    const x0 = b.x0 / SCALE, x1 = b.x1 / SCALE, y0 = b.y0 / SCALE, y1 = b.y1 / SCALE;
    const col = Math.floor((x0 + x1) / 2 / slotW), row = Math.floor((y0 + y1) / 2 / slotH);
    const idx = row * COLS + col;
    if (col < 0 || col >= COLS || idx < 0 || idx >= fields.length) continue;
    const sl = col * slotW, sr = sl + slotW, st = row * slotH, sb = st + slotH;
    if (x0 < sl - 1 || x1 > sr + 1 || y0 < st - 1 || y1 > sb + 1) continue; // 跨槽拒绝
    parts[idx].push({ x: x0, t: w.text });
  }
  const texts = parts.map(p => (p.length ? p.sort((a, b) => a.x - b.x).map(q => q.t).join("") : null));
  return { texts, raw: res.text };
}

// 解析
function parseCode(t: string | null): string | null {
  if (!t) return null;
  const code = t.trim().toUpperCase();
  return paletteCodes.has(code) ? code : null;
}
const parseCount = (t: string | null): number | null => {
  const s = t?.replace(/\s/g, "") ?? "";
  return /^\d{1,6}$/.test(s) && Number(s) > 0 ? Number(s) : null;
};

// Threshold the individual swatch when close strokes merge in the full sheet.
async function readSingleCode(field: Gray, signal: AbortSignal): Promise<string | null> {
  const width = field.w + 2 * SLOT_PAD;
  const height = field.h + 2 * SLOT_PAD;
  for (const threshold of [160, 127, 95]) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < field.h; y++) {
      for (let x = 0; x < field.w; x++) {
        if (field.d[y * field.w + x] >= threshold) continue;
        const start = ((y + SLOT_PAD) * width + x + SLOT_PAD) * 4;
        data.fill(0, start, start + 3);
      }
    }
    const image = upscaleBilinear({width, height, data}, 3);
    const result = await ocrWords(image, signal, {scale: 1, psm: "7", whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"});
    const code = parseCode(result.text);
    if (code) return code;
  }
  return null;
}

// 缺数量：前后真实数量锚点 + 紧裁 PSM7
function inkBox(g: Gray) {
  let x0 = g.w, x1 = -1, y0 = g.h, y1 = -1;
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (g.d[y * g.w + x] < 128) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x0, x1, y0, y1 };
}
function glyphCount(g: Gray): number {
  const b = inkBox(g); if (!b) return 0;
  let n = 0, inRun = false;
  for (let x = b.x0; x <= b.x1; x++) {
    let ink = false;
    for (let y = b.y0; y <= b.y1; y++) if (g.d[y * g.w + x] < 128) { ink = true; break; }
    if (ink && !inRun) n++;
    inRun = ink;
  }
  return n;
}

async function recoverCount(
  target: Gray, left: { g: Gray; v: number }[], right: { g: Gray; v: number }[],
  signal: AbortSignal,
): Promise<{ value: number; raw: string } | null> {
  const seq = [...left.map(a => a.g), target, ...right.map(a => a.g)];
  const boxes = seq.map(inkBox);
  if (boxes.some(b => !b)) return null;
  const y0 = Math.max(0, Math.min(...boxes.map(b => b!.y0)) - 2);
  const y1 = Math.max(...boxes.map((b, i) => Math.min(seq[i].h - 1, b!.y1 + 2)));
  const H = y1 - y0 + 1, M = 8, GAP = 2;
  const widths = boxes.map(b => b!.x1 - b!.x0 + 1);
  const width = 2 * M + widths.reduce((a, b) => a + b, 0) + GAP * (seq.length - 1);
  const height = H + 2 * M;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let ox = M;
  seq.forEach((g, i) => {
    const b = boxes[i]!;
    for (let y = 0; y < H; y++) for (let x = 0; x < widths[i]; x++) {
      const sy = y0 + y; if (sy >= g.h) continue;
      const v = g.d[sy * g.w + b.x0 + x], j = ((M + y) * width + ox + x) * 4;
      data[j] = data[j + 1] = data[j + 2] = v;
    }
    ox += widths[i] + GAP;
  });
  const res = await ocr({ width, height, data }, 7, DIGITS, signal);
  const txt = res.text.replace(/\s/g, "");
  const pre = left.map(a => String(a.v)).join(""), suf = right.map(a => String(a.v)).join("");
  if (!/^\d+$/.test(txt) || !txt.startsWith(pre) || !txt.endsWith(suf) || txt.length <= pre.length + suf.length) return null;
  const mid = txt.slice(pre.length, txt.length - suf.length);
  if (!/^[1-9]\d{0,5}$/.test(mid) || glyphCount(target) !== mid.length) return null;
  return { value: Number(mid), raw: res.text };
}

/** Read printed codes and quantities from framed cards below the grid, checked against the title. */
export async function readFramedLegend(
  src: PixelSource, gridBottom: number,
  fields: { colors: number; total: number }, signal: AbortSignal,
): Promise<LegendReading | null> {
  signal.throwIfAborted();

  if (fields.colors < 2 || fields.colors > paletteCodes.size || gridBottom < src.height / 2) return null;
  let cards = detectCards(src, gridBottom, fields.colors, BORDER_MIN_RGB);
  // JPEG compression can lighten one side of an otherwise intact frame.
  if (cards.length !== fields.colors && cards.length >= fields.colors * 0.75) {
    cards = detectCards(src, gridBottom, fields.colors, 230);
  }
  if (cards.length !== fields.colors) return null;

  // 阅读顺序：按行聚类，行内按 x
  const hAvg = cards.reduce((a, c) => a + (c.y1 - c.y0), 0) / cards.length;
  const sorted = [...cards].sort((a, b) => a.y0 - b.y0);
  const rows: Rect[][] = [];
  for (const c of sorted) {
    const r = rows.find(r => Math.abs(r[0].y0 - c.y0) < hAvg * 0.6);
    r ? r.push(c) : rows.push([c]);
  }
  const ordered = rows.flatMap(r => r.sort((a, b) => a.x0 - b.x0));

  const parts = ordered.map(c => splitCard(src, c));
  if (parts.some(p => !inkBox(p.count))) return null;

  signal.throwIfAborted();
  const codeSheet = await readSheet(parts.map(p => p.code), "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ", signal);
  signal.throwIfAborted();
  const countSheet = await readSheet(parts.map(p => p.count), DIGITS, signal);

  const hasCodeInk = parts.map(p => !!inkBox(p.code));
  const codes = codeSheet.texts.map((txt, i) => hasCodeInk[i] ? parseCode(txt) : null);
  for (let i = 0; i < codes.length; i++) {
    if (!codes[i] && hasCodeInk[i]) codes[i] = await readSingleCode(parts[i].code, signal);
  }
  const knownCodes = codes.filter((code): code is string => code !== null);
  if (knownCodes.length < 2 || new Set(knownCodes).size !== knownCodes.length) return null;

  const counts: (number | null)[] = countSheet.texts.map(parseCount);
  const source: string[] = counts.map(() => "页脚色号与数量");
  const rawParts = [codeSheet.raw, countSheet.raw];

  // 可靠锚点：整表读到且字形数与位数一致
  const reliable = counts.map((v, i) =>
    v !== null && glyphCount(parts[i].count) === String(v).length ? v : null);

  for (let i = 0; i < counts.length; i++) {
    if (counts[i] !== null && glyphCount(parts[i].count) <= String(counts[i]).length) continue;
    const tg = parts[i].count;
    const side = (dir: 1 | -1, n: number) => {
      const out: { g: Gray; v: number }[] = [];
      for (let j = i + dir; j >= 0 && j < counts.length && out.length < n; j += dir)
        if (reliable[j] !== null) out.push({ g: parts[j].count, v: reliable[j]! });
      return dir === -1 ? out.reverse() : out;
    };
    let L = side(-1, 1), R = side(1, 1);
    if (!L.length) R = side(1, 2); else if (!R.length) L = side(-1, 2);
    if (L.length + R.length < 2) return null;
    const rec = await recoverCount(tg, L, R, signal);
    if (!rec) return null; // 无独立证据
    counts[i] = rec.value; source[i] = "页脚数量复读"; rawParts.push(rec.raw);
  }

  const total = counts.reduce<number>((a, v) => a + (v ?? 0), 0);
  if (total !== fields.total) return null;

  const items: LegendReading["items"] = [];
  const palette: NonNullable<LegendReading["palette"]> = [];
  const unresolvedSlots: NonNullable<LegendReading["unresolvedSlots"]> = [];
  const colors: Record<string, RGB> = {};
  const countMap: Record<string, number> = {};
  for (const [i, code] of codes.entries()) {
    const count = counts[i];
    if (count === null) return null;
    if (!code) {
      unresolvedSlots.push({ position: i + 1, count });
      continue;
    }
    items.push({ code, count, source: source[i] });
    const rgb = parts[i].code.rgb;
    palette.push({ code, count, rgb });
    colors[code] = rgb;
    countMap[code] = count;
  }

  return {
    items, palette, colors, counts: countMap,
    verifiedPrint: !unresolvedSlots.length, statedTotal: fields.total,
    ...(unresolvedSlots.length ? { unresolvedSlots } : {}),
    rawText: rawParts.join("\n"),
  };
}
