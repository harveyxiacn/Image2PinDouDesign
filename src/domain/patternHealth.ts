import { cleanupIsolatedBeads, mergeRareColors } from "./beadCleanup";
import { ciede2000 } from "./color";
import type { BeadMatrix, PaletteColor } from "./types";

// 图纸体检：把“看得见但拼起来费劲”的问题找出来，并给出可一键执行的优化。
// 三类问题都只做“感知上几乎无差别”的合并，避免改变创作意图：
//   1. 近似重色：两种色号 CIEDE2000 很小，做成豆子后并排也分不清，只会多买一个色号；
//   2. 零散色：只出现一两颗、又有相近常用色的颜色，合并后少买一色、少找一次豆子；
//   3. 孤豆：四周没有同色、又和邻居几乎同色的单颗豆（与 beadCleanup 同一判定）。
// 全部是纯函数，不依赖 React / Canvas，便于单元测试。

export const NEAR_DUPLICATE_DELTA_E = 4;
export const RARE_COLOR_MAX_COUNT = 3;
export const RARE_COLOR_MERGE_DELTA_E = 24;
export const ISOLATED_MAX_DELTA_E = 20;

export type PatternHealthFix = "near-duplicate" | "rare-color" | "isolated";

export type NearDuplicatePair = {
  keep: string;
  merge: string;
  deltaE: number;
  keepCount: number;
  mergeCount: number;
};

export type RareColorRow = {
  code: string;
  count: number;
  nearest: string;
  deltaE: number;
};

export type PatternHealthIssue = {
  kind: PatternHealthFix;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  codes: string[];
  cells: number;
};

export type PatternHealth = {
  score: number;
  totalBeads: number;
  colorCount: number;
  nearDuplicatePairs: NearDuplicatePair[];
  rareColors: RareColorRow[];
  isolatedCells: number;
  issues: PatternHealthIssue[];
};

export type PatternHealthOptions = {
  nearDuplicateDeltaE?: number;
  rareMaxCount?: number;
  rareMergeDeltaE?: number;
  isolatedMaxDeltaE?: number;
};

export function countMatrix(matrix: BeadMatrix): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of matrix) {
    for (const code of row) {
      if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  }
  return counts;
}

function paletteMap(palette: PaletteColor[]): Map<string, PaletteColor> {
  return new Map(palette.map((color) => [color.code, color]));
}

/** 找出所有近似重色对，贪心成对合并：每个“被合并”的色号只出现一次，避免同一色被拆到多处。 */
function findNearDuplicatePairs(
  counts: Map<string, number>,
  byCode: Map<string, PaletteColor>,
  threshold: number
): NearDuplicatePair[] {
  const codes = [...counts.keys()].filter((code) => (counts.get(code) ?? 0) > 0 && byCode.has(code));
  const pairs: NearDuplicatePair[] = [];
  for (let i = 0; i < codes.length; i += 1) {
    const left = byCode.get(codes[i]);
    if (!left) continue;
    for (let j = i + 1; j < codes.length; j += 1) {
      const right = byCode.get(codes[j]);
      if (!right) continue;
      const deltaE = ciede2000(left.lab, right.lab);
      if (deltaE > threshold) continue;
      const leftCount = counts.get(codes[i]) ?? 0;
      const rightCount = counts.get(codes[j]) ?? 0;
      // 用量大的保留；一样多时按色号顺序固定，保证多设备/多次计算结果一致。
      const keepLeft = leftCount > rightCount || (leftCount === rightCount && codes[i] < codes[j]);
      pairs.push({
        keep: keepLeft ? codes[i] : codes[j],
        merge: keepLeft ? codes[j] : codes[i],
        deltaE,
        keepCount: keepLeft ? leftCount : rightCount,
        mergeCount: keepLeft ? rightCount : leftCount
      });
    }
  }
  pairs.sort((a, b) => a.deltaE - b.deltaE || a.merge.localeCompare(b.merge));
  const merged = new Set<string>();
  const accepted: NearDuplicatePair[] = [];
  for (const pair of pairs) {
    // 每个色号只能出现在一组里：否则 A→B、B→C 会形成链，矩阵里只替换一层，结果取决于处理顺序。
    if (merged.has(pair.merge) || merged.has(pair.keep)) continue;
    merged.add(pair.merge);
    merged.add(pair.keep);
    accepted.push(pair);
  }
  return accepted;
}

