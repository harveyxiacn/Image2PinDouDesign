import { describe, expect, it } from "vitest";
import { refineMask, refineMaskWithStats } from "../domain/mask";
import type { PixelSource } from "../domain/types";

function blank(width: number, height: number): PixelSource {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}
function put(source: PixelSource, x: number, y: number, alpha = 255, rgb: [number, number, number] = [200, 120, 60]) {
  source.data.set([...rgb, alpha], (y * source.width + x) * 4);
}
function rect(source: PixelSource, x0: number, y0: number, w: number, h: number, alpha = 255) {
  for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) put(source, x, y, alpha);
}
const alphaAt = (source: PixelSource, x: number, y: number) => source.data[(y * source.width + x) * 4 + 3];

describe("refineMask", () => {
  it("removes isolated specks and thin scribbles but keeps the subject", () => {
    const source = blank(100, 100);
    rect(source, 30, 30, 40, 40);
    put(source, 5, 5);
    put(source, 90, 12);
    for (let x = 10; x < 24; x += 1) put(source, x, 90); // 1px 细线
    const out = refineMask(source);
    expect(alphaAt(out, 5, 5)).toBe(0);
    expect(alphaAt(out, 90, 12)).toBe(0);
    expect(alphaAt(out, 15, 90)).toBe(0);
    expect(alphaAt(out, 50, 50)).toBe(255);
  });

  it("drops a small far island but keeps a similar-size piece next to the subject and a big second subject", () => {
    const source = blank(200, 120);
    rect(source, 20, 20, 60, 80); // 主体 4800
    rect(source, 170, 90, 12, 12); // 144 ≈ 3%：远
    rect(source, 82, 40, 12, 12); // 144：紧贴（身体附件）
    rect(source, 100, 20, 55, 80); // 第二个同级主体
    const out = refineMask(source);
    expect(alphaAt(out, 175, 95)).toBe(0);
    expect(alphaAt(out, 86, 45)).toBe(255);
    expect(alphaAt(out, 130, 60)).toBe(255);
  });

  it("fills tiny enclosed holes with the surrounding colour but keeps real openings", () => {
    const source = blank(100, 100);
    rect(source, 20, 20, 60, 60);
    for (const [x, y] of [[40, 40], [41, 40], [40, 41]]) source.data.set([0, 0, 0, 0], (y * 100 + x) * 4);
    rect(source, 60, 60, 12, 12, 0); // 大洞（>阈值）保留
    const stats = refineMaskWithStats(source);
    expect(stats.filledPixels).toBe(3);
    expect(alphaAt(stats.source, 40, 40)).toBe(255);
    expect(Array.from(stats.source.data.subarray((40 * 100 + 40) * 4, (40 * 100 + 40) * 4 + 3))).toEqual([200, 120, 60]);
    expect(alphaAt(stats.source, 65, 65)).toBe(0);
  });

  it("does not fill the background that touches the canvas edge", () => {
    const source = blank(40, 40);
    rect(source, 0, 0, 40, 40);
    source.data.set([0, 0, 0, 0], 0); // 角上一个透明像素
    expect(alphaAt(refineMask(source), 0, 0)).toBe(0);
  });

  it("leaves soft edge alpha untouched", () => {
    const source = blank(80, 80);
    rect(source, 20, 20, 40, 40);
    for (let i = 20; i < 60; i += 1) {
      put(source, i, 19, 90);
      put(source, i, 60, 40);
      put(source, 19, i, 130);
    }
    const out = refineMask(source);
    expect(alphaAt(out, 30, 19)).toBe(90);
    expect(alphaAt(out, 30, 60)).toBe(40);
    expect(alphaAt(out, 19, 30)).toBe(130);
    expect(out.data).toEqual(source.data);
  });

  it("returns the same source when there is nothing to do or nothing present", () => {
    const empty = blank(10, 10);
    expect(refineMask(empty)).toBe(empty);
    const clean = blank(30, 30);
    rect(clean, 5, 5, 20, 20);
    expect(refineMask(clean)).toBe(clean);
  });
});
