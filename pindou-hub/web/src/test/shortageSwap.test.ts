import { describe, expect, it } from "vitest";
import { ALL_CODES } from "../lib/palette";
import { distanceLabel, applyRecolor, restoreRecolor } from "../lib/recolor";
import { encodeMatrix, matrixOf, type Matrix } from "../lib/matrix";
import type { Pattern } from "../lib/model";
import {
  buildSwapPlan, defaultChoices, defaultStrategy, pickPartialCells, regionsOf, shortColors, swapCandidates, swapReason, toRecolorPlan, withSwapRecord,
  type SwapInput
} from "../lib/shortageSwap";
import { nearestAllowed } from "../lib/recolor";

const FROM = "A26";
// 找几个确实“相近”的真实色号，避免把测试绑死在某个色号的数值上
const near1 = nearestAllowed(FROM, ALL_CODES.filter((c) => c !== FROM))!.to;
const near2 = nearestAllowed(FROM, ALL_CODES.filter((c) => c !== FROM && c !== near1))!.to;
const far = ALL_CODES.find((c) => distanceLabel(nearestAllowed(FROM, [c])!.deltaE) === "差别明显")!;

/** 6×6：左上一个 2×2 的 FROM（4 格）、右边一竖条 1×3（3 格）、右下 1 个单格，共 8 格；其它是 near2 的底色（不参与）。 */
function chart(): Matrix {
  const m: Matrix = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => null as string | null));
  for (const [y, x] of [[0, 0], [0, 1], [1, 0], [1, 1]]) m[y][x] = FROM;
  for (const [y, x] of [[0, 5], [1, 5], [2, 5]]) m[y][x] = FROM;
  m[5][5] = FROM;
  return m;
}
function input(over: Partial<SwapInput> = {}): SwapInput {
  return { counts: { [FROM]: 8 }, matrix: chart(), copies: 1, stock: { [FROM]: 5, [near1]: 100, [near2]: 100 }, otherDemand: {}, ...over };
}

describe("regionsOf / pickPartialCells", () => {
  it("按 4 连通分块并从小到大排", () => {
    const r = regionsOf(chart(), FROM);
    expect(r.map((x) => x.cells.length)).toEqual([1, 3, 4]);
  });
  it("先整块换最小的，最后不够一整块时取下一块里连着的一部分", () => {
    const p = pickPartialCells(chart(), FROM, 5);
    expect(p.cells).toHaveLength(5);
    expect(p.regions).toBe(3);
    expect(p.partialRegion).toBe(true);
    const whole = pickPartialCells(chart(), FROM, 4);
    expect(whole.cells).toHaveLength(4);
    expect(whole.partialRegion).toBe(false);
    expect(whole.regions).toBe(2);
  });
});

describe("shortColors", () => {
  it("缺口按份数算，库存不缺的不列", () => {
    expect(shortColors(input())).toMatchObject([{ code: FROM, need: 8, have: 5, shortfall: 3, regions: 3, largest: 4 }]);
    expect(shortColors(input({ copies: 2 }))[0].shortfall).toBe(11);
    expect(shortColors(input({ stock: { [FROM]: 8 } }))).toEqual([]);
  });
});

