// 库存走势小图：阶梯线（库存只在有记录时才变），纵轴不从 0 开始，图下直接写出最低 / 最高数值。
import { fmt } from "../ui";
import type { StockPoint } from "../../lib/colorStats";

const W = 300, H = 56, PAD = 6;
const md = (ms: number) => { const d = new Date(ms); return `${d.getMonth() + 1}月${d.getDate()}日`; };

export function Sparkline({ points, min, max, label }: { points: StockPoint[]; min: number; max: number; label: string }) {
  const t0 = points[0].at, t1 = points[points.length - 1].at;
  const x = (at: number) => PAD + (t1 === t0 ? 0.5 : (at - t0) / (t1 - t0)) * (W - 2 * PAD);
  const y = (q: number) => (max === min ? H / 2 : PAD + (1 - (q - min) / (max - min)) * (H - 2 * PAD));
  let d = `M${x(points[0].at).toFixed(1)} ${y(points[0].qty).toFixed(1)}`;
  for (let i = 1; i < points.length; i++) d += ` H${x(points[i].at).toFixed(1)} V${y(points[i].qty).toFixed(1)}`;
  const last = points[points.length - 1];
  return (
    <figure className="sk-spark" data-stock-spark>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="none">
        <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="meta num">
        <span>{md(t0)}</span>
        <span>最低 {fmt(min)} · 最高 {fmt(max)} 颗（纵轴不从 0 起）</span>
        <span>{md(t1)}：{fmt(last.qty)}</span>
      </figcaption>
    </figure>
  );
}
