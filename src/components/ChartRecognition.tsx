import { useEffect, useMemo, useRef, useState } from "react";
import { imageFileToPixelSource } from "../domain/image";
import { csvCell, downloadTextFile } from "../domain/exporters";
import { MARD_PALETTE } from "../domain/palette";
import { compareColorCodes } from "../domain/sheetLayout";
import { decodeJpegPixels, downscaleArea } from "../../pindou-hub/web/src/lib/jpegDecode";
import type { AnalyzeResult } from "../../pindou-hub/web/src/lib/recognize/types";
import { selectResultReviewRows } from "../../pindou-hub/web/src/lib/recognize/reviewEvidence";
import ReviewFilter from "./ReviewFilter";
import LegendCorrectionEditor from "../../pindou-hub/web/src/components/pattern/LegendCorrectionEditor";
import { legendCorrectionReasons, setLegendCorrection, undoAllLegendCorrections, undoLegendCorrection, type LegendCorrections } from "../../pindou-hub/web/src/lib/recognize/legendCorrection";
import "./ChartRecognition.css";

type Sort = "code" | "quantity";

const byCode = new Map(MARD_PALETTE.map(color => [color.code, color]));
const totalOf = (counts: Record<string, number>) => Object.values(counts).reduce((total, count) => total + count, 0);

/**
 * The recognition thresholds are calibrated against jpeg-js (and the Hub uses
 * the same path). Browser JPEG decoders differ enough around sharp grid lines
 * and compressed swatches to change the inferred palette, so only fall back to
 * Canvas when the JPEG adapter cannot safely decode this particular file.
 */
async function loadRecognitionPixels(file: File, maxDimension: number) {
  const jpegPixels = await decodeJpegPixels(file);
  return jpegPixels ? downscaleArea(jpegPixels, maxDimension) : imageFileToPixelSource(file, maxDimension);
}

