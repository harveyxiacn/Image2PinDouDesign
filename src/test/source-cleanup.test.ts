import { describe, expect, it } from "vitest";
import { applyCleanupStrokes, buildCleanupMask, type CleanupStroke } from "../domain/sourceCleanup";
import type { PixelSource } from "../domain/types";

function solid(width: number, height: number, rgb: [number, number, number], alpha = 255): PixelSource {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data.set([rgb[0], rgb[1], rgb[2], alpha], i * 4);
  }
  return { width, height, data };
}

function paint(source: PixelSource, x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]): void {
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      source.data.set([rgb[0], rgb[1], rgb[2], 255], (y * source.width + x) * 4);
    }
  }
}

function pixel(source: PixelSource, x: number, y: number): number[] {
  const offset = (y * source.width + x) * 4;
  return [...source.data.slice(offset, offset + 4)];
}

const BLUE: [number, number, number] = [40, 90, 200];
const RED: [number, number, number] = [220, 30, 30];

describe("source cleanup", () => {
  it("replaces a red watermark on a blue field with surrounding blue", () => {
    const source = solid(24, 24, BLUE);
    paint(source, 8, 8, 15, 11, RED);
    const stroke: CleanupStroke = { points: [{ x: 6, y: 10 }, { x: 18, y: 10 }], radius: 4 };

    const result = applyCleanupStrokes(source, [stroke]);
    const center = pixel(result, 12, 10);
    expect(center[0]).toBeLessThan(90);
    expect(center[2]).toBeGreaterThan(150);
    expect(center[3]).toBe(255);
    // 远离轨迹的角落保持原样
    expect(pixel(result, 0, 0)).toEqual([...BLUE, 255]);
    // 原对象不被修改
    expect(pixel(source, 12, 10)).toEqual([...RED, 255]);
  });

  it("only masks pixels within the brush radius", () => {
    const source = solid(20, 20, BLUE);
    const mask = buildCleanupMask(source, [{ points: [{ x: 10, y: 10 }], radius: 4 }]);
    expect(mask[10 * 20 + 10]).toBe(1);
    expect(mask[10 * 20 + 13]).toBe(1);
    expect(mask[10 * 20 + 14]).toBe(0);
    expect(mask[10 * 20 + 5]).toBe(0);
  });

  it("unions multiple strokes", () => {
    const source = solid(16, 16, BLUE);
    const mask = buildCleanupMask(source, [
      { points: [{ x: 3, y: 3 }], radius: 1 },
      { points: [{ x: 12, y: 12 }], radius: 1 }
    ]);
    expect(mask[3 * 16 + 3]).toBe(1);
    expect(mask[12 * 16 + 12]).toBe(1);
    expect(mask[8 * 16 + 8]).toBe(0);
  });

  it("returns the same object when no pixels are covered", () => {
    const source = solid(10, 10, BLUE);
    const empty = applyCleanupStrokes(source, []);
    expect(empty).toBe(source);
    // 轨迹落在图片外（半径也够不到）时同样不产生修改
    const outside = applyCleanupStrokes(source, [{ points: [{ x: -20, y: -20 }], radius: 2 }]);
    expect(outside).toBe(source);
  });

  it("keeps transparent surroundings transparent", () => {
    const source = solid(16, 16, [0, 0, 0], 0);
    paint(source, 6, 6, 9, 9, RED);
    const result = applyCleanupStrokes(source, [{ points: [{ x: 4, y: 8 }, { x: 12, y: 8 }], radius: 3 }]);
    const center = pixel(result, 8, 8);
    expect(center[3]).toBe(0);
  });

  it("fills a larger region from its edges", () => {
    const source = solid(40, 40, BLUE);
    paint(source, 10, 10, 29, 29, RED);
    const result = applyCleanupStrokes(source, [{ points: [{ x: 8, y: 20 }, { x: 32, y: 20 }], radius: 12 }]);
    for (const [x, y] of [[12, 12], [20, 20], [27, 27]] as const) {
      const value = pixel(result, x, y);
      expect(value[0]).toBeLessThan(120);
      expect(value[2]).toBeGreaterThan(120);
    }
  });
});
