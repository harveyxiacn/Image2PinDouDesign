import type { PixelSource } from "./types";

// AI 抠图（WASM 模型）的 alpha 常带零星杂点、远离主体的小碎块，主体里偶有针眼大小的洞。
// 这里只在“阈值化后的副本”上做判断，然后整块清除/整块补回，不去改任何半透明边缘像素，
// 所以软边缘（头发、毛边）保持原样。
export type MaskRefineOptions = {
  // alpha ≥ 该值才算“有前景”（用来分连通块），默认 16。
  presentThreshold?: number;
  // 面积小于最大主体的这个比例：无论在哪都清掉（默认 1%，与旧行为一致）。
  tinyRatio?: number;
  // 开运算：3×3 腐蚀后整块消失（细线/毛刺般的杂点）且面积小于该比例才清掉（默认 5%）。
  speckRatio?: number;
  // 离群小岛：面积小于该比例，且重心离主体外接框的距离超过主体长边的 farFraction 才清掉。
  islandRatio?: number;
  farFraction?: number;
  // 主体内部、不与画面边缘相连的小洞：面积 ≤ min(holeMaxPixels, 主体面积 × holeRatio) 时补回。
  holeRatio?: number;
  holeMaxPixels?: number;
};

export type MaskRefineResult = {
  source: PixelSource;
  droppedPixels: number;
  filledPixels: number;
};

const DEFAULTS: Required<MaskRefineOptions> = {
  presentThreshold: 16,
  tinyRatio: 0.01,
  speckRatio: 0.05,
  islandRatio: 0.08,
  farFraction: 0.15,
  holeRatio: 0.002,
  holeMaxPixels: 48
};

type Component = { pixels: number[]; minX: number; minY: number; maxX: number; maxY: number; cx: number; cy: number };

export function refineMask(source: PixelSource, options: MaskRefineOptions = {}): PixelSource {
  return refineMaskWithStats(source, options).source;
}

export function refineMaskWithStats(source: PixelSource, options: MaskRefineOptions = {}): MaskRefineResult {
  const opt = { ...DEFAULTS, ...options };
  const { width, height } = source;
  const n = width * height;
  const data = new Uint8ClampedArray(source.data);
  const present = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) present[i] = data[i * 4 + 3] >= opt.presentThreshold ? 1 : 0;

  const components = findComponents(present, width, height, true);
  if (components.length === 0) return { source, droppedPixels: 0, filledPixels: 0 };
  let main = components[0];
  for (const component of components) if (component.pixels.length > main.pixels.length) main = component;
  const mainArea = main.pixels.length;
  const mainSpan = Math.max(main.maxX - main.minX + 1, main.maxY - main.minY + 1);

  let droppedPixels = 0;
  for (const component of components) {
    if (component === main) continue;
    const area = component.pixels.length;
    let drop = area < mainArea * opt.tinyRatio;
    if (!drop && area < mainArea * opt.speckRatio) {
      drop = !survivesErosion(component, present, width, height);
    }
    if (!drop && area < mainArea * opt.islandRatio) {
      const dx = Math.max(main.minX - component.cx, 0, component.cx - main.maxX);
      const dy = Math.max(main.minY - component.cy, 0, component.cy - main.maxY);
      drop = Math.hypot(dx, dy) > mainSpan * opt.farFraction;
    }
    if (!drop) continue;
    for (const i of component.pixels) {
      data.fill(0, i * 4, i * 4 + 4);
      present[i] = 0;
    }
    droppedPixels += area;
  }

  // 补洞：非前景的 4 连通块，不碰画面边缘、面积很小，说明是主体里的针眼。
  const holeLimit = Math.min(opt.holeMaxPixels, Math.floor(mainArea * opt.holeRatio));
  let filledPixels = 0;
  if (holeLimit >= 1) {
    const inverse = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) inverse[i] = present[i] ? 0 : 1;
    for (const hole of findComponents(inverse, width, height, false)) {
      if (hole.pixels.length > holeLimit) continue;
      if (hole.minX === 0 || hole.minY === 0 || hole.maxX === width - 1 || hole.maxY === height - 1) continue;
      fillHole(hole, data, present, width, height);
      filledPixels += hole.pixels.length;
    }
  }

  if (droppedPixels === 0 && filledPixels === 0) return { source, droppedPixels, filledPixels };
  return { source: { ...source, data }, droppedPixels, filledPixels };
}

function findComponents(mask: Uint8Array, width: number, height: number, eight: boolean): Component[] {
  const n = width * height;
  const seen = new Uint8Array(n);
  const components: Component[] = [];
  for (let start = 0; start < n; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const pixels: number[] = [start];
    seen[start] = 1;
    let minX = width, minY = height, maxX = 0, maxY = 0, sx = 0, sy = 0;
    for (let head = 0; head < pixels.length; head += 1) {
      const i = pixels[head];
      const x = i % width;
      const y = (i - x) / width;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if ((dx === 0 && dy === 0) || (!eight && dx !== 0 && dy !== 0)) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (mask[j] && !seen[j]) {
            seen[j] = 1;
            pixels.push(j);
          }
        }
      }
    }
    components.push({ pixels, minX, minY, maxX, maxY, cx: sx / pixels.length, cy: sy / pixels.length });
  }
  return components;
}

// 3×3 腐蚀：任一像素的 8 邻域全是前景（画面外按非前景算）就算存活。
function survivesErosion(component: Component, present: Uint8Array, width: number, height: number): boolean {
  for (const i of component.pixels) {
    const x = i % width;
    const y = (i - x) / width;
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) continue;
    let all = true;
    for (let dy = -1; dy <= 1 && all; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!present[(y + dy) * width + x + dx]) {
          all = false;
          break;
        }
      }
    }
    if (all) return true;
  }
  return false;
}

function fillHole(hole: Component, data: Uint8ClampedArray, present: Uint8Array, width: number, height: number): void {
  // 从外圈往里逐层取周围已有颜色的平均，洞再大一点中心也不会补成黑点。
  const colored = new Set<number>();
  let pending = hole.pixels;
  while (pending.length > 0) {
    const next: number[] = [];
    const assigned: Array<[number, number, number, number]> = [];
    for (const i of pending) {
      if (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2] > 0) {
        colored.add(i);
        data[i * 4 + 3] = 255;
        continue;
      }
      const x = i % width;
      const y = (i - x) / width;
      let r = 0, g = 0, b = 0, count = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (!present[j] && !colored.has(j)) continue;
          r += data[j * 4];
          g += data[j * 4 + 1];
          b += data[j * 4 + 2];
          count += 1;
        }
      }
      if (count > 0) assigned.push([i, Math.round(r / count), Math.round(g / count), Math.round(b / count)]);
      else next.push(i);
    }
    if (assigned.length === 0) {
      for (const i of next) data[i * 4 + 3] = 255;
      return;
    }
    for (const [i, r, g, b] of assigned) {
      data[i * 4] = r;
      data[i * 4 + 1] = g;
      data[i * 4 + 2] = b;
      data[i * 4 + 3] = 255;
      colored.add(i);
    }
    pending = next;
  }
}
