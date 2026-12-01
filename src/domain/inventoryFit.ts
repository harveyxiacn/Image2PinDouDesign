import { ciede2000 } from "./color";
import { countMatrixColors } from "./conversion";
import type { BeadDesign, PaletteColor } from "./types";

// 按库存调整：某色需要的颗数超过手上库存时，把多出的格子换成“手上有余量、且几乎看不出差别”的颜色。
// 只换色差在阈值内的颜色，保证成品观感基本不变；换不了的部分如实列为“仍需购买”。

// CIEDE2000 ≤ 8：并排细看才能分辨，隔开半米基本一致。
export const INVENTORY_SWAP_MAX_DELTA_E = 8;

export type InventorySubstitution = { from: string; to: string; count: number; deltaE: number };

export type InventoryFitResult = {
  design: BeadDesign;
  substitutions: InventorySubstitution[];
  // 调整后仍然不够的颜色与缺口颗数。
  remaining: Record<string, number>;
};

export function fitDesignToInventory(
  design: BeadDesign,
  owned: Record<string, number>,
  palette: PaletteColor[],
  maxDeltaE = INVENTORY_SWAP_MAX_DELTA_E
): InventoryFitResult {
  const byCode = new Map(palette.map((color) => [color.code, color]));
  const needed = countMatrixColors(design.matrix);
  // 每种颜色还能拿出多少颗（库存 - 本图已用）。
  const spare = new Map<string, number>();
  for (const color of palette) {
    const available = (owned[color.code] ?? 0) - (needed[color.code] ?? 0);
    if (available > 0) spare.set(color.code, available);
  }

  const matrix = design.matrix.map((row) => row.slice());
  const substitutions: InventorySubstitution[] = [];
  const remaining: Record<string, number> = {};
  // 缺口大的颜色优先分配替代色。
  const shortages = Object.entries(needed)
    .map(([code, count]) => ({ code, missing: count - (owned[code] ?? 0) }))
    .filter((entry) => entry.missing > 0)
    .sort((left, right) => right.missing - left.missing);

  for (const { code, missing } of shortages) {
    const source = byCode.get(code);
    let left = missing;
    if (source) {
      const candidates = [...spare.keys()]
        .map((candidate) => ({ code: candidate, deltaE: ciede2000(source.lab, byCode.get(candidate)!.lab) }))
        .filter((candidate) => candidate.code !== code && candidate.deltaE <= maxDeltaE)
        .sort((a, b) => a.deltaE - b.deltaE);
      for (const candidate of candidates) {
        if (left <= 0) break;
        const take = Math.min(left, spare.get(candidate.code) ?? 0);
        if (take <= 0) continue;
        const replaced = replaceCells(matrix, code, candidate.code, take);
        if (replaced <= 0) continue;
        spare.set(candidate.code, (spare.get(candidate.code) ?? 0) - replaced);
        substitutions.push({ from: code, to: candidate.code, count: replaced, deltaE: Math.round(candidate.deltaE * 10) / 10 });
        left -= replaced;
      }
    }
    if (left > 0) remaining[code] = left;
  }

  if (substitutions.length === 0) {
    return { design, substitutions, remaining };
  }
  return {
    design: { ...design, matrix, colorCounts: countMatrixColors(matrix) },
    substitutions,
    remaining
  };
}

// 连通区域优先替换：先用 BFS 找出目标色的所有 4 连通色块，优先整体替换贴近替代色的小色块，
// 避免把人物脸部/衣服等大纯色块按光栅顺序一刀切成上下两种颜色；仅在必须拆分大块时，从与替代色接壤的边界向内剥离。
function replaceCells(matrix: Array<Array<string | null>>, from: string, to: string, limit: number): number {
  const height = matrix.length;
  const width = matrix[0]?.length ?? 0;
  const visited = new Uint8Array(height * width);
  type CellPos = { x: number; y: number; touchesTo: number };
  type Component = { cells: CellPos[]; touchesToCount: number };
  const components: Component[] = [];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (matrix[y][x] !== from || visited[y * width + x]) continue;
      const queue: Array<[number, number]> = [[x, y]];
      visited[y * width + x] = 1;
      const cells: CellPos[] = [];
      let touchesToCount = 0;
      for (let head = 0; head < queue.length; head += 1) {
        const [cx, cy] = queue[head];
        let touchesTo = 0;
        for (const [dx, dy] of dirs) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const neighbor = matrix[ny][nx];
          if (neighbor === to) {
            touchesTo += 1;
          } else if (neighbor === from && !visited[ny * width + nx]) {
            visited[ny * width + nx] = 1;
            queue.push([nx, ny]);
          }
        }
        if (touchesTo > 0) touchesToCount += 1;
        cells.push({ x: cx, y: cy, touchesTo });
      }
      components.push({ cells, touchesToCount });
    }
  }

  // 排序：1) 能完整放进 limit 的小连通块优先（其中与 to 相邻占比高的更优先，且越小越先）；
  //       2) 超过 limit 的大连通块放后面，按与 to 相邻数降序。
  components.sort((a, b) => {
    const aFits = a.cells.length <= limit ? 1 : 0;
    const bFits = b.cells.length <= limit ? 1 : 0;
    if (aFits !== bFits) return bFits - aFits;
    const aTouch = a.touchesToCount > 0 ? 1 : 0;
    const bTouch = b.touchesToCount > 0 ? 1 : 0;
    if (aTouch !== bTouch) return bTouch - aTouch;
    if (aFits && bFits) return a.cells.length - b.cells.length;
    return b.touchesToCount - a.touchesToCount;
  });

  let replaced = 0;
  for (const comp of components) {
    if (replaced >= limit) break;
    const remaining = limit - replaced;
    if (comp.cells.length <= remaining) {
      for (const cell of comp.cells) {
        matrix[cell.y][cell.x] = to;
      }
      replaced += comp.cells.length;
    } else {
      // 大连通块按贴近 to 的程度降序、再按边界顺序剥离。
      comp.cells.sort((a, b) => b.touchesTo - a.touchesTo || a.y - b.y || a.x - b.x);
      for (let i = 0; i < remaining; i += 1) {
        const cell = comp.cells[i];
        matrix[cell.y][cell.x] = to;
      }
      replaced += remaining;
    }
  }
  return replaced;
}
