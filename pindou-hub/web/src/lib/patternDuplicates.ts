import { isActive } from "./inventory";
import { countsEqual } from "./matrixEdit";
import type { Counts, Pattern } from "./model";

/**
 * 找出会进入采购清单的同用量图纸。
 * 收藏和已完成图纸不算重复采购，份数只用于提示，不参与相等判断。
 */
export function findPlannedPatternDuplicates(patterns: readonly Pattern[], counts: Counts): Pattern[] {
  return patterns
    .filter(isActive)
    .filter((pattern) => countsEqual(pattern.counts, counts))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function formatDuplicatePatternNotice(patterns: readonly Pattern[], limit = 3): string {
  if (!patterns.length) return "";
  const shown = patterns.slice(0, Math.max(1, limit));
  const labels = shown.map((pattern) => `${pattern.name || "未命名图纸"}（${Math.max(1, pattern.copies || 1)}份）`);
  const rest = patterns.length - shown.length;
  const suffix = rest > 0 ? `，另有 ${rest} 张` : "";
  return `每份用量相同的图纸有 ${labels.join("、")}${suffix}。继续保存会把新图纸的用量再次计入采购清单。`;
}
