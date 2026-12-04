import { useMemo } from "react";
import type { PaletteColor } from "../domain/types";

type ColorShareBarProps = {
  counts: Record<string, number>;
  palette: PaletteColor[];
  /** 单独显示的颜色数，其余合并为“其他”。 */
  topN?: number;
};

export type ColorShare = { code: string; name: string; hex: string; count: number; percent: number };

/** 按颗数从多到少取前 topN 色，其余合并；纯函数，便于测试。 */
export function summarizeColorShare(counts: Record<string, number>, palette: PaletteColor[], topN = 5) {
  const byCode = new Map(palette.map((color) => [color.code, color]));
  const rows = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const total = rows.reduce((sum, [, count]) => sum + count, 0);
  const share = (count: number) => (total > 0 ? (count / total) * 100 : 0);
  const toShare = ([code, count]: [string, number]): ColorShare => ({
    code,
    name: byCode.get(code)?.nameZh ?? code,
    hex: byCode.get(code)?.hex ?? "#dddddd",
    count,
    percent: share(count)
  });
  const top = rows.slice(0, topN).map(toShare);
  const restRows = rows.slice(topN);
  const restCount = restRows.reduce((sum, [, count]) => sum + count, 0);
  return {
    total,
    colorCount: rows.length,
    top,
    rest: restRows.length ? { colors: restRows.length, count: restCount, percent: share(restCount) } : null,
    topPercent: top.reduce((sum, item) => sum + item.percent, 0)
  };
}

const formatPercent = (value: number) => (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + "%";

export function ColorShareBar({ counts, palette, topN = 5 }: ColorShareBarProps) {
  const summary = useMemo(() => summarizeColorShare(counts, palette, topN), [counts, palette, topN]);
  if (summary.total === 0) return null;
  const shown = Math.min(topN, summary.colorCount);
  return (
    <div className="color-share" data-color-share>
      <p className="color-share-summary" data-color-share-summary>
        <strong>{summary.colorCount} 色</strong>
        <span> · {summary.colorCount > topN ? `前 ${shown} 色占 ${formatPercent(summary.topPercent)}` : `共 ${summary.total} 颗`}</span>
      </p>
      <ul className="color-share-bar" aria-label="各颜色用豆占比">
        {summary.top.map((item) => (
          <li
            key={item.code}
            className="color-share-seg"
            style={{ flexGrow: item.count, backgroundColor: item.hex }}
            tabIndex={0}
            data-color-share-seg={item.code}
            title={`${item.code} ${item.name} · ${item.count} 颗 · ${formatPercent(item.percent)}`}
            aria-label={`${item.code} ${item.name}，${item.count} 颗，占 ${formatPercent(item.percent)}`}
          />
        ))}
        {summary.rest && (
          <li
            className="color-share-seg color-share-rest"
            style={{ flexGrow: summary.rest.count }}
            tabIndex={0}
            data-color-share-seg="rest"
            title={`其他 ${summary.rest.colors} 色 · ${summary.rest.count} 颗 · ${formatPercent(summary.rest.percent)}`}
            aria-label={`其他 ${summary.rest.colors} 色，${summary.rest.count} 颗，占 ${formatPercent(summary.rest.percent)}`}
          />
        )}
      </ul>
      <ul className="color-share-legend">
        {summary.top.map((item) => (
          <li key={item.code}>
            <span className="swatch" style={{ backgroundColor: item.hex }} aria-hidden="true" />
            <strong>{item.code}</strong>
            <small>{formatPercent(item.percent)}</small>
          </li>
        ))}
        {summary.rest && (
          <li>
            <span className="swatch color-share-rest" aria-hidden="true" />
            <strong>其他</strong>
            <small>{formatPercent(summary.rest.percent)}</small>
          </li>
        )}
      </ul>
    </div>
  );
}
