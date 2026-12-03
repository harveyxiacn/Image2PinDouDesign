// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatternEstimateCard, formatBuildMinutes } from "../components/PatternEstimateCard";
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
    // 4000 颗用 1 个 4000 包，600 颗用 2 个 500 包，2 颗用 1 个 500 包：共 4 包。
    expect(screen.getByTestId("estimate-packs")).toHaveTextContent("4 包");
    expect(screen.getByTestId("estimate-overage")).toHaveTextContent("898 颗");
    expect(screen.getByText(/1 块/)).toBeInTheDocument();
  });

  it("formats durations", () => {
    expect(formatBuildMinutes(0)).toBe("—");
    expect(formatBuildMinutes(0.5)).toBe("不到 1 分钟");
    expect(formatBuildMinutes(42)).toBe("42 分钟");
    expect(formatBuildMinutes(60)).toBe("1 小时");
    expect(formatBuildMinutes(125)).toBe("2 小时 5 分");
  });
});
