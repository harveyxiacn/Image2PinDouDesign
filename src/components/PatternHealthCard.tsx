import { useMemo, useState } from "react";
import {
  analyzePatternHealth,
  applyPatternHealthFixes,
  type PatternHealth,
  type PatternHealthFix,
  type PatternHealthFixResult
} from "../domain/patternHealth";
import type { BeadDesign, PaletteColor } from "../domain/types";
import "./pattern-health.css";

type PatternHealthCardProps = {
  design: Pick<BeadDesign, "matrix">;
  palette: PaletteColor[];
  onApply: (result: PatternHealthFixResult, health: PatternHealth) => void;
};

const FIX_LABELS: Record<PatternHealthFix, string> = {
  "near-duplicate": "合并近似重色",
  "rare-color": "合并零散色",
  isolated: "清理孤豆"
};

const SEVERITY_LABELS: Record<"high" | "medium" | "low", string> = {
  high: "明显",
  medium: "建议",
  low: "可选"
};

function num(value: number): string {
  return value.toLocaleString("zh-CN");
}

function scoreLabel(score: number): string {
  if (score >= 90) return "很干净";
  if (score >= 70) return "基本没问题";
  if (score >= 50) return "可以再简化";
  return "建议先优化";
}

/** 图纸体检：找出近似重色、零散色和孤豆；用户勾选要做的优化，一次提交（可撤销）。 */
export function PatternHealthCard({ design, palette, onApply }: PatternHealthCardProps) {
  const health = useMemo(() => analyzePatternHealth(design.matrix, palette), [design.matrix, palette]);
  const [selected, setSelected] = useState<Record<PatternHealthFix, boolean>>({
    "near-duplicate": true,
    "rare-color": true,
    isolated: true
  });
  const [applying, setApplying] = useState(false);

  const fixable = health.issues.filter((issue) => issue.kind);
  const selectedKinds = fixable.filter((issue) => selected[issue.kind]).map((issue) => issue.kind);
  const canApply = selectedKinds.length > 0 && health.issues.length > 0 && !applying;
  const byCode = useMemo(() => new Map(palette.map((color) => [color.code, color])), [palette]);

  const apply = () => {
    if (!canApply) return;
    setApplying(true);
    try {
      const result = applyPatternHealthFixes(design.matrix, palette, health, selectedKinds);
      if (result.changedCells > 0) {
        onApply(result, health);
      }
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="pattern-health" aria-labelledby="pattern-health-title" data-pattern-health>
      <div className="pattern-health-head">
        <div>
          <strong id="pattern-health-title">图纸体检</strong>
          <small>只合并肉眼几乎分不出的颜色，不会改变构图。</small>
        </div>
        <div className={`pattern-health-score ${health.score >= 90 ? "good" : health.score >= 70 ? "ok" : "low"}`}>
          <b data-health-score data-testid="health-score">{health.score}</b>
          <span>{scoreLabel(health.score)}</span>
        </div>
      </div>

      <div className="pattern-health-metrics">
        <span>{num(health.totalBeads)} 颗</span>
        <span>{health.colorCount} 色</span>
        <span>{health.issues.length ? `${health.issues.length} 项可优化` : "没有发现问题"}</span>
      </div>

      {health.issues.length === 0 ? (
        <p className="pattern-health-clean">颜色数量和孤豆都控制得很好，可以直接开工。</p>
      ) : (
        <>
          <ul className="pattern-health-list">
            {health.issues.map((issue) => (
              <li key={issue.kind}>
                <label className="pattern-health-item">
                  <input
                    type="checkbox"
                    checked={selected[issue.kind]}
                    onChange={(event) => setSelected((current) => ({ ...current, [issue.kind]: event.target.checked }))}
                  />
                  <span className={`pattern-health-chip ${issue.severity}`}>{SEVERITY_LABELS[issue.severity]}</span>
                  <span className="pattern-health-copy">
                    <b>{issue.title}</b>
                    <small>{issue.detail}</small>
                  </span>
                  <span className="pattern-health-fix">{FIX_LABELS[issue.kind]}</span>
                </label>
                <div className="pattern-health-swatches" aria-hidden="true">
                  {issue.codes.slice(0, 8).map((code) => (
                    <span key={code} className="pattern-health-swatch" title={code}>
                      <i style={{ backgroundColor: byCode.get(code)?.hex ?? "#ddd" }} />
                      {code}
                    </span>
                  ))}
                  {issue.codes.length > 8 ? <span className="pattern-health-more">等 {issue.codes.length} 色</span> : null}
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="button small primary pattern-health-apply" onClick={apply} disabled={!canApply} data-health-apply>
            {applying ? "正在优化…" : `应用所选优化${selectedKinds.length ? `（${selectedKinds.length} 项）` : ""}`}
          </button>
          <p className="pattern-health-note">优化后可用 Ctrl+Z 撤销；重新生成图纸会覆盖手工修改。</p>
        </>
      )}
    </section>
  );
}
