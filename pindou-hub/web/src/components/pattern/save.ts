import { putRecords } from "../../lib/db";
import { encodeMatrix } from "../../lib/matrix";
import { uid, type CountMethod, type Counts, type Pattern, type PatternKind } from "../../lib/model";
import type { SaveValues } from "./SaveForm";

export function cleanCounts(counts: Counts): Counts {
  const out: Counts = {};
  for (const [code, n] of Object.entries(counts)) if (n > 0) out[code] = Math.round(n);
  return out;
}

/** 识别证据允许真实的 0，不能用 cleanCounts（它会把 0 当成未采用删掉）。 */
function copyEvidenceCounts(counts: Counts | undefined): Counts | undefined {
  if (!counts) return undefined;
  const out: Counts = {};
  for (const [code, n] of Object.entries(counts)) if (Number.isSafeInteger(n) && n >= 0) out[code] = n;
  return Object.keys(out).length ? out : undefined;
}

export async function createPattern(values: SaveValues, extra: {
  kind: PatternKind; method: CountMethod; counts: Counts; imageId?: string; previewId?: string;
  width?: number; height?: number; matrix?: Pattern["matrix"]; confidence?: number; colorMatch?: number;
  reviewReasons?: string[]; verifiedAt?: number; statedTotal?: number;
  /** 保存时冻结的原图识别证据；后续编辑/换色不覆盖。 */
  recognitionLegend?: Counts; recognitionGrid?: Counts; recognitionCounts?: Counts; recognitionLegendVerified?: boolean;
  /** 人工图例校正，保留原 OCR / 校正前采用量，供重开和导出复核。 */
  legendCorrections?: Pattern["legendCorrections"];
  /** 这张图纸用哪个套装拼（见 lib/kitMap.ts） */
  buildKitId?: string;
  /** 写入前再加工一次（识别保存时按套装换色用）；失败就整体不保存 */
  finalize?: (pattern: Pattern) => Promise<Pattern>;
}): Promise<Pattern> {
  const now = Date.now();
  let pattern: Pattern = {
    id: uid("p"), name: values.name, kind: extra.kind, method: extra.method,
    imageId: extra.imageId, previewId: extra.previewId, width: extra.width, height: extra.height,
    matrixRle: extra.matrix?.length ? encodeMatrix(extra.matrix) : undefined,
    counts: cleanCounts(extra.counts), confidence: extra.confidence, colorMatch: extra.colorMatch,
    reviewReasons: extra.reviewReasons, legendCorrections: extra.legendCorrections, verifiedAt: extra.verifiedAt, statedTotal: extra.statedTotal, buildKitId: extra.buildKitId,
    recognitionLegend: copyEvidenceCounts(extra.recognitionLegend),
    recognitionGrid: copyEvidenceCounts(extra.recognitionGrid),
    recognitionCounts: copyEvidenceCounts(extra.recognitionCounts),
    recognitionLegendVerified: extra.recognitionLegendVerified || undefined,
    status: values.status, copies: values.copies, tags: values.tags, notes: "", createdAt: now, updatedAt: now
  };
  if (extra.finalize) pattern = await extra.finalize(pattern);
  await putRecords("patterns", [pattern]);
  return pattern;
}
