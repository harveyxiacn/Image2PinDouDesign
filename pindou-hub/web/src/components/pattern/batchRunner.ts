// 批量队列的运行器：模块级单例（切换页签/进入检查视图时队列和进度都不丢），一次只识别一张（OCR 很重）。
import { useSyncExternalStore } from "react";
import { countsEqual } from "../../lib/matrixEdit";
import { analyzePattern } from "../../lib/recognize/assistant";
import type { AnalyzeResult } from "../../lib/recognize/types";
import { imageContentId, loadPixelSource, saveImage } from "../../lib/images";
import { getSnapshot } from "../../lib/db";
import { colorOf } from "../../lib/palette";
import { aiVision, hubInfo } from "../../lib/sync";
import { reduceBatch, nextWaiting, savedName, type BatchAction, type BatchItem } from "../../lib/batch";
import type { PatternStatus } from "../../lib/model";
import { createPattern } from "./save";
import { effectiveKitId, planKitMap } from "../../lib/kitMap";
import { kitFinalizer } from "./stockRecolorApply";
import { parseTags } from "./SaveForm";

let items: BatchItem[] = [];
const subs = new Set<() => void>();
export const batchStore = {
  get: () => items,
  subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
  dispatch(a: BatchAction) { const next = reduceBatch(items, a); if (next !== items) { items = next; subs.forEach((f) => f()); } }
};
export const useBatch = () => useSyncExternalStore(batchStore.subscribe, batchStore.get);

/** 批量保存用哪个套装拼（默认全家套装，缺省 MARD 221 色）；map = 保存时把套装外的颜色换成套装颜色。识别引擎要用套装时读 batchKitId()。 */
let batchKitPick: string | null = null;
let batchKitMap = true;
export function batchKitId(): string { return effectiveKitId(null, { kitId: batchKitPick ?? getSnapshot().prefs.kitId }); }
export function batchKitMapping(): boolean { return batchKitMap; }
export function setBatchKit(kitId: string | null, map?: boolean) { batchKitPick = kitId; if (map !== undefined) batchKitMap = map; subs.forEach((f) => f()); }

let current: { id: string; ctl: AbortController } | null = null;
let pumping = false;

function sanitizeAiCounts(raw: Record<string, number> | undefined): Record<string, number> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const code = k.trim().toUpperCase();
    const n = Math.round(Number(v));
    if (colorOf(code) && Number.isFinite(n) && n > 0 && n < 500_000) {
      out[code] = n;
    }
  }
  return out;
}

function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

/** 队列里只保留展示和保存要用的字段，释放簇/墨迹等大数组 */
function slim(res: AnalyzeResult): AnalyzeResult {
  if (!res.grid) return res;
  const { clusters: _c, cellInk: _i, cellCluster: _k, ...grid } = res.grid;
  return { ...res, grid };
}

