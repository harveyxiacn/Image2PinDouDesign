import { describe, expect, it } from "vitest";
import { shoppingList } from "../lib/inventory";
import { DEFAULT_PREFS } from "../lib/model";
import { autoPackLines, availableDefaultPackSizes, availablePackSizes, isAutoPack, packCountOfRow, packLinesText, packSizeFor, referencePack, roundToPacks } from "../lib/packRounding";
import { estimateCostForRows, linesBeads, linesCost } from "../lib/purchase";
import { builtinSeller } from "../lib/sellers";

const base = { ...DEFAULT_PREFS, lossRate: 0, lowStock: 0, packSizes: {} };
const seller = builtinSeller();
const lines = (code: string, shortfall: number, prefs = base) => shoppingList({}, { [code]: shortfall }, prefs, false, seller)[0];

describe("auto pack rounding (restock packs 4000 / 1200)", () => {
  it("a 30-bead shortfall buys exactly one 1200 pack", () => {
    const row = lines("A1", 30);
    expect(row.buy).toBe(1200);
    expect(row.packLines?.map((l) => [l.beads, l.n])).toEqual([[1200, 1]]);
  });

  it("undefined packMode behaves as auto, and 'auto' is the same", () => {
    expect(base.packMode).toBeUndefined();
    expect(lines("A1", 30).buy).toBe(1200);
    expect(lines("A1", 30, { ...base, packMode: "auto" }).buy).toBe(1200);
  });

  it("uses a 4000 pack for A–M colours when it is cheaper, never for other series", () => {
    // 单色独立计算时 4000 颗参考价 ¥3.96（3 色档均价）< 4×1200=¥5.04；4100 颗用 4×1200=¥5.04 比 4000+1200=¥5.22 更省
    const am = lines("A1", 3900);
    expect(am.buy).toBe(4000);
    expect(am.packLines?.map((l) => [l.beads, l.n])).toEqual([[4000, 1]]);
    const big = lines("M5", 7900);
    expect(packLinesText(big.packLines)).toBe("4000 颗 ×2");
    expect(big.buy).toBe(8000);
    const other = lines("P5", 3900);
    expect(other.packLines?.some((l) => l.beads === 4000)).toBe(false);
    expect(other.buy).toBe(4800);
    expect(lines("ZG1", 4100).packLines?.some((l) => l.beads === 4000)).toBe(false);
  });

  it("never picks a 500 pack", () => {
    for (const code of ["A1", "H7", "P5"]) {
      for (const need of [1, 30, 450, 500, 1300, 2000, 5000, 12000]) {
        const row = lines(code, need);
        expect(row.packLines?.every((l) => l.beads !== 500)).toBe(true);
        expect(row.buy).toBeGreaterThanOrEqual(need);
      }
    }
  });

  it("rounds the low-stock top-up gap the same way", () => {
    const prefs = { ...base, lowStock: 200 };
    const rows = shoppingList({ A1: 300 }, { A1: 200 }, prefs, true, seller);
    expect(rows).toEqual([expect.objectContaining({ code: "A1", reason: "low", buy: 1200 })]);
    expect(rows[0].packLines?.map((l) => [l.beads, l.n])).toEqual([[1200, 1]]);
  });

  it("ignores an obsolete per-colour size for the built-in seller", () => {
    const row = lines("A1", 30, { ...base, packSizes: { A1: 250 } });
    expect(row.buy).toBe(1200);
    expect(row.packLines?.map((l) => [l.beads, l.n])).toEqual([[1200, 1]]);
    expect(isAutoPack({ ...base, packSizes: { A1: 250 } }, "A1")).toBe(false);
    expect(isAutoPack({ ...base, packSizes: { A1: 250 } }, "B1")).toBe(true);
    // 旧偏好不妨碍其它色号继续按实际在售包装购买
    expect(shoppingList({}, { A1: 30, B1: 30 }, { ...base, packSizes: { A1: 250 } }, false, seller).map((r) => [r.code, r.buy]).sort()).toEqual([["A1", 1200], ["B1", 1200]]);
  });

  it("ignores an obsolete built-in fixed size and returns to real packages", () => {
    const prefs = { ...base, packMode: "fixed" as const, packSize: 1000 };
    const row = lines("A1", 1001, prefs);
    expect(row.buy).toBe(1200);
    expect(row.packLines?.map((l) => [l.beads, l.n])).toEqual([[1200, 1]]);
    expect(packCountOfRow(row, prefs, seller)).toBe(1);
    expect(packSizeFor("A1", prefs, seller)).toBe(1200);
  });

  it("works without a seller argument (built-in seller)", () => {
    expect(shoppingList({}, { A1: 30 }, base, false)[0].buy).toBe(1200);
  });

  it("reference pack is the smallest pack the colour can really be bought in", () => {
    expect(referencePack("A1", seller)).toBe(1200);
    expect(referencePack("P5", seller)).toBe(1200);
    expect(packSizeFor("A1", base, seller)).toBe(1200);
    expect(packSizeFor("A1", { ...base, packSizes: { A1: 300 } }, seller)).toBe(1200);
    expect(referencePack("A1", { ...seller, packs: [] }, 777)).toBe(777);
  });

  it("only exposes packages that the selected seller can actually sell", () => {
    expect(availableDefaultPackSizes(seller)).toEqual([1200]);
    expect(availablePackSizes("A1", seller)).toEqual([1200, 4000]);
    expect(availablePackSizes("P5", seller)).toEqual([1200]);
    const custom = { ...seller, id: "custom", builtin: undefined, packs: [{ id: "p500", beads: 500, price: 1 }] };
    const prefs = { ...base, packMode: "fixed" as const, packSize: 500, packSizes: { A1: 500 } };
    expect(availableDefaultPackSizes(custom)).toEqual([500]);
    expect(autoPackLines(1, "A1", custom).map((l) => [l.beads, l.n])).toEqual([[500, 1]]);
    expect(roundToPacks(501, "A1", prefs, custom)).toEqual({ buy: 1000 });
    expect(packSizeFor("A1", prefs, custom)).toBe(500);
  });

  it("falls back to the fixed pack when the seller has no usable pack", () => {
    const none = { ...seller, packs: [] };
    expect(roundToPacks(30, "A1", { ...base, packSize: 500 }, none)).toEqual({ buy: 500 });
  });

  it("pack counts and cost come from the same packs as the cost estimate for flat-price sellers", () => {
    const flatSeller = { ...seller, packs: seller.packs.map(({ tiers: _t, stackable: _s, ...p }) => p) };
    const rows = shoppingList({}, { A1: 4100, B2: 30, P5: 3900, H7: 9000 }, base, false, flatSeller);
    const packLines = rows.flatMap((r) => r.packLines ?? []);
    const est = estimateCostForRows(rows.map((r) => ({ code: r.code, qty: r.buy })), 1.26, flatSeller);
    expect(est.beads).toBe(rows.reduce((a, r) => a + r.buy, 0));
    expect(est.beads).toBe(linesBeads(packLines));
    expect(est.cost).toBeCloseTo(linesCost(packLines), 6);
    expect(rows.reduce((a, r) => a + packCountOfRow(r, base), 0)).toBe(packLines.reduce((a, l) => a + l.n, 0));
  });

  it("autoPackLines is empty for nothing to buy", () => {
    expect(autoPackLines(0, "A1", seller)).toEqual([]);
  });
});
