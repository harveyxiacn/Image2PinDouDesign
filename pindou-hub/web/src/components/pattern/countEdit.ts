import type { Counts } from "../../lib/model";

/** 把输入框里的原始字符串解析成数量。空串（正在退格）返回 empty，不当成 0；只接受非负安全整数。 */
export function parseCountDraft(raw: string): { ok: true; value: number } | { ok: false; empty: boolean } {
  const text = raw.trim();
  if (!text) return { ok: false, empty: true };
  if (!/^\d+$/.test(text)) return { ok: false, empty: false };
  const value = Number(text);
  if (!Number.isSafeInteger(value)) return { ok: false, empty: false };
  return { ok: true, value };
}

/** 图纸用量是幂等的绝对数量：给某个色号写入数量就是“设为”该数量，重复提交结果不变。 */
export function applyCountEdit(counts: Counts, code: string, qty: number): { counts: Counts; previous: number | null; next: number } {
  const previous = Object.hasOwn(counts, code) ? counts[code] : null;
  return { counts: { ...counts, [code]: qty }, previous, next: qty };
}

export function describeEdit(code: string, previous: number | null, next: number): string {
  if (previous === null) return `已添加 ${code}：${next}`;
  if (previous === next) return `${code} 数量不变，仍为 ${next}`;
  return `已将 ${code} 设为 ${next}（原 ${previous}）`;
}

/** 至少有一个色号的数量大于 0；全部为 0 / 空用量不能保存成空图纸。 */
export function hasPositiveUsage(counts: Counts): boolean {
  return Object.values(counts).some((n) => n > 0);
}

/** “待核对”筛选下，刚操作过的色号保持可见；顺序沿用 allCodes。 */
export function mergeVisibleCodes(shown: string[], touched: ReadonlySet<string>, allCodes: string[], filtering: boolean): string[] {
  if (!filtering || !touched.size) return shown;
  const keep = new Set(shown);
  for (const code of touched) keep.add(code);
  return allCodes.filter((code) => keep.has(code));
}
