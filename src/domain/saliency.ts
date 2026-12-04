import { rgbToLab } from "./color";
import type { Lab, PaletteColor, Rgba } from "./types";

// 语义颜色保护：限色（maxColors）时，脸上的肤色、眼白/高光这类面积小但一眼就认得的颜色，
// 容易被大面积色块同化掉。这里只做“优先保留”：最多额外保护 2 个颜色（肤色 1、高光 1），
// 且只有区域占比够大、色板里确实没有近似色时才生效；保护的名额从最冗余的已选色里换，
// 不会挤掉主色，也不会增加色数。
//
// 肤色先验（CIE Lab，D65，与 color.ts 的 rgbToLab 一致）：
//   L 在 [38, 92]，色度 C=hypot(a,b) 在 [10, 48]，色相角 atan2(b,a) 在 [22°, 68°]（偏橙黄的暖色）。
//   它能覆盖大部分浅到中等的人类肤色与动漫常用的米色/肉色；
//   局限：木头、沙子、纸箱、橘色毛发同样落在这个窗口里（宁可多保一个色）；
//   深肤色（L<38）、偏粉的卡通肤色（色相角<22°）、强滤镜/偏色照片会漏检——漏检只意味着不做额外保护。
// 高光先验：L ≥ 88、色度 ≤ 14，且是 4 邻域连通的小块（≤ 有效格 3%，不碰画面边缘），
//   周围一圈有效格的平均 L 比它低至少 22（眼白、瞳孔高光、金属反光；大面积白底/白衣服不算）。
export const SKIN_RANGE = { lMin: 38, lMax: 92, chromaMin: 10, chromaMax: 48, hueMin: 22, hueMax: 68 } as const;
export const HIGHLIGHT_RANGE = { lMin: 88, chromaMax: 14, maxAreaShare: 0.03, ringDrop: 22 } as const;

export type SemanticFlags = {
  skin: Uint8Array;
  highlight: Uint8Array;
  opaqueCount: number;
};

export function isSkinLab(lab: Lab): boolean {
  const chroma = Math.hypot(lab.a, lab.b);
  if (lab.l < SKIN_RANGE.lMin || lab.l > SKIN_RANGE.lMax) return false;
  if (chroma < SKIN_RANGE.chromaMin || chroma > SKIN_RANGE.chromaMax) return false;
  const hue = (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
  return hue >= SKIN_RANGE.hueMin && hue <= SKIN_RANGE.hueMax;
}

export function markSemanticCells(cells: Array<Rgba | null>, width: number, height: number): SemanticFlags {
  const n = width * height;
  const skin = new Uint8Array(n);
  const candidate = new Uint8Array(n);
  const labs: Array<Lab | null> = new Array(n).fill(null);
  let opaqueCount = 0;
  for (let i = 0; i < n; i += 1) {
    const cell = cells[i];
    if (!cell) continue;
    opaqueCount += 1;
    const lab = rgbToLab(cell);
    labs[i] = lab;
    if (isSkinLab(lab)) skin[i] = 1;
    if (lab.l >= HIGHLIGHT_RANGE.lMin && Math.hypot(lab.a, lab.b) <= HIGHLIGHT_RANGE.chromaMax) candidate[i] = 1;
  }

  const highlight = new Uint8Array(n);
  const maxArea = Math.max(2, Math.floor(opaqueCount * HIGHLIGHT_RANGE.maxAreaShare));
  const seen = new Uint8Array(n);
  for (let start = 0; start < n; start += 1) {
    if (!candidate[start] || seen[start]) continue;
    const members: number[] = [start];
    seen[start] = 1;
    let touchesEdge = false;
    let lSum = 0;
    for (let head = 0; head < members.length; head += 1) {
      const i = members[head];
      const x = i % width;
      const y = (i - x) / width;
      lSum += labs[i]!.l;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
      for (const [dx, dy] of FOUR) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if (candidate[j] && !seen[j]) {
          seen[j] = 1;
          members.push(j);
        }
      }
    }
    if (touchesEdge || members.length > maxArea) continue;
    const inside = new Set(members);
    const ring = new Set<number>();
    let ringCells = 0;
    let ringOpaque = 0;
    let ringL = 0;
    for (const i of members) {
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (inside.has(j) || ring.has(j)) continue;
          ring.add(j);
          ringCells += 1;
          const lab = labs[j];
          if (lab) {
            ringOpaque += 1;
            ringL += lab.l;
          }
        }
      }
    }
    // 周围一圈至少 3/4 是有效格（不是漂在透明背景边上的白点），且明显更暗。
    if (ringOpaque < ringCells * 0.75 || ringOpaque === 0) continue;
    if (lSum / members.length - ringL / ringOpaque < HIGHLIGHT_RANGE.ringDrop) continue;
    for (const i of members) highlight[i] = 1;
  }
  return { skin, highlight, opaqueCount };
}

