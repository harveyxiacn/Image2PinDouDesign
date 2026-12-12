// 采购清单与采购方案页共享的纯函数：
// 1) 两页统一的阶梯凑档构建器（避免跳转后因口径差异重建失败或分配漂移）；
// 2) 入库（全量/部分）后对已应用方案与手动囤货行的扣减收敛（彻底防止囤货色重复入库）；
// 3) 复制采购文本统一出口（保证与页面清单、CSV、在途订单、直接入库 100% 同一色号集合并保留套餐档位）。
import type { Counts } from "./model";
import { compareCodes, needAfterStock, withLoss } from "./inventory";
import type { FastMoversResult } from "./fastMovers";
import { formatBundleSellerText, optimizeTierBundle, type BundleColorInput, type BundleOptimizeResult, type BundleTierOption } from "@engine/bundleOptimizer";
import { formatPurchaseText, type PurchasePlan } from "./purchase";
import { shareText } from "./stockview";
import type { Seller } from "./sellers";

export type ScopeBundleInput = {
  demand: Counts;
  stock: Counts;
  lossRate: number;
  includeLowStock: boolean;
  floor: number;
  minStock: Counts;
  fastMovers: FastMoversResult;
  seller: Seller;
  horizonMonths: 1 | 2 | 3;
  /** 可选排除的色号（如已用相近色替代或设置了逐色包装覆盖的色号） */
  excludeCodes?: ReadonlySet<string>;
};

/** 采购清单与采购方案页共用的跨色阶梯凑档构建器，保证相同参数下两页得到完全一致的档位与逐色分配。 */
export function buildScopeTierBundle(input: ScopeBundleInput): {
  planNeed: Counts;
  bundle: BundleOptimizeResult;
} {
  const { demand, stock, lossRate, includeLowStock, floor, minStock, fastMovers, seller, horizonMonths, excludeCodes } = input;
  const planNeed = needAfterStock(demand, stock, lossRate, {
    includeLowStock,
    floor,
    minStock
  });
  const reqCodes = Object.keys(planNeed).filter((c) => !excludeCodes?.has(c));
  if (!reqCodes.length) {
    return { planNeed, bundle: optimizeTierBundle([], seller, { horizonMonths, thinRates: fastMovers.thin }) };
  }
  const reqSet = new Set(Object.keys(planNeed));
  const reqInputs: BundleColorInput[] = reqCodes.map((code) => {
    const fm = fastMovers.byCode[code];
    const have = Math.max(0, stock[code] ?? 0);
    const needLoss = (demand[code] ?? 0) > 0 ? withLoss(demand[code], lossRate) : 0;
    return {
      code,
      requiredNeed: planNeed[code],
      afterPlan: have - needLoss,
      monthlyUse: fm?.perMonth ?? 0,
      consumedTotal: fm?.consumed ?? 0,
      isFast: !!fm?.isFast
    };
  });
  const stockupInputs: BundleColorInput[] = fastMovers.fast
    .filter((fm) => !reqSet.has(fm.code) && !excludeCodes?.has(fm.code))
    .map((fm) => {
      const have = Math.max(0, stock[fm.code] ?? 0);
      const needLoss = (demand[fm.code] ?? 0) > 0 ? withLoss(demand[fm.code], lossRate) : 0;
      return {
        code: fm.code,
        requiredNeed: 0,
        afterPlan: have - needLoss,
        monthlyUse: fm.perMonth ?? 0,
        consumedTotal: fm.consumed,
        isFast: true,
        isOptionalStockup: true
      };
    });
  const bundle = optimizeTierBundle([...reqInputs, ...stockupInputs], seller, {
    horizonMonths,
    thinRates: fastMovers.thin
  });
  return { planNeed, bundle };
}

/**
 * 入库或登记在途后收敛已应用的采购方案和手动编辑数量：
 * - 已收齐的色号（含囤货色）从 applied 和 edits 中移除，绝不再重新冒出造成重复入库；
 * - 方案内色号发生部分收货时，清除已失效的整单套餐/套装锁定，仅将未收完色号的精确剩余数量保留在 edits 中；
 * - 自动凑档模式下（applied === null 且 edits 为空）若仅部分收货，同样以提交时的 displayedItems 扣减收货量并写入 edits，
 *   防止已收齐的囤货色因重新触发自动凑档而再次冒出；
 * - 所有行都收齐后，applied 归 null、edits 清空。
 */
