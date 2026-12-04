import { describe, expect, it } from "vitest";
import { convertPixelSourceToDesign } from "../domain/conversion";
import { MARD_PALETTE } from "../domain/palette";
import { isSkinLab, markSemanticCells, protectSemanticColors } from "../domain/saliency";
import { DEFAULT_SETTINGS, toConversionSettings } from "../domain/settings";
import type { ConversionSettings, PixelSource, Rgb, Rgba } from "../domain/types";

const BAND_COLORS: Rgb[] = [
  [200, 30, 40], [30, 150, 60], [30, 60, 200], [235, 215, 40], [130, 50, 160], [30, 180, 200],
  [20, 20, 25], [120, 120, 125], [20, 30, 90], [250, 150, 200], [100, 60, 30], [160, 220, 120]
].map(([r, g, b]) => ({ r, g, b }));

// 4×3 的大色块背景，再叠一块小面积图案。
function bands(size: number, patch?: { rgb: Rgb; share: number }): PixelSource {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const c = BAND_COLORS[Math.floor((y * 3) / size) * 4 + Math.floor((x * 4) / size)];
      data.set([c.r, c.g, c.b, 255], (y * size + x) * 4);
    }
  }
  if (patch) {
    const side = Math.max(1, Math.round(Math.sqrt(patch.share) * size));
    const start = Math.floor((size - side) / 2);
    for (let y = start; y < start + side; y += 1) {
      for (let x = start; x < start + side; x += 1) {
        data.set([patch.rgb.r, patch.rgb.g, patch.rgb.b, 255], (y * size + x) * 4);
      }
    }
  }
  return { width: size, height: size, data };
}

function settings(maxColors: 8 | 16 | 24, extra: Partial<ConversionSettings> & { semanticProtect?: boolean } = {}) {
  return {
    ...toConversionSettings({ ...DEFAULT_SETTINGS, boardPreset: "custom", customWidth: 48, customHeight: 48, maxColors, autoFrame: false }, null),
    smartSize: false, autoFrame: false, cleanupNoise: false, ...extra
  } as ConversionSettings;
}

const labOf = (code: string) => MARD_PALETTE.find((color) => color.code === code)!.lab;
const skinCodes = (codes: string[]) => codes.filter((code) => isSkinLab(labOf(code)));

describe("semantic colour protection", () => {
  const skin = { r: 236, g: 188, b: 152 };

  it("knows the skin window and its limits", () => {
    expect(isSkinLab({ l: 75, a: 15, b: 22 })).toBe(true);
    expect(isSkinLab({ l: 75, a: 0, b: 2 })).toBe(false); // 灰
    expect(isSkinLab({ l: 50, a: 65, b: 45 })).toBe(false); // 饱和红
    expect(isSkinLab({ l: 30, a: 15, b: 20 })).toBe(false); // 太暗（深肤色是已知局限）
  });

  it("keeps a skin bead at maxColors 8 for a small face patch on a large busy background", () => {
    const source = bands(120, { rgb: skin, share: 0.05 });
    const off = convertPixelSourceToDesign(source, "t.png", settings(8, { semanticProtect: false } as never), MARD_PALETTE);
    const on = convertPixelSourceToDesign(source, "t.png", settings(8), MARD_PALETTE);
    expect(skinCodes(Object.keys(off.colorCounts))).toHaveLength(0);
    expect(skinCodes(Object.keys(on.colorCounts)).length).toBeGreaterThan(0);
    expect(Object.keys(on.colorCounts).length).toBeLessThanOrEqual(8);
  });

  it("does not change a photo-like image that has no skin or highlight", () => {
    const source = bands(120);
    for (const maxColors of [8, 16] as const) {
      const off = convertPixelSourceToDesign(source, "t.png", settings(maxColors, { semanticProtect: false } as never), MARD_PALETTE);
      const on = convertPixelSourceToDesign(source, "t.png", settings(maxColors), MARD_PALETTE);
      expect(on.matrix).toEqual(off.matrix);
    }
  });

  it("ignores a skin-coloured speck below the minimum share", () => {
    const source = bands(120, { rgb: skin, share: 0.0015 });
    const on = convertPixelSourceToDesign(source, "t.png", settings(8), MARD_PALETTE);
    const off = convertPixelSourceToDesign(source, "t.png", settings(8, { semanticProtect: false } as never), MARD_PALETTE);
    expect(on.matrix).toEqual(off.matrix);
  });

  it("flags only small, darker-ringed highlights, not a big white area or an edge-touching one", () => {
    const w = 20;
    const dark: Rgba = { r: 30, g: 30, b: 60, a: 255 };
    const white: Rgba = { r: 250, g: 250, b: 250, a: 255 };
    const cells = new Array<Rgba>(w * w).fill(dark);
    for (const [x, y] of [[8, 8], [9, 8], [8, 9], [9, 9]]) cells[y * w + x] = white; // 眼白
    for (let y = 0; y < 9; y += 1) for (let x = 14; x < 20; x += 1) cells[y * w + x] = white; // 贴边的大白块
    const flags = markSemanticCells(cells, w, w);
    expect(flags.highlight[8 * w + 8]).toBe(1);
    expect(flags.highlight[4 * w + 16]).toBe(0);
  });

  it("swaps in a highlight colour for the most redundant chosen colour, never growing the palette", () => {
    const pick = (code: string) => MARD_PALETTE.find((color) => color.code === code)!;
    const dark = pick("H7");
    const darkRgb = dark.rgb;
    const white = MARD_PALETTE.reduce((best, color) => (color.lab.l > best.lab.l ? color : best));
    const w = 30;
    const cells = new Array<Rgba>(w * w).fill({ ...darkRgb, a: 255 });
    const nearestCodes = new Array<string | null>(w * w).fill(dark.code);
    for (const [x, y] of [[10, 10], [11, 10], [10, 11], [11, 11]]) {
      cells[y * w + x] = { ...white.rgb, a: 255 };
      nearestCodes[y * w + x] = white.code;
    }
    const near = MARD_PALETTE.filter((color) => color.code !== dark.code && Math.hypot(color.lab.l - dark.lab.l, color.lab.a - dark.lab.a, color.lab.b - dark.lab.b) < 12).slice(0, 1);
    const far = [pick("A1"), MARD_PALETTE.find((color) => /^[CD]/.test(color.code) && color.lab.b < -30)!];
    const chosen = [dark, ...near, ...far];
    const colorByCode = new Map(MARD_PALETTE.map((color) => [color.code, color]));
    const counts: Record<string, number> = { [dark.code]: 880, [white.code]: 4 };
    for (const color of chosen) counts[color.code] ??= 5;
    const result = protectSemanticColors({ cells, width: w, height: w, nearestCodes, counts, chosen, colorByCode });
    expect(result).toHaveLength(chosen.length);
    expect(result.some((color) => color.code === white.code)).toBe(true);
    expect(result.some((color) => color.code === dark.code)).toBe(true);
  });
});