const FOUR: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export type ProtectionInput = {
  cells: Array<Rgba | null>;
  width: number;
  height: number;
  // 每格在完整色板中的最近色号（与 cells 对齐，透明格为 null）。
  nearestCodes: Array<string | null>;
  counts: Record<string, number>;
  chosen: PaletteColor[];
  colorByCode: Map<string, PaletteColor>;
  // 肤色区域至少占有效格的比例 / 高光至少占的比例（格数另有下限 3 / 2）。
  minSkinShare?: number;
  minHighlightShare?: number;
};

export const MAX_PROTECTED_EXTRA = 2;
const SKIN_REPRESENTED_DE = 10;
const HIGHLIGHT_REPRESENTED_DE = 8;
// 被牺牲的色用量不能超过被保护区域的 2 倍：只换掉“差不多一样小”的冗余色，不动明显更大的主色。
export const VICTIM_MAX_COUNT_RATIO = 2;

function isSemanticColor(color: PaletteColor): boolean {
  return isSkinLab(color.lab) || (color.lab.l >= HIGHLIGHT_RANGE.lMin && Math.hypot(color.lab.a, color.lab.b) <= HIGHLIGHT_RANGE.chromaMax);
}

function deltaE(a: Lab, b: Lab): number {
  return Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b);
}

function dominantCode(flags: Uint8Array, nearestCodes: Array<string | null>): { code: string; cells: number } | null {
  const tally = new Map<string, number>();
  let total = 0;
  for (let i = 0; i < flags.length; i += 1) {
    const code = nearestCodes[i];
    if (!flags[i] || !code) continue;
    tally.set(code, (tally.get(code) ?? 0) + 1);
    total += 1;
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [code, count] of tally) {
    if (count > bestCount) {
      best = code;
      bestCount = count;
    }
  }
  return best ? { code: best, cells: total } : null;
}

// 返回保护后的已选色（长度不变）。没有需要保护的就原样返回同一个数组。
export function protectSemanticColors(input: ProtectionInput): PaletteColor[] {
  const { chosen, colorByCode } = input;
  if (chosen.length < 3) return chosen;
  const flags = markSemanticCells(input.cells, input.width, input.height);
  const minSkin = Math.max(3, Math.ceil(flags.opaqueCount * (input.minSkinShare ?? 0.012)));
  const minHighlight = Math.max(2, Math.ceil(flags.opaqueCount * (input.minHighlightShare ?? 0.0025)));

  const wanted: Array<{ color: PaletteColor; threshold: number; cells: number }> = [];
  const skin = dominantCode(flags.skin, input.nearestCodes);
  if (skin && skin.cells >= minSkin) {
    const color = colorByCode.get(skin.code);
    if (color) wanted.push({ color, threshold: SKIN_REPRESENTED_DE, cells: skin.cells });
  }
  const highlight = dominantCode(flags.highlight, input.nearestCodes);
  if (highlight && highlight.cells >= minHighlight) {
    const color = colorByCode.get(highlight.code);
    // 保护色本身必须真是“亮白”（L≥90），灰色/米色不当高光。
    if (color && color.lab.l >= 90) wanted.push({ color, threshold: HIGHLIGHT_REPRESENTED_DE, cells: highlight.cells });
  }

  let result = chosen;
  const kept = new Set<string>();
  for (const { color, threshold, cells } of wanted.slice(0, MAX_PROTECTED_EXTRA)) {
    if (result.some((entry) => entry.code === color.code || deltaE(entry.lab, color.lab) < threshold)) {
      for (const entry of result) {
        if (entry.code === color.code || deltaE(entry.lab, color.lab) < threshold) kept.add(entry.code);
      }
      continue;
    }
    const nearestChosen = Math.min(...result.map((entry) => deltaE(entry.lab, color.lab)));
    // 牺牲最冗余的已选色：离其它已选色最近、且用量少的那个；
    // 只有它比新色更“可被替代”才换，已被保护的色和新色本身不动。
    let victim: PaletteColor | null = null;
    let victimScore = Infinity;
    let victimGap = Infinity;
    for (const entry of result) {
      if (kept.has(entry.code) || isSemanticColor(entry)) continue;
      if ((input.counts[entry.code] ?? 0) > cells * VICTIM_MAX_COUNT_RATIO) continue;
      let gap = Infinity;
      for (const other of result) {
        if (other !== entry) gap = Math.min(gap, deltaE(entry.lab, other.lab));
      }
      const score = Math.sqrt(input.counts[entry.code] ?? 0) * gap;
      if (score < victimScore) {
        victim = entry;
        victimScore = score;
        victimGap = gap;
      }
    }
    if (!victim || victimGap >= nearestChosen) continue;
    const dropped = victim;
    result = result.map((entry) => (entry === dropped ? color : entry));
    kept.add(color.code);
  }
  return result;
}