export function reconcileAppliedAfterReceipt(
  applied: PurchasePlan | null,
  edits: Record<string, number>,
  received: Array<{ code: string; qty: number }>,
  displayedItems?: Array<{ code: string; qty: number }>
): { applied: PurchasePlan | null; edits: Record<string, number>; clearedPlan: boolean } {
  const got = new Map<string, number>();
  for (const r of received) {
    const q = Math.max(0, Math.round(r.qty));
    if (q > 0) got.set(r.code, (got.get(r.code) ?? 0) + q);
  }
  if (!got.size) {
    return { applied, edits, clearedPlan: false };
  }

  // 合并收货前的目标数量：方案内色号 + edits（若两者皆空则回退到提交时的 displayedItems，覆盖自动凑档模式部分收货）
  const before = new Map<string, number>();
  const hasExplicit = !!applied || Object.keys(edits).length > 0;
  if (hasExplicit) {
    if (applied) {
      for (const item of applied.items) {
        if (item.totalBeads > 0) before.set(item.code, item.totalBeads);
      }
    }
    for (const [code, qty] of Object.entries(edits)) {
      const q = Math.max(0, Math.round(qty));
      if (q > 0) before.set(code, q);
      else before.delete(code);
    }
  } else if (displayedItems?.length) {
    for (const item of displayedItems) {
      const q = Math.max(0, Math.round(item.qty));
      if (q > 0) before.set(item.code, (before.get(item.code) ?? 0) + q);
    }
  }

  const nextEdits: Record<string, number> = {};
  for (const [code, qty] of before.entries()) {
    const left = Math.max(0, qty - (got.get(code) ?? 0));
    if (left > 0) nextEdits[code] = left;
  }

  if (!applied) {
    return { applied: null, edits: nextEdits, clearedPlan: false };
  }

  const touchedPlan = applied.items.some((item) => item.totalBeads > 0 && (got.get(item.code) ?? 0) > 0);
  if (!touchedPlan) {
    return { applied, edits: nextEdits, clearedPlan: false };
  }

  // 方案内色号已发生全量或部分入库/下单：解除整单方案锁定，剩余未收数量已精确保存在 nextEdits
  return { applied: null, edits: nextEdits, clearedPlan: true };
}

/**
 * 采购清单复制文本统一出口：保证与页面清单、CSV、在途订单、直接入库包含完全一致的色号集合，
 * 同时保留已选套餐档位、自定义包装覆盖行和方案外额外行。
 */
export function buildCompleteCopyText(params: {
  items: Array<{ code: string; qty: number }>;
  applied: PurchasePlan | null;
  planUnchanged: boolean;
  activeBundle: BundleTierOption | null;
  overrideItems: Array<{ code: string; qty: number }>;
  seller: Pick<Seller, "name" | "builtin">;
  price1200: number;
  grand: number;
  shipping: number;
}): string {
  const { items, applied, planUnchanged, activeBundle, overrideItems, seller, price1200, grand, shipping } = params;
  if (!items.length) return shareText([]);
  const sellerHeader = seller.builtin ? undefined : seller.name;
  const totalBeads = items.reduce((s, it) => s + it.qty, 0);

  if (planUnchanged && applied) {
    const planCodes = new Set(applied.items.filter((it) => it.totalBeads > 0).map((it) => it.code));
    const extras = items.filter((it) => !planCodes.has(it.code));
    const body = formatPurchaseText(applied, price1200, sellerHeader, { includeTierLabel: true });
    const parts = [body];
    if (extras.length) {
      parts.push(`补充色号：${extras.map((it) => `${it.code}×${it.qty}`).join("、")}`);
    }
    parts.push(`合计约 ${totalBeads.toLocaleString("zh-CN")} 颗，¥${grand.toFixed(2)}${shipping > 0 ? `（含运费 ¥${shipping.toFixed(2)}）` : ""}`);
    return parts.join("\n");
  }

  if (activeBundle) {
    const hasBigOrCustomSmall = activeBundle.packs4000 > 0 || activeBundle.items.some((it) => it.smallLines?.length);
    if (hasBigOrCustomSmall || overrideItems.length > 0) {
      const base = formatBundleSellerText(activeBundle, sellerHeader);
      if (!overrideItems.length) return base;
      // 去掉末尾原合计行，补上自定义包装行再统一输出完整合计
      const lines = base.split("\n");
      if (lines.length && lines[lines.length - 1].startsWith("合计约 ")) lines.pop();
      lines.push(`自定义包装：${overrideItems.map((it) => `${it.code}×${it.qty}`).join("、")}`);
      lines.push(`合计约 ${totalBeads.toLocaleString("zh-CN")} 颗，¥${grand.toFixed(2)}${shipping > 0 ? `（含运费 ¥${shipping.toFixed(2)}）` : ""}`);
      return lines.join("\n");
    }
  }

  const plain = shareText(items);
  return sellerHeader ? `卖家：${sellerHeader}\n${plain}` : plain;
}

