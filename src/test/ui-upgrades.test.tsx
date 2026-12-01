// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CropDialog } from "../components/CropDialog";
import { DesignPreview } from "../components/DesignPreview";
import { StatsTable } from "../components/StatsTable";
import { MARD_PALETTE } from "../domain/palette";
import type { BeadDesign, PixelSource } from "../domain/types";

const DESIGN: BeadDesign = {
  id: "ghost-test",
  fileName: "ghost.png",
  boardWidth: 4,
  boardHeight: 4,
  matrix: [
    ["A4", "A4", "H7", "H7"],
    ["A4", "H7", "H7", null],
    ["H7", "H7", null, null],
    [null, null, null, null]
  ],
  colorCounts: { A4: 3, H7: 6 }
};

function mockCanvas(): void {
  const ctx = {
    clearRect: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
    fillText: vi.fn(), arc: vi.fn(), fill: vi.fn(), save: vi.fn(), restore: vi.fn(),
    createImageData: vi.fn((w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h })),
    putImageData: vi.fn(),
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "top"
  } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
}

function stubBounds(canvas: HTMLCanvasElement): void {
  vi.spyOn(canvas, "getBoundingClientRect").mockImplementation(() => ({
    x: 0, y: 0, left: 0, top: 0, right: canvas.width, bottom: canvas.height,
    width: canvas.width, height: canvas.height, toJSON: () => ({})
  }));
}

function at(x: number, y: number) {
  return { clientX: 28 + x * 22 + 11, clientY: 24 + y * 22 + 11 };
}

function makeSolidWithSubject(width: number, height: number): PixelSource {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const inSubject = x >= width * 0.3 && x <= width * 0.7 && y >= height * 0.3 && y <= height * 0.7;
      data.set(inSubject ? [40, 120, 210, 255] : [255, 255, 255, 255], idx);
    }
  }
  return { width, height, data };
}

describe("UI upgrades", () => {
  it("shows cross-brand equivalent column and deltaE in StatsTable when switching brand", () => {
    render(<StatsTable title="当前图纸用豆" counts={{ H7: 12, H1: 8 }} palette={MARD_PALETTE} />);

    // 默认 MARD，不显示对照列
    expect(screen.queryByRole("columnheader", { name: "对照色号" })).not.toBeInTheDocument();

    const select = screen.getByLabelText("当前图纸用豆色卡对照");
    fireEvent.change(select, { target: { value: "perler" } });

    expect(screen.getByRole("columnheader", { name: "对照色号" })).toBeInTheDocument();
    expect(screen.getByText(/色差 ΔE 越低越接近/)).toBeInTheDocument();
    expect(screen.getByText("P18")).toBeInTheDocument();
    expect(screen.getByText("P01")).toBeInTheDocument();

    fireEvent.change(select, { target: { value: "mard" } });
    expect(screen.queryByRole("columnheader", { name: "对照色号" })).not.toBeInTheDocument();
  });

  it("renders a translucent paste ghost preview on hover and clears on leave or paste", () => {
    mockCanvas();
    const onPatch = vi.fn();
    const { container } = render(
      <DesignPreview
        design={DESIGN}
        palette={MARD_PALETTE}
        showLabels
        onCellChange={vi.fn()}
        onCellsChange={vi.fn()}
        onPatch={onPatch}
      />
    );
    const canvas = screen.getByLabelText("ghost.png 拼豆图纸") as HTMLCanvasElement;
    stubBounds(canvas);

    // 框选 2x2 并复制
    fireEvent.click(screen.getByRole("button", { name: "框选" }));
    fireEvent.pointerDown(canvas, { ...at(0, 0), button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { ...at(1, 1), pointerId: 1 });
    fireEvent.pointerUp(canvas, { ...at(1, 1), pointerId: 1 });
    fireEvent.click(canvas, at(1, 1));
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));

    // 悬停到 (1, 2) 应渲染 Ghost 预览框
    fireEvent.pointerMove(canvas, at(1, 2));
    const ghost = container.querySelector("[data-paste-ghost]");
    expect(ghost).toBeInTheDocument();
    expect(ghost).toHaveTextContent("2 × 2");

    // 鼠标移出后自动清除
    fireEvent.mouseLeave(canvas);
    expect(container.querySelector("[data-paste-ghost]")).not.toBeInTheDocument();

    // 再次悬停后重新显示，点击粘贴后清除
    fireEvent.pointerMove(canvas, at(2, 2));
    expect(container.querySelector("[data-paste-ghost]")).toBeInTheDocument();
    fireEvent.click(canvas, at(2, 2));
    expect(onPatch).toHaveBeenCalledOnce();
    expect(container.querySelector("[data-paste-ghost]")).not.toBeInTheDocument();
  });

  it("syncs manual crop selection to BackgroundMattingPanel and maps matting edit coordinates back to source", () => {
    mockCanvas();
    const onSubmit = vi.fn();
    const { container } = render(
      <CropDialog
        previewUrl="data:image/png;base64,AA=="
        source={makeSolidWithSubject(200, 100)}
        title="联动测试"
        fitMode="contain"
        targetAspect={2}
        busy={false}
        progress={null}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    // 初始按整张原图预览
    expect(container.querySelector("[data-matting-sync]")).toHaveTextContent("200 × 100 px");

    // 切换为手动框选并框选右半侧 [100..200, 20..70]
    fireEvent.click(screen.getByRole("button", { name: "手动框选" }));
    const frame = screen.getByRole("group", { name: /图片裁剪区域/ });
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100,
      width: 200, height: 100, toJSON: () => ({})
    });

    fireEvent.pointerDown(frame, { clientX: 100, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(frame, { clientX: 200, clientY: 70, pointerId: 1 });
    fireEvent.pointerUp(frame, { clientX: 200, clientY: 70, pointerId: 1 });

    // 抠图预览已同步为 100 × 50 px
    expect(container.querySelector("[data-matting-sync]")).toHaveTextContent("已联动手动选框区域（100 × 50 px）");

    // 切换到「2. 抠图微调」步骤，点选去除并验证坐标映射回原图坐标系
    fireEvent.click(screen.getByRole("button", { name: "2. 抠图微调" }));
    expect(screen.queryByRole("group", { name: /图片裁剪区域/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "点选去除" }));
    const mattingCanvas = container.querySelector("[data-matting-preview]") as HTMLCanvasElement;
    vi.spyOn(mattingCanvas, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50,
      width: 100, height: 50, toJSON: () => ({})
    });
    // 点击裁剪图内部 (10, 10)，映射回原图应为 (110, 30)
    fireEvent.pointerDown(mattingCanvas, { clientX: 10, clientY: 10 });

    fireEvent.click(screen.getByRole("button", { name: "添加为新图纸" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    const [fractions, removeBg, , matting] = onSubmit.mock.calls[0];
    expect(removeBg).toBe(true);
    expect(fractions).toEqual({ fx: 0.5, fy: 0.2, fw: 0.5, fh: 0.5 });
    expect(matting.edits.remove).toHaveLength(1);
    expect(matting.edits.remove[0].x).toBeCloseTo(110, 1);
    expect(matting.edits.remove[0].y).toBeCloseTo(30, 1);
  });
});
