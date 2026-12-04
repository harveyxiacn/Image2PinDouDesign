// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ColorShareBar, summarizeColorShare } from "../components/ColorShareBar";
import { MARD_PALETTE } from "../domain/palette";

const counts = { A1: 50, A2: 20, A3: 10, A4: 8, A5: 6, A6: 4, A7: 2 };

describe("summarizeColorShare", () => {
  it("takes the top N colours and folds the rest into 其他", () => {
    const s = summarizeColorShare(counts, MARD_PALETTE, 5);
    expect(s.total).toBe(100);
    expect(s.colorCount).toBe(7);
    expect(s.top.map((t) => t.code)).toEqual(["A1", "A2", "A3", "A4", "A5"]);
    expect(s.topPercent).toBeCloseTo(94);
    expect(s.rest).toMatchObject({ colors: 2, count: 6 });
  });

  it("has no rest when colours fit and ignores zero counts", () => {
    const s = summarizeColorShare({ A1: 3, A2: 0 }, MARD_PALETTE, 5);
    expect(s.colorCount).toBe(1);
    expect(s.rest).toBeNull();
  });
});

describe("ColorShareBar", () => {
  it("renders summary and focusable labelled segments", () => {
    render(<ColorShareBar counts={counts} palette={MARD_PALETTE} />);
    expect(screen.getByText(/7 色/)).toBeTruthy();
    expect(document.querySelector("[data-color-share-summary]")?.textContent).toContain("前 5 色占 94%");
    const segs = document.querySelectorAll("[data-color-share-seg]");
    expect(segs).toHaveLength(6);
    expect(segs[0].getAttribute("tabindex")).toBe("0");
    expect(segs[0].getAttribute("aria-label")).toContain("A1");
    expect(segs[5].getAttribute("aria-label")).toContain("其他 2 色");
  });

  it("renders nothing for empty counts", () => {
    const { container } = render(<ColorShareBar counts={{}} palette={MARD_PALETTE} />);
    expect(container.firstChild).toBeNull();
  });
});
