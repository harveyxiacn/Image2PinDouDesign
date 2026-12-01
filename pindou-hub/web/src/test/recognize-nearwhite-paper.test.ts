import { describe, expect, it } from "vitest";
import { cellPaperRgb, refineNearByPaper } from "../lib/recognize/glyph";
import type { GridReading } from "../lib/recognize/types";

// 合成近白图：每格 12×12 像素，纸色 + 中央一小块深色“字”（中位数仍是纸色）。纸色整体偏暗 shift（模拟 JPEG / 导出偏色）。
const PITCH = 12;
const NOMINAL: Record<string, [number, number, number]> = { H2: [254, 255, 255], H9: [237, 237, 237], H12: [255, 245, 237], H19: [246, 239, 226] };

function makeChart(art: string[], names: Record<string, string>, shift = -5, clusterCode = "H2") {
  const cols = art[0].length, rows = art.length;
  const width = cols * PITCH, height = rows * PITCH;
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) * 4 - 2; };
  const cells: number[] = [];
  art.forEach((row, cy) => [...row].forEach((ch, cx) => {
    const code = names[ch];
    const nm = NOMINAL[code];
    cells.push(cy * cols + cx);
    for (let y = 0; y < PITCH; y += 1) for (let x = 0; x < PITCH; x += 1) {
      const o = ((cy * PITCH + y) * width + cx * PITCH + x) * 4;
      const ink = x >= 4 && x <= 7 && y >= 4 && y <= 7;
      for (let k = 0; k < 3; k += 1) data[o + k] = ink ? 60 : Math.max(0, Math.min(255, Math.round(nm[k] + shift + rnd())));
      data[o + 3] = 255;
    }
  }));
  const reading = {
    grid: { cols, rows, x0: 0, y0: 0, pitchX: PITCH, pitchY: PITCH },
    matrix: [], counts: {}, colors: [], emptyCells: 0, backgroundHex: null,
    cellInk: new Uint8Array(cols * rows).fill(1),
    cellCluster: new Int32Array(cols * rows).fill(0),
    clusters: [{ id: 0, count: cells.length, rgb: { r: 245, g: 245, b: 245 }, colorCode: clusterCode, code: clusterCode, empty: false, inkCells: cells.length, cells }]
  } as unknown as GridReading;
  return { hi: { width, height, data }, grid: { x0: 0, y0: 0, pitchX: PITCH, pitchY: PITCH, cols }, reading, cols };
}
const idx = (art: string[], ch: string) => art.flatMap((r, y) => [...r].map((c, x) => (c === ch ? y * r.length + x : -1))).filter((i) => i >= 0);

const LEGEND_OK = ["H2", "H12", "H19", "H9", "H7"];
// 6 行 × 20 列：a = H2（白）、g = H9（浅灰）、o = H12（象牙）
const ART = [
  "aaaaaaaaaaaaaaaaaaaa",
  "aaaaaaaaaaaaaaaaaaaa",
  "aaaaaaggggggggggaaaa",
  "ooooooggggggggggoooo",
  "oooooooooooooooooooo",
  "oooooooooooooooooooo"
];
const NAMES = { a: "H2", g: "H9", o: "H12" };

