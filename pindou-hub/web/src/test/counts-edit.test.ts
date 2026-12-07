import { describe, expect, it } from "vitest";
import { applyCountEdit, describeEdit, hasPositiveUsage, mergeVisibleCodes, parseCountDraft } from "../components/pattern/countEdit";

describe("用量编辑：绝对数量，幂等", () => {
  it("A3 已是 13，再输入 13 仍是 13（粘贴/添加两次不会变 26）", () => {
    const once = applyCountEdit({ A3: 13, B1: 5 }, "A3", 13);
    const twice = applyCountEdit(once.counts, "A3", 13);
    expect(twice.counts).toEqual({ A3: 13, B1: 5 });
    expect(describeEdit("A3", twice.previous, twice.next)).toBe("A3 数量不变，仍为 13");
  });
  it("A3 从 26 设回 13，提示带原值", () => {
    const r = applyCountEdit({ A3: 26 }, "A3", 13);
    expect(r.counts.A3).toBe(13);
    expect(describeEdit("A3", r.previous, r.next)).toBe("已将 A3 设为 13（原 26）");
  });
  it("新色号是添加；不修改入参", () => {
    const base = { A3: 1 };
    expect(applyCountEdit(base, "C9", 4).counts).toEqual({ A3: 1, C9: 4 });
    expect(base).toEqual({ A3: 1 });
    expect(describeEdit("C9", null, 4)).toBe("已添加 C9：4");
  });
  it("删除后再恢复：未采用(无 key)的色号可以重新设值", () => {
    const r = applyCountEdit({}, "A3", 13);
    expect(r.previous).toBeNull();
    expect(r.counts).toEqual({ A3: 13 });
  });
});

describe("全部为 0 不能保存", () => {
  it("空、全 0 为 false；任一正数为 true", () => {
    expect(hasPositiveUsage({})).toBe(false);
    expect(hasPositiveUsage({ A1: 0, B2: 0 })).toBe(false);
    expect(hasPositiveUsage({ A1: 0, B2: 3 })).toBe(true);
  });
});

describe("行内输入草稿解析：逐位输入与退格", () => {
  it("空串（退格中）不是 0", () => expect(parseCountDraft("")).toEqual({ ok: false, empty: true }));
  it("逐位：1 → 13 → 1 → 空 → 13", () => {
    expect(parseCountDraft("1")).toEqual({ ok: true, value: 1 });
    expect(parseCountDraft("13")).toEqual({ ok: true, value: 13 });
    expect(parseCountDraft("1")).toEqual({ ok: true, value: 1 });
    expect(parseCountDraft("")).toEqual({ ok: false, empty: true });
    expect(parseCountDraft("13")).toEqual({ ok: true, value: 13 });
  });
  it("0、前导零合法；负数、小数、字母非法", () => {
    expect(parseCountDraft("0")).toEqual({ ok: true, value: 0 });
    expect(parseCountDraft("013")).toEqual({ ok: true, value: 13 });
    for (const bad of ["-1", "1.5", "abc", "1e3", "+2", "9007199254740993", "99999999999999999999"]) expect(parseCountDraft(bad)).toEqual({ ok: false, empty: false });
  });
});

describe("待核对筛选下保留刚操作的色号", () => {
  const all = ["A1", "A3", "B2", "C5"];
  it("A3 改回 13 后不再待核对，但仍可见", () => {
    expect(mergeVisibleCodes(["B2"], new Set(["A3"]), all, true)).toEqual(["A3", "B2"]);
  });
  it("未筛选或无操作时原样返回", () => {
    expect(mergeVisibleCodes(["B2"], new Set(["A3"]), all, false)).toEqual(["B2"]);
    expect(mergeVisibleCodes(["B2"], new Set(), all, true)).toEqual(["B2"]);
  });
  it("删除后（未采用）的色号仍保留，可恢复", () => {
    expect(mergeVisibleCodes([], new Set(["A3"]), all, true)).toEqual(["A3"]);
  });
});
