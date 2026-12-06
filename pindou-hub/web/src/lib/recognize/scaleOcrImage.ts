import type { PixelSource } from "./types";

export function upscaleBilinear(src: PixelSource, s: number): PixelSource {
  if (s === 1) return src;
  const W = Math.round(src.width * s), H = Math.round(src.height * s);
  const o = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    const sy = Math.min(src.height - 1, (y + 0.5) / s - 0.5), y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(src.height - 1, y0 + 1), ty = Math.max(0, sy - y0);
    for (let x = 0; x < W; x += 1) {
      const sx = Math.min(src.width - 1, (x + 0.5) / s - 0.5), x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(src.width - 1, x0 + 1), tx = Math.max(0, sx - x0);
      for (let c = 0; c < 3; c += 1) {
        const g = (xx: number, yy: number) => src.data[(yy * src.width + xx) * 4 + c];
        o[(y * W + x) * 4 + c] = (g(x0, y0) * (1 - tx) + g(x1, y0) * tx) * (1 - ty) + (g(x0, y1) * (1 - tx) + g(x1, y1) * tx) * ty;
      }
      o[(y * W + x) * 4 + 3] = 255;
    }
  }
  return { width: W, height: H, data: o };
}
