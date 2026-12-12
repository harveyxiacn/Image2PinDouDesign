import { describe, expect, it } from "vitest";
import { countsToCsv } from "@engine/exporters";
import { MARD_PALETTE } from "@engine/palette";
import { estimatePattern } from "@engine/patternEstimate";
import { parseWorkshopUsage } from "../lib/workshopUsage";
import type { Counts, Pattern, Txn } from "../lib/model";
import { DEFAULT_PREFS } from "../lib/model";
import { needAfterStock, shoppingList } from "../lib/inventory";
import { forecastCopyText, forecastNeeds, formatPackText } from "../lib/forecast";
import { recordOrder } from "../lib/orders";
import { analyzeFastMovers } from "../lib/fastMovers";
import {
  DEFAULT_4000_TIERS,
  builtinSeller,
  formatTierBreakdown,
  resolveTierPricing
} from "../lib/sellers";
import { formatBundleSellerText, optimizeTierBundle, type BundleColorInput } from "@engine/bundleOptimizer";
import { applyPlanToEdits, estimateCostForRows, formatPurchaseText, planAllSingles, planFromBundleOption, planWithSet, PURCHASE_OFFERS } from "../lib/purchase";
import {
  buildCompleteCopyText,
  buildScopeTierBundle,
  customerServiceRowsFromBundle,
  customerServiceRowsFromPlan,
  formatCustomerServiceText,
  orderItemsFromCustomerServiceRows,
  reconcileAppliedAfterReceipt,
  withCustomerServicePackSize
} from "../lib/shoppingExport";
import { VISIBLE_PALETTE_KITS, selectablePaletteKits, kitCodes } from "../lib/palette";

const NOW = Date.UTC(2026, 11, 11, 8, 0, 0);
const DAY = 86_400_000;

it("工坊原始 CSV 交给豆仓后，默认整单补货价与逐色分配一致", () => {
  const counts = { A1: 3690, A2: 3800, A3: 3809, H7: 3000, P1: 4000 };
  const stock = { A1: 200, A2: 200, A3: 200, H7: 800, P1: 1000 };
  const estimate = estimatePattern(counts, { owned: stock });
  for (const csv of [countsToCsv(counts, MARD_PALETTE), countsToCsv(counts, MARD_PALETTE, "artkal-s")]) {
    const parsed = parseWorkshopUsage("\uFEFF" + csv.replaceAll("\n", "\r\n"));
    if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
    expect(parsed.preview.counts).toEqual(counts);
    expect(parsed.preview.total).toBe(estimate.totalBeads);
    const { bundle } = buildScopeTierBundle({
      demand: parsed.preview.counts, stock, lossRate: DEFAULT_PREFS.lossRate, includeLowStock: true,
      floor: DEFAULT_PREFS.lowStock, minStock: {}, fastMovers: analyzeFastMovers([], [], stock),
      seller: builtinSeller(), horizonMonths: 3
    });
    expect(bundle.cheapest?.deliveredCost).toBe(estimate.quote?.deliveredCost);
    expect(bundle.cheapest?.items).toEqual(estimate.quote?.items);
  }
});

let seq = 0;
function txn(code: string, delta: number, extra: Partial<Txn> = {}): Txn {
  const at = extra.at ?? NOW - DAY;
  return { id: `t${seq++}`, code, delta, kind: delta > 0 ? "purchase" : "consume", at, updatedAt: at, ...extra };
}
function pat(id: string, counts: Counts, extra: Partial<Pattern> = {}): Pattern {
  return {
    id,
    name: id,
    kind: "manual",
    method: "manual",
    counts,
    status: "planned",
    copies: 1,
    tags: [],
    notes: "",
    createdAt: NOW - 10 * DAY,
    updatedAt: NOW - 10 * DAY,
    ...extra
  };
}

/** 500 颗包只属于独立自定义卖家；内置默认报价仅保留 1200 / 4000 颗。 */
function custom500Seller() {
  const seller = builtinSeller();
  return {
    ...seller,
    id: "custom-500",
    name: "自定义 500 颗店",
    builtin: undefined,
    packs: [...seller.packs, { id: "p500", beads: 500, price: 1, minPacks: 10 }]
  };
}

describe("tier pricing (3/9/14/19 packs of 4000 beads)", () => {
  it("prices exact tiers and stackable combinations accurately", () => {
    expect(resolveTierPricing(0, DEFAULT_4000_TIERS, true)?.cost).toBe(0);
    expect(resolveTierPricing(3, DEFAULT_4000_TIERS, true)).toMatchObject({ cost: 11.88, actualPacks: 3 });
    expect(resolveTierPricing(6, DEFAULT_4000_TIERS, true)).toMatchObject({ cost: 23.76, actualPacks: 6 });
    expect(resolveTierPricing(9, DEFAULT_4000_TIERS, true)).toMatchObject({ cost: 28.98, actualPacks: 9 });
    expect(resolveTierPricing(14, DEFAULT_4000_TIERS, true)).toMatchObject({ cost: 41.33, actualPacks: 14 });
    expect(resolveTierPricing(19, DEFAULT_4000_TIERS, true)).toMatchObject({ cost: 54.15, actualPacks: 19 });
    const p22 = resolveTierPricing(22, DEFAULT_4000_TIERS, true)!;
    expect(p22.cost).toBeCloseTo(66.03, 2);
    expect(p22.actualPacks).toBe(22);
    expect(formatTierBreakdown(p22.breakdown)).toBe("19色套餐 + 3色套餐");
  });

  it("monotonizes 18 packs (9+9=57.96) up to 19 packs (54.15) and prices 15/17 accurately", () => {
    // 15 = 9+3+3 = 52.74；17 = 14+3 = 53.21；18 = 9+9 = 57.96 > 19(54.15) → 自动凑满 19 包更便宜！
    expect(resolveTierPricing(15, DEFAULT_4000_TIERS, true)).toMatchObject({ actualPacks: 15, cost: 52.74 });
    expect(resolveTierPricing(17, DEFAULT_4000_TIERS, true)).toMatchObject({ actualPacks: 17, cost: 53.21 });
    const r18 = resolveTierPricing(18, DEFAULT_4000_TIERS, true)!;
    expect(r18.actualPacks).toBe(19);
    expect(r18.cost).toBeCloseTo(54.15, 2);
    expect(r18.snappedFrom).toBe(18);
    // 16 包无精确组合，最小更优解是 17 包 (14+3=53.21)
    expect(resolveTierPricing(16, DEFAULT_4000_TIERS, true)).toMatchObject({ actualPacks: 17, cost: 53.21, snappedFrom: 16 });
  });

  it("supports non-stackable single-tier mode", () => {
    expect(resolveTierPricing(4, DEFAULT_4000_TIERS, false)).toMatchObject({ actualPacks: 9, cost: 28.98, snappedFrom: 4 });
    expect(resolveTierPricing(15, DEFAULT_4000_TIERS, false)).toMatchObject({ actualPacks: 19, cost: 54.15, snappedFrom: 15 });
    expect(resolveTierPricing(20, DEFAULT_4000_TIERS, false)).toBeNull();
  });
});

describe("200-bead post-plan safety floor consistency", () => {
  it("keeps needAfterStock, shoppingList, and forecastNeeds aligned on <200 remaining", () => {
    const stock: Counts = { F11: 528, C3: 1200, A1: 100, B1: 5000 };
    const demand: Counts = { F11: 475, C3: 1037, A1: 1143 }; // ×1.05 → 499, 1089, 1201
    const prefs = { ...DEFAULT_PREFS, lossRate: 0.05, lowStock: 200 };

    const need = needAfterStock(demand, stock, prefs.lossRate, {
      includeLowStock: true,
      floor: prefs.lowStock,
      minStock: prefs.minStock
    });
    // F11: 528 - 499 = 29 < 200 → gap 171
    // C3: 1200 - 1089 = 111 < 200 → gap 89
    // A1: 1201 - 100 = 1101 shortfall + 200 floor = 1301
    expect(need).toEqual({ F11: 171, C3: 89, A1: 1301 });

    const rows = shoppingList(stock, demand, prefs, true, builtinSeller());
    const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(Object.keys(byCode).sort()).toEqual(["A1", "C3", "F11"]);
    expect(byCode.F11).toMatchObject({ reason: "low", shortfall: 0, afterPlan: 29, effectiveNeed: 171, buy: 1200 });
    expect(byCode.C3).toMatchObject({ reason: "low", shortfall: 0, afterPlan: 111, effectiveNeed: 89, buy: 1200 });
    // A1 shortfall=1101，如果只买 1200 拼完只剩 99 < 200，所以自动抬高为 shortfall+floor 买 2400
    expect(byCode.A1).toMatchObject({ reason: "shortfall+floor", shortfall: 1101, effectiveNeed: 1301, buy: 2400 });

    const fc = forecastNeeds({
      patterns: [pat("p1", demand)],
      txns: Object.entries(stock).map(([code, qty]) => txn(code, qty, { kind: "purchase" })),
      prefs: { ...prefs, inventoryStartedAt: 1 },
      now: NOW
    });
    expect(fc.rows.map((r) => r.code).sort()).toEqual(["A1", "C3", "F11"]);
    expect(fc.rows.find((r) => r.code === "F11")?.wanted).toBe(171);
    expect(fc.rows.find((r) => r.code === "A1")?.wanted).toBe(1301);
  });
});

