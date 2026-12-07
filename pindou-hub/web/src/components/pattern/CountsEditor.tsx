import React, { useState } from "react";
import type { Counts } from "../../lib/model";
import { totalOf } from "../../lib/model";
import { compareCodes } from "../../lib/inventory";
import { compareCodes as compareAlphanumericCodes } from "../../lib/build";
import { colorOf, normalizeCode } from "../../lib/palette";
import { BeadCode, DiffNumber, Icon, fmt } from "../ui";
import type { ReviewEvidenceRow } from "../../lib/recognize/reviewEvidence";
import "./pattern.css";

/** 与下方图例用量的逐色核对结果（assistant 的 checks） */
export type CheckMap = Record<string, { status: "ok" | "short" | "over" | "no-legend"; delta: number; legend?: number | null; read?: number; source?: "legend" | "grid" | "cell" | "both" | "total-fit" }>;
export type DiffMap = Record<string, { legend: number; grid: number }>;

/** 可编辑的色号用量表。diff 提供时标出图例与网格不一致的色号。 */
export default function CountsEditor({ counts, onChange, diff, checks, evidenceRows, visibleCodes, readOnly, focusCode, onPick, stagger, sortBy = "quantity" }: {
  sortBy?: "code" | "quantity";
  counts: Counts; onChange?: (next: Counts) => void; diff?: DiffMap | null; checks?: CheckMap | null;
  /** 图例、网格与最终用量的逐色证据。图例或网格读不到时保持 null。 */
  evidenceRows?: ReviewEvidenceRow[];
  /** 显示哪些色号，筛选不会改变最终采用用量或合计。 */
  visibleCodes?: string[];
  readOnly?: boolean; focusCode?: string | null; onPick?: (code: string) => void;
  /** 结果刚出来时让行依次浮现（每行 ≤30ms，总时长封顶）；减少动态时无动画 */
  stagger?: boolean;
}) {
  const [code, setCode] = useState("");
  const [count, setCount] = useState("");
  const [error, setError] = useState("");
  const hasChecks = !!checks && Object.keys(checks).length > 0;
  const evidenceByCode = new Map(evidenceRows?.map((row) => [row.code, row]));
  const showEvidence = evidenceRows ? evidenceRows.some((row) => row.legend !== null || row.grid !== null) : !!diff;
  const showAdoption = evidenceRows ? true : hasChecks;
  const columns = 1 + (showEvidence ? 2 : 0) + (showAdoption ? 1 : 0) + 1 + (readOnly ? 0 : 1);
  const allCodes = new Set([...Object.keys(counts), ...(evidenceRows?.map((row) => row.code) ?? [])]);
  const requested = visibleCodes ? new Set(visibleCodes) : null;
  const codes = [...allCodes].filter((code) => !requested || requested.has(code)).sort(sortBy === "code"
    ? compareAlphanumericCodes
    : (a, b) => ((counts[b] ?? evidenceByCode.get(b)?.count ?? 0) - (counts[a] ?? evidenceByCode.get(a)?.count ?? 0)) || compareCodes(a, b));
  const set = (c: string, n: number) => onChange?.({ ...counts, [c]: Math.max(0, Math.round(n) || 0) });
  const remove = (c: string) => { const next = { ...counts }; delete next[c]; onChange?.(next); };

  const add = () => {
    const normalized = normalizeCode(code);
    if (!normalized) { setError(`“${code.trim() || "空"}”不是有效的 MARD 色号`); return; }
    const n = Math.round(Number(count));
    if (!Number.isFinite(n) || n <= 0) { setError("数量要大于 0"); return; }
    setError("");
    onChange?.({ ...counts, [normalized]: (counts[normalized] ?? 0) + n });
    setCode(""); setCount("");
  };

  return (
    <div className="pt-counts" data-review-table={evidenceRows ? "true" : undefined}>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th aria-sort={sortBy === "code" ? "ascending" : undefined}>色号</th>
              {showEvidence ? <th className="r">图例</th> : null}
              {showEvidence ? <th className="r">网格</th> : null}
              {showAdoption ? <th>采用</th> : null}
              <th className="r" aria-sort={sortBy === "quantity" ? "descending" : undefined}>数量</th>
              {!readOnly ? <th aria-label="操作" /> : null}
            </tr>
          </thead>
          <tbody>
            {codes.map((c, i) => {
              const d = diff?.[c];
              const evidence = evidenceByCode.get(c);
              const legend = evidence ? evidence.legend : d?.legend ?? null;
              const grid = evidence ? evidence.grid : d?.grid ?? null;
              const differs = legend !== null && grid !== null && legend !== grid;
              const adopted = Object.hasOwn(counts, c);
              const value = adopted ? counts[c] : "";
              const gridDelta = evidence ? evidence.delta : legend !== null && grid !== null ? grid - legend : null;
              return (
                <tr key={c} data-diff={differs} data-focus={focusCode === c} data-click={!!onPick} data-in={stagger ? "" : undefined}
                  style={stagger ? ({ "--i": Math.min(i, 12) } as React.CSSProperties) : undefined}
                  onClick={onPick ? () => onPick(c) : undefined}>
                  <td className="pt-evidence-code">
                    {onPick ? (
                      <button type="button" className="pt-pick" aria-pressed={focusCode === c} aria-label={`${focusCode === c ? "取消高亮" : "高亮"} ${c}`}
                        onClick={(e) => { e.stopPropagation(); onPick(c); }}><BeadCode code={c} showName /></button>
                    ) : <BeadCode code={c} showName />}
                    {!colorOf(c) ? <span className="chip chip-amber" style={{ marginLeft: 6 }}>未知色号</span> : null}
                    {evidence?.needsReview ? <span className="chip chip-amber pt-check-chip">待核对</span> : null}
                    {!adopted ? <span className="chip pt-check-chip">未采用</span> : null}
                    {evidence?.manualChanged ? <span className="chip pt-check-chip">已手工修改</span> : null}
                    {evidence?.needsReview ? <span className="pt-evidence-reason">{evidence.reason}</span> : null}
                    {!evidenceRows && checks?.[c] ? <CheckChip check={checks[c]} /> : null}
                    {differs && gridDelta !== null ? <span className="chip chip-amber pt-diff-chip" title="网格数量减去图例数量">网格 {signed(gridDelta)}</span> : null}
                  </td>
                  {showEvidence ? <td className="r num pt-evidence-legend">{legend === null ? "—" : fmt(legend)}</td> : null}
                  {showEvidence ? <td className="r num pt-evidence-grid">{grid === null ? "—" : fmt(grid)}</td> : null}
                  {showAdoption ? <td className="pt-evidence-source">{evidence ? <AdoptedChip adoptedFrom={evidence.adoptedFrom} /> : <SourceChip source={checks?.[c]?.source} check={checks?.[c]} adoptedCount={adopted ? counts[c] : null} />}</td> : null}
                  <td className="r pt-evidence-count">
                    {readOnly ? <span className="num">{adopted ? fmt(counts[c]) : "未采用"}</span> : (
                      <input className="input pt-num num" type="number" inputMode="numeric" min={0} placeholder="未采用" value={value} aria-label={`${c} 数量`}
                        onChange={(e) => set(c, Number(e.target.value))} onClick={(e) => e.stopPropagation()} />
                    )}
                  </td>
                  {!readOnly ? (
                    <td className="r pt-evidence-action">{adopted ? <button className="btn btn-ghost btn-sm" aria-label={`删除 ${c}`} onClick={(e) => { e.stopPropagation(); remove(c); }}><Icon name="x" /></button> : null}</td>
                  ) : null}
                </tr>
              );
            })}
            {!codes.length ? <tr><td colSpan={columns} className="meta" style={{ textAlign: "center", padding: 20 }}>{evidenceRows ? "没有待核对的色号" : "还没有用量"}</td></tr> : null}
          </tbody>
          <tfoot>
            <tr><td className="meta">显示 {codes.length} 色，共 {allCodes.size} 色</td>{showEvidence ? <td /> : null}{showEvidence ? <td /> : null}{showAdoption ? <td /> : null}<td className="r pt-evidence-total"><b><DiffNumber value={totalOf(counts)} /></b></td>{!readOnly ? <td /> : null}</tr>
          </tfoot>
        </table>
      </div>
      {!readOnly ? (
        <>
          <form className="pt-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input className="input code" placeholder="色号，如 A12" value={code} onChange={(e) => setCode(e.target.value)} aria-label="新增色号" />
            <input className="input num" type="number" inputMode="numeric" min={1} placeholder="数量" value={count} onChange={(e) => setCount(e.target.value)} aria-label="新增数量" style={{ flex: "0 1 96px" }} />
            <button className="btn btn-sm" type="submit"><Icon name="plus" />添加</button>
          </form>
          {error ? <div className="pt-err" style={{ padding: "0 12px 10px" }} role="alert">{error}</div> : null}
        </>
      ) : null}
    </div>
  );
}

