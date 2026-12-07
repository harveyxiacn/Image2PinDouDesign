import { describe, expect, it } from "vitest";
import { classify, folderOf, gridCapacity, headerChecks, isHashName, isImageFile, itemProgress, mismatchCount, nextWaiting, reduceBatch, summarize, announceFor, savedName, matchesFilter, readBatchStatus, type BatchItem } from "../lib/batch";
import type { AnalyzeResult } from "../lib/recognize/types";
import { buildEditedPayload } from "../components/pattern/editedPayload";

const file = (name: string, rel = "", size = 10) => ({ name, type: "image/jpeg", size, webkitRelativePath: rel }) as unknown as File;
const step = (id: string) => ({ id, label: id, status: "ok" as const, detail: "" });
function result(over: Partial<AnalyzeResult> = {}): AnalyzeResult {
  return {
    steps: [step("grid")], legend: null, grid: { grid: { x0: 0, y0: 0, pitchX: 10, pitchY: 10, cols: 55, rows: 61, score: 1 }, matrix: [], counts: {}, colors: [], emptyCells: 0, backgroundHex: null },
    counts: { A1: 100, B2: 50 }, method: "legend+grid", confidence: 0.95, diff: [], source: { width: 100, height: 100 }, ...over
  };
}
const add = (names: string[]) => reduceBatch([], { type: "add", files: names.map((n) => file(n, `游戏王/${n}`)), ids: names.map((n) => `id-${n}`) });

describe("folderOf / isImageFile", () => {
  it("takes the immediate parent folder", () => {
    expect(folderOf({ webkitRelativePath: "拼豆图/游戏王/黑魔导士.jpg" })).toBe("游戏王");
    expect(folderOf({ webkitRelativePath: "游戏王/a.jpg" })).toBe("游戏王");
    expect(folderOf({ webkitRelativePath: "a.jpg" })).toBe("");
    expect(folderOf({})).toBe("");
  });
  it("accepts images by mime or extension, rejects others", () => {
    expect(isImageFile({ name: "x.JPG" })).toBe(true);
    expect(isImageFile({ name: "x", type: "image/png" })).toBe(true);
    expect(isImageFile({ name: "Thumbs.db", type: "" })).toBe(false);
  });
  it("spots content-hash file names", () => {
    expect(isHashName("02da54f1".padEnd(32, "0") + ".jpg")).toBe(true);
    expect(isHashName("02da54f1".padEnd(64, "a"))).toBe(true);
    expect(isHashName("黑魔导士.jpg")).toBe(false);
    expect(isHashName("a".repeat(31) + ".jpg")).toBe(false);
  });
});

