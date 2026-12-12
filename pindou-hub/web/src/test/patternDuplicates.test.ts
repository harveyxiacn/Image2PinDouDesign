import { describe, expect, it } from "vitest";
import { findPlannedPatternDuplicates, formatDuplicatePatternNotice } from "../lib/patternDuplicates";
import type { Pattern } from "../lib/model";

function pattern(patch: Partial<Pattern> = {}): Pattern {
  return {
    id: "p1", name: "旧图", kind: "manual", method: "manual", counts: { A1: 10, H7: 2 },
    status: "planned", copies: 2, tags: [], notes: "", createdAt: 1, updatedAt: 1, ...patch
  } as Pattern;
}

describe("pattern duplicate reminder", () => {
  it("only includes active planned and making patterns, ignoring copies and key order", () => {
    const matches = findPlannedPatternDuplicates([
      pattern({ id: "planned", updatedAt: 2 }),
      pattern({ id: "making", status: "making", name: "制作中", updatedAt: 3 }),
      pattern({ id: "idea", status: "idea" }),
      pattern({ id: "done", status: "done" }),
      pattern({ id: "deleted", deleted: true }),
      pattern({ id: "consumed", consumed: true }),
      pattern({ id: "different", counts: { A1: 11, H7: 2 } })
    ], { H7: 2, A1: 10 });
    expect(matches.map((item) => item.id)).toEqual(["making", "planned"]);
  });

  it("limits the visible names while retaining the total count", () => {
    const matches = [pattern({ name: "甲" }), pattern({ id: "p2", name: "乙" }), pattern({ id: "p3", name: "丙" }), pattern({ id: "p4", name: "丁" })];
    expect(formatDuplicatePatternNotice(matches)).toBe("每份用量相同的图纸有 甲（2份）、乙（2份）、丙（2份），另有 1 张。继续保存会把新图纸的用量再次计入采购清单。");
  });
});
