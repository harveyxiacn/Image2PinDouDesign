import { compareCodes } from "./beadDemand";
import type { BundleTierOption } from "./bundleOptimizer";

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
  planNeed?: Record<string, number>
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
