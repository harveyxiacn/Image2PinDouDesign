import type { Txn } from "./model";
import type { Order } from "./orders";
import { allocatePrices, parseFen, toFen, yuanText } from "./pricing";

export type ReceiptRow = { code: string; due: number; q: string; on: boolean; amt: string };
export type PaymentScope = "order" | "batch";
export type PaymentHistory = {
  bookedFen: number;
  orderPaidFen?: number;
  hasReceipts: boolean;
  hasUnpriced: boolean;
};

// 历史页允许事后改价 / 清除价格，订单上的收货快照只在流水还没同步过来时兜底。
export function costsByBatch(txns: readonly Txn[]) {
  const batches = new Map<string, { fen: number; unpriced: boolean }>();
  for (const t of txns) {
    if (t.deleted || !t.batchId || t.kind !== "purchase" || t.delta <= 0) continue;
    const entry = batches.get(t.batchId) ?? { fen: 0, unpriced: false };
    if (t.unitPrice != null && t.unitPrice > 0) entry.fen += toFen(t.unitPrice * t.delta);
    else entry.unpriced = true;
    batches.set(t.batchId, entry);
  }
  return batches;
}

export function orderPayments(order: Order, live: ReadonlySet<string>, costs: ReturnType<typeof costsByBatch>): PaymentHistory {
  const result: PaymentHistory = { bookedFen: 0, hasReceipts: false, hasUnpriced: false };
  let latest = -1;
  for (const receipt of order.receipts ?? []) {
    if (!live.has(receipt.batchId)) continue;
    result.hasReceipts = true;
    const batch = costs.get(receipt.batchId);
    result.bookedFen += batch?.fen ?? receipt.paidFen ?? 0;
    if (batch ? batch.unpriced : !receipt.paidFen) result.hasUnpriced = true;
    if (receipt.orderPaidFen && receipt.at >= latest) {
      latest = receipt.at;
      result.orderPaidFen = receipt.orderPaidFen;
    }
  }
  return result;
}

export function paymentDifference(actualFen: number, estimateFen: number) {
  const diff = actualFen - estimateFen;
  return diff === 0 ? "与预估相同" : `比预估${diff < 0 ? "少" : "多"} ${yuanText(Math.abs(diff))}`;
}

function validAmount(text: string) {
  const value = text.trim();
  return !value || (/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(value) && Number.isSafeInteger(parseFen(value)));
}

/**
 * 当用户只知道整单优惠后总价时，先扣已入库金额、保留本次手填的逐色价，
 * 余款按本次未定价颗数和后续待收颗数分配。末批拿走余数，不重复记全单。
 */
export function priceReceipt(rows: ReceiptRow[], total: string, scope: PaymentScope, history?: PaymentHistory) {
  const chosen = [];
  let remainingQty = 0;
  let error = "";
  for (const row of rows) {
    const qty = row.on ? Number(row.q) : 0;
    if (!Number.isSafeInteger(qty) || qty < 0) error = `请检查 ${row.code} 的到货数量，应为非负整数。`;
    remainingQty += Math.max(0, row.due - qty);
    if (!(qty > 0)) continue;
    if (!validAmount(row.amt)) error = `请检查 ${row.code} 的金额，应大于 0 且最多两位小数。`;
    const fen = parseFen(row.amt);
    chosen.push({ code: row.code, qty, amount: fen === undefined ? undefined : fen / 100 });
  }
  const priceRows = chosen.map((row) => ({ qty: row.qty, fen: parseFen(row.amount) }));
  const beads = chosen.reduce((sum, row) => sum + row.qty, 0);
  const totalFen = parseFen(total);
  const orderPaidFen = scope === "order" ? totalFen : undefined;
  const previous = history?.bookedFen ?? 0;
  let batchFen = totalFen;
  if (!validAmount(total)) error = "请填写大于 0 的实付金额，最多两位小数。";
  if (scope === "order" && history?.orderPaidFen && !total.trim()) error = "请保留或修改之前确认的整单实付金额。";
  if (orderPaidFen !== undefined) {
    const available = orderPaidFen - previous;
    const explicit = priceRows.reduce((sum, row) => sum + (row.fen ?? 0), 0);
    const unpricedQty = priceRows.reduce((sum, row) => sum + (row.fen ? 0 : row.qty), 0);
    // 两部分先按分取整，再把本次那份分给色号，与 purchaseTxns 使用同一分配算法。
    const share = allocatePrices([{ qty: unpricedQty }, { qty: remainingQty }], available - explicit);
    batchFen = remainingQty > 0 ? explicit + share.fen[0] : available;
    if (available < explicit || available < 0) {
      error = `整单实付不能低于已入库和本次逐色金额之和 ${yuanText(previous + explicit)}。`;
    }
  }
  const alloc = allocatePrices(priceRows, batchFen);
  if (alloc.status === "over" || alloc.status === "leftover") {
    error = "逐色金额与实付不一致，请调整金额或清空需要自动分摊的色号金额。";
  }
  const bookedFen = alloc.fen.reduce((sum, fen) => sum + fen, 0);
  return {
    chosen, beads, error, bookedFen, remainingQty, orderPaidFen, totalFen,
    futureFen: orderPaidFen === undefined ? undefined : orderPaidFen - previous - bookedFen,
    totalYuan: batchFen ? batchFen / 100 : undefined,
    partialPrice: totalFen === undefined && bookedFen > 0 && priceRows.some((row) => !row.fen)
  };
}