describe("queue reducer", () => {
  it("adds only images, defaults tag to folder, skips duplicates", () => {
    let items = reduceBatch([], { type: "add", files: [file("a.jpg", "游戏王/a.jpg"), { name: "n.txt", type: "text/plain" } as File] });
    expect(items).toHaveLength(1);
    expect(items[0].tag).toBe("游戏王");
    expect(items[0].name).toBe("a");
    const again = reduceBatch(items, { type: "add", files: [file("a.jpg", "游戏王/a.jpg")] });
    expect(again).toBe(items);
    items = reduceBatch(items, { type: "add", files: [file("a.jpg", "高达/a.jpg")] });
    expect(items).toHaveLength(2);
  });
  it("runs strictly one after another and lands in final states", () => {
    let items = add(["a.jpg", "b.jpg", "c.jpg"]);
    expect(nextWaiting(items)?.id).toBe("id-a.jpg");
    items = reduceBatch(items, { type: "start", id: "id-a.jpg" });
    items = reduceBatch(items, { type: "step", id: "id-a.jpg", step: step("grid") });
    items = reduceBatch(items, { type: "step", id: "id-a.jpg", step: { ...step("grid"), detail: "again" } });
    expect(items[0].steps).toHaveLength(1);
    expect(itemProgress(items[0])).toBeCloseTo(0.2);
    items = reduceBatch(items, { type: "finish", id: "id-a.jpg", result: result() });
    expect(items[0].state).toBe("done");
    expect(nextWaiting(items)?.id).toBe("id-b.jpg");
    items = reduceBatch(items, { type: "start", id: "id-b.jpg" });
    items = reduceBatch(items, { type: "finish", id: "id-b.jpg", result: result({ isChart: false, notChartReason: "像插画" }) });
    expect(items[1].state).toBe("notchart");
    expect(items[1].error).toBe("像插画");
    items = reduceBatch(items, { type: "start", id: "id-c.jpg" });
    items = reduceBatch(items, { type: "fail", id: "id-c.jpg", error: "boom" });
    expect(items[2].state).toBe("failed");
    const s = summarize(items);
    expect(s).toMatchObject({ total: 3, done: 1, notchart: 1, failed: 1, active: false, progress: 1 });
  });
  it("cancel stops remaining; a late finish does not resurrect a cancelled item; retry re-queues", () => {
    let items = add(["a.jpg", "b.jpg"]);
    items = reduceBatch(items, { type: "start", id: "id-a.jpg" });
    items = reduceBatch(items, { type: "cancelAll" });
    expect(items.map((i) => i.state)).toEqual(["cancelled", "cancelled"]);
    items = reduceBatch(items, { type: "finish", id: "id-a.jpg", result: result() });
    expect(items[0].state).toBe("cancelled");
    items = reduceBatch(items, { type: "retry", id: "id-b.jpg" });
    expect(items[1].state).toBe("waiting");
    expect(nextWaiting(items)?.id).toBe("id-b.jpg");
  });
  it("skips a duplicate and allows retrying it; names are editable", () => {
    let items = add(["a.jpg"]);
    items = reduceBatch(items, { type: "start", id: "id-a.jpg" });
    items = reduceBatch(items, { type: "duplicate", id: "id-a.jpg", imageId: "sha" });
    expect(items[0]).toMatchObject({ state: "duplicate", duplicateImageId: "sha" });
    expect(summarize(items).duplicate).toBe(1);
    items = reduceBatch(items, { type: "retry", id: "id-a.jpg" });
    expect(items[0].state).toBe("waiting");
    expect(items[0].duplicateImageId).toBeUndefined();
    expect(items[0].force).toBe(true);
    items = reduceBatch(items, { type: "name", id: "id-a.jpg", name: "黑魔导士" });
    expect(items[0].name).toBe("黑魔导士");
    // 输入框里的值原样保存：可以清空、可以带空格；保存时才 trim / 回退
    expect(reduceBatch(items, { type: "name", id: "id-a.jpg", name: "" })[0].name).toBe("");
    expect(reduceBatch(items, { type: "name", id: "id-a.jpg", name: "黑魔导士 " })[0].name).toBe("黑魔导士 ");
  });
  it("savedName trims and falls back to the file base name", () => {
    const [it] = add(["a.jpg"]);
    expect(savedName({ ...it, name: "  黑魔导士 " })).toBe("黑魔导士");
    expect(savedName({ ...it, name: "   " })).toBe("a");
    expect(savedName({ ...it, name: "" })).toBe("a");
  });
  it("marks a reviewed item verified and clears it on retry", () => {
    let items = add(["a.jpg"]);
    items = reduceBatch(items, { type: "start", id: "id-a.jpg" });
    items = reduceBatch(items, { type: "finish", id: "id-a.jpg", result: result({ confidence: 0.4 }) });
    expect(items[0].review).toBe(true);
    items = reduceBatch(items, { type: "verify", id: "id-a.jpg" });
    expect(items[0].verifiedAt).toBeGreaterThan(0);
    expect(items[0].review).toBe(false);
    items = reduceBatch(items, { type: "retry", id: "id-a.jpg" });
    expect(items[0].verifiedAt).toBeUndefined();
  });
  it("keeps edited counts and matrix when returning an item to the queue", () => {
    let items = add(["a.jpg"]);
    items = reduceBatch(items, { type: "start", id: "id-a.jpg" });
    items = reduceBatch(items, { type: "finish", id: "id-a.jpg", result: result() });
    const base = result();
    const edited = {
      ...base,
      counts: { A1: 99 },
      grid: { ...base.grid!, matrix: [["A1"]], counts: { A1: 1 } }
    };
    items = reduceBatch(items, { type: "edited", id: "id-a.jpg", result: edited, reasons: ["已手动修改 1 格"] });
    expect(items[0].result?.counts).toEqual({ A1: 99 });
    expect(items[0].result?.grid?.matrix).toEqual([["A1"]]);
    expect(items[0].originalUsage).toEqual({ adopted: base.counts, grid: base.grid!.counts });
    expect(items[0].reasons).toContain("已手动修改 1 格");
    expect(items[0].review).toBe(true);
    items = reduceBatch(items, { type: "verify", id: "id-a.jpg" });
    expect(items[0].review).toBe(false);
    expect(items[0].verifiedAt).toBeGreaterThan(0);
  });
  it("saved items are not savable again and cannot be retried; running cannot be removed", () => {
    let items = add(["a.jpg"]);
    items = reduceBatch(items, { type: "start", id: "id-a.jpg" });
    expect(reduceBatch(items, { type: "remove", id: "id-a.jpg" })).toHaveLength(1);
    items = reduceBatch(items, { type: "finish", id: "id-a.jpg", result: result() });
    expect(summarize(items).savable).toBe(1);
    items = reduceBatch(items, { type: "saved", id: "id-a.jpg", patternId: "p1" });
    expect(summarize(items)).toMatchObject({ savable: 0, saved: 1 });
    expect(reduceBatch(items, { type: "retry", id: "id-a.jpg" })[0].state).toBe("done");
    expect(reduceBatch(items, { type: "tag", id: "id-a.jpg", tag: "x" })[0].tag).toBe("x");
  });
});

