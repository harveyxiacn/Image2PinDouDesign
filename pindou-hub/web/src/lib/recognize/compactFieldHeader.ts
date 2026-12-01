import { ocrWords } from "./ocr";
import type { GridDetection, PixelSource } from "./types";

type Span = { first: number; last: number };

function runs(values: boolean[], gap: number): Span[] {
  const result: Span[] = [];
  for (let i = 0; i < values.length; i++) {
    if (!values[i]) continue;
    const prior = result.at(-1);
    if (prior && i - prior.last <= gap + 1) prior.last = i;
    else result.push({ first: i, last: i });
  }
  return result;
}

// Interpolate before thresholding so the spaces between strokes survive enlargement.
function enlargeInk(src: PixelSource, threshold: number): PixelSource {
  const scale = 8, width = src.width * scale, height = src.height * scale;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const gray = (x: number, y: number) => src.data[(y * src.width + x) * 4];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = x / scale, sy = y / scale;
    const ix = Math.min(src.width - 2, Math.floor(sx)), iy = Math.min(src.height - 2, Math.floor(sy));
    const fx = sx - ix, fy = sy - iy;
    const top = (1 - fx) * gray(ix, iy) + fx * gray(ix + 1, iy);
    const bottom = (1 - fx) * gray(ix, iy + 1) + fx * gray(ix + 1, iy + 1);
    if ((1 - fy) * top + fy * bottom < threshold) {
      const offset = 4 * (y * width + x);
      data.fill(0, offset, offset + 3);
    }
  }
  return { width, height, data };
}

// Right-aligned values follow Chinese labels in separate, widely spaced header fields.
export async function readCompactFieldHeader(src: PixelSource, grid: GridDetection, signal: AbortSignal, gridTotal: number) {
  const end = Math.min(src.height, Math.floor(grid.y0 - .55 * grid.pitchY));
  if (end < 10 || end > 400) return null;
  const dark = (x: number, y: number) => {
    const p = 4 * (y * src.width + x);
    return src.data[p] + src.data[p + 1] + src.data[p + 2] < 345;
  };
  const rows = Array.from({ length: end }, (_, y) => {
    let n = 0;
    for (let x = 0; x < src.width; x++) if (dark(x, y) && ++n >= 3) return true;
    return false;
  });
  for (const line of runs(rows, 0).reverse()) {
    const h = line.last - line.first + 1;
    if (h < 5 || h > 28) continue;
    const cols = Array.from({ length: src.width }, (_, x) => {
      for (let y = line.first; y <= line.last; y++) if (dark(x, y)) return true;
      return false;
    });
    const fields = runs(cols, Math.ceil(1.7 * h));
    if (fields.length !== 4) continue;
    const readSuffix = async (field: Span, kind: "size" | "quantity" | "colors") => {
      const parts = runs(cols.slice(field.first, field.last + 1), Math.max(2, Math.floor(.45 * h)));
      if (parts.length < 2) return "";
      const part = parts[parts.length - 1];
      const x0 = field.first + part.first, width = part.last - part.first + 1;
      if (width < .7 * h || width > 7 * h) return "";
      const pad = 4, height = h + 2 * pad, w = width + 2 * pad;
      const data = new Uint8ClampedArray(w * height * 4).fill(255);
      for (let j = -1; j <= h; j++) for (let i = -1; i <= width; i++) {
        const x = x0 + i, y = line.first + j;
        if (x < 0 || y < 0 || x >= src.width || y >= src.height) continue;
        const p = 4 * (y * src.width + x), d = 4 * ((j + pad) * w + i + pad);
        data.set(src.data.subarray(p, p + 3), d);
      }
      if (kind === "quantity") {
        const votes = new Map<string, number>();
        for (const threshold of [120, 130, 140, 150, 160, 170]) {
          const pixel = enlargeInk({ width: w, height, data }, threshold);
          const word = (await ocrWords(pixel, signal, { psm: "7", scale: 1, whitelist: "0123456789" })).text.trim();
          if (!/^\d{3,5}$/.test(word) || Math.abs(Number(word) - gridTotal) > 0.06 * gridTotal) continue;
          votes.set(word, (votes.get(word) ?? 0) + 1);
        }
        const supported = [...votes].filter(([, n]) => n >= 2);
        return supported.length === 1 ? supported[0][0] : "";
      }
      const res = await ocrWords({ width: w, height, data }, signal, {
        psm: "7", scale: Math.min(8, 40 / h), whitelist: kind === "size" ? "0123456789xX" : "0123456789"
      });
      return res.text.trim();
    };
    const dim = await readSuffix(fields[1], "size");
    if (dim.toLowerCase() !== grid.cols + "x" + grid.rows) continue;
    const [qty, colorsText] = await Promise.all([readSuffix(fields[2], "quantity"), readSuffix(fields[3], "colors")]);
    if (!/^\d{3,5}$/.test(qty) || !/^\d{1,2}$/.test(colorsText)) continue;
    const total = Number(qty), colors = Number(colorsText);
    if (colors >= 2 && total >= colors && total <= grid.cols * grid.rows) return { total, colors };
  }
  return null;
}