const SOURCE_LABEL: Record<NonNullable<CheckMap[string]["source"]>, string> = {
  legend: "图例", grid: "网格", cell: "格内色号", both: "两者一致", "total-fit": "按总数核对"
};

function signed(value: number): string {
  return `${value > 0 ? "+" : ""}${fmt(value)}`;
}

function AdoptedChip({ adoptedFrom }: { adoptedFrom: ReviewEvidenceRow["adoptedFrom"] }) {
  const confirmed = adoptedFrom === "两者一致" || adoptedFrom === "印刷已核实";
  const unresolved = adoptedFrom === "未采用" || adoptedFrom === "待确认";
  return <span className={unresolved ? "meta" : `chip ${confirmed ? "chip-leaf" : ""}`}>{adoptedFrom}</span>;
}

function SourceChip({ source, check, adoptedCount }: { source?: CheckMap[string]["source"]; check?: CheckMap[string]; adoptedCount: number | null }) {
  if (adoptedCount === null || !source || !check) return <span className="meta">未确定</span>;
  const isLegend = check.legend !== null && adoptedCount === check.legend;
  const isGrid = check.read !== undefined && adoptedCount === check.read;
  if (source === "legend" && isLegend) return <span className="chip" title="最终数量与印刷图例相同">图例</span>;
  if ((source === "grid" || source === "cell") && isGrid) return <span className={`chip ${source === "cell" ? "chip-leaf" : ""}`} title="最终数量与网格读数相同">{SOURCE_LABEL[source]}</span>;
  if (source === "both" && isLegend && isGrid) return <span className="chip chip-leaf" title="最终数量与图例及网格读数相同">两者一致</span>;
  if (source === "total-fit" && (isLegend || isGrid)) return <span className="chip" title="最终数量按图上总数在现有证据间确定">按总数核对</span>;
  return <span className="meta">未确定</span>;
}

function CheckChip({ check }: { check: CheckMap[string] }) {
  const n = fmt(check.delta);
  if (check.status === "ok") {
    // 3% 容差内的小差异不算“完全一致”，避免同一行出现“✓ 一致”又标“≠”。
    if (check.legend != null && check.read != null && check.read !== check.legend) {
      return <span className="chip pt-check-chip" title={`图例 ${fmt(check.legend)}，当前用量 ${fmt(check.read)}，相差 ${n} 颗（在允许误差内）`}>≈ 接近</span>;
    }
    return <span className="chip chip-leaf pt-check-chip" title="与下方图例的用量完全一致">✓ 一致</span>;
  }
  if (check.status === "short") return <span className="chip chip-amber pt-check-chip" title={`比下方图例少 ${n} 颗`}>少 {n}</span>;
  if (check.status === "over") return <span className="chip chip-amber pt-check-chip" title={`比下方图例多 ${n} 颗`}>多 {n}</span>;
  return <span className="chip pt-check-chip" title="下方图例里没有这个色号">无图例</span>;
}
