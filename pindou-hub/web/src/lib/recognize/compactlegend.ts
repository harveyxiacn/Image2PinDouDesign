import { ciede2000, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import { cellPaperRgb } from "./glyph";
import type { GridReading, LegendReading, PixelSource } from "./types";

const swatchRgb = new Map(MARD_PALETTE.map((p) => [p.code, p.rgb]));
const chroma = ({ r, g, b }: { r: number; g: number; b: number }) => Math.max(r, g, b) - Math.min(r, g, b);

/** 细字图例只能提供颜色时，用列间留白和独立的格内底色复核统计。 */
export function refineSeparatedLegendPanels(src: PixelSource, reading: GridReading, legend: LegendReading): number {
  const { matrix, grid } = reading;
  const { rows, cols } = grid;
  if (!legend.palette || !reading.backgroundHex || rows < 12 || cols < 16) return 0;
  const support = Array.from({ length: cols }, (_, x) => matrix.reduce((n, row) => n + (row[x] ? 1 : 0), 0));
  const paper = new Set<number>();
  for (let x = 1; x < cols - 1;) {
    if (support[x] > 0.18 * rows) { x += 1; continue; }
    const left = x;
    while (x < cols && support[x] <= 0.18 * rows) x += 1;
    // 竖向留白贯穿全高，左右都是实填的分版，免得把孤立图案的边缘当分隔。
    if (x - left >= 2 && left >= 4 && x <= cols - 4
      && support.slice(left - 4, left).every((n) => n >= 0.85 * rows)
      && support.slice(x, x + 4).every((n) => n >= 0.85 * rows)) {
      for (let i = left; i < x; i += 1) paper.add(i);
    }
  }
  if (!paper.size) return 0;
  const palette = legend.palette.map(({ code, rgb }) => ({ code, rgb, lab: rgbToLab(rgb) }));
  // 白色印在白纸上的条目可能没有实体色块。只有网格中持续出现的实白才参与复核。
  const white = Object.entries(reading.counts).find(([code, n]) => n >= 0.025 * cols * rows && !palette.some((p) => p.code === code)
    && swatchRgb.has(code) && Math.min(...Object.values(swatchRgb.get(code)!)) >= 250);
  if (white) {
    const rgb = swatchRgb.get(white[0])!;
    palette.push({ code: white[0], rgb, lab: rgbToLab(rgb) });
  }
  let changed = 0;
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
    const current = matrix[y][x];
    const rgb = cellPaperRgb(src, 1, grid, y * cols + x);
    if (!rgb) continue;
    let code = current;
    if (paper.has(x)) {
      if (current && chroma(rgb) <= 15 && Math.min(rgb.r, rgb.g, rgb.b) >= 215) code = null;
    } else if (support[x] >= 0.85 * rows && (!current || chroma(swatchRgb.get(current) ?? rgb) <= 25)) {
      const lab = rgbToLab(rgb);
      const nearest = palette.map((p) => ({ p, distance: ciede2000(lab, p.lab) })).sort((a, b) => a.distance - b.distance);
      const best = nearest[0];
      if (current && best.distance <= 4 && nearest[1].distance >= best.distance + 5) code = best.p.code;
      if (current && best.p.code === white?.[0] && best.distance <= 7 && nearest[1].distance >= best.distance + 10) code = best.p.code;
      if (chroma(rgb) >= 38) {
        // 浅色半透明水印使填色朝纸白混合，检查跨色号独一的混合方向。
        const ray = [255 - rgb.r, 255 - rgb.g, 255 - rgb.b];
        const matches = palette.filter((p) => chroma(p.rgb) >= 55).flatMap(({ code, rgb: p }) => {
          const base = [255 - p.r, 255 - p.g, 255 - p.b];
          const alpha = ray.reduce((s, c, i) => s + c * base[i], 0) / base.reduce((s, c) => s + c * c, 0);
          return alpha >= 0.35 && alpha <= 0.92 ? [{ code, error: Math.hypot(...ray.map((c, i) => c - alpha * base[i])) }] : [];
        }).sort((a, b) => a.error - b.error);
        if (matches[0]?.error <= 15 && (!matches[1] || matches[1].error >= matches[0].error + 8)) code = matches[0].code;
      }
    }
    if (code === current) continue;
    matrix[y][x] = code;
    if (current && --reading.counts[current] <= 0) delete reading.counts[current];
    if (code) reading.counts[code] = (reading.counts[code] ?? 0) + 1;
    if (current === null) reading.emptyCells -= 1;
    else if (code === null) reading.emptyCells += 1;
    changed += 1;
  }
  if (changed) reading.colors = reading.colors.filter((stat) => reading.counts[stat.code] > 0)
    .map((stat) => ({ ...stat, count: reading.counts[stat.code] }));
  return changed;
}
