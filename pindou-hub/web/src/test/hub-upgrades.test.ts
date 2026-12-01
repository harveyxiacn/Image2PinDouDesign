import { describe, expect, it } from "vitest";
import { encodeDone, mergeBuild, newFlags, type BuildState } from "../lib/build";
import { stockByCode } from "../lib/inventory";
import type { Pattern, Txn } from "../lib/model";
import { parseVoiceStocktake } from "../lib/voiceStocktake";
import { warpPerspective } from "../lib/recognize/perspective";
import { estimatePatternCost } from "../lib/patternCost";
import { stripBackgroundWatermarks } from "../lib/recognize/watermarkFilter";
import { planPatternsWithinBudget } from "../lib/budgetPlanner";

describe("voice stocktake parser & concurrent stocktake checkpoint", () => {
  it("parses natural language & homophone voice stocktake text", () => {
    const items = parseVoiceStocktake("A1 剩 300，黑七 1200，C9 没了，埃二 500，A1 剩 350");
    const map = Object.fromEntries(items.map((x) => [x.code, x.qty]));
    expect(map.A1).toBe(350); // 后说覆盖先说
    expect(map.H7).toBe(1200); // 黑七 -> H7
    expect(map.C9).toBe(0); // 没了 -> 0
    expect(map.A2).toBe(500); // 埃二 -> A2
  });

  it("converges cleanly when two offline devices stocktake the same code", () => {
    const txns: Txn[] = [
      { id: "t1", code: "H7", delta: 1000, kind: "purchase", at: 100, updatedAt: 100 },
      // 两台离线设备同时盘点 H7（实际剩 600）
      { id: "t2", code: "H7", delta: -400, absoluteQty: 600, kind: "stocktake", at: 200, updatedAt: 200 },
      { id: "t3", code: "H7", delta: -400, absoluteQty: 600, kind: "stocktake", at: 210, updatedAt: 210 },
      // 盘点之后又消耗了 50 颗
      { id: "t4", code: "H7", delta: -50, kind: "consume", at: 300, updatedAt: 300 }
    ];
    // 不会因为两次 -400 叠加变成 150，而是以最新检查点 600 - 50 = 550
    expect(stockByCode(txns).H7).toBe(550);
  });

  it("honors newer unmarked cell tombstones across devices in mergeBuild", () => {
    const matrix = [
      ["A1", "A1"],
      ["H7", null]
    ];
    const f1 = newFlags(2, 2);
    f1[0] = 1;
    f1[1] = 1;
    const f2 = newFlags(2, 2);
    f2[0] = 1;
    // 设备 B 后来取消了 1 号格子
    const a: BuildState = { boardSize: 29, board: 0, colorIndex: 0, mode: "color", done: encodeDone(matrix, f1, 2, 2), updatedAt: 100 };
    const b: BuildState = { boardSize: 29, board: 0, colorIndex: 0, mode: "color", done: encodeDone(matrix, f2, 2, 2), updatedAt: 200, unmarked: { "1": 180 } };
    const merged = mergeBuild(a, b)!;
    // 0 号保留，1 号被最新取消操作剔除
    expect(merged.done).toBe(encodeDone(matrix, f2, 2, 2));
  });

  it("warps a skewed quad back into an orthogonal rectangle via perspective homography", () => {
    // 构造 40x40 图像，内部 [8..31, 8..31] 为纯红色，其余白色
    const w = 40;
    const h = 40;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 8; y <= 31; y += 1) {
      for (let x = 8; x <= 31; x += 1) {
        const i = (y * w + x) * 4;
        data[i] = 220;
        data[i + 1] = 30;
        data[i + 2] = 30;
        data[i + 3] = 255;
      }
    }
    const warped = warpPerspective(
      { width: w, height: h, data },
      [{ x: 8, y: 8 }, { x: 31, y: 8 }, { x: 31, y: 31 }, { x: 8, y: 31 }],
      16,
      16
    );
    expect(warped.width).toBe(16);
    expect(warped.height).toBe(16);
    // 中心点应精确采到红色
    const mid = (8 * 16 + 8) * 4;
    expect(warped.data[mid]).toBeGreaterThan(200);
    expect(warped.data[mid + 1]).toBeLessThan(50);
  });

  it("estimates single pattern material cost via weighted average purchase price", () => {
    const txns: Txn[] = [
      { id: "p1", code: "H7", delta: 1000, kind: "purchase", unitPrice: 0.002, at: 10, updatedAt: 10 }, // ¥2 / 千颗
      { id: "p2", code: "H7", delta: 1000, kind: "purchase", unitPrice: 0.004, at: 20, updatedAt: 20 }, // 均价 ¥3 / 千颗
      { id: "p3", code: "A1", delta: 1000, kind: "purchase", unitPrice: 0.001, at: 30, updatedAt: 30 }  // ¥1 / 千颗
    ];
    const est = estimatePatternCost({ H7: 500, A1: 1000 }, txns, 2);
    // 单份：500*0.003 + 1000*0.001 = 2.5 元；2 份 = 5.0 元
    expect(est.coverage).toBe(1);
    expect(est.estimatedTotal).toBe(5);
  });

  it("strips detached non-legend background watermarks without harming subject cells", () => {
    const reading: any = {
      grid: { x0: 0, y0: 0, pitchX: 10, pitchY: 10, cols: 6, rows: 3, score: 0.9 },
      matrix: [
        ["F14", "H2", null, "A6", "A17", null], // 左侧 F14+H2 是背景悬浮水印，右侧 A6+A17 是主体
        [null, null, null, "B18", "C6", null],
        ["H3", null, null, null, "F14", null]   // 左下角 H3 是孤立水印；右下角 F14 紧贴主体 C6，应保留防误伤
      ],
      counts: { F14: 2, H2: 1, H3: 1, A6: 1, A17: 1, B18: 1, C6: 1 },
      colors: [
        { code: "F14", count: 2, deltaE: 5, sampleHex: "#ffddee" },
        { code: "H2", count: 1, deltaE: 2, sampleHex: "#ffffff" },
        { code: "H3", count: 1, deltaE: 2, sampleHex: "#eeeeee" },
        { code: "A6", count: 1, deltaE: 1, sampleHex: "#f5c242" }
      ],
      emptyCells: 10,
      backgroundHex: "#ffffff"
    };
    const legend: any = {
      counts: { A6: 1, A17: 1, B18: 1, C6: 1 },
      items: [],
      statedTotal: 4,
      rawText: ""
    };
    const res = stripBackgroundWatermarks(reading, legend);
    expect(res.removedCells).toBe(3);
    expect(reading.matrix[0][0]).toBeNull();
    expect(reading.matrix[0][1]).toBeNull();
    expect(reading.matrix[2][0]).toBeNull();
    // 主体及紧贴主体的格子不受影响
    expect(reading.matrix[0][3]).toBe("A6");
    expect(reading.matrix[2][4]).toBe("F14");
  });

  it("plans zero-cost stock clearance patterns without exceeding shared inventory", () => {
    const mk = (id: string, status: Pattern["status"], counts: Record<string, number>): Pattern => ({
      id,
      name: id,
      kind: "recognized",
      method: "grid",
      status,
      copies: 1,
      tags: [],
      notes: "",
      counts,
      createdAt: 1,
      updatedAt: 1
    });
    const patterns: Pattern[] = [
      mk("p-done", "done", { A1: 100 }),
      mk("p-free-big", "idea", { A1: 600, B1: 200 }),
      mk("p-free-conflict", "planned", { A1: 500 }),
      mk("p-free-ok", "idea", { B1: 300 }),
      mk("p-short", "planned", { C1: 500 })
    ];
    // A1 有 800（够 p-free-big 600，不够再拼 p-free-conflict 500），B1 有 500（够两张合计 500），C1 缺货
    const stock = { A1: 800, B1: 500 };
    const plan = planPatternsWithinBudget(patterns, stock, [], 0);

    expect(plan.items.map((x) => x.pattern.id)).toEqual(["p-free-big", "p-free-ok"]);
    expect(plan.totalCost).toBe(0);
    expect(plan.remainingBudget).toBe(0);
    expect(plan.totalBeads).toBe(1100);
  });

  it("plans multi-pattern bundle within ¥50 budget with shared inventory deduction", () => {
    const mk = (id: string, status: Pattern["status"], counts: Record<string, number>): Pattern => ({
      id,
      name: id,
      kind: "recognized",
      method: "grid",
      status,
      copies: 1,
      tags: [],
      notes: "",
      counts,
      createdAt: 1,
      updatedAt: 1
    });
    // 单价：A1 = ¥0.01/颗（¥10/千颗），B1 = ¥0.005/颗（¥5/千颗）
    const txns: Txn[] = [
      { id: "t1", code: "A1", delta: 1000, kind: "purchase", unitPrice: 0.01, at: 10, updatedAt: 10 },
      { id: "t2", code: "B1", delta: 1000, kind: "purchase", unitPrice: 0.005, at: 20, updatedAt: 20 }
    ];
    const patterns: Pattern[] = [
      mk("p1", "idea", { A1: 1000 }),                 // 初始库存 1000 -> 缺口 0，花费 ¥0
      mk("p2", "planned", { A1: 2000, B1: 2000 }),    // 选完 p1 后 A1 剩 0、B1 剩 0 -> 需补 2000*0.01 + 2000*0.005 = ¥30
      mk("p3", "idea", { B1: 4000 }),                 // 需补 4000*0.005 = ¥20 -> 与 p2 合计正好 ¥50
      mk("p4", "planned", { A1: 3500 })               // 需补 ¥35，在 p1+p3+p2 后超出 ¥50 预算，不应入选
    ];
    const stock = { A1: 1000 };
    const plan = planPatternsWithinBudget(patterns, stock, txns, 50);

    expect(plan.items.map((x) => x.pattern.id)).toEqual(["p1", "p3", "p2"]);
    expect(plan.totalCost).toBe(50);
    expect(plan.remainingBudget).toBe(0);
    expect(plan.totalBeads).toBe(9000);
    // 验证虚拟库存扣减：p1 吃掉全部 A1=1000 后，p2 必须为全部 2000 颗 A1 付缺口费
    const p2Item = plan.items.find((x) => x.pattern.id === "p2")!;
    expect(p2Item.gapBeads).toBe(4000);
    expect(p2Item.gapCost).toBe(30);
  });
});
