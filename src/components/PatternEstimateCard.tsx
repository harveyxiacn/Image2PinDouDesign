import { useMemo } from "react";
import { BEADS_PER_MINUTE, estimatePattern, PACK_SIZES } from "../domain/patternEstimate";
import type { BeadDesign } from "../domain/types";
import "./pattern-estimate.css";

type PatternEstimateCardProps = {
  design: Pick<BeadDesign, "colorCounts" | "boardWidth" | "boardHeight">;
  pins: number;
  pitch: 2.6 | 5;
};

function num(value: number): string {
  return value.toLocaleString("zh-CN");
}

export function formatBuildMinutes(minutes: number): string {
  if (minutes <= 0) return "—";
  if (minutes < 1) return "不到 1 分钟";
  const total = Math.round(minutes);
  if (total < 60) return `${total} 分钟`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
}

/** 用豆统计旁边的制作预估：工时、整包购买量、预计多买与板数。只做估算，不写回图纸。 */
export function PatternEstimateCard({ design, pins, pitch }: PatternEstimateCardProps) {
  const estimate = useMemo(() => estimatePattern(design.colorCounts, {
    width: design.boardWidth,
    height: design.boardHeight,
    pins,
    pitch
  }), [design.colorCounts, design.boardWidth, design.boardHeight, pins, pitch]);

  if (estimate.totalBeads <= 0) return null;

  const packParts = PACK_SIZES
    .filter((size) => estimate.byPack[size] > 0)
    .map((size) => `${size} × ${estimate.byPack[size]}`)
    .join("、");
  const overagePercent = estimate.totalBought > 0 ? (estimate.overage / estimate.totalBought) * 100 : 0;

  return (
    <section className="pattern-estimate" aria-labelledby="pattern-estimate-title" data-pattern-estimate>
      <div className="pattern-estimate-head">
        <strong id="pattern-estimate-title">制作预估</strong>
        <small>按常见包装和拼装速度估算，实际以卖家包装与你自己的手速为准。</small>
      </div>
      <div className="pattern-estimate-tiles">
        <div className="pattern-estimate-tile">
          <span>预计工时</span>
          <b data-estimate-minutes data-testid="estimate-minutes">{formatBuildMinutes(estimate.minutes)}</b>
          <small>{pitch === 5 ? "5 mm 豆" : "2.6 mm 豆"} · 约 {BEADS_PER_MINUTE[pitch]} 颗/分钟</small>
        </div>
        <div className="pattern-estimate-tile">
          <span>按整包买</span>
          <b data-estimate-packs data-testid="estimate-packs">{num(estimate.totalPacks)} 包</b>
          <small>{num(estimate.totalBought)} 颗{packParts ? ` · ${packParts}` : ""}</small>
        </div>
        <div className="pattern-estimate-tile">
          <span>预计多出</span>
          <b data-estimate-overage data-testid="estimate-overage">{num(estimate.overage)} 颗</b>
          <small>{estimate.totalBought > 0 ? `占购买量 ${overagePercent.toFixed(1)}%` : "无需购买"}</small>
        </div>
        <div className="pattern-estimate-tile">
          <span>分板</span>
          <b>{num(estimate.boards)} 块</b>
          <small>{design.boardWidth} × {design.boardHeight} 格 · {estimate.colors} 色</small>
        </div>
      </div>
      <p className="pattern-estimate-note">
        工时含换色和摆板准备，不含熨烫与返工；包装按 500 / 1200 / 4000 颗自动凑整、未扣除现有库存，优先少浪费。
      </p>
    </section>
  );
}
