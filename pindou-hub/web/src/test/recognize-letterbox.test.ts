import { describe, expect, it } from "vitest";
import { buildChart } from "./fixtures";
import { letterboxRows, readGrid } from "../lib/recognize/grid";
import type { PixelSource } from "@engine/types";

/** 把图纸放进上下各 barH 行纯黑的“手机截图信箱”里。 */
function withBars(src: PixelSource, barH: number): PixelSource {
  const out = new Uint8ClampedArray(src.width * (src.height + 2 * barH) * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  out.set(src.data, barH * src.width * 4);
  for (let i = 0; i < out.length; i += 4) if (i < barH * src.width * 4 || i >= (barH + src.height) * src.width * 4) { out[i] = 24; out[i + 1] = 24; out[i + 2] = 27; }
  return { width: src.width, height: src.height + 2 * barH, data: out };
}

describe("letterbox bars must not become the page background", () => {
  const chart = buildChart({ cols: 20, rows: 20, pitch: 12, lineWidth: 1, emptyFrac: 0.3, seed: 3 });
  const barH = 600; // 条带远多于纸面，像 1279×2781 的截图
  const boxed = withBars(chart.src, barH);

  it("finds the bars", () => {
    expect(letterboxRows(boxed)).toEqual([barH, barH + chart.src.height]);
    expect(letterboxRows(chart.src)).toEqual([0, chart.src.height]);
  });

  it("estimates a light page background, same as without bars", () => {
    const grid = { x0: chart.x0, y0: chart.y0 + barH, pitchX: 12, pitchY: 12, cols: 20, rows: 20, score: 1 };
    const plain = readGrid(chart.src, { ...grid, y0: chart.y0 }, {});
    const read = readGrid(boxed, grid, {});
    expect(plain.backgroundHex).not.toBeNull();
    expect(read.backgroundHex).toBe(plain.backgroundHex);
    expect(read.counts).toEqual(plain.counts);
  });

  it("still reads a genuinely dark page margin as the background", () => {
    const dark = new Uint8ClampedArray(chart.src.data);
    for (let i = 0; i < dark.length; i += 4) {
      const y = Math.floor(i / 4 / chart.src.width), x = (i / 4) % chart.src.width;
      const inside = x >= chart.x0 && x < chart.x0 + chart.gridWidth && y >= chart.y0 && y < chart.y0 + chart.gridHeight;
      if (!inside) { dark[i] = 20 + (x % 5); dark[i + 1] = 20; dark[i + 2] = 22 + (y % 7); }
    }
    const grid = { x0: chart.x0, y0: chart.y0, pitchX: 12, pitchY: 12, cols: 20, rows: 20, score: 1 };
    const read = readGrid({ width: chart.src.width, height: chart.src.height, data: dark }, grid, {});
    const hex = read.backgroundHex ?? "#ffffff";
    expect(parseInt(hex.slice(1, 3), 16)).toBeLessThan(60);
  });
});
