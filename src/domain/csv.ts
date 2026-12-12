export const USAGE_COLUMNS = ["色号", "颜色名称", "HEX", "数量"];
export const USAGE_WITH_BRAND = [...USAGE_COLUMNS, "对照品牌", "对照色号", "对照名称", "对照HEX", "色差ΔE"];

// 库存文件兼容旧的宽松解析。图纸用量会替换整个草稿，必须拒绝损坏的引号。
export function splitCsvLine(line: string): string[];
export function splitCsvLine(line: string, strict: true): string[] | null;
export function splitCsvLine(line: string, strict = false): string[] | null {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  let closed = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === "\"" && line[index + 1] === "\"") {
        current += "\"";
        index += 1;
      } else if (char === "\"") {
        quoted = false;
        closed = true;
      } else {
        current += char;
      }
    } else if (char === "\"") {
      if (strict && (closed || current.length > 0)) return null;
      quoted = true;
    } else if (char === "," || char === "\t" || char === "，") {
      cells.push(current);
      current = "";
      closed = false;
    } else {
      if (strict && closed) return null;
      current += char;
    }
  }
  if (strict && quoted) return null;
  cells.push(current);
  return cells;
}
