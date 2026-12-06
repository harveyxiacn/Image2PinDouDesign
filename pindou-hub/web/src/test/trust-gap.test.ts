import { describe, expect, it } from "vitest";
import { brokenReason, capOverallConfidence, legendGridGap } from "../lib/recognize/trust";

const base = { confidence: 0.95, capacityBad: false, headerBad: false, sizeBad: false, comparableDiffs: 0, materialDiffs: 0, cellCoverage: 1, legendUsed: true, reading: true };

describe("legend vs grid gap lowers the overall trust", () => {
  // 用户那张 46×51 图纸：图例与网格 10 个色号对不上、合计差 ~20%
  const diff = [
    { code: "ZG6", legend: 839, grid: 899 }, { code: "H10", legend: 637, grid: 644 }, { code: "M12", legend: 493, grid: 406 },
    { code: "A17", legend: 9, grid: 56 }, { code: "R25", legend: 10, grid: 19 }, { code: "B9", legend: 19, grid: 19 }
  ];
  it("measures total gap and the share of materially different colours", () => {
    const g = legendGridGap(diff);
    expect(g.totalGap).toBeLessThan(0.1);
    expect(g.materialShare).toBeCloseTo(4 / 6 - 0, 1); // ZG6 / M12 / A17 / R25 超出容差
  });
  it("caps at 45% when the totals disagree by more than 10%", () => {
    const out = capOverallConfidence({ ...base, totalGap: 0.2 });
    expect(out).toBeLessThanOrEqual(0.45);
  });
  it("caps at 45% when most colours disagree even if totals match", () => {
    const out = capOverallConfidence({ ...base, materialDiffs: 4, materialShare: 0.66, totalGap: 0.02 });
    expect(out).toBeLessThanOrEqual(0.45);
  });
  it("does not touch clean results", () => {
    expect(capOverallConfidence({ ...base, totalGap: 0, materialShare: 0 })).toBe(0.95);
    expect(capOverallConfidence({ ...base })).toBe(0.95);
  });
  it("explains why", () => {
    expect(brokenReason({ totalGap: 0.2, materialShare: 0.5 })).toBe("图例合计与网格合计相差 20%，50% 的色号图例与网格对不上");
    expect(brokenReason({ totalGap: 0.01, materialShare: 0 })).toBeNull();
  });
});
