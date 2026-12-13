// 在途订单：列出已下单还没到齐的订单，到货入库 / 改数量 / 取消 / 重新打开。
import { useEffect, useState } from "react";
import { Bead, Icon, fmt } from "../ui";
import { parseFen, yuanText } from "../../lib/pricing";
import { orderPayments, paymentDifference, type PaymentHistory } from "../../lib/receiptPricing";
import { formatMoney } from "../../lib/purchase";
import {
  ORDER_STATUS_LABEL, STALE_DAYS, ageDays, isOpen, orderTitle, orderTotals, outstandingByCode, statusOf, type Order
} from "../../lib/orders";
import { cancelOne, reopenOne, useOrders } from "./store";
import { ReceiveOrderSheet } from "./ReceiveOrderSheet";
import { EditOrderSheet } from "./EditOrderSheet";
import "./orders.css";

const MAX_VISIBLE_ORDER_CHIPS = 12;

function OrderCard({ order, live, payment, now, onReceive, onEdit }: { order: Order; live: Set<string>; payment: PaymentHistory; now: number; onReceive: () => void; onEdit: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const status = statusOf(order, live);
  const open = isOpen(status);
  const estimate = parseFen(order.cost);
  const full = status === "received" && !payment.hasUnpriced;
  const actual = full ? payment.bookedFen : open ? payment.orderPaidFen : undefined;
  const t = orderTotals(order, live);
  const left = Object.entries(outstandingByCode(order, live));
  const visibleLeft = expanded || left.length <= MAX_VISIBLE_ORDER_CHIPS ? left : left.slice(0, MAX_VISIBLE_ORDER_CHIPS);
  const stale = open && ageDays(order, now) >= STALE_DAYS;
  const chipCls = status === "placed" || status === "partial" ? "chip-amber" : status === "received" ? "chip-leaf" : "";
  return (
    <li className="ord-card" data-order-id={order.id} data-order-status={status}>
      <div className="ord-head">
        <b className="ord-title">{orderTitle(order)}</b>
        <span className={`chip${chipCls ? ` ${chipCls}` : ""}`} data-order-chip>{ORDER_STATUS_LABEL[status]}</span>
        {stale ? <span className="chip chip-amber" data-order-stale>下单 {ageDays(order, now)} 天了</span> : null}
      </div>
      <p className="meta ord-sum num">
        共 {t.colors} 色 {fmt(t.beads)} 颗
        {open ? <>，<b className="ord-left num" data-order-left>还差 {fmt(t.leftBeads)} 颗</b></> : status === "received" ? "，已全部到货" : t.gotBeads ? `，已到 ${fmt(t.gotBeads)} 颗` : ""}
        {order.cost !== undefined ? ` · 预计 ${formatMoney(order.cost)}` : ""}
      </p>
      {payment.hasReceipts && (
        <p className="meta num ord-paid" data-order-paid>
          {actual ? <>
            <b>{open ? "整单实付" : "实付"} {yuanText(actual)}</b>
            {estimate && ` · ${paymentDifference(actual, estimate)}`}
            {open && ` · 已入账 ${yuanText(payment.bookedFen)}`}
          </> : payment.bookedFen > 0 ? `已入账 ${yuanText(payment.bookedFen)}` : "未记实付"}
          {payment.hasUnpriced && payment.bookedFen > 0 && " · 部分色号未记价"}
        </p>
      )}
      {order.note ? <p className="meta ord-note">{order.note}</p> : null}
      {open && left.length ? (
        <div className="ord-chips" aria-label="还没到的色号">
          {visibleLeft.map(([code, n]) => <span className="ord-chip" key={code} data-order-left-code={code}><Bead code={code} size={16} /><span className="code">{code}</span><span className="num">{fmt(n)}</span></span>)}
          {left.length > MAX_VISIBLE_ORDER_CHIPS ? (
            <button type="button" className="btn btn-sm btn-ghost ord-chips-more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
              {expanded ? "收起色号" : `展开全部 ${left.length} 色`}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="row ord-actions">
        {open ? (
          <>
            <button type="button" className="btn btn-sm btn-iron" data-order-receive onClick={onReceive} aria-label={`${orderTitle(order)} 到货入库`}><Icon name="check" size={16} />到货入库</button>
            <button type="button" className="btn btn-sm" data-order-edit onClick={onEdit} aria-label={`${orderTitle(order)} 改数量`}><Icon name="edit" size={16} />改数量</button>
            <button type="button" className="btn btn-sm btn-ghost" data-order-cancel onClick={() => { void cancelOne(order.id); }} aria-label={`${orderTitle(order)} 取消订单`}>取消订单</button>
          </>
        ) : status === "cancelled" ? (
          <button type="button" className="btn btn-sm" data-order-reopen onClick={() => { void reopenOne(order.id); }} aria-label={`${orderTitle(order)} 重新打开`}>重新打开</button>
        ) : null}
      </div>
    </li>
  );
}

export function OrdersSection() {
  const { orders, live, costs } = useOrders();
  const [receiveId, setReceiveId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | "new" | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setNow(Date.now()); }, [orders]);
  const open = orders.filter((o) => isOpen(statusOf(o, live)));
  const closed = orders.filter((o) => !isOpen(statusOf(o, live)));
  const receiving = receiveId ? orders.find((o) => o.id === receiveId) : undefined;
  const editing = editId && editId !== "new" ? orders.find((o) => o.id === editId) : undefined;
  const leftBeads = open.reduce((a, o) => a + orderTotals(o, live).leftBeads, 0);

  return (
    <section className="panel panel-pad ord-section" aria-label="在途订单" data-orders-section id="orders">
      <div className="row ord-top">
        <h2 className="ord-h">在途订单</h2>
        <span className="meta" data-orders-count>{open.length ? `${open.length} 张 · 还有 ${fmt(leftBeads)} 颗在路上` : "没有在路上的订单"}</span>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" data-order-add onClick={() => setEditId("new")}><Icon name="plus" size={16} />记一张订单</button>
      </div>
      {open.length ? (
        <ul className="ord-list">{open.map((o) => <OrderCard key={o.id} order={o} live={live} payment={orderPayments(o, live, costs)} now={now} onReceive={() => setReceiveId(o.id)} onEdit={() => setEditId(o.id)} />)}</ul>
      ) : <p className="meta ord-empty">下单后点“记为在途订单”或右上角“记一张订单”；买回来按“到货入库”，可以只收一部分。</p>}
      {closed.length ? (
        <>
          <button type="button" className="btn btn-sm btn-ghost ord-toggle" data-order-closed-toggle aria-expanded={showClosed} onClick={() => setShowClosed((v) => !v)}>{showClosed ? "收起" : "看看"}已到货 / 已取消的 {closed.length} 张</button>
          {showClosed ? <ul className="ord-list ord-closed">{closed.map((o) => <OrderCard key={o.id} order={o} live={live} payment={orderPayments(o, live, costs)} now={now} onReceive={() => undefined} onEdit={() => undefined} />)}</ul> : null}
        </>
      ) : null}
      {receiving ? <ReceiveOrderSheet order={receiving} live={live} history={orderPayments(receiving, live, costs)} onClose={() => setReceiveId(null)} /> : null}
      {editId === "new" || editing ? <EditOrderSheet order={editing} live={live} onClose={() => setEditId(null)} /> : null}
    </section>
  );
}
