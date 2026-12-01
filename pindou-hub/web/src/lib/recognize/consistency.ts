// 识别结果的“自洽度”：不看真值，只看流水线自己已经读到的证据是否互相对得上。
// 抬头尺寸 vs 检测网格、图上标注总数 vs 最终总数、图例合计 vs 标注总数、图例逐色数量 vs 网格数量、网格置信度、格内色号读出比例。
// 纯函数、零依赖；分数低时在步骤里提醒用户对照原图核对。（评测里试过“分数低就换一种方式重读并择优”：平滑 / 关高清化后重读比第一遍更差的更多，已放弃，见交接说明。）
import type { AnalyzeResult, Counts } from "./types";

export type ConsistencyInput = {
  headerCols?: number | null;
  headerRows?: number | null;
  headerTotal?: number | null;
  cols?: number | null;
  rows?: number | null;
  gridScore?: number | null;
  /** 图例里读到的“总计”（statedTotal） */
  statedTotal?: number | null;
  legendCounts?: Counts | null;
  /** 最终用量，带白圈口径（与图上标注的总数同一口径） */
  counts: Counts;
  cellRead?: number | null;
  cellClusters?: number | null;
};

export type ConsistencyReport = {
  /** 0–1；没有任何可用检查时为 null */
  score: number | null;
  passed: string[];
  failed: string[];
};

const sum = (c: Counts | null | undefined) => Object.values(c ?? {}).reduce((a, b) => a + b, 0);

export function consistency(inp: ConsistencyInput): ConsistencyReport {
  const passed: string[] = [];
  const failed: string[] = [];
  let wOk = 0, wAll = 0;
  const check = (name: string, weight: number, ok: boolean | null) => {
    if (ok === null) return;
    wAll += weight;
    if (ok) { wOk += weight; passed.push(name); } else failed.push(name);
  };
  const total = sum(inp.counts);
  const stated = inp.headerTotal && inp.headerTotal > 0 ? inp.headerTotal : inp.statedTotal && inp.statedTotal > 0 ? inp.statedTotal : null;

  const hc = inp.headerCols && inp.headerCols > 0 ? inp.headerCols : 0;
  const hr = inp.headerRows && inp.headerRows > 0 ? inp.headerRows : 0;
  check("尺寸与图上标注一致", 3, (hc || hr) && inp.cols && inp.rows ? (!hc || hc === inp.cols) && (!hr || hr === inp.rows) : null);
  check("总数与图上标注一致", 3, stated && total > 0 ? Math.abs(total - stated) / stated <= 0.01 : null);

  const lg = inp.legendCounts && Object.keys(inp.legendCounts).length >= 2 ? inp.legendCounts : null;
  if (lg) {
    const ref = stated ?? (total > 0 ? total : null);
    check("图例合计与总数一致", 2, ref ? Math.abs(sum(lg) - ref) / ref <= 0.03 : null);
    const codes = Object.keys(lg);
    const agree = codes.filter((c) => Math.abs((inp.counts[c] ?? 0) - lg[c]) <= Math.max(3, 0.05 * lg[c])).length;
    check("图例逐色数量与网格一致", 2, agree / codes.length >= 0.7);
  }
  check("网格规整", 1, inp.gridScore != null ? inp.gridScore >= 0.6 : null);
  check("格内色号读出", 1, inp.cellClusters && inp.cellClusters > 0 && inp.cellRead != null ? inp.cellRead / inp.cellClusters >= 0.7 : null);
  return { score: wAll > 0 ? wOk / wAll : null, passed, failed };
}

/** 从识别结果取证据（计数换回带白圈口径，和图上标注的总数同一口径）。 */
export function consistencyOf(res: AnalyzeResult): ConsistencyReport {
  const wr = res.whiteRing;
  const counts: Counts = { ...res.counts };
  if (wr?.applied) for (const [k, v] of Object.entries(wr.countsDelta)) counts[k] = (counts[k] ?? 0) + v;
  return consistency({
    headerCols: res.header?.cols, headerRows: res.header?.rows, headerTotal: res.header?.total,
    cols: res.grid?.grid.cols, rows: res.grid?.grid.rows, gridScore: res.grid?.grid.score,
    statedTotal: res.legend?.statedTotal, legendCounts: res.legend?.counts, counts,
    cellRead: res.cellCodeStats?.read, cellClusters: res.cellCodeStats?.clusters
  });
}
