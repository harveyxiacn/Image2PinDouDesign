import type { Counts } from "./types";

/**
 * 人工校正图例：用户对某个色号直接给出“正确的印刷数量”，同时采用。
 * - value：绝对数量，0 = 从采用量里移除该色号。
 * - prior：校正前的采用量（null = 当时没有采用），撤回时原样恢复。
 * - ocr：原识别读到的图例数量（null = 没读到），始终保留用于对比和导出。
 * 来源是人工，不代表印刷已核实。
 */
export type LegendCorrection = { value: number; prior: number | null; ocr: number | null };
export type LegendCorrections = Record<string, LegendCorrection>;

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function setLegendCorrection(counts: Counts, corrections: LegendCorrections, code: string, value: number, ocr: number | null): { counts: Counts; corrections: LegendCorrections } {
  if (!Number.isSafeInteger(value) || value < 0) return { counts, corrections };
  const prior = has(corrections, code) ? corrections[code].prior : has(counts, code) ? counts[code] : null;
  const nextCounts: Counts = { ...counts };
  if (value > 0) nextCounts[code] = value; else delete nextCounts[code];
  return { counts: nextCounts, corrections: { ...corrections, [code]: { value, prior, ocr: has(corrections, code) ? corrections[code].ocr : ocr } } };
}

export function undoLegendCorrection(counts: Counts, corrections: LegendCorrections, code: string): { counts: Counts; corrections: LegendCorrections } {
  if (!has(corrections, code)) return { counts, corrections };
  const { prior, value } = corrections[code];
  const nextCounts: Counts = { ...counts };
  // The final usage may have been edited separately after the legend correction.
  if ((counts[code] ?? 0) === value) {
    if (prior === null) delete nextCounts[code]; else nextCounts[code] = prior;
  }
  const nextCorrections = { ...corrections };
  delete nextCorrections[code];
  return { counts: nextCounts, corrections: nextCorrections };
}

export function undoAllLegendCorrections(counts: Counts, corrections: LegendCorrections): { counts: Counts; corrections: LegendCorrections } {
  let state = { counts, corrections };
  for (const code of Object.keys(corrections)) state = undoLegendCorrection(state.counts, state.corrections, code);
  return state;
}

const fmt = (n: number | null) => (n === null ? "未读到" : String(n));

/** 写进图纸的复核说明 / 导出用的人读文字。 */
export function legendCorrectionReasons(corrections: LegendCorrections): string[] {
  return Object.keys(corrections).sort().map((code) => {
    const c = corrections[code];
    return c.value > 0
      ? `人工校正图例：${code} 设为 ${c.value}（原识别图例 ${fmt(c.ocr)}，校正前采用 ${fmt(c.prior)}），来源人工，非印刷核实`
      : `人工校正图例：${code} 从采用量移除（原识别图例 ${fmt(c.ocr)}，校正前采用 ${fmt(c.prior)}），来源人工`;
  });
}
