import { describe, expect, it } from "vitest";
import {
  DIRTY_PAD_PX,
  FULL_REDRAW_RATIO,
  diffCells,
  diffSets,
  dirtyCellsToRects,
  flattenMatrix,
  planCanvasUpdate,
  rectToCellRange,
  type CanvasSnapshot
} from "../domain/canvasLayers";

const layout = { boardWidth: 10, boardHeight: 8, cellSize: 20, gutter: 28 };

const PALETTE = {};

function snapshot(overrides: Partial<CanvasSnapshot> = {}): CanvasSnapshot {
  const cells = new Array<string | null>(layout.boardWidth * layout.boardHeight).fill("A1");
  return {
    ...layout,
    cells,
    paletteRef: PALETTE,
    optionsKey: "1|52||-",
    completed: null,
    ...overrides
  };
}

describe("flattenMatrix / diffCells", () => {
  it("flattens row-major and pads missing cells with null", () => {
    expect(flattenMatrix([["A1", "B2"], ["C3"]], 2, 3)).toEqual(["A1", "B2", "C3", null, null, null]);
  });

  it("reports changed indices, and null for different sizes", () => {
    expect(diffCells(["A", null, "C"], ["A", "B", "D"])).toEqual([1, 2]);
    expect(diffCells(["A"], ["A", "B"])).toBeNull();
  });
});

describe("diffSets", () => {
  it("returns the symmetric difference and treats null as empty", () => {
    expect(diffSets(new Set([1, 2]), new Set([2, 3])).sort()).toEqual([1, 3]);
    expect(diffSets(null, new Set([5]))).toEqual([5]);
    expect(diffSets(null, null)).toEqual([]);
  });
});

describe("dirtyCellsToRects", () => {
  it("pads a single cell by one pixel on each side", () => {
    const rects = dirtyCellsToRects([0], layout);
    expect(rects).toEqual([{ x: 28, y: 28, width: 20 + DIRTY_PAD_PX, height: 20 + DIRTY_PAD_PX }]);
  });

  it("pads an interior cell on all sides", () => {
    const index = 3 * layout.boardWidth + 4;
    const [rect] = dirtyCellsToRects([index], layout);
    expect(rect).toEqual({ x: 28 + 4 * 20 - 1, y: 28 + 3 * 20 - 1, width: 22, height: 22 });
  });

  it("clips to the grid area at the right and bottom edges", () => {
    const last = layout.boardWidth * layout.boardHeight - 1;
    const [rect] = dirtyCellsToRects([last], layout);
    expect(rect.x + rect.width).toBe(28 + 10 * 20);
    expect(rect.y + rect.height).toBe(28 + 8 * 20);
  });

  it("merges horizontal runs and aligned vertical runs", () => {
    const row = (y: number, xs: number[]) => xs.map((x) => y * layout.boardWidth + x);
    const rects = dirtyCellsToRects([...row(2, [1, 2, 3]), ...row(3, [1, 2, 3])], layout);
    expect(rects).toHaveLength(1);
    expect(rects[0]).toEqual({ x: 28 + 20 - 1, y: 28 + 40 - 1, width: 3 * 20 + 2, height: 2 * 20 + 2 });
  });

  it("keeps separated runs apart and ignores duplicates and out-of-range indices", () => {
    const rects = dirtyCellsToRects([0, 0, 5, -1, 999, 1.5], layout);
    expect(rects).toHaveLength(2);
  });

  it("returns nothing for empty input", () => {
    expect(dirtyCellsToRects([], layout)).toEqual([]);
  });

  it("covers every dirty cell pixel", () => {
    const dirty = [0, 1, 11, 12, 33, 79];
    const rects = dirtyCellsToRects(dirty, layout);
    for (const index of dirty) {
      const x = 28 + (index % 10) * 20;
      const y = 28 + Math.floor(index / 10) * 20;
      expect(rects.some((r) => x >= r.x && y >= r.y && x + 20 <= r.x + r.width && y + 20 <= r.y + r.height)).toBe(true);
    }
  });
});

describe("rectToCellRange", () => {
  it("expands the touched cells by one neighbour and clamps to the board", () => {
    const [rect] = dirtyCellsToRects([0], layout);
    expect(rectToCellRange(rect, layout)).toEqual({ x0: 0, y0: 0, x1: 2, y1: 2 });
    const [inner] = dirtyCellsToRects([3 * 10 + 4], layout);
    expect(rectToCellRange(inner, layout)).toEqual({ x0: 2, y0: 1, x1: 6, y1: 5 });
  });
});

describe("planCanvasUpdate", () => {
  it("does a full draw when nothing was painted before", () => {
    expect(planCanvasUpdate(null, snapshot())).toEqual({ kind: "full" });
  });

  it("does nothing when neither cells nor options changed", () => {
    expect(planCanvasUpdate(snapshot(), snapshot())).toEqual({ kind: "none" });
  });

  it("repaints only the edited cell", () => {
    const next = snapshot();
    (next.cells as Array<string | null>)[13] = "B2";
    const plan = planCanvasUpdate(snapshot(), next);
    expect(plan.kind).toBe("rects");
    if (plan.kind === "rects") expect(plan.cellCount).toBe(1);
  });

  it("falls back to a full draw for global changes", () => {
    const base = snapshot();
    expect(planCanvasUpdate(base, snapshot({ paletteRef: {} }))).toEqual({ kind: "full" });
    expect(planCanvasUpdate(base, snapshot({ optionsKey: "0|52||-", paletteRef: base.paletteRef }))).toEqual({ kind: "full" });
    expect(planCanvasUpdate(base, snapshot({ cellSize: 16, paletteRef: base.paletteRef }))).toEqual({ kind: "full" });
    expect(planCanvasUpdate(base, snapshot({ boardWidth: 11, cells: new Array(88).fill("A1"), paletteRef: base.paletteRef }))).toEqual({ kind: "full" });
    expect(planCanvasUpdate(base, snapshot({ completed: new Set(), paletteRef: base.paletteRef }))).toEqual({ kind: "full" });
  });

  it("goes full when too many cells changed", () => {
    const base = snapshot();
    const next = snapshot({ paletteRef: base.paletteRef });
    const count = Math.ceil(base.cells.length * FULL_REDRAW_RATIO) + 1;
    for (let i = 0; i < count; i += 1) (next.cells as Array<string | null>)[i] = "Z9";
    expect(planCanvasUpdate(base, next)).toEqual({ kind: "full" });
  });

  it("includes completed-cell changes and brush-preview residue", () => {
    const base = snapshot({ completed: new Set([1]) });
    const next = snapshot({ completed: new Set([1, 2]), paletteRef: base.paletteRef });
    const plan = planCanvasUpdate(base, next, [40]);
    expect(plan.kind).toBe("rects");
    if (plan.kind === "rects") expect(plan.cellCount).toBe(2);
    const residue = planCanvasUpdate(snapshot(), snapshot(), [5]);
    expect(residue.kind).toBe("rects");
  });
});
