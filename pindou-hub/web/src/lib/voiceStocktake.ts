// 语音 / 自然语言快速盘点解析器：
// 支持如“A1 剩 300，H7 1200，C9 没了，E5 还有 500”或语音同音误识（如“埃一 300”、“黑七 800”）。
import { colorOf } from "./palette";

export type VoiceStocktakeItem = {
  code: string;
  qty: number;
  raw: string;
};

const LETTER_ALIASES: Array<[RegExp, string]> = [
  [/埃|爱|哎/g, "A"],
  [/逼|比|必/g, "B"],
  [/西|希|吸/g, "C"],
  [/弟|地|第/g, "D"],
  [/亿|伊/g, "E"],
  [/艾夫|爱夫/g, "F"],
  [/鸡|机|吉/g, "G"],
  [/艾尺|黑/g, "H"],
  [/艾姆|爱姆/g, "M"]
];

const CN_DIGITS: Record<string, string> = {
  "零": "0", "〇": "0", "一": "1", "二": "2", "两": "2", "三": "3", "四": "4",
  "五": "5", "六": "6", "七": "7", "八": "8", "九": "9"
};

function normalizeVoiceText(input: string): string {
  let s = input.toUpperCase();
  for (const [re, letter] of LETTER_ALIASES) {
    s = s.replace(re, letter);
  }
  // 将色号后面紧跟的一位/两位中文数字替换为阿拉伯数字（如 A一 -> A1, H七 -> H7）
  s = s.replace(/([A-HM])([一二三四五六七八九])([零一二三四五六七八九])?/g, (_, l: string, d1: string, d2?: string) => {
    return l + (CN_DIGITS[d1] ?? d1) + (d2 ? (CN_DIGITS[d2] ?? d2) : "");
  });
  return s;
}

/**
 * 解析一段语音或手写盘点文本，返回去重后的（色号 → 实盘颗数）列表；重复提及同一色号时以后说的为准。
 */
export function parseVoiceStocktake(input: string): VoiceStocktakeItem[] {
  const normalized = normalizeVoiceText(input);
  const segments = normalized
    .split(/[，,。；;\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const byCode = new Map<string, VoiceStocktakeItem>();
  // 在每个片段中允许包含多个“色号 + 数量”对
  const pairRe = /\b([A-HM]\d{1,2})\s*(?:剩下?|还有|实盘|为|是|=|:|：)?\s*(\d+|没了|没有了?|无货|空了?|缺货|零|0)\s*(?:颗|粒|个)?/g;

  for (const seg of segments) {
    let m: RegExpExecArray | null;
    pairRe.lastIndex = 0;
    while ((m = pairRe.exec(seg)) !== null) {
      const code = m[1].toUpperCase();
      if (!colorOf(code)) continue;
      const valRaw = m[2];
      const qty = /^\d+$/.test(valRaw) ? Math.max(0, Math.min(999999, Number.parseInt(valRaw, 10))) : 0;
      byCode.set(code, { code, qty, raw: m[0].trim() });
    }
  }
  return [...byCode.values()];
}
