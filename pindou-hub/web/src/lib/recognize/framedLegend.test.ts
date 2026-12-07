import { describe, it, expect, vi, beforeEach } from "vitest";
import { MARD_PALETTE } from "@engine/palette";
import { ocrWords } from "./ocr";
import { readFramedLegend } from "./framedLegend";
import type { PixelSource } from "./types";

vi.mock("./ocr", () => ({ ocrWords: vi.fn() }));

const W = 400, H = 90, CW = 55, CH = 16;
const CARDS = [[20, 50], [120, 50], [20, 73], [120, 73]]; // [x0, y0]，阅读顺序
const [c0, c1, c2, c3] = MARD_PALETTE.slice(0, 4).map(p => p.code);

/** 白底 + 2 行 x 2 列灰色细边框卡片；卡内左右各一个极黑块，其中一个带白笔画 */
function makeSource(): PixelSource {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const fill = (x: number, y: number, w: number, h: number, v: number) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
      const k = (j * W + i) * 4;
      data[k] = data[k + 1] = data[k + 2] = v;
    }
  };
  CARDS.forEach(([x, y], n) => {
    fill(x, y, CW, 1, 150); fill(x, y + CH - 1, CW, 1, 150); // 顶/底横边
    fill(x, y, 1, CH, 150); fill(x + CW - 1, y, 1, CH, 150); // 竖边
    fill(x + 4, y + 4, 12, 8, 0);                            // 色号字段：极黑块
    fill(x + 30, y + 4, 12, 8, 0);                           // 数量字段：极黑块
    if (n === 0) fill(x + 8, y + 5, 2, 6, 255);              // 白笔画
  });
  return { width: W, height: H, data };
}

/** 合成 OCR 词：按槽（88x31）定位，bbox 为 4 倍放大坐标 */
const word = (slot: number, text: string) => ({
  text, confidence: 95,
  bbox: { x0: (slot * 88 + 8) * 4, x1: (slot * 88 + 40) * 4, y0: 8 * 4, y1: 20 * 4 },
});
const sheet = (texts: (string | null)[]) => ({
  text: texts.filter(Boolean).join(" "),
  words: texts.flatMap((t, i) => (t === null ? [] : [word(i, t)])),
});

const run = (codes: (string | null)[], counts: string[], total = 100) => {
  const mock = vi.mocked(ocrWords);
  mock.mockResolvedValueOnce(sheet(codes)).mockResolvedValueOnce(sheet(counts));
  return readFramedLegend(makeSource(), 45, { colors: 4, total }, new AbortController().signal);
};

describe("readFramedLegend", () => {
  beforeEach(() => { vi.mocked(ocrWords).mockReset().mockResolvedValue(sheet([])); });

  it("按同卡左色号/右数量配对", async () => {
    const r = await run([c0, c1, c2, c3], ["10", "20", "30", "40"]);
    expect(r).not.toBeNull();
    expect(r!.counts).toEqual({ [c0]: 10, [c1]: 20, [c2]: 30, [c3]: 40 });
    expect(r!.items.map(i => i.code)).toEqual([c0, c1, c2, c3]);
    expect(r!.statedTotal).toBe(100);
    expect(r!.verifiedPrint).toBe(true);
  });

  it("交换两个色号后数量跟随卡片槽位而非色号", async () => {
    const r = await run([c1, c0, c2, c3], ["10", "20", "30", "40"]);
    expect(r!.counts).toEqual({ [c1]: 10, [c0]: 20, [c2]: 30, [c3]: 40 });
    expect(r!.counts[c0]).not.toBe(10);
  });

  it("保留漏读色号的位置与数量，已读色号和数量仍逐卡配对", async () => {
    const r = await run([c0, c1, null, c3], ["10", "20", "30", "40"]);
    expect(r?.verifiedPrint).toBe(false);
    expect(r?.unresolvedSlots).toEqual([{ position: 3, count: 30 }]);
    expect(r?.counts).toEqual({ [c0]: 10, [c1]: 20, [c3]: 40 });
  });

  it("缺数量时不会用标题总数反推", async () => {
    expect(await run([c0, c1, c2, c3], ["10", "20", "", "40"])).toBeNull();
  });

  it("重复色号 → null", async () => {
    expect(await run([c0, c0, c2, c3], ["10", "20", "30", "40"])).toBeNull();
  });

  it("数量之和与标题合计冲突 → null", async () => {
    expect(await run([c0, c1, c2, c3], ["10", "20", "30", "40"], 101)).toBeNull();
  });

  it("标题色数与检测到的卡片数不符 → null", async () => {
    const mock = vi.mocked(ocrWords);
    const r = await readFramedLegend(makeSource(), 45, { colors: 5, total: 100 }, new AbortController().signal);
    expect(r).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });
});
