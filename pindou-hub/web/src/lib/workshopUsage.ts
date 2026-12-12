import { splitCsvLine, USAGE_COLUMNS, USAGE_WITH_BRAND } from "@engine/csv";
import { normalizeCode } from "./palette";
import type { Counts } from "./model";

const HEX = /^#[0-9a-f]{6}$/i;
const MAX_COUNT = 99_999;

export type WorkshopUsagePreview = {
  counts: Counts;
  colorCount: number;
  total: number;
};

export type WorkshopUsageParse =
  | { ok: true; preview: WorkshopUsagePreview }
  | { ok: false; errors: string[] };

function visible(value: string): string {
  return value.replace(/^\uFEFF/, "").trim();
}

/**
 * 只接收工坊 countsToCsv() 的原始 MARD 用量表。库存导出虽然也含色号和数量，
 * 但表头/列位不同；在这里严格校验，以免误把库存当作一张待拼图。
 */
export function parseWorkshopUsage(text: string): WorkshopUsageParse {
  const source = text.replace(/^\uFEFF/, "");
  const lines = source.split(/\r?\n/);
  let headerIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim()) { headerIndex = index; break; }
  }
  if (headerIndex < 0) return { ok: false, errors: ["未找到工坊用量 CSV 表头。"] };

  const header = splitCsvLine(lines[headerIndex], true)?.map(visible);
  if (!header) {
    return { ok: false, errors: [`第 ${headerIndex + 1} 行：CSV 引号没有正确成对。`] };
  }
  const validHeader = [USAGE_COLUMNS, USAGE_WITH_BRAND].some((expected) => expected.length === header.length && expected.every((name, index) => header[index] === name));
  if (!validHeader) {
    return { ok: false, errors: [`第 ${headerIndex + 1} 行：无法识别工坊用量表，请使用表头“${USAGE_COLUMNS.join("、")}”或工坊导出的完整对照表头。`] };
  }

  const counts: Counts = {};
  const errors: string[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue;
    const lineNumber = index + 1;
    const row = splitCsvLine(lines[index], true)?.map(visible);
    if (!row) {
      errors.push(`第 ${lineNumber} 行：CSV 引号没有正确成对。`);
      continue;
    }
    if (row.length !== header.length) {
      errors.push(`第 ${lineNumber} 行：列数为 ${row.length}，与表头的 ${header.length} 列不一致。`);
      continue;
    }
    const [rawCode, name, hex, rawCount] = row;
    if (!rawCode || !name || !hex || !rawCount) {
      errors.push(`第 ${lineNumber} 行：色号、颜色名称、HEX 和数量均不能为空。`);
      continue;
    }
    const code = normalizeCode(rawCode);
    if (!code) {
      errors.push(`第 ${lineNumber} 行：未知 MARD 色号“${rawCode}”。`);
      continue;
    }
    if (!HEX.test(hex)) {
      errors.push(`第 ${lineNumber} 行：HEX“${hex}”无效，需为 #RRGGBB。`);
      continue;
    }
    if (!/^\d+$/.test(rawCount)) {
      errors.push(`第 ${lineNumber} 行：数量“${rawCount}”必须是正整数。`);
      continue;
    }
    const count = Number(rawCount);
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_COUNT) {
      errors.push(`第 ${lineNumber} 行：数量必须介于 1 和 ${MAX_COUNT.toLocaleString("zh-CN")} 之间。`);
      continue;
    }
    if (counts[code] !== undefined) {
      errors.push(`第 ${lineNumber} 行：色号“${code}”重复，请先核对用量。`);
      continue;
    }
    counts[code] = count;
  }

  if (errors.length) return { ok: false, errors };
  const values = Object.values(counts);
  if (!values.length) return { ok: false, errors: ["工坊用量表没有任何色号，不能清空当前编辑用量。"] };
  return { ok: true, preview: { counts, colorCount: values.length, total: values.reduce((sum, value) => sum + value, 0) } };
}
