import { useMemo, type ReactNode } from "react";
import { Bead, fmt } from "../ui";
import { useData } from "../../lib/db";
import { consumeRates, deliveryAlerts } from "../../lib/forecast";
import { stockByCode } from "../../lib/inventory";
import { useTransit } from "../orders/store";
import "./DeliveryAlerts.css";

/** link：面板标题行右侧的链接（总览用来放“备料预算”入口）。 */
export function DeliveryAlerts({ link }: { link?: ReactNode } = {}) {
  const { txns } = useData();
  const { transit } = useTransit();
  const rates = useMemo(() => consumeRates(txns), [txns]);
  const alerts = useMemo(() => deliveryAlerts(stockByCode(txns), rates, transit), [txns, rates, transit]);
  const row = (item: (typeof alerts)[number]) => {
    const status = item.incoming ? "在途 " + fmt(item.incoming) + " 颗" : item.urgent ? "现在下单也可能断货" : "建议现在下单";
    const tone = item.incoming ? "" : item.urgent ? " chip-iron" : " chip-amber";
    return (
      <li key={item.code} className={`da-row${item.urgent ? " is-urgent" : ""}`} data-alert-row data-code={item.code} data-urgent={item.urgent ? "1" : undefined}
        title={item.incoming ? "请核对到货日和数量" : undefined}>
        <span className="da-code"><Bead code={item.code} size={22} /><b className="code">{item.code}</b></span>
        <span className="meta da-why num">
          现货 {fmt(item.onHand)} 颗 · 日均 {Number(item.daily.toPrecision(2))} 颗 ·{item.onHand ? ` 约 ${Number(item.daysLeft.toFixed(1))} 天用完` : " 已用完"}
        </span>
        <span className={`chip${tone}`}>{status}</span>
      </li>
    );
  };
  return (
    <section className="panel da-panel" aria-labelledby="da-h">
      <div className="panel-head"><h3 id="da-h">提前下单提醒</h3>{link ?? null}</div>
      <p className="meta da-note">通常 3–5 天到货。按实际消耗速度，现货只够 5 天时提醒。</p>
      {rates.thin ? <p className="meta da-line">近 180 天有 {rates.events} 次有效消耗，满 3 次后开始估算。</p> :
        alerts.length ? <>
          <ul className="da-list">{alerts.slice(0, 5).map(row)}</ul>
          {alerts.length > 5 && <details className="da-more"><summary>其余 {alerts.length - 5} 色</summary><ul className="da-list">{alerts.slice(5).map(row)}</ul></details>}
          <div className="da-foot"><a className="meta" href="#/shopping">查看采购清单</a></div>
        </> : <p className="meta da-line">按已记录的消耗速度，暂无 5 天内用完的色号。</p>}
    </section>
  );
}
