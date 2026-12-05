// 图纸画布的增量重绘规划（纯函数，无 DOM）。
// 编辑单格 / 一笔时只重画受影响的格子矩形，而不是整张图；任何会影响全图外观的改动都退回整图重绘。

export type PixelRect = { x: number; y: number; width: number; height: number };

// 脏格超过全图的这个比例时，整图重绘更划算。
export const FULL_REDRAW_RATIO = 0.35;
// 格线最粗 2px，会向相邻格各渗出 1px；脏矩形向外扩 1px 才能和整图绘制逐像素一致。
export const DIRTY_PAD_PX = 1;

export type LayoutInfo = {
  boardWidth: number;
  boardHeight: number;
  cellSize: number;
  gutter: number;
};

export type CanvasSnapshot = {
  boardWidth: number;
  boardHeight: number;
  // 行优先展开的格子色号，作为下一次比较的基准（不依赖 matrix 的引用是否变化）。
  cells: ReadonlyArray<string | null>;
  cellSize: number;
  gutter: number;
  // 调色板引用 + 影响全图外观的选项（色号开关、制作模式、当前板等）拼成的键。
  paletteRef: unknown;
  optionsKey: string;
  // 制作模式下已完成格；非制作模式为 null。
  completed: ReadonlySet<number> | null;
};

export type CanvasPlan =
  | { kind: "full" }
  | { kind: "none" }
  | { kind: "rects"; rects: PixelRect[]; cellCount: number };

export function flattenMatrix(
  matrix: ReadonlyArray<ReadonlyArray<string | null>>,
  boardWidth: number,
  boardHeight: number
): Array<string | null> {
  const cells = new Array<string | null>(boardWidth * boardHeight);
  for (let y = 0; y < boardHeight; y += 1) {
    const row = matrix[y];
    for (let x = 0; x < boardWidth; x += 1) cells[y * boardWidth + x] = row?.[x] ?? null;
  }
  return cells;
}

/** 两次格子快照之间变了的格子下标；尺寸不同返回 null。 */
export function diffCells(
  previous: ReadonlyArray<string | null>,
  next: ReadonlyArray<string | null>
): number[] | null {
  if (previous.length !== next.length) return null;
  const changed: number[] = [];
  for (let index = 0; index < next.length; index += 1) {
    if (previous[index] !== next[index]) changed.push(index);
  }
  return changed;
}

/** 两个集合的对称差（用于制作模式的“已完成”格）。 */
export function diffSets(
  previous: ReadonlySet<number> | null,
  next: ReadonlySet<number> | null
): number[] {
  const changed: number[] = [];
  const before = previous ?? new Set<number>();
  const after = next ?? new Set<number>();
  for (const value of after) if (!before.has(value)) changed.push(value);
  for (const value of before) if (!after.has(value)) changed.push(value);
  return changed;
}

/**
 * 脏格下标 → 画布像素矩形：同一行相邻的格合并成一段，上下对齐的相同跨度再向下合并；
 * 每个矩形向外扩 DIRTY_PAD_PX（并裁到格子区域内）。
 */
export function dirtyCellsToRects(indices: Iterable<number>, layout: LayoutInfo): PixelRect[] {
  const { boardWidth, boardHeight, cellSize, gutter } = layout;
  if (boardWidth <= 0 || boardHeight <= 0 || cellSize <= 0) return [];
  const unique = [...new Set(indices)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < boardWidth * boardHeight)
    .sort((a, b) => a - b);

  // 行内合并为 [y, x0, x1]（含端点）。
  const runs: Array<{ y: number; x0: number; x1: number }> = [];
  for (const index of unique) {
    const y = Math.floor(index / boardWidth);
    const x = index % boardWidth;
    const last = runs[runs.length - 1];
    if (last && last.y === y && last.x1 === x - 1) last.x1 = x;
    else runs.push({ y, x0: x, x1: x });
  }

  // 相同 [x0, x1] 且行连续的段合并成块。
  const blocks: Array<{ y0: number; y1: number; x0: number; x1: number }> = [];
  const open = new Map<string, number>();
  for (const run of runs) {
    const key = `${run.x0}:${run.x1}`;
    const at = open.get(key);
    if (at !== undefined && blocks[at].y1 === run.y - 1) {
      blocks[at].y1 = run.y;
    } else {
      open.set(key, blocks.length);
      blocks.push({ y0: run.y, y1: run.y, x0: run.x0, x1: run.x1 });
    }
  }

  const gridRight = gutter + boardWidth * cellSize;
  const gridBottom = gutter + boardHeight * cellSize;
  return blocks.map((block) => {
    const left = Math.max(gutter, gutter + block.x0 * cellSize - DIRTY_PAD_PX);
    const top = Math.max(gutter, gutter + block.y0 * cellSize - DIRTY_PAD_PX);
    const right = Math.min(gridRight, gutter + (block.x1 + 1) * cellSize + DIRTY_PAD_PX);
    const bottom = Math.min(gridBottom, gutter + (block.y1 + 1) * cellSize + DIRTY_PAD_PX);
    return { x: left, y: top, width: right - left, height: bottom - top };
  });
}

/** 像素矩形 → 需要重绘的格子范围（含端点），再向外扩一格以覆盖会渗入的邻格文字。 */
export function rectToCellRange(rect: PixelRect, layout: LayoutInfo): { x0: number; y0: number; x1: number; y1: number } {
  const { boardWidth, boardHeight, cellSize, gutter } = layout;
  return {
    x0: Math.max(0, Math.floor((rect.x - gutter) / cellSize) - 1),
    y0: Math.max(0, Math.floor((rect.y - gutter) / cellSize) - 1),
    x1: Math.min(boardWidth - 1, Math.floor((rect.x + rect.width - 1 - gutter) / cellSize) + 1),
    y1: Math.min(boardHeight - 1, Math.floor((rect.y + rect.height - 1 - gutter) / cellSize) + 1)
  };
}

/**
 * 判断这次该整图重绘、什么都不画，还是只重画若干矩形。
 * extraDirty：画笔预览等已直接画在画布上、需要还原的格子下标。
 */
export function planCanvasUpdate(
  previous: CanvasSnapshot | null,
  next: CanvasSnapshot,
  extraDirty: Iterable<number> = []
): CanvasPlan {
  if (!previous) return { kind: "full" };
  if (
    previous.boardWidth !== next.boardWidth || previous.boardHeight !== next.boardHeight ||
    previous.cellSize !== next.cellSize || previous.gutter !== next.gutter ||
    previous.paletteRef !== next.paletteRef || previous.optionsKey !== next.optionsKey ||
    (previous.completed === null) !== (next.completed === null)
  ) {
    return { kind: "full" };
  }
  const changed = diffCells(previous.cells, next.cells);
  if (!changed) return { kind: "full" };
  const dirty = new Set<number>(changed);
  for (const index of diffSets(previous.completed, next.completed)) dirty.add(index);
  for (const index of extraDirty) dirty.add(index);
  if (dirty.size === 0) return { kind: "none" };
  if (dirty.size > next.boardWidth * next.boardHeight * FULL_REDRAW_RATIO) return { kind: "full" };
  const rects = dirtyCellsToRects(dirty, next);
  return rects.length === 0 ? { kind: "none" } : { kind: "rects", rects, cellCount: dirty.size };
}
