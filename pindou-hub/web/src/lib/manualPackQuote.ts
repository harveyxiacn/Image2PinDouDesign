// 手动实际下单报价：严格按“恰好 P 包”算 4000 阶梯价，不使用“至少 P 包”的自动凑档价。
import { formatTierBreakdown, normalizeTiers, shippingFor, type Seller, type TierBreakdownItem } from "./sellers";

export type ManualPackQuoteInput = { seller: Seller; packs4000: number; packs1200: number };
export type Exact4000Quote = { packs4000: number; cost4000: number; tierBreakdown: TierBreakdownItem[]; tierLabel: string };
export type ManualPackQuote = {
  available: boolean; packs4000: number; packs1200: number; cost1200: number; isExact4000Order: boolean;
  cost4000?: number; tierBreakdown?: TierBreakdownItem[]; tierLabel?: string;
  goodsCost?: number; shipping?: number; deliveredCost?: number;
  nextOrderable4000?: Exact4000Quote & { additionalPacks: number; goodsCost: number; shipping: number; deliveredCost: number };
  /** 当前阶梯的可选套餐规格，如 [3, 9, 14, 19]，供无效包数提示。 */
  available4000PackCounts: number[];
  message?: string;
};

const fen = (value: number) => Math.round(value * 100 + 1e-9);
const yuan = (value: number) => Math.round(value * 100) / 100;
const valid = (value: number) => Number.isSafeInteger(value) && value >= 0;

function exactQuotes(raw: unknown, stackable: boolean | undefined) {
  const tiers = normalizeTiers(raw).map((tier) => ({ ...tier, cost: fen(tier.price) }));
  if (!tiers.length) return undefined;
  const breakdown = (counts: number[]) => {
    const result = tiers
      .map((tier, i) => ({ packs: tier.packs, price: tier.price, count: counts[i] }))
      .filter((tier) => tier.count > 0)
      .sort((a, b) => b.packs - a.packs);
    return { tierBreakdown: result, tierLabel: formatTierBreakdown(result) };
  };
  if (stackable === false) {
    const quote = (packs: number): Exact4000Quote | undefined => {
      if (packs === 0) return { packs4000: 0, cost4000: 0, tierBreakdown: [], tierLabel: "" };
      const i = tiers.findIndex((tier) => tier.packs === packs);
      if (i < 0) return undefined;
      const out = breakdown(tiers.map((_, index) => Number(index === i)));
      return { packs4000: packs, cost4000: tiers[i].price, ...out };
    };
    const next = (packs: number) => {
      const tier = tiers.find((item) => item.packs > packs);
      return tier ? quote(tier.packs) : undefined;
    };
    return { quote, next };
  }

  // B 是最低单位价（并列取更大包数）基础档。任意最优解可化简为至多 B-1 个非基础套餐：
  // B 个非基础套餐的前缀和模 B 必有重复，重复段可换成同包数的基础档且不更贵。
  const baseIndex = tiers.reduce((best, tier, i) => {
    const current = tiers[best];
    const tierHasLowerUnitPrice = tier.cost * current.packs < current.cost * tier.packs;
    const sameUnitPrice = tier.cost * current.packs === current.cost * tier.packs;
    return tierHasLowerUnitPrice || (sameUnitPrice && tier.packs > current.packs) ? i : best;
  }, 0);
  const B = tiers[baseIndex].packs;
  const M = Math.max(...tiers.filter((_, i) => i !== baseIndex).map((tier) => tier.packs), 0);
  const limit = M * (B - 1) + B;
  const dp = new Array<number>(limit + 1).fill(Infinity);
  const pick = new Array<number>(limit + 1).fill(-1);
  dp[0] = 0;
  for (let p = 1; p <= limit; p++) {
    for (let i = 0; i < tiers.length; i++) {
      const tier = tiers[i];
      if (p < tier.packs || !Number.isFinite(dp[p - tier.packs])) continue;
      const candidate = dp[p - tier.packs] + tier.cost;
      if (candidate < dp[p]) {
        dp[p] = candidate;
        pick[p] = i;
      }
    }
  }
  const quote = (packs: number): Exact4000Quote | undefined => {
    if (!valid(packs)) return undefined;
    if (!packs) return { packs4000: 0, cost4000: 0, tierBreakdown: [], tierLabel: "" };
    // 订单很大时先剥离基础档，余量落在有限 DP 区间；不会随手填包数扩大状态空间。
    const baseCount = packs > limit ? Math.floor((packs - limit + B - 1) / B) : 0;
    let rest = packs - baseCount * B;
    if (!Number.isFinite(dp[rest])) return undefined;
    const counts = new Array<number>(tiers.length).fill(0);
    counts[baseIndex] = baseCount;
    while (rest) {
      const i = pick[rest];
      if (i < 0) return undefined;
      counts[i]++;
      rest -= tiers[i].packs;
    }
    const out = breakdown(counts);
    return { packs4000: packs, cost4000: yuan(counts.reduce((sum, count, i) => sum + count * tiers[i].cost, 0) / 100), ...out };
  };
  const minTier = Math.min(...tiers.map((tier) => tier.packs));
  const next = (packs: number) => {
    for (let offset = 1; offset <= minTier; offset++) {
      const result = quote(packs + offset);
      if (result) return result;
    }
    return undefined;
  };
  return { quote, next };
}