describe("fast movers analysis", () => {
  it("uses non-refunded consume ledger, counts events per colour, and separates unconsumed done patterns", () => {
    const txns: Txn[] = [
      txn("H7", 5000, { kind: "purchase", at: NOW - 24 * DAY }),
      txn("H2", 5000, { kind: "purchase", at: NOW - 24 * DAY }),
      txn("C22", 2000, { kind: "purchase", at: NOW - 24 * DAY }),
      txn("H7", -2000, { batchId: "b1", patternId: "d1", at: NOW - 20 * DAY }),
      txn("H7", -2500, { batchId: "b2", patternId: "d2", at: NOW - 5 * DAY }),
      txn("H2", -900, { batchId: "b1", patternId: "d1", at: NOW - 20 * DAY }),
      txn("H2", -700, { batchId: "b3", patternId: "d3", at: NOW - 2 * DAY }),
      // 单张大图偶发大消耗（仅 1 次事件），不应被标成消耗特别快
      txn("C22", -1500, { batchId: "b1", patternId: "d1", at: NOW - 20 * DAY }),
      // 已被退回的消耗，不应计入
      txn("A1", -3000, { id: "c-ref", batchId: "b4", at: NOW - 4 * DAY }),
      txn("A1", 3000, { kind: "adjust", refundOf: "c-ref", at: NOW - 3 * DAY })
    ];
    const patterns: Pattern[] = [
      pat("d1", { H7: 2000, H2: 900, C22: 1500 }, { status: "done", consumed: true }),
      pat("d2", { H7: 2500 }, { status: "done", consumed: true }),
      pat("d3", { H2: 700 }, { status: "done", consumed: true }),
      pat("d4", { G1: 800 }, { name: "战斗暴龙兽", status: "done", consumed: false })
    ];
    const res = analyzeFastMovers(patterns, txns, { H7: 500, H2: 3400, C22: 500 }, { now: NOW });
    expect(res.source).toBe("ledger");
    expect(res.thin).toBe(false);
    expect(res.spanDays).toBeLessThan(30);
    expect(res.basis).toContain("基于近");
    expect(res.fast.map((r) => r.code)).toEqual(["H7", "H2"]);
    expect(res.byCode.C22.consumeEvents).toBe(1);
    expect(res.byCode.C22.isFast).toBe(false);
    expect(res.byCode.A1).toBeUndefined();
    // 未扣库存的已完成图纸单独列出，不静默混进消耗
    expect(res.unconsumedDone).toEqual([{ id: "d4", name: "战斗暴龙兽", beads: 800 }]);
    expect(res.byCode.G1).toBeUndefined();
  });

  it("falls back to done pattern counts when no consume ledger exists yet", () => {
    const patterns = [
      pat("d1", { H7: 400, H2: 200 }, { status: "done" }),
      pat("d2", { H7: 500, A1: 800 }, { status: "done" })
    ];
    const res = analyzeFastMovers(patterns, [], { H7: 100 }, { now: NOW });
    expect(res.source).toBe("done-patterns");
    expect(res.thin).toBe(true);
    expect(res.fast.map((r) => r.code)).toEqual(["H7"]);
    expect(res.byCode.H7.donePatterns).toBe(2);
    expect(res.byCode.A1.isFast).toBe(false);
  });
});

describe("cross-colour exact DP bundle optimizer", () => {
  // 基于真实 hub.db 的 16 缺口 + 5 低于200底线 数据固定回归
  const realShortfalls: Array<[string, number, number]> = [
    ["F15", 11277, 0],
    ["H7", 7468, 4415],
    ["H1", 3059, 0],
    ["F5", 2132, 818],
    ["B17", 820, 0],
    ["G8", 580, 0],
    ["C7", 430, 604],
    ["A5", 316, 0],
    ["A8", 230, 0],
    ["H2", 222, 1489],
    ["A17", 219, 0],
    ["F3", 198, 530],
    ["B8", 61, 922],
    ["A26", 42, 1742],
    ["A1", 7, 0]
  ];
  const realLowAfter: Array<[string, number, number, number]> = [
    ["F11", 171, 29, 672],
    ["C3", 89, 111, 0],
    ["H5", 35, 165, 0],
    ["H6", 184, 16, 0],
    ["H3", 15, 185, 0]
  ];

  it("matches exact DP baseline prices on real dataset (with 200-bead floor)", () => {
    const inputs: BundleColorInput[] = [
      ...realShortfalls.map(([code, sf, m]) => ({
        code,
        requiredNeed: sf + 200,
        afterPlan: -sf,
        monthlyUse: m,
        isFast: m >= 500
      })),
      ...realLowAfter.map(([code, gap, rem, m]) => ({
        code,
        requiredNeed: gap,
        afterPlan: rem,
        monthlyUse: m,
        isFast: m >= 500
      }))
    ];
    // 1) 纯 4000+1200 阶梯基线（无消耗速度时）：与精确跨色 DP 测算逐档一致
    const pure = optimizeTierBundle(inputs, builtinSeller(), { horizonMonths: 3, thinRates: true });
    expect(pure.enabled).toBe(true);
    const byPureP = Object.fromEntries(pure.options.map((o) => [o.packs4000, o]));
    expect(byPureP[0].totalCost).toBeCloseTo(47.88, 2);
    expect(byPureP[3].totalCost).toBeCloseTo(47.16, 2);
    expect(byPureP[6].totalCost).toBeCloseTo(46.44, 2);
    expect(byPureP[9].totalCost).toBeCloseTo(46.62, 2);
    expect(byPureP[14].totalCost).toBeCloseTo(52.67, 2);
    expect(byPureP[19].totalCost).toBeCloseTo(59.19, 2);
    expect(pure.cheapest?.packs4000).toBe(6);

    // 2) 默认卖家与仅 4000 / 1200 颗的基线一致。
    const base = optimizeTierBundle(inputs, builtinSeller(), { horizonMonths: 3, thinRates: true });
    expect(pure.allSmallCost).toBeCloseTo(47.88, 2);
    expect(base.allSmallCost).toBeCloseTo(47.88, 2);
    const byBaseP = Object.fromEntries(base.options.map((o) => [o.packs4000, o]));
    expect(byBaseP[0].totalCost).toBeCloseTo(47.88, 2);
    expect(byBaseP[6].totalCost).toBeCloseTo(46.44, 2);
    expect(base.cheapest?.packs4000).toBe(6);
    const res = optimizeTierBundle(inputs, builtinSeller(), { horizonMonths: 3, thinRates: false });
    expect(res.cheapest?.packs4000).toBe(6);
    expect(res.cheapest?.totalCost).toBeCloseTo(46.44, 2);
    expect(res.recommended!.packs4000).toBeGreaterThanOrEqual(14);
    expect(res.recommended!.netValue).toBeGreaterThan(0);
    // 大缺口 F15 必须被 4000 颗包覆盖，不会被提前囤货挤掉
    const f15 = res.recommended!.items.find((it) => it.code === "F15")!;
    expect(f15.packs4000).toBeGreaterThanOrEqual(3);

    const text = formatBundleSellerText(byBaseP[19], "默认报价");
    expect(text).toContain("19色套餐");
    expect(text).toContain("¥54.15");
    expect(text).toContain("1200颗装");
  });

  it("includes fast-moving colours with remaining stock as optional stockup to fill 9/19-tier", () => {
    const inputs: BundleColorInput[] = [
      { code: "F15", requiredNeed: 12000, afterPlan: -12000, monthlyUse: 0, isFast: false },
      { code: "H1", requiredNeed: 12000, afterPlan: -12000, monthlyUse: 0, isFast: false },
      // 有剩余（500 / 400 颗）但消耗特别快的可选囤货色
      { code: "E15", requiredNeed: 0, afterPlan: 500, monthlyUse: 2500, isFast: true, isOptionalStockup: true },
      { code: "F14", requiredNeed: 0, afterPlan: 400, monthlyUse: 2000, isFast: true, isOptionalStockup: true }
    ];
    const res = optimizeTierBundle(inputs, builtinSeller(), { horizonMonths: 3, thinRates: false });
    const p9 = res.options.find((o) => o.packs4000 === 9)!;
    // 必买只需 6 包 4000；凑 9 包时应把多出 3 个名额分给高消耗的 E15 / F14（角色为 stockup）
    expect(p9.items.reduce((s, it) => s + it.packs4000, 0)).toBe(9);
    expect(p9.items.some((it) => (it.code === "E15" || it.code === "F14") && it.role === "stockup" && it.packs4000 >= 1)).toBe(true);
    expect(res.recommended?.packs4000).toBe(9);
  });

  it("never absurdly recommends 19 packs when only 1 small colour is missing", () => {
    const inputs: BundleColorInput[] = [
      { code: "A1", requiredNeed: 100, afterPlan: -100, monthlyUse: 100, isFast: false }
    ];
    const res = optimizeTierBundle(inputs, builtinSeller(), { horizonMonths: 3, thinRates: false });
    expect(res.cheapest?.packs4000).toBe(0);
    expect(res.cheapest?.totalCost).toBeCloseTo(1.26, 2);
    expect(res.recommended?.packs4000).toBe(0);
  });
});

