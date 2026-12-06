import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { RemovalProgress } from "../domain/backgroundRemoval";
import { cropPixelSource, rectFromFractions } from "../domain/crop";
import { computeCropRect, estimateFocus, type FocusPoint } from "../domain/focus";
import { translateEdits } from "../domain/matting";
import type { FitMode, PixelSource } from "../domain/types";
import type { CleanupStroke } from "../domain/sourceCleanup";
import { BackgroundMattingPanel, DEFAULT_MATTING, type MattingSettings } from "./BackgroundMattingPanel";
import { SourceCleanupPanel } from "./SourceCleanupPanel";
import { IconClose, IconTrash } from "./icons";

export type CropFractions = { fx: number; fy: number; fw: number; fh: number };

type CropDialogProps = {
  previewUrl: string;
  source: PixelSource;
  title: string;
  fitMode: FitMode;
  targetAspect: number;
  busy: boolean;
  progress: RemovalProgress | null;
  onCancel: () => void;
  onSubmit: (rect: CropFractions | null, removeBg: boolean, focus: FocusPoint, matting?: MattingSettings, cleanup?: CleanupStroke[]) => void;
};

type DragRect = { x: number; y: number; w: number; h: number };
type CropTool = "focus" | "selection";
type CropStep = "both" | "crop" | "matting" | "cleanup";