/** Read an already-made bead chart entirely inside the browser. No Hub, upload, or image retention is involved. */
export default function ChartRecognition({ onGenerate }: {
  /** 不是网格图片时，“用它生成图纸”：把同一个已选文件交给工坊 */
  onGenerate?: (file: File) => void;
} = {}) {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [sort, setSort] = useState<Sort>("code");
  const [onlyReview, setOnlyReview] = useState(false);
  // 采用量与人工校正随每次上传重置，不跨文件。
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [corrections, setCorrections] = useState<LegendCorrections>({});
  const [original, setOriginal] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  useEffect(() => {
    if (!original) { setPreviewUrl(""); return; }
    const url = URL.createObjectURL(original);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [original]);

  const rows = useMemo(() => {
    if (!result) return [];
    return selectResultReviewRows(counts, result, corrections).sort((a, b) =>
      sort === "quantity" ? b.count - a.count || compareColorCodes(a.code, b.code) : compareColorCodes(a.code, b.code));
  }, [result, counts, corrections, sort]);
  const reviewRows = rows.filter(row => row.needsReview);
  const legendRows = rows.filter(row => row.legend !== null);
  const visibleRows = onlyReview && reviewRows.length > 0 ? reviewRows : rows;
  const exportReview = () => {
    const csv = [
      ["色号", "采用数量", "图例", "网格", "网格减图例", "采用依据", "核对说明", "原识别图例", "校正前采用量"],
      ...rows.map(row => [row.code, row.count, row.legend, row.grid, row.delta, row.adoptedFrom, row.reason, row.correction ? row.correction.ocr : row.legend, corrections[row.code]?.prior ?? ""]),
      ...(result?.legend?.unresolvedSlots ?? []).map(slot => [
        `页脚第 ${slot.position} 项`, "", slot.count, "", "", "未采用", "色号未读清", "", ""
      ]),
      ...legendCorrectionReasons(corrections).map(text => ["人工校正说明", "", "", "", "", "", text, "", ""])
    ].map(fields => fields.map(value => csvCell(String(value ?? ""))).join(",")).join("\r\n");
    downloadTextFile(`${fileName.replace(/\.[^.]+$/, "")}-完整核对清单.csv`, csv);
  };

  useEffect(() => () => abort.current?.abort(), []);

  const choose = () => input.current?.click();
  const cancel = () => {
    abort.current?.abort();
    abort.current = null;
    setRunning(false);
  };
  const recognize = async (file: File) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setProgress("正在读取图片…");
    setError("");
    setResult(null);
    setCounts({});
    setCorrections({});
    setOnlyReview(false);
    setShowOriginal(false);
    setOriginal(file);
    setFileName(file.name);
    try {
      const source = await loadRecognitionPixels(file, 2400);
      const ocrSource = await loadRecognitionPixels(file, 5000);
      const { analyzePattern } = await import("../../pindou-hub/web/src/lib/recognize/assistant");
      const { prepareOcr } = await import("../../pindou-hub/web/src/lib/recognize/ocr");
      controller.signal.throwIfAborted();
      setProgress("正在准备文字识别引擎，首次使用需要下载模型…");
      await prepareOcr(controller.signal);
      setProgress("正在分析图纸…");
      const next = await analyzePattern(source, {
        ocr: true,
        cellCodes: true,
        legendOcr: true,
        headerOcr: true,
        dropWhiteRing: true,
        onProgress: step => {
          if (!controller.signal.aborted && step.status !== "skip") setProgress(`${step.label} · ${step.detail}`);
        },
        ocrSource: ocrSource.width > source.width ? ocrSource : undefined,
        signal: controller.signal
      });
      if (!controller.signal.aborted) { setResult(next); setCounts({ ...next.counts }); setCorrections({}); }
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "图纸识别失败，请换一张清晰的完整截图重试。");
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setRunning(false);
      }
    }
  };

  const status = result?.isChart === false
    ? result.notChartReason ?? "这张图片不像拼豆图纸。"
    : result && result.confidence < .72
      ? "识别把握较低，可展开原图核对。"
      : reviewRows.length ? "请对照原图检查待核对的色号。" : "逐色证据已核对。";

  return <section className="chart-recognition" aria-label="图纸识别与核对">
    <div className="chart-recognition-head">
      <div>
        <p className="muted">图片只在当前浏览器中分析，不会上传或保存。</p>
      </div>
      <input ref={input} hidden aria-label="选择图纸文件" type="file" accept="image/png,image/jpeg,image/webp"
        onChange={event => { const file = event.target.files?.[0]; if (file) void recognize(file); event.target.value = ""; }} />
      {running ? <button type="button" className="button small" onClick={cancel}>取消识别</button> : <button type="button" className="button primary" onClick={choose}>选择图纸</button>}
    </div>
    {running ? <p className="chart-recognition-running" role="status">{progress}</p> : null}
    {error ? <p className="error-box" role="alert">{error}</p> : null}
    {result ? <>
      <div className={`chart-recognition-status ${result.isChart === false || result.confidence < .72 ? "warn" : "ok"}`}>
        <b>{fileName}</b><span>{status}</span>
      </div>
      {result.isChart === false && onGenerate && original ? <div className="chart-recognition-generate">
        <button type="button" className="button primary" onClick={() => onGenerate(original)}>用它生成图纸</button>
        <span>沿用刚才选的这张图，不用重新上传。</span>
      </div> : null}
      {result.isChart !== false ? <>
        <div className="chart-recognition-summary">
          <span>网格 <b>{result.grid ? `${result.grid.grid.cols}×${result.grid.grid.rows}` : "未识别"}</b></span>
          <span><b>{rows.filter(row => row.count > 0).length}</b> 色</span>
          <span>采用 <b>{totalOf(counts).toLocaleString()}</b> 颗</span>
          {legendRows.length > 0 && <span>图例合计 <b>{legendRows.reduce((sum, row) => sum + (row.legend ?? 0), 0).toLocaleString()}</b></span>}
          {result.grid && <span>网格合计 <b>{totalOf(result.grid.counts).toLocaleString()}</b></span>}
          {result.header?.total != null && <span>图上标注 <b>{result.header.total.toLocaleString()}</b> 颗</span>}
        </div>
        {result.legend?.unresolvedSlots?.length ? <p role="note">{result.steps.find(s => s.id === "unread-printed-codes")?.detail}</p> : null}
        {!result.legend || !Object.keys(result.legend.counts).length ? <p role="note" className="chart-recognition-nolegend">图纸上没有读到图例，用量按网格里的格子数统计。</p> : null}
        <LegendCorrectionEditor rows={rows} corrections={corrections}
          onSet={(code, value, ocr) => { const next = setLegendCorrection(counts, corrections, code, value, ocr); setCounts(next.counts); setCorrections(next.corrections); }}
          onUndo={code => { const next = undoLegendCorrection(counts, corrections, code); setCounts(next.counts); setCorrections(next.corrections); }}
          onUndoAll={() => { const next = undoAllLegendCorrections(counts, corrections); setCounts(next.counts); setCorrections(next.corrections); }} />
        <div className="chart-recognition-tools">
          <ReviewFilter onlyReview={onlyReview} onChange={setOnlyReview} reviewCount={reviewRows.length} total={rows.length} />
          <div className="chart-recognition-sort" role="group" aria-label="识别用量排序">
            <button type="button" aria-pressed={sort === "code"} onClick={() => setSort("code")}>色号 A–Z</button>
            <button type="button" aria-pressed={sort === "quantity"} onClick={() => setSort("quantity")}>数量从多到少</button>
          </div>
        </div>
        <div className="chart-recognition-table-wrap">
          <table className="chart-recognition-table">
            <thead><tr><th aria-sort={sort === "code" ? "ascending" : undefined}>色号</th><th className="right" aria-sort={sort === "quantity" ? "descending" : undefined}>采用数量</th><th className="right">图例</th><th className="right">网格</th><th className="right">网格减图例</th><th>核对说明</th></tr></thead>
            <tbody>{visibleRows.map(({code, count, legend, grid, delta, reason, needsReview, adoptedFrom}) => {
              const color = byCode.get(code);
              return <tr key={code} data-review={needsReview}><td><i aria-hidden="true" style={{ background: color?.hex ?? "#8b8b8b" }} /><b>{code}</b>{color ? ` ${color.nameZh}` : ""}</td>
                <td className="right" data-label="采用">{count.toLocaleString()}</td>
                <td className="right" data-label="图例">{legend?.toLocaleString() ?? "未读到"}</td>
                <td className="right" data-label="网格">{grid?.toLocaleString() ?? "未读到"}</td>
                <td className="right" data-label="网格减图例">{delta === null ? "—" : delta > 0 ? `+${delta}` : delta}</td>
                <td className="chart-review-verdict">{reason}{needsReview && <small>采用依据 · {adoptedFrom}</small>}</td></tr>;
            })}</tbody>
          </table>
          {!visibleRows.length && <p role="status">当前没有待核对的色号。</p>}
        </div>
        <button className="button small chart-review-download" type="button" onClick={exportReview}>导出完整核对清单 CSV</button>
        {previewUrl && <details className="chart-original-panel" onToggle={e => setShowOriginal(e.currentTarget.open)}><summary>查看原图</summary>
          {showOriginal && <div className="chart-original" tabIndex={0} aria-label="可滚动的原尺寸图纸"><img src={previewUrl} alt={fileName} /></div>}
        </details>}
        <details><summary>识别过程 · 可信度 {Math.round(result.confidence * 100)}%</summary>
          <ol className="chart-recognition-steps">{result.steps.filter(step => step.status !== "skip").map(step => <li key={step.id} data-status={step.status}><b>{step.label}</b><span>{step.detail}</span></li>)}</ol>
        </details>
      </> : null}
    </> : null}
  </section>;
}
