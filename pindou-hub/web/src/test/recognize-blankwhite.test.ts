import { describe, expect, it } from "vitest";
import { dropDetachedWhiteIslands, isNearWhiteCode } from "../lib/recognize/blankwhite";
import type { GridReading } from "../lib/recognize/types";

// 12x10 的小图：用字符画一张读数。 . = 空格；其余字符见 CODE。
const CODE: Record<string, string> = { "2": "H2", o: "H12", "9": "H19", "8": "H8", "#": "H7", c: "C22" };

function reading(art: string[], bgHex: string | null = "#f4f4f4", extra: Partial<GridReading> = {}): GridReading {
  const rows = art.length, cols = art[0].length;
  const matrix = art.map((r) => [...r].map((ch) => (ch === "." ? null : CODE[ch])));
  const counts: Record<string, number> = {};
  for (const r of matrix) for (const c of r) if (c) counts[c] = (counts[c] ?? 0) + 1;
  const colors = Object.entries(counts).map(([code, count]) => ({ code, count, deltaE: 1, sampleHex: "#ffffff" }));
  return {
    grid: { cols, rows, x0: 0, y0: 0, pitchX: 10, pitchY: 10 },
    matrix, counts, colors, emptyCells: cols * rows - Object.values(counts).reduce((a, b) => a + b, 0),
    backgroundHex: bgHex, backgroundCells: 40, ...extra
  } as unknown as GridReading;
}

// 图案：H7 黑描边里一圈 H2 白描边、里面象牙白身体 H12（与酷酷鱼02 同构）
const FIGURE = [
  "............",
  "..22222222..",
  ".2########2.",
  ".2#oooooo#2.",
  ".2#oooooo#2.",
  ".2#oooooo#2.",
  ".2########2.",
  "..22222222..",
  "............",
  "............"
];

describe("空白处被水印压出来的孤立白格", () => {
  it("近白色号判断", () => {
    expect(["H1", "H2", "H9", "H12", "H19"].every(isNearWhiteCode)).toBe(true);
    expect(isNearWhiteCode("H7")).toBe(false);
    expect(isNearWhiteCode(null)).toBe(false);
  });

  it("孤零零的 H12 / H19 / H8 假豆子变回空格，图案原样保留", () => {
    const art = FIGURE.map((r) => r.split(""));
    art[9][0] = "o"; art[9][8] = "9"; art[9][10] = "8";
    const r = reading(art.map((a) => a.join("")));
    const before = { ...r.counts };
    const dropped = dropDetachedWhiteIslands(r);
    expect(dropped.map((d) => d[2]).sort()).toEqual(["H12", "H19", "H8"]);
    expect(r.counts.H19).toBeUndefined();
    expect(r.counts.H8).toBeUndefined();
    expect(r.counts.H12).toBe(before.H12 - 1);
    expect(r.counts.H2).toBe(before.H2);
    expect(r.matrix[9][0]).toBeNull();
    expect(r.colors.find((c) => c.code === "H19")).toBeUndefined();
    expect(r.emptyCells).toBe(120 - Object.values(r.counts).reduce((a, b) => a + b, 0));
  });

  it("白色描边（H2）和象牙白身体（H12）与图案相连：一格不动", () => {
    const r = reading(FIGURE);
    const before = JSON.stringify(r.counts);
    expect(dropDetachedWhiteIslands(r)).toEqual([]);
    expect(JSON.stringify(r.counts)).toBe(before);
  });

  it("斜角相连也算连着图案（水印压不到的描边角）", () => {
    const art = ["............", "..#.........", "...2........", "............", "............", "............", "............", "............"];
    const r = reading(art);
    expect(dropDetachedWhiteIslands(r)).toEqual([]);
  });

  it("两三格的白色孤岛也清掉，但彩色小豆子岛保留", () => {
    const art = ["............", ".22.........", "............", "......c.....", "............", "..........2.", "..........o.", "............", "............", "............"];
    const r = reading(art);
    const dropped = dropDetachedWhiteIslands(r);
    expect(dropped).toHaveLength(4);
    expect(r.counts.C22).toBe(1);
  });

  it("白豆孤岛里夹了彩色豆子：整体保留", () => {
    const r = reading(["............", ".2c.........", "............"]);
    expect(dropDetachedWhiteIslands(r)).toEqual([]);
  });

  it("太大的块（超过 3 格）不是水印，保留", () => {
    const r = reading(["............", ".2222.......", "............"]);
    expect(dropDetachedWhiteIslands(r)).toEqual([]);
  });

  it("非白底图纸（绿色背景）不受影响", () => {
    const art = FIGURE.map((r) => r.split(""));
    art[9][0] = "2";
    const r = reading(art.map((a) => a.join("")), "#3aa86b");
    expect(dropDetachedWhiteIslands(r)).toEqual([]);
    expect(r.matrix[9][0]).toBe("H2");
  });

  it("背景被判成豆子（整片 H2）或没有去掉背景：不动", () => {
    const art = FIGURE.map((r) => r.split(""));
    art[9][0] = "2";
    const lines = art.map((a) => a.join(""));
    expect(dropDetachedWhiteIslands(reading(lines, "#f4f4f4", { backgroundAssigned: { code: "H2", cells: 40 } }))).toEqual([]);
    expect(dropDetachedWhiteIslands(reading(lines, "#f4f4f4", { backgroundCells: 0 }))).toEqual([]);
    expect(dropDetachedWhiteIslands(reading(lines, null))).toEqual([]);
  });

  it("图例明确写了这个色号的数量、删了就不够：保留；图例数量差得远（OCR 读错）则不算作证", () => {
    const art = FIGURE.map((r) => r.split(""));
    art[9][0] = "o";
    const lines = art.map((a) => a.join(""));
    const r1 = reading(lines);
    expect(dropDetachedWhiteIslands(r1, { legendCounts: { H12: r1.counts.H12 } })).toEqual([]);
    const r2 = reading(lines);
    expect(dropDetachedWhiteIslands(r2, { legendCounts: { H12: r2.counts.H12 - 1 } })).toHaveLength(1);
    const lone = FIGURE.map((r) => r.split(""));
    lone[9][5] = "8";
    const r3 = reading(lone.map((a) => a.join("")));
    expect(dropDetachedWhiteIslands(r3, { legendCounts: { H8: 310 } })).toHaveLength(1);
  });
});