describe("swapCandidates", () => {
  it("不给差别明显的色号，也不给自己", () => {
    const cands = swapCandidates(input({ stock: { [FROM]: 5, [far]: 999, [near1]: 100 } }), FROM);
    expect(cands.map((c) => c.code)).toEqual([near1]);
    expect(cands.every((c) => c.label !== "差别明显")).toBe(true);
  });
  it("富余要扣掉其它图纸的需求；不够补缺口的不给", () => {
    const base = input();
    expect(swapCandidates(base, FROM).map((c) => c.code)).toContain(near1);
    const busy = input({ otherDemand: { [near1]: 99 } }); // 剩 1，缺口 3
    expect(swapCandidates(busy, FROM).map((c) => c.code)).not.toContain(near1);
  });
  it("这张图纸自己用到的候选色也要留出来", () => {
    const own = input({ counts: { [FROM]: 8, [near1]: 98 } });
    expect(swapCandidates(own, FROM).map((c) => c.code)).not.toContain(near1); // 100 - 98 = 2 < 3
    const ok = input({ counts: { [FROM]: 8, [near1]: 90 } });
    expect(swapCandidates(ok, FROM).find((c) => c.code === near1)?.spare).toBe(10);
  });
  it("全部换要富余 ≥ 整个颜色，只换缺的部分只要 ≥ 缺口", () => {
    const c = swapCandidates(input({ stock: { [FROM]: 5, [near1]: 4 } }), FROM)[0];
    expect(c.all).toBeNull(); // 8 > 4
    expect(c.partial).toMatchObject({ cells: 3, beads: 3, spareAfter: 1 });
    const roomy = swapCandidates(input({ stock: { [FROM]: 5, [near1]: 50 } }), FROM)[0];
    expect(roomy.all).toMatchObject({ cells: 8, beads: 8, regions: 3 });
  });
  it("色差差不多时压箱底排前面", () => {
    const base = input({ stock: { [FROM]: 5, [near1]: 100, [near2]: 100 } });
    const a = swapCandidates(base, FROM);
    const slowFirst = swapCandidates({ ...base, slow: new Set([a[1].code]) }, FROM);
    if (Math.round(a[0].deltaE) === Math.round(a[1].deltaE)) expect(slowFirst[0].code).toBe(a[1].code);
    expect(slowFirst.find((c) => c.code === a[1].code)?.slow).toBe(true);
  });
  it("份数大于 1 时按总量算", () => {
    const c = swapCandidates(input({ copies: 2, stock: { [FROM]: 5, [near1]: 12 } }), FROM)[0];
    // 缺 11，每份换 ceil(11/2)=6 格，共 12 颗，刚好
    expect(c.partial).toMatchObject({ cells: 6, beads: 12, spareAfter: 0 });
    expect(c.all).toBeNull();
  });
});

describe("buildSwapPlan", () => {
  it("只换缺的部分：换格数 = 缺口，库存因此够用，其它格不动", () => {
    const inp = input();
    const plan = buildSwapPlan(inp, [{ from: FROM, to: near1, strategy: "partial" }]);
    expect(plan.rows[0]).toMatchObject({ cells: 3, regions: 2, partialRegion: true, covered: true, spareBefore: 100, spareAfter: 97 });
    expect(plan.newCounts).toEqual({ [FROM]: 5, [near1]: 3 });
    expect(plan.fullyCovered).toBe(true);
    expect(plan.changedCells).toBe(3);
    // 先换最小的单格，再从 3 格竖条里取连着的 2 格
    expect(plan.changed).toHaveLength(3);
    const flat = plan.newMatrix!.flat();
    expect(flat.filter((c) => c === FROM)).toHaveLength(5);
    expect(flat.filter((c) => c === near1)).toHaveLength(3);
    expect(inp.matrix![5][5]).toBe(FROM); // 原矩阵没被改
  });
  it("全部换：颜色消失", () => {
    const plan = buildSwapPlan(input(), [{ from: FROM, to: near1, strategy: "all" }]);
    expect(plan.newCounts).toEqual({ [near1]: 8 });
    expect(plan.map).toEqual([[FROM, near1]]);
    expect(plan.newMatrix!.flat().includes(FROM)).toBe(false);
  });
  it("多个缺色共用一个候选时富余不重复花", () => {
    const B = ALL_CODES.find((c) => c !== FROM && c !== near1 && c !== near2 && distanceLabel(nearestAllowed(c, [near1])!.deltaE) !== "差别明显")!;
    const m = chart();
    m[3][0] = B; m[3][1] = B; m[3][2] = B; m[3][3] = B;
    const inp = input({ counts: { [FROM]: 8, [B]: 4 }, matrix: m, stock: { [FROM]: 5, [B]: 1, [near1]: 5 } }); // 缺 3 + 缺 3，near1 只有 5
    const choices = defaultChoices(inp);
    const plan = buildSwapPlan(inp, [{ from: FROM, to: near1, strategy: "partial" }, { from: B, to: near1, strategy: "partial" }]);
    const spent = plan.rows.reduce((a, r) => a + (r.to === near1 ? r.beads : 0), 0);
    expect(spent).toBe(3);
    expect(plan.rows).toHaveLength(1);
    expect(plan.skipped).toHaveLength(1);
    expect(choices.filter((c) => c.to === near1)).toHaveLength(1); // 默认选择也不会把同一份富余给两个缺色
  });
  it("没有格子数据也能按颗数换", () => {
    const plan = buildSwapPlan(input({ matrix: undefined }), [{ from: FROM, to: near1, strategy: "partial" }]);
    expect(plan.newMatrix).toBeUndefined();
    expect(plan.newCounts).toEqual({ [FROM]: 5, [near1]: 3 });
  });
  it("换完仍缺时列出", () => {
    const plan = buildSwapPlan(input({ stock: { [FROM]: 5, [near1]: 100, [near2]: 100 }, counts: { [FROM]: 8, [near2]: 150 } }), [{ from: FROM, to: near1, strategy: "partial" }]);
    expect(plan.fullyCovered).toBe(false);
    expect(plan.stillShort).toEqual([{ code: near2, gap: 50 }]);
  });
  it("文案", () => {
    const plan = buildSwapPlan(input(), [{ from: FROM, to: near1, strategy: "partial" }]);
    expect(swapReason(plan.rows)).toBe(`按库存换色：${FROM}→${near1} 3 格`);
  });
});

