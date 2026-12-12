import { describe, expect, it } from "vitest";
import { optimizeTierBundle } from "@engine/bundleOptimizer";
import type { Seller } from "../lib/sellers";

const seller: Seller = {
  id: "recommendation-fixture",
  name: "测试卖家",
  shipping: 0,
  kits: [],
  packs: [
    { id: "p4000", beads: 4000, price: 11, scope: "A-M", tiers: [{ packs: 3, price: 11 }], stackable: false },
    { id: "p1200", beads: 1200, price: 2 }
  ]
};

const inputs = (monthlyUse: number) =>
  ["A1", "A2", "A3"].map((code) => ({
    code,
    requiredNeed: 100,
    afterPlan: -100,
    monthlyUse
  }));

describe("tier bundle recommendation", () => {
  it("uses the strictly lowest delivered cost when consumption evidence is thin", () => {
    const nearTie = {
      ...seller,
      packs: [{ ...seller.packs[0], price: 6.01, tiers: [{ packs: 3, price: 6.01 }] }, seller.packs[1]]
    };
    const result = optimizeTierBundle(inputs(4000), nearTie, { thinRates: true, horizonMonths: 3 });

    expect(result.cheapest?.packs4000).toBe(0);
    expect(result.options.find((option) => option.packs4000 === 3)?.extraCostVsCheapest).toBe(0.01);
    expect(result.recommended?.packs4000).toBe(0);
    expect(result.recommended?.surplusBeads).toBe(3300);
    expect(result.recommended?.usefulSurplusBeads).toBe(0);
    expect(result.reason).toContain("消耗记录不足");
  });

  it("upgrades only when per-colour surplus is usable during the chosen horizon and pays for its extra cost", () => {
    const result = optimizeTierBundle(inputs(4000), seller, { thinRates: false, horizonMonths: 3 });
    const cheapest = result.cheapest!;
    const recommended = result.recommended!;

    expect(cheapest.packs4000).toBe(0);
    expect(recommended.packs4000).toBe(3);
    expect(recommended.deliveredCost).toBeGreaterThan(cheapest.deliveredCost);
    expect(recommended.yuanPerThousand).toBeLessThan(cheapest.yuanPerThousand);
    expect(recommended.surplusBeads).toBe(11700);
    expect(recommended.usefulSurplusBeads).toBe(11700);
    expect(recommended.netValue).toBeGreaterThanOrEqual(0);
    expect(result.reason).toContain("预计替代价值覆盖差额");
  });

  it("does not upgrade without usable per-colour demand even if the 4000 pack has a lower unit price", () => {
    const result = optimizeTierBundle(inputs(0), seller, { thinRates: false, horizonMonths: 3 });

    expect(result.recommended?.packs4000).toBe(0);
    expect(result.options.find((option) => option.packs4000 === 3)?.usefulSurplusBeads).toBe(0);
  });

  it("subtracts carried stock before valuing extra beads over one or three months", () => {
    const rows = [
      ...inputs(1000),
      { code: "B1", requiredNeed: 0, afterPlan: 5000, monthlyUse: 1000, isFast: true, isOptionalStockup: true }
    ];
    const month = optimizeTierBundle(rows, seller, { horizonMonths: 1 });
    const quarter = optimizeTierBundle(rows, seller, { horizonMonths: 3 });

    expect(month.recommended?.packs4000).toBe(0);
    expect(quarter.recommended?.packs4000).toBe(3);
    expect(quarter.recommended?.usefulSurplusBeads).toBe(9000);
    expect(quarter.recommended?.items.some((item) => item.code === "B1")).toBe(false);
  });
});
