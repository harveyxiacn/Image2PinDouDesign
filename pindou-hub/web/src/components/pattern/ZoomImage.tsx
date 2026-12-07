import { useState, type CSSProperties } from "react";
import ZoomPan from "./ZoomPan";

/** 一张可缩放的普通图片：自动读取自然宽度，放大上限据此计算（最高能把 1 个图像像素放大到约 24 屏幕像素）。 */
export default function ZoomImage({ src, alt, label }: { src: string; alt: string; label?: string }) {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const fitStyle = size?.width && size.height
    ? { "--photo-fit-width": `${70 * size.width / size.height}vh` } as CSSProperties
    : undefined;
  return (
    <div style={fitStyle}>
      <ZoomPan label={label ?? alt} natW={size?.width} thumb={src}>
        <img src={src} alt={alt} draggable={false} onLoad={({ currentTarget: image }) => setSize({ width: image.naturalWidth, height: image.naturalHeight })} />
      </ZoomPan>
    </div>
  );
}
