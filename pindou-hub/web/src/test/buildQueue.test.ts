import { describe, expect, it } from "vitest";
import type { Pattern } from "../lib/model";
import { addToQueue, analyzeQueue, moveInQueue, removeFromQueue, restockText, validQueue, verdictText } from "../lib/buildQueue";
import { estimateCostForRows } from "../lib/purchase";

function pat(id: string, counts: Record<string, number>, over: Partial<Pattern> = {}): Pattern {
  return { id, name: `图${id}`, kind: "manual", method: "manual", counts, status: "planned", copies: 1, tags: [], notes: "", createdAt: 1, updatedAt: 1, ...over };
}
const base = { lossRate: 0, lowStock: 0 };

describe("buildQueue", () => {
  it("allocates stock in order: swapping two patterns changes who is short", () => {
    const patterns = [pat("a", { A1: 800 }), pat("b", { A1: 800 })];
    const stock = { A1: 1200 };
    const ab = analyzeQueue({ ...base, queue: ["a", "b"], patterns, stock });
    expect(ab.rows.map((r) => r.verdict)).toEqual(["ready", "short"]);
    expect(ab.rows[1].short).toEqual([{ code: "A1", need: 800, have: 400, gap: 400 }]);
    expect(ab.readyCount).toBe(1);
    const ba = analyzeQueue({ ...base, queue: ["b", "a"], patterns, stock });
    expect(ba.rows.map((r) => r.id)).toEqual(["b", "a"]);
    expect(ba.rows[0].verdict).toBe("ready");
    expect(ba.rows[1].short[0].gap).toBe(400);
  });

  it("a short pattern still takes what is left, so later ones see less", () => {
    const r = analyzeQueue({ ...base, queue: ["a", "b"], patterns: [pat("a", { A1: 1500 }), pat("b", { A1: 100 })], stock: { A1: 1200 } });
    expect(r.rows[0].short[0]).toMatchObject({ have: 1200, gap: 300 });
    expect(r.rows[1].short[0]).toMatchObject({ have: 0, gap: 100 });
    expect(r.shortfall).toEqual({ A1: 400 });
  });

  it("multiplies by copies and adds loss", () => {
    const r = analyzeQueue({ ...base, lossRate: 0.1, queue: ["a"], patterns: [pat("a", { A1: 100 }, { copies: 3 })], stock: { A1: 320 } });
    expect(r.rows[0].needs).toEqual({ A1: 330 });
    expect(r.rows[0].short).toEqual([{ code: "A1", need: 330, have: 320, gap: 10 }]);
    expect(r.rows[0].copies).toBe(3);
  });

  it("ignores unknown, deleted, finished and duplicate ids", () => {
    const patterns = [pat("a", { A1: 10 }), pat("done", { A1: 10 }, { status: "done" }), pat("gone", { A1: 10 }, { deleted: true })];
    expect(validQueue(["x", "a", "done", "gone", "a"], patterns)).toEqual(["a"]);
    const r = analyzeQueue({ ...base, queue: ["x", "done", "a", "gone"], patterns, stock: { A1: 100 } });
    expect(r.rows.map((x) => x.id)).toEqual(["a"]);
    expect(r.state).toBe("ready");
    expect(analyzeQueue({ ...base, queue: undefined, patterns, stock: {} }).state).toBe("empty");
  });

  it("a finished pattern drops out and frees its beads for the next one", () => {
    const stock = { A1: 1000 };
    const before = analyzeQueue({ ...base, queue: ["a", "b"], patterns: [pat("a", { A1: 900 }), pat("b", { A1: 500 })], stock });
    expect(before.rows[1].verdict).toBe("short");
    const after = analyzeQueue({ ...base, queue: ["a", "b"], patterns: [pat("a", { A1: 900 }, { status: "done" }), pat("b", { A1: 500 })], stock });
    expect(after.rows.map((x) => x.verdict)).toEqual(["ready"]);
  });

  it("in-transit beads turn short into readyAfterArrival, and are not bought again", () => {
    const patterns = [pat("a", { A1: 1000 }), pat("b", { B1: 500 })];
    const r = analyzeQueue({ ...base, queue: ["a", "b"], patterns, stock: { A1: 400, B1: 500 }, transit: { A1: 600 } });
    expect(r.rows[0].verdict).toBe("readyAfterArrival");
    expect(r.rows[1].verdict).toBe("ready");
    expect(r.readyCount).toBe(0);
    expect(r.state).toBe("transit");
    expect(r.toBuy).toEqual({});
    expect(r.packCount).toBe(0);
    expect(verdictText(r)).toBe("在途的货到了就够");
    const partial = analyzeQueue({ ...base, queue: ["a"], patterns, stock: { A1: 400 }, transit: { A1: 100 } });
    expect(partial.rows[0].verdict).toBe("short");
    expect(partial.toBuy).toEqual({ A1: 500 });
    expect(partial.buy[0]).toMatchObject({ shortfall: 600, inTransit: 100, need: 500 });
  });

  it("uses the current seller's whole-order estimate, while retaining colour availability", () => {
    const r = analyzeQueue({ ...base, queue: ["a", "b", "c"], patterns: [pat("a", { A1: 3900 }), pat("b", { P5: 3900 }), pat("c", { B2: 100 })], stock: {} });
    const by = Object.fromEntries(r.buy.map((b) => [b.code, b]));
    const quote = estimateCostForRows(Object.entries(r.toBuy).map(([code, qty]) => ({ code, qty })));
    expect(r.packLines).toEqual(quote.lines);
    expect(r.cost).toBe(quote.cost);
    expect(r.buyBeads).toBe(quote.beads);
    expect(by.A1).toMatchObject(quote.byCode.A1);
    expect(by.P5.lines.some((l) => l.beads === 4000)).toBe(false);
    expect(by.P5.packText).toBe("4×1200");
    expect(by.B2.packText).toBe("1×1200");
    expect(r.buy.every((b) => b.lines.every((l) => l.beads !== 500))).toBe(true);
    expect(r.buyBeads).toBe(r.buy.reduce((s, b) => s + b.beads, 0));
    expect(r.cost).toBeCloseTo(r.buy.reduce((s, b) => s + b.cost, 0), 6);
    expect(r.packCount).toBe(r.buy.reduce((s, b) => s + b.lines.reduce((x, l) => x + l.n, 0), 0));
  });

  it("reports leftover and colours that fall below the low-stock line", () => {
    const r = analyzeQueue({ queue: ["a"], patterns: [pat("a", { A1: 900, B1: 100 })], stock: { A1: 1200, B1: 1200, C1: 50 }, lossRate: 0, lowStock: 400, minStock: { B1: 100 } });
    expect(r.leftover).toEqual({ A1: 300, B1: 1100, C1: 50 });
    expect(r.lowAfter).toEqual([{ code: "A1", after: 300, floor: 400 }]);
  });

  it("verdict texts and restock text", () => {
    const patterns = [pat("a", { A1: 500 }), pat("b", { P5: 100, B1: 50 })];
    const none = analyzeQueue({ ...base, queue: ["a", "b"], patterns, stock: { A1: 1000, P5: 1000, B1: 1000 } });
    expect(verdictText(none)).toBe("库存够，这 2 张都可以直接拼");
    expect(restockText(none)).toBe("");
    const part = analyzeQueue({ ...base, queue: ["a", "b"], patterns, stock: { A1: 1000 } });
    expect(part.state).toBe("partial");
    expect(verdictText(part)).toBe("前 1 张可以直接拼，后面 1 张要补 2 个色号（买 2 包，约 ¥2.52）");
    expect(restockText(part)).toBe("B1 50 1×1200\nP5 100 1×1200\n合计 2 包 2400 颗 ¥2.52");
    const first = analyzeQueue({ ...base, queue: ["b", "a"], patterns, stock: {} });
    expect(first.state).toBe("short");
    expect(verdictText(first)).toBe("第一张就缺 2 个色号，先补货");
  });

  it("is deterministic and reorders without mutating", () => {
    const q = ["a", "b", "c"];
    expect(moveInQueue(q, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveInQueue(q, "a", -1)).toBe(q);
    expect(moveInQueue(q, "c", 1)).toBe(q);
    expect(q).toEqual(["a", "b", "c"]);
    expect(addToQueue(q, ["c", "d", "d"])).toEqual(["a", "b", "c", "d"]);
    expect(removeFromQueue(q, "b")).toEqual(["a", "c"]);
    const patterns = [pat("a", { A1: 700 }), pat("b", { A1: 700, B1: 3 })];
    const i = { ...base, queue: q, patterns, stock: { A1: 900 } };
    expect(analyzeQueue(i)).toEqual(analyzeQueue(i));
  });
});