describe("default 221-colour kit visibility", () => {
  it("hides kits larger than 221 colours from UI selectors while keeping engine compatibility", () => {
    expect(VISIBLE_PALETTE_KITS.every((k) => k.codes.length <= 221)).toBe(true);
    expect(VISIBLE_PALETTE_KITS.some((k) => k.id === "mard-221")).toBe(true);
    expect(VISIBLE_PALETTE_KITS.some((k) => k.id === "mard-265")).toBe(false);
    // 已有旧选择时向下兼容保留在列表末尾
    expect(selectablePaletteKits("mard-265").some((k) => k.id === "mard-265")).toBe(true);
    // 底层识别用 kitCodes 仍完整保留 265 色
    expect(kitCodes("mard-265")).toHaveLength(265);
  });
});

describe("independent review regression counterexamples", () => {
  it("keeps per-row cost/packs consistent with whole-order estimate when a single 4000-bead row cannot form a 3-pack tier", () => {
    const est = estimateCostForRows([{ code: "A1", qty: 4000 }], 1.26, builtinSeller());
    expect(est.cost).toBeCloseTo(5.04, 2);
    expect(est.beads).toBe(4800);
    expect(est.byCode.A1.cost).toBeCloseTo(5.04, 2);
    expect(est.byCode.A1.beads).toBe(4800);
    expect(est.byCode.A1.lines.map((l) => [l.beads, l.n])).toEqual([[1200, 4]]);
  });

  it("never marks out-of-221-kit colours (like P1) as covered by the 221-colour set", () => {
    const offer221 = PURCHASE_OFFERS.find((o) => o.id === "set-221-185")!;
    const plan = planWithSet(offer221, { P1: 500 }, { P1: 500 }, 1.26, builtinSeller());
    expect(plan.coverage).toBe(0);
    expect(plan.missing).toEqual(["P1"]);
    const p1 = plan.items.find((it) => it.code === "P1")!;
    expect(p1.setCovered).toBe(false);
    expect(p1.setBeads).toBe(0);
    expect(p1.singlesBeads).toBeGreaterThanOrEqual(500);
  });

  it("keeps the cheaper 500-pack×10 order (¥10.00) available to a custom seller", () => {
    const need10 = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`P${i + 1}`, 400])) as Counts;
    const seller = custom500Seller();
    const plan = planAllSingles(need10, need10, 1.26, seller);
    expect(plan.totalCost).toBeCloseTo(10, 2);
    expect(plan.packs.p500).toBe(10);
    const est = estimateCostForRows(Object.entries(need10).map(([code, qty]) => ({ code, qty })), 1.26, seller);
    expect(est.cost).toBeCloseTo(10, 2);
  });

  it("handles 500,000-bead single-colour demand without truncating at 120 packs (finds optimal ¥362.23 < ¥365.29)", () => {
    const res = optimizeTierBundle(
      [{ code: "A1", requiredNeed: 500_000, afterPlan: -500_000, monthlyUse: 0 }],
      builtinSeller(),
      { thinRates: true }
    );
    // 123 包（5×19 + 2×14 = ¥353.41）+ 7×1200（¥8.82）= ¥362.23，比 126 包（¥365.29）更便宜且远优于旧 120 包截断（¥370.08）
    expect(res.cheapest?.packs4000).toBe(123);
    expect(res.cheapest?.deliveredCost).toBeCloseTo(362.23, 2);
    expect(res.cheapest?.totalBeads).toBeGreaterThanOrEqual(500_000);
  });

  it("uses delivered cost (including shipping & free-shipping threshold) to pick cheapest tier", () => {
    const shipSeller = {
      ...builtinSeller(),
      id: "ship-tier",
      builtin: undefined,
      shipping: 8,
      freeShipping: 15
    };
    // 12000 颗：3 包 4000 = ¥11.88 + ¥8 运费 = ¥19.88；10 包 1200 = ¥12.60 + ¥8 = ¥20.60；但 14,400 颗（12×1200=¥15.12）免运费！
    // 测试 13,500 颗：3包4000+2包1200 = ¥14.40 + ¥8 = ¥22.40；全1200（12包）= ¥15.12 免运费 → 全 1200 包到手更省
    const res = optimizeTierBundle(
      [{ code: "A1", requiredNeed: 13_500, afterPlan: -13_500, monthlyUse: 0 }],
      shipSeller,
      { thinRates: true }
    );
    expect(res.cheapest?.packs4000).toBe(0);
    expect(res.cheapest?.shipping).toBe(0);
    expect(res.cheapest?.deliveredCost).toBeCloseTo(15.12, 2);
  });

  it("marks non-A–M colours as unfulfilled when the small pack is also restricted to A–M", () => {
    const amOnlySeller = {
      id: "am-only",
      name: "仅AM店",
      shipping: 0,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 1.26, scope: "A-M" as const }
      ]
    };
    const res = optimizeTierBundle(
      [
        { code: "A1", requiredNeed: 1000, afterPlan: -1000, monthlyUse: 0 },
        { code: "P1", requiredNeed: 1000, afterPlan: -1000, monthlyUse: 0 }
      ],
      amOnlySeller,
      { thinRates: true }
    );
    expect(res.unfulfilled).toEqual(["P1"]);
    expect(res.cheapest?.items.some((it) => it.code === "P1")).toBe(false);
  });

  it("aligns fast-mover event window and span label with the 6-month consumeRates window", () => {
    // 场景 A：三笔流水都在 62–64 天前，不应显示“近 2 天”，应按 3 个月口径
    const res3m = analyzeFastMovers(
      [],
      [
        txn("H7", -500, { batchId: "b1", at: NOW - 64 * DAY }),
        txn("H7", -500, { batchId: "b2", at: NOW - 63 * DAY }),
        txn("H7", -500, { batchId: "b3", at: NOW - 62 * DAY })
      ],
      { H7: 100 },
      { now: NOW }
    );
    expect(res3m.basis).toContain("最近 3 个月");
    expect(res3m.basis).not.toContain("近 2 天");

    // 场景 B：A1 在 200 天前（6 个月外）有一次、最近 10 天有一次：最近 6 个月内只有 1 次事件，不应达 2 次门槛
    const res6m = analyzeFastMovers(
      [],
      [
        txn("H7", -500, { batchId: "b1", at: NOW - 64 * DAY }),
        txn("H7", -500, { batchId: "b2", at: NOW - 63 * DAY }),
        txn("H7", -500, { batchId: "b3", at: NOW - 62 * DAY }),
        txn("A1", -2000, { batchId: "old", at: NOW - 200 * DAY }),
        txn("A1", -2000, { batchId: "new", at: NOW - 10 * DAY })
      ],
      { H7: 100, A1: 100 },
      { now: NOW }
    );
    expect(res6m.basis).toContain("最近 6 个月");
    expect(res6m.byCode.A1.consumeEvents).toBe(1);
    expect(res6m.byCode.A1.isFast).toBe(false);
  });

  it("flags forecast rows that will dip below the 200-bead safety floor within the selected horizon", () => {
    // 现货 350、底线 200、月均 200，1 个月后剩 150 < 200，应判为 soon 并建议补 50 颗（向上取整整包）
    const txns: Txn[] = [
      txn("A1", 950, { kind: "purchase", at: NOW - 25 * DAY }),
      txn("A1", -200, { batchId: "b1", at: NOW - 20 * DAY }),
      txn("A1", -200, { batchId: "b2", at: NOW - 10 * DAY }),
      txn("A1", -200, { batchId: "b3", at: NOW - 2 * DAY })
    ];
    const fc = forecastNeeds({
      patterns: [],
      txns,
      prefs: { lossRate: 0, lowStock: 200, inventoryStartedAt: 1 },
      horizon: 1,
      now: NOW
    });
    const a1 = fc.rows.find((r) => r.code === "A1");
    expect(a1).toBeDefined();
    expect(a1?.status).toBe("soon");
    expect(a1?.wanted).toBeGreaterThan(0);
  });
});

