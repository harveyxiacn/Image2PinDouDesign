import { useMemo, useState } from "react";
import { findBrandEquivalent, getBeadBrand, type BeadBrandId, type BrandColorMatch } from "../domain/paletteBrands";
import type { PaletteColor } from "../domain/types";
import type { StatsSourceFilter } from "../domain/projectStats";
import { ColorShareBar } from "./ColorShareBar";
import { compareColorCodes } from "../domain/sheetLayout";

type StatsTableProps = {
  title: string;
  counts: Record<string, number>;
  palette: PaletteColor[];
  action?: React.ReactNode;
  children?: React.ReactNode;
  ownedCounts?: Record<string, number>;
  shortfall?: Record<string, number>;
  onOwnedChange?: (code: string, count: number) => void;
  sourceFilter?: StatsSourceFilter;
  sourceCount?: number;
  onSourceFilterChange?: (filter: StatsSourceFilter) => void;
  brandId?: BeadBrandId;
  onBrandChange?: (brandId: BeadBrandId) => void;
};

const sourceFilterOptions: Array<{ value: StatsSourceFilter; label: string; description: string }> = [
  { value: "all", label: "全部", description: "正式项目和本机草稿" },
  { value: "projects", label: "项目", description: "仅本次上传生成的正式项目" },
  { value: "drafts", label: "草稿", description: "仅保存在本机的草稿" }
];

const brandCompareOptions: Array<{ id: BeadBrandId; label: string }> = [
  { id: "mard", label: "MARD（原色）" },
  { id: "coco", label: "Coco / 漫漫" },
  { id: "artkal-s", label: "Artkal S/C" },
  { id: "perler", label: "Perler" },
  { id: "hama", label: "Hama" }
];

