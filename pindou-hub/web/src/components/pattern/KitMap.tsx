// 套装对照：选“用哪个套装拼”，图纸里套装外的颜色 → 套装里最接近的颜色。识别保存前和图纸详情共用。
import { useMemo } from "react";
import type { Matrix } from "../../lib/matrix";
import type { Counts } from "../../lib/model";
import { DEFAULT_KIT_ID, changedCells, kitCandidates, kitName, kitOptions, planKitMap, type KitOverrides, type KitPlan } from "../../lib/kitMap";
import { BeadCode, fmt } from "../ui";
import { MiniChart } from "./ShortageSwap";
import "./KitMap.css";

export type KitChoice = "map" | "keep";

export function useKitPlan(counts: Counts, matrix: Matrix | null | undefined, kitId: string, overrides: KitOverrides): KitPlan {
  return useMemo(() => planKitMap({ counts, matrix: matrix ?? undefined }, kitId, overrides), [counts, matrix, kitId, overrides]);
}

/** “用哪个套装拼”下拉框；默认套装在名字后标出来。 */
export function KitSelect({ value, onChange, label = "用哪个套装拼", id }: { value: string; onChange: (id: string) => void; label?: string; id?: string }) {
  return (
    <label className="km-kitrow" htmlFor={id}>
      <span>{label}</span>
      <select id={id} className="select" data-kit-select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {kitOptions(value).map((k) => <option key={k.id} value={k.id}>{k.name}{k.id === DEFAULT_KIT_ID ? "（默认）" : ""}</option>)}
      </select>
    </label>
  );
}

function labelClass(label: string): string {
  return label === "差别明显" ? "chip-amber" : label === "相近" ? "" : "chip-leaf";
}

/**
 * 套装对照块：套装外的颜色逐行列出，可改成套装里别的颜色；有两种颜色并成一种或差别明显时提醒。
 * onChoice 给了才显示“保存时换色 / 保留原色号”（只用于识别保存前）。
 */
export function KitMapBlock({ plan, matrix, onOverride, choice, onChoice, showPreview = true }: {
  plan: KitPlan; matrix?: Matrix | null; onOverride: (from: string, to: string | null) => void;
  choice?: KitChoice; onChoice?: (c: KitChoice) => void; showPreview?: boolean;
}) {
  const changed = useMemo(() => (matrix && plan.newMatrix && plan.rows.length ? changedCells(matrix, plan.newMatrix) : []), [matrix, plan.newMatrix, plan.rows.length]);
  // 换掉的格子占大多数时，红框会盖住整张图：只在换得不多时描边
  const filled = useMemo(() => (matrix ? matrix.reduce((a, row) => a + row.filter(Boolean).length, 0) : 0), [matrix]);
  const outline = changed.length > 0 && changed.length <= filled * 0.3;
  if (!plan.rows.length) return null;
  const name = kitName(plan.kitId);
  const mapping = !onChoice || choice !== "keep";
  return (
    <div className="km-block" data-kitmap data-kitmap-kit={plan.kitId} data-kitmap-colors={plan.rows.length} role="region" aria-label="套装对照">
      <div className="km-head">
        <b>套装对照</b>
        <span>图纸里 <b className="num">{plan.rows.length}</b> 色不在 {name} 里（共 <b className="num">{fmt(plan.changedBeads)}</b> 颗）</span>
      </div>
      {onChoice ? (
        <div className="seg" role="group" aria-label="保存时怎么处理套装外的颜色" data-kitmap-choice-group>
          <button type="button" aria-pressed={choice !== "keep"} data-kitmap-choice="map" onClick={() => onChoice("map")}>保存时换成套装颜色</button>
          <button type="button" aria-pressed={choice === "keep"} data-kitmap-choice="keep" onClick={() => onChoice("keep")}>保留原色号</button>
        </div>
      ) : null}
      <div className="km-rows" data-kitmap-rows>
        {plan.rows.map((r) => {
          const cands = kitCandidates(r.from, plan.kitId);
          const options = cands.some((c) => c.code === r.to) ? cands : [{ code: r.to, deltaE: r.deltaE }, ...cands];
          return (
            <div className="km-row" key={r.from} data-kitmap-row={r.from} data-kitmap-to={r.to}>
              <span className="km-pair">
                <BeadCode code={r.from} />
                <span className="km-arrow" aria-label="换成">→</span>
                <BeadCode code={r.to} />
              </span>
              <span className="km-meta"><span className="num">{fmt(r.count)}</span> 颗</span>
              <span className="km-tags">
                <span className={`chip ${labelClass(r.label)}`} title={`色差 ${r.deltaE.toFixed(1)}`}>{r.label}</span>
                {r.merge ? <span className="chip chip-amber" title="换完以后和图纸里另一种颜色用同一个色号">并入同色</span> : null}
                <select className="select km-pick" data-kitmap-pick={r.from} value={r.to} disabled={!mapping}
                  aria-label={`${r.from} 换成哪个套装色号`}
                  onChange={(e) => onOverride(r.from, e.target.value === r.auto ? null : e.target.value)}>
                  {options.map((c) => <option key={c.code} value={c.code}>{c.code}{c.code === r.auto ? "（最接近）" : ""}</option>)}
                </select>
              </span>
            </div>
          );
        })}
      </div>
      {mapping && (plan.merged || plan.noticeable) ? (
        <p className="notice" role="note" data-kitmap-warn>
          {plan.noticeable ? `${plan.noticeable} 色换后差别明显，建议看一眼对照图。` : ""}
          {plan.merged ? `${plan.merged} 个套装色号会同时接收两种以上的颜色（标“并入同色”），图案里这些颜色的区分会消失。` : ""}
        </p>
      ) : null}
      {plan.unknown.length ? <p className="meta">色卡里没有的色号不会动：{plan.unknown.map((u) => `${u.code}（${fmt(u.count)} 颗）`).join("、")}</p> : null}
      {showPreview && mapping && matrix && plan.newMatrix && changed.length ? (
        <div data-kitmap-preview>
          <div className="sw-preview" data-swap-preview>
            <figure><MiniChart matrix={matrix} changed={[]} label="换之前" /><figcaption className="meta">换之前</figcaption></figure>
            <figure><MiniChart matrix={plan.newMatrix} changed={outline ? changed : []} label="换之后" />
              <figcaption className="meta">换之后 · 换了 <span className="num">{fmt(changed.length)}</span> 格{outline ? "（红框）" : ""}</figcaption></figure>
          </div>
        </div>
      ) : null}
      <p className="meta km-preview-note">{mapping ? "换色后总颗数不变；任何时候都能在图纸详情里点“恢复原色”回到识别时的样子。" : "保留图纸上印的原色号；其中套装外的颜色需要另外买。"}</p>
    </div>
  );
}
