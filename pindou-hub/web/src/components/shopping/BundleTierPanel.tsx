import type { ReactNode } from "react";
import { Bead, fmt } from "../ui";
import { formatMoney } from "../../lib/purchase";
import { compareCodes } from "../../lib/inventory";
import type { BundleOptimizeResult, BundleTierOption } from "../../lib/bundleOptimizer";

function smallPackSummary(option: BundleTierOption) {
  const counts = new Map<number, number>();
  for (const item of option.items) {
    const lines = item.smallLines ?? [{ beads: item.smallBeadsPerPack, n: item.packsSmall }];
    for (const line of lines) {
      if (line.n > 0) counts.set(line.beads, (counts.get(line.beads) ?? 0) + line.n);
    }
  }
  return [...counts].sort(([a], [b]) => b - a);
}

/**
 * 4000 颗阶梯套餐 · 最优性价比凑档建议面板。
 * 透明展示“全买 1200 颗 / 最省现金档 / 9色 / 14色 / 19色”等帕累托档位对比，
 * 并列出升级为 4000 颗或由高消耗色号提前囤货凑档的明细，支持一键切换。
 */
export function BundleTierPanel({
  result,
  selectedPacks,
  onSelect,
  horizon,
  onHorizonChange,
  consumptionBasis,
  hasFixedRows = false,
  extraActions
}: {
  result: BundleOptimizeResult;
  /** null 表示按逐色单独取整，不套用跨色凑档 */
  selectedPacks: number | null;
  onSelect: (packs4000: number | null) => void;
  horizon: 1 | 2 | 3;
  onHorizonChange: (h: 1 | 2 | 3) => void;
  consumptionBasis: string;
  hasFixedRows?: boolean;
  /** 可选附加操作区（例如在采购方案页提供“应用该档 / 复制文本”） */
  extraActions?: (active: BundleTierOption) => ReactNode;
}) {
  if (!result.enabled || !result.options.length) return null;

  // 挑出最具决策价值的展示档位：0、cheapest、recommended、以及 3/9/14/19 等主档（避免大单展示 20 个卡片）
  const keySet = new Set<number>([0, 3, 9, 14, 19]);
  if (result.cheapest) keySet.add(result.cheapest.packs4000);
  if (result.recommended) keySet.add(result.recommended.packs4000);
  if (selectedPacks !== null) keySet.add(selectedPacks);
  const shownOptions: BundleTierOption[] =
    result.options.length <= 7
      ? result.options
      : result.options.filter((o) => keySet.has(o.packs4000) || o.packs4000 === result.options[result.options.length - 1].packs4000);

  const active = selectedPacks !== null ? result.options.find((o) => o.packs4000 === selectedPacks) ?? null : null;
  const upgraded = active ? active.items.filter((it) => it.role === "upgraded") : [];
  const stockup = active ? active.items.filter((it) => it.role === "stockup") : [];
  const surplusRows = active?.items.filter((it) => it.beads > it.requiredNeed)
    .sort((a, b) => b.extraUsefulBeads - a.extraUsefulBeads || compareCodes(a.code, b.code)) ?? [];

  return (
    <section className="panel panel-pad shop-bundle" aria-label="补充包采购建议" data-bundle-panel>
      <div className="shop-bundle-head">
        <div className="stack" style={{ gap: 2, minWidth: 0 }}>
          <div className="row" style={{ gap: 8 }}>
            <h3>补充包采购建议</h3>
            <span className="chip chip-leaf">{result.bigBeads} 颗阶梯价</span>
            {result.thinRates ? <span className="chip">消耗记录较少 · 供手动对比</span> : null}
          </div>
          {hasFixedRows ? <p className="meta">以下比较自动搭配的色号。指定包装的色号已计入页首清单合计。</p> : null}
          <p className="meta">{result.reason}</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <div className="seg" role="group" aria-label="高消耗囤货评估周期">
            {([1, 2, 3] as const).map((h) => (
              <button key={h} type="button" aria-pressed={horizon === h} onClick={() => onHorizonChange(h)}>
                {h} 个月
              </button>
            ))}
          </div>
          {selectedPacks !== null ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onSelect(null)}>
              改回逐色单买
            </button>
          ) : result.recommended ? (
            <button type="button" className="btn btn-sm" onClick={() => onSelect(result.recommended!.packs4000)}>
              采用推荐档
            </button>
          ) : null}
        </div>
      </div>

      {result.snapHint ? <p className="meta shop-bundle-hint">{result.snapHint}；同一色号买多包也按包数计入套餐色数。</p> : null}
      {result.narrowed ? <p className="meta shop-bundle-hint">当前整单需购包数极大，阶梯搜索已按上限截断，结果仅供参考。</p> : null}
      {result.unfulfilled?.length ? (
        <p className="meta shop-bundle-hint">
          当前卖家没有可用包规格的色号（未计入以上套餐）：{result.unfulfilled.slice(0, 8).join("、")}{result.unfulfilled.length > 8 ? " 等" : ""}。
        </p>
      ) : null}

      <div className="shop-tier-grid" role="radiogroup" aria-label="选择大包数量">
        {shownOptions.map((opt) => {
          const picked = selectedPacks === opt.packs4000;
          const smallPacks = smallPackSummary(opt);
          return (
            <button
              key={opt.packs4000}
              type="button"
              role="radio"
              aria-checked={picked}
              className={`shop-tier-card pressable${picked ? " is-picked" : ""}${opt.isRecommended ? " is-rec" : ""}`}
              onClick={() => onSelect(opt.packs4000)}
              data-tier-packs={opt.packs4000}
              data-tier-rec={opt.isRecommended || undefined}
            >
              <div className="shop-tier-top">
                <b>{opt.packs4000 > 0 ? `${opt.packs4000} 包 · ${opt.tierLabel}` : smallPacks.length === 1 ? `全买 ${smallPacks[0][0]} 颗` : "全买小包"}</b>
                <span className="shop-tier-badges">
                  {opt.isRecommended ? <span className="chip chip-leaf">推荐</span> : null}
                  {opt.isCheapest ? <span className="chip">最省钱</span> : null}
                </span>
              </div>
              <div className="shop-tier-price num">
                <b>{formatMoney(opt.deliveredCost)}</b>
                <span className="meta">¥{opt.yuanPerThousand.toFixed(2)}/千颗{opt.shipping > 0 ? `（含运费 ¥${opt.shipping.toFixed(2)}）` : ""}</span>
              </div>
              <div className="meta num">
                {opt.packs4000 > 0 ? `${result.bigBeads}×${opt.packs4000}（¥${opt.cost4000.toFixed(2)}）` : ""}
                {opt.packs4000 > 0 && opt.smallPacksCount > 0 ? " + " : ""}
                {opt.smallPacksCount > 0 ? `${smallPacks.map(([size, count]) => `${size}×${count}`).join(" + ")}（¥${opt.smallPacksCost.toFixed(2)}）` : ""}
                {" · "}共 {fmt(opt.totalBeads)} 颗
              </div>
              <div className="meta num shop-tier-delta">
                {opt.isCheapest ? (
                  "到手最低基线"
                ) : (
                  <>
                    比最低总价多 {formatMoney(opt.extraCostVsCheapest)}
                  </>
                )}
              </div>
              <div className="meta num" data-tier-surplus>
                整包多买 {fmt(opt.surplusBeads)} 颗
                {opt.surplusBeads > 0 && (result.thinRates ? " · 消耗待估" : ` · 预计 ${result.horizonMonths} 个月可用掉 ${fmt(opt.usefulSurplusBeads)} 颗`)}
              </div>
            </button>
          );
        })}
      </div>

      {active && (active.packs4000 > 0 || surplusRows.length > 0 || extraActions) ? (
        <div className="shop-bundle-detail">
          {active.packs4000 > 0 ? (
            <p className="meta">
              当前按 <b>{active.tierLabel}</b> 计价，{result.bigBeads} 颗装平均 {formatMoney(active.avgPack4000Price)}/包。
            </p>
          ) : null}
          {surplusRows.length > 0 ? (
            <details className="shop-surplus-detail" data-surplus-detail>
              <summary>查看 {surplusRows.length} 个色号的多买余量</summary>
              <p className="meta">{consumptionBasis}。{result.thinRates ? "暂时只列出多买的颗数。" : `估算未来 ${result.horizonMonths} 个月用量时，先扣除各色已有的余量。能用掉的部分按 ${result.smallBeads} 颗包的单价折算，与多花的钱比较。`}</p>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>色号</th><th className="r">本次多买</th><th className="r">{result.horizonMonths} 个月预计用掉</th></tr></thead>
                  <tbody>{surplusRows.map((it) => (
                    <tr key={it.code}><td className="code">{it.code}</td><td className="r num">{fmt(it.beads - it.requiredNeed)} 颗</td>
                      <td className="r num">{result.thinRates || it.monthlyUse <= 0 ? "记录不足" : `${fmt(it.extraUsefulBeads)} 颗`}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </details>
          ) : null}
          {upgraded.length ? (
            <div className="shop-bundle-chips">
              <span className="meta">升级为 {result.bigBeads} 颗凑档（{upgraded.length} 色）：</span>
              {upgraded.map((it) => (
                <span className="shop-chip" key={it.code}>
                  <Bead code={it.code} size={15} />
                  <span className="code">{it.code}</span>
                  <span>×{it.packs4000}</span>
                </span>
              ))}
            </div>
          ) : null}
          {stockup.length ? (
            <div className="shop-bundle-chips">
              <span className="meta">高消耗色提前补 {result.bigBeads} 颗装（{stockup.length} 色）：</span>
              {stockup.map((it) => (
                <span className="shop-chip" key={it.code}>
                  <Bead code={it.code} size={15} />
                  <span className="code">{it.code}</span>
                  <span>×{it.packs4000}</span>
                </span>
              ))}
            </div>
          ) : null}
          {extraActions ? <div className="row">{extraActions(active)}</div> : null}
        </div>
      ) : null}
    </section>
  );
}
