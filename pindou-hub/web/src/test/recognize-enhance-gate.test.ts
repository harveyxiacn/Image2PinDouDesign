import { describe, expect, it } from "vitest";
import { enhanceImage } from "../lib/enhance";
import { analyzePattern } from "../lib/recognize/assistant";
import { buildChart, downscaleArea } from "./fixtures";

// 界面会在 Worker 里先把图高清化好，再把结果作为 options.enhanced 交给 analyzePattern。
// 这份预先高清化的结果也必须过“值不值得放大”这道门：格子本来够大的清晰图不能被放大（浏览器评测实测：放大后图例 / 抬头 OCR 掉点，用量误差大幅增加）。
describe("高清化 · 预先放大的结果也要过门", () => {
  it("清晰图纸：即使传入了预先放大的结果也不采用（skip，enhance.applied=false）", async () => {
    const chart = buildChart({ cols: 36, rows: 28, pitch: 20, lineWidth: 1, seed: 5, emptyFrac: 0.1 });
    const pre = await enhanceImage(chart.src, { scale: 2 });
    expect(pre.scale).toBeGreaterThan(1);
    const r = await analyzePattern(chart.src, { ocr: true, headerOcr: false, legendOcr: false, cellCodes: false, enhanced: pre });
    expect(r.steps.find((s) => s.id === "enhance")?.status).toBe("skip");
    expect(r.enhance?.applied).toBe(false);
  });

  it("低清图纸：预先放大的结果照常采用", async () => {
    const chart = buildChart({ cols: 36, rows: 28, pitch: 20, lineWidth: 1, seed: 5, emptyFrac: 0.1 });
    const small = downscaleArea(chart.src, Math.round(Math.max(chart.src.width, chart.src.height) * 0.35));
    const pre = await enhanceImage(small, {});
    expect(pre.method).not.toBe("none");
    const r = await analyzePattern(small, { ocr: true, headerOcr: false, legendOcr: false, cellCodes: false, enhanced: pre });
    expect(r.steps.find((s) => s.id === "enhance")?.status).toBe("ok");
    expect(r.enhance?.applied).toBe(true);
  });

  it("enhance: force 时仍采用预先放大的结果", async () => {
    const chart = buildChart({ cols: 36, rows: 28, pitch: 20, lineWidth: 1, seed: 5, emptyFrac: 0.1 });
    const pre = await enhanceImage(chart.src, { scale: 2 });
    const r = await analyzePattern(chart.src, { ocr: true, headerOcr: false, legendOcr: false, cellCodes: false, enhance: "force", enhanced: pre });
    expect(r.enhance?.applied).toBe(true);
  });
});
