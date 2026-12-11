import { useState } from "react";
import { Bead, fmt } from "../ui";
import type { FastMoversResult } from "../../lib/fastMovers";
import "./stock.css";

/**
 * 已完成拼豆的高消耗色号速览条（复用于豆盒库存页和采购清单页）。
 * 展示高消耗色号的累计消耗 / 月均速度 / 出现在几张已完成图纸 / 现货余量，
 * 并把“已完成但未扣库存”的图纸单独提示，绝不静默混入统计。
 */
export function FastMoversBar({
  result,
  onOpenCode,
  compact = false
}: {
  result: FastMoversResult;
  onOpenCode?: (code: string) => void;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (result.source === "none" && !result.unconsumedDone.length) return null;

  const list = result.fast.length ? result.fast : result.all.slice(0, 8);
  const limit = compact ? 6 : 8;
  const shown = expanded ? list : list.slice(0, limit);
  const hasMore = list.length > limit;

  return (
    <section className="panel sk-fast-bar" aria-label="已完成拼豆消耗最快的色号" data-fast-movers>
      <div className="sk-fast-head">
        <div className="sk-fast-title">
          <b>{result.fast.length ? `消耗最快的 ${result.fast.length} 个色号` : "已完成拼豆消耗排行"}</b>
          <span className="meta">{result.basis}</span>
        </div>
        {hasMore ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "收起" : `展开全部 ${list.length} 色`}
          </button>
        ) : null}
      </div>

      {shown.length ? (
        <div className="sk-fast-list" role="list">
          {shown.map((row) => {
            const inner = (
              <>
                <span className="sk-fast-top">
                  <Bead code={row.code} size={20} />
                  <span className="code">{row.code}</span>
                  {row.isFast ? <span className="chip chip-amber sk-fast-tag">消耗快</span> : null}
                </span>
                <span className="sk-fast-stat num">
                  {row.perMonth !== null ? (
                    <>月均 <b>{fmt(Math.round(row.perMonth))}</b> 颗</>
                  ) : (
                    <>已用 <b>{fmt(row.consumed)}</b> 颗</>
                  )}
                </span>
                <span className="meta num sk-fast-sub">
                  {row.donePatterns > 0 ? `${row.donePatterns}/${result.doneTotal} 张完工` : `${row.consumeEvents} 次消耗`}
                  {" · "}现货 {fmt(row.stock)}
                  {row.daysOfCover !== null ? (row.daysOfCover === 0 ? "（已空）" : `（约${row.daysOfCover}天）`) : ""}
                </span>
              </>
            );
            return onOpenCode ? (
              <button
                key={row.code}
                type="button"
                role="listitem"
                className={`sk-fast-item pressable${row.isFast ? " is-fast" : ""}`}
                onClick={() => onOpenCode(row.code)}
                title={row.reason}
                data-fast-code={row.code}
              >
                {inner}
              </button>
            ) : (
              <div
                key={row.code}
                role="listitem"
                className={`sk-fast-item${row.isFast ? " is-fast" : ""}`}
                title={row.reason}
                data-fast-code={row.code}
              >
                {inner}
              </div>
            );
          })}
        </div>
      ) : null}

      {result.unconsumedDone.length ? (
        <p className="meta sk-fast-warn" data-unconsumed-done>
          {result.source === "done-patterns"
            ? `提示：以上暂按已完成图纸用量统计，其中 ${result.unconsumedDone.length} 张图纸尚未扣减库存，可点进图纸补扣：`
            : `提示：另有 ${result.unconsumedDone.length} 张已完成图纸尚未扣库存（未计入以上消耗）：`}
          {result.unconsumedDone.slice(0, 4).map((p, idx) => (
            <span key={p.id}>
              {idx > 0 ? "、" : ""}
              <a href={`#/pattern/${p.id}`}>{p.name}</a>（{fmt(p.beads)} 颗）
            </span>
          ))}
          {result.unconsumedDone.length > 4 ? " 等" : ""}。
        </p>
      ) : null}
    </section>
  );
}
