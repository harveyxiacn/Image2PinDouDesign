import { averageGlyph, lumOf, readGlyphCodes } from "./glyph";
import { scoreGlyphTemplates } from "./glyphTemplate";
import { medianColor, normalize, similarity } from "./cellInk";
import { sampleFramedSurface } from "./framedSurface";
import type { GridReading, LegendReading, PixelSource } from "./types";

type Ocr = Parameters<typeof readGlyphCodes>[7];

function meanInk(group: Float32Array[]) {
  const mean = new Float32Array(group[0].length);
  for (const ink of group) for (let i = 0; i < mean.length; i += 1) mean[i] += ink[i];
  return normalize(mean);
}

/**
 * Dense framed charts often repeat the same tiny printed labels thousands of
 * times. Learn bounded, deterministic glyph representatives from the cells
 * whose own bottom-fill agrees with their starting label, then classify the
 * rest by glyph similarity with fill only as a watermark-tolerant tie-breaker.
 * The footer contributes a closed list of code names, never quantities.
 */
export function reviewFramedPrototypeGrid(src: PixelSource, reading: GridReading, allowedCodes?: readonly string[]): { matrix: GridReading["matrix"]; changed: number } | null {
  const { grid } = reading;
  const allowed = new Set(allowedCodes ?? Object.keys(reading.counts));
  if (!reading.inkChart || Math.min(grid.pitchX, grid.pitchY) < 11 || allowed.size < 25) return null;
  const samples = new Map<number, ReturnType<typeof sampleFramedSurface>>();
  const byCode = new Map<string, Array<{ cell: number; sample: ReturnType<typeof sampleFramedSurface> }>>();
  for (let y = 0; y < grid.rows; y += 1) for (let x = 0; x < grid.cols; x += 1) {
    const code = reading.matrix[y][x];
    if (!code || !allowed.has(code)) continue;
    const cell = y * grid.cols + x, sample = sampleFramedSurface(src, grid, x, y);
    samples.set(cell, sample);
    (byCode.get(code) ?? byCode.set(code, []).get(code)!).push({ cell, sample });
  }
  const palette = new Map<string, [number, number, number]>();
  for (const [code, cells] of byCode) if (cells.length >= 4) palette.set(code, medianColor(cells.map(cell => cell.sample)));
  const seeds = new Map<string, ReturnType<typeof sampleFramedSurface>[]>();
  for (const [code, cells] of byCode) for (const { sample } of cells) {
    let nearest = "", best = Infinity;
    for (const [candidate, rgb] of palette) {
      const d = Math.hypot(sample.rgb[0] - rgb[0], sample.rgb[1] - rgb[1], sample.rgb[2] - rgb[2]);
      if (d < best) { nearest = candidate; best = d; }
    }
    if (nearest === code) (seeds.get(code) ?? seeds.set(code, []).get(code)!).push(sample);
  }
  // Watermark-covered cells may still be nearest to their original class but
  // are far outside its normal same-image fill cloud. Exclude those from
  // learning; a sparse class without three clean samples is preserved below.
  const cleanSeeds = new Map<string, ReturnType<typeof sampleFramedSurface>[]>();
  for (const [code, seed] of seeds) {
    const rgb = palette.get(code)!;
    const distances = seed.map(sample => Math.hypot(sample.rgb[0] - rgb[0], sample.rgb[1] - rgb[1], sample.rgb[2] - rgb[2]));
    const ordered = [...distances].sort((a, b) => a - b), middle = ordered[ordered.length >> 1];
    const deviations = distances.map(distance => Math.abs(distance - middle)).sort((a, b) => a - b);
    const limit = Math.max(8, middle + 4.5 * deviations[deviations.length >> 1]);
    const clean = seed.filter((_, i) => distances[i] <= limit);
    if (clean.length >= 3) cleanSeeds.set(code, clean);
  }
  type Template = { code: string; rgb: [number, number, number]; ink: Float32Array[] };
  const templates: Template[] = [];
  for (const [code, seed] of cleanSeeds) {
    const rgb = palette.get(code); if (!rgb || seed.length < 3) continue;
    const n = Math.min(18, seed.length);
    const centers: Float32Array[] = Array.from({ length: n }, (_, i) => new Float32Array(seed[Math.floor(i * seed.length / n)].ink));
    for (let round = 0; round < 5; round += 1) {
      const groups = Array.from({ length: n }, () => [] as Float32Array[]);
      for (const item of seed) {
        let winner = 0;
        let bestSimilarity = similarity(item.ink, centers[0]);
        for (let i = 1; i < n; i += 1) {
          const candidateSimilarity = similarity(item.ink, centers[i]);
          if (candidateSimilarity > bestSimilarity) { winner = i; bestSimilarity = candidateSimilarity; }
        }
        groups[winner].push(item.ink);
      }
      groups.forEach((group, i) => { if (group.length) centers[i] = meanInk(group); });
    }
    templates.push({ code, rgb, ink: centers });
  }
  if (templates.length < 20) return null;

  const matrix = reading.matrix.map(row => [...row]);
  let changed = 0;
  for (let y = 0; y < grid.rows; y += 1) for (let x = 0; x < grid.cols; x += 1) {
    const old = reading.matrix[y][x];
    if (!old) continue;
    // A rare label with fewer than three clean seeds has no independent
    // prototype. Preserve it rather than allowing a common neighbour to erase
    // a real one-bead colour class.
    const own = templates.find(template => template.code === old);
    if (!own) continue;
    const sample = samples.get(y * grid.cols + x)!;
    let best: Template | null = null, bestScore = Infinity, ownScore = Infinity, ownColor = Infinity;
    let fillBest: Template | null = null, fillDistance = Infinity, fillScore = Infinity;
    for (const candidate of templates) {
      let shape = -1; for (const ink of candidate.ink) shape = Math.max(shape, similarity(sample.ink, ink));
      const color = Math.hypot(sample.rgb[0] - candidate.rgb[0], sample.rgb[1] - candidate.rgb[1], sample.rgb[2] - candidate.rgb[2]);
      const score = 1 - shape + color * color / (18 * 18 * 150);
      if (candidate === own) { ownScore = score; ownColor = color; }
      if (color < fillDistance) { fillBest = candidate; fillDistance = color; fillScore = score; }
      if (score < bestScore) { best = candidate; bestScore = score; }
    }
    // At this source resolution an in-cell base fill within 2.5 RGB of its
    // same-image class is more reliable than a near-tied final digit. This is
    // a local imaging threshold, not a quantity reconciliation: it only keeps
    // the observed original label when its fill is decisively nearer.
    if (best && best !== own) {
      const bestColor = Math.hypot(sample.rgb[0] - best.rgb[0], sample.rgb[1] - best.rgb[1], sample.rgb[2] - best.rgb[2]);
      if (ownColor <= 2.5 && bestColor - ownColor >= 7 && ownScore - bestScore <= .06) best = own;
    }
    // A direct same-image fill match is also useful when the original label is
    // already wrong. Require both a tight physical colour match and an almost
    // tied glyph loss, so this cannot turn into a broad colour-only pass.
    if (best && fillBest && fillBest !== best) {
      const bestColor = Math.hypot(sample.rgb[0] - best.rgb[0], sample.rgb[1] - best.rgb[1], sample.rgb[2] - best.rgb[2]);
      if (fillDistance <= 2.5 && bestColor - fillDistance >= 7 && fillScore - bestScore <= .06) best = fillBest;
    }
    if (best && best.code !== old) {
      matrix[y][x] = best.code;
      changed += 1;
    }
  }
  return changed ? { matrix, changed } : null;
}

