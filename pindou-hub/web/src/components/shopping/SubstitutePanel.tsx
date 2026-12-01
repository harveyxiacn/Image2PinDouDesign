// 采购清单：少量缺口可以用相近色代替。只管展示和采用/撤销，不改任何图纸。
import { useState } from "react";
import { Bead, fmt } from "../ui";
import type { SubstituteSuggestion } from "../../lib/substitute";
import "./SubstitutePanel.css";

export function SubstitutePanel({ suggestions, summary, onAccept, onAcceptAll }: {
  suggestions: SubstituteSuggestion[];
  summary: string;
  onAccept: (s: SubstituteSuggestion) => void;
  onAcceptAll: () => void;
}) {
  const [open, setOpen] = useState(false);
  const pending = suggestions.filter((s) => !s.locked);
  return (
    <section className="panel panel-pad sub-panel" aria-label="少量缺口可以用相近色代替" data-substitute-panel>
      <div className="sub-head">
        <div className="sub-title">
          <b>少量缺口可以用相近色代替</b>
          <p className="meta">{summary}</p>
        </div>
        <div className="row sub-btns">
          {pending.length ? <button type="button" className="btn btn-sm" data-substitute-accept-all onClick={onAcceptAll}>全部采用</button> : null}
          <button type="button" className="btn btn-sm btn-ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "收起" : `查看 ${suggestions.length} 项`}</button>
        </div>
      </div>
      {open ? (
        <ul className="sub-list">
          {suggestions.map((s) => (
            <li key={s.code} className="sub-row" data-substitute-row data-code={s.code} data-accepted={s.locked}>
              <span className="sub-pair">
                <span className="bead-code"><Bead code={s.code} size={26} /><span className="code">{s.code}</span></span>
                <span className="meta sub-arrow" aria-hidden="true">→</span>
                <span className="bead-code"><Bead code={s.to} size={26} /><span className="code">{s.to}</span></span>
              </span>
              <span className="sub-text">缺 {fmt(s.shortfall)} 颗 → 用 {s.to} 代替（{s.label}，有富余 {fmt(s.spare)} 颗）</span>
              {s.locked
                ? <span className="chip chip-leaf sub-done">已采用</span>
                : <button type="button" className="btn btn-sm" data-substitute-accept aria-label={`${s.code} 用 ${s.to} 代替`} onClick={() => onAccept(s)}>用它代替</button>}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
