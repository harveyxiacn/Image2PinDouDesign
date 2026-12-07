import type { Counts } from "../../lib/model";
import { totalOf } from "../../lib/model";
import { compareCodes } from "../../lib/inventory";
import { compareCodes as compareNaturalCodes } from "../../lib/build";
import { BeadCode, fmt } from "../ui";
import type { CountSort } from "./CountSortToggle";
import "./pattern.css";

/** 详情页用量表：每份 / ×份数 / 库存 / 缺口。缺口用熨斗红。点击一行高亮该色。 */
export default function DetailTable({ counts, copies, stock, inventoryReady, focusCode, onPick, sortBy = "code" }: {
  counts: Counts; copies: number; stock: Counts; /** false = 还没录入过库存，0 不代表缺货 */ inventoryReady: boolean; focusCode: string | null; onPick: (code: string) => void; sortBy?: CountSort;
}) {
  const codes = Object.keys(counts).filter((c) => counts[c] > 0).sort(sortBy === "code" ? compareNaturalCodes : (a, b) => counts[b] - counts[a] || compareCodes(a, b));
  const multi = copies > 1;
  let shortColors = 0;
  const rows = codes.map((c) => {
    const need = counts[c] * copies;
    const have = Math.max(0, stock[c] ?? 0);
    const gap = Math.max(0, need - have);
    if (gap && inventoryReady) shortColors++;
    return { c, need, have, gap };
  });
  return (
    <div className="pt-counts">
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th aria-sort={sortBy === "code" ? "ascending" : undefined}>色号</th><th className="r" aria-sort={sortBy === "quantity" ? "descending" : undefined}>每份</th>{multi ? <th className="r">×{copies}</th> : null}<th className="r">库存</th><th className="r">缺口</th></tr></thead>
          <tbody>
            {rows.map(({ c, need, have, gap }) => (
              <tr key={c} data-click="true" data-focus={focusCode === c} onClick={() => onPick(c)}>
                <td><button type="button" className="pt-pick" aria-pressed={focusCode === c} aria-label={`${focusCode === c ? "取消高亮" : "高亮"} ${c}`} onClick={(e) => { e.stopPropagation(); onPick(c); }}><BeadCode code={c} showName /></button></td>
                <td className="r num">{fmt(counts[c])}</td>
                {multi ? <td className="r num">{fmt(need)}</td> : null}
                <td className="r num">{fmt(have)}</td>
                <td className="r num" style={!inventoryReady ? { color: "var(--ink-4)" } : gap ? { color: "var(--iron-ink)", fontWeight: 600 } : { color: "var(--ink-4)" }}>{!inventoryReady ? "未入库" : gap ? `缺 ${fmt(gap)}` : "够"}</td>
              </tr>
            ))}
            {!rows.length ? <tr><td colSpan={5} className="meta" style={{ textAlign: "center", padding: 20 }}>还没有用量，点“编辑用量”添加</td></tr> : null}
          </tbody>
          <tfoot><tr><td className="meta">{rows.length} 色{!inventoryReady ? "，库存未录入" : shortColors ? `，缺 ${shortColors} 色` : ""}</td><td className="r num"><b>{fmt(totalOf(counts))}</b></td>{multi ? <td className="r num"><b>{fmt(totalOf(counts) * copies)}</b></td> : null}<td /><td /></tr></tfoot>
        </table>
      </div>
    </div>
  );
}