export type CustomerServiceRow = {
  code: string;
  /** 套装之外要买的颗数。已选包装时按 lines 下单。 */
  qty: number;
  /** 该色号的实际包装明细（与表格/报价同源） */
  lines: ReadonlyArray<{ beads: number; n: number }>;
  /** 套装已包含的该色号颗数，客服文案不重复列色号，在途登记仍需计入。 */
  setBeads?: number;
};

export type CustomerServiceGroup = {
  beads: number;
  totalPacks: number;
  entries: Array<{ code: string; packs: number }>;
};

export type CustomerServiceSummary = {
  /** 可直接复制发给客服的一句话，例如：4000颗包装：A1：2包、H7：1包；1200颗包装：B19：1包、C3：1包 */
  text: string;
  groups: CustomerServiceGroup[];
  fallbackEntries: Array<{ code: string; qty: number }>;
  totalPacks: number;
  totalColors: number;
};

/**
 * 固定规格或逐色规格覆盖时，采购清单的数量已经按该规格向上取整。
 * 将估价器返回的卖家标准包装替换为这份实际下单规格，确保客服文案和
 * 在途登记都与清单数量相同。
 */
export function withCustomerServicePackSize(row: CustomerServiceRow, packSize?: number): CustomerServiceRow {
  const beads = Math.round(packSize ?? 0);
  if (!(beads > 0) || !(row.qty > 0)) return row;
  return {
    ...row,
    lines: [{ beads, n: Math.ceil(row.qty / beads) }]
  };
}

/**
 * 生成可直接发给客服的一句话下单文案：
 * 按包装规格从大到小分组，同规格内按色号顺序排列，格式为：
 * “4000颗包装：A1：2包、H7：1包；1200颗包装：B19：1包、C3：1包”
 */
export function formatCustomerServiceText(
  rows: ReadonlyArray<CustomerServiceRow>,
  opts?: { setOfferName?: string; fallbackLabel?: string }
): CustomerServiceSummary {
  const bySize = new Map<number, Map<string, number>>();
  const fallbackMap = new Map<string, number>();
  const colorSet = new Set<string>();

  for (const row of rows) {
    const validLines = row.lines.filter((l) => l.beads > 0 && l.n > 0);
    if (validLines.length) {
      colorSet.add(row.code);
      for (const l of validLines) {
        let map = bySize.get(l.beads);
        if (!map) {
          map = new Map<string, number>();
          bySize.set(l.beads, map);
        }
        map.set(row.code, (map.get(row.code) ?? 0) + l.n);
      }
    } else if (row.qty > 0) {
      colorSet.add(row.code);
      fallbackMap.set(row.code, (fallbackMap.get(row.code) ?? 0) + Math.round(row.qty));
    }
  }

  const groups: CustomerServiceGroup[] = [...bySize.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([beads, codeMap]) => {
      const entries = [...codeMap.entries()]
        .map(([code, packs]) => ({ code, packs }))
        .sort((a, b) => compareCodes(a.code, b.code));
      const totalPacks = entries.reduce((sum, e) => sum + e.packs, 0);
      return { beads, totalPacks, entries };
    });

  const fallbackEntries = [...fallbackMap.entries()]
    .map(([code, qty]) => ({ code, qty }))
    .sort((a, b) => compareCodes(a.code, b.code));

  const segments: string[] = [];
  const setOfferName = opts?.setOfferName?.trim();
  if (setOfferName) segments.push(`${setOfferName}：1套`);
  for (const g of groups) {
    segments.push(`${g.beads}颗包装：${g.entries.map((e) => `${e.code}：${e.packs}包`).join("、")}`);
  }
  if (fallbackEntries.length) {
    segments.push(`${opts?.fallbackLabel ?? "其他规格"}：${fallbackEntries.map((e) => `${e.code}：${e.qty}颗`).join("、")}`);
  }

  return {
    text: segments.join("；"),
    groups,
    fallbackEntries,
    totalPacks: groups.reduce((sum, g) => sum + g.totalPacks, 0),
    totalColors: colorSet.size
  };
}