describe("round-2 independent review regression counterexamples", () => {
  it("reconciles applied plan + stockup colours on full, partial, and repeated receipts without resurfacing stockup rows", () => {
    const seller = builtinSeller();
    const res = optimizeTierBundle(
      [
        { code: "A1", requiredNeed: 3600, afterPlan: -3600, monthlyUse: 2000, isFast: true },
        { code: "H7", requiredNeed: 3600, afterPlan: -3600, monthlyUse: 2000, isFast: true },
        { code: "H2", requiredNeed: 0, afterPlan: 500, monthlyUse: 3000, isFast: true, isOptionalStockup: true }
      ],
      seller,
      { horizonMonths: 3, thinRates: false }
    );
    const opt3 = res.options.find((o) => o.packs4000 === 3)!;
    expect(opt3.items.some((it) => it.code === "H2" && it.role === "stockup")).toBe(true);
    const applied = planFromBundleOption(opt3, { A1: 3600, H7: 3600 }, { A1: 3600, H7: 3600 }, seller, {
      id: "plan-tier-3",
      name: "性价比凑档（3色套餐）",
      note: "测试方案"
    });
    const initialEdits = applyPlanToEdits(applied);
    expect(initialEdits.H2).toBe(4000);

    // 场景 1：全量入库（包含囤货色 H2）后，applied 归 null、edits 清空、H2 彻底移除不再出现
    const full = reconcileAppliedAfterReceipt(
      applied,
      initialEdits,
      Object.entries(initialEdits).map(([code, qty]) => ({ code, qty }))
    );
    expect(full.applied).toBeNull();
    expect(full.edits).toEqual({});
    expect(full.clearedPlan).toBe(true);

    // 场景 2：先收 A1 全量 + H2 一半（2000），H7 没收 → applied 解除，edits 仅留 H2=2000 与 H7=4000
    const part1 = reconcileAppliedAfterReceipt(applied, initialEdits, [
      { code: "A1", qty: 4000 },
      { code: "H2", qty: 2000 }
    ]);
    expect(part1.applied).toBeNull();
    expect(part1.clearedPlan).toBe(true);
    expect(part1.edits).toEqual({ H7: 4000, H2: 2000 });

    // 场景 3：二次入库剩余部分 → edits 彻底清空，不会重复冒出囤货色
    const part2 = reconcileAppliedAfterReceipt(part1.applied, part1.edits, [
      { code: "H7", qty: 4000 },
      { code: "H2", qty: 2000 }
    ]);
    expect(part2.applied).toBeNull();
    expect(part2.edits).toEqual({});
  });

  it("includes per-colour pack overrides and extra rows in copied text while preserving tier label", () => {
    const seller = builtinSeller();
    const res = optimizeTierBundle(
      [
        { code: "A1", requiredNeed: 3600, afterPlan: -3600, monthlyUse: 2000, isFast: true },
        { code: "B1", requiredNeed: 3600, afterPlan: -3600, monthlyUse: 2000, isFast: true },
        { code: "C1", requiredNeed: 3600, afterPlan: -3600, monthlyUse: 2000, isFast: true }
      ],
      seller,
      { thinRates: true }
    );
    const opt3 = res.options.find((o) => o.packs4000 === 3)!;

    // 1) 自动套餐 + 逐色包装覆盖行（D1）：复制文本不能漏掉 D1
    const textWithOverride = buildCompleteCopyText({
      items: [
        { code: "A1", qty: 4000 },
        { code: "B1", qty: 4000 },
        { code: "C1", qty: 4000 },
        { code: "D1", qty: 2000 }
      ],
      applied: null,
      planUnchanged: false,
      activeBundle: opt3,
      overrideItems: [{ code: "D1", qty: 2000 }],
      seller,
      price1200: 1.26,
      grand: 14.4,
      shipping: 0
    });
    expect(textWithOverride).toContain("3色套餐");
    expect(textWithOverride).toContain("D1×2000");
    expect(textWithOverride).toContain("14,000");

    // 2) 已应用方案 + 额外行（P1）：保留套餐档位名称并包含 P1
    const applied = planFromBundleOption(opt3, { A1: 3600, B1: 3600, C1: 3600 }, { A1: 3600, B1: 3600, C1: 3600 }, seller, {
      id: "plan-tier-3",
      name: "性价比凑档（3色套餐）",
      note: "测试方案"
    });
    const textWithExtra = buildCompleteCopyText({
      items: [
        { code: "A1", qty: 4000 },
        { code: "B1", qty: 4000 },
        { code: "C1", qty: 4000 },
        { code: "P1", qty: 1200 }
      ],
      applied,
      planUnchanged: true,
      activeBundle: null,
      overrideItems: [],
      seller,
      price1200: 1.26,
      grand: 13.14,
      shipping: 0
    });
    expect(textWithExtra).toContain("3色套餐");
    expect(textWithExtra).toContain("P1×1200");
    expect(textWithExtra).toContain("¥13.14");
  });

  it("rebuilds identical tier options across Purchase and Shopping via buildScopeTierBundle regardless of local packSizes", () => {
    const seller = builtinSeller();
    const demand: Counts = { A1: 12000 };
    const fastMovers = analyzeFastMovers(
      [],
      [
        txn("H7", -2000, { batchId: "b1", at: NOW - 20 * DAY }),
        txn("H7", -2000, { batchId: "b2", at: NOW - 10 * DAY }),
        txn("H7", -2000, { batchId: "b3", at: NOW - 2 * DAY })
      ],
      { H7: 600 },
      { now: NOW }
    );
    const fromPurchase = buildScopeTierBundle({
      demand,
      stock: {},
      lossRate: 0,
      includeLowStock: false,
      floor: 200,
      minStock: {},
      fastMovers,
      seller,
      horizonMonths: 2
    });
    const fromShoppingPlanResolver = buildScopeTierBundle({
      demand,
      stock: {},
      lossRate: 0,
      includeLowStock: false,
      floor: 200,
      minStock: {},
      fastMovers,
      seller,
      horizonMonths: 2
    });
    expect(fromShoppingPlanResolver.bundle.options.map((o) => o.packs4000)).toEqual(
      fromPurchase.bundle.options.map((o) => o.packs4000)
    );
    const p3 = fromPurchase.bundle.options.find((o) => o.packs4000 === 3)!;
    const s3 = fromShoppingPlanResolver.bundle.options.find((o) => o.packs4000 === 3)!;
    expect(s3.items).toEqual(p3.items);
    expect(s3.deliveredCost).toBe(p3.deliveredCost);
  });

  it("returns ¥10.00 (10×500) directly inside optimizeTierBundle for a custom 500-pack seller", () => {
    const inputs: BundleColorInput[] = Array.from({ length: 10 }, (_, i) => ({
      code: `P${i + 1}`,
      requiredNeed: 400,
      afterPlan: -400,
      monthlyUse: 0
    }));
    const res = optimizeTierBundle(inputs, custom500Seller(), { thinRates: true });
    expect(res.cheapest?.packs4000).toBe(0);
    expect(res.cheapest?.deliveredCost).toBeCloseTo(10.0, 2);
    expect(res.cheapest?.totalBeads).toBe(5000);
    expect(res.cheapest?.items.every((it) => it.smallLines?.[0]?.beads === 500)).toBe(true);
    const text = formatBundleSellerText(res.cheapest!);
    expect(text).toContain("500颗装");
  });

  it("actively pads to the free-shipping threshold (12×1200 = ¥15.12 < ¥19.88) when A1 needs 12,000 beads", () => {
    const shipSeller = {
      ...builtinSeller(),
      id: "ship-pad",
      builtin: undefined,
      shipping: 8,
      freeShipping: 15
    };
    const res = optimizeTierBundle(
      [{ code: "A1", requiredNeed: 12_000, afterPlan: -12_000, monthlyUse: 0 }],
      shipSeller,
      { thinRates: true }
    );
    expect(res.cheapest?.packs4000).toBe(0);
    expect(res.cheapest?.shipping).toBe(0);
    expect(res.cheapest?.deliveredCost).toBeCloseTo(15.12, 2);
    expect(res.cheapest?.totalBeads).toBe(14_400);
  });

  it("never assigns A–M-only small packs to non-A–M colours even when the big pack allows all colours", () => {
    const mixedSeller = {
      id: "mixed-scope",
      name: "大包全色小包仅AM",
      shipping: 0,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 1.26, scope: "A-M" as const }
      ]
    };
    const res = optimizeTierBundle(
      [{ code: "P1", requiredNeed: 1000, afterPlan: -1000, monthlyUse: 0 }],
      mixedSeller,
      { thinRates: true }
    );
    // P1 不可用 1200 颗包（仅 A–M），必须用大包（最小 3 档 ¥11.88），绝不可出现 1×1200 ¥1.26
    expect(res.cheapest?.packs4000).toBe(3);
    expect(res.cheapest?.smallPacksCount).toBe(0);
    expect(res.cheapest?.deliveredCost).toBeCloseTo(11.88, 2);
    expect(res.options.every((o) => o.items.every((it) => it.code !== "P1" || it.packsSmall === 0))).toBe(true);
  });

  it("does not allow events older than 6 months to trigger isFast even when rates.thin is true", () => {
    // 只有 2 笔流水（全局 thin = true）：一笔在 200 天前，一笔在 5 天前
    const res = analyzeFastMovers(
      [],
      [
        txn("A1", -1500, { batchId: "very-old", at: NOW - 200 * DAY }),
        txn("A1", -1500, { batchId: "recent", at: NOW - 5 * DAY })
      ],
      { A1: 50 },
      { now: NOW }
    );
    expect(res.thin).toBe(true);
    expect(res.byCode.A1.consumeEvents).toBe(1);
    expect(res.byCode.A1.isFast).toBe(false);
    expect(res.fast).toHaveLength(0);
  });

  it("marks forecast rows as unfulfilled instead of 'no need to buy' when current seller cannot supply the colour", () => {
    const amOnlySeller = {
      id: "am-only-fc",
      name: "仅AM店",
      shipping: 0,
      kits: [],
      packs: [{ id: "p1200", beads: 1200, price: 1.26, scope: "A-M" as const }]
    };
    const txns: Txn[] = [
      txn("P1", 1600, { kind: "purchase", at: NOW - 25 * DAY }),
      txn("P1", -500, { batchId: "b1", at: NOW - 20 * DAY }),
      txn("P1", -500, { batchId: "b2", at: NOW - 10 * DAY }),
      txn("P1", -500, { batchId: "b3", at: NOW - 2 * DAY })
    ];
    const fc = forecastNeeds({
      patterns: [],
      txns,
      prefs: { lossRate: 0, lowStock: 200, inventoryStartedAt: 1 },
      seller: amOnlySeller,
      horizon: 1,
      now: NOW
    });
    const p1 = fc.rows.find((r) => r.code === "P1");
    expect(p1).toBeDefined();
    expect(p1?.wanted).toBeGreaterThan(0);
    expect(p1?.unfulfilled).toBe(true);
    expect(fc.unfulfilledCodes).toContain("P1");
  });
});

