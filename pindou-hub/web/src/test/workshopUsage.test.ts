import { describe, expect, it } from "vitest";
import { parseWorkshopUsage } from "../lib/workshopUsage";

describe("parseWorkshopUsage", () => {
  it("accepts the workshop CSV, its extended mapping columns, and Excel tabs", () => {
    const plain = parseWorkshopUsage("色号,颜色名称,HEX,数量\nA1,米黄,#faf4c8,120\nH7,蓝色,#123456,45");
    expect(plain).toEqual({ ok: true, preview: { counts: { A1: 120, H7: 45 }, colorCount: 2, total: 165 } });

    const extended = parseWorkshopUsage("色号\t颜色名称\tHEX\t数量\t对照品牌\t对照色号\t对照名称\t对照HEX\t色差ΔE\nA1\t米黄\t#faf4c8\t120\tArtkal\tS1\t米黄\t#faf4c8\t0");
    expect(extended).toEqual({ ok: true, preview: { counts: { A1: 120 }, colorCount: 1, total: 120 } });
  });

  it("does not let an empty export clear the current editor", () => {
    const result = parseWorkshopUsage("\uFEFF色号,颜色名称,HEX,数量\n");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toEqual([expect.stringContaining("不能清空")]);
  });

  it("rejects wrong headers and reports malformed lines without partially importing", () => {
    const result = parseWorkshopUsage("色号,库存,在途\nA1,100,0");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toEqual([expect.stringContaining("第 1 行")]);

    const broken = parseWorkshopUsage("色号,颜色名称,HEX,数量\nA1,米黄,#faf4c8,120\nA1,米黄,#faf4c8,2\nZZ9,未知,#faf4c8,2\nH7,蓝色,#123456,3.5\nB1,,#ffffff,2");
    expect(broken.ok).toBe(false);
    if (!broken.ok) {
      expect(broken.errors).toHaveLength(4);
      expect(broken.errors.join("\n")).toContain("第 3 行");
      expect(broken.errors.join("\n")).toContain("第 4 行");
      expect(broken.errors.join("\n")).toContain("第 5 行");
      expect(broken.errors.join("\n")).toContain("第 6 行");
    }
  });

  it("rejects mismatched columns and malformed quoting", () => {
    const wrongColumns = parseWorkshopUsage("色号,颜色名称,HEX,数量,对照品牌\nA1,米黄,#faf4c8,120");
    expect(wrongColumns.ok).toBe(false);
    if (!wrongColumns.ok) expect(wrongColumns.errors[0]).toContain("表头");

    const badQuotes = parseWorkshopUsage("色号,颜色名称,HEX,数量\nA1,\"米黄,#faf4c8,120");
    expect(badQuotes.ok).toBe(false);
    if (!badQuotes.ok) expect(badQuotes.errors[0]).toContain("第 2 行");
  });
});
