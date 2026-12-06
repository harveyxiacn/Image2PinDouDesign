import { describe, expect, it } from "vitest";
import { guessedShare, legendCodesGuessed, relabelGuessedLegend } from "../lib/recognize/legendRelabel";
import type { GridReading, LegendReading } from "../lib/recognize/types";

const hex = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
const reading = (stats: Array<[string, number, [number, number, number]]>): GridReading => ({
  grid: { x0: 0, y0: 0, pitchX: 10, pitchY: 10, cols: 10, rows: 10, score: 1 },
  matrix: [], counts: Object.fromEntries(stats.map(([c, n]) => [c, n])), emptyCells: 0, backgroundHex: null,
  colors: stats.map(([code, count, rgb]) => ({ code, count, deltaE: 3, sampleHex: hex(...rgb) }))
});
const legendOf = (rows: Array<[string, number | null, [number, number, number], boolean]>): LegendReading => ({
  items: rows.filter((r) => r[1] !== null).map((r) => ({ code: r[0], count: r[1] as number, source: "色块颜色+数量" })),
  counts: Object.fromEntries(rows.filter((r) => r[1] !== null).map((r) => [r[0], r[1] as number])),
  statedTotal: null, rawText: "",
  colors: Object.fromEntries(rows.map((r) => [r[0], { r: r[2][0], g: r[2][1], b: r[2][2] }])),
  palette: rows.map((r) => ({ code: r[0], count: r[1], rgb: { r: r[2][0], g: r[2][1], b: r[2][2] }, ...(r[3] ? { guessed: true } : {}) }))
});

describe("legend codes that were colour-guessed", () => {
  it("measures the guessed share", () => {
    const l = legendOf([["ZG6", 89, [138, 190, 239], true], ["B9", 19, [53, 95, 68], true], ["M12", 403, [91, 73, 75], false], ["H10", 37, [233, 235, 231], false]]);
    expect(guessedShare(l)).toBe(0.5);
    expect(legendCodesGuessed(l)).toBe(false);
    expect(legendCodesGuessed(legendOf([["A", 1, [1, 1, 1], true], ["B", 2, [2, 2, 2], true], ["C", 3, [3, 3, 3], false]]))).toBe(true);
    expect(legendCodesGuessed(null)).toBe(false);
  });

  it("renames guessed chips to the grid codes by count + chip colour", () => {
    // 用户那张图的缩影：C6 被猜成 ZG6、F4 被猜成 F19、E15 被猜成 E17；M12 是文字读出的
    const legend = legendOf([
      ["ZG6", 89, [138, 190, 239], true], ["F19", 100, [197, 90, 83], true], ["E17", 38, [246, 219, 221], true],
      ["M12", 403, [91, 73, 75], false], ["B9", 19, [53, 95, 68], true]
    ]);
    const r = reading([["C6", 89, [140, 188, 238]], ["F4", 100, [199, 92, 84]], ["E15", 38, [244, 217, 220]], ["M12", 403, [91, 73, 75]], ["B9", 19, [54, 96, 69]], ["H2", 542, [250, 250, 252]]]);
    const changes = relabelGuessedLegend(legend, r);
    expect(Object.fromEntries(changes)).toEqual({ ZG6: "C6", F19: "F4", E17: "E15" });
    expect(legend.counts).toEqual({ C6: 89, F4: 100, E15: 38, M12: 403, B9: 19 });
    expect(legend.palette!.map((p) => p.code)).toEqual(["C6", "F4", "E15", "M12", "B9"]);
    expect(legend.palette!.some((p) => p.guessed)).toBe(false);
    expect(Object.keys(legend.colors!).sort()).toEqual(["B9", "C6", "E15", "F4", "M12"]);
  });

  it("uses the chip colour to tell apart equal counts", () => {
    const legend = legendOf([["X1", 37, [75, 157, 84], true], ["X2", 37, [233, 235, 231], true]]);
    const r = reading([["H10", 37, [232, 236, 230]], ["B8", 37, [74, 155, 86]]]);
    relabelGuessedLegend(legend, r);
    expect(legend.counts).toEqual({ B8: 37, H10: 37 });
  });

  it("leaves a chip alone when nothing in the grid matches", () => {
    const legend = legendOf([["P21", 1, [237, 186, 188], true]]);
    const r = reading([["M12", 403, [91, 73, 75]]]);
    expect(relabelGuessedLegend(legend, r)).toEqual([]);
    expect(legend.counts).toEqual({ P21: 1 });
  });

  it("does not steal a code confirmed by text", () => {
    const legend = legendOf([["M12", 403, [91, 73, 75], false], ["Q9", 400, [92, 74, 76], true]]);
    const r = reading([["M12", 403, [91, 73, 75]]]);
    expect(relabelGuessedLegend(legend, r)).toEqual([]);
  });
});
