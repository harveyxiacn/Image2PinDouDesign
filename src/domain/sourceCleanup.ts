import type { PixelSource } from "./types";

// 原图擦除（去水印 / 去文字 / 去杂物）：
// 用户在裁剪对话框里用画笔涂掉水印，松手后把遮罩内的像素用四周颜色补上。
// 纯函数、类型化数组实现，不依赖 Canvas，可在 vitest 里直接测试。
// 说明：这是“从边缘向内扩散的邻域补色”，适合水印压在纯色/渐变背景或较平滑的主体上；
// 复杂纹理区域会变平滑，但不会再留下水印本身。擦除只作用于这张原图的副本，提交前可随时撤销。

export type CleanupPoint = { x: number; y: number };
export type CleanupStroke = { points: CleanupPoint[]; radius: number };

const MAX_RADIUS = 256;
const NEIGHBORS4 = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
const NEIGHBORS8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function distanceSqToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    const ax = px - x1;
    const ay = py - y1;
    return ax * ax + ay * ay;
  }
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy), 0, 1);
  const nx = x1 + t * dx;
  const ny = y1 + t * dy;
  const ax = px - nx;
  const ay = py - ny;
  return ax * ax + ay * ay;
}

/** 把若干笔刷轨迹栅格化为遮罩：1 = 要擦除的像素。 */
export function buildCleanupMask(
  source: Pick<PixelSource, "width" | "height">,
  strokes: readonly CleanupStroke[]
): Uint8Array {
  const { width, height } = source;
  const mask = new Uint8Array(width * height);
  if (width <= 0 || height <= 0) return mask;

  for (const stroke of strokes) {
    const radius = clamp(Math.round(stroke.radius), 1, MAX_RADIUS);
    const r2 = radius * radius;
    const points = stroke.points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
    if (points.length === 0) continue;

    const segments = points.length === 1
      ? [[points[0], points[0]] as const]
      : points.slice(1).map((point, index) => [points[index], point] as const);

    for (const [start, end] of segments) {
      const minX = clamp(Math.floor(Math.min(start.x, end.x) - radius), 0, width - 1);
      const maxX = clamp(Math.ceil(Math.max(start.x, end.x) + radius), 0, width - 1);
      const minY = clamp(Math.floor(Math.min(start.y, end.y) - radius), 0, height - 1);
      const maxY = clamp(Math.ceil(Math.max(start.y, end.y) + radius), 0, height - 1);
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          if (distanceSqToSegment(x + 0.5, y + 0.5, start.x, start.y, end.x, end.y) <= r2) {
            mask[y * width + x] = 1;
          }
        }
      }
    }
  }

  return mask;
}

type FillState = {
  /** 0 = 未知（遮罩内未填），1 = 已知（遮罩外），2 = 已填 */
  state: Uint8Array;
  queue: Int32Array;
};

/**
 * 从遮罩边缘向内逐层补色：
 * 每个待填像素取已填/已知 8 邻居的平均 RGBA，再向内推进一层，直到填满。
 * 这样纯色背景会保持原色，渐变背景会自然过渡，不会出现整块死色。
 */
function inpaint(data: Uint8ClampedArray, width: number, height: number, mask: Uint8Array): number {
  const total = width * height;
  let masked = 0;
  for (let i = 0; i < total; i += 1) if (mask[i]) masked += 1;
  if (masked === 0) return 0;

  const state = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) state[i] = mask[i] ? 0 : 1;

  const queue = new Int32Array(masked);
  let head = 0;
  let tail = 0;

  const averageInto = (index: number): boolean => {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    let count = 0;
    const x = index % width;
    const y = (index - x) / width;
    for (const [dx, dy] of NEIGHBORS8) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const neighbour = ny * width + nx;
      if (state[neighbour] === 0) continue;
      const offset = neighbour * 4;
      r += data[offset];
      g += data[offset + 1];
      b += data[offset + 2];
      a += data[offset + 3];
      count += 1;
    }
    if (count === 0) return false;
    const offset = index * 4;
    data[offset] = Math.round(r / count);
    data[offset + 1] = Math.round(g / count);
    data[offset + 2] = Math.round(b / count);
    data[offset + 3] = Math.round(a / count);
    state[index] = 2;
    return true;
  };

  // 第一层：与已知像素相邻的遮罩像素。
  for (let index = 0; index < total; index += 1) {
    if (state[index] !== 0) continue;
    const x = index % width;
    const y = (index - x) / width;
    let touchesKnown = false;
    for (const [dx, dy] of NEIGHBORS4) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      if (state[ny * width + nx] === 1) {
        touchesKnown = true;
        break;
      }
    }
    if (touchesKnown && averageInto(index)) queue[tail++] = index;
  }

  // 之后每一层只从上一层的“已填”像素向内扩散，保证不会隔着空白跳跃。
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = (index - x) / width;
    for (const [dx, dy] of NEIGHBORS4) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const neighbour = ny * width + nx;
      if (state[neighbour] !== 0) continue;
      if (averageInto(neighbour)) queue[tail++] = neighbour;
    }
  }

  return masked;
}

/** 对已填区域做 1–2 遍 3×3 平滑，消除逐层扩散的条带感；已知像素不参与改写。 */
function smoothMasked(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
  passes = 2
): void {
  const total = width * height;
  let source = data;
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Uint8ClampedArray(source);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        if (!mask[index]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const offset = (ny * width + nx) * 4;
            r += source[offset];
            g += source[offset + 1];
            b += source[offset + 2];
            a += source[offset + 3];
            count += 1;
          }
        }
        if (count === 0) continue;
        const offset = index * 4;
        next[offset] = Math.round(r / count);
        next[offset + 1] = Math.round(g / count);
        next[offset + 2] = Math.round(b / count);
        next[offset + 3] = Math.round(a / count);
      }
    }
    source = next;
  }
  if (source !== data) data.set(source);
}

/**
 * 应用擦除轨迹，返回新的 PixelSource。
 * 没有轨迹或轨迹没有覆盖到任何像素时返回原对象（调用方可以按引用判断是否有变化）。
 */
export function applyCleanupStrokes(source: PixelSource, strokes: readonly CleanupStroke[]): PixelSource {
  if (strokes.length === 0) return source;
  const mask = buildCleanupMask(source, strokes);
  const data = new Uint8ClampedArray(source.data);
  const masked = inpaint(data, source.width, source.height, mask);
  if (masked === 0) return source;
  smoothMasked(data, source.width, source.height, mask, 2);
  return { width: source.width, height: source.height, data };
}
