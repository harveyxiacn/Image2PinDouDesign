import { describe, expect, it } from "vitest";
import { estimatePattern } from "./patternEstimate";

describe("本图补货估算", () => {
  it("加损耗、扣库存、保护 200 颗，忽略本图之外的低库存色", () => {
    const counts = { A5: 3000 };
    const estimate = estimatePattern(counts, { owned: { A5: 800, B3: 7 } });
    expect(estimate.totalBeads).toBe(3000);
    expect(estimate.quote).toMatchObject({
      deliveredCost: 3.78, smallPacksCount: 3, packs4000: 0, surplusBeads: 1050,
      items: [{ code: "A5", requiredNeed: 2550 }]
    });
    expect(estimatePattern(counts, { owned: { A5: 3350 } }).quote).toBeNull();
    expect(estimatePattern(counts, { owned: { A5: 3349 } }).quote?.deliveredCost).toBe(1.26);
    expect(estimatePattern({}).quote).toBeNull();
  });

  it("同色多包算多个包位，A–M 之外的颜色只用 1200 颗装", () => {
    const demand = { A5: 11428, P1: 4000 };
    expect(estimatePattern(demand).quote).toMatchObject({
      packs4000: 3, smallPacksCount: 4, deliveredCost: 16.92,
      items: expect.arrayContaining([
        expect.objectContaining({ code: "A5", packs4000: 3 }),
        expect.objectContaining({ code: "P1", packsSmall: 4, packs4000: 0 })
      ])
    });
  });

  it.each([[3, 11.88], [9, 28.98], [14, 41.33], [19, 54.15]])("整单按 %i 包阶梯报价", (size, price) => {
    const counts = Object.fromEntries(Array.from({ length: size }, (_, i) => ["A" + (i + 1), 3809]));
    expect(estimatePattern(counts).quote).toMatchObject({ packs4000: size, deliveredCost: price });
  });

  it("十色各需 3500 颗时比较整单总价，使用 9 大包和 3 小包", () => {
    const counts = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["B" + (i + 1), 3333]));
    expect(estimatePattern(counts).quote).toMatchObject({
      deliveredCost: 32.76, packs4000: 9, smallPacksCount: 3, totalBeads: 39600, surplusBeads: 4600
    });
  });

  it.each([[8, 9, 28.98], [13, 14, 41.33], [18, 19, 54.15]])("需要 %i 大包时允许多买一包降低实付", (size, actual, price) => {
    const counts = Object.fromEntries(Array.from({ length: size }, (_, i) => ["A" + (i + 1), 3809]));
    const quote = estimatePattern(counts).quote!;
    expect(quote).toMatchObject({ packs4000: actual, deliveredCost: price, surplusBeads: 4000 });
    expect(quote.items.filter((item) => item.packs4000 === 2)).toHaveLength(1);
  });
});
