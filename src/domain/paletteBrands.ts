import { ciede2000 } from "./color";
import { MARD_PALETTE, preparePalette } from "./palette";
import type { BeadMatrix, PaletteColor, PaletteSeed } from "./types";

export type BeadBrandId = "mard" | "artkal-s" | "perler" | "hama" | "coco";

export type BeadBrandDefinition = {
  id: BeadBrandId;
  name: string;
  beadSizeLabel: string;
  description: string;
  palette: PaletteColor[];
};

// 常用主流拼豆品牌代表色卡（用于跨品牌一键色号对照与换色）。
// MARD 使用完整的 291 色官方色卡；其余品牌内置高频标准色，所有转换均通过 CIEDE2000 计算感知最近色。
const PERLER_SEEDS: PaletteSeed[] = [
  { code: "P01", nameZh: "White", hex: "#F7F8F9" },
  { code: "P02", nameZh: "Cream", hex: "#EFE4C8" },
  { code: "P03", nameZh: "Yellow", hex: "#F4D03F" },
  { code: "P04", nameZh: "Orange", hex: "#F0782C" },
  { code: "P05", nameZh: "Red", hex: "#C62828" },
  { code: "P06", nameZh: "Bubblegum", hex: "#E57399" },
  { code: "P07", nameZh: "Purple", hex: "#6A4C93" },
  { code: "P08", nameZh: "Dark Blue", hex: "#1F4E8C" },
  { code: "P09", nameZh: "Light Blue", hex: "#4FA3D1" },
  { code: "P10", nameZh: "Dark Green", hex: "#1E6B45" },
  { code: "P11", nameZh: "Light Green", hex: "#6BBF59" },
  { code: "P12", nameZh: "Brown", hex: "#6B4423" },
  { code: "P17", nameZh: "Grey", hex: "#8B9196" },
  { code: "P18", nameZh: "Black", hex: "#1C1D20" },
  { code: "P20", nameZh: "Rust", hex: "#9E4624" },
  { code: "P21", nameZh: "Light Brown", hex: "#9E6E46" },
  { code: "P33", nameZh: "Peach", hex: "#F5C29B" },
  { code: "P35", nameZh: "Tan", hex: "#C8A47E" },
  { code: "P38", nameZh: "Magenta", hex: "#D63372" },
  { code: "P52", nameZh: "Pastel Blue", hex: "#85B8E0" },
  { code: "P53", nameZh: "Pastel Green", hex: "#98D49E" },
  { code: "P54", nameZh: "Pastel Lavender", hex: "#A58CC3" },
  { code: "P56", nameZh: "Pastel Yellow", hex: "#F8E88A" },
  { code: "P57", nameZh: "Cheddar", hex: "#F5A623" },
  { code: "P58", nameZh: "Toothpaste", hex: "#9ADBD2" },
  { code: "P59", nameZh: "Hot Coral", hex: "#F05454" },
  { code: "P60", nameZh: "Plum", hex: "#7B3A63" },
  { code: "P61", nameZh: "Kiwi Lime", hex: "#8BC34A" },
  { code: "P62", nameZh: "Turquoise", hex: "#179AA6" },
  { code: "P63", nameZh: "Blush", hex: "#F2A2A2" },
  { code: "P70", nameZh: "Periwinkle Blue", hex: "#6A85C6" },
  { code: "P79", nameZh: "Light Pink", hex: "#F6C2D2" },
  { code: "P80", nameZh: "Bright Green", hex: "#4CAF50" },
  { code: "P83", nameZh: "Pink", hex: "#E86E9A" },
  { code: "P85", nameZh: "Gold", hex: "#C99A3B" },
  { code: "P90", nameZh: "Butterscotch", hex: "#D68A38" },
  { code: "P91", nameZh: "Parrot Green", hex: "#1B8A6B" },
  { code: "P92", nameZh: "Dark Grey", hex: "#4D5359" },
  { code: "P96", nameZh: "Cranapple", hex: "#8B2635" },
  { code: "P98", nameZh: "Sand", hex: "#D9C39E" }
];

