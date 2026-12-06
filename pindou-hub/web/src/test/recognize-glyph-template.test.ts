import { describe, expect, it } from "vitest";
import { codeTemplate, scoreGlyphTemplates } from "../lib/recognize/glyphTemplate";
import type { Glyph } from "../lib/recognize/glyph";

/** 把参考字形渲染成“被模糊的小字”：缩到 targetH 高（超分 3 倍后约 18~20 px），再模糊两次，模拟印刷字的糊边。 */
function renderBlurred(code: string, h = 18): Glyph {
  const t = codeTemplate(code)!;
  const w = Math.round((t.w / t.h) * h);
  const pad = 8;
  const W = w + pad * 2, H = h + pad * 2;
  const ink = new Float32Array(W * H);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const sx = Math.min(t.w - 1, Math.floor((x + 0.5) * (t.w / w))), sy = Math.min(t.h - 1, Math.floor((y + 0.5) * (t.h / h)));
    ink[(pad + y) * W + pad + x] = t.d[sy * t.w + sx];
  }
  for (let round = 0; round < 2; round += 1) {
    const c = ink.slice();
    for (let y = 1; y < H - 1; y += 1) for (let x = 1; x < W - 1; x += 1) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) s += c[(y + dy) * W + x + dx];
      ink[y * W + x] = s / 9;
    }
  }
  return { n: 20, w: W, h: H, ink, polarity: 1, bbox: { x0: pad, y0: pad, x1: pad + w - 1, y1: pad + h - 1 }, snr: 10 };
}

describe("glyphTemplate", () => {
  const kit = ["H2", "H12", "M12", "M10", "C6", "C8", "F4", "F9", "A26", "A20", "B8", "B9", "E15", "F15", "G5", "A1", "A17"];

  it("has a template for every kit code", () => {
    for (const c of kit) expect(codeTemplate(c), c).not.toBeNull();
    expect(codeTemplate("ZZ9?")).toBeNull();
  });

  it("ranks the true code first for blurred renders of distinct codes", () => {
    for (const code of ["H2", "M12", "C6", "F4", "B9", "A26", "E15", "A1"]) {
      const ranked = scoreGlyphTemplates(renderBlurred(code), kit);
      expect(ranked[0].code, code).toBe(code);
      expect(ranked[0].score).toBeGreaterThan(0.8);
    }
  });

  it("returns nothing without a bounding box and scores unknown glyphs low", () => {
    const g = renderBlurred("H2");
    expect(scoreGlyphTemplates({ ...g, bbox: null }, kit)).toEqual([]);
    const blank = { ...g, ink: new Float32Array(g.ink.length) };
    expect(scoreGlyphTemplates(blank, kit)[0].score).toBeLessThan(0.2);
  });
});
