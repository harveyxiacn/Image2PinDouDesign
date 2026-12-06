import { useMemo, useState } from "react";
import { addOwnedForCodes, setOwnedCount } from "../domain/shortfall";
import type { PaletteKit } from "../domain/paletteKits";
import type { PaletteColor } from "../domain/types";
import { IconChevronDown, IconSearch } from "./icons";
import { Segmented } from "./Segmented";

type PalettePanelProps = {
  palette: PaletteColor[];
  restrictEnabled: boolean;
  ownedCounts: Record<string, number>;
  currentDesignCodes?: Set<string>;
  kits?: PaletteKit[];
  kitId?: string;
  onKitChange?: (id: string) => void;
  // 在对话框里使用时隐藏自身标题与折叠按钮（对话框已有标题）。
  embedded?: boolean;
  onChange: (next: { restrictEnabled: boolean; ownedCounts: Record<string, number> }) => void;
};

export function PalettePanel({
  palette,
  restrictEnabled,
  ownedCounts,
  currentDesignCodes,
  kits,
  kitId,
  onKitChange,
  embedded = false,
  onChange
}: PalettePanelProps) {
  const activeKit = kits?.find((kit) => kit.id === kitId);
  const [query, setQuery] = useState("");
  const [series, setSeries] = useState<string>("all");
  // 色块：点选有/没有；清单：逐色填写颗数（按颗数管理库存）。
  const [view, setView] = useState<"grid" | "list">("grid");
  const [expandedState, setExpanded] = useState(true);
  const expanded = embedded || expandedState;

  const seriesTabs = useMemo(() => {
    const order = ["A", "B", "C", "D", "E", "F", "G", "H", "M"];
    const present = new Set<string>();
    for (const color of palette) {
      const prefix = color.code.slice(0, 1).toUpperCase();
      if (prefix) present.add(prefix);
    }
    const ordered = order.filter((letter) => present.has(letter));
    const extras = [...present].filter((letter) => !order.includes(letter)).sort();
    return [...ordered, ...extras];
  }, [palette]);

  const hasCurrentSeries = Boolean(currentDesignCodes && currentDesignCodes.size > 0);
  const effectiveSeries = (series === "used" && !hasCurrentSeries)
    || (series !== "all" && series !== "used" && !seriesTabs.includes(series))
    ? "all"
    : series;

  const visible = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed) {
      return palette.filter((color) =>
        color.code.toLowerCase().includes(trimmed) ||
        color.nameZh.toLowerCase().includes(trimmed) ||
        color.hex.toLowerCase().includes(trimmed)
      );
    }
    if (effectiveSeries === "used" && hasCurrentSeries) {
      return palette.filter((color) => currentDesignCodes!.has(color.code));
    }
    if (effectiveSeries !== "all" && effectiveSeries !== "used") {
      return palette.filter((color) => color.code.toUpperCase().startsWith(effectiveSeries));
    }
    return palette;
  }, [currentDesignCodes, effectiveSeries, hasCurrentSeries, palette, query]);

  const isOwned = (code: string): boolean => (ownedCounts[code] ?? 0) > 0;
  // 只统计当前套装内登记的色号，切换套装后数字与可用颜色保持一致。
  const registeredCount = palette.filter((color) => (ownedCounts[color.code] ?? 0) > 0).length;

  /** 每个色号至少登记为 1 颗（全选）。 */
  const allOwnedOne = (): Record<string, number> => {
    const next: Record<string, number> = {};
    for (const color of palette) {
      next[color.code] = 1;
    }
    return next;
  };

  const toggleColor = (code: string) => {
    if (!restrictEnabled) {
      return;
    }
    onChange({
      restrictEnabled,
      ownedCounts: setOwnedCount(ownedCounts, code, isOwned(code) ? 0 : 1)
    });
  };

  const selectAll = () => {
    onChange({ restrictEnabled: true, ownedCounts: allOwnedOne() });
  };

  const clearAll = () => {
    onChange({ restrictEnabled: true, ownedCounts: {} });
  };

  const invert = () => {
    const next = { ...ownedCounts };
    for (const color of palette) {
      if ((next[color.code] ?? 0) > 0) {
        delete next[color.code];
      } else {
        next[color.code] = 1;
      }
    }
    onChange({ restrictEnabled: true, ownedCounts: next });
  };

  const keepCurrentDesign = () => {
    if (!currentDesignCodes || currentDesignCodes.size === 0) {
      return;
    }
    const next: Record<string, number> = {};
    for (const code of currentDesignCodes) {
      next[code] = 1;
    }
    onChange({ restrictEnabled: true, ownedCounts: next });
  };

  /** 把当前图纸用到的色号并入库存：保留已有更大值、不删其它色。 */
  const registerCurrentDesign = () => {
    if (!currentDesignCodes || currentDesignCodes.size === 0) {
      return;
    }
    onChange({
      restrictEnabled,
      ownedCounts: addOwnedForCodes(ownedCounts, currentDesignCodes, 1)
    });
  };

  const selectedCount = restrictEnabled ? registeredCount : palette.length;
  const hasCurrent = Boolean(currentDesignCodes && currentDesignCodes.size > 0);
  const usedCount = currentDesignCodes?.size ?? 0;
  const usedPercent = palette.length > 0 ? Math.round((usedCount / palette.length) * 100) : 0;

  return (
    <section className="panel palette-panel" aria-labelledby="palette-title">
      <div className="palette-head" hidden={embedded}>
        <div className="palette-heading">
          <p className="eyebrow">Palette</p>
          <h2 id="palette-title">{activeKit ? activeKit.name : "MARD 色卡"}</h2>
        </div>
        <button
          type="button"
          className="palette-toggle"
          aria-expanded={expanded}
          aria-controls="palette-body"
          onClick={() => setExpanded((current) => !current)}
        >
          <IconChevronDown className={`palette-chevron ${expanded ? "is-open" : ""}`} />
          <span className="sr-only">{expanded ? "收起色卡" : "展开色卡"}</span>
        </button>
      </div>

      {kits && kits.length > 1 && onKitChange && (
        <label className="field palette-kit">
          <span>我的色卡套装</span>
          <select aria-label="色卡套装" value={kitId} onChange={(event) => onKitChange(event.target.value)}>
            {kits.map((kit) => (
              <option key={kit.id} value={kit.id}>{kit.name}</option>
            ))}
          </select>
          {activeKit && <small className="muted">{activeKit.description}生成图纸只使用这套里的颜色。</small>}
        </label>
      )}

      <div
        className="palette-progress"
        role="progressbar"
        aria-label="本次使用的颜色数"
        aria-valuemin={0}
        aria-valuemax={palette.length}
        aria-valuenow={usedCount}
      >
        <div className="palette-progress-track">
          <span style={{ width: `${usedPercent}%` }} />
        </div>
        <small>
          {hasCurrent
            ? `本次使用 ${usedCount} / ${palette.length} 色`
            : "生成图纸后将显示本次用到的颜色"}
        </small>
      </div>

      {expanded && (
        <div id="palette-body">
          <label className="toggle">
            <input
              type="checkbox"
              checked={restrictEnabled}
              onChange={(event) => {
                const enabled = event.target.checked;
                const nextCounts = enabled && registeredCount === 0 ? allOwnedOne() : ownedCounts;
                onChange({ restrictEnabled: enabled, ownedCounts: nextCounts });
              }}
            />
            <span>只用我手头有的色生成图纸（库存模式）</span>
          </label>

          <div className="palette-toolbar">
            <div className="palette-actions">
              <button
                type="button"
                className="button small"
                disabled={!restrictEnabled}
                onClick={selectAll}
              >
                全选
              </button>
              <button
                type="button"
                className="button small"
                disabled={!restrictEnabled}
                onClick={clearAll}
              >
                清空
              </button>
              <button
                type="button"
                className="button small"
                disabled={!restrictEnabled}
                onClick={invert}
              >
                反选
              </button>
              <button
                type="button"
                className="button small"
                disabled={!restrictEnabled || !hasCurrent}
                onClick={keepCurrentDesign}
                title="将当前图纸用到的色作为库存"
              >
                仅保留当前用色
              </button>
              <button
                type="button"
                className="button small"
                disabled={!hasCurrent}
                onClick={registerCurrentDesign}
                title="把当前图纸用到的色号记入手头库存（保留已有更大数量、不删其它色）"
              >
                项目用色记为库存
              </button>
            </div>
            <div className="palette-search-wrap">
              <IconSearch className="palette-search-icon" />
              <input
                className="palette-search"
                type="search"
                placeholder="搜索色号 / 颜色名 / HEX"
                aria-label="搜索色号 / 颜色名 / HEX"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {!query.trim() && (
              <div className="palette-series-tabs" role="tablist" aria-label="按色系筛选">
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveSeries === "all"}
                  className={`picker-tab${effectiveSeries === "all" ? " active" : ""}`}
                  onClick={() => setSeries("all")}
                >
                  全部({palette.length})
                </button>
                {hasCurrent && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={effectiveSeries === "used"}
                    className={`picker-tab${effectiveSeries === "used" ? " active" : ""}`}
                    onClick={() => setSeries("used")}
                  >
                    已用({usedCount})
                  </button>
                )}
                {seriesTabs.map((letter) => (
                  <button
                    key={letter}
                    type="button"
                    role="tab"
                    aria-selected={effectiveSeries === letter}
                    className={`picker-tab${effectiveSeries === letter ? " active" : ""}`}
                    onClick={() => setSeries(letter)}
                  >
                    {letter}系
                  </button>
                ))}
              </div>
            )}
          </div>

          <p className="muted">
            填入手头已有的豆色与颗数，图纸只会从这些色里挑。
          </p>

          {restrictEnabled && (
            <p className="palette-inventory-count">
              库存模式已登记 <strong>{selectedCount}</strong> 色。
            </p>
          )}

          <Segmented
            label="色卡显示方式"
            size="compact"
            className="palette-view-switch"
            value={view}
            options={[
              { value: "grid" as const, label: "色块" },
              { value: "list" as const, label: "库存颗数" }
            ]}
            onChange={setView}
          />

          {view === "list" ? (
            <div className="palette-stock-list" role="list" aria-label="库存颗数">
              {visible.map((color) => (
                <label key={color.code} role="listitem" className={`palette-stock-row ${(ownedCounts[color.code] ?? 0) > 0 ? "has-stock" : ""}`}>
                  <span className="swatch" style={{ backgroundColor: color.hex }} />
                  <span className="palette-stock-code">{color.code}</span>
                  <span className="palette-stock-name">{color.nameZh}{currentDesignCodes?.has(color.code) ? " · 当前图纸已用" : ""}</span>
                  <input
                    className="owned-input"
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    value={ownedCounts[color.code] ?? 0}
                    aria-label={`已有 ${color.code} ${color.nameZh} 颗数`}
                    onChange={(event) => onChange({ restrictEnabled, ownedCounts: setOwnedCount(ownedCounts, color.code, Number(event.target.value)) })}
                  />
                </label>
              ))}
              {visible.length === 0 && <p className="muted">没有匹配的颜色。</p>}
            </div>
          ) : (
          <div className="palette-grid" role="listbox" aria-label="MARD 色卡颜色" aria-multiselectable={restrictEnabled}>
            {visible.map((color) => {
              const selected = !restrictEnabled || isOwned(color.code);
              const usedInCurrent = currentDesignCodes?.has(color.code) ?? false;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-disabled={!restrictEnabled}
                  className={`palette-chip ${selected ? "selected" : "muted-chip"} ${usedInCurrent ? "in-use" : ""}`}
                  key={color.code}
                  title={`${color.code} · ${color.nameZh} · ${color.hex}${usedInCurrent ? " · 当前图纸已用" : ""}`}
                  onClick={() => toggleColor(color.code)}
                  disabled={!restrictEnabled}
                >
                  <span style={{ backgroundColor: color.hex }} />
                  <small>{color.code}</small>
                  <em>{color.nameZh}</em>
                </button>
              );
            })}
            {visible.length === 0 && (
              <p className="muted">没有匹配的颜色。</p>
            )}
          </div>
          )}
        </div>
      )}
    </section>
  );
}
