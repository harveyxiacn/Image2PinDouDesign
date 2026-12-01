import type { GridDetection, PixelSource } from "./types";

type Glyph = { mask: Uint8Array; ink: number };

const MIN_MATCH = 0.4;

/** Extract the higher-contrast ink in the middle of a ruler cell, excluding grid lines. */
function rulerGlyph(src: PixelSource, x: number, y: number, pitchX: number, pitchY: number, w: number, h: number): Glyph | null {
  const left = Math.round(x - 0.36 * pitchX), top = Math.round(y - 0.36 * pitchY);
  if (left < 0 || top < 0 || left + w > src.width || top + h > src.height) return null;
  const pixels = new Uint8Array(w * h);
  const hist = new Uint16Array(256);
  for (let dy = 0; dy < h; dy += 1) {
    for (let dx = 0; dx < w; dx += 1) {
      const p = ((top + dy) * src.width + left + dx) * 4;
      const value = (77 * src.data[p] + 150 * src.data[p + 1] + 29 * src.data[p + 2]) >> 8;
      pixels[dy * w + dx] = value;
      hist[value] += 1;
    }
  }
  let median = 0;
  let cumulative = hist[median];
  while (cumulative <= pixels.length / 2 && median < 255) cumulative += hist[++median];
  let dark = 0, light = 0;
  for (const p of pixels) {
    if (p < median - 20) dark += 1;
    if (p > median + 20) light += 1;
  }
  const ink = Math.max(dark, light);
  if (ink < Math.max(3, 0.035 * pixels.length) || ink > 0.48 * pixels.length) return null;
  const mask = pixels.map((p) => Number(dark >= light ? p < median - 20 : p > median + 20));
  return { mask, ink };
}

function overlap(a: Glyph | null, b: Glyph | null, w: number, h: number): number {
  if (!a || !b) return 0;
  let best = 0;
  // The same number can land on slightly different pixel phases on the two edges.
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      let common = 0;
      for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y += 1) {
        for (let x = Math.max(0, -dx); x < Math.min(w, w - dx); x += 1) {
          common += a.mask[y * w + x] & b.mask[(y + dy) * w + x + dx];
        }
      }
      best = Math.max(best, common / (a.ink + b.ink - common));
    }
  }
  return best;
}

/** Confirm the crosswise grid lines continue through a candidate cell. */
function crossesGrid(src: PixelSource, horizontal: boolean, center: number, origin: number, pitch: number, count: number): boolean {
  const acrossLimit = horizontal ? src.height : src.width;
  const stride = horizontal ? 4 * src.width : 4;
  let edges = 0, samples = 0;
  for (let k = 1; k < count; k += 1) {
    const line = Math.round(origin + k * pitch);
    if (line < 2 || line + 1 >= acrossLimit) continue;
    for (let along = Math.round(center) - 1; along <= Math.round(center) + 1; along += 1) {
      const at = horizontal ? (line * src.width + along) * 4 : (along * src.width + line) * 4;
      let edge = 0;
      for (let delta = -2; delta <= 0; delta += 1) {
        const a = at + delta * stride, b = a + stride;
        edge = Math.max(edge, Math.abs(src.data[a] - src.data[b]) + Math.abs(src.data[a + 1] - src.data[b + 1]) + Math.abs(src.data[a + 2] - src.data[b + 2]));
      }
      if (edge >= 14) edges += 1;
      samples += 1;
    }
  }
  return samples > 0 && edges >= 0.7 * samples;
}

function rulerExtent(src: PixelSource, grid: GridDetection, horizontal: boolean, verify = false): [number, number] | null {
  const { x0, y0, pitchX, pitchY, cols, rows } = grid;
  if (Math.min(pitchX, pitchY) < 9 || Math.max(pitchX, pitchY) > 100) return null;
  const origin = horizontal ? x0 : y0;
  const pitch = horizontal ? pitchX : pitchY;
  const perpOrigin = horizontal ? y0 : x0;
  const perpPitch = horizontal ? pitchY : pitchX;
  const limit = horizontal ? src.width : src.height;
  const count = horizontal ? cols : rows;
  const oppositeCount = horizontal ? rows : cols;
  const w = Math.round(0.72 * pitchX), h = Math.round(0.72 * pitchY);
  const first = Math.ceil(-origin / pitch - 0.1);
  const last = Math.floor((limit - origin) / pitch + 0.1);
  if (count < 8 || (!verify && first >= 0 && last <= count)) return null;
  const near: Array<Glyph | null> = [], far: Array<Glyph | null> = [];
  for (let k = first; k < last; k += 1) {
    const along = origin + (k + 0.5) * pitch;
    const glyph = (side: number) => {
      const across = perpOrigin + (side + 0.5) * perpPitch;
      return rulerGlyph(src, horizontal ? along : across, horizontal ? across : along, pitchX, pitchY, w, h);
    };
    near.push(glyph(-1));
    far.push(glyph(oppositeCount));
  }
  const matches = near.map((glyph, i) => overlap(glyph, far[i], w, h));
  let hits = 0, aligned = 0, shifted = 0;
  for (let k = 0; k < count; k += 1) {
    const i = k - first;
    const match = matches[i] ?? 0;
    if (match >= MIN_MATCH) hits += 1;
    aligned += match;
    shifted += overlap(near[i] ?? null, far[i + 1] ?? null, w, h);
  }
  // An actual ruler repeats the sequence across the image, while adjacent numbers vary.
  // A repeated bead code or page texture cannot establish the extent.
  if (hits < 0.68 * count || aligned < 0.52 * count || aligned - shifted < 0.10 * count) return null;
  const extend = (from: number, step: -1 | 1) => {
    let end = from;
    let misses = 0;
    for (let k = from + step; k >= first && k < last; k += step) {
      if (!crossesGrid(src, horizontal, origin + (k + 0.5) * pitch, perpOrigin, perpPitch, oppositeCount)) break;
      if (matches[k - first] >= MIN_MATCH) {
        end = k;
        misses = 0;
      } else if (++misses >= 2) break;
    }
    return end;
  };
  return [extend(0, -1), extend(count - 1, 1) + 1];
}

/** Extend the lattice over cells whose opposite ruler labels agree. The edge detectors can stop inside the design on faint grids. */
export function extendGridToRulers(src: PixelSource, grid: GridDetection): GridDetection {
  const x = rulerExtent(src, grid, true);
  const y = rulerExtent(src, grid, false);
  if (!x && !y) return grid;
  return {
    ...grid,
    x0: grid.x0 + (x?.[0] ?? 0) * grid.pitchX,
    y0: grid.y0 + (y?.[0] ?? 0) * grid.pitchY,
    cols: x ? x[1] - x[0] : grid.cols,
    rows: y ? y[1] - y[0] : grid.rows
  };
}

/** Validate the bounds independently of a requested size before replacing its fitted origin. */
export function hasMatchingGridRulers(src: PixelSource, grid: GridDetection): boolean {
  const x = rulerExtent(src, grid, true, true);
  if (!x || x[0] !== 0 || x[1] !== grid.cols) return false;
  const y = rulerExtent(src, grid, false, true);
  return !!y && y[0] === 0 && y[1] === grid.rows;
}
