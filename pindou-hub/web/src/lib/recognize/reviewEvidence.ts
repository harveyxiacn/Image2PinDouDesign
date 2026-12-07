import { compareColorCodes } from "@engine/sheetLayout";
import type { AnalyzeResult, Counts } from "./types";

/** A single colour's evidence, kept separate from the final quantity chosen by the recognizer. */
export type ReviewEvidenceRow = {
  code: string;
  /** Final quantity currently proposed for this colour. A real zero remains zero. */
  count: number;
  /** Printed legend quantity. null means no printed quantity was available. */
  legend: number | null;
  /** Quantity counted from a real grid. null means the grid gave no reading. */
  grid: number | null;
  /** grid − legend when both readings exist. */
  delta: number | null;
  /** Raw reconciliation state, suitable for a compact status chip. */
  status: "ok" | "short" | "over" | "no-legend" | "no-evidence";
  /** The printed legend was independently verified elsewhere on the sheet. */
  verifiedPrint: boolean;
  /** The current quantity differs from the recognition result supplied as the baseline. */
  manualChanged: boolean;
  /** Why the current quantity is adopted. This always agrees with count, never only an old inference. */
  adoptedFrom: "印刷已核实" | "图例" | "网格" | "格内色号" | "两者一致" | "按总数拟合" | "手工" | "未采用" | "待确认";
  /** A short Chinese explanation, ordered by the evidence most useful to inspect first. */
  reason: string;
  /** True when the user needs to decide between incomplete or conflicting evidence. */
  needsReview: boolean;
};

type Check = NonNullable<AnalyzeResult["checks"]>[number];

type ReviewOptions = {
  gridAvailable: boolean;
  guessedCodes?: Iterable<string>;
  alternativeCodes?: Iterable<string>;
  /** Per-colour grid evidence. Omit for callers whose checks already prove every grid value. */
  gridEvidenceCodes?: Iterable<string>;
  verifiedPrint?: boolean;
  baselineCounts?: Counts;
};

const hasOwn = (counts: Counts, code: string) => Object.prototype.hasOwnProperty.call(counts, code);

function buildRows(counts: Counts, checks: Check[] | undefined, options: ReviewOptions): ReviewEvidenceRow[] {
  const checkByCode = new Map((checks ?? []).map((check) => [check.code, check]));
  const guessed = new Set(options.guessedCodes);
  const alternatives = new Set(options.alternativeCodes);
  const gridEvidence = options.gridEvidenceCodes === undefined ? null : new Set(options.gridEvidenceCodes);
  const codes = new Set([...Object.keys(counts), ...checkByCode.keys()]);
  return [...codes].sort(compareColorCodes).map((code) => {
    const check = checkByCode.get(code);
    const hasCurrentCount = hasOwn(counts, code);
    const count = counts[code] ?? 0;
    const legend = check?.legend ?? null;
    // assistant.ts uses final counts as a read fallback when a grid is absent.
    // Keep that fallback out of the review evidence entirely.
    const hasGrid = options.gridAvailable && (gridEvidence === null || gridEvidence.has(code));
    const grid = check && hasGrid ? check.read : null;
    const manualChanged = !!options.baselineCounts && (hasCurrentCount !== hasOwn(options.baselineCounts, code) || count !== (options.baselineCounts[code] ?? 0));
    const manualConflicts = manualChanged && [legend, grid].some((value) => value !== null && value !== count);
    const exactConflict = legend !== null && grid !== null && legend !== grid;
    const missingEvidence = !check || legend === null || grid === null;
    const needsReview = guessed.has(code) || alternatives.has(code) || !!check?.uncertain || missingEvidence || exactConflict || manualConflicts || check?.status === "short" || check?.status === "over";
    const status = check?.status ?? "no-evidence";
    let reason: string;
    if (guessed.has(code)) reason = "色号按色块推测";
    else if (alternatives.has(code)) reason = "印刷数量存在备选读法";
    else if (manualConflicts) reason = "手工数量与识别证据不同";
    else if (legend === null) reason = "缺少印刷数量";
    else if (grid === null) reason = "缺少网格读数";
    else if (exactConflict) reason = options.verifiedPrint ? "印刷已核实，仍需核对网格" : "印刷与网格数量不一致";
    else if (check?.uncertain) reason = "识别证据把握较低";
    else if (manualChanged) reason = "已手工修改，证据一致";
    else reason = "印刷与网格一致";
    let adoptedFrom: ReviewEvidenceRow["adoptedFrom"];
    if (!hasCurrentCount) adoptedFrom = "未采用";
    else if (manualChanged) adoptedFrom = "手工";
    else if (legend !== null && grid !== null && count === legend && count === grid) adoptedFrom = "两者一致";
    else if (check?.source === "cell" && grid !== null && count === grid) adoptedFrom = "格内色号";
    else if (legend !== null && count === legend) adoptedFrom = options.verifiedPrint ? "印刷已核实" : "图例";
    else if (grid !== null && count === grid) adoptedFrom = "网格";
    else if (check?.source === "total-fit") adoptedFrom = "按总数拟合";
    else adoptedFrom = "待确认";
    return {
      code, count, legend, grid,
      delta: legend === null || grid === null ? null : grid - legend,
      status,
      verifiedPrint: !!options.verifiedPrint,
      manualChanged,
      adoptedFrom,
      reason,
      needsReview
    };
  });
}