export function StatsTable({
  title,
  counts,
  palette,
  action,
  children,
  ownedCounts,
  shortfall,
  onOwnedChange,
  sourceFilter,
  sourceCount,
  onSourceFilterChange,
  brandId,
  onBrandChange
}: StatsTableProps) {
  const [internalBrandId, setInternalBrandId] = useState<BeadBrandId>("mard");
  const [sortBy, setSortBy] = useState<"code" | "quantity">("code");
  const activeBrandId = brandId ?? internalBrandId;
  const handleBrandChange = (next: BeadBrandId) => {
    if (brandId === undefined) {
      setInternalBrandId(next);
    }
    onBrandChange?.(next);
  };

  const byCode = useMemo(() => new Map(palette.map((color) => [color.code, color])), [palette]);
  const showInventory = ownedCounts !== undefined && onOwnedChange !== undefined;
  const showBrandCompare = activeBrandId !== "mard";
  const activeBrand = useMemo(() => getBeadBrand(activeBrandId), [activeBrandId]);
  const shortages = Object.entries(shortfall ?? {}).filter(([, n]) => n > 0)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const rows = useMemo(() => Object.entries(counts)
    .sort(([leftCode, leftCount], [rightCode, rightCount]) => {
      if (sortBy === "quantity" && rightCount !== leftCount) {
        return rightCount - leftCount;
      }
      return compareColorCodes(leftCode, rightCode);
    }), [counts, sortBy]);

  const brandMatches = useMemo(() => {
    const map = new Map<string, BrandColorMatch>();
    if (!showBrandCompare) return map;
    for (const [code] of rows) {
      const color = byCode.get(code);
      if (color) {
        map.set(code, findBrandEquivalent(color, activeBrandId));
      }
    }
    return map;
  }, [activeBrandId, byCode, rows, showBrandCompare]);

  return (
    <section className="panel stats-panel" aria-labelledby={`${title}-title`}>
      <div className="section-header">
        <div>
          <p className="eyebrow">Stats</p>
          <h2 id={`${title}-title`}>{title}</h2>
        </div>
        <div className="stats-header-actions">
          {rows.length > 0 && (
            <div className="stats-source-filter" role="group" aria-label={`${title}排序`}>
              <button type="button" aria-pressed={sortBy === "code"} onClick={() => setSortBy("code")}>色号 A–Z</button>
              <button type="button" aria-pressed={sortBy === "quantity"} onClick={() => setSortBy("quantity")}>数量从多到少</button>
            </div>
          )}
          <label className="stats-brand-select">
            <span>色卡对照</span>
            <select
              aria-label={`${title}色卡对照`}
              value={activeBrandId}
              onChange={(event) => handleBrandChange(event.target.value as BeadBrandId)}
            >
              {brandCompareOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
          {sourceFilter && onSourceFilterChange && (
            <div
              className="stats-source-filter"
              role="group"
              aria-label={`统计口径，当前为${sourceFilterOptions.find((option) => option.value === sourceFilter)?.description ?? "全部"}`}
            >
              {sourceFilterOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={sourceFilter === option.value}
                  title={option.description}
                  onClick={() => onSourceFilterChange(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {action}
        </div>
      </div>

      {sourceFilter && (
        <p className="stats-scope-note" aria-live="polite">
          {sourceFilterOptions.find((option) => option.value === sourceFilter)?.description}，共 {sourceCount ?? 0} 张图纸。缺口、估价和导出都会随筛选更新。
        </p>
      )}

      {children}

      {showBrandCompare && (
        <p className="stats-scope-note" aria-live="polite">
          已开启「{activeBrand.name}」对照，通过 CIEDE2000 匹配最接近色号；色差 ΔE 越低越接近（≤ 5 为极接近）。
        </p>
      )}

      {showInventory && shortfall && rows.length > 0 && (
        shortages.length ? <details className="stats-shortages">
          <summary>还缺 {shortages.length} 色，共 {shortages.reduce((sum, [, n]) => sum + n, 0).toLocaleString()} 颗</summary>
          <ul>{shortages.map(([code, n]) => <li key={code}>{code} · {n.toLocaleString()} 颗</li>)}</ul>
        </details> : <p className="stats-scope-note">图纸原始用量已备齐，未计损耗和预留。</p>
      )}
      {rows.length === 0 ? (
        <p className="muted" data-stats-empty>
          {sourceFilter === "drafts"
            ? "还没有本机草稿。点图纸区的「保存本机草稿」后会出现在这里。"
            : sourceFilter === "projects"
              ? "还没有正式项目。上传图片生成图纸后会出现在这里。"
              : "图纸生成后，这里显示每种颜色用了多少颗。"}
        </p>
      ) : (
        <>
        <ColorShareBar counts={counts} palette={palette} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>颜色</th>
                <th aria-sort={sortBy === "code" ? "ascending" : undefined}>色号</th>
                {showBrandCompare && <th>对照色号</th>}
                <th className="col-hex">HEX</th>
                <th className="col-num" aria-sort={sortBy === "quantity" ? "descending" : undefined}>数量</th>
                {showInventory && (
                  <>
                    <th className="col-num">已有</th>
                    <th className="col-num">差缺</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map(([code, count]) => {
                const color = byCode.get(code);
                const match = showBrandCompare ? brandMatches.get(code) : undefined;
                const owned = ownedCounts?.[code] ?? 0;
                const missing = shortfall
                  ? (shortfall[code] ?? 0)
                  : Math.max(0, count - owned);
                return (
                  <tr key={code}>
                    <td>
                      <span className="swatch" style={{ backgroundColor: color?.hex ?? "#ddd" }} />
                      {color?.nameZh ?? code}
                    </td>
                    <td>{code}</td>
                    {showBrandCompare && (
                      <td className="brand-match-cell">
                        {match ? (
                          <span
                            className="brand-match-value"
                            title={`${activeBrand.name} ${match.targetCode} ${match.targetName} · CIEDE2000 ΔE ${match.deltaE}（色差越低越接近）`}
                          >
                            <span className="swatch" style={{ backgroundColor: match.targetHex }} />
                            <strong>{match.targetCode}</strong>
                            <span className={`brand-delta ${match.deltaE <= 5 ? "is-close" : match.deltaE > 12 ? "is-far" : ""}`}>
                              ΔE {match.deltaE.toFixed(1)}
                            </span>
                          </span>
                        ) : "—"}
                      </td>
                    )}
                    <td className="mono col-hex">{color?.hex ?? "-"}</td>
                    <td className="col-num">{count.toLocaleString()}</td>
                    {showInventory && (
                      <>
                        <td className="col-num">
                          <input
                            className="owned-input"
                            type="number"
                            min={0}
                            step={1}
                            value={owned}
                            aria-label={`已有 ${code} ${color?.nameZh ?? ""}`.trim()}
                            onChange={(event) => onOwnedChange(code, Number(event.target.value))}
                          />
                        </td>
                        <td className={`col-num ${missing > 0 ? "shortfall-positive" : "shortfall-zero"}`}>
                          {missing > 0 ? missing.toLocaleString() : "—"}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </section>
  );
}
