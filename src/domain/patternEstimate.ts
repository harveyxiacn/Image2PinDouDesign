// 制作预估：把“用豆统计”翻译成开工前真正关心的数字——要多久、买几包、会多出多少。
// 包装与速度都是常见规格的估算，不替代卖家的实际报价；界面上要标明“估算”。

export type BeadCounts = Record<string, number>;

export const PACK_SIZES = [500, 1200, 4000] as const;
export type PackSize = (typeof PACK_SIZES)[number];

/** 拼豆速度（颗/分钟）：5 mm 豆更大、拿取更慢；含挑色与对格。 */
export const BEADS_PER_MINUTE: Record<2.6 | 5, number> = {
  2.6: 22,
  5: 16
};

const COLOR_SETUP_MINUTES = 0.4;
const BOARD_SETUP_MINUTES = 2;

export type PackPlan = {
  packs: Record<PackSize, number>;
  bought: number;
  overage: number;
};

/** 最少多买（其次最少包数）的包装组合：500 颗包保证多买永远小于 500。 */
export function choosePacks(need: number): PackPlan {
  const packs: Record<PackSize, number> = { 500: 0, 1200: 0, 4000: 0 };
  const target = Math.max(0, Math.round(need));
  if (target === 0) return { packs, bought: 0, overage: 0 };

  // 目标上界：用 500 颗包补满时最多多买 499 颗，因此最优解一定落在 [target, target+499]。
  const limit = target + 499;
  const best = new Int32Array(limit + 1).fill(0x7fffffff);
  const choice = new Int8Array(limit + 1).fill(-1);
  best[0] = 0;
  for (let total = 0; total <= limit; total += 1) {
    if (best[total] === 0x7fffffff) continue;
    for (let index = 0; index < PACK_SIZES.length; index += 1) {
      const next = total + PACK_SIZES[index];
      if (next > limit) continue;
      if (best[total] + 1 < best[next]) {
        best[next] = best[total] + 1;
        choice[next] = index;
      }
    }
  }

  let bought = target;
  while (bought <= limit && best[bought] === 0x7fffffff) bought += 1;
  if (bought > limit) {
    // 理论上不会发生；保底用 500 颗包。
    const count = Math.ceil(target / 500);
    return { packs: { 500: count, 1200: 0, 4000: 0 }, bought: count * 500, overage: count * 500 - target };
  }

  let cursor = bought;
  while (cursor > 0) {
    const index = choice[cursor];
    if (index < 0) break;
    packs[PACK_SIZES[index]] += 1;
    cursor -= PACK_SIZES[index];
  }

  return { packs, bought, overage: bought - target };
}

export type PatternEstimateOptions = {
  width?: number;
  height?: number;
  /** 单板针数；缺省时按 1 块板计算。 */
  pins?: number;
  /** 拼豆规格（毫米），默认 2.6。 */
  pitch?: 2.6 | 5;
};

export type PatternEstimateRow = {
  code: string;
  need: number;
  plan: PackPlan;
};

export type PatternEstimate = {
  totalBeads: number;
  colors: number;
  width: number;
  height: number;
  boards: number;
  minutes: number;
  rows: PatternEstimateRow[];
  totalPacks: number;
  totalBought: number;
  overage: number;
  byPack: Record<PackSize, number>;
};

export function estimatePattern(
  counts: BeadCounts,
  options: PatternEstimateOptions = {}
): PatternEstimate {
  const pitch = options.pitch === 5 ? 5 : 2.6;
  const width = Math.max(0, Math.round(options.width ?? 0));
  const height = Math.max(0, Math.round(options.height ?? 0));
  const pins = Math.max(1, Math.round(options.pins ?? 0)) || 1;

  const rows: PatternEstimateRow[] = Object.entries(counts)
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .map(([code, count]) => ({ code, need: Math.round(count), plan: choosePacks(count) }))
    .sort((a, b) => b.need - a.need || a.code.localeCompare(b.code));

  const totalBeads = rows.reduce((sum, row) => sum + row.need, 0);
  const totalPacks = rows.reduce((sum, row) => sum + Object.values(row.plan.packs).reduce((s, n) => s + n, 0), 0);
  const totalBought = rows.reduce((sum, row) => sum + row.plan.bought, 0);
  const byPack: Record<PackSize, number> = { 500: 0, 1200: 0, 4000: 0 };
  for (const row of rows) {
    for (const size of PACK_SIZES) byPack[size] += row.plan.packs[size];
  }

  const boards = width > 0 && height > 0
    ? Math.ceil(width / pins) * Math.ceil(height / pins)
    : rows.length > 0 ? 1 : 0;
  // 主体拼装 + 换色准备 + 板位摆放；只是估算，不含熨烫和返工。
  const minutes = totalBeads > 0
    ? totalBeads / BEADS_PER_MINUTE[pitch] + rows.length * COLOR_SETUP_MINUTES + boards * BOARD_SETUP_MINUTES
    : 0;

  return {
    totalBeads,
    colors: rows.length,
    width,
    height,
    boards,
    minutes,
    rows,
    totalPacks,
    totalBought,
    overage: totalBought - totalBeads,
    byPack
  };
}
