// 成本与库存估值：把入库时记录的价格汇总成“仓里现在值多少钱、每件作品大概花多少”。
// 只统计有价格的入库流水；没有价格时不算 0，而是提示去补填，避免给出误导性的数字。
import { Bead, fmt } from "../ui";
import type { CostStats } from "../../lib/patternCost";
import { InsightEmpty } from "./Panel";
import "./CostPanel.css";

const yuan = (value: number) => `¥${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function CostPanel({ stats }: { stats: CostStats }) {
  if (!stats.hasPricing) {
    return (
      <InsightEmpty
        title="还没有价格记录"
        text="入库时填一下这次花了多少钱，或在记录页给旧批次补填价格，这里会显示库存估值、平均价和每件作品的材料成本。"
        href="#/history"
        action="去记录页补价格"
      />
    );
  }

  const coverage = Math.round(stats.stockCoverage * 100);
  return (
    <div data-cost-panel>
      <ul className="ins-tiles cost-tiles">
        <li className="ins-tile leaf">
          <span className="label">库存估值</span>
          <b className="num" data-cost-stock-value>{yuan(stats.stockValue)}</b>
          <span className="meta num">{fmt(stats.stockBeads)} 颗 · {fmt(stats.stockColors)} 色</span>
        </li>
        <li className="ins-tile">
          <span className="label">累计采购</span>
          <b className="num" data-cost-spent>{yuan(stats.totalSpent)}</b>
          <span className="meta num">{fmt(stats.purchasedBeads)} 颗{stats.avgPerThousand != null ? ` · ${yuan(stats.avgPerThousand)}/千颗` : ""}</span>
        </li>
        <li className={`ins-tile${stats.avgCostPerWork == null ? "" : " amber"}`}>
          <span className="label">每件作品</span>
          <b className="num" data-cost-per-work>{stats.avgCostPerWork == null ? "—" : yuan(stats.avgCostPerWork)}</b>
          <span className="meta">{stats.completedWorks ? `${fmt(stats.completedWorks)} 件已完成 · 共 ${yuan(stats.completedCost)}` : "还没有已完成的作品"}</span>
        </li>
      </ul>

      <p className="meta cost-coverage">
        {coverage >= 100
          ? "库存颗数全部按各自色号的入库加权均价估值。"
          : `其中 ${coverage}% 的库存颗数按本色号自己的入库价估值，其余用全站均价兜底；补填对应色号的入库价格会更准。`}
      </p>

      {stats.topColors.length ? (
        <details className="ins-table cost-top">
          <summary>库存里最值钱的色号</summary>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">按库存估值排序的色号</caption>
              <thead><tr><th scope="col">色号</th><th scope="col" className="r">库存</th><th scope="col" className="r">均价/颗</th><th scope="col" className="r">估值</th></tr></thead>
              <tbody>
                {stats.topColors.map((row) => (
                  <tr key={row.code}>
                    <th scope="row"><span className="ins-bar-code"><Bead code={row.code} size={18} /><span className="code">{row.code}</span></span></th>
                    <td className="r num">{fmt(row.stock)}</td>
                    <td className="r num">¥{row.unitPrice.toFixed(4)}</td>
                    <td className="r num">{yuan(row.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </div>
  );
}
