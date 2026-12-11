import { describe, expect, it } from "vitest";
import { quoteManualPacks } from "../lib/manualPackQuote";
import { builtinSeller } from "../lib/sellers";

describe("manual actual pack quote", () => {
  it("prices exact default 4000-tier combinations plus the current 1200 price", () => {
    const quote = quoteManualPacks({ seller: builtinSeller(), packs4000: 3, packs1200: 2 });
    expect(quote.available).toBe(true);
    expect(quote.isExact4000Order).toBe(true);
    expect(quote.cost4000).toBe(11.88);
    expect(quote.cost1200).toBe(2.52);
    expect(quote.goodsCost).toBe(14.4);
    expect(quote.deliveredCost).toBe(14.4);
    expect(quote.tierLabel).toBe("3色套餐");
    expect(quote.available4000PackCounts).toEqual([3, 9, 14, 19]);
  });

  it("keeps exact stackable combinations exact", () => {
    const nine = quoteManualPacks({ seller: builtinSeller(), packs4000: 9, packs1200: 1 });
    expect(nine).toMatchObject({ isExact4000Order: true, cost4000: 28.98, cost1200: 1.26, goodsCost: 30.24 });

    const quote = quoteManualPacks({ seller: builtinSeller(), packs4000: 22, packs1200: 0 });
    expect(quote.isExact4000Order).toBe(true);
    expect(quote.cost4000).toBe(66.03);
    expect(quote.tierLabel).toBe("19色套餐 + 3色套餐");

    // 28 包不是机械地拿 19+9：两个 14 色套餐更便宜，验证“恰好 P 包”的全组合最优。
    const twentyEight = quoteManualPacks({ seller: builtinSeller(), packs4000: 28, packs1200: 0 });
    expect(twentyEight).toMatchObject({ isExact4000Order: true, cost4000: 82.66, tierLabel: "14色套餐×2" });
  });

  it("does not quote the next tier as the requested invalid 4000-pack count", () => {
    const quote = quoteManualPacks({ seller: builtinSeller(), packs4000: 13, packs1200: 1 });
    expect(quote.isExact4000Order).toBe(false);
    expect(quote.cost4000).toBeUndefined();
    expect(quote.goodsCost).toBeUndefined();
    expect(quote.deliveredCost).toBeUndefined();
    expect(quote.nextOrderable4000).toMatchObject({ packs4000: 14, additionalPacks: 1, cost4000: 41.33, goodsCost: 42.59 });
    expect(quote.message).toContain("还差 1 包");
  });

  it("explains a small invalid count using the next actual orderable combination", () => {
    const quote = quoteManualPacks({ seller: builtinSeller(), packs4000: 1, packs1200: 0 });
    expect(quote.nextOrderable4000).toMatchObject({ packs4000: 3, additionalPacks: 2, cost4000: 11.88 });
  });

  it("uses the next single tier when a seller disables tier stacking", () => {
    const seller = builtinSeller();
    seller.packs = seller.packs.map((pack) => (pack.id === "p4000" ? { ...pack, stackable: false } : pack));
    const quote = quoteManualPacks({ seller, packs4000: 6, packs1200: 0 });
    expect(quote.isExact4000Order).toBe(false);
    expect(quote.nextOrderable4000).toMatchObject({ packs4000: 9, additionalPacks: 3, cost4000: 28.98 });
  });

  it("handles a very large exact count without a target-sized DP", () => {
    const quote = quoteManualPacks({ seller: builtinSeller(), packs4000: 1_000_000, packs1200: 0 });
    expect(quote.isExact4000Order).toBe(true);
    expect(quote.tierBreakdown?.reduce((sum, item) => sum + item.packs * item.count, 0)).toBe(1_000_000);
    expect(quote.cost4000).toBeGreaterThan(0);
  });

  it("rejects non-integer actual counts", () => {
    const quote = quoteManualPacks({ seller: builtinSeller(), packs4000: 3.5, packs1200: 1 });
    expect(quote.available).toBe(false);
    expect(quote.message).toContain("非负整数");
  });
});
