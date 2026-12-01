// 四角透视矫正（单应性变换 Homography + 双线性插值）：
// 针对手机斜拍、曲面或梯形畸变的拼豆图纸，将用户或边缘检测得到的 4 个角点拉正为标准矩形，
// 显著提升后续正交梳齿网格搜索与 OCR 识别准确率。
import type { PixelSource } from "@engine/types";

export type Point2D = { x: number; y: number };
/** 顺时针 4 个角点：[左上, 右上, 右下, 左下] */
export type Quad = [Point2D, Point2D, Point2D, Point2D];

/**
 * 求解从 dstQuad -> srcQuad 的 3×3 单应性矩阵（8 自由度，h[8]=1），
 * 方便反向映射每个输出像素到原图坐标（避免空洞）。
 */
export function solveHomography(dst: Quad, src: Quad): Float64Array | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const x = dst[i].x;
    const y = dst[i].y;
    const u = src[i].x;
    const v = src[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  // 高斯消元（带部分主元选择）
  const n = 8;
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(A[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(A[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }
    const pivot = A[col][col];
    for (let j = col; j < n; j += 1) A[col][j] /= pivot;
    b[col] /= pivot;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = A[r][col];
      if (factor === 0) continue;
      for (let j = col; j < n; j += 1) A[r][j] -= factor * A[col][j];
      b[r] -= factor * b[col];
    }
  }

  return new Float64Array([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1]);
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 根据四边形 4 条边长估算拉正后的自然输出宽高。 */
export function estimateRectSize(quad: Quad, maxDim = 2400): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  let w = Math.max(dist(tl, tr), dist(bl, br));
  let h = Math.max(dist(tl, bl), dist(tr, br));
  if (w < 8 || h < 8) return { width: 8, height: 8 };
  const scale = Math.min(1, maxDim / Math.max(w, h));
  w = Math.max(8, Math.round(w * scale));
  h = Math.max(8, Math.round(h * scale));
  return { width: w, height: h };
}

/**
 * 将原图中 quad 围成的透视四边形拉正为正交矩形 PixelSource（双线性插值）。
 */
export function warpPerspective(
  source: PixelSource,
  quad: Quad,
  outWidth?: number,
  outHeight?: number
): PixelSource {
  const est = estimateRectSize(quad);
  const w = Math.max(1, Math.round(outWidth ?? est.width));
  const h = Math.max(1, Math.round(outHeight ?? est.height));
  const dstQuad: Quad = [
    { x: 0, y: 0 },
    { x: w - 1, y: 0 },
    { x: w - 1, y: h - 1 },
    { x: 0, y: h - 1 }
  ];
  const H = solveHomography(dstQuad, quad);
  if (!H) return source;

  const out = new Uint8ClampedArray(w * h * 4);
  const sw = source.width;
  const sh = source.height;
  const src = source.data;

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const denom = H[6] * x + H[7] * y + H[8];
      if (Math.abs(denom) < 1e-8) continue;
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;
      const outIdx = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) {
        out[outIdx] = 255;
        out[outIdx + 1] = 255;
        out[outIdx + 2] = 255;
        out[outIdx + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      for (let c = 0; c < 4; c += 1) {
        out[outIdx + c] = Math.round(
          src[i00 + c] * w00 + src[i10 + c] * w10 + src[i01 + c] * w01 + src[i11 + c] * w11
        );
      }
    }
  }
  return { width: w, height: h, data: out };
}
