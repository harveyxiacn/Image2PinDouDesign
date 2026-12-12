// 跨色精确 DP 阶梯套餐优化器（纯函数，不碰存储）。
// 针对 4000 颗按整单总包数计价的阶梯套餐（3色 ¥11.88 / 9色 ¥28.98 / 14色 ¥41.33 / 19色 ¥54.15，同色多包算多色）
// + 1200 颗单色补充包（¥1.26/包），求各合法档位下的精确跨色最优分配，并按预计 H 个月内可消化价值给出最优性价比推荐。
import { compareCodes } from "./beadDemand";
import {
  formatTierBreakdown,
  isAM,
  resolveTierPricing,
  shippingFor,
  type Seller,
  type SellerPack,
  type TierBreakdownItem
} from "./refillPricing";

export const DEFAULT_VALUE_HORIZON_MONTHS = 3;

export type BundleColorInput = {
  code: string;
  /** 必买需求（已含损耗，已扣库存与在途；若启用 200 颗底线则已含底线保护）。0 表示可选高消耗囤货色 */
  requiredNeed: number;
  /** 拼完当前计划图纸后的预计库存（可为负） */
  afterPlan: number;
  /** 月均消耗（颗/月）；无速度数据时传 0 */
  monthlyUse: number;
  /** 累计历史消耗颗数（用于无速度时的次级优先级排序） */
  consumedTotal?: number;
  /** 是否被判定为“消耗特别快” */
  isFast?: boolean;
  /** 无必买需求但因消耗快而允许纳入凑档囤货 */
  isOptionalStockup?: boolean;
};

export type BundleItemRole = "required" | "upgraded" | "stockup";

export type BundleSmallLine = { id: string; beads: number; price: number; n: number };

export type BundleAllocationItem = {
  code: string;
  requiredNeed: number;
  packs4000: number;
  packsSmall: number;
  bigBeadsPerPack: number;
  smallBeadsPerPack: number;
  /** 若使用了非默认小包（如 500 颗满 10 包），记录真实小包明细 */
  smallLines?: BundleSmallLine[];
  beads: number;
  /** 按当前档位 4000 颗均价分摊的估算行成本（仅作行内参考，整单以 totalCost 为准） */
  estCost: number;
  /** required=正常按需；upgraded=原买小包升级为 4000 颗凑档；stockup=当前仍有剩余但消耗快，提前囤 4000 颗凑档 */
  role: BundleItemRole;
  monthlyUse: number;
  afterPlan: number;
  /** 买完并拼完计划后的预计剩余颗数 */
  afterBuy: number;
  /** 本次采购中超出必买需求、但预计在 H 个月内能用掉的有效颗数 */
  extraUsefulBeads: number;
};

export type BundleTierOption = {
  /** 该方案使用的 4000 颗总包数 */
  packs4000: number;
  tierBreakdown: TierBreakdownItem[];
  tierLabel: string;
  cost4000: number;
  avgPack4000Price: number;
  smallPacksCount: number;
  smallPacksCost: number;
  /** 整单商品总价（4000 颗套餐价 + 小包总价，不含运费） */
  totalCost: number;
  /** 运费（元，已按卖家包邮门槛计算） */
  shipping: number;
  /** 到手总价（商品 + 运费）；最省钱与性价比对比均以此为准 */
  deliveredCost: number;
  totalBeads: number;
  /** 综合单价（元/千颗，按到手价） */
  yuanPerThousand: number;
  /** 本次实际采购超过各色必买需求的颗数总和。已有库存已经在 requiredNeed 里扣除。 */
  surplusBeads: number;
  /** 上述余量中，按每色历史月均消耗与备货周期预计能用掉的颗数。thinRates 时为 0，代表未知而非不能使用。 */
  usefulSurplusBeads: number;
  /** 相比到手最低档多花的钱（元） */
  extraCostVsCheapest: number;
  /** 相比现金最低档多买到的总颗数 */
  extraBeadsVsCheapest: number;
  /** 相比现金最低档多买到、且预计 H 个月内能用掉的有效颗数 */
  extraUsefulBeadsVsCheapest: number;
  /** 净价值 = 预计 H 个月内可消化颗数按 1200 颗单价折算的价值 − extraCostVsCheapest */
  netValue: number;
  isCheapest: boolean;
  isRecommended: boolean;
  /** 升级为 4000 颗的色号数（不含原本就要 4000 颗的） */
  upgradedCount: number;
  /** 额外囤货的高消耗色号数（原本无必买需求） */
  stockupCount: number;
  items: BundleAllocationItem[];
};

export type BundleOptimizeOptions = {
  /** 评估额外囤货消化价值的备货周期（月），默认 3 个月 */
  horizonMonths?: number;
  /** 消耗样本不足时推荐最低实付。 */
  thinRates?: boolean;
  /** 自动升档允许比最省钱方案多花的最大比例，默认 0.30（30%） */
  maxExtraRatio?: number;
  /** 自动升档允许比最省钱方案多花的保底上限，默认 ¥15 */
  maxExtraYuan?: number;
  /** 4000 颗大包（不传则自动从 seller.packs 找带 tiers 的包） */
  tierPack?: SellerPack;
  /** 小包（不传则自动从 seller.packs 找最小全色系无 minPacks 的包，如 1200 颗） */
  smallPack?: SellerPack;
};