/**
 * Re-read a framed chart from evidence printed inside its cells. The footer is
 * used only as this image's closed list of valid codes; its quantities never
 * participate in a decision. This keeps a changed cell observable rather than
 * redistributing cells to make a printed total fit.
 */
export async function reviewFramedGrid(
  src: PixelSource, reading: GridReading, legend: LegendReading, ocr: Ocr, signal?: AbortSignal
): Promise<{ matrix: GridReading["matrix"]; changed: number } | null> {
  const { grid } = reading;
  const codes = Object.keys(legend.counts);
  if (!reading.inkChart || !reading.clusters?.length || !reading.cellInk || codes.length < 3 ||
      Math.min(grid.pitchX, grid.pitchY) < 11 || grid.cols * grid.rows > 12000) return null;

  // Do not merge nearby clusters: a framed chart may deliberately put H1/H2
  // or adjacent yellows together. Each source cluster has repeated glyphs.
  const groups = reading.clusters.filter(cluster => !cluster.empty).map((cluster, id) => ({
    id, rgb: cluster.rgb, count: cluster.count, cells: cluster.cells,
    members: [cluster.id], colorCode: cluster.colorCode
  }));
  if (groups.length < 2) return null;
  const votes = await readGlyphCodes(src, 1, grid, reading, groups,
    { allowed: codes, legendColors: legend.colors ?? null, templateVotes: true }, signal, ocr);
  if (!Object.keys(votes.votes).length) return null;

  const matrix = reading.matrix.map(row => [...row]);
  let changed = 0;
  for (const group of groups) {
    const vote = votes.votes[group.id];
    if (!vote) continue;
    for (const cell of group.cells) {
      const y = Math.floor(cell / grid.cols), x = cell % grid.cols;
      // White beads and blank paper can share RGB. Keep independently detected
      // blank cells blank; this pass only relabels actual beads.
      if (matrix[y][x] === null || matrix[y][x] === vote.code) continue;
      matrix[y][x] = vote.code;
      changed += 1;
    }
  }

  // H1/H2 are visually close but have distinct printed labels. Split this
  // small ambiguous subset per cell; no printed quantity is consulted.
  if (codes.includes("H1") && codes.includes("H2")) {
    const lum = lumOf(src);
    for (let y = 0; y < grid.rows; y += 1) for (let x = 0; x < grid.cols; x += 1) {
      const old = matrix[y][x];
      if (old !== "H1" && old !== "H2") continue;
      const glyph = averageGlyph(lum, grid, 1, [y * grid.cols + x], { scale: 3 });
      const ranks = glyph ? scoreGlyphTemplates(glyph, ["H1", "H2"]) : [];
      if (ranks.length < 2 || ranks[0].score - ranks[1].score < 0.025 || ranks[0].code === old) continue;
      matrix[y][x] = ranks[0].code;
      changed += 1;
    }
  }

  // For dense framed sheets, the same-image prototype pass resolves labels
  // whose final digit is too small for a one-off OCR read (for example A20 /
  // A26). It has no access to legend quantities and preserves blank cells.
  const prototype = reviewFramedPrototypeGrid(src, { ...reading, matrix }, codes);
  if (prototype) {
    for (let y = 0; y < grid.rows; y += 1) for (let x = 0; x < grid.cols; x += 1) {
      if (prototype.matrix[y][x] === matrix[y][x]) continue;
      matrix[y][x] = prototype.matrix[y][x];
      changed += 1;
    }
  }

  return changed ? { matrix, changed } : null;
}
