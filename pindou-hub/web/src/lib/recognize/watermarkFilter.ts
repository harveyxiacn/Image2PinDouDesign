// 背景水印自动过滤：
// 当图纸已有较完整图例（≥ 4 色）时，空白背景上浮着的半透明作者水印（如 @xxx、禁二改搬运商用）
// 常被识别为图例中压根不存在的浅粉/浅灰/白等色号。
// 凡是完全由“非图例色号”构成、且与任何图例主体格子不接触（8 邻域无图例色）的独立连通块，
// 即可安全判定为背景水印并清空为空格，绝不误伤主体图案。
import type { GridReading, LegendReading } from "./types";

export function stripBackgroundWatermarks(
  reading: GridReading,
  legend: LegendReading | null
): { removedCells: number; removedCodes: string[] } {
  if (!legend?.counts) return { removedCells: 0, removedCodes: [] };
  const legendSet = new Set(
    Object.keys(legend.counts).filter((c) => (legend.counts[c] ?? 0) > 0)
  );
  if (legendSet.size < 4) return { removedCells: 0, removedCodes: [] };

  const matrix = reading.matrix;
  const rows = matrix.length;
  const cols = matrix[0]?.length ?? 0;
  if (!rows || !cols) return { removedCells: 0, removedCodes: [] };

  const visited = new Uint8Array(rows * cols);
  const dirs8 = [
    [-1, -1], [0, -1], [1, -1],
    [-1, 0],           [1, 0],
    [-1, 1],  [0, 1],  [1, 1]
  ] as const;

  let removedCells = 0;
  const removedCodesSet = new Set<string>();

  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const code = matrix[y]?.[x];
      if (!code || legendSet.has(code) || visited[y * cols + x]) continue;

      // BFS 收集当前非图例色连通块，并检查是否接触到任意图例主色
      const queue: Array<[number, number]> = [[x, y]];
      visited[y * cols + x] = 1;
      let touchesLegend = false;

      for (let head = 0; head < queue.length; head += 1) {
        const [cx, cy] = queue[head];
        for (const [dx, dy] of dirs8) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
          const nb = matrix[ny]?.[nx];
          if (!nb) continue;
          if (legendSet.has(nb)) {
            touchesLegend = true;
          } else if (!visited[ny * cols + nx]) {
            visited[ny * cols + nx] = 1;
            queue.push([nx, ny]);
          }
        }
      }

      if (!touchesLegend) {
        for (const [cx, cy] of queue) {
          const prev = matrix[cy][cx];
          if (prev) {
            removedCodesSet.add(prev);
            matrix[cy][cx] = null;
            removedCells += 1;
          }
        }
      }
    }
  }

  if (removedCells > 0) {
    const nextCounts: Record<string, number> = {};
    let empty = 0;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const c = matrix[y]?.[x];
        if (c) nextCounts[c] = (nextCounts[c] ?? 0) + 1;
        else empty += 1;
      }
    }
    reading.counts = nextCounts;
    reading.emptyCells = empty;
    reading.colors = reading.colors
      .map((item) => ({ ...item, count: nextCounts[item.code] ?? 0 }))
      .filter((item) => item.count > 0);
  }

  return { removedCells, removedCodes: [...removedCodesSet] };
}
