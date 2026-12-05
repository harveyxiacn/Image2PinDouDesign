import { describe, expect, it } from "vitest";
import type { Txn } from "../lib/model";
import { checkBackup } from "../lib/backupCheck";
import { priceInfo, priceBySeller } from "../lib/colorStats";
import { costStats, spendBySeller } from "../lib/patternCost";
import { stockByCode } from "../lib/inventory";
import { makeOrder, normalizeOrder, editMeta, recordOrder } from "../lib/orders";
import { purchaseTxns } from "../lib/stockview";
import { defaultSellerId, sellerNameMap, listSellers } from "../lib/sellers";
import { orderSellerId } from "../components/orders/store";
import type { SharedPrefs } from "../lib/model";

let n = 0;
const buy = (code: string, qty: number, unit: number | undefined, at: number, sellerId?: string): Txn => ({
  id: `t${n++}`, code, delta: qty, kind: "purchase", at, updatedAt: at,
  ...(unit !== undefined ? { unitPrice: unit } : {}), ...(sellerId ? { sellerId } : {})
});
const prefs = (extra: Partial<SharedPrefs> = {}) => ({ id: "shared", updatedAt: 1, lowStock: 100, packSize: 1000, lossRate: 0, kitId: "", minStock: {}, packSizes: {}, ...extra }) as SharedPrefs;
const shop = (id: string, name: string) => ({ id, name, packs: [{ id: "p", beads: 1000, price: 2 }], kits: [], shipping: 0 });

describe("sellerId on txns survives the sync / backup paths", () => {
  const t = buy("A1", 1000, 0.002, 100, "s-abc");
  it("is kept by the JSON transport and by mergeRemote's record spread", () => {
    const wire = JSON.parse(JSON.stringify({ collection: "txns", id: t.id, data: t, updatedAt: t.updatedAt, deleted: false }));
    const stored = { ...wire.data, id: wire.id, updatedAt: wire.updatedAt };
    expect(stored.sellerId).toBe("s-abc");
  });
  it("backup validation accepts records with and without the field", () => {
    const old = buy("B1", 10, undefined, 50);
    const text = JSON.stringify({ records: [t, old].map((x) => ({ collection: "txns", id: x.id, data: x, updatedAt: x.updatedAt, deleted: false })) });
    const r = checkBackup(text);
    expect(r.ok && r.rejected.length).toBe(0);
    expect(r.ok && r.records.map((x) => x.data.sellerId)).toEqual(["s-abc", undefined]);
  });
  it("an old client that ignores the field still computes the same stock and prices", () => {
    const stripped = [t, buy("A1", 500, 0.004, 200)].map(({ sellerId: _s, ...rest }) => rest as Txn);
    const withField = [t, buy("A1", 500, 0.004, 200, "s-xyz")];
    expect(stockByCode(stripped)).toEqual(stockByCode(withField));
    expect(priceInfo(stripped, "A1")!.avg).toBeCloseTo(priceInfo(withField, "A1")!.avg, 10);
  });
});

describe("order receive writes sellerId", () => {
  it("purchaseTxns tags every row when given a seller, and none otherwise", () => {
    const tagged = purchaseTxns([{ code: "A1", qty: 100 }, { code: "B1", qty: 50 }], { device: "d", sellerId: "s1" });
    expect(tagged.every((x) => x.sellerId === "s1")).toBe(true);
    const plain = purchaseTxns([{ code: "A1", qty: 100 }], { device: "d" });
    expect("sellerId" in plain[0]).toBe(false);
  });
  it("order keeps the seller id through normalize and merge; hand-editing the seller name drops it", () => {
    const o = makeOrder({ items: [{ code: "A1", qty: 10 }], now: 1000, id: "o1", seller: "小店", sellerId: "s1" })!;
    expect(normalizeOrder(JSON.parse(JSON.stringify(o)))!.sellerId).toBe("s1");
    expect(editMeta(o, { note: "x" }, 2000).sellerId).toBe("s1");
    expect(editMeta(o, { seller: "别家" }, 2000).sellerId).toBeUndefined();
    expect(editMeta(o, { seller: "小店" }, 2000).sellerId).toBe("s1");
    const refreshed = recordOrder([o], { items: [{ code: "A1", qty: 10 }], now: 1500, sellerId: "s2" }).order!;
    expect(refreshed.sellerId).toBe("s2");
  });
  it("orderSellerId: stored id first, exact unique name second, never a guess", () => {
    const p = prefs({ sellers: [shop("s1", "小店"), shop("s2", "同名"), shop("s3", "同名")] });
    const base = { id: "o", at: 1, items: [], status: "placed" as const, updatedAt: 1 };
    expect(orderSellerId({ ...base, sellerId: "default" }, p)).toBe("default");
    expect(orderSellerId({ ...base, seller: "小店" }, p)).toBe("s1");
    expect(orderSellerId({ ...base, seller: "同名" }, p)).toBeUndefined();
    expect(orderSellerId({ ...base, seller: "路边摊" }, p)).toBeUndefined();
    expect(orderSellerId(base, p)).toBeUndefined();
  });
});