export function CropDialog({
  previewUrl,
  source,
  title,
  fitMode,
  targetAspect,
  busy,
  progress,
  onCancel,
  onSubmit
}: CropDialogProps) {
  const titleId = useId();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [rect, setRect] = useState<DragRect | null>(null);
  const [selectionFractions, setSelectionFractions] = useState<CropFractions | null>(null);
  const [removeBg, setRemoveBg] = useState(true);
  const [matting, setMatting] = useState<MattingSettings>(DEFAULT_MATTING);
  const [cleanupStrokes, setCleanupStrokes] = useState<CleanupStroke[]>([]);
  const [tool, setTool] = useState<CropTool>("focus");
  const [step, setStep] = useState<CropStep>("both");
  const autoFocus = useMemo(() => estimateFocus(source), [source]);
  const [focus, setFocus] = useState<FocusPoint>(autoFocus);
  const [focusOrigin, setFocusOrigin] = useState<"auto" | "manual">("auto");
  const dragStart = useRef<{ x: number; y: number } | null>(null);

  const cropWindow = useMemo(() => computeCropRect(
    source,
    focus,
    fitMode === "cover" ? "cover" : "contain",
    targetAspect
  ), [fitMode, focus, source, targetAspect]);

  const mattingTarget = useMemo(() => {
    if (selectionFractions) {
      const pixelRect = rectFromFractions(
        source,
        selectionFractions.fx,
        selectionFractions.fy,
        selectionFractions.fw,
        selectionFractions.fh
      );
      if (pixelRect.width > 0 && pixelRect.height > 0) {
        return {
          source: cropPixelSource(source, pixelRect),
          origin: { x: pixelRect.x, y: pixelRect.y },
          scope: "selection" as const,
          rect: pixelRect
        };
      }
    }
    if (
      fitMode === "cover" &&
      (cropWindow.x > 0 || cropWindow.y > 0 || cropWindow.width < source.width || cropWindow.height < source.height)
    ) {
      return {
        source: cropPixelSource(source, cropWindow),
        origin: { x: cropWindow.x, y: cropWindow.y },
        scope: "cover" as const,
        rect: cropWindow
      };
    }
    return {
      source,
      origin: { x: 0, y: 0 },
      scope: "full" as const,
      rect: { x: 0, y: 0, width: source.width, height: source.height }
    };
  }, [cropWindow, fitMode, selectionFractions, source]);

  const localMattingValue = useMemo<MattingSettings>(() => ({
    ...matting,
    edits: translateEdits(matting.edits, mattingTarget.origin, mattingTarget.source)
  }), [matting, mattingTarget.origin, mattingTarget.source]);

  const handleLocalMattingChange = (nextLocal: MattingSettings) => {
    const toOriginal = (point: { x: number; y: number }) => ({
      x: clamp(point.x + mattingTarget.origin.x, 0, Math.max(0, source.width - 1)),
      y: clamp(point.y + mattingTarget.origin.y, 0, Math.max(0, source.height - 1))
    });
    setMatting({
      ...nextLocal,
      edits: {
        keep: nextLocal.edits.keep.map(toOriginal),
        remove: nextLocal.edits.remove.map(toOriginal)
      }
    });
  };

  useEffect(() => {
    if (!removeBg && step === "matting") {
      setStep("both");
    }
  }, [removeBg, step]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    modalRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, []);

  useEffect(() => {
    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key !== "Tab" || !modalRef.current) return;
      const items = Array.from(modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === modalRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onCancel]);

  const computeFractionsFromRect = (targetRect: DragRect | null): CropFractions | null => {
    const frame = frameRef.current;
    if (!frame || !targetRect || targetRect.w <= 6 || targetRect.h <= 6) {
      return null;
    }
    const bounds = frame.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      return null;
    }
    return {
      fx: targetRect.x / bounds.width,
      fy: targetRect.y / bounds.height,
      fw: targetRect.w / bounds.width,
      fh: targetRect.h / bounds.height
    };
  };

  const relativePoint = (event: ReactPointerEvent) => {
    const frame = frameRef.current;
    if (!frame) {
      return { x: 0, y: 0 };
    }
    const bounds = frame.getBoundingClientRect();
    return {
      x: clamp(event.clientX - bounds.left, 0, bounds.width),
      y: clamp(event.clientY - bounds.top, 0, bounds.height)
    };
  };

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (busy) return;
    (event.currentTarget as HTMLElement).focus();
    const point = relativePoint(event);
    if (tool === "focus") {
      setFocusFromFramePoint(point);
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragStart.current = point;
    setRect({ x: point.x, y: point.y, w: 0, h: 0 });
    setSelectionFractions(null);
  };

  const handlePointerMove = (event: ReactPointerEvent) => {
    if (tool !== "selection" || !dragStart.current) return;
    const point = relativePoint(event);
    const start = dragStart.current;
    setRect({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      w: Math.abs(point.x - start.x),
      h: Math.abs(point.y - start.y)
    });
  };

  const handlePointerUp = () => {
    if (dragStart.current) {
      setSelectionFractions(computeFractionsFromRect(rect));
    }
    dragStart.current = null;
  };

  const handleFrameKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy || tool !== "focus" || !event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const stepX = Math.max(1, source.width * (event.shiftKey ? 0.1 : 0.02));
    const stepY = Math.max(1, source.height * (event.shiftKey ? 0.1 : 0.02));
    setFocus((current) => ({
      x: clamp(current.x + (event.key === "ArrowLeft" ? -stepX : event.key === "ArrowRight" ? stepX : 0), 0, source.width - 1),
      y: clamp(current.y + (event.key === "ArrowUp" ? -stepY : event.key === "ArrowDown" ? stepY : 0), 0, source.height - 1)
    }));
    setFocusOrigin("manual");
  };

  const setFocusFromFramePoint = (point: { x: number; y: number }) => {
    const frame = frameRef.current;
    if (!frame) return;
    const bounds = frame.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    setFocus({
      x: (point.x / bounds.width) * Math.max(0, source.width - 1),
      y: (point.y / bounds.height) * Math.max(0, source.height - 1)
    });
    setFocusOrigin("manual");
    setRect(null);
    setSelectionFractions(null);
  };

  const resetAutoFocus = () => {
    setFocus(autoFocus);
    setFocusOrigin("auto");
    setRect(null);
    setSelectionFractions(null);
    setTool("focus");
  };

  const clearSelection = () => {
    setRect(null);
    setSelectionFractions(null);
  };

  const submit = () => {
    const fractions = computeFractionsFromRect(rect) ?? selectionFractions;
    onSubmit(fractions, removeBg, focus, matting, cleanupStrokes);
  };

  const progressPercent = progress ? Math.round(progress.ratio * 100) : null;
  const progressText = !progress
    ? "正在分析背景…"
    : progress.stage === "analyze"
      ? "正在识别背景类型…"
      : progress.stage === "solid-background"
        ? "背景已在本机清理"
        : progress.stage === "already-transparent"
          ? "图片已有透明背景"
          : `AI 正在抠图… ${progressPercent}%`;

  const showCropStage = step === "both" || step === "crop";
  const showMattingStage = removeBg && (step === "both" || step === "matting");
  const mattingSyncNote = mattingTarget.scope === "selection"
    ? `已联动手动选框区域（${mattingTarget.rect.width} × ${mattingTarget.rect.height} px）进行抠图预览`
    : mattingTarget.scope === "cover"
      ? `已联动蓝框取景区域（${mattingTarget.rect.width} × ${mattingTarget.rect.height} px）进行抠图预览`
      : `当前按整张原图（${mattingTarget.rect.width} × ${mattingTarget.rect.height} px）进行抠图预览`;

  return (
    <div
      className="crop-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div className="crop-modal" ref={modalRef} tabIndex={-1}>
        <div className="crop-head">
          <h3 id={titleId} title={title}>{title}</h3>
          <button type="button" className="link-button" onClick={onCancel} disabled={busy}>
            <IconClose className="link-button-icon" />
            关闭
          </button>
        </div>

        <p className="muted">点击设置主体焦点，填满裁剪时会围绕焦点智能取景；也可切换为手动框选。选框或取景变化会实时同步到下方去背景预览。</p>

        <div className="crop-toolbar-row">
          {showCropStage && (
            <div className="crop-tool-switch" role="group" aria-label="裁剪工具">
              <button
                type="button"
                aria-pressed={tool === "focus"}
                onClick={() => { setTool("focus"); clearSelection(); }}
                disabled={busy}
              >
                设置焦点
              </button>
              <button
                type="button"
                aria-pressed={tool === "selection"}
                onClick={() => setTool("selection")}
                disabled={busy}
              >
                手动框选
              </button>
            </div>
          )}

          <div className="crop-step-switch" role="group" aria-label="裁剪、抠图与擦除步骤">
            {removeBg && (
              <button type="button" aria-pressed={step === "both"} onClick={() => setStep("both")} disabled={busy}>
                联动视图
              </button>
            )}
            <button type="button" aria-pressed={step === "crop"} onClick={() => setStep("crop")} disabled={busy}>
              1. 裁剪取景
            </button>
            {removeBg && (
              <button type="button" aria-pressed={step === "matting"} onClick={() => setStep("matting")} disabled={busy}>
                2. 抠图微调
              </button>
            )}
            <button type="button" aria-pressed={step === "cleanup"} onClick={() => setStep("cleanup")} disabled={busy} data-crop-step="cleanup">
              3. 擦除水印
            </button>
          </div>
        </div>

        {showCropStage && (
          <>
            <div
              className={`crop-frame crop-frame-${tool}`}
              ref={frameRef}
              tabIndex={busy ? -1 : 0}
              role="group"
              aria-label={tool === "focus" ? "图片焦点区域，可点击或用方向键移动焦点" : "图片裁剪区域，可拖动框选主体"}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onKeyDown={handleFrameKeyDown}
            >
              <img src={previewUrl} alt={title} draggable={false} />
              {!rect && (
                <div
                  className="crop-window-preview"
                  aria-hidden="true"
                  style={{
                    left: `${(cropWindow.x / source.width) * 100}%`,
                    top: `${(cropWindow.y / source.height) * 100}%`,
                    width: `${(cropWindow.width / source.width) * 100}%`,
                    height: `${(cropWindow.height / source.height) * 100}%`
                  }}
                />
              )}
              {!rect && (
                <span
                  className="crop-focus-marker"
                  aria-hidden="true"
                  style={{
                    left: `${source.width > 1 ? (focus.x / (source.width - 1)) * 100 : 50}%`,
                    top: `${source.height > 1 ? (focus.y / (source.height - 1)) * 100 : 50}%`
                  }}
                />
              )}
              {rect && rect.w > 0 && rect.h > 0 && (
                <div
                  className="crop-selection"
                  style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                />
              )}
            </div>

            <p className="crop-focus-status" aria-live="polite">
              {rect && rect.w > 6 && rect.h > 6
                ? "当前使用手动选框；选框优先于焦点。"
                : `${focusOrigin === "auto" ? "已使用自动焦点" : "已设置手动焦点"} · ${fitMode === "cover" ? "蓝框为最终填满裁剪范围" : "完整显示模式保留整张图片"}`}
            </p>
          </>
        )}

        {showMattingStage && (
          <div className="crop-matting-wrap">
            <p className="crop-matting-sync" data-matting-sync>{mattingSyncNote}</p>
            <BackgroundMattingPanel
              source={mattingTarget.source}
              value={localMattingValue}
              disabled={busy}
              onChange={handleLocalMattingChange}
            />
          </div>
        )}

        {step === "cleanup" && (
          <div className="crop-cleanup-wrap">
            <SourceCleanupPanel
              source={source}
              strokes={cleanupStrokes}
              disabled={busy}
              onChange={setCleanupStrokes}
            />
            {cleanupStrokes.length > 0 && (
              <p className="crop-focus-status" data-cleanup-note>
                已标记 {cleanupStrokes.length} 笔擦除；生成时会先擦除，再按上面的选框 / 焦点裁剪和抠图。
              </p>
            )}
          </div>
        )}

        <div className="crop-controls">
          <label className="toggle">
            <input type="checkbox" checked={removeBg} onChange={(event) => setRemoveBg(event.target.checked)} disabled={busy} />
            <span>智能去背景（只有复杂背景才会用到 AI 模型）</span>
          </label>
          <div className="button-row">
            <button type="button" className="button secondary" onClick={resetAutoFocus} disabled={busy}>
              恢复自动焦点
            </button>
            <button type="button" className="button secondary" onClick={clearSelection} disabled={busy || (!rect && !selectionFractions)}>
              <IconTrash className="button-icon" />
              清除选框
            </button>
            <button type="button" className="button primary" onClick={submit} disabled={busy}>添加为新图纸</button>
          </div>
        </div>

      </div>

      {busy && (
        <div className="crop-busy" role="status" aria-live="polite">
          <div className="crop-busy-card">
            <span>{progressText}</span>
            {progressPercent !== null && (
              <div
                className="crop-progress"
                role="progressbar"
                aria-label="去背景进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent}
              >
                <div style={{ width: `${progressPercent}%` }} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
