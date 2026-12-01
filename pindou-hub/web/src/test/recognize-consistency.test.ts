import { describe, expect, it } from "vitest";
import { consistency } from "../lib/recognize/consistency";
import { analyzePattern } from "../lib/recognize/assistant";
import { buildChart } from "./fixtures";

describe("自洽度 · 纯函数", () => {
  const good = { headerCols: 55, headerRows: 61, headerTotal: 1806, cols: 55, rows: 61, gridScore: 0.8, statedTotal: 1806, legendCounts: { A1: 1000, B2: 806 }, counts: { A1: 1000, B2: 806 }, cellRead: 2, cellClusters: 2 };
  it("证据全部对得上 = 1", () => {
    const r = consistency(good);
    expect(r.score).toBe(1);
    expect(r.failed).toEqual([]);
  });
  it("尺寸与抬头对不上、总数也对不上 → 低分并列出原因", () => {
    const r = consistency({ ...good, cols: 48, rows: 51, counts: { A1: 900, B2: 700 } });
    expect(r.score!).toBeLessThan(0.6);
    expect(r.failed).toContain("尺寸与图上标注一致");
    expect(r.failed).toContain("总数与图上标注一致");
  });
  it("没有任何证据时 score 为 null；只有部分证据时只按可用的算", () => {
    expect(consistency({ counts: {} }).score).toBeNull();
    expect(consistency({ counts: { A1: 10 }, gridScore: 0.9 }).score).toBe(1);
  });
  it("图例合计与标注总数差 3% 以上 / 逐色数量对不上 → 失败", () => {
    const r = consistency({ ...good, legendCounts: { A1: 100, B2: 100 } });
    expect(r.failed).toContain("图例合计与总数一致");
    expect(r.failed).toContain("图例逐色数量与网格一致");
  });
});

describe("自洽度 · 接入识别", () => {
  it("清晰图纸：结果带 consistency；分数不低就不出现“自洽度偏低”提醒", async () => {
    const chart = buildChart({ cols: 36, rows: 28, pitch: 20, lineWidth: 1, seed: 5, emptyFrac: 0.1 });
    const r = await analyzePattern(chart.src, { ocr: true, headerOcr: false, legendOcr: false, cellCodes: false });
    expect(r.consistency).toBeTruthy();
    expect((r.consistency!.score ?? 1) >= 0.6).toBe(true);
    expect(r.steps.some((s) => s.id === "consistency")).toBe(false);
  });
});
