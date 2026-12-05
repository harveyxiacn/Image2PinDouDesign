// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { DesignGallery } from "../components/DesignGallery";
import { SmartAdvisorCard } from "../components/SmartAdvisorCard";
import { MARD_PALETTE } from "../domain/palette";
import { adviseColors } from "../domain/smartAdvisor";
import type { BeadDesign } from "../domain/types";
import type { ConversionRequest, ConversionResponse } from "../worker/conversion.worker";

const removeMock = vi.hoisted(() => vi.fn(async (source: { width: number; height: number; data: Uint8ClampedArray }, options?: { onProgress?: (p: { stage: string; ratio: number }) => void }) => {
  options?.onProgress?.({ stage: "solid-background", ratio: 1 });
  return { source, used: "local" as const, message: "背景已去掉" };
}));
vi.mock("../domain/backgroundRemoval", () => ({ removeBackgroundSmart: removeMock }));
vi.mock("../domain/image", () => ({
  imageFileToPixelSource: async () => ({ width: 10, height: 12, data: new Uint8ClampedArray(480).fill(255) }),
  pixelSourceToDataUrl: () => "data:image/png;base64,test"
}));
vi.mock("../components/PalettePanel", () => ({ PalettePanel: () => null }));
vi.mock("../components/DesignPreview", () => ({ DesignPreview: () => <div /> }));

class TestWorker {
  static current: TestWorker;
  requests: ConversionRequest[] = [];
  listeners = new Set<(event: MessageEvent<ConversionResponse>) => void>();
  constructor() { TestWorker.current = this; }
  addEventListener(_t: string, l: (event: MessageEvent<ConversionResponse>) => void) { this.listeners.add(l); }
  removeEventListener(_t: string, l: (event: MessageEvent<ConversionResponse>) => void) { this.listeners.delete(l); }
  terminate() {}
  postMessage(request: ConversionRequest) { if (!("type" in request)) this.requests.push(request); }
  complete(request: ConversionRequest) {
    const design: BeadDesign = { id: request.id, fileName: request.fileName, boardWidth: 2, boardHeight: 2,
      matrix: [["H7", null], [null, "H7"]], colorCounts: { H7: 2 }, settings: request.settings };
    for (const l of this.listeners) l({ data: { id: request.id, generation: request.generation, design } } as MessageEvent<ConversionResponse>);
  }
}

beforeEach(() => {
  window.localStorage.clear();
  removeMock.mockClear();
  vi.stubGlobal("Worker", TestWorker);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:test"), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("one-click background removal in the design strip", () => {
  it("adds a matted copy, keeps the original, and restores it", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("选择图片文件"), { target: { files: [new File(["a"], "one.png", { type: "image/png" })] } });
    await waitFor(() => expect(TestWorker.current.requests).toHaveLength(1));
    act(() => { TestWorker.current.complete(TestWorker.current.requests[0]); });
    expect(screen.queryByRole("button", { name: /恢复原图/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "去背景：one.png" }));
    await waitFor(() => expect(removeMock).toHaveBeenCalledTimes(1));
    // 结果作为新图片加入，并带“恢复原图”；原图仍在。
    await waitFor(() => expect(TestWorker.current.requests.length).toBeGreaterThanOrEqual(2));
    act(() => { for (const r of TestWorker.current.requests.slice(1)) TestWorker.current.complete(r); });
    expect(await screen.findByRole("button", { name: "one.png" })).toBeInTheDocument();
    const restore = await screen.findByRole("button", { name: "恢复原图：one-1.png" });
    fireEvent.click(restore);
    await waitFor(() => expect(screen.queryByRole("button", { name: "one-1.png" })).toBeNull());
    expect(screen.getByRole("button", { name: "one.png" })).toBeInTheDocument();
  });

  it("shows progress and blocks other cards while one is busy; hides the action for source-less drafts", () => {
    const design = (id: string): BeadDesign => ({ id, fileName: `${id}.png`, boardWidth: 1, boardHeight: 1, matrix: [["H7"]], colorCounts: { H7: 1 } });
    const onRemoveBackground = vi.fn();
    render(
      <DesignGallery
        designs={[design("a"), design("b"), design("draft")]}
        palette={MARD_PALETTE}
        draftIds={new Set(["draft"])}
        progress={{}}
        onSelect={() => {}}
        onRemove={() => {}}
        backgroundActions={{ sourceIds: new Set(["a", "b"]), busyId: "a", progress: { stage: "model", ratio: 0.4 }, originIds: {}, onRemoveBackground, onRestoreOriginal: () => {} }}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent("AI 抠图中 40%");
    expect(screen.getByRole("button", { name: "去背景：b.png" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "去背景：draft.png" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去背景：b.png" }));
    expect(onRemoveBackground).not.toHaveBeenCalled();
  });
});

describe("smart advisor disclosure", () => {
  const palette = MARD_PALETTE;
  const data = new Uint8ClampedArray(40 * 40 * 4);
  for (let i = 0; i < 1600; i += 1) data.set(i % 2 ? [250, 237, 86, 255] : [0, 0, 0, 255], i * 4);
  const colors = adviseColors({ width: 40, height: 40, data }, palette)!;
  const advice = { colors, size: null } as never;
  const props = { advice, palette, kitName: "MARD", currentMaxColors: "all" as const, currentSize: null, onApplyColors: vi.fn(), onApplySize: vi.fn(), onApplyAll: vi.fn() };

  it("is collapsed to a summary row by default and expands on demand", () => {
    const { container } = render(<SmartAdvisorCard {...props} />);
    expect(container.querySelector(".advisor-card .composition-bar span")).not.toBeNull();
    const toggle = screen.getByRole("button", { name: "查看建议" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^采用 \d+ 色$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "一键采用" })).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /^采用 \d+ 色$/ })).toBeInTheDocument();
  });
});
