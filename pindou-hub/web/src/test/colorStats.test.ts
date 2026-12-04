import { describe, expect, it } from "vitest";
import type { Pattern, Txn } from "../lib/model";
import { colorStats, priceInfo, slowMovers, stockSeries } from "../lib/colorStats";

const NOW = Date.UTC(2026, 10, 15, 12);
const DAY = 86_400_000;
let seq = 0;
const tx = (code: string, kind: Txn["kind"], delta: number, ago: number, extra: Partial<Txn> = {}): Txn => {
  const at = NOW - ago * DAY;
  return { id: `t${String(seq++).padStart(4, "0")}`, code, delta, kind, at, updatedAt: at, ...extra };
};
const pat = (counts: Record<string, number>, extra: Partial<Pattern> = {}): Pattern => ({ id: `p${seq++}`, name: "x", kind: "manual", method: "manual", counts, status: "planned", copies: 1, tags: [], notes: "", createdAt: 1, updatedAt: 1, ...extra });
const useEvents = (code: string, n: number) => Array.from({ length: n }, (_, i) => tx(code, "consume", -100, 10 + i * 20, { batchId: `b${seq++}` }));

describe("colorStats", () => {
  it("thin data: no txns gives a single point, no rate, no cover, no price", () => {
    const s = colorStats("A1", [], [], NOW);
    expect(s.series).toEqual([{ at: NOW, qty: 0 }]);
    expect(s.thin).toBe(true);
    expect(s.monthlyUse).toBeNull();
    expect(s.daysOfCover).toBeNull();
    expect(s.price).toBeNull();
    expect(s.planned).toBe(0);
  });

  it("builds the series from txns and ignores deleted ones", () => {
    const txns = [tx("A1", "purchase", 1000, 60), tx("A1", "consume", -300, 30), tx("A1", "purchase", 500, 10, { deleted: true })];
    const s = stockSeries(txns, "A1", NOW);
    expect(s.map((p) => p.qty)).toEqual([1000, 700, 700]);
    expect(s[s.length - 1].at).toBe(NOW);
    const st = colorStats("A1", txns, [], NOW);
    expect(st.seriesMin).toBe(700);
    expect(st.seriesMax).toBe(1000);
    expect(st.thin).toBe(false);
  });

  it("follows stocktake checkpoints like stockByCode", () => {
    const txns = [tx("A1", "purchase", 1000, 60), tx("A1", "stocktake", -400, 20, { absoluteQty: 600 }), tx("A1", "consume", -100, 5)];
    expect(stockSeries(txns, "A1", NOW).map((p) => p.qty)).toEqual([1000, 600, 500, 500]);
  });

  it("computes monthly use and days of cover; null when unused or stock is empty", () => {
    const txns = [tx("A1", "purchase", 5000, 100), ...useEvents("A1", 4), tx("B2", "purchase", 100, 100)];
    const a = colorStats("A1", txns, [], NOW);
    expect(a.monthlyUse).toBeGreaterThan(0);
    expect(a.daysOfCover).toBeCloseTo((a.stock / a.monthlyUse!) * 30, -1);
    const b = colorStats("B2", txns, [], NOW);
    expect(b.monthlyUse).toBe(0);
    expect(b.daysOfCover).toBeNull();
    const empty = colorStats("C3", [...txns, tx("C3", "purchase", 100, 50), tx("C3", "consume", -100, 40, { batchId: "z" })], [], NOW);
    expect(empty.stock).toBe(0);
    expect(empty.daysOfCover).toBeNull();
  });

  it("leaves rate null when consumption records are too few", () => {
    const s = colorStats("A1", [tx("A1", "purchase", 1000, 50), tx("A1", "consume", -100, 5)], [], NOW);
    expect(s.monthlyUse).toBeNull();
    expect(s.daysOfCover).toBeNull();
  });

  it("price info: last / weighted avg / min, ignoring unpriced and deleted", () => {
    const txns = [
      tx("A1", "purchase", 1000, 90, { unitPrice: 0.02 }),
      tx("A1", "purchase", 1000, 30, { unitPrice: 0.04 }),
      tx("A1", "purchase", 500, 5),
      tx("A1", "purchase", 1000, 1, { unitPrice: 0.01, deleted: true })
    ];
    const p = priceInfo(txns, "A1")!;
    expect(p.last).toBe(0.04);
    expect(p.avg).toBeCloseTo(0.03);
    expect(p.min).toBe(0.02);
    expect(p.count).toBe(2);
    expect(priceInfo([tx("A1", "purchase", 100, 1)], "A1")).toBeNull();
  });

  it("planned demand counts active patterns with copies only", () => {
    const ps = [pat({ A1: 100 }, { copies: 2 }), pat({ A1: 50 }, { status: "idea" }), pat({ A1: 70 }, { status: "done" })];
    expect(colorStats("A1", [], ps, NOW).planned).toBe(200);
  });
});

describe("slowMovers", () => {
  const base = [tx("A1", "purchase", 1000, 200, { unitPrice: 0.02 }), tx("B2", "purchase", 3000, 200, { unitPrice: 0.01 }), tx("C3", "purchase", 3000, 200)];

  it("lists idle stock sorted by value, flags estimated prices", () => {
    const rows = slowMovers(base, [], NOW);
    expect(rows.map((r) => r.code)).toEqual(["C3", "B2", "A1"]);
    expect(rows[0].value).toBeCloseTo(37.5); // 全站均价 0.0125
    expect(rows[0].estimated).toBe(true);
    expect(rows[1].value).toBeCloseTo(30);
    expect(rows[1].estimated).toBe(false);
    expect(rows[1].idleDays).toBe(200);
  });

  it("no prices at all: value null, sorted by beads", () => {
    const rows = slowMovers([tx("A1", "purchase", 500, 200), tx("B2", "purchase", 900, 200)], [], NOW);
    expect(rows.map((r) => [r.code, r.value])).toEqual([["B2", null], ["A1", null]]);
  });

  it("excludes recent use, recent purchase, wanted-by-plan, small stock, deleted txns", () => {
    const txns = [
      ...base,
      tx("A1", "consume", -50, 10),
      tx("B2", "purchase", 10, 20),
      tx("D4", "purchase", 100, 200),
      tx("E5", "purchase", 5000, 200, { deleted: true }),
      tx("F6", "purchase", 500, 30)
    ];
    expect(slowMovers(txns, [pat({ C3: 10 })], NOW)).toEqual([]);
  });

  it("a refunded consumption does not count as recent use; first stocktake anchors age", () => {
    const use = tx("A1", "consume", -100, 10);
    const back = tx("A1", "adjust", 100, 9, { refundOf: use.id });
    const rows = slowMovers([tx("A1", "purchase", 1000, 200), use, back], [], NOW);
    expect(rows.map((r) => r.code)).toEqual(["A1"]);
    expect(slowMovers([tx("Z9", "stocktake", 800, 30, { absoluteQty: 800 })], [], NOW)).toEqual([]);
  });
});
