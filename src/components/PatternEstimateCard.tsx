import { useMemo, useState } from "react";
import { BEADS_PER_MINUTE, estimatePattern } from "../domain/patternEstimate";
import { DEFAULT_LOSS_RATE, DEFAULT_STOCK_FLOOR } from "../domain/beadDemand";
import { countsToCsv } from "../domain/exporters";
import { customerServiceRowsFromBundle, formatCustomerServiceText } from "../domain/customerService";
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

type Estimate = ReturnType<typeof estimatePattern>;

function QuoteTools({ counts, estimate, hubLink, combined = false }: {
  counts: BeadDesign["colorCounts"];
  estimate: Estimate;
  hubLink: boolean;
  combined?: boolean;
}) {
  const { quote, stock, hasStock, colors, totalBeads } = estimate;
  const order = useMemo(() => quote && formatCustomerServiceText(customerServiceRowsFromBundle(quote)), [quote]);
  const [lastCopy, setLastCopy] = useState<{ estimate: Estimate; kind: "order" | "usage"; fallback?: string }>();
  const result = lastCopy?.estimate === estimate ? lastCopy : undefined;
  const usageLabel = combined ? "复制合并用量" : hubLink ? "复制用量到豆仓" : "复制本图用量";

  async function copy(kind: "order" | "usage") {
    // 图纸交接只用原始 MARD 用量，客服下单必须用整单优化后的实际包装。
    const text = kind === "order" ? order?.text : countsToCsv(counts, MARD_PALETTE);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setLastCopy({ estimate, kind });
    } catch {
      setLastCopy({ estimate, kind, fallback: text });
    }
  }

  return (
    <>
      {quote && order && (
        <details className="pattern-quote">
          <summary>补货明细 · {order.totalColors} 色{quote.packs4000 > 0 && ` · ${quote.tierLabel}`}</summary>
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
          <p className="pattern-order-preview"><b>客服下单文案</b>{order.text}</p>
        </details>
      )}
      {quote && <p className="pattern-estimate-note">
        {estimate.allSmallCost > quote.deliveredCost
          ? `按默认报价，比全买 1200 颗装省 ¥${(estimate.allSmallCost - quote.deliveredCost).toFixed(2)}。`
          : "按默认报价估算，未计在途订单。"}
        {hubLink && "豆仓会结合全部计划、在途和历史消耗，判断多买的豆子能否用完。"}
      </p>}
      <div className="pattern-copy">
        <div className="pattern-copy-actions">
          <button type="button" className="button small" onClick={() => copy("usage")}>{usageLabel}</button>
          {order && <button type="button" className="button small primary" onClick={() => copy("order")}>
            {combined ? "复制合单文案" : "复制客服下单文案"}
          </button>}
        </div>
        <small role="status">
          {result?.fallback ? "浏览器未能复制，请选中下方文字手动复制。" :
            result?.kind === "order" && order ? `已复制 ${order.totalColors} 色、${order.totalPacks} 包，可直接发给客服。` :
            result ? `已复制 ${colors} 色、${num(totalBeads)} 颗原始用量。` :
            order ? "复制用量保留图纸原数。发给客服的文案只列需买的色号和包数。" : "复制的原始用量不含损耗，未扣库存。"}
          {hubLink && result?.kind !== "order" && "在豆仓「添加图纸 → 手动录入」中粘贴用量。"}
        </small>
        {result?.fallback && (
          <textarea aria-label={result.kind === "order" ? "客服下单文案" : "图纸原始用量 CSV"} readOnly rows={4} onFocus={(e) => e.currentTarget.select()} value={result.fallback} />
        )}
      </div>
    </>
  );
}

function packs(big: number, small: number) {
  return [big && `4000 × ${big}`, small && `1200 × ${small}`].filter(Boolean).join("、");
}

/** 项目汇总直接取筛选后的原始总量。多张图共用一份库存和一条逐色安全底线。 */
export function ProjectEstimate({ counts, owned, designCount, scope, hubLink = false }: {
  counts: BeadDesign["colorCounts"];
  owned: Record<string, number>;
  designCount: number;
  scope: string;
  hubLink?: boolean;
}) {
  const estimate = useMemo(() => estimatePattern(counts, { owned }), [counts, owned]);
  if (!estimate.totalBeads) return null;
  const { quote, hasStock } = estimate;
  return (
    <section className="pattern-estimate project-estimate" aria-label="项目补货预算">
      <div className="pattern-estimate-head">
        <strong>{scope} · {designCount} 张{designCount > 1 ? "合并补货" : "补货"}</strong>
        <small>同色先合并，再加 {DEFAULT_LOSS_RATE * 100}% 损耗。{hasStock
          ? `库存只扣一次，每色留 ${DEFAULT_STOCK_FLOOR} 颗。`
          : "尚未登记库存，按全量估算。"}</small>
      </div>
      {quote ? (
        <div className="project-quote-line">
          <strong>¥{quote.deliveredCost.toFixed(2)}</strong>
          <span>¥{quote.yuanPerThousand.toFixed(2)} / 千颗</span>
          <span>{packs(quote.packs4000, quote.smallPacksCount)}</span>
          <span>整包多出 {num(quote.surplusBeads)} 颗</span>
        </div>
      ) : <strong>库存充足，无需补货</strong>}
      <QuoteTools counts={counts} estimate={estimate} combined hubLink={hubLink} />
    </section>
  );
}

export function PatternEstimateCard({ design, pins, pitch, owned, hubLink = false }: PatternEstimateCardProps) {
  const estimate = useMemo(() => estimatePattern(design.colorCounts, {
    width: design.boardWidth, height: design.boardHeight, pins, pitch, owned
  }), [design.colorCounts, design.boardWidth, design.boardHeight, pins, pitch, owned]);

  if (estimate.totalBeads <= 0) return null;
  const { quote, hasStock } = estimate;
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
      <QuoteTools counts={design.colorCounts} estimate={estimate} hubLink={hubLink} />
    </section>
  );
}