describe("round-3 independent review regression counterexamples", () => {
  it("prevents stockup colours from resurfacing after partial receipt in auto-bundle mode (applied=null, edits={})", () => {
    const displayed = [
      { code: "A1", qty: 400 },
      { code: "B1", qty: 400 },
      { code: "A2", qty: 12000 }
    ];
    // 自动凑档下只收齐囤货色 A2，未收 A1/B1：剩余未收进入 edits，A2 不再出现
    const part1 = reconcileAppliedAfterReceipt(null, {}, [{ code: "A2", qty: 12000 }], displayed);
    expect(part1.applied).toBeNull();
    expect(part1.edits).toEqual({ A1: 400, B1: 400 });
    expect(part1.edits.A2).toBeUndefined();

    // 二次收齐 A1/B1 后彻底清空
    const part2 = reconcileAppliedAfterReceipt(
      part1.applied,
      part1.edits,
      [
        { code: "A1", qty: 400 },
        { code: "B1", qty: 400 }
      ],
      displayed
    );
    expect(part2.edits).toEqual({});
  });

  it("never mutates shared fixedItems across tier options when padding for free shipping", () => {
    const shipSeller = {
      ...builtinSeller(),
      id: "ship-mut",
      builtin: undefined,
      shipping: 8,
      freeShipping: 31
    };
    const res = optimizeTierBundle(
      [
        { code: "A1", requiredNeed: 12_000, afterPlan: -12_000, monthlyUse: 0 },
        { code: "P1", requiredNeed: 13_000, afterPlan: -13_000, monthlyUse: 0 }
      ],
      shipSeller,
      { thinRates: true }
    );
    expect(res.options.length).toBeGreaterThan(0);
    for (const opt of res.options) {
      const sumBeads = opt.items.reduce((s, it) => s + it.beads, 0);
      const sumCost = Math.round(opt.items.reduce((s, it) => s + it.estCost, 0) * 100) / 100;
      expect(sumBeads).toBe(opt.totalBeads);
      expect(Math.abs(sumCost - opt.totalCost)).toBeLessThanOrEqual(0.05);
    }
  });

  it("allocates min-pack top-up optimally across colours (8×P@400 + A1@3000 = ¥12.52 across all 3 entry points)", () => {
    const need: Counts = {
      A1: 3000,
      ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`P${i + 1}`, 400]))
    };
    const inputs: BundleColorInput[] = Object.entries(need).map(([code, qty]) => ({
      code,
      requiredNeed: qty,
      afterPlan: -qty,
      monthlyUse: 0
    }));
    const seller = custom500Seller();
    const bundle = optimizeTierBundle(inputs, seller, { thinRates: true });
    expect(bundle.cheapest?.deliveredCost).toBeCloseTo(12.52, 2);
    const a1 = bundle.cheapest?.items.find((it) => it.code === "A1")!;
    expect(a1.smallLines?.find((l) => l.beads === 500)?.n).toBe(2);
    expect(a1.smallLines?.find((l) => l.beads === 1200)?.n).toBe(2);

    const plan = planAllSingles(need, need, 1.26, seller);
    expect(plan.totalCost).toBeCloseTo(12.52, 2);
    const est = estimateCostForRows(
      Object.entries(need).map(([code, qty]) => ({ code, qty })),
      1.26,
      seller
    );
    expect(est.cost).toBeCloseTo(12.52, 2);
  });

  it("expands maxK to the next legal non-stackable tier when small pack is restricted to A–M (P1=16,000 -> 5×4000 ¥20)", () => {
    const nonStackSeller = {
      id: "ns-3-5",
      name: "不可叠加3/5档",
      shipping: 0,
      kits: [],
      packs: [
        {
          id: "p4000",
          beads: 4000,
          price: 4,
          stackable: false,
          tiers: [
            { packs: 3, price: 12 },
            { packs: 5, price: 20 }
          ]
        },
        { id: "p1200", beads: 1200, price: 1.26, scope: "A-M" as const }
      ]
    };
    const bundle = optimizeTierBundle(
      [{ code: "P1", requiredNeed: 16_000, afterPlan: -16_000, monthlyUse: 0 }],
      nonStackSeller,
      { thinRates: true }
    );
    expect(bundle.cheapest?.packs4000).toBe(5);
    expect(bundle.cheapest?.deliveredCost).toBeCloseTo(20, 2);

    const plan = planAllSingles({ P1: 16_000 }, { P1: 16_000 }, 1.26, nonStackSeller);
    expect(plan.totalCost).toBeCloseTo(20, 2);
    expect(plan.totalBeads).toBe(20_000);

    const est = estimateCostForRows([{ code: "P1", qty: 16_000 }], 1.26, nonStackSeller);
    expect(est.cost).toBeCloseTo(20, 2);
    expect(est.beads).toBe(20_000);
  });

  it("formats zero-big-pack bundle with overrides and custom big-pack tier labels in copied text", () => {
    const seller = builtinSeller();
    const res = optimizeTierBundle(
      [{ code: "A1", requiredNeed: 1000, afterPlan: -1000, monthlyUse: 0 }],
      seller,
      { thinRates: true }
    );
    const opt0 = res.options.find((o) => o.packs4000 === 0)!;
    const text0 = buildCompleteCopyText({
      items: [
        { code: "A1", qty: 1200 },
        { code: "D1", qty: 2000 }
      ],
      applied: null,
      planUnchanged: false,
      activeBundle: opt0,
      overrideItems: [{ code: "D1", qty: 2000 }],
      seller,
      price1200: 1.26,
      grand: 3.78,
      shipping: 0
    });
    expect(text0).toContain("自定义包装：D1×2000");
    expect(text0).toContain("合计约 3,200 颗，¥3.78");

    // 自定义 3500 颗大包套餐档位标签
    const seller3500 = {
      id: "custom-3500",
      name: "3500大包店",
      shipping: 0,
      kits: [],
      packs: [
        { id: "p3500", beads: 3500, price: 3.5, tiers: [{ packs: 3, price: 9.9 }] },
        { id: "p1200", beads: 1200, price: 1.26 }
      ]
    };
    const b3500 = optimizeTierBundle(
      [{ code: "A1", requiredNeed: 10_000, afterPlan: -10_000, monthlyUse: 0 }],
      seller3500,
      { thinRates: true }
    );
    const opt3 = b3500.options.find((o) => o.packs4000 === 3)!;
    const plan3 = planFromBundleOption(opt3, { A1: 10_000 }, { A1: 10_000 }, seller3500, {
      id: "plan-tier-3",
      name: "3500大包3色档",
      note: "测试"
    });
    const text3500 = formatPurchaseText(plan3, 1.26, seller3500.name, { includeTierLabel: true });
    expect(text3500).toContain("3500颗装（3色套餐");
    expect(text3500).toContain("A1×3");
  });

  it("displays and copies custom non-standard pack sizes (e.g. 700-bead pack) in forecast", () => {
    const seller700 = {
      id: "pack-700",
      name: "700颗小店",
      shipping: 0,
      kits: [],
      packs: [{ id: "p700", beads: 700, price: 1.8 }]
    };
    const fc = forecastNeeds({
      patterns: [pat("p1", { A1: 200 })],
      txns: [txn("A1", 0, { kind: "adjust", at: NOW - 5 * DAY })],
      prefs: { lossRate: 0, lowStock: 0, inventoryStartedAt: 1 },
      seller: seller700,
      horizon: 1,
      now: NOW
    });
    const a1 = fc.rows.find((r) => r.code === "A1")!;
    expect(a1.buyBeads).toBe(700);
    expect(a1.cost).toBeCloseTo(1.8, 2);
    expect(formatPackText(a1.packs, a1.lines)).toBe("700颗×1");
    const copy = forecastCopyText(fc);
    expect(copy).toContain("700颗装：A1×1");
    expect(copy).toContain("¥1.80");
    expect(copy).not.toContain("无需补充包");
  });
});