describe("classify / headerChecks", () => {
  it("sends dense thumbnail grids without text evidence to review", () => {
    const grid = result({ method: "grid", source: { width: 440, height: 512 } });
    expect(classify(grid).reasons.join()).toContain("用原图核对");
    expect(classify({ ...grid, source: { width: 880, height: 1024 } }).review).toBe(false);
  });
  it("flags low confidence, legend/grid mismatch, header disagreement, palette warning", () => {
    expect(classify(result())).toMatchObject({ state: "done", review: false });
    expect(classify(result({ confidence: 0.4 })).review).toBe(true);
    expect(classify(result({ diff: [{ code: "A1", legend: 10, grid: 12 }] })).reasons[0]).toContain("差异");
    // 图例漏读（legend=0）后按网格补上的色号不算“不一致”
    expect(mismatchCount(result({ diff: [{ code: "A1", legend: 0, grid: 12 }] }))).toBe(0);
    const c = classify(result({ header: { cols: 55, rows: 60, colors: 2, total: 150 } }));
    expect(c.review).toBe(true);
    expect(c.reasons.join()).toContain("尺寸");
    expect(classify(result({ paletteWarning: "非 MARD" })).review).toBe(true);
  });
  it("flags a grid that cannot hold the beads it counted", () => {
    const r = result({ counts: { A1: 2348 }, diff: [], header: undefined });
    expect(gridCapacity(r)).toMatchObject({ cols: 55, rows: 61, capacity: 3355, total: 2348 });
    expect(classify(r).reasons.join()).not.toContain("网格");
    const tiny = result({ grid: { ...result().grid!, grid: { ...result().grid!.grid, cols: 34, rows: 30 } }, counts: { A1: 2348 } });
    expect(classify(tiny).reasons.join()).toContain("最多 1020 格");
  });
  it("not-a-chart and empty results are not 'done'", () => {
    expect(classify(result({ isChart: false })).state).toBe("notchart");
    expect(classify(result({ method: "none", counts: {} })).state).toBe("failed");
  });
  it("headerChecks compares size, colors, total; unknown reads are null", () => {
    const checks = headerChecks(result({ header: { cols: 55, rows: 61, colors: 2, total: 149 } }));
    expect(checks.map((c) => [c.key, c.ok])).toEqual([["size", true], ["colors", true], ["total", false]]);
    expect(headerChecks(result({ header: undefined }))).toEqual([]);
    expect(headerChecks(result({ grid: null, header: { cols: 5, rows: 5, colors: null, total: null } }))[0].ok).toBeNull();
  });
  it("announce text mentions name and state", () => {
    const it0 = { ...add(["a.jpg"])[0] } as BatchItem;
    expect(announceFor({ ...it0, state: "notchart" })).toContain("不是图纸");
  });
});

describe("batch filter and status default", () => {
  const base = { id: "a", file: file("a.png"), name: "a", folder: "", tag: "", steps: [], reasons: [] } as unknown as BatchItem;
  it("filters by category", () => {
    const review = { ...base, state: "done", review: true } as BatchItem;
    expect(matchesFilter(review, "review")).toBe(true);
    expect(matchesFilter({ ...review, verifiedAt: 1 } as BatchItem, "review")).toBe(false);
    expect(matchesFilter({ ...base, state: "notchart", review: false } as BatchItem, "notchart")).toBe(true);
    expect(matchesFilter({ ...review, savedId: "p1" } as BatchItem, "saved")).toBe(true);
    expect(matchesFilter(review, "all")).toBe(true);
  });
  it("status defaults to planned when storage is unavailable", () => {
    expect(readBatchStatus()).toBe("planned");
  });
});

