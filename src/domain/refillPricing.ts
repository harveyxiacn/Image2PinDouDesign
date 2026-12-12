export const DEFAULT_SELLER_ID = "default";
export const BASE_PRICE_1200 = 1.26;
/** A–M 色系判定（4000 颗装限制用）。 */
export function isAM(code: string): boolean {
  return /^[A-M]/.test(code);
}

export function num(v: unknown, fallback = NaN): number {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}
export const money = (v: number) => Math.round(v * 100) / 100;

/** 阶梯套餐档位：例如 4000 颗装 3色/9色/14色/19色套餐（同色多包算多色）。 */
export type PackTier = {
  /** 该档位包含的包数（“色数”） */
  packs: number;
  /** 该档位整套价格（元） */
  price: number;
};

/** 2026-12 最新 4000 颗装阶梯套餐报价（同色多包算多色）。 */
export const DEFAULT_4000_TIERS: readonly PackTier[] = [
  { packs: 3, price: 11.88 },
  { packs: 9, price: 28.98 },
  { packs: 14, price: 41.33 },
  { packs: 19, price: 54.15 }
];

export type TierBreakdownItem = { packs: number; price: number; count: number };

export type TierPricingResult = {
  /** 满足至少 packsNeeded 包的最小总价（元） */
  cost: number;
  /** 实际买到的总包数（可能因单调化而大于 packsNeeded，例如 15-18 包自动凑满 19 包更便宜） */
  actualPacks: number;
  /** 所选套餐组合分解，按档位从大到小 */
  breakdown: TierBreakdownItem[];
  /** 实际每包均价（元/包） */
  avgUnitPrice: number;
  /** 若买 exact(packsNeeded) 比买 actualPacks 更贵或不可达，记录原目标包数 */
  snappedFrom?: number;
};

/** 清洗并按包数升序排列阶梯档位。 */
export function normalizeTiers(raw: unknown): PackTier[] {
  if (!Array.isArray(raw)) return [];
  const best = new Map<number, number>();
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const packs = Math.round(num((t as PackTier).packs));
    const price = money(num((t as PackTier).price));
    if (!(packs >= 1 && packs <= 200) || !(price > 0)) continue;
    const prev = best.get(packs);
    if (prev == null || price < prev) best.set(packs, price);
  }
  return [...best].map(([packs, price]) => ({ packs, price })).sort((a, b) => a.packs - b.packs);
}

/**
 * 计算买至少 packsNeeded 包的阶梯套餐最小花费（带单调化 C(>=P) = min_{P'>=P} C(P')）。
 * stackable=true（默认）：允许多个档位叠加下单（如 3+3=6 包、19+3=22 包）；
 * stackable=false：只能选单一档位（超过最大档返回 null）。
 */
export function resolveTierPricing(
  packsNeeded: number,
  tiers: readonly PackTier[],
  stackable = true
): TierPricingResult | null {
  const clean = normalizeTiers(tiers);
  if (!clean.length) return null;
  const need = Math.max(0, Math.round(Number.isFinite(packsNeeded) ? packsNeeded : 0));
  if (need <= 0) return { cost: 0, actualPacks: 0, breakdown: [], avgUnitPrice: 0 };

  if (!stackable) {
    let best: PackTier | null = null;
    for (const t of clean) {
      if (t.packs < need) continue;
      if (!best || t.price < best.price - 1e-9 || (Math.abs(t.price - best.price) <= 1e-9 && t.packs > best.packs)) {
        best = t;
      }
    }
    if (!best) return null;
    return {
      cost: money(best.price),
      actualPacks: best.packs,
      breakdown: [{ packs: best.packs, price: best.price, count: 1 }],
      avgUnitPrice: best.price / best.packs,
      ...(best.packs > need ? { snappedFrom: need } : {})
    };
  }

  const maxTier = clean[clean.length - 1].packs;
  const limit = need + maxTier;
  const dp = new Array<number>(limit + 1).fill(Infinity);
  const pick = new Array<number>(limit + 1).fill(-1);
  dp[0] = 0;
  for (let p = 1; p <= limit; p++) {
    for (let i = 0; i < clean.length; i++) {
      const t = clean[i];
      if (p < t.packs) continue;
      const cand = dp[p - t.packs] + t.price;
      if (cand < dp[p] - 1e-9) {
        dp[p] = cand;
        pick[p] = i;
      }
    }
  }

  // 在 p >= need 的所有可达状态中取价格最低者（价格相同取包数更多，因为多拿豆子更划算）
  let bestP = -1;
  let bestCost = Infinity;
  for (let p = need; p <= limit; p++) {
    if (!Number.isFinite(dp[p])) continue;
    if (dp[p] < bestCost - 1e-9 || (Math.abs(dp[p] - bestCost) <= 1e-9 && p > bestP)) {
      bestCost = dp[p];
      bestP = p;
    }
  }
  if (bestP < 0) return null;

  const counts = new Map<number, number>();
  let cur = bestP;
  while (cur > 0 && pick[cur] >= 0) {
    const idx = pick[cur];
    counts.set(idx, (counts.get(idx) ?? 0) + 1);
    cur -= clean[idx].packs;
  }
  const breakdown: TierBreakdownItem[] = [...counts.entries()]
    .map(([idx, count]) => ({ packs: clean[idx].packs, price: clean[idx].price, count }))
    .sort((a, b) => b.packs - a.packs);

  const exactCost = need <= limit ? dp[need] : Infinity;
  const snapped = bestP > need && (!Number.isFinite(exactCost) || bestCost <= exactCost + 1e-9);
  const roundedCost = money(bestCost);
  return {
    cost: roundedCost,
    actualPacks: bestP,
    breakdown,
    avgUnitPrice: bestP > 0 ? roundedCost / bestP : 0,
    ...(snapped ? { snappedFrom: need } : {})
  };
}

