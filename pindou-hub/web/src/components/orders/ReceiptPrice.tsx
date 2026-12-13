import { useId, useState } from "react";
import { parseFen, perThousandText, yuanText } from "../../lib/pricing";
import { paymentDifference, priceReceipt, type PaymentHistory, type PaymentScope, type ReceiptRow } from "../../lib/receiptPricing";
import { fmt } from "../ui";

export function useReceiptPrice(rows: ReceiptRow[], history?: PaymentHistory) {
  const canUseOrder = history && !history.hasUnpriced;
  const [choice, setChoice] = useState<PaymentScope>(history?.hasReceipts && !history.orderPaidFen ? "batch" : "order");
  const scope = canUseOrder ? choice : "batch";
  const [amounts, setAmounts] = useState(() => ({
    batch: "",
    order: history?.orderPaidFen ? (history.orderPaidFen / 100).toFixed(2) : ""
  }));
  const total = amounts[scope];
  const setTotal = (value: string) => setAmounts((prev) => ({ ...prev, [scope]: value }));
  const price = priceReceipt(rows, total, scope, history);
  return { history, scope, total, setTotal, setChoice, price };
}

export function ReceiptPrice({ payment, estimate }: {
  payment: ReturnType<typeof useReceiptPrice>;
  estimate?: number;
}) {
  const hintId = useId();
  const { history, scope, total, setTotal, setChoice, price } = payment;
  const { beads, remainingQty, bookedFen, futureFen, totalFen, partialPrice, error } = price;
  const order = scope === "order";
  const hasSplit = remainingQty > 0 || history?.hasReceipts;
  const estimateFen = parseFen(estimate);
  const comparable = estimateFen && (order || !hasSplit) ? estimateFen : undefined;
  const average = !partialPrice && perThousandText(bookedFen, beads);
  return (
    <div className="ord-payment">
      {history && hasSplit && !history.hasUnpriced && !history.orderPaidFen && (
        <div className="seg" role="group" aria-label="实付金额范围">
          <button type="button" aria-pressed={order} onClick={() => setChoice("order")}>整单实付</button>
          <button type="button" aria-pressed={!order} onClick={() => setChoice("batch")}>仅本批实付</button>
        </div>
      )}
      <label className="field">
        <span>{order ? "实际下单总价" : "本次到货实付"}（元{history?.orderPaidFen && order ? "" : "，选填"}）</span>
        <input className="input num" type="text" inputMode="decimal" autoComplete="off" placeholder="优惠后实际支付金额，含运费"
          data-order-receive-total={history ? "" : undefined} data-receive-total={history ? undefined : ""}
          value={total} onChange={(e) => setTotal(e.target.value)} aria-invalid={!!error} aria-describedby={hintId} />
      </label>
      {estimateFen !== undefined && (
        <div className="row meta num">
          <span>下单预估 {yuanText(estimateFen)}{!error && totalFen && comparable ? ` · ${paymentDifference(totalFen, comparable)}` : ""}</span>
          {comparable && !total && <button type="button" className="btn btn-ghost btn-sm"
            onClick={() => setTotal((comparable / 100).toFixed(2))}>按预估填入</button>}
        </div>
      )}
      {history?.hasUnpriced ? (
        <p className="meta" id={hintId}>之前的到货还有未记价的色号，请只填本批实付。之前的价格可在「记录」里补填。</p>
      ) : order && hasSplit ? (
        <p className="meta" id={hintId}>整单实付只填一次，分批到货按颗数分摊。{history?.hasReceipts && `之前已计入 ${yuanText(history.bookedFen)}。`}</p>
      ) : (
        <p className="meta" id={hintId}>{!order && hasSplit ? "分批收货只填本次金额。" : ""}可单独填写部分色号的金额，其余按颗数分摊。全部留空则不记价格。</p>
      )}
      {error ? <div className="notice iron" role="alert">{error}</div> : beads > 0 && (bookedFen > 0 || totalFen !== undefined) ? (
        <div className="notice leaf num" role="status" data-price-summary>
          <b data-receipt-booked>本次入账 {yuanText(bookedFen)}</b>
          {average && ` · ${average}`}{partialPrice && "（部分色号未记价）"}
          {futureFen !== undefined && remainingQty > 0 && `，剩下 ${fmt(remainingQty)} 颗待分摊 ${yuanText(futureFen)}`}
        </div>
      ) : null}
    </div>
  );
}
