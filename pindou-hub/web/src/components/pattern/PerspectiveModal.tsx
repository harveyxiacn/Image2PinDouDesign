import { useMemo, useRef, useState, type PointerEvent } from "react";
import type { PixelSource } from "@engine/types";
import { estimateRectSize, warpPerspective, type Point2D, type Quad } from "../../lib/recognize/perspective";
import { Sheet, toast } from "../ui";

type Props = {
  url: string;
  pixels: PixelSource;
  fileName?: string;
  onApply: (warpedFile: File) => void;
  onClose: () => void;
};

const LABELS = ["左上", "右上", "右下", "左下"] as const;

const DEFAULT_QUAD: [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0.06, y: 0.06 },
  { x: 0.94, y: 0.06 },
  { x: 0.94, y: 0.94 },
  { x: 0.06, y: 0.94 }
];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function lerpPt(a: Point2D, b: Point2D, t: number): Point2D {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function pixelsToPngBlob(px: PixelSource): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = px.width;
    canvas.height = px.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      reject(new Error("无法创建离屏画布"));
      return;
    }
    const imgData = new ImageData(new Uint8ClampedArray(px.data), px.width, px.height);
    ctx.putImageData(imgData, 0, 0);
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("生成拉正图片失败"));
    }, "image/png");
  });
}

