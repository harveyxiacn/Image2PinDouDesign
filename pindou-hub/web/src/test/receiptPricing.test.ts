import { describe, expect, it } from "vitest";
import { applyReceipt, liveBatchesFor, makeOrder, mergeOrders, normalizeOrder, revertReceipt, type Order } from "../lib/orders";
import { costStats } from "../lib/patternCost";
import { costsByBatch, orderPayments, paymentDifference, priceReceipt, type ReceiptRow } from "../lib/receiptPricing";
import { purchaseTxns, repriceTxns } from "../lib/stockview";
import type { Txn } from "../lib/model";

const row = (code: string, qty = 1200, amt = ""): ReceiptRow => ({ code, due: qty, q: String(qty), on: true, amt });
const rows = [row("A4"), row("H7")];
const order = makeOrder({ id: "paid", cost: 2.52, items: rows.map((r) => ({ code: r.code, qty: r.due, amount: 1.26 })), now: 1 })!;
const part = [rows[0], { ...rows[1], on: false }];
const history = (o: Order, txns: Txn[]) => orderPayments(o, liveBatchesFor([o], txns), costsByBatch(txns));
function receive(o: Order, price: ReturnType<typeof priceReceipt>, at: number) {
  expect(price.error).toBe("");
  const batchId = "batch-" + at;
  const txns = purchaseTxns(price.chosen, { device: "test", batchId, totalPrice: price.totalYuan, at });
  const paidFen = costsByBatch(txns).get(batchId)!.fen;
  expect(paidFen).toBe(price.bookedFen);
  const next = applyReceipt(o, { batchId, lines: price.chosen, paidFen, orderPaidFen: price.orderPaidFen }, at);
  return { next, txns };
}

describe("按折后实付入库", () => {
  it("没有确认实付时，整单和逐色的预估都不会进入成本", () => {
    const { next, txns } = receive(order, priceReceipt(rows, "", "order"), 2);
    expect(txns.every((t) => t.unitPrice == null)).toBe(true);
    expect(history(next, txns)).toMatchObject({ bookedFen: 0, hasUnpriced: true });
    expect(next.cost).toBe(2.52);
  });

  it("整单实付只记一次，分批按分取整，重载与合并后末批补齐尾差", () => {
    const first = priceReceipt(part, "2.31", "order");
    expect(first).toMatchObject({ bookedFen: 116, futureFen: 115, remainingQty: 1200, totalYuan: 1.16 });
    const a = receive(order, first, 2);
    const restored = normalizeOrder(JSON.parse(JSON.stringify(a.next)))!;
    const snap = history(restored, []);
    expect(snap).toMatchObject({ bookedFen: 116, orderPaidFen: 231, hasUnpriced: false });
    const second = priceReceipt([row("H7")], "2.31", "order", history(restored, a.txns));
    expect(second).toMatchObject({ bookedFen: 115, totalYuan: 1.15, futureFen: 0 });
    const b = receive(restored, second, 3);
    const merged = mergeOrders([a.next], [b.next])[0];
    expect(merged.status).toBe("received");
    expect(history(merged, [...a.txns, ...b.txns]).bookedFen).toBe(231);
    expect(costStats([], [...a.txns, ...b.txns], { A4: 1200, H7: 1200 })).toMatchObject({ totalSpent: 2.31, stockValue: 2.31, purchasedBeads: 2400 });
    expect(paymentDifference(231, 252)).toBe("比预估少 ¥0.21");
    expect(paymentDifference(353, 252)).toBe("比预估多 ¥1.01");
    expect(paymentDifference(252, 252)).toBe("与预估相同");
  });

  it("按本批填写时不扣前一批，未选中行的金额不计入", () => {
    const a = receive(order, priceReceipt([part[0], { ...part[1], amt: "8" }], "1.12", "batch"), 2);
    const prev = history(a.next, a.txns);
    expect(prev.orderPaidFen).toBeUndefined();
    const b = receive(a.next, priceReceipt([row("H7")], "1.05", "batch", prev), 3);
    expect(history(b.next, [...a.txns, ...b.txns]).bookedFen).toBe(217);
  });

  it("混合包装按颗数分摊，逐色手填的部分保持原金额", () => {
    const price = priceReceipt([row("A4", 4000, "2.99"), row("H7", 4000), row("H8")], "8.19", "batch");
    const { txns } = receive(makeOrder({ items: price.chosen })!, price, 2);
    expect(txns.map((t) => Math.round(t.unitPrice! * t.delta * 100))).toEqual([299, 400, 120]);
    expect(priceReceipt([row("A4", 1200, "1.11"), row("H7")], "", "batch"))
      .toMatchObject({ bookedFen: 111, partialPrice: true });
  });

  it("同色分批时先扣本批逐色实付，余款留给未到货部分", () => {
    const price = priceReceipt([{ ...row("A4", 4000), q: "1000", amt: "0.85" }, row("H7", 1000)], "4.85", "order");
    expect(price).toMatchObject({ bookedFen: 185, futureFen: 300, remainingQty: 3000, error: "" });
  });

  it("记录页改价、清价和撤销都优先于订单快照", () => {
    const a = receive(order, priceReceipt(part, "2.31", "order"), 2);
    const updated = history(a.next, repriceTxns(a.txns, 103, 3));
    expect(priceReceipt([row("H7")], "2.31", "order", updated).bookedFen).toBe(128);
    expect(history(a.next, repriceTxns(a.txns, undefined, 4))).toMatchObject({ hasUnpriced: true, bookedFen: 0 });
    const deleted = a.txns.map((t) => ({ ...t, deleted: true }));
    expect(history(a.next, deleted)).toEqual({ bookedFen: 0, hasReceipts: false, hasUnpriced: false });
    expect(history(revertReceipt(a.next, "batch-2", 5), a.txns)).toEqual(history(order, []));
  });

  it("修改整单实付后撤销该批，恢复前一次确认的金额", () => {
    const a = receive(order, priceReceipt(part, "2.31", "order"), 2);
    const b = receive(a.next, priceReceipt([row("H7")], "2.45", "order", history(a.next, a.txns)), 3);
    expect(history(b.next, [...a.txns, ...b.txns])).toMatchObject({ orderPaidFen: 245, bookedFen: 245 });
    expect(history(revertReceipt(b.next, "batch-3", 4), a.txns).orderPaidFen).toBe(231);
  });

  it("实付与逐色合计冲突或已入账金额更高时阻止提交", () => {
    for (const invalid of ["1.234", "-1", "0", "NaN", "1e3"]) expect(priceReceipt(rows, invalid, "batch").error).toBeTruthy();
    expect(priceReceipt([row("A4", 1200, "2")], "1.9", "batch").error).toBeTruthy();
    expect(priceReceipt([row("A4", 1200, "2")], "2.1", "order").error).toBeTruthy();
    const prev = { hasReceipts: true, hasUnpriced: false, bookedFen: 116, orderPaidFen: 231 };
    expect(priceReceipt(rows, "1.10", "order", prev).error).toBeTruthy();
    expect(priceReceipt(rows, "", "order", prev).error).toBeTruthy();
    expect(priceReceipt([{ ...row("A4"), q: "2.5" }], "", "batch").error).toBeTruthy();
  });
});
