// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatternEstimateCard, ProjectEstimate, formatBuildMinutes } from "../components/PatternEstimateCard";
import { aggregateCounts } from "../domain/projectStats";
import { PatternHealthCard } from "../components/PatternHealthCard";
import { ciede2000 } from "../domain/color";
import { MARD_PALETTE } from "../domain/palette";
import type { BeadDesign, PaletteColor } from "../domain/types";

function closePair(max: number): [PaletteColor, PaletteColor] {
  for (let i = 0; i < MARD_PALETTE.length; i += 1) {
    for (let j = i + 1; j < MARD_PALETTE.length; j += 1) {
      if (ciede2000(MARD_PALETTE[i].lab, MARD_PALETTE[j].lab) <= max) {
        return [MARD_PALETTE[i], MARD_PALETTE[j]];
      }
    }
  }
  throw new Error("no close pair");
}

describe("pattern health card", () => {
  it("shows issues and applies only the checked fixes", () => {
    const [keep, merge] = closePair(3);
    const matrix = Array.from({ length: 8 }, () => Array<string | null>(8).fill(keep.code));
    for (let x = 0; x < 4; x += 1) matrix[0][x] = merge.code;
    const design = { matrix } as Pick<BeadDesign, "matrix">;
    const onApply = vi.fn();

    render(<PatternHealthCard design={design} palette={MARD_PALETTE} onApply={onApply} />);

    expect(screen.getByText("图纸体检")).toBeInTheDocument();
    expect(screen.getByText(/组颜色几乎一样/)).toBeInTheDocument();
    const score = Number(screen.getByTestId("health-score").textContent);
    expect(score).toBeLessThan(100);

    fireEvent.click(screen.getByRole("button", { name: /应用所选优化/ }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const [result, health] = onApply.mock.calls[0];
    expect(result.changedCells).toBeGreaterThan(0);
    expect(result.matrix.flat()).not.toContain(merge.code);
    expect(result.matrix.flat()).toContain(keep.code);
    expect(health.nearDuplicatePairs.length).toBeGreaterThan(0);
  });

  it("hides the apply action when the pattern is clean", () => {
    const matrix = Array.from({ length: 6 }, () => Array<string | null>(6).fill("A4"));
    render(<PatternHealthCard design={{ matrix }} palette={MARD_PALETTE} onApply={vi.fn()} />);
    expect(screen.getByText(/没有发现问题/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /应用所选优化/ })).not.toBeInTheDocument();
  });
});

describe("pattern estimate card", () => {
  it("renders build time and pack planning", () => {
    const design = {
      boardWidth: 52,
      boardHeight: 52,
      colorCounts: { A4: 4000, H7: 600, C7: 2 }
    } as Pick<BeadDesign, "colorCounts" | "boardWidth" | "boardHeight">;
    render(<PatternEstimateCard design={design} pins={52} pitch={2.6} />);

    expect(screen.getByText("制作预估")).toBeInTheDocument();
    expect(screen.getByTestId("estimate-minutes")).toHaveTextContent(/小时|分钟/);
    expect(screen.getByTestId("estimate-packs")).toHaveTextContent("6 包");
    expect(screen.getByTestId("estimate-price")).toHaveTextContent("¥7.56");
    expect(screen.getByTestId("estimate-overage")).toHaveTextContent("2,367 颗");
    expect(screen.getByRole("button", { name: "复制本图用量" })).toBeInTheDocument();
    expect(screen.getByText(/1 块/)).toBeInTheDocument();
  });

  it("copies original counts even when stock covers the chart, with a manual fallback", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    const design = { boardWidth: 52, boardHeight: 52, colorCounts: { A4: 120, H7: 80 } };
    const owned = { A4: 500, H7: 300 };
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const { rerender } = render(<PatternEstimateCard design={design} owned={owned} pins={52} pitch={2.6} hubLink />);
      expect(screen.getByText("库存充足，无需购买")).toBeInTheDocument();
      const copy = screen.getByRole("button", { name: "复制用量到豆仓" });
      fireEvent.click(copy);
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已复制 2 色、200 颗"));
      const csv = writeText.mock.calls[0][0];
      expect(csv.split("\n")).toEqual(["色号,颜色名称,HEX,数量", expect.stringMatching(/^A4,.*?,120$/), expect.stringMatching(/^H7,.*?,80$/)]);
      fireEvent.click(copy);
      expect(await screen.findByRole("textbox")).toHaveValue(csv);
      rerender(<PatternEstimateCard design={{ ...design, colorCounts: { A4: 100 } }} owned={owned} pins={52} pitch={2.6} />);
      expect(screen.queryByRole("textbox")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("formats durations", () => {
    expect(formatBuildMinutes(0)).toBe("—");
    expect(formatBuildMinutes(0.5)).toBe("不到 1 分钟");
    expect(formatBuildMinutes(42)).toBe("42 分钟");
    expect(formatBuildMinutes(60)).toBe("1 小时");
    expect(formatBuildMinutes(125)).toBe("2 小时 5 分");
  });

  it("groups the actual large and small packs for customer service and offers a manual copy on failure", async () => {
    const design = { boardWidth: 125, boardHeight: 100, colorCounts: { A5: 11428, P1: 10 } };
    const writeText = vi.fn().mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const { rerender } = render(<PatternEstimateCard design={design} pins={52} pitch={2.6} />);
      fireEvent.click(screen.getByRole("button", { name: "复制客服下单文案" }));
      const text = "4000颗包装：A5：3包；1200颗包装：P1：1包";
      expect(writeText).toHaveBeenCalledWith(text);
      expect(await screen.findByRole("textbox", { name: "客服下单文案" })).toHaveValue(text);
      rerender(<PatternEstimateCard design={design} owned={{ A5: 13000, P1: 500 }} pins={52} pitch={2.6} />);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "复制客服下单文案" })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pools stock and the safety floor once for the selected designs, and switches back to raw CSV", async () => {
    const designs = [{ id: "project", colorCounts: { A1: 1000 } }, { id: "draft", colorCounts: { A1: 1000 } }];
    const draftIds = new Set(["draft"]);
    const all = aggregateCounts(designs, draftIds, "all");
    const owned = { A1: 1100 };
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const { rerender } = render(<ProjectEstimate counts={all} owned={owned} designCount={2} scope="全部图纸" />);
      expect(screen.getByText("¥1.26")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "复制合单文案" }));
      expect(writeText).toHaveBeenLastCalledWith("1200颗包装：A1：1包");
      await screen.findByText(/已复制 1 色、1 包/);
      fireEvent.click(screen.getByRole("button", { name: "复制合并用量" }));
      expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/A1,.*?,2000$/));
      await screen.findByText(/已复制 1 色、2,000 颗/);
      rerender(<ProjectEstimate counts={aggregateCounts(designs, draftIds, "drafts")} owned={owned} designCount={1} scope="本机草稿" />);
      expect(screen.queryByText(/已复制/)).toBeNull();
      expect(screen.getByText("整包多出 1,050 颗")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