async function runOne(it: BatchItem) {
  const ctl = new AbortController();
  current = { id: it.id, ctl };
  batchStore.dispatch({ type: "start", id: it.id });
  try {
    // 查重：图库里已经有同样内容（同一套存储规格的 SHA-256）就不重复识别；用户可点“仍然识别”强制跑
    if (!it.force) {
      const contentId = await imageContentId(it.file);
      if (getSnapshot().images.some((img) => img.id === contentId && !img.deleted)) {
        batchStore.dispatch({ type: "duplicate", id: it.id, imageId: contentId });
        return;
      }
    }
    const px = await loadPixelSource(it.file, 2400);
    const full = await loadPixelSource(it.file, 5000).catch(() => null);
    if (ctl.signal.aborted) return;
    const res = await analyzePattern(px, {
      region: null, ocr: true, legendOcr: true, cellCodes: true, treatBackgroundAsEmpty: true, signal: ctl.signal, kitId: batchKitId(),
      ocrSource: full && full.width > px.width ? full : undefined,
      onProgress: (step) => batchStore.dispatch({ type: "step", id: it.id, step })
    });
    // 低置信度或未读出色号时，若本地 Hub 配置了视觉模型（Ollama / OpenAI Vision），自动触发二次复核。
    let finalRes = res;
    const verifiedUsage = res.legend?.verifiedPrint && countsEqual(res.counts, res.legend.counts);
    const gridConflict = res.diff.some(item => item.grid !== item.legend);
    if ((!verifiedUsage || gridConflict) && !ctl.signal.aborted && (res.confidence < 0.72 || Object.keys(res.counts).length === 0)) {
      try {
        const info = await hubInfo();
        if (info?.ai?.available && !ctl.signal.aborted) {
          batchStore.dispatch({
            type: "step",
            id: it.id,
            step: { id: "ai-vision", label: "视觉模型复核", status: "ok", detail: `置信度偏低，自动调用 ${info.ai.model} 复核…` }
          });
          const b64 = await fileToBase64(it.file);
          const hint = Object.keys(res.counts).length ? `启发式初判：${JSON.stringify(res.counts)}` : "";
          const ai = await aiVision(b64, hint);
          const aiCounts = sanitizeAiCounts(ai.result?.counts);
          if (verifiedUsage && Object.keys(aiCounts).length && !ctl.signal.aborted) {
            const agrees = countsEqual(aiCounts, res.counts);
            finalRes = { ...res, steps: [...res.steps, {
              id: "ai-vision", label: "视觉模型复核", status: agrees ? "ok" : "warn",
              detail: agrees ? "视觉模型与印刷清单逐色一致" : "视觉复核与印刷清单存在差异，请对照图纸核对后保存"
            }] };
          } else if (Object.keys(aiCounts).length > 0 && !ctl.signal.aborted) {
            finalRes = {
              ...res,
              counts: aiCounts,
              method: "ai",
              confidence: Math.max(res.confidence, 0.78),
              steps: [
                ...res.steps,
                { id: "ai-vision", label: "视觉模型复核", status: "ok", detail: `${ai.model} 自动复核完成：${Object.keys(aiCounts).length} 色` }
              ]
            };
          }
        }
      } catch {
        // AI 复核失败不影响本地启发式结果
      }
    }
    if (!ctl.signal.aborted) batchStore.dispatch({ type: "finish", id: it.id, result: slim(finalRes) });
  } catch (e) {
    if (!ctl.signal.aborted) batchStore.dispatch({ type: "fail", id: it.id, error: e instanceof Error ? e.message : "识别失败" });
  } finally {
    if (current?.id === it.id) current = null;
  }
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const it = nextWaiting(batchStore.get());
      if (!it) break;
      await runOne(it);
    }
  } finally { pumping = false; }
}

export function enqueue(files: File[]) { batchStore.dispatch({ type: "add", files }); void pump(); }
export function cancelRemaining() { batchStore.dispatch({ type: "cancelAll" }); current?.ctl.abort(); }
export function retryItem(id: string) { batchStore.dispatch({ type: "retry", id }); void pump(); }

/** 保存一张识别结果到图库（与单张识别保存方式一致：原图入库 + 图案记录） */
export async function saveItem(it: BatchItem, status: PatternStatus): Promise<string | null> {
  const res = it.result;
  if (!res || it.savedId || !Object.keys(res.counts).length) return null;
  const meta = await saveImage(it.file, it.file.name || it.name, "source");
  const method = res.method === "none" ? "manual" : res.method;
  const kitId = batchKitId();
  const plan = batchKitMap ? planKitMap({ counts: res.counts, matrix: res.grid?.matrix }, kitId) : null;
  const p = await createPattern(
    { name: savedName(it), tags: parseTags(it.tag), status, copies: 1 },
    {
      kind: "recognized", method, buildKitId: kitId, finalize: kitFinalizer(plan),
      counts: res.counts, imageId: meta.id, width: res.grid?.grid.cols, height: res.grid?.grid.rows,
      matrix: res.grid?.matrix, confidence: res.confidence, colorMatch: res.colorMatch,
      statedTotal: res.legend?.statedTotal ?? undefined, legendCorrections: res.legendCorrections,
      recognitionLegend: res.legend?.counts, recognitionLegendVerified: res.legend?.verifiedPrint,
      recognitionGrid: it.originalUsage ? it.originalUsage.grid : res.grid?.counts,
      recognitionCounts: it.originalUsage?.adopted ?? res.adoptedBaseline ?? res.counts,
      reviewReasons: it.reasons.length ? it.reasons : undefined, verifiedAt: it.verifiedAt
    }
  );
  batchStore.dispatch({ type: "saved", id: it.id, patternId: p.id });
  return p.id;
}

/** 不是图纸的图：保留原图、存成“收藏”，不进入采购。 */
export async function saveIdea(it: BatchItem): Promise<string | null> {
  if (it.savedId || (it.state !== "notchart" && it.state !== "done")) return null;
  const meta = await saveImage(it.file, it.file.name || it.name, "source");
  const p = await createPattern(
    { name: savedName(it), tags: parseTags(it.tag), status: "idea", copies: 1 },
    { kind: "recognized", method: "manual", counts: {}, imageId: meta.id }
  );
  batchStore.dispatch({ type: "saved", id: it.id, patternId: p.id });
  return p.id;
}
