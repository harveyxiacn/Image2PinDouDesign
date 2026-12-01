import { describe, expect, it } from "vitest";
import { ciede2000 } from "@engine/color";
import { ALL_CODES, colorOf } from "../lib/palette";
import { distanceLabel } from "../lib/recolor";
import { MAX_SHORTFALL_FRACTION, maxShortfallFor, planSubstitutes, validAccepted } from "../lib/substitute";

const de = (a: string, b: string) => ciede2000(colorOf(a)!.lab, colorOf(b)!.lab);
/** 在真实色卡里找一对距离落在 [lo, hi] 的色号 */
function pair(lo: number, hi: number, skip: string[] = []): [string, string] {
  for (const a of ALL_CODES) for (const b of ALL_CODES) {
    if (a === b || skip.includes(a) || skip.includes(b)) continue;
    const d = de(a, b);
    if (d > lo && d <= hi) return [a, b];
  }
  throw new Error("no pair");
}
const [A, B] = pair(0.5, 2);

describe("substitute", () => {
  it("阈值常量和边界：缺口刚好 10% 可以，多 1 颗不行", () => {
    expect(MAX_SHORTFALL_FRACTION).toBe(0.1);
    expect(maxShortfallFor(1000)).toBe(100);
    const ok = planSubstitutes({ shortfalls: [{ code: A, shortfall: 100, pack: 1000 }], spare: { [B]: 500 } });
    expect(ok.suggestions.map((s) => s.to)).toEqual([B]);
    const over = planSubstitutes({ shortfalls: [{ code: A, shortfall: 101, pack: 1000 }], spare: { [B]: 500 } });
    expect(over.suggestions).toEqual([]);
  });

  it("富余必须 ≥ 缺口", () => {
    expect(planSubstitutes({ shortfalls: [{ code: A, shortfall: 50, pack: 1000 }], spare: { [B]: 49 } }).suggestions).toEqual([]);
    expect(planSubstitutes({ shortfalls: [{ code: A, shortfall: 50, pack: 1000 }], spare: { [B]: 50 } }).suggestions).toHaveLength(1);
  });

  it("距离太远（相近 / 差别明显）不建议", () => {
    const [C, D] = pair(4.5, 8);
    expect(distanceLabel(de(C, D))).toBe("相近");
    expect(planSubstitutes({ shortfalls: [{ code: C, shortfall: 10, pack: 1000 }], spare: { [D]: 900 } }).suggestions).toEqual([]);
    const [E, F] = pair(12, 30);
    expect(planSubstitutes({ shortfalls: [{ code: E, shortfall: 10, pack: 1000 }], spare: { [F]: 900 } }).suggestions).toEqual([]);
  });

  it("很接近（2~4）也接受，并带上距离标签", () => {
    const [C, D] = pair(2.2, 4);
    const r = planSubstitutes({ shortfalls: [{ code: C, shortfall: 10, pack: 1000 }], spare: { [D]: 900 } });
    expect(r.suggestions[0]?.label).toBe("很接近");
  });

  it("不重复占用：两个缺口抢同一色号的富余，大缺口先拿，小缺口没得换", () => {
    const [X, Y] = pair(0.5, 2);
    const near = ALL_CODES.filter((c) => c !== X && c !== Y && de(X, c) <= 4);
    const Z = near.find((c) => de(Y, c) <= 4);
    // 让 Y 成为 X、Z 唯一能拿到的备选：只给 Y 富余
    const r = planSubstitutes({ shortfalls: [{ code: X, shortfall: 60, pack: 1000 }, { code: Z ?? A, shortfall: 50, pack: 1000 }], spare: { [Y]: 100 } });
    const used = r.suggestions.filter((s) => s.to === Y).reduce((n, s) => n + s.shortfall, 0);
    expect(used).toBeLessThanOrEqual(100);
    if (Z) {
      expect(r.suggestions.find((s) => s.code === X)?.to).toBe(Y);
      expect(r.suggestions.find((s) => s.code === Z)).toBeUndefined();
    }
  });

  it("不会拿另一个缺口色当代替色，也不会代替自己", () => {
    const r = planSubstitutes({ shortfalls: [{ code: A, shortfall: 10, pack: 1000 }, { code: B, shortfall: 10, pack: 1000 }], spare: { [A]: 500, [B]: 500 } });
    expect(r.suggestions).toEqual([]);
  });

  it("代替色自己的用量被尊重：spare=0 不会被选中", () => {
    const r = planSubstitutes({ shortfalls: [{ code: A, shortfall: 10, pack: 1000 }], spare: { [B]: 0 } });
    expect(r.suggestions).toEqual([]);
  });

  it("确定性：输入顺序不同结果相同；最近的优先", () => {
    const sf = [{ code: A, shortfall: 10, pack: 1000 }];
    const spare = { [B]: 100, ...Object.fromEntries(ALL_CODES.slice(0, 40).filter((c) => c !== A).map((c) => [c, 100])) };
    const r1 = planSubstitutes({ shortfalls: sf, spare });
    const r2 = planSubstitutes({ shortfalls: sf, spare: Object.fromEntries(Object.entries(spare).reverse()) });
    expect(r1).toEqual(r2);
    const best = r1.suggestions[0];
    for (const c of Object.keys(spare)) if (c !== A && c !== best.to) expect(de(A, c)).toBeGreaterThanOrEqual(best.deltaE - 1e-9);
  });

  it("合计：至少按 1 包算，按各自包装", () => {
    const [P, Q] = pair(0.5, 2, [A, B]);
    const r = planSubstitutes({ shortfalls: [{ code: A, shortfall: 20, pack: 1000 }, { code: P, shortfall: 30, pack: 500 }], spare: { [B]: 500, [Q]: 500 } });
    expect(r.packsSaved).toBe(r.suggestions.length);
    expect(r.beadsSaved).toBe(r.suggestions.reduce((n, s) => n + s.shortfall, 0));
  });

  it("已采用的先占位；缺口变大或富余不够就自动失效", () => {
    const sf = (n: number) => [{ code: A, shortfall: n, pack: 1000 }];
    expect(validAccepted(planSubstitutes({ shortfalls: sf(30), spare: { [B]: 100 }, locked: { [A]: B } }))).toEqual({ [A]: B });
    expect(validAccepted(planSubstitutes({ shortfalls: sf(300), spare: { [B]: 1000 }, locked: { [A]: B } }))).toEqual({});
    expect(validAccepted(planSubstitutes({ shortfalls: sf(30), spare: { [B]: 10 }, locked: { [A]: B } }))).toEqual({});
    expect(validAccepted(planSubstitutes({ shortfalls: [], spare: { [B]: 10 }, locked: { [A]: B } }))).toEqual({});
  });
});
