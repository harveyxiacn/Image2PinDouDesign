import { describe, expect, it } from "vitest";
import { reconcileCounts } from "../lib/recognize/reconcile";
import type { LegendItem } from "../lib/recognize/types";

// 真实案例（酷酷鱼02，浏览器里识别）：网格数得很准（合计 3468，抬头 3455），图例 OCR 丢字 / 多字，
// 旧逻辑为了让合计恰好等于 3455，把 H7 735 改成 75、E15 155 改成 1165。量级说不通的读数不能当候选。
const item = (code: string, count: number, alts: number[] = []): LegendItem => ({ code, count, alts } as unknown as LegendItem);

describe("按总数挑读数：量级说不通的图例读数不采用", () => {
  const grid = { H7: 735, C22: 584, H2: 524, H12: 461, F15: 359, A19: 167, E15: 155, C7: 96, E1: 93, F14: 93, C16: 72, F19: 57, F25: 56, E10: 20 };
  const total = 3455;
  const legend = [item("H7", 75), item("H12", 46), item("F15", 385), item("E15", 1165), item("F14", 9), item("F19", 167), item("C22", 584), item("E10", 20)];

  it("网格数出几百格的色号，不会被差了几倍的图例读数顶掉", () => {
    const r = reconcileCounts({ current: { ...grid }, legend, grid, cellCodes: true, total, colors: null });
    expect(r.counts.H7).toBe(735);
    expect(r.counts.E15).toBe(155);
    expect(r.counts.H12).toBe(461);
    expect(r.counts.F14).toBe(93);
    expect(r.counts.F19).toBe(57);
    for (const c of r.changed) expect(c.to / c.from).toBeGreaterThan(0.59);
    for (const c of r.changed) expect(c.to / c.from).toBeLessThan(1.61);
  });

  it("量级说得通的小改动仍然可以按总数挑（原有能力保留）", () => {
    const g2 = { A1: 100, A2: 200, A3: 300 };
    const r = reconcileCounts({ current: { ...g2 }, legend: [item("A1", 100), item("A2", 210), item("A3", 300)], grid: g2, cellCodes: false, total: 610, colors: null });
    expect(r.counts.A2).toBe(210);
  });

  it("网格数很少（< 20 格）的色号不受这个限制", () => {
    const g3 = { A1: 5, A2: 300 };
    const r = reconcileCounts({ current: { ...g3 }, legend: [item("A1", 15), item("A2", 300)], grid: g3, cellCodes: false, total: 315, colors: null });
    expect(r.counts.A1).toBe(15);
  });
});