/** 格式化套餐组合文字，例如 “19色套餐×1” 或 “19色套餐×1 + 3色套餐×1”。 */
export function formatTierBreakdown(breakdown: readonly TierBreakdownItem[]): string {
  if (!breakdown.length) return "";
  return breakdown.map((b) => (b.count > 1 ? `${b.packs}色套餐×${b.count}` : `${b.packs}色套餐`)).join(" + ");
}

export type SellerPack = {
  id: string;
  /** 单包颗数 */
  beads: number;
  /** 单包价格（元）；若配有 tiers，则整单按 tiers 阶梯计价，price 仅作单包参考价 */
  price: number;
  /** 整单这种包至少买多少包才能备注色号；空 = 没有限制 */
  minPacks?: number;
  /** 只能用于 A–M 色系；空 = 任意色号 */
  scope?: "any" | "A-M";
  /** 阶梯套餐报价（同色多包算多色）；有值时优先按阶梯套餐计价 */
  tiers?: PackTier[];
  /** 阶梯档位是否允许叠加购买（如 3+3=6、19+3=22）；默认 true */
  stackable?: boolean;
};

export type SellerKit = { id: string; colors: number; price: number };

export type Seller = {
  id: string;
  name: string;
  /** 备注 / 链接文字 */
  note?: string;
  packs: SellerPack[];
  kits: SellerKit[];
  /** 运费（元），0 = 包邮 */
  shipping: number;
  /** 商品金额达到多少元免运费；空 = 没有包邮门槛 */
  freeShipping?: number;
  /** 内置默认卖家 */
  builtin?: boolean;
  updatedAt?: number;
};

/** 内置默认卖家（2026-12 最新报价：4000 颗四档阶梯套餐 + 1200 颗单包 + 221 色套装）。price1200 是 1200 颗装的单价（1.26 / 1.5）。 */
export function builtinSeller(price1200: number = BASE_PRICE_1200): Seller {
  return {
    id: DEFAULT_SELLER_ID,
    name: "默认报价",
    note: "最新报价：4000 颗按 3/9/14/19 色阶梯套餐（¥11.88/¥28.98/¥41.33/¥54.15，同色多包算多色），1200 颗 ¥1.26/包，默认 221 色套装。",
    builtin: true,
    shipping: 0,
    packs: [
      {
        id: "p4000",
        beads: 4000,
        price: 3.96,
        scope: "A-M",
        stackable: true,
        tiers: DEFAULT_4000_TIERS.map((t) => ({ ...t }))
      },
      { id: "p1200", beads: 1200, price: price1200 }
    ],
    kits: [
      { id: "set-221-185", colors: 221, price: 185 },
      { id: "set-221-210", colors: 221, price: 210 }
    ]
  };
}

/** 运费：没有门槛就是固定运费；商品金额达到门槛免运费；商品为 0 不收运费。 */
export function shippingFor(seller: Pick<Seller, "shipping" | "freeShipping">, goods: number): number {
  if (!(goods > 0) || !(seller.shipping > 0)) return 0;
  if (seller.freeShipping != null && goods + 1e-9 >= seller.freeShipping) return 0;
  return seller.shipping;
}
