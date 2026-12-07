import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { reviewCellGlyphs } from "./cellGlyphReview";
import { applyCellReview } from "./applyCellReview";
import { analyzePattern } from "./assistant";
import { setOcrBackend, terminateOcr } from "./ocr";
import { createNodeOcrBackend, downscaleArea } from "../../test/fixtures";
import type { GridReading, LegendReading, PixelSource } from "./types";

const jpeg = createRequire(import.meta.url)("jpeg-js") as { decode: (bytes: Uint8Array, options: object) => { width: number; height: number; data: Uint8Array } };

/**
 * 合成图纸：四个色号各印一个互不相关的字形；其中 Q 的 3 格被水印压色后落在 P 与 Q 之间并被读成 P，
 * 纸面上有 3 个水印碎片被读成 S（近白色号）。每个有色格只靠自己的像素（字形 + 底色）判断，不看总数。
 */
const PITCH = 20, COLS = 20, ROWS = 8;
const COLOR: Record<string, [number, number, number]> = { P: [250, 226, 108], Q: [250, 196, 36], R: [218, 80, 73], S: [240, 240, 240] };
const PAPER: [number, number, number] = [204, 221, 255];
const INK: [number, number, number] = [60, 40, 30];
const GLYPH: Record<string, (u: number, v: number) => boolean> = {
  P: (u) => u === 1 || u === 2 || u === 5 || u === 6,
  Q: (_u, v) => v === 1 || v === 2 || v === 5 || v === 6,
  R: (u, v) => Math.abs(u - v) <= 1,
  S: (u, v) => u === 0 || u === 7 || v === 0 || v === 7,
  T: (u, v) => (u * 3 + v * 5) % 7 === 0 // 水印碎片：与任何色号的字形都不相关
};

function chart() {
  const truth: Array<Array<string | null>> = Array.from({ length: ROWS }, () => Array<string | null>(COLS).fill(null));
  for (let x = 0; x < 10; x++) { truth[0][x] = "P"; truth[0][10 + x] = "Q"; truth[1][x] = "R"; truth[1][10 + x] = "S"; truth[3][x] = "S"; }
  for (let x = 0; x < COLS; x++) truth[2][x] = "S";
  const width = COLS * PITCH, height = ROWS * PITCH;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const strays: Array<[number, number]> = [[5, 3], [5, 4], [7, 15]];
  const mislabelled: Array<[number, number]> = [[0, 10], [0, 11], [0, 12]];
  const paint = (y: number, x: number, glyph: string | null, base: [number, number, number]) => {
    for (let j = 0; j < PITCH; j++) for (let i = 0; i < PITCH; i++) {
      const u = i - 6, v = j - 6;
      const ink = glyph !== null && u >= 0 && u < 8 && v >= 0 && v < 8 && GLYPH[glyph](u, v);
      data.set([...(ink ? INK : base), 255], ((y * PITCH + j) * width + x * PITCH + i) * 4);
    }
  };
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
    const code = truth[y][x];
    if (mislabelled.some(([a, b]) => a === y && b === x)) paint(y, x, "Q", [246, 212, 80]); // 水印压色：夹在 P 与 Q 之间
    else if (strays.some(([a, b]) => a === y && b === x)) paint(y, x, "T", [225, 232, 245]);
    else paint(y, x, code, code ? COLOR[code] : PAPER);
  }
  const matrix = truth.map(row => [...row]);
  for (const [y, x] of mislabelled) matrix[y][x] = "P";
  for (const [y, x] of strays) matrix[y][x] = "S";
  const count = (m: typeof truth) => { const o: Record<string, number> = {}; for (const r of m) for (const c of r) if (c) o[c] = (o[c] ?? 0) + 1; return o; };
  const totals = count(truth);
  const source: PixelSource = { width, height, data };
  const reading: GridReading = {
    grid: { x0: 0, y0: 0, cols: COLS, rows: ROWS, pitchX: PITCH, pitchY: PITCH, score: 1 },
    matrix, counts: count(matrix), colors: [], emptyCells: 0, backgroundHex: "#ccddff", inkChart: true
  };
  const legend: LegendReading = { items: [], counts: totals, rawText: "", statedTotal: 70, verifiedPrint: true };
  return { source, reading, legend, totals, truth, count };
}

