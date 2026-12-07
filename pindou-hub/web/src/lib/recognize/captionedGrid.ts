import type { GridDetection, GridReading, LegendReading, PixelSource } from "./types";

type Chroma = [number, number, number];
type Feature = { chroma: Chroma; shape: Float64Array; low: number; high: number; ink: number };
type Swatch = { code: string; luma: number; chroma: Chroma };
type Template = { shape: Float64Array; chroma: Chroma; fill: number };

const luma = (r: number, g: number, b: number) => .299 * r + .587 * g + .114 * b;
const sq = (n: number) => n * n;
const chromaDistance = (a: Chroma, b: Chroma) => sq(a[0] - b[0]) + sq(a[1] - b[1]) + sq(a[2] - b[2]);
const fill = (f: Feature, swatch?: Swatch) => !swatch || swatch.luma > 118 ? f.high : f.low;

// Compare the inner two thirds of each cell at the same sub-pixel positions.
// JPEG smears chroma across edges. Luminance retains much more of the printed glyph.
function sample(src: PixelSource, grid: GridDetection, row: number, col: number): Feature {
  const shape = new Float64Array(64);
  const chroma: Chroma = [0, 0, 0];
  let mean = 0, center = 0, outside = 0;
  for (let j = 0; j < 8; j++) {
    const y = grid.y0 + (row + (j + 2.5) / 12) * grid.pitchY - .5;
    const iy = Math.floor(y), fy = y - iy;
    for (let i = 0; i < 8; i++) {
      const x = grid.x0 + (col + (i + 2.5) / 12) * grid.pitchX - .5;
      const ix = Math.floor(x), fx = x - ix;
      const p = 4 * (iy * src.width + ix), below = p + 4 * src.width;
      const rgb = (k: number) => (1 - fy) * ((1 - fx) * src.data[p + k] + fx * src.data[p + 4 + k])
        + fy * ((1 - fx) * src.data[below + k] + fx * src.data[below + 4 + k]);
      const r = rgb(0), g = rgb(1), b = rgb(2), lum = luma(r, g, b);
      shape[j * 8 + i] = lum;
      chroma[0] += (r - lum) / 64; chroma[1] += (g - lum) / 64; chroma[2] += (b - lum) / 64;
      mean += lum / 64;
      if (j >= 2 && j < 6 && i >= 1 && i < 7) center += lum / 24;
      if (j < 2 || j >= 6) outside += lum / 32;
    }
  }
  const intensities = shape.slice().sort();
  for (let i = 0; i < shape.length; i++) shape[i] -= mean;
  return { chroma, shape, low: intensities[9] * .55 + intensities[10] * .45,
    high: intensities[53] * .45 + intensities[54] * .55, ink: Math.abs(center - outside) };
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2;
}

function template(group: Feature[], swatch?: Swatch): Template {
  return {
    shape: Float64Array.from({ length: 64 }, (_, i) => median(group.map(f => f.shape[i]))),
    chroma: [0, 1, 2].map(k => median(group.map(f => f.chroma[k]))) as Chroma,
    fill: median(group.map(f => fill(f, swatch)))
  };
}

function distance(f: Feature, t: Template, swatch?: Swatch) {
  const level = fill(f, swatch);
  // Keep the printed chip as an independent colour anchor when a frequent
  // neighbouring shade would otherwise pull both learned templates towards itself.
  const color = sq(level - t.fill) + (swatch ? .75 * sq(level - swatch.luma) : 0)
    + .22 * chromaDistance(f.chroma, t.chroma);
  let texture = 0;
  for (let i = 0; i < 64; i++) texture += sq(f.shape[i] - t.shape[i]);
  return color + 1.5 * texture / 64;
}

/** Classify cells using measured swatches and repeated ink. No quantities enter the classifier. */
export function reviewCaptionedGrid(src: PixelSource, grid: GridDetection, colors: LegendReading["colors"]): GridReading["matrix"] | null {
  const swatches = Object.entries(colors ?? {}).map(([code, { r, g, b }]): Swatch => {
    const lum = luma(r, g, b);
    return { code, luma: lum, chroma: [r - lum, g - lum, b - lum] };
  });
  const count = grid.rows * grid.cols;
  if (swatches.length < 2 || count * swatches.length > 500000 || count > 25000 ||
      Math.min(grid.pitchX, grid.pitchY) < 8 || grid.x0 < 0 || grid.y0 < 0 ||
      grid.x0 + grid.pitchX * grid.cols > src.width + 1 || grid.y0 + grid.pitchY * grid.rows > src.height + 1) return null;
  const blank = swatches.length;
  const features: Feature[] = [];
  const labels = new Uint16Array(count);
  const seedErrors = new Float64Array(count);
  let blankBorder = 0;
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / grid.cols), col = i % grid.cols;
    const f = sample(src, grid, row, col);
    features.push(f);
    if (Math.max(...f.chroma) < 14 && f.high > 241 && f.ink < 4.5) {
      labels[i] = blank;
      if (row === 0 || col === 0 || row === grid.rows - 1 || col === grid.cols - 1) blankBorder++;
      continue;
    }
    seedErrors[i] = Infinity;
    for (let k = 0; k < swatches.length; k++) {
      const s = swatches[k];
      const error = .2 * chromaDistance(f.chroma, s.chroma) + 2 * sq(fill(f, s) - s.luma);
      if (error < seedErrors[i]) { seedErrors[i] = error; labels[i] = k; }
    }
  }
  // This paper model is applicable only when unprinted white border cells are visible.
  if (blankBorder < Math.min(grid.cols, grid.rows) / 2) return null;
  for (let pass = 0; pass < 8; pass++) {
    const groups: number[][] = Array.from({ length: blank + 1 }, () => []);
    labels.forEach((k, i) => groups[k].push(i));
    const templates = groups.map((ids, k) => {
      if (!ids.length) return null;
      if (pass === 0 && k !== blank) {
        ids.sort((a, b) => seedErrors[a] - seedErrors[b]);
        ids = ids.slice(0, Math.max(5, ids.length >> 1));
      }
      return template(ids.map(i => features[i]), swatches[k]);
    });
    let changed = false;
    for (let i = 0; i < count; i++) {
      let best = labels[i], loss = Infinity;
      for (let k = 0; k < templates.length; k++) {
        const t = templates[k];
        if (!t) continue;
        const d = distance(features[i], t, swatches[k]);
        if (d < loss) { best = k; loss = d; }
      }
      changed ||= labels[i] !== best;
      labels[i] = best;
    }
    if (!changed) break;
  }
  return Array.from({ length: grid.rows }, (_, row) => Array.from(
    labels.subarray(row * grid.cols, (row + 1) * grid.cols), k => swatches[k]?.code ?? null));
}
