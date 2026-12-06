// 近白色号的格内字形（H2 / H9 / H1 / H4…）在小格子里最容易读串。图例里常常没有“纯白”色块（白豆的色块和纸一样白，看不见），
// 而别的近白色号（浅灰 H10、象牙白 H12…）一定有自己的色块。所以：纸白色的颜色簇，字形读成了“图例里没有色块的近白色号”时，
// 那个读法多半是 H2 被读歪——改回 H2（簇颜色离 H2 不比离读到的色号更远时），否则放弃这票、交给颜色匹配。
import { ciede2000, rgbToHex, rgbToLab } from "@engine/color";
import { MARD_PALETTE } from "@engine/palette";
import type { CellColorStat, ColorCluster } from "./types";

const PAL = new Map(MARD_PALETTE.map((c) => [c.code, c]));
const chroma = (l: { a: number; b: number }) => Math.hypot(l.a, l.b);
const isNearWhite = (l: { l: number; a: number; b: number }) => l.l >= 85 && chroma(l) <= 10;
/** 纸白：比近白色号更白、更中性的颜色簇。 */
const isPaperWhite = (l: { l: number; a: number; b: number }) => l.l >= 94 && chroma(l) <= 6;
const PURE_WHITE = new Set(["H2", "H1"]);

/**
 * @param legendNearWhite 图例里读到的近白色号（有色块的）
 * 返回被改写 / 放弃的票数。就地修改 votes。
 */
export function coerceInvisibleWhiteVotes(clusters: ColorCluster[], votes: Record<number, string>, legendNearWhite: Iterable<string>, confirmed?: Readonly<Record<number, string>>): number {
  const inLegend = new Set(legendNearWhite);
  if (!inLegend.size) return 0; // 图例里一个近白色块都没读到：没有依据，不动
  const h2 = PAL.get("H2");
  if (!h2) return 0;
  let changed = 0;
  for (const [idStr, code] of Object.entries(votes)) {
    if (confirmed?.[Number(idStr)] === code) continue;
    const cluster = clusters.find((c) => c.id === Number(idStr));
    const pal = PAL.get(code);
    if (!cluster || !pal || PURE_WHITE.has(code) || inLegend.has(code)) continue;
    if (!isNearWhite(pal.lab)) continue;
    const lab = rgbToLab(cluster.rgb);
    if (!isPaperWhite(lab)) continue;
    if (ciede2000(lab, h2.lab) <= ciede2000(lab, pal.lab)) votes[Number(idStr)] = "H2"; else delete votes[Number(idStr)];
    changed += 1;
  }
  return changed;
}

const hexRgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });

/**
 * 和纸面底色差不多白的豆子（白豆的色块与纸一样白）：颜色匹配常把它们叫成 H9 / H1 这类“更灰 / 更亮一点”的近白色号。
 * 簇颜色叫了图例里没有色块的近白色号 → 在 {纸白 = H2} 与 图例里近白色块的实际颜色 里挑最近的；挑到纸白就改叫 H2，并就地改矩阵和用量。
 * 返回改名的格数。
 */
export function renamePaperWhiteToH2(
  reading: { matrix: Array<Array<string | null>>; counts: Record<string, number>; colors?: CellColorStat[]; grid: { cols: number }; clusters?: ColorCluster[]; backgroundHex: string | null },
  legendCodes: Iterable<string>,
  legendColors: Record<string, { r: number; g: number; b: number }> = {},
  confirmed?: Readonly<Record<number, string>>
): number {
  if (!reading.backgroundHex || !reading.clusters) return 0;
  const inLegend = new Set(legendCodes);
  const bg = rgbToLab(hexRgb(reading.backgroundHex));
  if (!isPaperWhite(bg)) return 0;
  const chips = [...inLegend].flatMap((code) => {
    const rgb = legendColors[code] ?? PAL.get(code)?.rgb;
    const lab = rgb ? rgbToLab(rgb) : null;
    return lab && isNearWhite(lab) ? [lab] : [];
  });
  let moved = 0, red = 0, green = 0, blue = 0, error = 0;
  for (const c of reading.clusters) {
    const code = c.code ?? c.colorCode;
    const pal = PAL.get(code);
    if (c.empty || !pal || code === "H2" || inLegend.has(code) || confirmed?.[c.id] === code || !isNearWhite(pal.lab)) continue;
    const lab = rgbToLab(c.rgb);
    const dPaper = ciede2000(lab, bg);
    if (dPaper > 7 || lab.l < 90) continue;
    if (chips.some((chip) => ciede2000(lab, chip) < dPaper)) continue; // 更像某个近白色块（如灰白 H10）：不是纸白
    let changed = 0;
    for (const idx of c.cells) {
      const row = Math.floor(idx / reading.grid.cols), col = idx % reading.grid.cols;
      if (reading.matrix[row]?.[col] !== code) continue;
      reading.matrix[row][col] = "H2";
      reading.counts[code] = (reading.counts[code] ?? 0) - 1;
      reading.counts.H2 = (reading.counts.H2 ?? 0) + 1;
      changed += 1;
    }
    if (!changed) continue;
    moved += changed;
    red += changed * c.rgb.r; green += changed * c.rgb.g; blue += changed * c.rgb.b;
    error += changed * ciede2000(lab, PAL.get("H2")!.lab);
    if (reading.counts[code] === 0) delete reading.counts[code];
    c.code = "H2";
  }
  if (moved && reading.colors) {
    const existing = reading.colors.find((c) => c.code === "H2");
    if (existing) {
      const rgb = hexRgb(existing.sampleHex);
      red += existing.count * rgb.r; green += existing.count * rgb.g; blue += existing.count * rgb.b;
      error += existing.count * existing.deltaE;
    }
    const count = reading.counts.H2;
    const white = { code: "H2", count, sampleHex: rgbToHex({ r: red / count, g: green / count, b: blue / count }), deltaE: error / count };
    reading.colors = [...reading.colors.filter((c) => c.code !== "H2" && reading.counts[c.code] > 0).map((c) => ({ ...c, count: reading.counts[c.code] })), white]
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  }
  return moved;
}