export default function PerspectiveModal({ url, pixels, fileName, onApply, onClose }: Props) {
  const [pts, setPts] = useState<[Point2D, Point2D, Point2D, Point2D]>(() => DEFAULT_QUAD.map((p) => ({ ...p })) as [Point2D, Point2D, Point2D, Point2D]);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);

  const pixelQuad = useMemo<Quad>(() => {
    const maxX = Math.max(1, pixels.width - 1);
    const maxY = Math.max(1, pixels.height - 1);
    return [
      { x: pts[0].x * maxX, y: pts[0].y * maxY },
      { x: pts[1].x * maxX, y: pts[1].y * maxY },
      { x: pts[2].x * maxX, y: pts[2].y * maxY },
      { x: pts[3].x * maxX, y: pts[3].y * maxY }
    ];
  }, [pts, pixels.width, pixels.height]);

  const estSize = useMemo(() => estimateRectSize(pixelQuad), [pixelQuad]);

  // 辅助 3×3 内部参考线（帮助用户对齐图纸横竖网格）
  const guideLines = useMemo(() => {
    const [tl, tr, br, bl] = pixelQuad;
    const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const t of [1 / 3, 2 / 3]) {
      const top = lerpPt(tl, tr, t);
      const bot = lerpPt(bl, br, t);
      lines.push({ x1: top.x, y1: top.y, x2: bot.x, y2: bot.y });
      const left = lerpPt(tl, bl, t);
      const right = lerpPt(tr, br, t);
      lines.push({ x1: left.x, y1: left.y, x2: right.x, y2: right.y });
    }
    return lines;
  }, [pixelQuad]);

  const updatePointFromClient = (index: number, clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp01((clientX - rect.left) / rect.width);
    const ny = clamp01((clientY - rect.top) / rect.height);
    setPts((prev) => prev.map((p, i) => (i === index ? { x: nx, y: ny } : p)) as [Point2D, Point2D, Point2D, Point2D]);
  };

  const handleDown = (index: number) => (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setActiveIdx(index);
    updatePointFromClient(index, e.clientX, e.clientY);
  };

  const handleMove = (index: number) => (e: PointerEvent<HTMLButtonElement>) => {
    if (activeIdx !== index) return;
    e.preventDefault();
    updatePointFromClient(index, e.clientX, e.clientY);
  };

  const handleUp = (index: number) => (e: PointerEvent<HTMLButtonElement>) => {
    if (activeIdx !== index) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setActiveIdx(null);
  };

  const handleReset = () => {
    setPts(DEFAULT_QUAD.map((p) => ({ ...p })) as [Point2D, Point2D, Point2D, Point2D]);
  };

  const handleApply = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const warped = warpPerspective(pixels, pixelQuad, estSize.width, estSize.height);
      const blob = await pixelsToPngBlob(warped);
      const base = (fileName || "pattern").replace(/\.[^.]+$/, "");
      const warpedFile = new File([blob], `${base}-warped.png`, { type: "image/png" });
      onApply(warpedFile);
    } catch (err) {
      toast(err instanceof Error ? err.message : "透视拉正失败");
      setBusy(false);
    }
  };

  const polyPoints = pixelQuad.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const strokeW = Math.max(2, Math.round(Math.max(pixels.width, pixels.height) / 360));

  return (
    <Sheet
      title="透视拉正（四角矫正）"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={handleReset} disabled={busy}>重置四角</button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="btn btn-iron" onClick={() => void handleApply()} disabled={busy}>
            {busy ? "拉正中…" : "拉正并重新识别"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
          <p className="meta" style={{ margin: 0 }}>拖动 4 个角点对准图纸边框四角（支持鼠标与触屏），适合手机斜拍或梯形畸变图纸。</p>
          <span className="chip num">预计输出 {estSize.width}×{estSize.height}</span>
        </div>

        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", background: "var(--paper-sunk)", borderRadius: "var(--r-panel)", padding: 12, overflow: "hidden" }}>
          <div
            ref={stageRef}
            data-perspective-stage
            style={{
              position: "relative",
              display: "inline-block",
              maxWidth: "100%",
              lineHeight: 0,
              userSelect: "none",
              touchAction: "none"
            }}
          >
            <img
              src={url}
              alt="待透视矫正的原图"
              draggable={false}
              style={{
                display: "block",
                maxWidth: "100%",
                maxHeight: "58vh",
                width: "auto",
                height: "auto",
                pointerEvents: "none"
              }}
            />
            <svg
              viewBox={`0 0 ${pixels.width} ${pixels.height}`}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                pointerEvents: "none",
                overflow: "visible"
              }}
              aria-hidden="true"
            >
              <polygon
                points={polyPoints}
                fill="var(--iron-wash)"
                stroke="var(--iron)"
                strokeWidth={strokeW}
                strokeLinejoin="round"
              />
              {guideLines.map((l, idx) => (
                <line
                  key={idx}
                  x1={l.x1}
                  y1={l.y1}
                  x2={l.x2}
                  y2={l.y2}
                  stroke="color-mix(in srgb, var(--iron) 55%, transparent)"
                  strokeWidth={Math.max(1, strokeW * 0.6)}
                  strokeDasharray={`${strokeW * 3} ${strokeW * 2}`}
                />
              ))}
            </svg>

            {pts.map((p, i) => (
              <button
                key={LABELS[i]}
                type="button"
                aria-label={`拖动${LABELS[i]}角点`}
                data-perspective-handle={i}
                onPointerDown={handleDown(i)}
                onPointerMove={handleMove(i)}
                onPointerUp={handleUp(i)}
                onPointerCancel={handleUp(i)}
                style={{
                  position: "absolute",
                  left: `${p.x * 100}%`,
                  top: `${p.y * 100}%`,
                  transform: "translate(-50%, -50%)",
                  width: 44,
                  height: 44,
                  padding: 0,
                  border: "none",
                  background: "transparent",
                  cursor: activeIdx === i ? "grabbing" : "grab",
                  touchAction: "none",
                  display: "grid",
                  placeItems: "center",
                  zIndex: activeIdx === i ? 3 : 2
                }}
              >
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: "50%",
                    background: activeIdx === i ? "var(--iron-ink)" : "var(--iron)",
                    border: "2.5px solid var(--paper-lift)",
                    boxShadow: "0 0 0 1px var(--ink)",
                    color: "#ffffff",
                    fontSize: 11,
                    fontWeight: 700,
                    lineHeight: "19px",
                    textAlign: "center",
                    pointerEvents: "none"
                  }}
                >
                  {i + 1}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
