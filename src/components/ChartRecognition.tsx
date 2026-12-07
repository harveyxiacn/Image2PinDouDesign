import { useEffect, useMemo, useRef, useState } from "react";
import { imageFileToPixelSource } from "../domain/image";
import { MARD_PALETTE } from "../domain/palette";
import { compareColorCodes } from "../domain/sheetLayout";
import { decodeJpegPixels, downscaleArea } from "../../pindou-hub/web/src/lib/jpegDecode";
import type { AnalyzeResult } from "../../pindou-hub/web/src/lib/recognize/types";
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
export default function ChartRecognition() {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [sort, setSort] = useState<Sort>("code");

  const rows = useMemo(() => {
    if (!result) return [];
    return Object.entries(result.counts).filter(([, count]) => count > 0).sort(([left, leftCount], [right, rightCount]) =>
      sort === "quantity" ? rightCount - leftCount || compareColorCodes(left, right) : compareColorCodes(left, right));
  }, [result, sort]);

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
    setError("");
    setResult(null);
    setFileName(file.name);
    try {
      const source = await loadRecognitionPixels(file, 2400);
      const ocrSource = await loadRecognitionPixels(file, 5000);
      const { analyzePattern } = await import("../../pindou-hub/web/src/lib/recognize/assistant");
      const { prepareOcr } = await import("../../pindou-hub/web/src/lib/recognize/ocr");
      await prepareOcr(controller.signal);
      const next = await analyzePattern(source, {
        ocr: true,
        cellCodes: true,
        legendOcr: true,
        headerOcr: true,
        dropWhiteRing: true,
        ocrSource: ocrSource.width > source.width ? ocrSource : undefined,
        signal: controller.signal
      });
      if (!controller.signal.aborted) setResult(next);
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
      ? "部分识别证据不一致，请对照原图核对标黄步骤后再使用。"
      : "图例、网格和格内色号会相互核对。";

  return <section className="chart-recognition" aria-labelledby="chart-recognition-title">
    <div className="chart-recognition-head">
      <div>
        <p className="eyebrow">本地识别</p>
        <h2 id="chart-recognition-title">识别已有拼豆图纸</h2>
        <p className="muted">图片只在当前浏览器中分析，不会上传或保存。</p>
      </div>
      <input ref={input} className="sr-only" type="file" accept="image/png,image/jpeg,image/webp"
        onChange={event => { const file = event.target.files?.[0]; if (file) void recognize(file); event.target.value = ""; }} />
      {running ? <button type="button" className="button small" onClick={cancel}>取消识别</button> : <button type="button" className="button primary" onClick={choose}>选择图纸</button>}
    </div>
    {running ? <p className="chart-recognition-running" role="status">正在读取网格、图例和格内色号。首次识别会加载本地 OCR，可能需要一点时间。</p> : null}
    {error ? <p className="error-box" role="alert">{error}</p> : null}
    {result ? <>
      <div className={`chart-recognition-status ${result.isChart === false || result.confidence < .72 ? "warn" : "ok"}`}>
        <b>{fileName}</b><span>{status}</span>
      </div>
      {result.isChart !== false ? <>
        <div className="chart-recognition-summary">
          <span>网格 <b>{result.grid ? `${result.grid.grid.cols}×${result.grid.grid.rows}` : "未识别"}</b></span>
          <span><b>{rows.length}</b> 色</span>
          <span><b>{totalOf(result.counts).toLocaleString()}</b> 颗</span>
          <span>可信度 <b>{Math.round(result.confidence * 100)}%</b></span>
        </div>
        <div className="chart-recognition-sort" role="group" aria-label="识别用量排序">
          <button type="button" aria-pressed={sort === "code"} onClick={() => setSort("code")}>色号 A–Z</button>
          <button type="button" aria-pressed={sort === "quantity"} onClick={() => setSort("quantity")}>数量从多到少</button>
        </div>
        <div className="chart-recognition-table-wrap">
          <table className="chart-recognition-table">
            <thead><tr><th aria-sort={sort === "code" ? "ascending" : undefined}>色号</th><th className="right" aria-sort={sort === "quantity" ? "descending" : undefined}>数量</th><th>核对</th></tr></thead>
            <tbody>{rows.map(([code, count]) => {
              const color = byCode.get(code);
              const check = result.checks?.find(item => item.code === code);
              return <tr key={code}><td><i aria-hidden="true" style={{ background: color?.hex ?? "#8b8b8b" }} /><b>{code}</b>{color ? ` ${color.nameZh}` : " 未知色号"}</td><td className="right">{count.toLocaleString()}</td><td>{check?.uncertain || check?.status === "short" || check?.status === "over" ? "请核对" : check?.status === "ok" ? "已核对" : "网格"}</td></tr>;
            })}</tbody>
          </table>
        </div>
        <ol className="chart-recognition-steps">{result.steps.filter(step => step.status !== "skip").map(step => <li key={step.id} data-status={step.status}><b>{step.label}</b><span>{step.detail}</span></li>)}</ol>
      </> : null}
    </> : null}
  </section>;
}
