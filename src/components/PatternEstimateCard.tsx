import { useMemo, useState } from "react";
import { BEADS_PER_MINUTE, estimatePattern } from "../domain/patternEstimate";
import { DEFAULT_LOSS_RATE, DEFAULT_STOCK_FLOOR } from "../domain/beadDemand";
import { countsToCsv } from "../domain/exporters";
import { MARD_PALETTE } from "../domain/palette";
import type { BeadDesign } from "../domain/types";
import "./pattern-estimate.css";

type PatternEstimateCardProps = {
  design: Pick<BeadDesign, "colorCounts" | "boardWidth" | "boardHeight">;
  owned?: Record<string, number>;
  hubLink?: boolean;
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

function CopyUsage({ counts, colors, total, hubLink }: {
  counts: BeadDesign["colorCounts"];
  colors: number;
  total: number;
  hubLink: boolean;
}) {
  const [lastCopy, setLastCopy] = useState<{ counts: typeof counts; fallback?: string }>();
  const result = lastCopy?.counts === counts ? lastCopy : undefined;

  async function copy() {
    // 只交接原始 MARD 用量，避免豆仓合并计划后再次扣库存或加损耗。
    const csv = countsToCsv(counts, MARD_PALETTE);
    try {
      await navigator.clipboard.writeText(csv);
      setLastCopy({ counts });
    } catch {
      setLastCopy({ counts, fallback: csv });
    }
  }

  return (
    <div className="pattern-copy">
      <button type="button" className="button small" onClick={copy}>{hubLink ? "复制用量到豆仓" : "复制本图用量"}</button>
      <small role="status">
        {result?.fallback ? "浏览器未能复制，请选中下方文字手动复制。" :
          result ? `已复制 ${colors} 色、${num(total)} 颗原始用量。` : "复制本图原始用量，不含损耗和库存。"}
        {hubLink && "在豆仓「添加图纸 → 手动录入」中粘贴。"}
      </small>
      {result?.fallback && (
        <textarea aria-label="图纸原始用量 CSV" readOnly rows={4} onFocus={(e) => e.currentTarget.select()} value={result.fallback} />
      )}
    </div>
  );
}

function packs(big: number, small: number) {
  return [big && `4000 × ${big}`, small && `1200 × ${small}`].filter(Boolean).join("、");
}

export function PatternEstimateCard({ design, pins, pitch, owned, hubLink = false }: PatternEstimateCardProps) {
  const estimate = useMemo(() => estimatePattern(design.colorCounts, {
    width: design.boardWidth, height: design.boardHeight, pins, pitch, owned
  }), [design.colorCounts, design.boardWidth, design.boardHeight, pins, pitch, owned]);

  if (estimate.totalBeads <= 0) return null;
  const { quote, stock, hasStock } = estimate;
  const count = quote ? quote.packs4000 + quote.smallPacksCount : 0;

  return (
    <section className="pattern-estimate" aria-labelledby="pattern-estimate-title" data-pattern-estimate>
      <div className="pattern-estimate-head">
        <strong id="pattern-estimate-title">制作预估</strong>
        <small>本图含 {DEFAULT_LOSS_RATE * 100}% 损耗，{hasStock
          ? `已扣工坊库存，每色预留 ${DEFAULT_STOCK_FLOOR} 颗。`
          : "尚未登记库存，按全量估算。"}</small>
      </div>
      <div className="pattern-estimate-tiles">
        <div className="pattern-estimate-tile">
          <span>预计实付</span>
          <b data-testid="estimate-price">¥{(quote?.deliveredCost ?? 0).toFixed(2)}</b>
          <small>{quote ? `¥${quote.yuanPerThousand.toFixed(2)} / 千颗` : "库存充足，无需购买"}</small>
        </div>
        <div className="pattern-estimate-tile">
          <span>补货包数</span>
          <b data-estimate-packs data-testid="estimate-packs">{num(count)} 包</b>
          <small>{quote ? packs(quote.packs4000, quote.smallPacksCount) : "无需补货"}</small>
        </div>
        <div className="pattern-estimate-tile">
          <span>整包多出</span>
          <b data-estimate-overage data-testid="estimate-overage">{num(quote?.surplusBeads ?? 0)} 颗</b>
          <small>共购 {num(quote?.totalBeads ?? 0)} 颗</small>
        </div>
        <div className="pattern-estimate-tile">
          <span>预计工时</span>
          <b data-estimate-minutes data-testid="estimate-minutes">{formatBuildMinutes(estimate.minutes)}</b>
          <small>{num(estimate.boards)} 块板 · 约 {BEADS_PER_MINUTE[pitch]} 颗/分钟</small>
        </div>
      </div>
      {quote && (
        <details className="pattern-quote">
          <summary>补货明细 · {quote.items.length} 色{quote.packs4000 > 0 && ` · ${quote.tierLabel}`}</summary>
          <table>
            <thead>
              <tr><th>色号</th><th>现有</th><th>需补</th><th>规格 × 包数</th></tr>
            </thead>
            <tbody>
              {quote.items.map((item) => (
                <tr key={item.code}>
                  <th scope="row">{item.code}</th>
                  <td>{hasStock ? num(stock[item.code]) : "—"}</td>
                  <td>{num(item.requiredNeed)}</td>
                  <td>{packs(item.packs4000, item.packsSmall)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <small>4000 颗限 A–M 色系，按总包数凑档，同色可多包。{estimate.narrowed && "用量较大，仅比较了部分档位。"}</small>
        </details>
      )}
      {quote && <p className="pattern-estimate-note">
        {estimate.allSmallCost > quote.deliveredCost
          ? `按默认报价，比全买 1200 颗装省 ¥${(estimate.allSmallCost - quote.deliveredCost).toFixed(2)}。`
          : "按默认报价估算，仅计算本图补货。"}
        {hubLink && "豆仓会结合全部计划、在途和历史消耗，判断多买的豆子能否用完。"}
      </p>}
      <CopyUsage counts={design.colorCounts} colors={estimate.colors} total={estimate.totalBeads} hubLink={hubLink} />
    </section>
  );
}
