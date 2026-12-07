import { useState } from "react";
import { compareColorCodes } from "@engine/sheetLayout";
import { normalizeCode } from "../../lib/palette";
import type { ReviewEvidenceRow } from "../../lib/recognize/reviewEvidence";
import type { LegendCorrections } from "../../lib/recognize/legendCorrection";
import { parseCountDraft } from "./countEdit";
import "./LegendCorrectionEditor.css";

/**
 * 「校正图例」：两个识别页共用。选色号、输入图例上印的数量（绝对数量；0 = 从采用量移除），
 * 同时采用。原识别图例和网格读数始终保留，可逐项撤回；来源标“人工”，不等于印刷已核实。
 */
export default function LegendCorrectionEditor({ rows, corrections, onSet, onUndo, onUndoAll }: {
  rows: ReviewEvidenceRow[];
  corrections: LegendCorrections;
  /** ocr = 原识别读到的图例数量（没读到为 null） */
  onSet: (code: string, value: number, ocr: number | null) => void;
  onUndo: (code: string) => void;
  onUndoAll: () => void;
}) {
  const [code, setCode] = useState("");
  const [qty, setQty] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const done = Object.keys(corrections).sort(compareColorCodes);
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const normalized = normalizeCode(code);
  const known = normalized ? byCode.get(normalized) : undefined;
  const originalLegend = known?.correction ? known.correction.ocr : known?.legend ?? null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!normalized) { setNotice(""); setError(`“${code.trim() || "空"}”不是有效的 MARD 色号`); return; }
    const parsed = parseCountDraft(qty);
    if (!parsed.ok) { setNotice(""); setError("数量要填非负整数，0 表示从采用量里移除"); return; }
    setError("");
    onSet(normalized, parsed.value, originalLegend);
    setNotice(parsed.value === 0 ? `${normalized} 已从采用量移除（来源：人工）` : `${normalized} 图例已校正为 ${parsed.value} 并采用（来源：人工）`);
    setCode(""); setQty("");
  };

  return (
    <details className="legend-fix" open={done.length > 0 || undefined}>
      <summary>校正图例{done.length ? `（已人工校正 ${done.length} 处）` : ""}</summary>
      <p className="legend-fix-hint">图例读错或漏读时，输入色号和图例上印的数量，会同时采用。0 表示从采用量里移除。原识别结果会保留，可随时撤回；这是人工校正，不算印刷已核实。</p>
      <form className="legend-fix-form" onSubmit={submit}>
        <input className="legend-fix-code" list="legend-fix-codes" value={code} onChange={(e) => setCode(e.target.value)} placeholder="色号，如 A12" aria-label="校正图例色号" autoComplete="off" />
        <datalist id="legend-fix-codes">{rows.map((row) => <option key={row.code} value={row.code} />)}</datalist>
        <input className="legend-fix-qty" type="text" inputMode="numeric" pattern="[0-9]*" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="图例数量" aria-label="校正图例数量" />
        <button type="submit" className="legend-fix-submit">设置并采用</button>
      </form>
      {known ? <p className="legend-fix-context" role="note">{normalized}：原识别图例 {originalLegend ?? "未读到"}，网格 {known.grid ?? "未读到"}，当前采用 {known.count}</p> : null}
      {error ? <p className="legend-fix-error" role="alert">{error}</p> : null}
      {!error && notice ? <p className="legend-fix-notice" role="status">{notice}</p> : null}
      {done.length ? (
        <ul className="legend-fix-list" aria-label="人工校正记录">
          {done.map((c) => {
            const item = corrections[c];
            const row = byCode.get(c);
            return (
              <li key={c}>
                <b>{c}</b>
                <span>{item.value > 0 ? `校正为 ${item.value}` : "已移出采用量"} · 原识别图例 {item.ocr ?? "未读到"} · 网格 {row?.grid ?? "未读到"} · 校正前采用 {item.prior ?? "未采用"}</span>
                <button type="button" onClick={() => onUndo(c)} aria-label={`撤回 ${c} 的人工校正`}>撤回</button>
              </li>
            );
          })}
          <li className="legend-fix-all"><button type="button" onClick={onUndoAll}>全部撤回</button></li>
        </ul>
      ) : null}
    </details>
  );
}
