// 压箱底的颜色：很久没动、也没有计划要用的库存。每行点开色号详情。
import { Bead, fmt } from "../ui";
import type { SlowMover } from "../../lib/colorStats";

const yuan = (n: number) => `¥${n.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;

export function SlowMovers({ rows, onOpen }: { rows: SlowMover[]; onOpen: (code: string) => void }) {
  const shown = rows.slice(0, 10);
  return (
    <div>
      <ol className="ins-slow" data-slow-list aria-label="压箱底的颜色，按估值从高到低">
        {shown.map((r) => (
          <li key={r.code}>
            <button type="button" className="ins-slow-row" data-slow-code={r.code} onClick={() => onOpen(r.code)} aria-label={`${r.code}，库存 ${fmt(r.stock)} 颗，${r.idleDays} 天没动，点开看详情`}>
              <span className="ins-bar-code"><Bead code={r.code} size={18} /><span className="code">{r.code}</span></span>
              <span className="meta num">{fmt(r.stock)} 颗 · {r.idleDays} 天没动</span>
              <span className="num ins-slow-val">{r.value == null ? "没有价格" : `${r.estimated ? "约 " : ""}${yuan(r.value)}`}</span>
            </button>
          </li>
        ))}
      </ol>
      {rows.length > shown.length ? <p className="meta">另有 {rows.length - shown.length} 个色号未列出。</p> : null}
      {rows.some((r) => r.estimated) ? <p className="meta">“约”表示这个色号没记过价格，按全部入库的平均单价估算。</p> : null}
    </div>
  );
}