const ARTKAL_S_SEEDS: PaletteSeed[] = [
  { code: "S01", nameZh: "White", hex: "#FFFFFF" },
  { code: "S02", nameZh: "Cream", hex: "#F5E7C6" },
  { code: "S03", nameZh: "Yellow", hex: "#F7D332" },
  { code: "S04", nameZh: "Orange", hex: "#F27B29" },
  { code: "S05", nameZh: "Red", hex: "#D32F2F" },
  { code: "S06", nameZh: "Pink", hex: "#EC7BA0" },
  { code: "S07", nameZh: "Purple", hex: "#6F4E9E" },
  { code: "S08", nameZh: "Dark Blue", hex: "#1E4B8E" },
  { code: "S09", nameZh: "Light Blue", hex: "#5AB1DC" },
  { code: "S10", nameZh: "Green", hex: "#2E8B57" },
  { code: "S11", nameZh: "Light Green", hex: "#7CCF66" },
  { code: "S12", nameZh: "Brown", hex: "#6D4525" },
  { code: "S13", nameZh: "Black", hex: "#1B1C1E" },
  { code: "S14", nameZh: "Grey", hex: "#8D9399" },
  { code: "S15", nameZh: "Dark Grey", hex: "#50555B" },
  { code: "S16", nameZh: "Light Grey", hex: "#C9CFD4" },
  { code: "S21", nameZh: "Skin", hex: "#F6C8A4" },
  { code: "S22", nameZh: "Light Peach", hex: "#FBE0C9" },
  { code: "S24", nameZh: "Sand", hex: "#D9C19A" },
  { code: "S26", nameZh: "Light Brown", hex: "#A87449" },
  { code: "S28", nameZh: "Crimson", hex: "#9E1F32" },
  { code: "S31", nameZh: "Mint", hex: "#8CDAC8" },
  { code: "S32", nameZh: "Sky Blue", hex: "#8BC2EC" },
  { code: "S35", nameZh: "Lavender", hex: "#B39CD0" },
  { code: "S38", nameZh: "Pastel Pink", hex: "#F7C5D6" },
  { code: "S40", nameZh: "Pastel Yellow", hex: "#FAEC94" },
  { code: "S42", nameZh: "Coral", hex: "#F25C54" },
  { code: "S44", nameZh: "Teal", hex: "#148F99" },
  { code: "S46", nameZh: "Olive", hex: "#6E7F3A" },
  { code: "S48", nameZh: "Gold", hex: "#CFA03E" }
];

const HAMA_SEEDS: PaletteSeed[] = [
  { code: "H01", nameZh: "White", hex: "#F8F9FA" },
  { code: "H02", nameZh: "Cream", hex: "#F2E4C4" },
  { code: "H03", nameZh: "Yellow", hex: "#F5CE28" },
  { code: "H04", nameZh: "Orange", hex: "#EE7224" },
  { code: "H05", nameZh: "Red", hex: "#C8232C" },
  { code: "H06", nameZh: "Pink", hex: "#E5779B" },
  { code: "H07", nameZh: "Purple", hex: "#6B4A8E" },
  { code: "H08", nameZh: "Blue", hex: "#214D8F" },
  { code: "H09", nameZh: "Light Blue", hex: "#4D9DD1" },
  { code: "H10", nameZh: "Green", hex: "#227848" },
  { code: "H11", nameZh: "Light Green", hex: "#6EC060" },
  { code: "H12", nameZh: "Brown", hex: "#664022" },
  { code: "H17", nameZh: "Grey", hex: "#8A8F94" },
  { code: "H18", nameZh: "Black", hex: "#1D1E21" },
  { code: "H20", nameZh: "Reddish Brown", hex: "#944028" },
  { code: "H21", nameZh: "Light Brown", hex: "#A37248" },
  { code: "H22", nameZh: "Dark Red", hex: "#8C1E2B" },
  { code: "H26", nameZh: "Flesh", hex: "#F4C29F" },
  { code: "H27", nameZh: "Beige", hex: "#D8BE96" },
  { code: "H28", nameZh: "Dark Green", hex: "#195234" },
  { code: "H29", nameZh: "Claret", hex: "#8E2853" },
  { code: "H31", nameZh: "Turquoise", hex: "#1E96A4" },
  { code: "H43", nameZh: "Pastel Yellow", hex: "#F7EA96" },
  { code: "H44", nameZh: "Pastel Red", hex: "#F0706E" },
  { code: "H45", nameZh: "Pastel Purple", hex: "#A98FC4" },
  { code: "H46", nameZh: "Pastel Blue", hex: "#89BBE3" },
  { code: "H47", nameZh: "Pastel Green", hex: "#9AD59B" },
  { code: "H48", nameZh: "Pastel Pink", hex: "#F5BFD0" },
  { code: "H70", nameZh: "Light Grey", hex: "#C8CDD2" },
  { code: "H71", nameZh: "Dark Grey", hex: "#4B5056" }
];

