import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { applyCleanupStrokes, type CleanupPoint, type CleanupStroke } from "../domain/sourceCleanup";
import type { PixelSource } from "../domain/types";
import "./source-cleanup.css";

type SourceCleanupPanelProps = {
  source: PixelSource;
  strokes: CleanupStroke[];
  disabled: boolean;
  onChange: (strokes: CleanupStroke[]) => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function defaultRadius(source: PixelSource): number {
  return Math.max(8, Math.round(Math.min(source.width, source.height) / 32));
}

/** 原图擦除面板：涂抹去水印 / 文字 / 杂物，松手后用四周颜色补齐。 */
export function SourceCleanupPanel({ source, strokes, disabled, onChange }: SourceCleanupPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [radius, setRadius] = useState(() => defaultRadius(source));
  const [view, setView] = useState<"after" | "before">("after");
  const [current, setCurrent] = useState<CleanupPoint[] | null>(null);
  const currentRef = useRef<CleanupPoint[] | null>(null);
  const drawing = useRef(false);

  const preview = useMemo(() => applyCleanupStrokes(source, strokes), [source, strokes]);
  const shown = view === "before" ? source : preview;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      canvas.width = shown.width;
      canvas.height = shown.height;
      const context = canvas.getContext("2d");
      if (!context) return;
      const image = context.createImageData(shown.width, shown.height);
      image.data.set(shown.data);
      context.putImageData(image, 0, 0);
    } catch {
      // 无 Canvas 环境（如测试）：忽略预览绘制。
    }
  }, [shown]);

  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): CleanupPoint | null => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    return {
      x: clamp(((event.clientX - bounds.left) / bounds.width) * source.width, 0, source.width),
      y: clamp(((event.clientY - bounds.top) / bounds.height) * source.height, 0, source.height)
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const point = pointFromEvent(event);
    if (!point) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drawing.current = true;
    setView("after");
    currentRef.current = [point];
    setCurrent([point]);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const point = pointFromEvent(event);
    if (!point) return;
    const existing = currentRef.current;
    if (!existing) {
      currentRef.current = [point];
      setCurrent([point]);
      return;
    }
    const last = existing[existing.length - 1];
    // 抽稀：移动不足 1.5 像素不加点，减少轨迹数量。
    if (Math.hypot(point.x - last.x, point.y - last.y) < 1.5) return;
    const next = [...existing, point];
    currentRef.current = next;
    setCurrent(next);
  };

  const finishStroke = () => {
    if (!drawing.current) return;
    drawing.current = false;
    const points = currentRef.current;
    currentRef.current = null;
    setCurrent(null);
    if (points && points.length > 0) onChange([...strokes, { points, radius }]);
  };

  const undo = () => {
    if (strokes.length === 0) return;
    onChange(strokes.slice(0, -1));
  };

  const reset = () => {
    if (strokes.length === 0) return;
    onChange([]);
  };

  const overlayStrokes = current ? [...strokes, { points: current, radius }] : strokes;

  return (
    <section className="source-cleanup" aria-label="擦除水印与杂物" data-cleanup-panel>
      <p className="source-cleanup-line" role="status" aria-live="polite">
        {strokes.length === 0
          ? "在图上按住拖动，涂掉水印、文字或不要的杂物；松手后自动用周围颜色补齐。"
          : `已擦除 ${strokes.length} 笔，生成图纸时生效；可逐笔撤销。`}
      </p>

      <div className="source-cleanup-stage">
        <canvas
          ref={canvasRef}
          className="source-cleanup-canvas"
          data-cleanup-canvas
          role="img"
          aria-label={view === "before" ? "原图预览" : "擦除后的原图预览"}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onPointerLeave={() => { if (drawing.current) finishStroke(); }}
        />
        {view === "after" && overlayStrokes.length > 0 && (
          <svg
            className="source-cleanup-overlay"
            viewBox={`0 0 ${source.width} ${source.height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {overlayStrokes.map((stroke, index) => (
              <polyline
                key={index}
                points={stroke.points.map((point) => `${point.x},${point.y}`).join(" ")}
                fill="none"
                stroke={index === overlayStrokes.length - 1 && current ? "#ee6c4d" : "#3d5a80"}
                strokeOpacity={current && index === overlayStrokes.length - 1 ? 0.5 : 0.18}
                strokeWidth={stroke.radius * 2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </svg>
        )}
      </div>

      <div className="source-cleanup-row">
        <label className="source-cleanup-brush">
          <span>画笔粗细</span>
          <input
            type="range"
            min={4}
            max={Math.max(32, Math.round(Math.min(source.width, source.height) / 4))}
            value={radius}
            disabled={disabled}
            onChange={(event) => setRadius(Number(event.target.value))}
            data-cleanup-radius
          />
          <b>{radius}px</b>
        </label>
        <div className="source-cleanup-seg" role="group" aria-label="前后对比">
          <button type="button" aria-pressed={view === "before"} onClick={() => setView("before")} disabled={disabled}>原图</button>
          <button type="button" aria-pressed={view === "after"} onClick={() => setView("after")} disabled={disabled}>擦除后</button>
        </div>
      </div>

      <div className="source-cleanup-row">
        <button type="button" className="button secondary" onClick={undo} disabled={disabled || strokes.length === 0} data-cleanup-undo>
          撤销上一笔
        </button>
        <button type="button" className="button secondary" onClick={reset} disabled={disabled || strokes.length === 0} data-cleanup-reset>
          全部还原
        </button>
      </div>
      <p className="source-cleanup-hint">只修改这次生成的副本，不会动原图；适合压在纯色或较平滑背景上的水印，复杂纹理会被补齐得比较平滑。</p>
    </section>
  );
}
