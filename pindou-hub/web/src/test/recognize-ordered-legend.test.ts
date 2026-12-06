import { describe, expect, it } from "vitest";
import { MARD_PALETTE } from "@engine/palette";
import { applyOrderedLegend, codeKey, legendOrder, solveOrderedLegend, splitNearWhiteByChip } from "../lib/recognize/orderedLegend";
import type { TemplateRank } from "../lib/recognize/glyph";

const rgbOf = (code: string) => MARD_PALETTE.find((p) => p.code === code)!.rgb;
/** 候选里 truth 的相关性略低于一个“形近”的错号：不看顺序时会选错。 */
const ranksFor = (truth: string, lookalike: string): TemplateRank[] => [
  { code: lookalike, comb: 0.6, corr: 0.6, de: 2, ratio: 1.05 },
  { code: truth, comb: 0.5, corr: 0.5, de: 2, ratio: 1.05 }
];

describe("codeKey", () => {
  it("sorts by letter then number", () => {
    const codes = ["M12", "F14", "F3", "A26", "F4", "H2", "A1"];
    expect([...codes].sort((a, b) => codeKey(a) - codeKey(b))).toEqual(["A1", "A26", "F3", "F4", "F14", "H2", "M12"]);
  });
});

describe("legendOrder", () => {
  it("reads rows left to right, top to bottom", () => {
    const chips = [{ x: 50, y: 10 }, { x: 10, y: 12 }, { x: 30, y: 60 }, { x: 5, y: 58 }];
    expect(legendOrder(chips, [0, 1, 2, 3])).toEqual([1, 0, 3, 2]);
  });
});

describe("solveOrderedLegend", () => {
  const truth = ["A1", "A17", "B8", "B9", "C6", "F3", "F4", "F15", "F21", "G4", "M10", "M12"];
  const look: Record<string, string> = { F3: "F9", F15: "G8", A17: "H8", G4: "A6" };
  const chips = truth.map((c, i) => ({ x: 20 + i * 30, y: 5, rgb: rgbOf(c), count: 10, code: "X" + i, guessed: true }));
  const groups = truth.map((c, i) => ({ id: i, rgb: rgbOf(c), count: 20, ranks: ranksFor(c, look[c] ?? "H1") }));

  it("uses the sorted order to reject look-alikes that break it", () => {
    const res = solveOrderedLegend(chips, groups, null, { maxLoss: 0.2 });
    expect(res.used).toBe(true);
    // G4 -> A6 would break the order (it comes after F21); H8 for A17 would break it as well
    expect(res.codes[truth.indexOf("A17")]).not.toBe("H8");
    expect(res.codes[truth.indexOf("F15")]).not.toBe("G8");
    expect(res.codes[truth.indexOf("G4")]).not.toBe("A6");
    const named = res.codes.filter(Boolean) as string[];
    for (let i = 1; i < named.length; i += 1) expect(codeKey(named[i])).toBeGreaterThan(codeKey(named[i - 1]));
  });

  it("is not used when chips are far too few", () => {
    expect(solveOrderedLegend(chips.slice(0, 3), groups.slice(0, 3), null).used).toBe(false);
  });

  it("merges duplicate chips of the same colour and keeps the one with a count", () => {
    const dup = [...chips, { ...chips[2], x: chips[2].x + 2, count: 37 }];
    dup[2] = { ...dup[2], count: null as unknown as number };
    const res = solveOrderedLegend(dup, groups, null, { maxLoss: 0.2 });
    expect(Object.keys(res.dup).length).toBe(1);
  });
});

describe("splitNearWhiteByChip", () => {
  const paper = { r: 248, g: 249, b: 251 };
  const chip = { rgb: { r: 233, g: 235, b: 231 }, count: 37 };
  it("picks the small clusters whose cell counts add up to the chip count", () => {
    const clusters = [
      { id: 1, count: 30, rgb: { r: 234, g: 231, b: 237 } },
      { id: 2, count: 6, rgb: { r: 233, g: 237, b: 234 } },
      { id: 3, count: 585, rgb: paper }
    ];
    expect(splitNearWhiteByChip(chip, paper, clusters).sort()).toEqual([1, 2]);
  });
  it("returns nothing when no combination matches the count", () => {
    expect(splitNearWhiteByChip({ ...chip, count: 400 }, paper, [{ id: 1, count: 30, rgb: { r: 234, g: 231, b: 237 } }])).toEqual([]);
  });
});

describe("applyOrderedLegend", () => {
  it("does nothing when chips carry no position", () => {
    const votes: Record<number, string> = {};
    const pal = ["A1", "A17", "B8", "B9", "C6", "F4"].map((c) => ({ code: c, rgb: rgbOf(c), count: 5 }));
    expect(applyOrderedLegend(pal, [], {}, [], votes, null)).toBeNull();
    expect(votes).toEqual({});
  });
});
