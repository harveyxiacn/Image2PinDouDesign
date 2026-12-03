import { describe, expect, it } from "vitest";
import { ciede2000 } from "../domain/color";
import { MARD_PALETTE } from "../domain/palette";
import {
  analyzePatternHealth,
  applyPatternHealthFixes,
  countMatrix,
  type PatternHealthOptions
} from "../domain/patternHealth";
import type { BeadMatrix, PaletteColor } from "../domain/types";

const byCode = new Map(MARD_PALETTE.map((color) => [color.code, color]));

function pairWithin(maxDelta: number): [PaletteColor, PaletteColor] {
  for (let i = 0; i < MARD_PALETTE.length; i += 1) {
    for (let j = i + 1; j < MARD_PALETTE.length; j += 1) {
      if (ciede2000(MARD_PALETTE[i].lab, MARD_PALETTE[j].lab) <= maxDelta) {
        return [MARD_PALETTE[i], MARD_PALETTE[j]];
      }
    }
  }
  throw new Error(`没有找到色差 ≤ ${maxDelta} 的色号对`);
}

/** 找与 base 色差落在 [min, max] 的另一个色号，用来构造“不算重色、但孤豆可合并”的场景。 */
function codeNear(base: PaletteColor, min: number, max: number): string {
  for (const color of MARD_PALETTE) {
    if (color.code === base.code) continue;
    const delta = ciede2000(base.lab, color.lab);
    if (delta >= min && delta <= max) return color.code;
  }
  throw new Error(`没有找到与 ${base.code} 色差 ${min}–${max} 的色号`);
}

const BASE_A = "A4";
const BASE = byCode.get(BASE_A)!;

function blank(width = 12, height = 12, code: string | null = BASE_A): BeadMatrix {
  return Array.from({ length: height }, () => Array<string | null>(width).fill(code));
}

function options(overrides: PatternHealthOptions = {}): PatternHealthOptions {
  return { nearDuplicateDeltaE: 4, rareMaxCount: 3, rareMergeDeltaE: 24, isolatedMaxDeltaE: 20, ...overrides };
}