describe("round-4 independent review regression counterexamples", () => {
  it("expands multi-colour must-big caps to reach the next legal non-stackable tier (P1=12k, P2=12k, {3,10} -> 10×4000 ¥40)", () => {
    const seller = {
      id: "ns-3-10",
      name: "不可叠加3/10档",
      shipping: 0,
      kits: [],
      packs: [
        {
          id: "p4000",
          beads: 4000,
          price: 4,
          stackable: false,
          tiers: [
            { packs: 3, price: 12 },
            { packs: 10, price: 40 }
          ]
        },
        { id: "p1200", beads: 1200, price: 1.26, scope: "A-M" as const }
      ]
    };
    const need: Counts = { P1: 12_000, P2: 12_000 };
    const bundle = optimizeTierBundle(
      [
        { code: "P1", requiredNeed: 12_000, afterPlan: -12_000, monthlyUse: 0 },
        { code: "P2", requiredNeed: 12_000, afterPlan: -12_000, monthlyUse: 0 }
      ],
      seller,
      { thinRates: true }
    );
    expect(bundle.cheapest?.packs4000).toBe(10);
    expect(bundle.cheapest?.totalBeads).toBe(40_000);
    expect(bundle.cheapest?.deliveredCost).toBeCloseTo(40, 2);

    const plan = planAllSingles(need, need, 1.26, seller);
    expect(plan.unfulfilled).toBeUndefined();
    expect(plan.totalBeads).toBe(40_000);
    expect(plan.totalCost).toBeCloseTo(40, 2);

    const est = estimateCostForRows(
      [
        { code: "P1", qty: 12_000 },
        { code: "P2", qty: 12_000 }
      ],
      1.26,
      seller
    );
    expect(est.beads).toBe(40_000);
    expect(est.cost).toBeCloseTo(40, 2);
  });

  it("includes satisfied min-pack (500-bead) in free-shipping padding across all 3 entry points (8×P@400 + A1@3000 -> ¥13.52)", () => {
    const shipSeller = {
      ...custom500Seller(),
      id: "ship-minpack",
      builtin: undefined,
      shipping: 8,
      freeShipping: 13.5
    };
    const need: Counts = {
      A1: 3000,
      ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`P${i + 1}`, 400]))
    };
    const inputs: BundleColorInput[] = Object.entries(need).map(([code, qty]) => ({
      code,
      requiredNeed: qty,
      afterPlan: -qty,
      monthlyUse: 0
    }));

    const bundle = optimizeTierBundle(inputs, shipSeller, { thinRates: true });
    expect(bundle.cheapest?.shipping).toBe(0);
    expect(bundle.cheapest?.deliveredCost).toBeCloseTo(13.52, 2);
    expect(bundle.cheapest?.totalBeads).toBe(7900);

    const plan = planAllSingles(need, need, 1.26, shipSeller);
    expect(plan.shipping).toBe(0);
    expect(plan.totalCost).toBeCloseTo(13.52, 2);
    expect(plan.packs.p500).toBe(11);
    expect(plan.packs.p1200).toBe(2);

    const est = estimateCostForRows(
      Object.entries(need).map(([code, qty]) => ({ code, qty })),
      1.26,
      shipSeller
    );
    expect(est.cost).toBeCloseTo(13.52, 2);
    expect(est.packs.p500).toBe(11);
    expect(est.packs.p1200).toBe(2);

    // 门槛改为 ¥13.25 时：允许用 500 颗包替换原有的 1200 颗包（A1 改为 4×500 + 1×1200），三入口均得更低合法价 ¥13.26（7,200 颗，免运费）
    const shipSeller1325 = { ...shipSeller, id: "ship-minpack-1325", freeShipping: 13.25 };
    const bundle1325 = optimizeTierBundle(inputs, shipSeller1325, { thinRates: true });
    expect(bundle1325.cheapest?.shipping).toBe(0);
    expect(bundle1325.cheapest?.deliveredCost).toBeCloseTo(13.26, 2);
    expect(bundle1325.cheapest?.totalBeads).toBe(7200);

    const plan1325 = planAllSingles(need, need, 1.26, shipSeller1325);
    expect(plan1325.shipping).toBe(0);
    expect(plan1325.totalCost).toBeCloseTo(13.26, 2);
    expect(plan1325.packs.p500).toBe(12);
    expect(plan1325.packs.p1200).toBe(1);

    const est1325 = estimateCostForRows(
      Object.entries(need).map(([code, qty]) => ({ code, qty })),
      1.26,
      shipSeller1325
    );
    expect(est1325.cost).toBeCloseTo(13.26, 2);
    expect(est1325.packs.p500).toBe(12);
    expect(est1325.packs.p1200).toBe(1);

    // 六轮反例：P1–P9 各 400 + A1=1400 + A2=1600，运费 ¥8，满 ¥13.58 包邮：
    // 需允许把 A1 从逐色基准 (1×500+1×1200) 减 500 颗为 (2×1200)，整单 10×500 + 3×1200 = ¥13.78（8,600 颗，免运费）
    const need1358: Counts = {
      A1: 1400,
      A2: 1600,
      ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`P${i + 1}`, 400]))
    };
    const inputs1358: BundleColorInput[] = Object.entries(need1358).map(([code, qty]) => ({
      code,
      requiredNeed: qty,
      afterPlan: -qty,
      monthlyUse: 0
    }));
    const shipSeller1358 = { ...shipSeller, id: "ship-minpack-1358", freeShipping: 13.58 };
    const bundle1358 = optimizeTierBundle(inputs1358, shipSeller1358, { thinRates: true });
    expect(bundle1358.cheapest?.shipping).toBe(0);
    expect(bundle1358.cheapest?.deliveredCost).toBeCloseTo(13.78, 2);
    expect(bundle1358.cheapest?.totalBeads).toBe(8600);

    const plan1358 = planAllSingles(need1358, need1358, 1.26, shipSeller1358);
    expect(plan1358.shipping).toBe(0);
    expect(plan1358.totalCost).toBeCloseTo(13.78, 2);
    expect(plan1358.packs.p500).toBe(10);
    expect(plan1358.packs.p1200).toBe(3);

    const est1358 = estimateCostForRows(
      Object.entries(need1358).map(([code, qty]) => ({ code, qty })),
      1.26,
      shipSeller1358
    );
    expect(est1358.cost).toBeCloseTo(13.78, 2);
    expect(est1358.packs.p500).toBe(10);
    expect(est1358.packs.p1200).toBe(3);

    // 七轮反例 1：A1=400，50 颗 ¥0.10 满 10 包 + 1200 颗 ¥1.26 + 4000 阶梯，运费 ¥8 满 ¥6 包邮 → 三入口均为 60×50 = ¥6.00 免运费
    const seller6 = {
      id: "ship-6",
      name: "满6包邮50颗店",
      shipping: 8,
      freeShipping: 6,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 1.26 },
        { id: "p50", beads: 50, price: 0.1, minPacks: 10 }
      ]
    };
    const b6 = optimizeTierBundle([{ code: "A1", requiredNeed: 400, afterPlan: -400, monthlyUse: 0 }], seller6, { thinRates: true });
    expect(b6.cheapest?.shipping).toBe(0);
    expect(b6.cheapest?.deliveredCost).toBeCloseTo(6, 2);
    const p6 = planAllSingles({ A1: 400 }, { A1: 400 }, 1.26, seller6);
    expect(p6.shipping).toBe(0);
    expect(p6.totalCost).toBeCloseTo(6, 2);
    const e6 = estimateCostForRows([{ code: "A1", qty: 400 }], 1.26, seller6);
    expect(e6.cost).toBeCloseTo(6, 2);

    // 七轮反例 2（跨 ¥25 差额边界）：P1=1201，50 颗 ¥1.01 满 2 包 + 1200 颗 ¥10 + 4000 阶梯，运费 ¥40 满 ¥40.40 包邮 → 三入口均为 40×50 = ¥40.40 免运费
    const seller4040 = {
      id: "ship-4040",
      name: "大额满40.40包邮店",
      shipping: 40,
      freeShipping: 40.4,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 10 },
        { id: "p50", beads: 50, price: 1.01, minPacks: 2 }
      ]
    };
    const b4040 = optimizeTierBundle([{ code: "P1", requiredNeed: 1201, afterPlan: -1201, monthlyUse: 0 }], seller4040, { thinRates: true });
    expect(b4040.cheapest?.shipping).toBe(0);
    expect(b4040.cheapest?.deliveredCost).toBeCloseTo(40.4, 2);
    const p4040 = planAllSingles({ P1: 1201 }, { P1: 1201 }, 1.26, seller4040);
    expect(p4040.shipping).toBe(0);
    expect(p4040.totalCost).toBeCloseTo(40.4, 2);
    const e4040 = estimateCostForRows([{ code: "P1", qty: 1201 }], 1.26, seller4040);
    expect(e4040.cost).toBeCloseTo(40.4, 2);

    // 八轮反例 1（超大补包数 5,300 包）：P1=400，50 颗 ¥0.01 满 10 包 + 1200 颗 ¥60，运费 ¥60 满 ¥53 包邮 → 三入口均为 5,300×50 = ¥53.00 免运费
    const seller53 = {
      id: "ship-53",
      name: "1分小包满53包邮",
      shipping: 60,
      freeShipping: 53,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 60 },
        { id: "p50", beads: 50, price: 0.01, minPacks: 10 }
      ]
    };
    const b53 = optimizeTierBundle([{ code: "P1", requiredNeed: 400, afterPlan: -400, monthlyUse: 0 }], seller53, { thinRates: true });
    expect(b53.cheapest?.shipping).toBe(0);
    expect(b53.cheapest?.deliveredCost).toBeCloseTo(53, 2);
    expect(b53.narrowed).toBeFalsy();
    const p53 = planAllSingles({ P1: 400 }, { P1: 400 }, 1.26, seller53);
    expect(p53.shipping).toBe(0);
    expect(p53.totalCost).toBeCloseTo(53, 2);
    const e53 = estimateCostForRows([{ code: "P1", qty: 400 }], 1.26, seller53);
    expect(e53.cost).toBeCloseTo(53, 2);

    // 八轮反例 2（41 色 + 40 个非 A–M 固定色）：A1=1201 + P1..P23 + R1..R17 各缺 1，50 颗 ¥1.01 满 2 仅 A–M，1200 颗 ¥10，运费 ¥40 满 ¥440.40 → 三入口均为 ¥440.40 免运费
    const seller440 = {
      id: "ship-440",
      name: "41色满440.40包邮",
      shipping: 40,
      freeShipping: 440.4,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 1000, scope: "A-M" as const, tiers: [{ packs: 3, price: 1000 }] },
        { id: "p1200", beads: 1200, price: 10 },
        { id: "p50", beads: 50, price: 1.01, minPacks: 2, scope: "A-M" as const }
      ]
    };
    const need41: Counts = {
      A1: 1201,
      ...Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`P${i + 1}`, 1])),
      ...Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`R${i + 1}`, 1]))
    };
    const inputs41: BundleColorInput[] = Object.entries(need41).map(([code, qty]) => ({
      code,
      requiredNeed: qty,
      afterPlan: -qty,
      monthlyUse: 0
    }));
    const b440 = optimizeTierBundle(inputs41, seller440, { thinRates: true });
    expect(b440.cheapest?.shipping).toBe(0);
    expect(b440.cheapest?.deliveredCost).toBeCloseTo(440.4, 2);
    expect(b440.narrowed).toBeFalsy();
    const p440 = planAllSingles(need41, need41, 1.26, seller440);
    expect(p440.shipping).toBe(0);
    expect(p440.totalCost).toBeCloseTo(440.4, 2);
    const e440 = estimateCostForRows(
      Object.entries(need41).map(([code, qty]) => ({ code, qty })),
      1.26,
      seller440
    );
    expect(e440.cost).toBeCloseTo(440.4, 2);

    // 八轮反例 3（单色差额超 ¥200）：P1=1201，50 颗 ¥1.01 满 2 + 1200 颗 ¥10，运费 ¥220 满 ¥222.20 包邮 → 三入口均为 220×50 = ¥222.20 免运费
    const seller222 = { ...seller4040, id: "ship-222", shipping: 220, freeShipping: 222.2 };
    const b222 = optimizeTierBundle([{ code: "P1", requiredNeed: 1201, afterPlan: -1201, monthlyUse: 0 }], seller222, { thinRates: true });
    expect(b222.cheapest?.shipping).toBe(0);
    expect(b222.cheapest?.deliveredCost).toBeCloseTo(222.2, 2);
    expect(b222.narrowed).toBeFalsy();
    const p222 = planAllSingles({ P1: 1201 }, { P1: 1201 }, 1.26, seller222);
    expect(p222.shipping).toBe(0);
    expect(p222.totalCost).toBeCloseTo(222.2, 2);
    const e222 = estimateCostForRows([{ code: "P1", qty: 1201 }], 1.26, seller222);
    expect(e222.cost).toBeCloseTo(222.2, 2);

    // 九轮反例 1（同价包邮取更多颗数）：P1=1，700 颗 ¥1 满 2 包 + 1200 颗 ¥10，运费 ¥8 满 ¥10 包邮 → 三入口均为 10×700 = 7,000 颗、¥10.00 免运费
    const sellerTie = {
      id: "ship-tie-beads",
      name: "同价更多颗数店",
      shipping: 8,
      freeShipping: 10,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 10 },
        { id: "p700", beads: 700, price: 1, minPacks: 2 }
      ]
    };
    const bTie = optimizeTierBundle([{ code: "P1", requiredNeed: 1, afterPlan: -1, monthlyUse: 0 }], sellerTie, { thinRates: true });
    expect(bTie.cheapest?.shipping).toBe(0);
    expect(bTie.cheapest?.deliveredCost).toBeCloseTo(10, 2);
    expect(bTie.cheapest?.totalBeads).toBe(7000);
    expect(bTie.narrowed).toBeFalsy();
    const pTie = planAllSingles({ P1: 1 }, { P1: 1 }, 1.26, sellerTie);
    expect(pTie.totalCost).toBeCloseTo(10, 2);
    expect(pTie.totalBeads).toBe(7000);
    const eTie = estimateCostForRows([{ code: "P1", qty: 1 }], 1.26, sellerTie);
    expect(eTie.cost).toBeCloseTo(10, 2);
    expect(eTie.beads).toBe(7000);

    // 九轮反例 2（安全数学剪枝 + 转移预算性能保护）：P1–P5 各缺 1 颗，50 颗 ¥0.01 满 10，1200 颗 ¥10，运费 ¥20 满 ¥400 包邮 → 毫秒级返回 ¥20.10 且 narrowed 为假
    const sellerPrune = {
      id: "ship-prune-fast",
      name: "不可达高门槛剪枝店",
      shipping: 20,
      freeShipping: 400,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 10 },
        { id: "p50", beads: 50, price: 0.01, minPacks: 10 }
      ]
    };
    const inputs5: BundleColorInput[] = Array.from({ length: 5 }, (_, i) => ({
      code: `P${i + 1}`,
      requiredNeed: 1,
      afterPlan: -1,
      monthlyUse: 0
    }));
    const t0 = performance.now();
    const bPrune = optimizeTierBundle(inputs5, sellerPrune, { thinRates: true });
    const elapsedMs = performance.now() - t0;
    expect(bPrune.cheapest?.deliveredCost).toBeCloseTo(20.1, 2);
    expect(bPrune.narrowed).toBeFalsy();
    expect(elapsedMs).toBeLessThan(500);

    // 十轮反例（早退剪枝不误报 narrowed）：包邮门槛 ¥4,500,000.02 远高于含运费到手价 ¥208.03，不应触发补包周期截断误报 narrowed
    const sellerHugeThreshold = {
      id: "ship-huge-threshold",
      name: "天价包邮门槛店",
      shipping: 8,
      freeShipping: 4_500_000.02,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 200.03 },
        { id: "p50", beads: 50, price: 200.01, minPacks: 2 }
      ]
    };
    const bHuge = optimizeTierBundle([{ code: "P1", requiredNeed: 1, afterPlan: -1, monthlyUse: 0 }], sellerHugeThreshold, { thinRates: true });
    expect(bHuge.cheapest?.deliveredCost).toBeCloseTo(208.03, 2);
    expect(bHuge.narrowed).toBeFalsy();
  });

  it("deduplicates placed orders only for the same seller and keeps distinct orders across different sellers", () => {
    const items = [{ code: "A1", qty: 1200 }];
    const r1 = recordOrder([], { items, seller: "卖家A", sellerId: "seller-a", cost: 1.26, now: NOW });
    expect(r1.refreshed).toBe(false);
    expect(r1.orders).toHaveLength(1);

    // 同一卖家 1 小时内相同清单 → 刷新原订单
    const rSame = recordOrder(r1.orders, { items, seller: "卖家A", sellerId: "seller-a", cost: 1.26, now: NOW + 60_000 });
    expect(rSame.refreshed).toBe(true);
    expect(rSame.orders).toHaveLength(1);
    expect(rSame.order?.id).toBe(r1.order?.id);
    expect(rSame.order?.sellerId).toBe("seller-a");

    // 不同卖家 1 小时内相同清单 → 独立建新订单，绝不篡改卖家 A 的 sellerId
    const rDiff = recordOrder(rSame.orders, { items, seller: "卖家B", sellerId: "seller-b", cost: 1.5, now: NOW + 120_000 });
    expect(rDiff.refreshed).toBe(false);
    expect(rDiff.orders).toHaveLength(2);
    expect(rDiff.orders.find((o) => o.id === r1.order?.id)?.sellerId).toBe("seller-a");
    expect(rDiff.order?.sellerId).toBe("seller-b");
  });
});