export type BundleOptimizeResult = {
  enabled: boolean;
  sellerName: string;
  bigBeads: number;
  smallBeads: number;
  smallPackPrice: number;
  horizonMonths: number;
  thinRates: boolean;
  /** 全买小包（0 包 4000 颗）的总花费，作为对照基准 */
  allSmallCost: number;
  cheapest: BundleTierOption | null;
  recommended: BundleTierOption | null;
  /** 所有展示给用户的候选档位（按 4000 颗包数升序，去重并已单调化） */
  options: BundleTierOption[];
  /** 若某需求恰好落在 15–18 包等非帕累托区间，给出凑满高档更省的提示 */
  snapHint?: string;
  /** 卖家没有可用包规格、无法履约的色号 */
  unfulfilled?: string[];
  /** 极端大单时搜索上限被截断，结果仅供参考 */
  narrowed?: boolean;
  /** 一句话说明推荐理由 */
  reason: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const toFen = (yuan: number) => Math.round(yuan * 100 + 1e-9);

export function findTierPack(seller: Seller): SellerPack | undefined {
  return seller.packs.find((p) => p.tiers && p.tiers.length > 0);
}

export function findSmallPack(seller: Seller, excludeId?: string): SellerPack | undefined {
  const plain = seller.packs
    .filter((p) => p.id !== excludeId && !(p.tiers && p.tiers.length > 0) && !p.minPacks && p.scope !== "A-M")
    .sort((a, b) => a.beads - b.beads || a.price - b.price);
  if (plain.length) return plain[0];
  const anyPlain = seller.packs
    .filter((p) => p.id !== excludeId && !(p.tiers && p.tiers.length > 0) && !p.minPacks)
    .sort((a, b) => a.beads - b.beads || a.price - b.price);
  if (anyPlain.length) return anyPlain[0];
  return seller.packs
    .filter((p) => p.id !== excludeId)
    .sort((a, b) => a.beads - b.beads || a.price - b.price)[0];
}

function canUsePack(code: string, pack: SellerPack): boolean {
  return pack.scope !== "A-M" || isAM(code);
}

/** 枚举从 tiers 可组合出的所有候选总包数（含 0，最多到 maxP），并按 C(>=P) 单调化保留帕累托有效档。 */
function buildCandidatePacks(maxP: number, pack: SellerPack): { candidates: number[]; snapHint?: string } {
  const tiers = pack.tiers ?? [];
  const stackable = pack.stackable !== false;
  const set = new Set<number>([0]);
  if (!stackable) {
    for (const t of tiers) if (t.packs <= maxP) set.add(t.packs);
  } else {
    const reachable = new Array<boolean>(maxP + 1).fill(false);
    reachable[0] = true;
    for (let p = 1; p <= maxP; p++) {
      for (const t of tiers) {
        if (p >= t.packs && reachable[p - t.packs]) {
          reachable[p] = true;
          break;
        }
      }
    }
    for (let p = 1; p <= maxP; p++) {
      if (!reachable[p]) continue;
      const priced = resolveTierPricing(p, tiers, true);
      // 如果单调化后实际包数 > p，说明直接凑更大档更省或同价，不把劣势中间档放进主列表
      if (priced && priced.actualPacks === p) set.add(p);
    }
  }
  const sorted = [...set].sort((a, b) => a - b);
  let snapHint: string | undefined;
  if (stackable && tiers.length >= 2) {
    const top = [...tiers].sort((a, b) => b.packs - a.packs)[0];
    if (top.packs >= 14) {
      const checkBelow = top.packs - 1;
      const directBelow = resolveTierPricing(checkBelow, tiers, true);
      if (directBelow && directBelow.actualPacks === top.packs) {
        snapHint = `4000 颗买满 ${top.packs} 色（¥${top.price.toFixed(2)}）比拆买相近低档更划算`;
      }
    }
  }
  return { candidates: sorted, snapHint };
}

/** 计算给定色号分配 k 包大包 + smallN 包小包后，超出必买需求且预计 H 个月内能消耗掉的额外颗数。 */
function extraUsefulFor(
  input: BundleColorInput,
  boughtBeads: number,
  horizonMonths: number,
  thinRates: boolean
): number {
  if (thinRates || !(input.monthlyUse > 0)) return 0;
  const extraBeads = Math.max(0, boughtBeads - input.requiredNeed);
  if (extraBeads <= 0) return 0;
  const horizonUse = Math.round(input.monthlyUse * horizonMonths);
  // 拼完计划 + 满足必买后已有的库存基础
  const stockAfterRequired = Math.max(0, input.afterPlan + input.requiredNeed);
  const digestible = Math.max(0, horizonUse - stockAfterRequired);
  return Math.min(extraBeads, digestible);
}

/**
 * 整单跨色精确 DP 凑档优化器。
 * 同一色号可分配多包 4000 颗（同色多包算多色）；可选高消耗囤货色允许分配 0 包（不强制买）。
 */
export function optimizeTierBundle(
  inputs: BundleColorInput[],
  seller: Seller,
  opts: BundleOptimizeOptions = {}
): BundleOptimizeResult {
  const horizonMonths = Math.max(1, Math.round(opts.horizonMonths ?? DEFAULT_VALUE_HORIZON_MONTHS));
  const thinRates = !!opts.thinRates;
  const maxExtraRatio = opts.maxExtraRatio ?? 0.3;
  const maxExtraYuan = opts.maxExtraYuan ?? 15;
  const tierPack = opts.tierPack ?? findTierPack(seller);
  const smallPack = opts.smallPack ?? findSmallPack(seller, tierPack?.id);

  const empty: BundleOptimizeResult = {
    enabled: false,
    sellerName: seller.name,
    bigBeads: tierPack?.beads ?? 4000,
    smallBeads: smallPack?.beads ?? 1200,
    smallPackPrice: smallPack?.price ?? 1.26,
    horizonMonths,
    thinRates,
    allSmallCost: 0,
    cheapest: null,
    recommended: null,
    options: [],
    reason: ""
  };

  if (!tierPack?.tiers?.length || !smallPack || !(smallPack.beads > 0)) return empty;
  const resolvedSmallPack: SellerPack = smallPack;

  // 去重并排序，保证确定性
  const dedup = new Map<string, BundleColorInput>();
  for (const row of inputs) {
    const req = Math.max(0, Math.round(row.requiredNeed));
    const opt = req === 0 && !!row.isOptionalStockup;
    if (req <= 0 && !opt) continue;
    const prev = dedup.get(row.code);
    if (!prev || req > prev.requiredNeed) {
      dedup.set(row.code, { ...row, requiredNeed: req, isOptionalStockup: opt });
    }
  }
  const allInputs = [...dedup.values()].sort((a, b) => compareCodes(a.code, b.code));
  const hasRequired = allInputs.some((r) => r.requiredNeed > 0);
  if (!hasRequired) return empty;

  const bigBeads = tierPack.beads;
  const smallBeads = smallPack.beads;
  const smallPackPrice = smallPack.price;
  const smallPriceFen = toFen(smallPackPrice);
  const smallPerBead = smallPackPrice / smallBeads;
  const stackable = tierPack.stackable !== false;
  const tiers = tierPack.tiers;
  const maxTierPacks = Math.max(...tiers.map((t) => t.packs));
  const sortedTierPacks = [...tiers.map((t) => t.packs)].sort((a, b) => a - b);
  /** 不小于 minNeeded 的最小合法大包总包数（用于小包不可用色号确保能落到合法大包档位）。 */
  function nextLegalTierPacks(minNeeded: number): number {
    if (minNeeded <= 0) return 0;
    if (!stackable) {
      return sortedTierPacks.find((tp) => tp >= minNeeded) ?? maxTierPacks;
    }
    const priced = resolveTierPricing(minNeeded, tiers, true);
    return priced ? priced.actualPacks : Math.max(minNeeded, maxTierPacks);
  }

  // 非大包适用色（如 A-M 之外的色号）：只有小包也对该色号可用时才能履约，否则记为 unfulfilled
  const fixedNonTier: BundleColorInput[] = [];
  const eligible: BundleColorInput[] = [];
  const unfulfilled: string[] = [];
  for (const row of allInputs) {
    if (canUsePack(row.code, tierPack)) eligible.push(row);
    else if (row.requiredNeed > 0) {
      if (canUsePack(row.code, smallPack)) fixedNonTier.push(row);
      else unfulfilled.push(row.code);
    }
  }
  if (!eligible.length && !fixedNonTier.length) {
    return { ...empty, ...(unfulfilled.length ? { unfulfilled } : {}) };
  }

  let fixedSmallPacks = 0;
  let fixedSmallBeads = 0;
  const fixedItems: BundleAllocationItem[] = fixedNonTier.map((r) => {
    const packsSmall = Math.ceil(r.requiredNeed / smallBeads);
    const beads = packsSmall * smallBeads;
    fixedSmallPacks += packsSmall;
    fixedSmallBeads += beads;
    return {
      code: r.code,
      requiredNeed: r.requiredNeed,
      packs4000: 0,
      packsSmall,
      bigBeadsPerPack: bigBeads,
      smallBeadsPerPack: smallBeads,
      beads,
      estCost: round2(packsSmall * smallPackPrice),
      role: "required",
      monthlyUse: r.monthlyUse,
      afterPlan: r.afterPlan,
      afterBuy: r.afterPlan + beads,
      extraUsefulBeads: extraUsefulFor(r, beads, horizonMonths, thinRates)
    };
  });
  const fixedSmallCostFen = fixedSmallPacks * smallPriceFen;

  // 为每个 eligible 色号设定最大可分配的 4000 颗包数（防单色无限堆包 + 控 DP 规模）
  const mustBigIndices: number[] = [];
  let totalMustBigK = 0;
  const maxKs = eligible.map((r, idx) => {
    const baseReqK = r.requiredNeed > 0 ? Math.ceil(r.requiredNeed / bigBeads) : 0;
    const canSmall = canUsePack(r.code, resolvedSmallPack);
    const horizonCap = !thinRates && r.monthlyUse > 0 ? Math.max(0, Math.round(r.monthlyUse * horizonMonths) - Math.max(0, r.afterPlan + r.requiredNeed)) : 0;
    const extraHorizonK = horizonCap > 0 ? Math.ceil(horizonCap / bigBeads) : 0;
    if (r.requiredNeed > 0) {
      if (!canSmall) {
        mustBigIndices.push(idx);
        totalMustBigK += baseReqK;
      }
      // 若小包对该色号不可用，至少允许同色多包凑满不小于自身缺口的下一个合法大包档位（例如不可叠加 3/5 档、需 4 包时扩到 5 包）
      const minLegalK = canSmall ? baseReqK : nextLegalTierPacks(baseReqK);
      // 必买色：至少允许覆盖自身缺口，若消耗快可额外多买至 H 个月需求（最多 +3 包）
      return Math.max(minLegalK, Math.min(baseReqK + Math.min(3, extraHorizonK + (r.isFast ? 1 : 0)), baseReqK + 4));
    }
    // 可选高消耗囤货色：按 H 个月需求上限（至少 1 包、最多 3 包）
    return Math.max(1, Math.min(3, extraHorizonK || 1));
  });

  // 多色必须买大包（小包不可用）时，按整单合计最低大包数找到下一合法档，确保各色可共同凑满该档（如不可叠加 {3,10}、两色各需 3 包 -> 凑满 10 包）
  const minLegalTotalP = totalMustBigK > 0 ? nextLegalTierPacks(totalMustBigK) : 0;
  if (minLegalTotalP > totalMustBigK && mustBigIndices.length) {
    const extraNeeded = minLegalTotalP - totalMustBigK;
    for (const idx of mustBigIndices) {
      const baseReqK = Math.ceil(eligible[idx].requiredNeed / bigBeads);
      maxKs[idx] = Math.max(maxKs[idx], baseReqK + extraNeeded);
    }
  }

  const sumMaxK = maxKs.reduce((a, b) => a + b, 0);
  const reqNatural4000 = eligible.reduce((sum, r) => sum + (r.requiredNeed >= bigBeads * 0.7 ? Math.ceil(r.requiredNeed / bigBeads) : 0), 0);
  const targetCeiling = stackable
    ? Math.max(maxTierPacks, Math.ceil((reqNatural4000 + 6) / maxTierPacks) * maxTierPacks)
    : maxTierPacks;
  // 按色数与包数乘积动态限制搜索规模，单色超大需求（如 500,000 颗需 126 包）也可精确求最优
  const dynamicCap = eligible.length <= 4 ? 400 : eligible.length <= 20 ? 220 : 140;
  // 即使没有消耗样本，按需买 8、13 或 18 包也可能比多凑一包贵。
  // 允许任一需求色补齐最便宜的合法套餐，但整单最多放宽到该档，避免按色重复扩档。
  const padded = sumMaxK < dynamicCap ? resolveTierPricing(sumMaxK, tiers, stackable)?.actualPacks ?? sumMaxK : sumMaxK;
  if (padded > sumMaxK) {
    for (let i = 0; i < eligible.length; i++) {
      if (eligible[i].requiredNeed > 0) maxKs[i] += padded - sumMaxK;
    }
  }
  const desiredMaxP = Math.min(padded, Math.max(maxTierPacks, targetCeiling, reqNatural4000 + maxTierPacks, minLegalTotalP));
  const maxP = Math.min(desiredMaxP, dynamicCap);
  let narrowed = desiredMaxP > dynamicCap;

  const { candidates: candidatePs, snapHint: baseSnapHint } = buildCandidatePacks(maxP, tierPack);

  // 精确二维 DP：
  // cost 为每档现金最优分配。value 仅用于高于全局现金最低档的候选档，
  // 让同一档位优先把余量放在可消耗的色号上。全局最低档始终保留 cost 原分配。
  const n = eligible.length;
  const INF = Number.MAX_SAFE_INTEGER;
  const NEG_INF = -Number.MAX_SAFE_INTEGER;

  const kCostTable: number[][] = [];
  const kUsefulTable: number[][] = [];
  const kPrioTable: number[][] = [];
  const eligibleCanSmall = eligible.map((r) => canUsePack(r.code, smallPack));
  for (let i = 0; i < n; i++) {
    const r = eligible[i];
    const canSmall = eligibleCanSmall[i];
    const maxK = Math.min(maxKs[i], maxP);
    const kCost = new Array<number>(maxK + 1);
    const kUseful = new Array<number>(maxK + 1);
    const kPrio = new Array<number>(maxK + 1);
    const baseSignal = r.monthlyUse > 0 ? r.monthlyUse : (r.consumedTotal ?? 0);
    const urgencyBonus = r.afterPlan < 0 ? 500 : r.afterPlan < 200 ? 250 : r.afterPlan < 600 ? 100 : 0;
    for (let k = 0; k <= maxK; k++) {
      const rem = Math.max(0, r.requiredNeed - k * bigBeads);
      // 逐色校验小包适用范围：若该色号不能用小包，则余量必须全部由大包覆盖（rem > 0 视为非法状态）
      if (rem > 0 && !canSmall) {
        kCost[k] = INF;
        kUseful[k] = 0;
        kPrio[k] = 0;
        continue;
      }
      const smallN = rem > 0 ? Math.ceil(rem / smallBeads) : 0;
      const bought = k * bigBeads + smallN * smallBeads;
      kCost[k] = smallN * smallPriceFen;
      kUseful[k] = extraUsefulFor(r, bought, horizonMonths, thinRates);
      const repeatPenalty = k > 1 ? (k - 1) * 0.35 : 0;
      kPrio[k] =
        k === 0
          ? 0
          : Math.round((baseSignal + urgencyBonus + (r.isFast ? 600 : 0) + (r.requiredNeed > 0 ? 200 : 0)) * (k - repeatPenalty));
    }
    kCostTable.push(kCost);
    kUsefulTable.push(kUseful);
    kPrioTable.push(kPrio);
  }

  function runDP(mode: "cost" | "value") {
    let dpCost = new Array<number>(maxP + 1).fill(INF);
    let dpScore = new Array<number>(maxP + 1).fill(NEG_INF);
    let dpUseful = new Array<number>(maxP + 1).fill(-1);
    let dpPrio = new Array<number>(maxP + 1).fill(-1);
    const choice: Int16Array[] = Array.from({ length: n }, () => new Int16Array(maxP + 1).fill(-1));
    dpCost[0] = 0;
    dpScore[0] = 0;
    dpUseful[0] = 0;
    dpPrio[0] = 0;

    for (let i = 0; i < n; i++) {
      const maxK = Math.min(maxKs[i], maxP);
      const nextCost = new Array<number>(maxP + 1).fill(INF);
      const nextScore = new Array<number>(maxP + 1).fill(NEG_INF);
      const nextUseful = new Array<number>(maxP + 1).fill(-1);
      const nextPrio = new Array<number>(maxP + 1).fill(-1);
      const ch = choice[i];
      const kCost = kCostTable[i];
      const kUseful = kUsefulTable[i];
      const kPrio = kPrioTable[i];

      for (let p = 0; p <= maxP; p++) {
        if (dpCost[p] === INF) continue;
        for (let k = 0; k <= maxK && p + k <= maxP; k++) {
          if (kCost[k] === INF) continue;
          const np = p + k;
          const c = dpCost[p] + kCost[k];
          const u = dpUseful[p] + kUseful[k];
          const pr = dpPrio[p] + kPrio[k];
          // 与最终推荐使用同一小包替代价。按 smallBeads 放大，保留不足一分的差异。
          const score = u * smallPriceFen - c * smallBeads;
          const better =
            mode === "cost"
              ? c < nextCost[np] || (c === nextCost[np] && (u > nextUseful[np] || (u === nextUseful[np] && pr > nextPrio[np])))
              : score > nextScore[np] || (score === nextScore[np] && (c < nextCost[np] || (c === nextCost[np] && pr > nextPrio[np])));
          if (better) {
            nextCost[np] = c;
            nextScore[np] = score;
            nextUseful[np] = u;
            nextPrio[np] = pr;
            ch[np] = k;
          }
        }
      }
      dpCost = nextCost;
      dpScore = nextScore;
      dpUseful = nextUseful;
      dpPrio = nextPrio;
    }
    return { dpCost, dpUseful, choice };
  }

  const costDP = runDP("cost");
  const valueDP = !thinRates ? runDP("value") : null;

  function materialize(p: number, dpRes: ReturnType<typeof runDP>): BundleTierOption | null {
    if (p > maxP || dpRes.dpCost[p] === INF) return null;
    const priced = p === 0 ? { cost: 0, actualPacks: 0, breakdown: [], avgUnitPrice: 0 } : resolveTierPricing(p, tiers, stackable);
    if (!priced || priced.actualPacks !== p) return null;

    const allocKs = new Array<number>(n).fill(0);
    let cur = p;
    for (let i = n - 1; i >= 0; i--) {
      const k = dpRes.choice[i][cur];
      allocKs[i] = k >= 0 ? k : 0;
      cur -= allocKs[i];
    }

    // 深拷贝 fixedItems，杜绝各候选档位共享对象引用导致凑包邮或精化串改其他档位
    const items: BundleAllocationItem[] = fixedItems.map((it) => ({
      ...it,
      ...(it.smallLines ? { smallLines: it.smallLines.map((l) => ({ ...l })) } : {})
    }));
    let totalSmallPacks = fixedSmallPacks;
    let totalBeads = fixedSmallBeads;
    let upgradedCount = 0;
    let stockupCount = 0;

    for (let i = 0; i < n; i++) {
      const r = eligible[i];
      const k = allocKs[i];
      const rem = Math.max(0, r.requiredNeed - k * bigBeads);
      const smallN = rem > 0 ? Math.ceil(rem / smallBeads) : 0;
      if (k === 0 && smallN === 0) continue;
      const beads = k * bigBeads + smallN * smallBeads;
      totalSmallPacks += smallN;
      totalBeads += beads;

      let role: BundleItemRole = "required";
      if (r.requiredNeed === 0 && k > 0) {
        role = "stockup";
        stockupCount += 1;
      } else if (k > 0 && r.requiredNeed <= smallBeads * 2) {
        role = "upgraded";
        upgradedCount += 1;
      }
      const estCost = round2(k * priced.avgUnitPrice + smallN * smallPackPrice);
      items.push({
        code: r.code,
        requiredNeed: r.requiredNeed,
        packs4000: k,
        packsSmall: smallN,
        bigBeadsPerPack: bigBeads,
        smallBeadsPerPack: smallBeads,
        beads,
        estCost,
        role,
        monthlyUse: r.monthlyUse,
        afterPlan: r.afterPlan,
        afterBuy: r.afterPlan + beads,
        extraUsefulBeads: extraUsefulFor(r, beads, horizonMonths, thinRates)
      });
    }

    items.sort((a, b) => {
      const rank = (role: BundleItemRole) => (role === "required" ? 0 : role === "upgraded" ? 1 : 2);
      return rank(a.role) - rank(b.role) || b.packs4000 - a.packs4000 || b.requiredNeed - a.requiredNeed || compareCodes(a.code, b.code);
    });

    const smallPacksCost = round2((dpRes.dpCost[p] + fixedSmallCostFen) / 100);
    const totalCost = round2(priced.cost + smallPacksCost);
    const shipping = shippingFor(seller, totalCost);
    const deliveredCost = round2(totalCost + shipping);

    const baseOption: BundleTierOption = tryPadFreeShipping({
      packs4000: p,
      tierBreakdown: priced.breakdown,
      tierLabel: p === 0 ? `全部 ${smallBeads} 颗单包` : formatTierBreakdown(priced.breakdown),
      cost4000: priced.cost,
      avgPack4000Price: p > 0 ? priced.avgUnitPrice : 0,
      smallPacksCount: totalSmallPacks,
      smallPacksCost,
      totalCost,
      shipping,
      deliveredCost,
      totalBeads,
      yuanPerThousand: totalBeads > 0 ? round2((deliveredCost / totalBeads) * 1000) : 0,
      surplusBeads: 0,
      usefulSurplusBeads: 0,
      extraCostVsCheapest: 0,
      extraBeadsVsCheapest: 0,
      extraUsefulBeadsVsCheapest: 0,
      netValue: 0,
      isCheapest: false,
      isRecommended: false,
      upgradedCount,
      stockupCount,
      items
    });
    return refineOptionWithMinPack(baseOption);
  }

  /**
   * 纯函数主动凑包邮：使用整数分同余周期精确求解 min(a*pA + b*pB >= gapFen)，
   * 彻底消除固定补包数量截断（如 5,300 包 ¥0.01 小包也能 O(min(pA, pB, ceil)) 瞬间精确求得），始终返回新对象不串改共享引用。
   */
  function tryPadFreeShipping(opt: BundleTierOption, activeMinPack?: SellerPack): BundleTierOption {
    if (!(opt.shipping > 0) || seller.freeShipping == null || opt.totalCost >= seller.freeShipping) return opt;
    const freeFen = toFen(seller.freeShipping);
    // 安全数学剪枝：免运费商品下界严格高于当前含运费到手价时，凑包邮绝不可能更省或同价，直接早退避免无效枚举和误置 narrowed
    if (freeFen > toFen(opt.deliveredCost)) return opt;
    const gapFen = freeFen - toFen(opt.totalCost);
    if (gapFen <= 0) return opt;
    const pickTarget = (pk: SellerPack) =>
      opt.items
        .filter((it) => canUsePack(it.code, pk))
        .sort((a, b) => b.monthlyUse - a.monthlyUse || b.requiredNeed - a.requiredNeed || compareCodes(a.code, b.code))[0];

    const smTarget = pickTarget(resolvedSmallPack);
    const minTarget = activeMinPack ? pickTarget(activeMinPack) : undefined;
    if (!smTarget && !minTarget) return opt;

    const pA = activeMinPack && minTarget ? toFen(activeMinPack.price) : 0;
    const pB = smTarget ? smallPriceFen : 0;
    const beadsA = activeMinPack ? activeMinPack.beads : 0;
    const beadsB = smallBeads;
    const gcd = (x: number, y: number): number => {
      let a = Math.abs(x);
      let b = Math.abs(y);
      while (b !== 0) {
        const t = a % b;
        a = b;
        b = t;
      }
      return a || 1;
    };

    let bestA = 0;
    let bestB = 0;
    let bestDelivered = opt.deliveredCost;
    let bestCost = opt.totalCost;
    let bestShip = opt.shipping;
    let bestBeads = 0;

    const evalPair = (a: number, b: number) => {
      if (a < 0 || b < 0 || (a === 0 && b === 0)) return;
      const addFen = a * pA + b * pB;
      if (addFen < gapFen) return;
      const toppedCost = round2((toFen(opt.totalCost) + addFen) / 100);
      const toppedShip = shippingFor(seller, toppedCost);
      const toppedDelivered = round2(toppedCost + toppedShip);
      const addedBeads = a * beadsA + b * beadsB;
      if (
        toppedDelivered < bestDelivered - 1e-9 ||
        (Math.abs(toppedDelivered - bestDelivered) <= 1e-9 && addedBeads > bestBeads)
      ) {
        bestA = a;
        bestB = b;
        bestDelivered = toppedDelivered;
        bestCost = toppedCost;
        bestShip = toppedShip;
        bestBeads = addedBeads;
      }
    };

    if (pA > 0 && pB === 0) {
      evalPair(Math.ceil(gapFen / pA), 0);
    } else if (pB > 0 && pA === 0) {
      evalPair(0, Math.ceil(gapFen / pB));
    } else if (pA > 0 && pB > 0) {
      const fullA = Math.ceil(gapFen / pA);
      const fullB = Math.ceil(gapFen / pB);
      evalPair(fullA, 0);
      evalPair(0, fullB);

      const g = gcd(pA, pB);
      const stepA = pB / g; // +stepA 包 A 与 -stepB 包 B 等价（同总价）
      const stepB = pA / g;
      const preferMoreA = beadsA * stepA >= beadsB * stepB;
      const spanA = Math.min(fullA, stepA);
      const spanB = Math.min(fullB, stepB);
      const MAX_PAD_ITERS = 20_000;

      const evalWithBeadTieBreak = (a0: number, b0: number) => {
        evalPair(a0, b0);
        // 同总价下把 (a0, b0) 朝颗数更多的一端平移到极致，保证同价取最大颗数
        if (preferMoreA && b0 >= stepB) {
          const k = Math.floor(b0 / stepB);
          evalPair(a0 + k * stepA, b0 - k * stepB);
        } else if (!preferMoreA && a0 >= stepA) {
          const k = Math.floor(a0 / stepA);
          evalPair(a0 - k * stepA, b0 + k * stepB);
        }
      };

      if (spanA <= spanB) {
        const lim = Math.min(spanA, MAX_PAD_ITERS);
        if (spanA > MAX_PAD_ITERS) narrowed = true;
        for (let a = 0; a <= lim; a++) {
          const rem = gapFen - a * pA;
          const b = rem > 0 ? Math.ceil(rem / pB) : 0;
          evalWithBeadTieBreak(a, b);
        }
      } else {
        const lim = Math.min(spanB, MAX_PAD_ITERS);
        if (spanB > MAX_PAD_ITERS) narrowed = true;
        for (let b = 0; b <= lim; b++) {
          const rem = gapFen - b * pB;
          const a = rem > 0 ? Math.ceil(rem / pA) : 0;
          evalWithBeadTieBreak(a, b);
        }
      }
    }
    if (bestDelivered > opt.deliveredCost + 1e-9 || (bestA === 0 && bestB === 0)) return opt;

    const addMap = new Map<string, { addMin: number; addSmall: number }>();
    if (bestA > 0 && minTarget) {
      addMap.set(minTarget.code, { addMin: bestA, addSmall: 0 });
    }
    if (bestB > 0 && smTarget) {
      const prev = addMap.get(smTarget.code) ?? { addMin: 0, addSmall: 0 };
      addMap.set(smTarget.code, { addMin: prev.addMin, addSmall: prev.addSmall + bestB });
    }

    const nextItems = opt.items.map((it) => {
      const delta = addMap.get(it.code);
      if (!delta) return { ...it, ...(it.smallLines ? { smallLines: it.smallLines.map((l) => ({ ...l })) } : {}) };
      const addedBeads = (activeMinPack ? delta.addMin * activeMinPack.beads : 0) + delta.addSmall * smallBeads;
      const addedCost = (activeMinPack ? delta.addMin * activeMinPack.price : 0) + delta.addSmall * smallPackPrice;
      const nextPacksSmall = it.packsSmall + delta.addSmall;
      const nextBeads = it.beads + addedBeads;
      let nextSmallLines: BundleSmallLine[] | undefined = it.smallLines ? it.smallLines.map((l) => ({ ...l })) : undefined;
      if (delta.addMin > 0 && activeMinPack) {
        if (!nextSmallLines) {
          nextSmallLines = [];
          if (it.packsSmall > 0) nextSmallLines.push({ id: resolvedSmallPack.id, beads: smallBeads, price: smallPackPrice, n: it.packsSmall });
        }
        const hitMin = nextSmallLines.find((l) => l.id === activeMinPack.id && l.beads === activeMinPack.beads);
        if (hitMin) hitMin.n += delta.addMin;
        else nextSmallLines.push({ id: activeMinPack.id, beads: activeMinPack.beads, price: activeMinPack.price, n: delta.addMin });
      }
      if (delta.addSmall > 0 && nextSmallLines) {
        const hitSm = nextSmallLines.find((l) => l.id === resolvedSmallPack.id && l.beads === smallBeads);
        if (hitSm) hitSm.n += delta.addSmall;
        else nextSmallLines.unshift({ id: resolvedSmallPack.id, beads: smallBeads, price: smallPackPrice, n: delta.addSmall });
      }
      const origInput = allInputs.find((x) => x.code === it.code);
      return {
        ...it,
        packsSmall: nextPacksSmall,
        ...(nextSmallLines ? { smallLines: nextSmallLines } : {}),
        beads: nextBeads,
        afterBuy: it.afterBuy + addedBeads,
        estCost: round2(it.estCost + addedCost),
        extraUsefulBeads: origInput ? extraUsefulFor(origInput, nextBeads, horizonMonths, thinRates) : it.extraUsefulBeads
      };
    });

    const totalAddedPacks = bestA + bestB;
    const totalAddedCost = (activeMinPack ? bestA * activeMinPack.price : 0) + bestB * smallPackPrice;
    const nextTotalBeads = opt.totalBeads + bestBeads;
    const nextLabel =
      opt.packs4000 === 0 && activeMinPack && bestA > 0
        ? opt.tierLabel.replace(/×(\d+)）/, (_m, n) => `×${Number(n) + bestA}）`)
        : opt.tierLabel;
    return {
      ...opt,
      tierLabel: nextLabel,
      smallPacksCount: opt.smallPacksCount + totalAddedPacks,
      smallPacksCost: round2(opt.smallPacksCost + totalAddedCost),
      totalCost: bestCost,
      shipping: bestShip,
      deliveredCost: bestDelivered,
      totalBeads: nextTotalBeads,
      yuanPerThousand: nextTotalBeads > 0 ? round2((bestDelivered / nextTotalBeads) * 1000) : 0,
      items: nextItems
    };
  }

  // 若卖家同时提供带最少包数门槛的超小包（如 500 颗满 10 包 ¥1/包），对所有档位（P=0 与 P>0）统一进行精确联合寻优：
  // 枚举每色所有合法小包组合（允许 minPk 包数低于、等于或高于逐色最低价基准），
  // 通过按起购包数（饱和至 minReq）与包邮门槛超额分（饱和至 OVER）建表的稀疏精确 DP，联合求出全局最低到手价。
  function refineOptionWithMinPack(opt: BundleTierOption): BundleTierOption {
    const nonTier = seller.packs.filter((pk) => !(pk.tiers && pk.tiers.length > 0));
    const restricted = nonTier.filter((pk) => (pk.minPacks ?? 0) > 1).sort((a, b) => a.price - b.price || b.beads - a.beads);
    if (!restricted.length) return opt;
    const minPk = restricted[0];
    const minReq = minPk.minPacks!;
    const minPriceFen = toFen(minPk.price);
    const hasShipThreshold = seller.shipping > 0 && seller.freeShipping != null;
    const cost4000Fen = toFen(opt.cost4000);
    const freeShipFen = hasShipThreshold ? toFen(seller.freeShipping!) : 0;
    const shipFen = toFen(seller.shipping);

    type Choice = { m: number; s: number; costFen: number; exFen: number; beads: number };
    type SlotMeta = { item: BundleAllocationItem; rem: number; canMin: boolean; canSm: boolean; lowFen: number; choices: Choice[] };

    // 第一步：为每个色号先求无约束最低价 lowFen，统计 totalLowFen 以确定包邮超额预算
    const rawSlots: Array<{ item: BundleAllocationItem; rem: number; canMin: boolean; canSm: boolean; lowFen: number }> = [];
    let totalLowFen = 0;
    let anyCanMin = false;
    for (const item of opt.items) {
      const rem = Math.max(0, item.requiredNeed - item.packs4000 * bigBeads);
      const canMin = canUsePack(item.code, minPk);
      const canSm = canUsePack(item.code, resolvedSmallPack);
      if (canMin) anyCanMin = true;
      if (rem <= 0) {
        rawSlots.push({ item, rem: 0, canMin, canSm, lowFen: 0 });
        continue;
      }
      if (!canMin && !canSm) return opt;
      let lowFen = canSm ? Math.ceil(rem / smallBeads) * smallPriceFen : INF;
      if (canMin) {
        const maxM = Math.ceil(rem / minPk.beads);
        for (let m = 1; m <= maxM; m++) {
          const rest = Math.max(0, rem - m * minPk.beads);
          if (rest > 0 && !canSm) continue;
          const s = rest > 0 ? Math.ceil(rest / smallBeads) : 0;
          const cFen = m * minPriceFen + s * smallPriceFen;
          if (cFen < lowFen) lowFen = cFen;
        }
      }
      if (lowFen >= INF) return opt;
      totalLowFen += lowFen;
      rawSlots.push({ item, rem, canMin, canSm, lowFen });
    }
    if (!anyCanMin) return opt;

    const needExFen = hasShipThreshold ? Math.max(0, freeShipFen - cost4000Fen - totalLowFen) : 0;
    const MAX_SHIP_DP_STATES = 40_000;
    const MAX_SHIP_DP_TRANSITIONS = 250_000;

    type TraceNode = { prev: TraceNode | null; m: number; s: number; exFen: number; beads: number };
    const unwind = (node: TraceNode): Array<{ m: number; s: number }> => {
      const out = new Array<{ m: number; s: number }>(rawSlots.length);
      let cur: TraceNode | null = node;
      for (let i = rawSlots.length - 1; i >= 0; i--) {
        out[i] = { m: cur!.m, s: cur!.s };
        cur = cur!.prev;
      }
      return out;
    };

    const buildFromPairs = (pairs: Array<{ m: number; s: number }>): BundleTierOption => {
      const nextItems: BundleAllocationItem[] = [];
      let totalSmallPacks = 0;
      let totalMinPacks = 0;
      let smallPacksCost = 0;
      let totalBeads = 0;
      for (let i = 0; i < rawSlots.length; i++) {
        const sl = rawSlots[i];
        const { m, s } = pairs[i];
        const smallLines: BundleSmallLine[] = [];
        if (s > 0) smallLines.push({ id: resolvedSmallPack.id, beads: smallBeads, price: smallPackPrice, n: s });
        if (m > 0) smallLines.push({ id: minPk.id, beads: minPk.beads, price: minPk.price, n: m });
        const bigPartBeads = sl.item.packs4000 * bigBeads;
        const smallPartBeads = s * smallBeads + m * minPk.beads;
        const beads = bigPartBeads + smallPartBeads;
        const smallPartCost = s * smallPackPrice + m * minPk.price;
        const estCost = round2(sl.item.packs4000 * opt.avgPack4000Price + smallPartCost);
        totalSmallPacks += s + m;
        totalMinPacks += m;
        smallPacksCost += smallPartCost;
        totalBeads += beads;
        const origInput = allInputs.find((x) => x.code === sl.item.code);
        nextItems.push({
          ...sl.item,
          packsSmall: s,
          ...(m > 0 ? { smallLines } : { smallLines: undefined }),
          beads,
          estCost,
          afterBuy: sl.item.afterPlan + beads,
          extraUsefulBeads: origInput ? extraUsefulFor(origInput, beads, horizonMonths, thinRates) : sl.item.extraUsefulBeads
        });
      }
      smallPacksCost = round2(smallPacksCost);
      const totalCost = round2(opt.cost4000 + smallPacksCost);
      const shipping = shippingFor(seller, totalCost);
      const deliveredCost = round2(totalCost + shipping);
      return tryPadFreeShipping(
        {
          ...opt,
          tierLabel: opt.packs4000 === 0 ? `全小包（含 ${minPk.beads} 颗×${totalMinPacks}）` : opt.tierLabel,
          smallPacksCount: totalSmallPacks,
          smallPacksCost,
          totalCost,
          shipping,
          deliveredCost,
          totalBeads,
          yuanPerThousand: totalBeads > 0 ? round2((deliveredCost / totalBeads) * 1000) : 0,
          items: nextItems
        },
        minPk
      );
    };

    const isBetterOption = (cand: BundleTierOption, cur: BundleTierOption): boolean =>
      cand.deliveredCost < cur.deliveredCost - 1e-9 ||
      (Math.abs(cand.deliveredCost - cur.deliveredCost) <= 1e-9 && cand.totalBeads > cur.totalBeads);

    let bestCandidate: BundleTierOption | null = null;
    const consider = (cand: BundleTierOption) => {
      if (!bestCandidate || isBetterOption(cand, bestCandidate)) {
        bestCandidate = cand;
      }
    };

    // 第二步：先以极轻量 11 状态基线 DP 求一个合法可行解（同时给出严格的到手价上界 upperDeliveredFen，用于安全数学剪枝）
    {
      let dp: Array<TraceNode | null> = new Array<TraceNode | null>(minReq + 1).fill(null);
      dp[0] = { prev: null, m: 0, s: 0, exFen: 0, beads: 0 };
      for (const rs of rawSlots) {
        const bestByMc = new Map<number, Choice>();
        const baseMaxM = Math.ceil(rs.rem / minPk.beads);
        const maxM = rs.canMin ? baseMaxM + minReq : 0;
        for (let m = 0; m <= maxM; m++) {
          const rest = Math.max(0, rs.rem - m * minPk.beads);
          if (rest > 0 && !rs.canSm) continue;
          const s = rest > 0 ? Math.ceil(rest / smallBeads) : 0;
          const costFen = m * minPriceFen + s * smallPriceFen;
          const exFen = costFen - rs.lowFen;
          if (exFen < 0) continue;
          const beads = m * minPk.beads + s * smallBeads;
          const mc = Math.min(m, minReq);
          const prev = bestByMc.get(mc);
          if (!prev || costFen < prev.costFen || (costFen === prev.costFen && beads > prev.beads)) {
            bestByMc.set(mc, { m, s, costFen, exFen, beads });
          }
        }
        const choices = [...bestByMc.values()];
        const next: Array<TraceNode | null> = new Array<TraceNode | null>(minReq + 1).fill(null);
        for (let mc = 0; mc <= minReq; mc++) {
          const cur = dp[mc];
          if (!cur) continue;
          for (const ch of choices) {
            const nMc = Math.min(minReq, mc + ch.m);
            const nEx = cur.exFen + ch.exFen;
            const nBeads = cur.beads + ch.beads;
            const prev = next[nMc];
            if (!prev || nEx < prev.exFen || (nEx === prev.exFen && nBeads > prev.beads)) {
              next[nMc] = { prev: cur, m: ch.m, s: ch.s, exFen: nEx, beads: nBeads };
            }
          }
        }
        dp = next;
      }
      if (dp[minReq]) {
        consider(buildFromPairs(unwind(dp[minReq]!)));
      }
    }

    // 安全数学剪枝：免运费方案的商品价下界为 freeShipFen；若 freeShipFen 严格高于当前已有合法解到手价，
    // 免运费方案绝不可能更省钱，直接跳过包邮稀疏 DP（既保持 100% 精确，又将无效搜索耗时降为 ~0.05ms）。
    const bestSoFar = bestCandidate as BundleTierOption | null;
    const upperDeliveredFen = bestSoFar ? Math.min(toFen(opt.deliveredCost), toFen(bestSoFar.deliveredCost)) : toFen(opt.deliveredCost);
    const shouldRunShipDP = hasShipThreshold && needExFen > 0 && freeShipFen <= upperDeliveredFen;

    if (shouldRunShipDP) {
      const maxExBudget = Math.max(needExFen, upperDeliveredFen - cost4000Fen - totalLowFen);
      const slots: SlotMeta[] = rawSlots.map((rs) => {
        const bestByKey = new Map<string, Choice>();
        const pushChoice = (m: number, s: number) => {
          const costFen = m * minPriceFen + s * smallPriceFen;
          const exFen = costFen - rs.lowFen;
          if (exFen < 0) return;
          if (exFen > maxExBudget && m > minReq) return;
          const beads = m * minPk.beads + s * smallBeads;
          const mc = Math.min(m, minReq);
          if (exFen >= needExFen) {
            const key = `${mc}:OVER`;
            const prev = bestByKey.get(key);
            if (!prev || exFen < prev.exFen || (exFen === prev.exFen && beads > prev.beads)) {
              bestByKey.set(key, { m, s, costFen, exFen, beads });
            }
          } else {
            const key = `${mc}:${exFen}`;
            const prev = bestByKey.get(key);
            if (!prev || beads > prev.beads) {
              bestByKey.set(key, { m, s, costFen, exFen, beads });
            }
          }
        };

        const baseMaxM = Math.ceil(rs.rem / minPk.beads);
        // 数学等价界：超过 max(baseMaxM, minReq) 时该色已满足需求且无常规小包可替换、且整单已达起购门槛，
        // 任何更多的纯加包均由终态无上限同余周期解析 tryPadFreeShipping 100% 精确覆盖，无需在 DP 中展开。
        const maxM = rs.canMin ? Math.max(baseMaxM, minReq) : 0;
        for (let m = 0; m <= maxM; m++) {
          const rest = Math.max(0, rs.rem - m * minPk.beads);
          if (rest > 0 && !rs.canSm) continue;
          const baseS = rest > 0 ? Math.ceil(rest / smallBeads) : 0;
          pushChoice(m, baseS);
        }
        return { ...rs, choices: [...bestByKey.values()] };
      });

      // 路径 B：按状态数 + 转移次数双预算跑 (mc ∈ [0..minReq], exFen < needExFen ∪ OVER) 稀疏精确 DP；
      // 触发任一预算即立刻熔断并诚实标记 narrowed=true（保留前面已算出的基线最优解）。
      let below: Array<Map<number, TraceNode>> = Array.from({ length: minReq + 1 }, () => new Map<number, TraceNode>());
      let over: Array<TraceNode | null> = new Array<TraceNode | null>(minReq + 1).fill(null);
      below[0].set(0, { prev: null, m: 0, s: 0, exFen: 0, beads: 0 });
      let overflowed = false;
      let transitions = 0;

      for (const sl of slots) {
        const nextBelow: Array<Map<number, TraceNode>> = Array.from({ length: minReq + 1 }, () => new Map<number, TraceNode>());
        const nextOver: Array<TraceNode | null> = new Array<TraceNode | null>(minReq + 1).fill(null);
        let stateCount = 0;
        const pushState = (nMc: number, nEx: number, nBeads: number, prevNode: TraceNode, ch: Choice) => {
          if (nEx > maxExBudget) return;
          if (nEx < needExFen) {
            const old = nextBelow[nMc].get(nEx);
            if (!old) {
              if (stateCount >= MAX_SHIP_DP_STATES) {
                overflowed = true;
                return;
              }
              stateCount += 1;
              nextBelow[nMc].set(nEx, { prev: prevNode, m: ch.m, s: ch.s, exFen: nEx, beads: nBeads });
            } else if (nBeads > old.beads) {
              nextBelow[nMc].set(nEx, { prev: prevNode, m: ch.m, s: ch.s, exFen: nEx, beads: nBeads });
            }
          } else {
            const old = nextOver[nMc];
            if (!old) {
              if (stateCount >= MAX_SHIP_DP_STATES) {
                overflowed = true;
                return;
              }
              stateCount += 1;
              nextOver[nMc] = { prev: prevNode, m: ch.m, s: ch.s, exFen: nEx, beads: nBeads };
            } else if (nEx < old.exFen || (nEx === old.exFen && nBeads > old.beads)) {
              nextOver[nMc] = { prev: prevNode, m: ch.m, s: ch.s, exFen: nEx, beads: nBeads };
            }
          }
        };

        for (let mc = 0; mc <= minReq; mc++) {
          for (const node of below[mc].values()) {
            for (const ch of sl.choices) {
              transitions += 1;
              if (transitions > MAX_SHIP_DP_TRANSITIONS) {
                overflowed = true;
                break;
              }
              pushState(Math.min(minReq, mc + ch.m), node.exFen + ch.exFen, node.beads + ch.beads, node, ch);
              if (overflowed) break;
            }
            if (overflowed) break;
          }
          if (overflowed) break;
          const oNode = over[mc];
          if (oNode) {
            for (const ch of sl.choices) {
              transitions += 1;
              if (transitions > MAX_SHIP_DP_TRANSITIONS) {
                overflowed = true;
                break;
              }
              pushState(Math.min(minReq, mc + ch.m), oNode.exFen + ch.exFen, oNode.beads + ch.beads, oNode, ch);
              if (overflowed) break;
            }
            if (overflowed) break;
          }
        }
        if (overflowed) {
          narrowed = true;
          break;
        }
        below = nextBelow;
        over = nextOver;
      }

      if (!overflowed) {
        if (over[minReq]) {
          consider(buildFromPairs(unwind(over[minReq]!)));
        }
        for (const node of below[minReq].values()) {
          consider(buildFromPairs(unwind(node)));
        }
      }
    }

    const picked = bestCandidate as BundleTierOption | null;
    if (!picked || !isBetterOption(picked, opt)) return opt;
    return picked;
  }

  // 先由纯省钱 DP 生成各档基线，按含运费到手总价找出严格最省档 cheapest
  const costOptions = candidatePs.map((p) => materialize(p, costDP)).filter((x): x is BundleTierOption => x !== null);
  if (!costOptions.length) return { ...empty, ...(unfulfilled.length ? { unfulfilled } : {}) };

  const allSmallCost = costOptions.find((o) => o.packs4000 === 0)?.deliveredCost ?? costOptions[0].deliveredCost;
  const cheapestBase = [...costOptions].sort(
    (a, b) => a.deliveredCost - b.deliveredCost || b.totalBeads - a.totalBeads || a.packs4000 - b.packs4000
  )[0];
  const cheapestUsefulTotal = cheapestBase.items.reduce((s, it) => s + it.extraUsefulBeads, 0);
  const extraCap = Math.max(maxExtraYuan, cheapestBase.deliveredCost * maxExtraRatio);

  // 对高于 cheapest 的档位，在有消耗速度且不超预算上限的前提下，比较“省钱分配”与“高消耗价值最大化分配”
  const rawOptions = costOptions.map((cOpt) => {
    if (!valueDP || cOpt.packs4000 <= cheapestBase.packs4000) return cOpt;
    const vOpt = materialize(cOpt.packs4000, valueDP);
    if (!vOpt) return cOpt;
    if (vOpt.deliveredCost - cheapestBase.deliveredCost > extraCap + 1e-9) return cOpt;
    const cUseful = cOpt.items.reduce((s, it) => s + it.extraUsefulBeads, 0);
    const vUseful = vOpt.items.reduce((s, it) => s + it.extraUsefulBeads, 0);
    const cNet = (cUseful - cheapestUsefulTotal) * smallPerBead - (cOpt.deliveredCost - cheapestBase.deliveredCost);
    const vNet = (vUseful - cheapestUsefulTotal) * smallPerBead - (vOpt.deliveredCost - cheapestBase.deliveredCost);
    return vNet > cNet + 0.01 ? vOpt : cOpt;
  });

  const cheapest = rawOptions.find((o) => o.packs4000 === cheapestBase.packs4000)!;

  const options = rawOptions.map((opt) => {
    const surplusBeads = opt.items.reduce((sum, item) => sum + Math.max(0, item.beads - item.requiredNeed), 0);
    const usefulSurplusBeads = opt.items.reduce((sum, item) => sum + item.extraUsefulBeads, 0);
    const extraCost = round2(opt.deliveredCost - cheapest.deliveredCost);
    const extraBeads = opt.totalBeads - cheapest.totalBeads;
    const extraUseful = Math.max(0, usefulSurplusBeads - cheapestUsefulTotal);
    const valueYuan = extraUseful * smallPerBead;
    const netValue = round2(valueYuan - extraCost);
    return {
      ...opt,
      surplusBeads,
      usefulSurplusBeads,
      extraCostVsCheapest: extraCost,
      extraBeadsVsCheapest: extraBeads,
      extraUsefulBeadsVsCheapest: extraUseful,
      netValue,
      isCheapest: opt.packs4000 === cheapest.packs4000
    };
  });

  // 有足够历史数据时，只有未来替代价值覆盖额外实付、单位价不高于现金最低档时才升档。
  // 样本不足一律停留在最低实付，避免用猜测的消耗速度替用户囤货。
  let recommended = options.find((o) => o.isCheapest)!;
  if (!thinRates) {
    const worthy = options.filter(
      (o) =>
        o.packs4000 > recommended.packs4000 &&
        o.extraCostVsCheapest <= extraCap + 1e-9 &&
        o.extraUsefulBeadsVsCheapest * smallPriceFen >= toFen(o.extraCostVsCheapest) * smallBeads &&
        toFen(o.deliveredCost) * cheapest.totalBeads <= toFen(cheapest.deliveredCost) * o.totalBeads &&
        o.extraUsefulBeadsVsCheapest > 0
    );
    if (worthy.length) {
      worthy.sort(
        (a, b) =>
          b.netValue - a.netValue ||
          b.extraUsefulBeadsVsCheapest - a.extraUsefulBeadsVsCheapest ||
          a.deliveredCost - b.deliveredCost
      );
      recommended = worthy[0];
    }
  }

  for (const o of options) {
    o.isRecommended = o.packs4000 === recommended.packs4000;
  }

  let reason = "";
  if (recommended.packs4000 === cheapest.packs4000) {
    reason =
      thinRates
        ? `消耗记录不足，按到手总价选 ${recommended.tierLabel}（¥${recommended.deliveredCost.toFixed(2)}，¥${recommended.yuanPerThousand.toFixed(2)}/千颗）；余量暂不作为推荐依据。`
        : recommended.packs4000 === 0
          ? `当前缺口较小，全买 ${smallBeads} 颗包到手最低（¥${recommended.deliveredCost.toFixed(2)}，¥${recommended.yuanPerThousand.toFixed(2)}/千颗）；多买 ${recommended.surplusBeads.toLocaleString("zh-CN")} 颗中约 ${recommended.usefulSurplusBeads.toLocaleString("zh-CN")} 颗可在 ${horizonMonths} 个月内用掉。`
          : `${recommended.tierLabel}到手总价最低（¥${recommended.deliveredCost.toFixed(2)}，¥${recommended.yuanPerThousand.toFixed(2)}/千颗）；多买 ${recommended.surplusBeads.toLocaleString("zh-CN")} 颗中约 ${recommended.usefulSurplusBeads.toLocaleString("zh-CN")} 颗可在 ${horizonMonths} 个月内用掉。`;
  } else if (!thinRates) {
    reason = `凑 ${recommended.tierLabel} 比最低实付多 ¥${recommended.extraCostVsCheapest.toFixed(2)}，综合 ¥${recommended.yuanPerThousand.toFixed(2)}/千颗；多买 ${recommended.surplusBeads.toLocaleString("zh-CN")} 颗中约 ${recommended.usefulSurplusBeads.toLocaleString("zh-CN")} 颗可在 ${horizonMonths} 个月内用掉，预计替代价值覆盖差额。`;
  }

  return {
    enabled: true,
    sellerName: seller.name,
    bigBeads,
    smallBeads,
    smallPackPrice,
    horizonMonths,
    thinRates,
    allSmallCost,
    cheapest: options.find((o) => o.isCheapest) ?? null,
    recommended: options.find((o) => o.isRecommended) ?? null,
    options,
    snapHint: baseSnapHint,
    ...(unfulfilled.length ? { unfulfilled } : {}),
    ...(narrowed ? { narrowed: true } : {}),
    reason
  };
}

/** 按套餐 SKU 分组格式化给卖家的采购文本（含 4000 颗套餐明细 + 1200 / 500 颗等小包明细）。 */
export function formatBundleSellerText(option: BundleTierOption, sellerName?: string): string {
  const lines: string[] = [];
  const bigRows = option.items.filter((it) => it.packs4000 > 0);
  if (bigRows.length) {
    const beads = bigRows[0].bigBeadsPerPack;
    const label = option.tierLabel ? `${option.tierLabel}，共${option.packs4000}包 ¥${option.cost4000.toFixed(2)}` : `共${option.packs4000}包`;
    lines.push(`${beads}颗装（${label}）：${bigRows.map((r) => `${r.code}×${r.packs4000}`).join("、")}`);
  }
  const hasCustomSmall = option.items.some((it) => it.smallLines?.length);
  if (hasCustomSmall) {
    const bySize = new Map<number, { price: number; rows: Array<{ code: string; n: number }> }>();
    for (const it of option.items) {
      const sls = it.smallLines ?? (it.packsSmall > 0 ? [{ id: "small", beads: it.smallBeadsPerPack, price: 0, n: it.packsSmall }] : []);
      for (const sl of sls) {
        if (sl.n <= 0) continue;
        const g = bySize.get(sl.beads) ?? { price: sl.price, rows: [] };
        g.rows.push({ code: it.code, n: sl.n });
        bySize.set(sl.beads, g);
      }
    }
    for (const [beads, g] of [...bySize.entries()].sort((a, b) => b[0] - a[0])) {
      const count = g.rows.reduce((s, r) => s + r.n, 0);
      const subCost = g.price > 0 ? ` ¥${(count * g.price).toFixed(2)}` : "";
      lines.push(`${beads}颗装（共${count}包${subCost}）：${g.rows.map((r) => `${r.code}×${r.n}`).join("、")}`);
    }
  } else {
    const smallRows = option.items.filter((it) => it.packsSmall > 0);
    if (smallRows.length) {
      const beads = smallRows[0].smallBeadsPerPack;
      lines.push(`${beads}颗装（共${option.smallPacksCount}包 ¥${option.smallPacksCost.toFixed(2)}）：${smallRows.map((r) => `${r.code}×${r.packsSmall}`).join("、")}`);
    }
  }
  if (!lines.length) return "无需采购";
  if (sellerName?.trim()) lines.unshift(`卖家：${sellerName.trim()}`);
  const shipText = option.shipping > 0 ? `（含运费 ¥${option.shipping.toFixed(2)}）` : "";
  lines.push(`合计约 ${option.totalBeads.toLocaleString("zh-CN")} 颗，¥${option.deliveredCost.toFixed(2)}${shipText}`);
  return lines.join("\n");
}