describe("pattern health", () => {
  it("finds near-duplicate colours and a rare colour that can be merged", () => {
    const [keep, merge] = pairWithin(3);
    const matrix = blank();
    matrix[1][1] = merge.code;
    matrix[1][2] = merge.code;
    matrix[10][10] = merge.code;
    for (let x = 0; x < 4; x += 1) matrix[11][x] = keep.code;

    const health = analyzePatternHealth(matrix, MARD_PALETTE, options());
    expect(health.totalBeads).toBe(144);
    expect(health.nearDuplicatePairs.length).toBeGreaterThan(0);
    expect(health.nearDuplicatePairs[0].merge).toBeTruthy();
    expect(health.score).toBeLessThan(100);
    expect(health.issues.some((issue) => issue.kind === "near-duplicate")).toBe(true);
  });

  it("detects a rare colour with a close common colour", () => {
    const rareCode = codeNear(BASE, 5, 20);
    const matrix = blank();
    matrix[3][3] = rareCode;
    matrix[3][4] = rareCode;

    const health = analyzePatternHealth(matrix, MARD_PALETTE, options());
    const rare = health.rareColors.find((row) => row.code === rareCode);
    expect(rare).toBeTruthy();
    expect(rare!.nearest).toBe(BASE_A);
    expect(health.issues.some((issue) => issue.kind === "rare-color")).toBe(true);
  });

  it("counts isolated beads that are nearly identical to their neighbours", () => {
    const nearCode = codeNear(BASE, 5, 20);
    const matrix = blank();
    matrix[5][5] = nearCode;

    const health = analyzePatternHealth(matrix, MARD_PALETTE, options());
    expect(health.isolatedCells).toBe(1);
    const issue = health.issues.find((item) => item.kind === "isolated");
    expect(issue?.cells).toBe(1);
    expect(issue?.codes).toContain(nearCode);
  });

  it("applies all fixes without changing the total bead count", () => {
    const [keep, merge] = pairWithin(3);
    const nearCode = codeNear(keep, 5, 20);
    const matrix = Array.from({ length: 12 }, () => Array<string | null>(12).fill(keep.code));
    for (let x = 0; x < 6; x += 1) matrix[0][x] = merge.code;
    matrix[4][4] = nearCode;
    matrix[7][7] = nearCode;

    const health = analyzePatternHealth(matrix, MARD_PALETTE, options());
    expect(health.issues.length).toBeGreaterThan(0);
    const result = applyPatternHealthFixes(matrix, MARD_PALETTE, health, undefined, options());
    expect(result.changedCells).toBeGreaterThan(0);
    expect(result.matrix).not.toBe(matrix);

    const before = [...countMatrix(matrix).values()].reduce((sum, count) => sum + count, 0);
    const after = [...countMatrix(result.matrix).values()].reduce((sum, count) => sum + count, 0);
    expect(after).toBe(before);

    const afterHealth = analyzePatternHealth(result.matrix, MARD_PALETTE, options());
    expect(afterHealth.nearDuplicatePairs.length).toBe(0);
    expect(afterHealth.rareColors.length).toBe(0);
    expect(afterHealth.isolatedCells).toBe(0);
    expect(afterHealth.score).toBe(100);
    // 保留色仍在，被合并的颜色不再出现。
    expect(result.matrix.flat()).toContain(keep.code);
  });

  it("returns the same matrix when there is nothing to fix", () => {
    const matrix = blank(6, 6);
    const health = analyzePatternHealth(matrix, MARD_PALETTE, options());
    expect(health.issues).toEqual([]);
    expect(health.score).toBe(100);
    const result = applyPatternHealthFixes(matrix, MARD_PALETTE, health, undefined, options());
    expect(result.matrix).toBe(matrix);
    expect(result.changedCells).toBe(0);
  });

  it("handles an empty matrix", () => {
    const health = analyzePatternHealth([], MARD_PALETTE, options());
    expect(health.totalBeads).toBe(0);
    expect(health.colorCount).toBe(0);
    expect(health.score).toBe(100);
    expect(health.issues).toEqual([]);
  });

  it("only applies the requested fixes", () => {
    const rareCode = codeNear(BASE, 5, 20);
    const matrix = blank();
    matrix[2][2] = rareCode;
    matrix[2][3] = rareCode;

    const health = analyzePatternHealth(matrix, MARD_PALETTE, options());
    const result = applyPatternHealthFixes(matrix, MARD_PALETTE, health, ["rare-color"], options());
    expect(result.mergedRareColors).toBeGreaterThan(0);
    expect(result.cleanedIsolated).toBe(0);
    expect(result.matrix.flat()).not.toContain(rareCode);
    expect(result.matrix.flat()).toContain(BASE_A);
  });

  it("keeps near-duplicate pairs disjoint even when a colour could join two pairs", () => {
    const synthetic = (code: string, b: number): PaletteColor => ({
      code, nameZh: code, hex: "#000000", id: code, brand: "test",
      rgb: { r: 0, g: 0, b: 0 }, lab: { l: 50, a: 0, b }, isAvailable: true, sortOrder: 0
    });
    const palette = [synthetic("X1", 0), synthetic("X2", 0.1), synthetic("X3", 0.2)];
    const matrix: BeadMatrix = [
      [...Array<string | null>(10).fill("X1"), ...Array<string | null>(20).fill("X3")],
      [...Array<string | null>(5).fill("X2"), ...Array<string | null>(25).fill("X1")]
    ];
    const health = analyzePatternHealth(matrix, palette, options());
    expect(health.nearDuplicatePairs.length).toBeGreaterThan(0);
    const codes = health.nearDuplicatePairs.flatMap((pair) => [pair.keep, pair.merge]);
    expect(new Set(codes).size).toBe(codes.length);
    const result = applyPatternHealthFixes(matrix, palette, health, ["near-duplicate"], options());
    // 每个被合并的色号都应该直接并到最终的保留色，而不是停在链的中间。
    expect(result.mergedPairs).toBe(1);
    const remaining = new Set(result.matrix.flat());
    for (const pair of health.nearDuplicatePairs) {
      expect(remaining.has(pair.merge)).toBe(false);
    }
  });
});