describe("customer service one-line order text module", () => {
  it("formats 4000-bead and 1200-bead packs into a single copyable line sorted by pack size and code", () => {
    const res = formatCustomerServiceText([
      { code: "H7", qty: 4000, lines: [{ beads: 4000, n: 1 }] },
      { code: "A1", qty: 9200, lines: [{ beads: 4000, n: 2 }, { beads: 1200, n: 1 }] },
      { code: "C3", qty: 1200, lines: [{ beads: 1200, n: 1 }] },
      { code: "B19", qty: 2400, lines: [{ beads: 1200, n: 2 }] }
    ]);
    expect(res.text).toBe("4000颗包装：A1：2包、H7：1包；1200颗包装：A1：1包、B19：2包、C3：1包");
    expect(res.totalPacks).toBe(7);
    expect(res.totalColors).toBe(4);
    expect(res.groups.map((g) => [g.beads, g.totalPacks])).toEqual([
      [4000, 3],
      [1200, 4]
    ]);
  });

  it("keeps fixed and per-colour pack overrides aligned with the shopping-list quantity and transit order", () => {
    // 缺 1300 颗、固定 1000 颗包装时，清单已向上取整到 2000；
    // 估价器即便给出 2×1200，也不能改写客服文案或在途数量。
    const fixed = withCustomerServicePackSize(
      { code: "A1", qty: 2000, lines: [{ beads: 1200, n: 2 }] },
      1000
    );
    expect(formatCustomerServiceText([fixed]).text).toBe("1000颗包装：A1：2包");
    expect(orderItemsFromCustomerServiceRows([fixed])).toEqual([{ code: "A1", qty: 2000 }]);

    // 自动搭配下的逐色 500 颗覆盖同样按覆盖规格生成，而不是回退卖家 1200 颗补充包。
    const perColour = withCustomerServicePackSize(
      { code: "P1", qty: 1500, lines: [{ beads: 1200, n: 2 }] },
      500
    );
    expect(formatCustomerServiceText([perColour]).text).toBe("500颗包装：P1：3包");
    expect(orderItemsFromCustomerServiceRows([perColour])).toEqual([{ code: "P1", qty: 1500 }]);
  });

  it("extracts customer-service rows accurately from tier bundles (including 500-pack smallLines)", () => {
    const seller = custom500Seller();
    const need: Counts = {
      A1: 3000,
      ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`P${i + 1}`, 400]))
    };
    const res = optimizeTierBundle(
      Object.entries(need).map(([code, qty]) => ({ code, requiredNeed: qty, afterPlan: -qty, monthlyUse: 0 })),
      seller,
      { thinRates: true }
    );
    const cs = formatCustomerServiceText(customerServiceRowsFromBundle(res.cheapest!));
    expect(cs.text).toContain("1200颗包装：A1：2包");
    expect(cs.text).toContain("500颗包装：A1：2包、P1：1包");
    expect(cs.groups.find((g) => g.beads === 500)?.totalPacks).toBe(10);
  });

  it("handles set plans without duplicating set-covered colours and preserves fallback unfulfilled items", () => {
    const offer221 = PURCHASE_OFFERS.find((o) => o.id === "set-221-185")!;
    const plan = planWithSet(offer221, { A1: 500, P1: 500 }, { A1: 500, P1: 500 }, 1.26, builtinSeller());
    const cs = formatCustomerServiceText(customerServiceRowsFromPlan(plan), { setOfferName: plan.setOffer?.name });
    expect(cs.text).toBe("221 色套装（185 元）：1套；1200颗包装：P1：1包");

    const withFallback = formatCustomerServiceText([
      { code: "A1", qty: 1200, lines: [{ beads: 1200, n: 1 }] },
      { code: "P1", qty: 1000, lines: [] }
    ]);
    expect(withFallback.text).toBe("1200颗包装：A1：1包；其他规格：P1：1000颗");
    expect(withFallback.fallbackEntries).toEqual([{ code: "P1", qty: 1000 }]);

    expect(formatCustomerServiceText([]).text).toBe("");
  });

  it("keeps the exact set offer name and lists an uncovered remainder for a set-covered colour", () => {
    const offer221 = PURCHASE_OFFERS.find((o) => o.id === "set-221-210")!;
    const noSinglesSeller = { id: "kit-only", name: "仅套装店", shipping: 0, kits: [], packs: [] };
    const plan = planWithSet(offer221, { A1: 1500 }, { A1: 1500 }, 1.26, noSinglesSeller);
    const cs = formatCustomerServiceText(customerServiceRowsFromPlan(plan), { setOfferName: plan.setOffer?.name });
    expect(cs.text).toBe("221 色套装（210 元）：1套；其他规格：A1：300颗");
    expect(plan.unfulfilled).toContain("A1");
    expect(orderItemsFromCustomerServiceRows(customerServiceRowsFromPlan(plan))).toEqual([{ code: "A1", qty: 1500 }]);
  });

  it("uses an explicit by-bead label for net-demand orders", () => {
    const cs = formatCustomerServiceText([{ code: "A1", qty: 1300, lines: [] }], { fallbackLabel: "按颗数" });
    expect(cs.text).toBe("按颗数：A1：1300颗");
    expect(orderItemsFromCustomerServiceRows([{ code: "A1", qty: 1300, lines: [] }])).toEqual([{ code: "A1", qty: 1300 }]);
  });

  it("preserves unfulfilled colours from real plans & bundles and converts manual odd qty to packed order qty", () => {
    const amOnlySeller = {
      id: "am-only-cs",
      name: "仅AM店",
      shipping: 0,
      kits: [],
      packs: [
        { id: "p4000", beads: 4000, price: 3.96, scope: "A-M" as const, tiers: [...DEFAULT_4000_TIERS] },
        { id: "p1200", beads: 1200, price: 1.26, scope: "A-M" as const }
      ]
    };
    const need: Counts = { A1: 1200, P1: 600 };
    const plan = planAllSingles(need, need, 1.26, amOnlySeller);
    const csPlan = formatCustomerServiceText(customerServiceRowsFromPlan(plan));
    expect(csPlan.text).toBe("1200颗包装：A1：1包；其他规格：P1：600颗");

    const bundle = optimizeTierBundle(
      [
        { code: "A1", requiredNeed: 1200, afterPlan: -1200, monthlyUse: 0 },
        { code: "P1", requiredNeed: 600, afterPlan: -600, monthlyUse: 0 }
      ],
      amOnlySeller,
      { thinRates: true }
    );
    const csBundle = formatCustomerServiceText(customerServiceRowsFromBundle(bundle.cheapest!, bundle.unfulfilled, need));
    expect(csBundle.text).toBe("1200颗包装：A1：1包；其他规格：P1：600颗");

    // 全部无法履约时普通方案仍保留兜底文案，不消失
    const allUnfulfilled = planAllSingles({ P1: 600 }, { P1: 600 }, 1.26, amOnlySeller);
    expect(formatCustomerServiceText(customerServiceRowsFromPlan(allUnfulfilled)).text).toBe("其他规格：P1：600颗");

    // 手输 1300 颗但实际发给客服 2×1200 颗包装：快捷记在途按 2400 颗登记，不少记 1100 颗；
    // 且页面顶部与复制提示共用同一份 orderItems，连续触发两次登记自动去重不产生重复在途
    const orderItems = orderItemsFromCustomerServiceRows([
      { code: "A1", qty: 1300, lines: [{ beads: 1200, n: 2 }] },
      { code: "P1", qty: 600, lines: [] }
    ]);
    expect(orderItems).toEqual([
      { code: "A1", qty: 2400 },
      { code: "P1", qty: 600 }
    ]);
    const first = recordOrder([], { items: orderItems, cost: 2.52, sellerId: "default", now: NOW });
    const second = recordOrder(first.orders, { items: orderItems, cost: 2.52, sellerId: "default", now: NOW + 10_000 });
    expect(second.refreshed).toBe(true);
    expect(second.orders).toHaveLength(1);
    expect(second.orders[0].items.find((i) => i.code === "A1")?.qty).toBe(2400);

    // 退出凑档后直接从当前需求和卖家生成逐色回退方案：即使卖家有 265 套装且 buildPurchasePlans 滤掉了逐色方案，
    // 仍输出逐色文案并完整保留 P1 兜底，不误回退成“265 色套装：1套”
    const amWithKitSeller = {
      ...amOnlySeller,
      id: "am-only-with-kit",
      kits: [{ id: "k265", colors: 265, price: 240 }]
    };
    const need15: Counts = {
      P1: 600,
      ...Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`A${i + 1}`, 4000]))
    };
    const singlesFallback = planAllSingles(need15, need15, 1.26, amWithKitSeller);
    const csFallback = formatCustomerServiceText(customerServiceRowsFromPlan(singlesFallback));
    expect(csFallback.text).toContain("1200颗包装：A1：4包");
    expect(csFallback.text).toContain("其他规格：P1：600颗");
    expect(csFallback.text).not.toContain("套装");
  });
});
