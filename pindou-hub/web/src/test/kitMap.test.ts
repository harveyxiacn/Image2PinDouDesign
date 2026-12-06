import { describe, expect, it } from "vitest";
import { encodeMatrix, matrixOf } from "../lib/matrix";
import type { Pattern } from "../lib/model";
import { ALL_CODES, kitCodes } from "../lib/palette";
import { restoreRecolor } from "../lib/recolor";
import { applyKitMap, effectiveKitId, kitOutside, kitReason, planKitMap } from "../lib/kitMap";

const K221 = kitCodes("mard-221");
const out = ALL_CODES.filter((c) => !K221.includes(c));
const inKit = K221[0];

function pat(over: Partial<Pattern> = {}): Pattern {
  return { id: "p1", name: "t", kind: "recognized", method: "legend", counts: {}, status: "planned", copies: 1, tags: [], notes: "", createdAt: 1, updatedAt: 10, ...over };
}

describe("effectiveKitId", () => {
  it("图纸自己选的 > 全家默认 > 221", () => {
    expect(effectiveKitId({ buildKitId: "mard-265" }, { kitId: "mard-96" })).toBe("mard-265");
    expect(effectiveKitId({}, { kitId: "mard-96" })).toBe("mard-96");
    expect(effectiveKitId({}, null)).toBe("mard-221");
    expect(effectiveKitId(null, undefined)).toBe("mard-221");
  });
});

describe("planKitMap", () => {
  it("套装外的颜色换成套装里最接近的，总颗数不变，格子同步", () => {
    const matrix = [[out[0], inKit], [out[0], null]];
    const plan = planKitMap({ counts: { [out[0]]: 2, [inKit]: 1 }, matrix }, "mard-221");
    expect(kitOutside({ [out[0]]: 2, [inKit]: 1 }, "mard-221").map((o) => o.code)).toEqual([out[0]]);
    expect(plan.rows).toHaveLength(1);
    expect(K221).toContain(plan.rows[0].to);
    expect(plan.beads).toBe(3);
    expect(Object.values(plan.newCounts).reduce((a, b) => a + b, 0)).toBe(3);
    expect(plan.newMatrix![0][0]).toBe(plan.rows[0].to);
    expect(plan.newMatrix![1][1]).toBeNull();
  });
  it("都在套装里时没有要换的", () => {
    const plan = planKitMap({ counts: { [inKit]: 4 } }, "mard-221");
    expect(plan.rows).toHaveLength(0);
    expect(plan.reason).toBeTruthy();
  });
  it("覆盖只接受套装里的色号；改过的行标出来", () => {
    const o = out[0];
    const auto = planKitMap({ counts: { [o]: 3 } }, "mard-221").rows[0].to;
    const other = K221.find((c) => c !== auto)!;
    const p = planKitMap({ counts: { [o]: 3 } }, "mard-221", { [o]: other });
    expect(p.rows[0].to).toBe(other);
    expect(p.rows[0].overridden).toBe(true);
    expect(p.rows[0].auto).toBe(auto);
    expect(p.overrides).toBe(1);
    const bad = planKitMap({ counts: { [o]: 3 } }, "mard-221", { [o]: out[1] });
    expect(bad.rows[0].to).toBe(auto);
    expect(bad.rows[0].overridden).toBe(false);
  });
  it("两种颜色并成一种、或并进图纸里已有的套装色，要标 merge", () => {
    const a = out[0], b = out[1];
    const target = K221[5];
    const plan = planKitMap({ counts: { [a]: 2, [b]: 2 } }, "mard-221", { [a]: target, [b]: target });
    expect(plan.rows.every((r) => r.merge)).toBe(true);
    expect(plan.merged).toBe(1);
    expect(plan.newCounts[target]).toBe(4);
    const existing = planKitMap({ counts: { [a]: 2, [target]: 5 } }, "mard-221", { [a]: target });
    expect(existing.rows[0].merge).toBe(true);
    const solo = planKitMap({ counts: { [a]: 2 } }, "mard-221", { [a]: target });
    expect(solo.rows[0].merge).toBe(false);
    expect(solo.merged).toBe(0);
  });
  it("差别明显的行带标签", () => {
    const plan = planKitMap({ counts: { [out[0]]: 1 } }, "mard-24");
    expect(["几乎一样", "很接近", "相近", "差别明显"]).toContain(plan.rows[0].label);
    expect(plan.noticeable).toBe(plan.rows.filter((r) => r.label === "差别明显").length);
  });
  it("旧套装 id 会规范化", () => {
    expect(planKitMap({ counts: { [out[0]]: 1 } }, "mard-221").kitId).toBe("mard-221");
  });
});

describe("applyKitMap", () => {
  it("写入换色记录和 buildKitId，恢复原色后用量与格子回到识别原样", () => {
    const o = out[0];
    const matrix = [[o, inKit], [o, o]];
    const base = pat({ counts: { [o]: 3, [inKit]: 1 }, matrixRle: encodeMatrix(matrix), width: 2, height: 2, verifiedAt: 5 });
    const plan = planKitMap({ counts: base.counts, matrix: matrixOf(base) }, "mard-221");
    const next = { ...base, ...applyKitMap(base, plan, 100) } as Pattern;
    expect(next.buildKitId).toBe("mard-221");
    expect(next.stockRecolor?.mode).toBe("kit");
    expect(next.stockRecolor?.origCounts).toEqual(base.counts);
    expect(next.reviewReasons).toContain(kitReason(1));
    expect(next.counts[o]).toBeUndefined();
    const back = { ...next, ...restoreRecolor(next, 200)! } as Pattern;
    expect(back.counts).toEqual(base.counts);
    expect(matrixOf(back)).toEqual(matrix);
    expect(back.stockRecolor).toBeUndefined();
    expect(back.reviewReasons).toBeUndefined();
    expect(back.verifiedAt).toBe(5);
  });
  it("没有要换的颜色时只改套装标签", () => {
    const base = pat({ counts: { [inKit]: 3 } });
    const patch = applyKitMap(base, planKitMap({ counts: base.counts }, "mard-221"), 100);
    expect(patch.buildKitId).toBe("mard-221");
    expect(patch.stockRecolor).toBeUndefined();
    expect(patch.counts).toBeUndefined();
  });
  it("先按库存换过色再换套装，仍保留最初的原样", () => {
    const o = out[0];
    const base = pat({ counts: { [o]: 3 }, stockRecolor: undefined });
    const p1 = { ...base, ...applyKitMap(base, planKitMap({ counts: base.counts }, "mard-96"), 100) } as Pattern;
    const p2 = { ...p1, ...applyKitMap(p1, planKitMap({ counts: p1.counts }, "mard-24"), 200) } as Pattern;
    expect(p2.stockRecolor?.origCounts).toEqual({ [o]: 3 });
    expect({ ...p2, ...restoreRecolor(p2, 300)! }.counts).toEqual({ [o]: 3 });
  });
});
