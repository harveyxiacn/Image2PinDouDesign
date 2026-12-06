import { useEffect, useMemo, useRef, useState } from "react";
import type { PaletteColor } from "../domain/types";

type ColorPickerPopoverProps = {
  palette: PaletteColor[];
  value: string;
  usedCounts?: Record<string, number>;
  onChange: (code: string) => void;
};

const SERIES_TABS = ["used", "all", "A", "B", "C", "D", "E", "F", "G", "H", "M"] as const;

function contrastText(hex: string): string {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
  const g = Number.parseInt(clean.slice(2, 4), 16) || 0;
  const b = Number.parseInt(clean.slice(4, 6), 16) || 0;
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#0f172a" : "#ffffff";
}

export function ColorPickerPopover({ palette, value, usedCounts = {}, onChange }: ColorPickerPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [series, setSeries] = useState<(typeof SERIES_TABS)[number]>("used");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef(false);

  const closePopover = (returnFocus: boolean) => {
    returnFocusRef.current = returnFocus;
    setOpen(false);
  };

  useEffect(() => {
    if (open) {
      const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)")?.matches;
      if (!coarse) searchRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        closePopover(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const usedEntries = useMemo(
    () => Object.entries(usedCounts).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]),
    [usedCounts]
  );
  const usedSet = useMemo(() => new Set(usedEntries.map(([code]) => code)), [usedEntries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = palette;
    if (q) {
      list = palette.filter((c) => c.code.toLowerCase().includes(q) || c.nameZh.toLowerCase().includes(q));
    } else if (series === "used" && usedSet.size > 0) {
      const byCode = new Map(palette.map((c) => [c.code, c]));
      list = usedEntries.map(([code]) => byCode.get(code)).filter((c): c is PaletteColor => Boolean(c));
    } else if (series !== "all" && series !== "used") {
      list = palette.filter((c) => c.code.startsWith(series));
    }
    return list;
  }, [palette, query, series, usedEntries, usedSet]);

  const active = palette.find((c) => c.code === value);

  return (
    <div className="visual-color-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="button small visual-picker-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="打开可视化 291 色色板（支持搜索与按色系筛选）"
      >
        <span className="swatch-dot" style={{ backgroundColor: active?.hex ?? "#000" }} />
        <span>色板挑选（{value}）</span>
      </button>

      {open && (
        <div className="visual-picker-panel" role="dialog" aria-label="拼豆色板选择器">
          <div className="visual-picker-head">
            <input
              ref={searchRef}
              type="search"
              className="visual-picker-search"
              placeholder="搜索色号或名称（如 H7、浅粉）"
              aria-label="搜索色号或名称"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="link-button" onClick={() => closePopover(true)}>收起</button>
          </div>
          {!query.trim() && (
            <div className="visual-picker-tabs" role="tablist" aria-label="色系筛选">
              {SERIES_TABS.map((tab) => {
                if (tab === "used" && usedSet.size === 0) return null;
                const label = tab === "used" ? `已用(${usedSet.size})` : tab === "all" ? "全部" : `${tab}系`;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={series === tab}
                    className={`picker-tab${series === tab ? " active" : ""}`}
                    onClick={() => setSeries(tab)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="visual-picker-grid">
            {filtered.map((color) => {
              const count = usedCounts[color.code];
              return (
                <button
                  key={color.code}
                  type="button"
                  className={`picker-swatch${color.code === value ? " selected" : ""}`}
                  style={{ backgroundColor: color.hex, color: contrastText(color.hex) }}
                  title={`${color.code} · ${color.nameZh}${count ? `（当前图 ${count} 颗）` : ""}`}
                  onClick={() => {
                    onChange(color.code);
                    closePopover(true);
                  }}
                >
                  <strong>{color.code}</strong>
                  {count ? <small>{count}</small> : null}
                </button>
              );
            })}
            {filtered.length === 0 && <p className="picker-empty">未找到匹配色号</p>}
          </div>
        </div>
      )}
    </div>
  );
}