describe("defaultStrategy", () => {
  it("大块用只换缺的部分；零散小点且能全换时全换", () => {
    const c = swapCandidates(input(), FROM)[0];
    expect(defaultStrategy({ ...shortColors(input())[0], largest: 20, regions: 5 }, c)).toBe("partial");
    expect(defaultStrategy({ ...shortColors(input())[0], largest: 2, regions: 9 }, c)).toBe("all");
    expect(defaultStrategy(shortColors(input())[0], { ...c, all: null })).toBe("partial");
  });
});

describe("落盘与恢复原色", () => {
  function pat(): Pattern {
    return { id: "p", name: "t", kind: "generated", method: "generate", counts: { [FROM]: 8 }, matrixRle: encodeMatrix(chart()), width: 6, height: 6, status: "planned", copies: 1, tags: [], notes: "", createdAt: 1, updatedAt: 10, verifiedAt: 5, reviewReasons: ["旧原因"] };
  }
  it("采用后清掉已核对并加原因，恢复原色后全部回到原样", () => {
    const p = pat();
    const plan = buildSwapPlan(input(), [{ from: FROM, to: near1, strategy: "partial" }]);
    const patch = applyRecolor(p, toRecolorPlan(plan, p), "instock", 100);
    const next = withSwapRecord({ ...p, ...patch } as Pattern, plan);
    expect(next.verifiedAt).toBeUndefined();
    expect(next.counts).toEqual({ [FROM]: 5, [near1]: 3 });
    expect(next.reviewReasons).toEqual(["旧原因", `按库存换色：${FROM}→${near1} 3 格`]);
    expect(next.stockRecolor?.swaps).toEqual([{ from: FROM, to: near1, cells: 3, strategy: "partial" }]);
    expect(next.stockRecolor?.map).toEqual([]);
    const back = { ...next, ...restoreRecolor(next, 200)! } as Pattern;
    expect(back.counts).toEqual({ [FROM]: 8 });
    expect(matrixOf(back)).toEqual(chart());
    expect(back.verifiedAt).toBe(5);
    expect(back.reviewReasons).toEqual(["旧原因"]);
    expect(back.stockRecolor).toBeUndefined();
  });
});
