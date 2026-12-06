import { describe, expect, it } from "vitest";
import { coerceInvisibleWhiteVotes } from "../lib/recognize/nearWhiteVotes";
import type { ColorCluster } from "../lib/recognize/types";

const cl = (id: number, r: number, g: number, b: number): ColorCluster => ({ id, count: 100, rgb: { r, g, b }, colorCode: "H2", code: null, empty: false, inkCells: 100, cells: [] });

describe("invisible pure-white legend chip", () => {
  it("turns a paper-white cluster read as H9 / H4 into H2 when the legend has other near-white chips but no H9", () => {
    const clusters = [cl(0, 250, 251, 251), cl(1, 249, 249, 252), cl(2, 233, 235, 231)];
    const votes: Record<number, string> = { 0: "H2", 1: "H9", 2: "H10" };
    expect(coerceInvisibleWhiteVotes(clusters, votes, ["H10"])).toBe(1);
    expect(votes).toEqual({ 0: "H2", 1: "H2", 2: "H10" });
  });
  it("keeps a vote that the legend has a chip for", () => {
    const clusters = [cl(1, 238, 238, 238)];
    const votes: Record<number, string> = { 1: "H9" };
    expect(coerceInvisibleWhiteVotes(clusters, votes, ["H9", "H10"])).toBe(0);
    expect(votes).toEqual({ 1: "H9" });
  });
  it("does nothing without any near-white chip in the legend", () => {
    const votes: Record<number, string> = { 1: "H9" };
    expect(coerceInvisibleWhiteVotes([cl(1, 249, 249, 252)], votes, [])).toBe(0);
  });
  it("leaves a genuinely grey cluster alone", () => {
    const votes: Record<number, string> = { 1: "H9" };
    expect(coerceInvisibleWhiteVotes([cl(1, 232, 232, 232)], votes, ["H10"])).toBe(0);
    expect(votes).toEqual({ 1: "H9" });
  });
});

import { renamePaperWhiteToH2 } from "../lib/recognize/nearWhiteVotes";
describe("paper-white clusters named by colour", () => {
  const make = () => ({
    grid: { cols: 3 }, backgroundHex: "#f8f8f8",
    matrix: [["H9", "H9", "M12"], ["H1", "H10", null]] as Array<Array<string | null>>,
    counts: { H9: 2, H1: 1, M12: 1, H10: 1 } as Record<string, number>,
    clusters: [
      { ...cl(0, 247, 249, 249), colorCode: "H9", code: "H9", cells: [0, 1] },
      { ...cl(1, 248, 248, 250), colorCode: "H1", code: "H1", cells: [3] },
      { ...cl(2, 233, 235, 231), colorCode: "H10", code: "H10", cells: [4] }
    ]
  });
  it("renames paper-coloured H9 / H1 to H2, keeps the grey chip's colour", () => {
    const r = make();
    expect(renamePaperWhiteToH2(r, ["H10", "M12"])).toBe(3);
    expect(r.counts).toEqual({ H2: 3, M12: 1, H10: 1 });
    expect(r.matrix[0].slice(0, 2)).toEqual(["H2", "H2"]);
  });
  it("does not rename a code the legend has a chip for", () => {
    const r = make();
    expect(renamePaperWhiteToH2(r, ["H9", "H1", "H10"])).toBe(0);
  });
});
