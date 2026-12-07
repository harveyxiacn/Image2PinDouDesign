import type { GridDetection, PixelSource } from "./types";

type Axis = { origin: number; pitch: number; count: number };
type Band = [number, number];

function runs(positions: number[], gap: number): Band[] {
  const groups: Band[] = [];
  for (const at of positions) {
    const last = groups[groups.length - 1];
    if (last && at - last[1] <= gap) last[1] = at;
    else groups.push([at, at]);
  }
  return groups;
}

// Sparse ruler labels sit at regular multiples of the tentative cell pitch.
// The last printed coordinate can be off that cadence (e.g. 93, 97, 104).
function fitMarks(points: number[], pitch: number): Axis | null {
  if (points.length < 9) return null;
  const middle = points.slice(1, -1);
  const n = middle.length, meanIndex = (n + 1) / 2;
  const mean = middle.reduce((sum, x) => sum + x, 0) / n;
  let cov = 0, variance = 0;
  middle.forEach((x, i) => {
    const offset = i + 1 - meanIndex;
    cov += offset * (x - mean);
    variance += offset * offset;
  });
  const spacing = cov / variance;
  const stride = Math.round(spacing / pitch);
  if (stride < 2 || stride > 10 || Math.abs(spacing / stride - pitch) > pitch * .07) return null;
  const cell = spacing / stride, first = mean - meanIndex * spacing;
  if (middle.some((x, i) => Math.abs(x - first - spacing * (i + 1)) > cell * .38) ||
      Math.abs(first - points[0]) > cell * .55) return null;
  const span = (points[points.length - 1] - first) / cell;
  if (Math.abs(span - Math.round(span)) > .32) return null;
  return { origin: first + .5 - cell / 2, pitch: cell, count: Math.round(span) + 1 };
}

function readAxis(src: PixelSource, horizontal: boolean, pitch: number): Axis | null {
  const length = horizontal ? src.width : src.height;
  const across = horizontal ? src.height : src.width;
  const margin = Math.round(length * .028);
  const ink = (x: number, y: number) => {
    const at = 4 * (horizontal ? y * src.width + x : x * src.width + y);
    const r = src.data[at], g = src.data[at + 1], b = src.data[at + 2];
    return r + g + b < 657 && r + g + b > 225 && Math.max(r, g, b) - Math.min(r, g, b) < 26;
  };
  const side = (start: number, stop: number) => {
    const lines: number[] = [];
    for (let y = start; y < stop; y++) {
      let pixels = 0;
      for (let x = margin; x < length - margin; x++) if (ink(x, y)) pixels++;
      if (pixels > (length - 2 * margin) * .035) lines.push(y);
    }
    const found: Axis[] = [];
    for (const [top, bottom] of runs(lines, Math.max(2, Math.round(pitch * .28)))) {
      const height = bottom - top + 1;
      if (height < .38 * pitch || height > 2.5 * pitch) continue;
      const columns: number[] = [];
      for (let x = margin; x < length - margin; x++) {
        for (let y = top; y <= bottom; y++) if (ink(x, y)) { columns.push(x); break; }
      }
      const glyphs = runs(columns, Math.max(2, pitch * .55)).filter(([l, r]) => r - l < 2.8 * pitch);
      // The first one-digit horizontal label is narrower than later two- or
      // three-digit labels. Uniform decorative dashes must not establish a grid.
      if (horizontal && glyphs.length && !glyphs.slice(3).some(([l, r]) => r - l > glyphs[0][1] - glyphs[0][0] + pitch * .25)) continue;
      const marks = glyphs.map(([l, r]) => (l + r) / 2);
      if (marks.length < 9 || marks[marks.length - 1] - marks[0] < length * .75) continue;
      const fit = fitMarks(marks, pitch);
      if (fit) found.push(fit);
    }
    return found;
  };
  const reach = Math.floor(across * .11);
  const near = side(0, reach), far = side(across - reach, across);
  for (const a of near) for (const b of far) {
    if (a.count === b.count && Math.abs(a.origin - b.origin) < pitch * .25 &&
        Math.abs(a.pitch - b.pitch) * a.count < pitch * .25)
      return { origin: (a.origin + b.origin) / 2, pitch: (a.pitch + b.pitch) / 2, count: a.count };
  }
  return null;
}

/** Require aligned regularly spaced text on all four margins as well as a detected cell pitch. */
export function gridFromSparseRulers(src: PixelSource, grid: GridDetection): GridDetection | null {
  if (Math.min(grid.pitchX, grid.pitchY) < 5 || Math.max(grid.pitchX, grid.pitchY) > 45) return null;
  const x = readAxis(src, true, grid.pitchX);
  const y = x && readAxis(src, false, grid.pitchY);
  if (!x || !y || Math.abs(x.pitch / y.pitch - 1) > .05 || x.count * y.count > 40000) return null;
  return { ...grid, x0: x.origin, y0: y.origin, pitchX: x.pitch, pitchY: y.pitch, cols: x.count, rows: y.count };
}