describe("reviewCellGlyphs (synthetic)", () => {
  it("fixes a watermark-shifted colour by its printed glyph and removes watermark fragments on blank paper", () => {
    const { source, reading, legend, totals, truth } = chart();
    expect(reading.counts).toEqual({ P: 13, Q: 7, R: 10, S: 43 });
    const review = reviewCellGlyphs(source, reading, legend, totals);
    expect(review).toEqual({ matrix: truth, changed: 6 });
    expect(reading.matrix[0][10]).toBe("P"); // 纯函数：不改 reading，由 applyCellReview 决定是否采纳
    expect(applyCellReview(source, reading, totals, review)).toBe(6);
    expect(reading.counts).toEqual(totals);
  });

  it("does not move a cell that has no glyph evidence just because the printed totals ask for it", () => {
    const { source, reading, legend } = chart();
    reading.matrix = reading.matrix.map(row => [...row]);
    reading.matrix[0][10] = "Q"; reading.matrix[0][11] = "Q"; reading.matrix[0][12] = "Q";
    for (const [y, x] of [[5, 3], [5, 4], [7, 15]]) reading.matrix[y][x] = null;
    // 抹掉 (0,5) 这个 P 格的字形：只剩底色，没有任何字形证据，印刷用量希望 P 少一个也不能据此改动
    for (let j = 0; j < PITCH; j++) for (let i = 0; i < PITCH; i++) {
      const o = (j * source.width + 5 * PITCH + i) * 4;
      source.data.set([...COLOR.P, 255], o);
    }
    reading.counts = { P: 10, Q: 10, R: 10, S: 40 };
    const totals = { P: 9, Q: 11, R: 10, S: 40 };
    expect(reviewCellGlyphs(source, reading, { ...legend, counts: totals }, totals)).toBeNull();
  });

  it("skips a matrix that already agrees with the printed totals", () => {
    const { source, reading, legend, totals, truth } = chart();
    expect(reviewCellGlyphs(source, { ...reading, matrix: truth, counts: totals }, legend, totals)).toBeNull();
  });

  it("does nothing on an unverified, defective or inconsistent legend", () => {
    const { source, reading, legend, totals } = chart();
    expect(reviewCellGlyphs(source, reading, { ...legend, verifiedPrint: false }, totals)).toBeNull();
    expect(reviewCellGlyphs(source, reading, { ...legend, verifiedPrint: undefined }, totals)).toBeNull();
    expect(reviewCellGlyphs(source, reading, { ...legend, unresolvedSlots: [{ position: 3, count: 13 }] }, totals)).toBeNull();
    expect(reviewCellGlyphs(source, reading, { ...legend, palette: [{ code: "P", rgb: { r: 0, g: 0, b: 0 }, count: null }] }, totals)).toBeNull();
    expect(reviewCellGlyphs(source, reading, { ...legend, statedTotal: 99 }, totals)).toBeNull();
    expect(reviewCellGlyphs(source, reading, legend, { ...totals, P: totals.P + 1 })).toBeNull();
  });

  it("rejects the review when it would move a colour further from the printed total", () => {
    const { source, reading, legend } = chart();
    const wrong = { P: 13, Q: 7, R: 10, S: 43 }; // 印刷用量恰好等于读错的结果：复核只会让它更偏
    const review = reviewCellGlyphs(source, reading, { ...legend, counts: wrong }, wrong);
    expect(applyCellReview(source, reading, wrong, review)).toBe(0);
  });
});

// 真图回归（原图不进仓库，缺失时跳过）：逐格数出的用量必须与页脚印刷用量逐色一致。
const dir = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../../拼豆图/小红书12月");
const REAL = ["吉伊招财猫", "小八招财猫", "羊福字"];
describe("printed-footer charts with watermark / logo overlays", () => {
  afterAll(async () => { await terminateOcr?.(); });
  for (const name of REAL) {
    const file = resolve(dir, `${name}.jpg`);
    it.skipIf(!existsSync(file))(`${name}: grid counts equal the printed footer colour by colour`, async () => {
      process.env.PH_OCR_SCALE ??= "auto";
      setOcrBackend(createNodeOcrBackend());
      const j = jpeg.decode(readFileSync(file), { useTArray: true, formatAsRGBA: true });
      const full: PixelSource = { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.length) };
      const src = Math.max(full.width, full.height) > 2400 ? downscaleArea(full, 2400) : full;
      const res = await analyzePattern(src, { ocr: true, enhance: "auto", dropWhiteRing: true, ocrSource: src === full ? undefined : full });
      expect(res.legend?.counts).toBeTruthy();
      expect(res.grid?.counts).toEqual(res.legend!.counts);
    }, 120_000);
  }
});