describe("近白色号：格子纸色", () => {
  it("cellPaperRgb 取中位数：字（细笔画）不影响纸色", () => {
    const { hi, grid } = makeChart(["a"], { a: "H2" }, 0);
    const p = cellPaperRgb(hi, 1, grid, 0)!;
    expect(Math.abs(p.r - 254)).toBeLessThanOrEqual(3);
    expect(Math.abs(p.b - 255)).toBeLessThanOrEqual(3);
  });

  it("图例把浅灰 H9 读成了 H8：簇里的灰格按底色改名 H9，白 / 象牙白保持", () => {
    const { hi, grid, reading } = makeChart(ART, NAMES);
    const out: Record<number, string> = {};
    // glyph 阶段把所有两字格都叫 H2、三字格叫 H12（H2 与 H9 字形都是两个字，分不开）
    for (const i of idx(ART, "a").concat(idx(ART, "g"))) out[i] = "H2";
    for (const i of idx(ART, "o")) out[i] = "H12";
    const legendWrong = ["H2", "H12", "H19", "H8", "H7"];
    const info = refineNearByPaper(hi, 1, grid, reading, out, { allowed: legendWrong });
    for (const i of idx(ART, "g")) expect(out[i]).toBe("H9");
    for (const i of idx(ART, "a")) expect(out[i]).toBe("H2");
    for (const i of idx(ART, "o")) expect(out[i]).toBe("H12");
    expect(info.found).toEqual({ H9: idx(ART, "g").length });
  });

  it("反例：两种真正不同的白（H2 / H12）各自已叫对，一格也不改", () => {
    const art = ART.map((r) => r.replaceAll("g", "a"));
    const { hi, grid, reading } = makeChart(art, NAMES);
    const out: Record<number, string> = {};
    for (const i of idx(art, "a")) out[i] = "H2";
    for (const i of idx(art, "o")) out[i] = "H12";
    const before = { ...out };
    const info = refineNearByPaper(hi, 1, grid, reading, out, { allowed: LEGEND_OK });
    expect(out).toEqual(before);
    expect(info.changed).toBe(0);
  });

  it("反例：图例本来就对（H9 在图例里），字形 / 簇叫的 H9 不会被推翻", () => {
    const { hi, grid, reading } = makeChart(ART, NAMES);
    const out: Record<number, string> = {};
    for (const i of idx(ART, "a")) out[i] = "H2";
    for (const i of idx(ART, "g")) out[i] = "H9";
    for (const i of idx(ART, "o")) out[i] = "H12";
    const before = { ...out };
    refineNearByPaper(hi, 1, grid, reading, out, { allowed: LEGEND_OK });
    expect(out).toEqual(before);
  });

  it("纠正：图例里有 H9，但格子被误叫成 H2，按底色改回 H9", () => {
    const { hi, grid, reading } = makeChart(ART, NAMES);
    const out: Record<number, string> = {};
    for (const i of idx(ART, "a").concat(idx(ART, "g"))) out[i] = "H2";
    for (const i of idx(ART, "o")) out[i] = "H12";
    const info = refineNearByPaper(hi, 1, grid, reading, out, { allowed: LEGEND_OK });
    for (const i of idx(ART, "g")) expect(out[i]).toBe("H9");
    expect(info.found).toEqual({});
    expect(info.changed).toBe(idx(ART, "g").length);
  });

  it("反例：零星几格偏灰（水印 / 阴影）不凭空造出图例里没有的色号", () => {
    const art = ART.map((r) => r.replaceAll("g", "a"));
    const arr = art.map((r) => r.split(""));
    for (const [y, x] of [[0, 0], [0, 1], [1, 5], [1, 6], [2, 15]]) arr[y][x] = "g";
    const a2 = arr.map((r) => r.join(""));
    const { hi, grid, reading } = makeChart(a2, NAMES);
    const out: Record<number, string> = {};
    for (const i of idx(a2, "a").concat(idx(a2, "g"))) out[i] = "H2";
    for (const i of idx(a2, "o")) out[i] = "H12";
    const info = refineNearByPaper(hi, 1, grid, reading, out, { allowed: ["H2", "H12", "H19", "H8", "H7"] });
    expect(Object.values(out).includes("H9")).toBe(false);
    expect(info.found).toEqual({});
  });

  it("反例：图例里的近白色号格子里都有（没有“图例读错”的迹象），灰格不另造色号", () => {
    const { hi, grid, reading } = makeChart(ART, NAMES);
    const out: Record<number, string> = {};
    for (const i of idx(ART, "a").concat(idx(ART, "g"))) out[i] = "H2";
    for (const i of idx(ART, "o")) out[i] = "H12";
    const info = refineNearByPaper(hi, 1, grid, reading, out, { allowed: ["H2", "H12", "H7"] });
    expect(Object.values(out).includes("H9")).toBe(false);
    expect(info.found).toEqual({});
  });

  it("反例：H12 与 H19 颜色太近，H12 格不会被来回改成 H19", () => {
    const art = ART.map((r) => r.replaceAll("g", "a"));
    const { hi, grid, reading } = makeChart(art, NAMES);
    const out: Record<number, string> = {};
    for (const i of idx(art, "a")) out[i] = "H2";
    for (const i of idx(art, "o")) out[i] = "H12";
    refineNearByPaper(hi, 1, grid, reading, out, { allowed: LEGEND_OK });
    expect(Object.values(out).filter((c) => c === "H19").length).toBe(0);
  });

  it("近白有字格太少（< 24）：什么都不做", () => {
    const { hi, grid, reading } = makeChart(["aaaaaaggggggaaaaaa"], NAMES);
    const out: Record<number, string> = {};
    const info = refineNearByPaper(hi, 1, grid, reading, out, { allowed: LEGEND_OK });
    expect(info.changed).toBe(0);
    expect(out).toEqual({});
  });
});
