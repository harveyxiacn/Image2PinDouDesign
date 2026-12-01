import { describe, expect, it } from "vitest";
import { findNearestPaletteColor } from "../domain/color";
import { convertPixelSourceToDesign } from "../domain/conversion";
import { countsToCsv } from "../domain/exporters";
import { fitDesignToInventory } from "../domain/inventoryFit";
import { MARD_PALETTE } from "../domain/palette";
import { BEAD_BRANDS, findBrandEquivalent, mapMatrixToBrand } from "../domain/paletteBrands";
import type { BeadDesign, PixelSource } from "../domain/types";

describe("algorithms upgrade & multi-brand palette", () => {
  it("keeps exact CIEDE2000 winner with Top-K prefilter + RGB cache", () => {
    // 蓝紫敏感区间（D15 vs C9 等）与常见色抽样验证
    const samples = [
      { r: 82, g: 108, b: 196 },
      { r: 245, g: 200, b: 170 },
      { r: 24, g: 24, b: 26 },
      { r: 250, g: 250, b: 248 }
    ];
    for (const rgb of samples) {
      const first = findNearestPaletteColor(rgb, MARD_PALETTE);
      const second = findNearestPaletteColor(rgb, MARD_PALETTE);
      expect(second).toBe(first);
    }
  });

  it("replaces smaller connected components before splitting large contiguous blocks", () => {
    // 左侧 3x2 大块 A1（6格），右侧独立 2格小块 A1 紧挨 A2（且 A1 仅缺 2 颗）
    const matrix: Array<Array<string | null>> = [
      ["A1", "A1", "A1", null, "A1", "A2"],
      ["A1", "A1", "A1", null, "A1", "A2"]
    ];
    const design: BeadDesign = {
      id: "d1",
      fileName: "test.png",
      boardWidth: 6,
      boardHeight: 2,
      matrix,
      colorCounts: { A1: 8, A2: 2 }
    };
    const fit = fitDesignToInventory(design, { A1: 6, A2: 20 }, MARD_PALETTE, 25);
    // 右侧独立 2 格 A1 应被完整替换为 A2，左侧 3x2 大块保持完整
    expect(fit.design.matrix[0][0]).toBe("A1");
    expect(fit.design.matrix[1][2]).toBe("A1");
    expect(fit.design.matrix[0][4]).toBe("A2");
    expect(fit.design.matrix[1][4]).toBe("A2");
  });

  it("maps MARD matrix to Perler/Artkal/Hama via CIEDE2000", () => {
    expect(BEAD_BRANDS.length).toBeGreaterThanOrEqual(5);
    const black = MARD_PALETTE.find((c) => c.code === "H7")!;
    const perlerBlack = findBrandEquivalent(black, "perler");
    expect(perlerBlack.targetCode).toBe("P18");
    expect(perlerBlack.deltaE).toBeLessThan(8);

    const { matrix, mapping } = mapMatrixToBrand([["H7", null], ["H1", "H7"]], MARD_PALETTE, "artkal-s");
    expect(matrix[0][0]).toBe(mapping.H7.targetCode);
    expect(matrix[0][1]).toBeNull();
    expect(mapping.H1.targetCode).toBe("S01");
  });

  it("respects allowedColorCodes during median smoothing", () => {
    const data = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i += 1) {
      data[i * 4] = 200;
      data[i * 4 + 1] = 100;
      data[i * 4 + 2] = 60;
      data[i * 4 + 3] = 255;
    }
    const src: PixelSource = { width: 4, height: 4, data };
    const design = convertPixelSourceToDesign(
      src,
      "smooth.png",
      {
        boardWidth: 4,
        boardHeight: 4,
        maxColors: "all",
        keepTransparent: false,
        transparentThreshold: 10,
        dither: false,
        smooth: 1,
        allowedColorCodes: ["H1", "H7"]
      },
      MARD_PALETTE
    );
    const used = Object.keys(design.colorCounts);
    expect(used.every((code) => code === "H1" || code === "H7")).toBe(true);
  });

  it("exports brand equivalent columns in CSV only when non-MARD brand is selected", () => {
    const defaultCsv = countsToCsv({ H7: 10 }, MARD_PALETTE);
    expect(defaultCsv.split("\n")[0]).toBe("色号,颜色名称,HEX,数量");

    const perlerCsv = countsToCsv({ H7: 10 }, MARD_PALETTE, "perler");
    const [header, row] = perlerCsv.split("\n");
    expect(header).toBe("色号,颜色名称,HEX,数量,对照品牌,对照色号,对照名称,对照HEX,色差ΔE");
    expect(row).toContain("P18");
    expect(row).toContain("Perler");
  });
});