// Coco / 漫漫与国内 MARD 色系高度对齐，保留独立品牌标识方便豆仓混装管理与跨品牌对照。
const COCO_PALETTE: PaletteColor[] = MARD_PALETTE.map((c) => ({
  ...c,
  brand: "Coco/漫漫"
}));

export const BEAD_BRANDS: ReadonlyArray<BeadBrandDefinition> = [
  {
    id: "mard",
    name: "MARD 官方色卡（291 色）",
    beadSizeLabel: "2.6mm / 5mm",
    description: "默认主力色卡，覆盖全套 A~H、M 系列 291 色。",
    palette: MARD_PALETTE
  },
  {
    id: "coco",
    name: "Coco / 漫漫（兼容 MARD 编号）",
    beadSizeLabel: "2.6mm",
    description: "国内常见 2.6mm 软豆色系，与 MARD 编号一致。",
    palette: COCO_PALETTE
  },
  {
    id: "artkal-s",
    name: "Artkal S/C 系列（常用色）",
    beadSizeLabel: "5mm / 2.6mm",
    description: "Artkal 常用色号映射，通过 CIEDE2000 自动匹配最接近色。",
    palette: preparePalette(ARTKAL_S_SEEDS)
  },
  {
    id: "perler",
    name: "Perler 经典色卡（常用色）",
    beadSizeLabel: "5mm",
    description: "北美 Perler 经典色号映射，支持与 MARD 互转。",
    palette: preparePalette(PERLER_SEEDS)
  },
  {
    id: "hama",
    name: "Hama 经典色卡（常用色）",
    beadSizeLabel: "5mm / 2.5mm",
    description: "欧洲 Hama 经典色号映射，支持与 MARD 互转。",
    palette: preparePalette(HAMA_SEEDS)
  }
];

export function getBeadBrand(brandId: BeadBrandId): BeadBrandDefinition {
  return BEAD_BRANDS.find((b) => b.id === brandId) ?? BEAD_BRANDS[0];
}

export type BrandColorMatch = {
  sourceCode: string;
  targetCode: string;
  targetName: string;
  targetHex: string;
  deltaE: number;
};

/** 基于 CIEDE2000 查找某个色号在目标品牌中最接近的色号。 */
export function findBrandEquivalent(
  sourceColor: PaletteColor,
  targetBrandId: BeadBrandId
): BrandColorMatch {
  const targetBrand = getBeadBrand(targetBrandId);
  let best = targetBrand.palette[0];
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const candidate of targetBrand.palette) {
    const d = ciede2000(sourceColor.lab, candidate.lab);
    if (d < bestDelta) {
      bestDelta = d;
      best = candidate;
    }
  }
  return {
    sourceCode: sourceColor.code,
    targetCode: best.code,
    targetName: best.nameZh,
    targetHex: best.hex,
    deltaE: Math.round(bestDelta * 10) / 10
  };
}

/** 批量生成整张图纸色号到目标品牌的对照映射表与转换后矩阵。 */
export function mapMatrixToBrand(
  matrix: BeadMatrix,
  sourcePalette: PaletteColor[],
  targetBrandId: BeadBrandId
): { matrix: BeadMatrix; mapping: Record<string, BrandColorMatch> } {
  const byCode = new Map(sourcePalette.map((c) => [c.code, c]));
  const mapping: Record<string, BrandColorMatch> = {};
  const mappedMatrix: BeadMatrix = matrix.map((row) =>
    row.map((code) => {
      if (!code) return null;
      let match = mapping[code];
      if (!match) {
        const src = byCode.get(code);
        if (!src) return code;
        match = findBrandEquivalent(src, targetBrandId);
        mapping[code] = match;
      }
      return match.targetCode;
    })
  );
  return { matrix: mappedMatrix, mapping };
}
