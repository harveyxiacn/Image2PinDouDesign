import { ciede2000, rgbToLab } from "@engine/color";
import type { Counts, GridDetection, GridReading, LegendReading, PixelSource } from "./types";

const SAMPLES = 24;
const quantile = (values: number[], p: number): number => [...values].sort((a, b) => a - b)[Math.floor(p * (values.length - 1))];
const brightness = (r: number, g: number, b: number): number => 0.26 * r + 0.62 * g + 0.12 * b;
type Glyph = { ink: number[]; contrast: number; lab: ReturnType<typeof rgbToLab> };

function sampleGlyph(src: PixelSource, grid: GridDetection, x: number, y: number): Glyph | null {
  const originX = grid.x0 + x * grid.pitchX, originY = grid.y0 + y * grid.pitchY;
  const rs: number[] = [], gs: number[] = [], bs: number[] = [], luma: number[] = [];
  for (let dy = 0; dy < SAMPLES; dy += 1) {
    const py = Math.round(originY + (0.12 + 0.76 * ((dy + 0.5) / SAMPLES)) * grid.pitchY);
    for (let dx = 0; dx < SAMPLES; dx += 1) {
      const px = Math.round(originX + (0.12 + 0.76 * ((dx + 0.5) / SAMPLES)) * grid.pitchX);
      if (px < 0 || py < 0 || px >= src.width || py >= src.height) return null;
      const i = (py * src.width + px) * 4;
      const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2];
      rs.push(r); gs.push(g); bs.push(b);
      luma.push(brightness(r, g, b));
    }
  }
  const paper = { r: quantile(rs, 0.5), g: quantile(gs, 0.5), b: quantile(bs, 0.5) };
  const ink = luma.map((v) => Math.max(0, brightness(paper.r, paper.g, paper.b) - v));
  const contrast = quantile(ink, 0.97);
  // 局部水印的浅灰纹路弱于格内文字。亮度归一化后比较文字的笔画，而不比较配色。
  const soft = ink.map((v) => Math.max(0, Math.min(1, (v - 0.22 * contrast) / Math.max(1, 0.58 * contrast))));
  const length = Math.hypot(...soft);
  return { ink: soft.map((v) => v / Math.max(1, length)), contrast, lab: rgbToLab(paper) };
}

const similarity = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);

function template(glyphs: Glyph[]): number[] | null {
  if (glyphs.length < 8) return null;
  // 样本标签可能已有串色。先找严格过半的清晰字形集合，再取该集合的平均。
  const candidates = glyphs.filter((g) => g.contrast >= 70);
  let core: Glyph[] = [];
  const stride = Math.max(1, Math.ceil(candidates.length / 64));
  for (let i = 0; i < candidates.length; i += stride) {
    const sample = candidates[i];
    const near = candidates.filter((other) => similarity(sample.ink, other.ink) >= 0.84);
    if (near.length > core.length) core = near;
  }
  if (core.length < Math.max(6, Math.ceil(0.55 * glyphs.length))) return null;
  const weighted = core[0].ink.map((_, i) => core.reduce((sum, g) => sum + g.ink[i], 0));
  const length = Math.hypot(...weighted);
  return weighted.map((v) => v / length);
}

/** 用格内字形纠正相近浅色。只返回已按独立图例用量验证过的变更。 */
export function reviewLightCells(src: PixelSource, reading: GridReading, legend: LegendReading, totals: Counts): { matrix: GridReading["matrix"]; changed: number } | null {
  const { grid } = reading;
  if (!reading.inkChart || reading.backgroundAssigned || !legend.colors || Math.min(grid.pitchX, grid.pitchY) < 19) return null;
  const colors = Object.keys(totals);
  if (colors.length < 3 || colors.some((code) => totals[code] !== legend.counts[code] || !legend.colors?.[code])) return null;
  const light = colors.filter((code) => {
    const rgb = legend.colors![code];
    return Math.min(rgb.r, rgb.g, rgb.b) >= 208 && Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b) <= 30;
  });
  const difference = (code: string) => (reading.counts[code] ?? 0) - (totals[code] ?? 0);
  if (!light.length || colors.some((code) => !light.includes(code) && difference(code) !== 0)
    || Object.keys(reading.counts).some((code) => !(code in totals))) return null;
  const changedColors = light.filter((code) => difference(code) !== 0);
  if (!changedColors.length) return null;
  const labs = Object.fromEntries(light.map((code) => [code, rgbToLab(legend.colors![code])]));
  const group = light.filter((code) => changedColors.some((other) => ciede2000(labs[code], labs[other]) <= 11));
  if (group.reduce((total, code) => total + (reading.counts[code] ?? 0), 0) > 600) return null;
  const selected = new Set(group);
  const cells: Array<{ x: number; y: number; code: string; glyph: Glyph }> = [];
  for (let y = 0; y < grid.rows; y += 1) for (let x = 0; x < grid.cols; x += 1) {
    const code = reading.matrix[y][x];
    if (!code || !selected.has(code)) continue;
    const glyph = sampleGlyph(src, grid, x, y);
    if (!glyph) return null;
    cells.push({ x, y, code, glyph });
  }
  const matrix = reading.matrix.map((row) => [...row]);
  const result = { ...reading.counts };
  let changed = 0;
  const replace = (cell: (typeof cells)[number], code: string | null) => {
    matrix[cell.y][cell.x] = code;
    result[cell.code] -= 1;
    if (code) result[code] = (result[code] ?? 0) + 1;
    changed += 1;
  };
  if (changedColors.every((code) => difference(code) >= 0)) {
    // 数量只多不少时，剔除无可辨文字且落在浅色纸底上的少数格子。
    for (const code of changedColors) {
      const samples = cells.filter((c) => c.code === code);
      const normal = quantile(samples.map((c) => c.glyph.contrast), 0.5);
      if (normal < 90 || difference(code) > 0.12 * samples.length) return null;
      const blank = samples.filter(({ x, y, glyph }) => {
        if (glyph.contrast > 0.4 * normal || glyph.lab.l < 85) return false;
        let adjacentPaper = 0;
        for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
          if (reading.matrix[y + dy]?.[x + dx] !== null) continue;
          const neighbor = sampleGlyph(src, grid, x + dx, y + dy);
          if (neighbor && neighbor.contrast <= 0.5 * normal && ciede2000(neighbor.lab, glyph.lab) <= 8) adjacentPaper += 1;
        }
        return adjacentPaper >= 2;
      });
      if (blank.length !== difference(code)) return null;
      if (samples.some(({ glyph }) => glyph.contrast > 0.4 * normal && glyph.contrast < 0.66 * normal)) return null;
      for (const cell of blank) replace(cell, null);
    }
  } else {
    if (changedColors.reduce((sum, code) => sum + difference(code), 0) !== 0 || group.length < 2) return null;
    const models = group.map((code) => ({ code, ink: template(cells.filter((c) => c.code === code).map((c) => c.glyph)) }));
    if (models.some(({ ink }) => !ink)) return null;
    for (const cell of cells) {
      if (cell.glyph.contrast < 70) continue;
      const scores = models.map(({ code, ink }) => ({ code, value: similarity(cell.glyph.ink, ink!) })).sort((a, b) => b.value - a.value);
      if (scores[0].code !== cell.code && scores[0].value >= 0.84 && scores[0].value - scores[1].value >= 0.04) replace(cell, scores[0].code);
    }
  }
  if (!changed || colors.some((code) => (result[code] ?? 0) !== totals[code])) return null;
  return { matrix, changed };
}