/**
 * Builds a review model from already-computed checks.
 *
 * Pass true only when an actual grid reading exists. It defaults to false so a
 * caller cannot accidentally display assistant.ts's final-count fallback as a
 * separate grid observation.
 */
export function selectReviewRows(
  counts: Counts,
  checks: AnalyzeResult["checks"] | undefined,
  gridAvailable = false,
  guessedCodes: Iterable<string> = []
): ReviewEvidenceRow[] {
  return buildRows(counts, checks, { gridAvailable, guessedCodes });
}

function statusFor(legend: number | null, grid: number): Check["status"] {
  if (legend === null) return "no-legend";
  if (grid === legend) return "ok";
  return grid < legend ? "short" : "over";
}

/**
 * Adapts a real recognition result for either product. It supplements missing
 * checks with the legend/grid maps so single-colour charts and partial legends
 * remain visible in the review UI.
 */
export function selectResultReviewRows(counts: Counts, result: AnalyzeResult): ReviewEvidenceRow[] {
  const legendCounts = result.legend?.counts ?? {};
  const gridCounts = result.grid?.counts ?? {};
  const gridAvailable = !!result.grid;
  const original = new Map((result.checks ?? []).map((check) => [check.code, check]));
  const baselineCounts = result.adoptedBaseline ?? result.counts;
  const codes = new Set([...Object.keys(counts), ...Object.keys(baselineCounts), ...Object.keys(result.counts), ...Object.keys(legendCounts), ...Object.keys(gridCounts), ...original.keys()]);
  const gridEvidence = new Set([...Object.keys(gridCounts), ...Object.keys(legendCounts), ...original.keys()]);
  const checks: Check[] = [...codes].map((code) => {
    const prior = original.get(code);
    const legend = hasOwn(legendCounts, code) ? legendCounts[code] : prior?.legend ?? null;
    const read = gridAvailable ? (gridCounts[code] ?? 0) : (prior?.read ?? result.counts[code] ?? 0);
    return { ...prior, code, legend, read, status: gridAvailable ? statusFor(legend, read) : (prior?.status ?? statusFor(legend, read)) };
  });
  const guessed = result.legend?.palette?.filter((item) => item.guessed).map((item) => item.code) ?? [];
  const alternatives = result.legend?.items.filter((item) => (item.alts?.length ?? 0) > 0).map((item) => item.code) ?? [];
  return buildRows(counts, checks, {
    gridAvailable,
    guessedCodes: guessed,
    alternativeCodes: alternatives,
    gridEvidenceCodes: gridEvidence,
    verifiedPrint: result.legend?.verifiedPrint,
    baselineCounts
  });
}