function findRareColors(
  counts: Map<string, number>,
  byCode: Map<string, PaletteColor>,
  maxCount: number,
  threshold: number,
  skip: ReadonlySet<string>
): RareColorRow[] {
  const common = [...counts].filter(([code, count]) => count > maxCount && byCode.has(code)).map(([code]) => code);
  if (common.length === 0) return [];
  const rows: RareColorRow[] = [];
  for (const [code, count] of counts) {
    if (count <= 0 || count > maxCount || skip.has(code) || !byCode.has(code)) continue;
    const target = byCode.get(code)!;
    let nearest = "";
    let best = threshold;
    for (const candidate of common) {
      if (candidate === code) continue;
      const color = byCode.get(candidate);
      if (!color) continue;
      const deltaE = ciede2000(target.lab, color.lab);
      if (deltaE <= best) {
        best = deltaE;
        nearest = candidate;
      }
    }
    if (nearest) rows.push({ code, count, nearest, deltaE: best });
  }
  return rows.sort((a, b) => a.count - b.count || a.deltaE - b.deltaE || a.code.localeCompare(b.code));
}

function healthScore(
  pairs: NearDuplicatePair[],
  rare: RareColorRow[],
  isolatedCells: number
): number {
  let score = 100;
  score -= Math.min(30, pairs.length * 8);
  score -= Math.min(25, rare.length * 5);
  score -= Math.min(20, Math.ceil(isolatedCells / 4) * 2);
  return Math.max(0, Math.min(100, score));
}

function uniqueCodes(pairs: NearDuplicatePair[]): string[] {
  const codes = new Set<string>();
  for (const pair of pairs) {
    codes.add(pair.keep);
    codes.add(pair.merge);
  }
  return [...codes].sort();
}

export function analyzePatternHealth(
  matrix: BeadMatrix,
  palette: PaletteColor[],
  options: PatternHealthOptions = {}
): PatternHealth {
  const nearDelta = options.nearDuplicateDeltaE ?? NEAR_DUPLICATE_DELTA_E;
  const rareMax = options.rareMaxCount ?? RARE_COLOR_MAX_COUNT;
  const rareDelta = options.rareMergeDeltaE ?? RARE_COLOR_MERGE_DELTA_E;
  const isolatedDelta = options.isolatedMaxDeltaE ?? ISOLATED_MAX_DELTA_E;

  const counts = countMatrix(matrix);
  const byCode = paletteMap(palette);
  const totalBeads = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const pairs = findNearDuplicatePairs(counts, byCode, nearDelta);
  const skip = new Set(pairs.map((pair) => pair.merge));
  const rare = findRareColors(counts, byCode, rareMax, rareDelta, skip);

  let isolatedCells = 0;
  const isolatedCodes = new Set<string>();
  if (matrix.length > 0 && (matrix[0]?.length ?? 0) > 0) {
    const cleaned = cleanupIsolatedBeads(matrix, palette, isolatedDelta);
    if (cleaned !== matrix) {
      for (let y = 0; y < matrix.length; y += 1) {
        for (let x = 0; x < (matrix[y]?.length ?? 0); x += 1) {
          const before = matrix[y][x];
          const after = cleaned[y]?.[x];
          if (before !== after) {
            isolatedCells += 1;
            if (before) isolatedCodes.add(before);
          }
        }
      }
    }
  }

  const issues: PatternHealthIssue[] = [];
  if (pairs.length > 0) {
    const cells = pairs.reduce((sum, pair) => sum + pair.mergeCount, 0);
    const minDelta = Math.min(...pairs.map((pair) => pair.deltaE));
    issues.push({
      kind: "near-duplicate",
      severity: minDelta <= 2 ? "high" : "medium",
      title: `${pairs.length} 组颜色几乎一样`,
      detail: pairs
        .slice(0, 3)
        .map((pair) => `${pair.merge} → ${pair.keep}（色差 ${pair.deltaE.toFixed(1)}）`)
        .join("、") + (pairs.length > 3 ? " 等" : ""),
      codes: uniqueCodes(pairs),
      cells
    });
  }
  if (rare.length > 0) {
    issues.push({
      kind: "rare-color",
      severity: "medium",
      title: `${rare.length} 个颜色只用了 ${Math.min(...rare.map((row) => row.count))}–${Math.max(...rare.map((row) => row.count))} 颗`,
      detail: rare
        .slice(0, 3)
        .map((row) => `${row.code} × ${row.count} → ${row.nearest}（色差 ${row.deltaE.toFixed(1)}）`)
        .join("、") + (rare.length > 3 ? " 等" : ""),
      codes: rare.map((row) => row.code),
      cells: rare.reduce((sum, row) => sum + row.count, 0)
    });
  }
  if (isolatedCells > 0) {
    issues.push({
      kind: "isolated",
      severity: "low",
      title: `${isolatedCells} 颗孤豆可与邻居合并`,
      detail: "四周没有同色、又和邻居几乎同色的单颗豆，留着只会多买色号、多找一次豆子。",
      codes: [...isolatedCodes].sort(),
      cells: isolatedCells
    });
  }

  return {
    score: healthScore(pairs, rare, isolatedCells),
    totalBeads,
    colorCount: counts.size,
    nearDuplicatePairs: pairs,
    rareColors: rare,
    isolatedCells,
    issues
  };
}