describe("per-seller price stats", () => {
  const txns = [
    buy("A1", 1000, 0.002, 10, "s1"), buy("A1", 3000, 0.004, 20, "s1"), // s1 avg = (2+12)/4000 = 0.0035
    buy("A1", 1000, 0.003, 30, "s2"),
    buy("A1", 1000, 0.001, 40), // 没记卖家
    buy("A1", 1000, undefined, 50, "s2"), // 没价格，不计入
    buy("B1", 100, 0.5, 5, "s1")
  ];
  it("priceBySeller gives avg / last / min / count, cheapest first", () => {
    const rows = priceBySeller(txns.filter((x) => x.code === "A1"));
    expect(rows.map((r) => r.sellerId)).toEqual(["s2", "s1"]);
    expect(rows[0]).toMatchObject({ avg: 0.003, last: 0.003, min: 0.003, count: 1 });
    expect(rows[1].avg).toBeCloseTo(0.0035, 10);
    expect(rows[1]).toMatchObject({ last: 0.004, lastAt: 20, min: 0.002, count: 2 });
  });
  it("priceInfo carries the sellers and counts unrecorded purchases without guessing", () => {
    const info = priceInfo(txns, "A1")!;
    expect(info.sellers.length).toBe(2);
    expect(info.unrecordedCount).toBe(1);
    expect(info.count).toBe(4);
    expect(priceInfo([buy("A1", 10, 0.01, 1)], "A1")!.sellers).toEqual([]);
  });
});

describe("spend by seller", () => {
  const txns = [buy("A1", 1000, 0.002, 1, "s1"), buy("B1", 1000, 0.004, 2, "s1"), buy("A1", 1000, 0.01, 3, "s2"), buy("C1", 500, 0.002, 4), buy("D1", 500, undefined, 5, "s3")];
  it("has an unrecorded row last and ignores unpriced / deleted rows", () => {
    const rows = spendBySeller([...txns, { ...buy("A1", 9999, 0.5, 6, "s2"), deleted: true }]);
    expect(rows.map((r) => r.sellerId)).toEqual(["s2", "s1", null]);
    expect(rows[0]).toMatchObject({ spent: 10, beads: 1000, perThousand: 10, count: 1 });
    expect(rows[1]).toMatchObject({ spent: 6, beads: 2000, perThousand: 3 });
    expect(rows[2]).toMatchObject({ spent: 1, beads: 500, perThousand: 2 });
  });
  it("costStats exposes it and adds up to totalSpent", () => {
    const stats = costStats([], txns, {});
    expect(stats.bySeller.reduce((a, r) => a + r.spent, 0)).toBeCloseTo(stats.totalSpent, 6);
  });
  it("only unrecorded purchases: a single unrecorded row; nothing priced: empty", () => {
    expect(spendBySeller([buy("A1", 100, 0.01, 1)]).map((r) => r.sellerId)).toEqual([null]);
    expect(spendBySeller([buy("A1", 100, undefined, 1, "s1")])).toEqual([]);
  });
});

describe("seller defaults and names", () => {
  it("default = latest recorded seller that still exists, else explicitly chosen seller, else none", () => {
    const p = prefs({ sellers: [shop("s1", "小店"), shop("s2", "大店")] });
    const txns = [buy("A1", 1, 0.1, 10, "s1"), buy("A1", 1, 0.1, 20, "s2"), buy("A1", 1, 0.1, 30, "gone")];
    expect(defaultSellerId(p, txns)).toBe("s2");
    expect(defaultSellerId(p, [])).toBe("");
    expect(defaultSellerId(prefs({ sellers: p.sellers, sellerId: "s1" }), [])).toBe("s1");
    expect(defaultSellerId(prefs({ sellerId: "removed" }), [])).toBe("");
    expect(defaultSellerId(p, [{ ...txns[1], deleted: true }])).toBe("");
  });
  it("name map knows the built-in seller even when hidden", () => {
    const p = prefs({ sellers: [shop("s1", "小店")], sellerDefaultHidden: true });
    expect(listSellers(p).map((s) => s.id)).toEqual(["s1"]);
    expect(sellerNameMap(p).default).toBeTruthy();
    expect(sellerNameMap(p).s1).toBe("小店");
  });
});