describe("采用中的 counts 与表头核对 / 网格容量", () => {
  const header = { cols: 55, rows: 61, colors: 2, total: 5429 };
  const base = () => result({ counts: { A1: 3000, B2: 2429 }, header, grid: { ...result().grid!, counts: { A1: 3000, B2: 2429 } } });
  it("不传 counts 时沿用识别结果；传入采用 counts 时总数按它判断", () => {
    const r = base();
    expect(headerChecks(r).find((c) => c.key === "total")).toMatchObject({ ok: true, read: "5429 颗" });
    const adopted = { A1: 3000, B2: 4032 };
    expect(headerChecks(r, adopted).find((c) => c.key === "total")).toMatchObject({ ok: false, read: "7032 颗" });
    expect(headerChecks(r, {}).find((c) => c.key === "total")).toMatchObject({ ok: false, read: "0 颗" });
    expect(headerChecks(r, adopted).find((c) => c.key === "size")?.ok).toBe(true);
  });
  it("容量按采用 counts 计算，网格尺寸来自原始结果", () => {
    expect(gridCapacity(base(), { A1: 3000, B2: 4032 })).toMatchObject({ cols: 55, rows: 61, capacity: 3355, total: 7032 });
    expect(gridCapacity(base())?.total).toBe(5429);
  });
});

describe("buildEditedPayload", () => {
  const orig = () => result({ counts: { A1: 100, B2: 50 }, grid: { ...result().grid!, matrix: [["A1", "B2"]], counts: { A1: 1, B2: 1 } } });
  it("无变化不回传", () => {
    expect(buildEditedPayload(orig(), { A1: 100, B2: 50 }, [["A1", "B2"]], false, 0)).toBeUndefined();
  });
  it("只更改白圈也保留这一张图的选择", () => {
    const r = orig();
    const edit = buildEditedPayload(r, r.counts, r.grid!.matrix, false, 0, {}, true);
    expect(edit?.reasons).toContain("已调整白色描边");
    expect(edit?.result.counts).toEqual(r.counts);
  });
  it("仅改数量：result.counts 用采用值，grid.counts 仍是网格原读数", () => {
    const r = orig();
    const p = buildEditedPayload(r, { A1: 130, B2: 50 }, [["A1", "B2"]], false, 0)!;
    expect(p.result.counts).toEqual({ A1: 130, B2: 50 });
    expect(p.result.grid?.counts).toEqual({ A1: 1, B2: 1 });
    expect(p.reasons[0]).toContain("修改用量");
  });
  it("改了格子：grid.counts 按新矩阵重算，colorMatch 清空", () => {
    const p = buildEditedPayload(orig(), { A1: 2, B2: 0 }, [["A1", "A1"]], true, 1)!;
    expect(p.result.grid?.counts).toEqual({ A1: 2 });
    expect(p.result.colorMatch).toBeUndefined();
    expect(p.changedCells).toBe(1);
  });
  it("没有网格时也带回用量修改，且不凭空造 grid", () => {
    const r = result({ grid: null, counts: { A1: 100 }, method: "legend" });
    const p = buildEditedPayload(r, { A1: 120 }, null, false, 0)!;
    expect(p.result.counts).toEqual({ A1: 120 });
    expect(p.result.grid).toBeNull();
    expect(p.counts).toEqual({ A1: 120 });
  });
  it("采用 counts 超出网格容量时 reasons 反映采用值", () => {
    const p = buildEditedPayload(orig(), { A1: 4000, B2: 50 }, [["A1", "B2"]], false, 0)!;
    expect(p.reasons.join()).toContain("最多 3355 格");
  });
  it("图例校正即使采用数量不变也回带原 OCR；撤回也会清掉队列里的校正", () => {
    const r = orig();
    const correction = { A1: { value: 100, prior: 100, ocr: 96 } };
    const first = buildEditedPayload(r, r.counts, r.grid!.matrix, false, 0, correction)!;
    expect(first.result.counts).toEqual(r.counts);
    expect(first.result.legendCorrections).toEqual(correction);
    expect(first.result.adoptedBaseline).toEqual(r.counts);
    expect(first.reasons.join()).toContain("人工校正图例：A1 设为 100（原识别图例 96，校正前采用 100）");

    const undone = buildEditedPayload(first.result, first.counts, first.result.grid!.matrix, false, 0, {})!;
    expect(undone.result.legendCorrections).toBeUndefined();
    expect(undone.result.counts).toEqual(r.counts);
  });
});