/** 从跨色阶梯凑档结果提取客服下单行（含无法履约的色号兜底，供采购方案页和采购清单复用）。 */
export function customerServiceRowsFromBundle(
  option: BundleTierOption,
  unfulfilled?: ReadonlyArray<string>,
  planNeed?: Counts
): CustomerServiceRow[] {
  const rows: CustomerServiceRow[] = option.items
    .filter((it) => it.beads > 0)
    .map((it) => {
      const lines: Array<{ beads: number; n: number }> = [];
      if (it.packs4000 > 0) lines.push({ beads: it.bigBeadsPerPack, n: it.packs4000 });
      if (it.smallLines?.length) {
        for (const sl of it.smallLines) if (sl.n > 0) lines.push({ beads: sl.beads, n: sl.n });
      } else if (it.packsSmall > 0) {
        lines.push({ beads: it.smallBeadsPerPack, n: it.packsSmall });
      }
      return { code: it.code, qty: it.beads, lines };
    });
  if (unfulfilled?.length && planNeed) {
    const seen = new Set(rows.map((r) => r.code));
    for (const code of unfulfilled) {
      const qty = Math.round(planNeed[code] ?? 0);
      if (qty > 0 && !seen.has(code)) {
        rows.push({ code, qty, lines: [] });
        seen.add(code);
      }
    }
  }
  return rows;
}

/** 从采购方案（含套装、纯单色及无法履约色号）提取客服下单行。 */
export function customerServiceRowsFromPlan(plan: PurchasePlan): CustomerServiceRow[] {
  return plan.items
    .filter((it) => it.setBeads > 0 || it.singlesBeads > 0 || it.remaining > 0)
    .map((it) => {
      const lines: Array<{ beads: number; n: number }> = [];
      if (it.lines?.length) {
        for (const l of it.lines) if (l.n > 0) lines.push({ beads: l.beads, n: l.n });
      } else {
        if (it.packs.p4000 > 0) lines.push({ beads: 4000, n: it.packs.p4000 });
        if (it.packs.p1200 > 0) lines.push({ beads: 1200, n: it.packs.p1200 });
        if (it.packs.p500 > 0) lines.push({ beads: 500, n: it.packs.p500 });
      }
      return { code: it.code, qty: it.remaining, lines, setBeads: it.setBeads };
    });
}

/** 根据客服下单行的实际包装明细折算真实下单颗数（用于复制后一键记为在途订单，避免手输零头少记在途）。 */
export function orderItemsFromCustomerServiceRows(rows: ReadonlyArray<CustomerServiceRow>): Array<{ code: string; qty: number }> {
  const byCode = new Map<string, number>();
  for (const r of rows) {
    const packedBeads = r.lines.reduce((sum, l) => sum + (l.beads > 0 && l.n > 0 ? l.beads * l.n : 0), 0);
    const supplement = packedBeads > 0 ? packedBeads : Math.max(0, Math.round(r.qty));
    const qty = Math.max(0, Math.round(r.setBeads ?? 0)) + supplement;
    if (qty > 0) byCode.set(r.code, (byCode.get(r.code) ?? 0) + qty);
  }
  return [...byCode.entries()].map(([code, qty]) => ({ code, qty }));
}
