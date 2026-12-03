import { describe, expect, it } from "vitest";
import { costStats } from "../lib/patternCost";
import type { Pattern, Txn } from "../lib/model";

function pattern(overrides: Partial<Pattern> = {}): Pattern {
  return {
    id: "p1",
    name: "测试图纸",
    kind: "manual",
    method: "manual",
    counts: {},
    status: "done",
    copies: 1,
    tags: [],
    notes: "",
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  };
}

const TXNS: Txn[] = [
  { id: "p1", code: "H7", delta: 1000, kind: "purchase", unitPrice: 0.002, at: 10, updatedAt: 10 },
  { id: "p2", code: "H7", delta: 1000, kind: "purchase", unitPrice: 0.004, at: 20, updatedAt: 20 },
  { id: "p3", code: "A1", delta: 1000, kind: "purchase", unitPrice: 0.001, at: 30, updatedAt: 30 }
];

describe("cost stats", () => {
  it("values stock with per-code weighted prices and falls back to the global average", () => {
    const stats = costStats(
      [pattern({ counts: { H7: 500, A1: 1000 }, copies: 2 })],
      TXNS,
      { H7: 500, A1: 2000, C7: 100 }
    );

    expect(stats.hasPricing).toBe(true);
    expect(stats.totalSpent).toBe(7);
    expect(stats.purchasedBeads).toBe(3000);
    expect(stats.avgPerThousand).toBe(2.33);
    // H7: 500 × 0.003 = 1.5；A1: 2000 × 0.001 = 2；C7 用全站均价 7/3000 ≈ 0.002333 → 0.23
    expect(stats.stockValue).toBe(3.73);
    expect(stats.stockBeads).toBe(2600);
    expect(stats.stockColors).toBe(3);
    expect(stats.stockPricedBeads).toBe(2500);
    expect(stats.stockCoverage).toBeCloseTo(2500 / 2600, 6);
    // 2 份：500×2×0.003 + 1000×2×0.001 = 5 元
    expect(stats.completedWorks).toBe(1);
    expect(stats.completedCost).toBe(5);
    expect(stats.avgCostPerWork).toBe(5);
    expect(stats.topColors.map((row) => row.code)).toEqual(["A1", "H7"]);
    expect(stats.topColors[0].value).toBe(2);
  });

  it("reports no pricing instead of inventing zero costs", () => {
    const stats = costStats([pattern({ counts: { A1: 100 } })], [], { A1: 100 });
    expect(stats.hasPricing).toBe(false);
    expect(stats.totalSpent).toBe(0);
    expect(stats.avgPerThousand).toBeNull();
    expect(stats.stockValue).toBe(0);
    expect(stats.stockCoverage).toBe(0);
    expect(stats.avgCostPerWork).toBeNull();
    expect(stats.topColors).toEqual([]);
  });

  it("ignores deleted patterns and deleted or unpriced purchase rows", () => {
    const stats = costStats(
      [pattern({ id: "gone", deleted: true, counts: { A1: 999 } })],
      [
        ...TXNS,
        { id: "x", code: "A1", delta: 1000, kind: "purchase", at: 40, updatedAt: 40 },
        { id: "y", code: "H7", delta: 1000, kind: "purchase", unitPrice: 0.01, deleted: true, at: 50, updatedAt: 50 }
      ],
      { A1: 100 }
    );
    expect(stats.completedWorks).toBe(0);
    expect(stats.totalSpent).toBe(7);
    expect(stats.purchasedBeads).toBe(3000);
    expect(stats.stockValue).toBe(0.1);
  });
});