export type PatternHealthFixResult = {
  matrix: BeadMatrix;
  changedCells: number;
  mergedPairs: number;
  mergedRareColors: number;
  cleanedIsolated: number;
};

function changedCellCount(before: BeadMatrix, after: BeadMatrix): number {
  let changes = 0;
  for (let y = 0; y < before.length; y += 1) {
    for (let x = 0; x < (before[y]?.length ?? 0); x += 1) {
      if ((before[y][x] ?? null) !== (after[y]?.[x] ?? null)) changes += 1;
    }
  }
  return changes;
}

function mergePairsIntoMatrix(matrix: BeadMatrix, pairs: NearDuplicatePair[]): BeadMatrix {
  if (pairs.length === 0) return matrix;
  const mapping = new Map(pairs.map((pair) => [pair.merge, pair.keep]));
  let changed = false;
  const next = matrix.map((row) => row.map((code) => {
    if (!code) return code;
    const resolved = mapping.get(code);
    if (resolved && resolved !== code) {
      changed = true;
      return resolved;
    }
    return code;
  }));
  return changed ? next : matrix;
}

/**
 * 应用体检建议。默认三类都做，顺序固定：先合近似重色，再合零散色，最后清孤豆。
 * 每一步都用上一步的结果重新判定，避免基于过期数据合并；没有任何变化时返回原矩阵引用。
 */
export function applyPatternHealthFixes(
  matrix: BeadMatrix,
  palette: PaletteColor[],
  health: Pick<PatternHealth, "nearDuplicatePairs">,
  kinds: readonly PatternHealthFix[] = ["near-duplicate", "rare-color", "isolated"],
  options: PatternHealthOptions = {}
): PatternHealthFixResult {
  const rareMax = options.rareMaxCount ?? RARE_COLOR_MAX_COUNT;
  const rareDelta = options.rareMergeDeltaE ?? RARE_COLOR_MERGE_DELTA_E;
  const isolatedDelta = options.isolatedMaxDeltaE ?? ISOLATED_MAX_DELTA_E;

  let current = matrix;
  let mergedPairs = 0;
  let mergedRareColors = 0;
  let cleanedIsolated = 0;

  if (kinds.includes("near-duplicate") && health.nearDuplicatePairs.length > 0) {
    const next = mergePairsIntoMatrix(current, health.nearDuplicatePairs);
    if (next !== current) {
      mergedPairs = health.nearDuplicatePairs.length;
      current = next;
    }
  }

  if (kinds.includes("rare-color")) {
    // 重新统计，不再使用体检时的快照：上一步合并可能让某些颜色变少/消失。
    const before = countMatrix(current);
    // 复用 beadCleanup 的合并逻辑：只把少于阈值的颜色并入相近的常用色。
    const next = mergeRareColors(current, palette, rareMax + 1, rareDelta);
    if (next !== current) {
      const after = countMatrix(next);
      for (const code of before.keys()) {
        if (!after.has(code)) mergedRareColors += 1;
      }
      current = next;
    }
  }

  if (kinds.includes("isolated")) {
    const next = cleanupIsolatedBeads(current, palette, isolatedDelta);
    if (next !== current) {
      cleanedIsolated = changedCellCount(current, next);
      current = next;
    }
  }

  const changedCells = current === matrix ? 0 : changedCellCount(matrix, current);
  return { matrix: current, changedCells, mergedPairs, mergedRareColors, cleanedIsolated };
}