/** 给用户实际填写的 1200 / 4000 包数核价；无效 4000 包数只给下一可下单档的独立报价。 */
export function quoteManualPacks({ seller, packs4000, packs1200 }: ManualPackQuoteInput): ManualPackQuote {
  const tierPack = seller.packs.find((pack) => pack.beads === 4000 && normalizeTiers(pack.tiers).length);
  const smallPack = seller.packs.find((pack) => pack.beads === 1200 && !normalizeTiers(pack.tiers).length);
  const available4000PackCounts = normalizeTiers(tierPack?.tiers).map((tier) => tier.packs);
  const cost1200 = smallPack && valid(packs1200) ? yuan(packs1200 * smallPack.price) : 0;
  const base: ManualPackQuote = {
    available: !!tierPack && !!smallPack && valid(packs4000) && valid(packs1200),
    packs4000,
    packs1200,
    cost1200,
    isExact4000Order: false,
    available4000PackCounts
  };
  if (!valid(packs4000) || !valid(packs1200)) return { ...base, message: "1200 颗和 4000 颗包数都必须是非负整数。" };
  if (!tierPack || !smallPack) return { ...base, message: "当前卖家缺少可核价的 1200 颗或 4000 颗阶梯包装。" };
  const solver = exactQuotes(tierPack.tiers, tierPack.stackable);
  if (!solver) return { ...base, message: "当前 4000 颗阶梯套餐无有效档位。" };
  const exact = solver.quote(packs4000);
  const totals = (q: Exact4000Quote) => {
    const goodsCost = yuan(q.cost4000 + cost1200);
    const shipping = shippingFor(seller, goodsCost);
    return { goodsCost, shipping, deliveredCost: yuan(goodsCost + shipping) };
  };
  if (exact) {
    return {
      ...base,
      isExact4000Order: true,
      cost4000: exact.cost4000,
      tierBreakdown: exact.tierBreakdown,
      tierLabel: exact.tierLabel,
      ...totals(exact)
    };
  }
  const next = solver.next(packs4000);
  if (!next) return { ...base, message: `无法将 ${packs4000} 包 4000 颗装按当前套餐精确组合下单。` };
  return {
    ...base,
    nextOrderable4000: { ...next, additionalPacks: next.packs4000 - packs4000, ...totals(next) },
    message: `无法恰好凑出 ${packs4000} 包 4000 颗装；还差 ${next.packs4000 - packs4000} 包可按 ${next.tierLabel} 下单。`
  };
}
