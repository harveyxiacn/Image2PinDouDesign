import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { analyzePattern } from "../../lib/recognize/assistant";
import type { AnalyzeResult, AssistantStep, Rect } from "../../lib/recognize/types";
import { enhanceInWorker, type EnhanceResult } from "../../lib/enhance";
import { hubInfo, aiVision } from "../../lib/sync";
import { loadPixelSource, saveImage } from "../../lib/images";
import { METHOD_LABEL, totalOf, type Counts, type PatternStatus } from "../../lib/model";
import type { Matrix } from "../../lib/matrix";
import { comparableMismatchCount, gridCapacity, headerChecks, mismatchCount, pendingFooterNote, reviewReasonsFor } from "../../lib/batch";
import { checkSize } from "../../lib/recognize/sizecheck";
import { setWhiteRing } from "../../lib/whiteRing";
import { ALL_CODES, colorOf, managedCodes, normalizeCode, normalizeKitId } from "../../lib/palette";
import { useData } from "../../lib/db";
import { stockByCode } from "../../lib/inventory";
import { applyChanges, applyCountDelta, countMatrixColors, countsEqual, matrixDiffCount, matrixEqual, normalizeMatrix, paintCells, replaceCode, type BrushSize, type MatrixCell } from "../../lib/matrixEdit";
import { ConfirmSheet, DiffNumber, Icon, fmt, navigate, prefersReducedMotion, toast } from "../ui";
import ImageDrop from "./ImageDrop";
import { useLeaveGuard } from "./useLeaveGuard";
import CaptureTips, { TipsList } from "./CaptureTips";
import AnalysisImage, { type ImageView } from "./AnalysisImage";
import EnhanceCard, { loadHdMode, saveHdMode, type EnhState, type HdMode } from "./EnhanceCard";
import AssistantTimeline from "./AssistantTimeline";
import CountsEditor, { type CheckMap, type DiffMap } from "./CountsEditor";
import LegendCorrectionEditor from "./LegendCorrectionEditor";
import { legendCorrectionReasons, setLegendCorrection, undoAllLegendCorrections, undoLegendCorrection, type LegendCorrections } from "../../lib/recognize/legendCorrection";
import CountSortToggle from "./CountSortToggle";
import ReviewFilter from "../../../../../src/components/ReviewFilter";
import { selectResultReviewRows } from "../../lib/recognize/reviewEvidence";
import { hasPositiveUsage, mergeVisibleCodes } from "./countEdit";
import { buildEditedPayload, sameCorrections, type RecognizeEditPayload } from "./editedPayload";
import SaveForm, { type SaveValues } from "./SaveForm";
import MatrixView, { type MatrixTool } from "./MatrixView";
import PerspectiveModal from "./PerspectiveModal";
import { createPattern } from "./save";
import { KitMapBlock, KitSelect, useKitPlan, type KitChoice } from "./KitMap";
import { kitFinalizer } from "./stockRecolorApply";
import { effectiveKitId, type KitOverrides } from "../../lib/kitMap";
import "./pattern.css";
import "./stitch.css";
import "./recognize-bar.css";

type Pixels = Awaited<ReturnType<typeof loadPixelSource>>;
type Ai = { counts: Counts; notes?: string; model: string };

function editedHeavily(base: Counts, now: Counts): boolean {
  const codes = new Set([...Object.keys(base), ...Object.keys(now)]);
  let diff = 0;
  for (const c of codes) diff += Math.abs((base[c] ?? 0) - (now[c] ?? 0));
  return diff > Math.max(5, totalOf(base) * 0.1);
}

async function toJpegBase64(file: Blob, maxEdge = 1600): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL("image/jpeg", 0.85).split(",")[1] ?? "";
}

/** 从批量队列“需要检查”打开时带入：已有的识别结果（不重新跑 OCR）、标签与状态默认值 */
export type RecognizeSeed = { result: AnalyzeResult; name: string; tags: string; status: PatternStatus; verifiedAt?: number };

export type { RecognizeEditPayload };

type EditSnapshot = { matrix: Matrix; counts: Counts };
const MAX_EDIT_HISTORY = 30;

function codesByFrequency(matrix: Matrix): string[] {
  const tally = countMatrixColors(matrix);
  return Object.keys(tally).sort((a, b) => (tally[b] ?? 0) - (tally[a] ?? 0) || a.localeCompare(b));
}

// 旧键的 true 是历史版本的自动默认，不能把它误当成用户选择。
// 只有新键由用户点过开关后才会覆盖每张新图纸的安全默认。
const RING_PREF_KEY = "pindou.dropWhiteRing.explicit";
function loadRingPref(): boolean | null {
  try {
    const saved = localStorage.getItem(RING_PREF_KEY);
    return saved === "1" ? true : saved === "0" ? false : null;
  } catch { return null; }
}
function saveRingPref(on: boolean) {
  try { localStorage.setItem(RING_PREF_KEY, on ? "1" : "0"); } catch { /* 无痕模式 / 存储被禁用：只在本次有效 */ }
}

export default function RecognizePanel({ file, onFile, onClear, onGenerate, seed, onSaved, onVerified, clearLabel = "换一张", onMulti }: {
  file: File | null; onFile: (f: File) => void; onClear: () => void;
  /** “用它生成图纸”：由页面切换到生成模式并保留这张图 */
  onGenerate?: () => void; seed?: RecognizeSeed | null; onSaved?: (patternId: string) => void;
  /** 批量检查视图：把这一张标为已核对并返回队列；带编辑结果时批量队列会一并更新 */
  onVerified?: (edit?: RecognizeEditPayload) => void;
  clearLabel?: string;
  /** 一次选了多张图（或点「多张截图拼接」）：交给页面决定是拼接还是批量；mode=stitch 表示用户已明确要拼接 */
  onMulti?: (files: File[], mode: "ask" | "stitch") => void;
}) {
  const hubData = useData();
  const managedList = useMemo(() => managedCodes(normalizeKitId(hubData.prefs.kitId), stockByCode(hubData.txns)), [hubData.prefs.kitId, hubData.txns]);
  // 用哪个套装拼：默认全家套装（缺省 MARD 221 色）。识别引擎和保存前的套装对照都读这个 kitId。
  const [kitId, setKitId] = useState(() => effectiveKitId(null, hubData.prefs));
  const [kitOverrides, setKitOverrides] = useState<KitOverrides>({});
  const [kitChoice, setKitChoice] = useState<KitChoice>("map");
  const [url, setUrl] = useState<string | null>(null);
  const [pixels, setPixels] = useState<Pixels | null>(null);
  const [region, setRegion] = useState<Rect | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [perspectiveOpen, setPerspectiveOpen] = useState(false);
  const [ocr, setOcr] = useState(true);
  const [bgEmpty, setBgEmpty] = useState(true);
  const [cellCodes, setCellCodes] = useState(true);
  const [cols, setCols] = useState("");
  const [rows, setRows] = useState("");
  const [steps, setSteps] = useState<AssistantStep[]>([]);
  const [running, setRunning] = useState(false);
  // 白色外圈：rawResult 永远保留原图网格；这里只切换可拼用量（不重新 OCR）。
  const [rawResult, setResult] = useState<AnalyzeResult | null>(null);
  const [ringOn, setRingOn] = useState(false);
  const result = useMemo(() => (rawResult ? setWhiteRing(rawResult, ringOn) : null), [rawResult, ringOn]);
  const [counts, setCounts] = useState<Counts>({});
  const [sortBy, setSortBy] = useState<"code" | "quantity">("code");
  const [onlyReview, setOnlyReview] = useState(false);
  // 本次核对中刚操作过的色号：“待核对”筛选下即使已改对也继续显示，方便确认并撤回。
  const [touchedCodes, setTouchedCodes] = useState<ReadonlySet<string>>(() => new Set());
  // 人工校正图例：每次新识别 / 重新识别 / 切换白圈都清空，不跨上传
  const [corrections, setCorrections] = useState<LegendCorrections>({});
  const touchCode = useCallback((code: string) => setTouchedCodes((prev) => (prev.has(code) ? prev : new Set(prev).add(code))), []);
  const [error, setError] = useState("");
  const [aiOn, setAiOn] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [ai, setAi] = useState<Ai | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [verified, setVerified] = useState(!!seed?.verifiedAt);
  const [focus, setFocus] = useState<string | null>(null);
  const [view, setView] = useState<"orig" | "restored">("orig");
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [matrixDirty, setMatrixDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const [tool, setTool] = useState<MatrixTool>("brush");
  const [brushCode, setBrushCode] = useState<string | null>(null);
  const [brushSize, setBrushSize] = useState<BrushSize>(1);
  const [sourceCode, setSourceCode] = useState<string | null>(null);
  const [editHistory, setEditHistory] = useState<{ past: EditSnapshot[]; future: EditSnapshot[] }>({ past: [], future: [] });
  const [forceChart, setForceChart] = useState(false);
  const [showBg, setShowBg] = useState(true);
  const [hdMode, setHdModeState] = useState<HdMode>(loadHdMode);
  const [enh, setEnh] = useState<EnhanceResult | null>(null);
  const [enhState, setEnhState] = useState<EnhState>(loadHdMode() === "off" ? "off" : "running");
  const [hdView, setHdView] = useState<ImageView>("hd");
  const [hdBlob, setHdBlob] = useState<Blob | null>(null);
  const [hdUrl, setHdUrl] = useState<string | null>(null);
  const [useHdSource, setUseHdSource] = useState(false);
  const [tipsOpen, setTipsOpen] = useState(false);
  const [sizeDismissed, setSizeDismissed] = useState<AnalyzeResult | null>(null);
  const [ranForced, setRanForced] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [formInView, setFormInView] = useState(true);
  const [confirmAsk, setConfirmAsk] = useState<{ title: string; message: string; confirmLabel?: string; danger?: boolean; run: () => void } | null>(null);
  const saveWrap = useRef<HTMLDivElement>(null);
  const colsInput = useRef<HTMLInputElement>(null);
  const stitchInput = useRef<HTMLInputElement>(null);
  const enhRef = useRef<EnhanceResult | null>(null);
  const modeRef = useRef<HdMode>(hdMode);
  modeRef.current = hdMode;
  const enhTok = useRef(0);
  const enhCancel = useRef<(() => void) | null>(null);
  const seedRef = useRef(seed);
  seedRef.current = seed;
  const abort = useRef<AbortController | null>(null);
  const pixelsRef = useRef<Pixels | null>(null);
  // 图例字很小：OCR 用更高分辨率的副本（≤5000 长边，手机内存也够），网格识别仍用 2400 版本。
  const fullRef = useRef<Pixels | null>(null);

  const originalMatrix = useMemo(() => {
    const g = result?.grid;
    return g?.matrix?.length ? normalizeMatrix(g.matrix, g.grid.cols, g.grid.rows) : null;
  }, [result]);

  // 每次识别结果变化时复制一份可编辑矩阵；不要原地改 result.grid.matrix，
  // 批量队列里的 seed.result 是同一个对象，原地改会污染队列。
  useEffect(() => {
    setEditing(false);
    setEditHistory({ past: [], future: [] });
    if (!result?.grid?.matrix?.length) {
      setMatrix(null); setMatrixDirty(false); setBrushCode(null); setSourceCode(null); setTool("brush");
      return;
    }
    const next = normalizeMatrix(result.grid.matrix, result.grid.grid.cols, result.grid.grid.rows);
    const codes = codesByFrequency(next);
    const fallback = Object.keys(result.counts).sort((a, b) => (result.counts[b] ?? 0) - (result.counts[a] ?? 0) || a.localeCompare(b))[0] ?? null;
    const first = codes[0] ?? fallback;
    setMatrix(next); setMatrixDirty(false);
    setBrushCode(first); setSourceCode(first); setTool("brush");
  }, [result]);

  useEffect(() => { hubInfo().then((i) => setAiOn(!!i?.ai?.available)); }, []);

  const run = useCallback(async (opts: { region: Rect | null; ocr: boolean; cellCodes: boolean; bgEmpty: boolean; cols: string; rows: string }) => {
    const px = pixelsRef.current;
    if (!px) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setRunning(true); setError(""); setSteps([]); setResult(null); setAi(null); setFocus(null); setForceChart(false);
    try {
      const forceCols = Number(opts.cols) > 0 ? Math.round(Number(opts.cols)) : null;
      const forceRows = Number(opts.rows) > 0 ? Math.round(Number(opts.rows)) : null;
      setRanForced(forceCols != null || forceRows != null);
      const res = await analyzePattern(px, {
        region: opts.region, ocr: opts.ocr || opts.cellCodes, legendOcr: opts.ocr, cellCodes: opts.cellCodes, treatBackgroundAsEmpty: opts.bgEmpty, forceCols, forceRows, signal: ctl.signal, kitId,
        enhance: modeRef.current === "off" ? "off" : "auto", enhanced: modeRef.current === "off" ? null : enhRef.current,
        ocrSource: fullRef.current && fullRef.current.width > px.width ? fullRef.current : undefined,
        onProgress: (step) => setSteps((prev) => { const i = prev.findIndex((s) => s.id === step.id); return i < 0 ? [...prev, step] : prev.map((s, k) => (k === i ? step : s)); })
      });
      if (ctl.signal.aborted) return;
      const original = setWhiteRing(res, false);
      const hasPrintedUsage = Object.values(res.legend?.counts ?? {}).some((count) => count > 0);
      // 有印刷图例的新上传一律从原图开始；去圈偏好只给没有图例的图片。
      const selectedRing = hasPrintedUsage ? false : loadRingPref() ?? res.whiteRing?.applied ?? false;
      const shown = setWhiteRing(original, selectedRing);
      setSteps(shown.steps); setResult(original); setRingOn(selectedRing); setCounts({ ...shown.counts });
    } catch (e) {
      if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "识别失败");
    } finally {
      if (abort.current === ctl) setRunning(false);
    }
  }, []);

  /** 评估并（必要时）高清化；返回 false 表示已过期（又换了图 / 切了开关） */
  const prepare = useCallback(async (px: Pixels, tok: number): Promise<boolean> => {
    enhCancel.current?.();
    enhRef.current = null; setEnh(null);
    if (modeRef.current === "off") { setEnhState("off"); return true; }
    setEnhState("running");
    const job = enhanceInWorker(px, { scale: "auto" });
    enhCancel.current = job.cancel;
    try {
      const r = await job.promise;
      if (enhTok.current !== tok) return false;
      enhRef.current = r; setEnh(r); setEnhState("done");
      if (r.method !== "none" && r.scale > 1) setHdView("hd");
    } catch {
      if (enhTok.current !== tok) return false;
      setEnhState("error");
    }
    return true;
  }, []);

  // 重新识别会清掉结果与手工改过的格子：有改动时先确认
  const applyToggleRing = (on: boolean) => {
    saveRingPref(on);
    setRingOn(on);
    setCorrections({});
    if (rawResult) { const next = setWhiteRing(rawResult, on); setCounts({ ...next.counts }); setSteps(next.steps); }
  };
  // 格子或用量有未保存的手工修改（纯数量修改也算）
  const hasUnsavedEdits = matrixDirty || (!!result && (!sameCorrections(result.legendCorrections, corrections) || !countsEqual(counts, result.counts)));
  const toggleRing = (on: boolean) => {
    if (hasUnsavedEdits) {
      setConfirmAsk({ title: "切换白色外圈", message: "切换后会丢掉对格子或用量的修改，继续吗？", confirmLabel: "继续切换", danger: true, run: () => applyToggleRing(on) });
      return;
    }
    applyToggleRing(on);
  };
  const withDiscardEditsConfirm = (title: string, action: () => void) => {
    if (!hasUnsavedEdits) { action(); return; }
    setConfirmAsk({ title, message: "重新识别会丢掉对格子或用量的修改，继续吗？", confirmLabel: "重新识别", danger: true, run: action });
  };
  const setHdMode = (m: HdMode) => {
    if (m === hdMode) return;
    withDiscardEditsConfirm("切换高清化并重新识别", () => {
      setHdModeState(m); modeRef.current = m; saveHdMode(m);
      const px = pixelsRef.current;
      if (!px || seedRef.current) return;
      const tok = ++enhTok.current;
      void prepare(px, tok).then((ok) => { if (ok) void run({ region, ocr, cellCodes, bgEmpty, cols, rows }); });
    });
  };

  // 选图后：显示、解码、自动识别一次
  useEffect(() => {
    abort.current?.abort();
    setResult(null); setSteps([]); setRegion(null); setSelecting(false); setCols(""); setRows(""); setError(""); setPixels(null); pixelsRef.current = null; fullRef.current = null; setAi(null); setFocus(null); setView("orig"); setForceChart(false); setSavedOk(false); enhCancel.current?.(); enhRef.current = null; setEnh(null); setHdBlob(null); setUseHdSource(false); setHdView("hd"); const tok = ++enhTok.current; setEnhState(modeRef.current === "off" ? "off" : "running");
    if (!file) { setUrl(null); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    let alive = true;
    loadPixelSource(file, 2400).then(async (px) => {
      if (!alive) return;
      const full = await loadPixelSource(file, 5000).catch(() => null);
      if (!alive) return;
      fullRef.current = full;
      pixelsRef.current = px; setPixels(px);
      const sd = seedRef.current;
      if (sd) {
        const original = setWhiteRing(sd.result, false);
        // 已保存 / 批量 seed 反映这一张图当时的实际选择，不能被另一张图的偏好覆盖。
        const selectedRing = sd.result.whiteRing?.applied ?? false;
        const shown = setWhiteRing(original, selectedRing);
        setSteps(shown.steps); setResult(original); setRingOn(selectedRing); setCounts({ ...shown.counts }); setForceChart(true);
      }
      else {
        const ok = await prepare(px, tok);
        if (ok && alive) void run({ region: null, ocr, cellCodes, bgEmpty, cols: "", rows: "" });
      }
    }).catch(() => alive && setError("这张图片无法解码，请换一张"));
    return () => { alive = false; enhCancel.current?.(); URL.revokeObjectURL(u); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  const hdApplied = !!enh && enh.method !== "none" && enh.scale > 1 && hdMode === "auto" && (!rawResult?.enhance || rawResult.enhance.applied);
  useEffect(() => {
    setHdBlob(null);
    if (!hdApplied || !enh) return;
    let alive = true;
    const { width, height, data } = enh.image;
    const c = document.createElement("canvas");
    c.width = width; c.height = height;
    c.getContext("2d")!.putImageData(new ImageData(data as unknown as ImageData["data"], width, height), 0, 0);
    c.toBlob((b) => { if (alive && b) setHdBlob(b); }, "image/png");
    return () => { alive = false; };
  }, [enh, hdApplied]);
  useEffect(() => {
    if (!hdBlob) { setHdUrl(null); return; }
    const u = URL.createObjectURL(hdBlob);
    setHdUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [hdBlob]);
  const downloadHd = () => {
    if (!hdBlob) { toast("高清图还在生成，请稍等"); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(hdBlob);
    a.download = `${(file?.name || "图纸").replace(/\.[^.]+$/, "")}-高清.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };

  const rerun = () => { withDiscardEditsConfirm("重新识别", () => { void run({ region, ocr, cellCodes, bgEmpty, cols, rows }); }); };
  const rerunWithSize = (sz: { cols: number; rows: number }) => {
    withDiscardEditsConfirm("按新尺寸重新识别", () => {
      setCols(String(sz.cols)); setRows(String(sz.rows));
      void run({ region, ocr, cellCodes, bgEmpty, cols: String(sz.cols), rows: String(sz.rows) });
    });
  };

  const diff = useMemo<DiffMap | null>(() => {
    if (!result || !result.diff.length) return null;
    return Object.fromEntries(result.diff.map((d) => [d.code, { legend: d.legend, grid: d.grid }]));
  }, [result]);
  const codeChecks = useMemo<CheckMap | null>(() => {
    if (!result?.checks?.length || !result.checks.some((c) => c.legend !== null)) return null;
    return Object.fromEntries(result.checks.map((c) => [c.code, { status: c.status, delta: Math.abs((c.legend ?? 0) - c.read), legend: c.legend, read: c.read, source: c.source }]));
  }, [result]);
  const reviewResult = useMemo(() => matrixDirty && matrix && result?.grid
    ? { ...result, grid: { ...result.grid, matrix, counts: countMatrixColors(matrix) } }
    : result, [matrixDirty, matrix, result]);
  const reviewRows = useMemo(() => reviewResult ? selectResultReviewRows(counts, reviewResult, corrections) : [], [counts, reviewResult, corrections]);
  const reviewCount = reviewRows.filter((row) => row.needsReview).length;
  // 每次新识别 / 重新识别都先显示完整用量表（疑点用“待核对”标出）；复核按钮仍可切换。
  // 只在结果换新时重置，用户手改期间不会改写筛选选择，也不会丢掉正在编辑的行。
  useEffect(() => {
    setOnlyReview(false);
    setTouchedCodes(new Set());
    setCorrections(rawResult?.legendCorrections ?? {});
  }, [rawResult]);
  // 当手工修改已消除全部疑点，仍保留完整用量表，避免出现没有行的筛选结果。
  const filteringReview = onlyReview && reviewCount > 0;
  const shownReviewCodes = mergeVisibleCodes(filteringReview ? reviewRows.filter((row) => row.needsReview).map((row) => row.code) : reviewRows.map((row) => row.code), touchedCodes, reviewRows.map((row) => row.code), filteringReview);
  // 一键清除非图例杂色（典型场景：空白底上的作者水印/文字被识别成图例里压根没有的色号）。
  // 必须和其余 hook 一起放在“没选图”的提前 return 之前：选图前后 hook 数量要一致。
  const nonLegendCodes = useMemo(() => {
    if (!matrix || !result?.legend?.items.length || result.legend.unresolvedSlots?.length) return [];
    const legendSet = new Set(reviewRows.filter(row => row.legend !== null && row.legend > 0).map(row => row.code));
    if (!legendSet.size || (result.header?.colors != null && legendSet.size < result.header.colors)) return [];
    const present = countMatrixColors(matrix);
    return Object.keys(present).filter((c) => !legendSet.has(c) && (present[c] ?? 0) > 0);
  }, [matrix, reviewRows, result]);
  const hasCorrections = Object.keys(corrections).length > 0;
  const correctedDifferences = reviewRows.filter(row => row.delta !== null && row.delta !== 0).length;
  const mismatches = hasCorrections || matrixDirty ? correctedDifferences : result ? mismatchCount(result) : 0;
  const comparable = hasCorrections || matrixDirty
    ? reviewRows.filter(row => row.delta !== null && row.delta !== 0 && (row.grid ?? 0) > 0 && (row.legend ?? 0) > 0).length
    : result ? comparableMismatchCount(result) : 0;
  const cap = result ? gridCapacity(result, counts) : null;
  const capBad = !!(cap && cap.total > cap.capacity);

  const askAi = async () => {
    if (!file) return;
    setAiBusy(true);
    try {
      const out = await aiVision(await toJpegBase64(file), result?.legend?.rawText ?? "");
      const c: Counts = {};
      for (const [k, v] of Object.entries(out.result?.counts ?? {})) { const code = normalizeCode(k); if (code && v > 0) c[code] = Math.round(v); }
      if (!Object.keys(c).length) toast("本地视觉模型没有给出可用的色号");
      else setAi({ counts: c, notes: out.result?.notes, model: out.model });
    } catch (e) { toast(e instanceof Error ? `复核失败：${e.message}` : "复核失败"); }
    finally { setAiBusy(false); }
  };

  const changedCells = matrix && originalMatrix ? matrixDiffCount(matrix, originalMatrix) : 0;

  // 保存时会不会存格子（和下面 save 里一致），套装对照按同样的数据算
  const heavyNow = !result || result.method === "none" || editedHeavily(result.counts, counts);
  const keepMatrixNow = (hasCorrections || matrixDirty) && !!matrix && !!result?.grid || !heavyNow;
  const kitPlan = useKitPlan(counts, keepMatrixNow ? matrix : null, kitId, kitOverrides);
  useEffect(() => { setKitOverrides({}); }, [rawResult]);
  const kitMapping = kitChoice === "map" && kitPlan.rows.length > 0;

  const save = async (values: SaveValues) => {
    if (!file) return;
    if (!hasPositiveUsage(counts)) { toast("用量不能全为 0，无法保存空图纸"); return; }
    setSaving(true);
    try {
      const useHd = useHdSource && hdBlob;
      const meta = useHd ? await saveImage(hdBlob, `${(file.name || values.name).replace(/\.[^.]+$/, "")}-高清.png`, "source") : await saveImage(file, file.name || values.name, "source");
      const heavy = !result || result.method === "none" || editedHeavily(result.counts, counts);
      // 手工改过矩阵时必须保留它，哪怕用量变化已经达到“大幅手改”的阈值。
      const keepMatrix = (hasCorrections || matrixDirty) && !!matrix && !!result?.grid || !heavy;
      const grid = keepMatrix ? result?.grid : null;
      const savedMatrix = matrixDirty && matrix ? matrix : grid?.matrix;
      const corrected = Object.keys(corrections).length > 0;
      const method = heavy || corrected ? "manual" : result!.method === "none" ? "manual" : result!.method;
      const baseReasons = matrixDirty
        ? [`已手动修改 ${changedCells} 格，自动检查基于修改前结果`, ...(heavy || !result ? [] : reviewReasonsFor(result, counts))]
        : heavy || !result ? [] : reviewReasonsFor(result, counts);
      const reasons = [...legendCorrectionReasons(corrections), ...baseReasons];
      // 保存当前可拼矩阵 / 采用量；识别证据快照始终保存原图带圈版本，
      // 所以图库重新打开时不会把“去圈后的数量”伪装成印刷图例或原始网格。
      const originalEvidence = result ? setWhiteRing(result, false) : null;
      const p = await createPattern(values, {
        kind: "recognized", method, counts, imageId: meta.id,
        legendCorrections: hasCorrections ? corrections : undefined,
        statedTotal: originalEvidence?.legend?.statedTotal ?? undefined,
        recognitionLegend: originalEvidence?.legend?.counts,
        recognitionGrid: originalEvidence?.grid?.counts,
        recognitionCounts: originalEvidence?.adoptedBaseline ?? originalEvidence?.counts,
        recognitionLegendVerified: originalEvidence?.legend?.verifiedPrint,
        width: keepMatrix ? result?.grid?.grid.cols : undefined,
        height: keepMatrix ? result?.grid?.grid.rows : undefined,
        matrix: savedMatrix,
        // 改了几格不代表其余格子都对：只有大幅手改（等于重画）才记 100%
        confidence: heavy && !hasCorrections ? 1 : result?.confidence,
        colorMatch: matrixDirty || heavy ? undefined : result?.colorMatch,
        reviewReasons: reasons.length ? reasons : undefined, verifiedAt: verified ? Date.now() : undefined,
        buildKitId: kitId, finalize: kitMapping ? kitFinalizer(kitPlan) : undefined
      });
      toast(kitMapping ? `已保存到图库，${kitPlan.rows.length} 色换成了套装颜色` : "已保存到图库");
      setSaving(false); setSavedOk(true);
      await new Promise((r) => setTimeout(r, prefersReducedMotion() ? 0 : 700));
      if (onSaved) onSaved(p.id); else navigate(`/pattern/${p.id}`);
    } catch (e) { toast(e instanceof Error ? e.message : "保存失败"); setSaving(false); }
  };

  // 所有 hook 必须在下面的提前 return 之前：否则选图前后 hook 数量不同，React 会直接报错（#310）
  const notChart = !!result && result.isChart === false && !forceChart;
  useLeaveGuard(!!result && !savedOk && hasUnsavedEdits);
  const settingsChanged = !ocr || !cellCodes || !bgEmpty || cols.trim() !== "" || rows.trim() !== "";
  useEffect(() => { if (settingsChanged) setSettingsOpen(true); }, [settingsChanged]);
  const showSave = !!result && !notChart;
  // 底部保存条：页面里的保存按钮在视野内时不显示，滚走后才出现
  useEffect(() => {
    const btn = showSave ? saveWrap.current?.querySelector(".pt-save") : null;
    if (!btn || typeof IntersectionObserver === "undefined") { setFormInView(!btn); return; }
    const io = new IntersectionObserver(([e]) => setFormInView(!!e?.isIntersecting));
    io.observe(btn);
    return () => io.disconnect();
  }, [showSave]);

  if (!file) {
    return (
      <div className="stack">
        <ImageDrop onFile={onFile} onFiles={onMulti ? (fs) => onMulti(fs, "ask") : undefined} title="上传拼豆图纸截图或照片" hint="支持拖入、粘贴、从相册或相机选择。有色号图例的图纸最准。" />
        {onMulti ? (
          <div className="st-entry">
            <button type="button" className="btn" onClick={() => stitchInput.current?.click()}><Icon name="scan" size={16} />多张截图拼接</button>
            <span className="meta">图纸很长、分了几段截的图？选中它们，自动拼成一张。</span>
            <input ref={stitchInput} type="file" accept="image/*" multiple hidden data-testid="stitch-input" onChange={(e) => { const fs = Array.from(e.target.files ?? []).filter((f) => f.type.startsWith("image/")); e.target.value = ""; if (fs.length) onMulti(fs, "stitch"); }} />
          </div>
        ) : null}
        <CaptureTips />
      </div>
    );
  }

  const conf = result ? Math.round(result.confidence * 100) : 0;
  const colorConf = result?.colorMatch != null ? Math.round(result.colorMatch * 100) : null;
  const cellPct = result?.cellCoverage != null ? Math.round(result.cellCoverage * 100) : null;
  const pick = (code: string) => setFocus((f) => (f === code ? null : code));
  const gridCols = result?.grid?.grid.cols ?? 0;
  const gridRows = result?.grid?.grid.rows ?? 0;
  // 与“未读到印刷图例”的既有提示保持同一判定：有图例对象但没读到有效数量仍可核对复原。
  const noPrintedLegend = !Object.keys(result?.legend?.counts ?? {}).length;
  const detachedWhite = noPrintedLegend ? result?.detachedWhiteIslands ?? [] : [];
  const restorableDetachedWhite = detachedWhite.filter(([r, c]) => matrix?.[r]?.[c] === null);

  const remember = (snapshot: EditSnapshot) => {
    setEditHistory((h) => ({ past: [...h.past.slice(-(MAX_EDIT_HISTORY - 1)), snapshot], future: [] }));
  };
  const refreshDirty = (next: Matrix) => {
    setMatrixDirty(!originalMatrix || !matrixEqual(next, originalMatrix));
    setVerified(false);
    setSavedOk(false);
  };
  const applyMatrixEdit = (next: { matrix: Matrix; counts: Counts }) => {
    if (!matrix || (next.matrix === matrix && next.counts === counts)) return;
    remember({ matrix, counts });
    setMatrix(next.matrix);
    setCounts(next.counts);
    refreshDirty(next.matrix);
  };
  const applyCells = (cells: MatrixCell[], code: string | null) => {
    if (!matrix || !result?.grid) return;
    applyMatrixEdit(paintCells(matrix, counts, cells, code, gridCols, gridRows));
  };
  const applyWholeColor = (to: string | null) => {
    if (!matrix || !result?.grid || !sourceCode) return;
    const out = replaceCode(matrix, counts, sourceCode, to, gridCols, gridRows);
    if (!out.changes.length) { toast("没有需要修改的格子"); return; }
    applyMatrixEdit(out);
    toast(`已${to ? `把 ${sourceCode} 换成 ${to}` : `删除 ${sourceCode}`}（${fmt(out.changes.length)} 格），可撤销`);
    setSourceCode(to);
    if (to) setBrushCode(to);
  };
  /** 无图例时，给用户复原被“孤立浅白格”清理掉的原格；只改仍为空的候选，保留其他手工编辑。 */
  const restoreDetachedWhiteIslands = () => {
    if (!matrix || !result?.grid || !noPrintedLegend || !detachedWhite.length) return;
    const changes = detachedWhite.flatMap(([r, c, code]) =>
      r >= 0 && c >= 0 && r < gridRows && c < gridCols && matrix[r]?.[c] === null ? [{ r, c, from: null, to: code }] : []
    );
    if (!changes.length) { toast("这些候选格已被手动处理"); return; }
    applyMatrixEdit({ matrix: applyChanges(matrix, changes), counts: applyCountDelta(counts, changes) });
    toast(`已恢复 ${fmt(changes.length)} 个孤立浅色格，可一次撤销`);
  };
  const recalcCounts = () => {
    if (!matrix) return;
    const next = countMatrixColors(matrix);
    if (countsEqual(counts, next)) { toast("用量已经和格子一致"); return; }
    remember({ matrix, counts });
    setCounts(next);
    setVerified(false);
    setSavedOk(false);
    toast("已按格子重算用量，可撤销");
  };
  const undo = () => {
    if (!matrix || !editHistory.past.length) return;
    const prev = editHistory.past[editHistory.past.length - 1];
    const current = { matrix, counts };
    setEditHistory({ past: editHistory.past.slice(0, -1), future: [current, ...editHistory.future].slice(0, MAX_EDIT_HISTORY) });
    setMatrix(prev.matrix); setCounts(prev.counts);
    setMatrixDirty(!originalMatrix || !matrixEqual(prev.matrix, originalMatrix));
    setVerified(false); setSavedOk(false);
  };
  const redo = () => {
    if (!matrix || !editHistory.future.length) return;
    const next = editHistory.future[0];
    const current = { matrix, counts };
    setEditHistory({ past: [...editHistory.past.slice(-(MAX_EDIT_HISTORY - 1)), current], future: editHistory.future.slice(1) });
    setMatrix(next.matrix); setCounts(next.counts);
    setMatrixDirty(!originalMatrix || !matrixEqual(next.matrix, originalMatrix));
    setVerified(false); setSavedOk(false);
  };
  const doResetEdits = () => {
    if (!matrix || !originalMatrix || !result || !matrixDirty) return;
    remember({ matrix, counts });
    setMatrix(originalMatrix);
    setCounts({ ...result.counts });
    setMatrixDirty(false);
    setVerified(false); setSavedOk(false);
  };
  const resetEdits = () => {
    if (!matrix || !originalMatrix || !result || !matrixDirty) return;
    setConfirmAsk({ title: "还原到识别结果", message: "手工改过的格子会恢复到初始识别结果（之后仍可撤销）。", confirmLabel: "确认还原", danger: true, run: doResetEdits });
  };
  const startEditing = (initialTool: MatrixTool = "brush") => {
    if (!matrix) return;
    setView("restored");
    setEditing(true);
    setTool(initialTool);
    setFocus(null);
    const codes = codesByFrequency(matrix);
    if (!brushCode || !codes.includes(brushCode)) setBrushCode(codes[0] ?? null);
    if (!sourceCode || !codes.includes(sourceCode)) setSourceCode(codes[0] ?? null);
  };
  // 一键清除非图例杂色（典型场景：空白底上的作者水印/文字被识别成图例里压根没有的色号）
  const clearNonLegendColors = () => {
    if (!matrix || nonLegendCodes.length === 0) return;
    const dropSet = new Set(nonLegendCodes);
    const cells: MatrixCell[] = [];
    for (let r = 0; r < matrix.length; r += 1) {
      for (let c = 0; c < (matrix[r]?.length ?? 0); c += 1) {
        const code = matrix[r][c];
        if (code && dropSet.has(code)) cells.push({ r, c });
      }
    }
    if (!cells.length) return;
    applyCells(cells, null);
    toast(`已清除 ${nonLegendCodes.length} 种非图例杂色/水印（共 ${fmt(cells.length)} 格），可撤销`);
  };
  const pickMatrixCode = (code: string | null) => {
    if (!code) { toast("这一格是空的；用橡皮可以清空其他格子"); return; }
    setBrushCode(code);
    setSourceCode(code);
    setTool("brush");
    toast(`画笔颜色：${code}`);
  };
  const selectSource = (code: string) => {
    setSourceCode(code);
    if (!brushCode || !colorOf(brushCode)) setBrushCode(code);
  };
  const editedPayload = (): RecognizeEditPayload | undefined => {
    if (!result) return;
    const outlineChanged = !!seed && !!result.whiteRing?.applied !== !!seed.result.whiteRing?.applied;
    return buildEditedPayload(result, counts, matrix, matrixDirty, changedCells, corrections, outlineChanged);
  };
  const requestClear = () => {
    if (hasUnsavedEdits) {
      setConfirmAsk({ title: "放弃未保存修改", message: "修改还没保存，确定离开当前图纸？", confirmLabel: "确定离开", danger: true, run: onClear });
      return;
    }
    onClear();
  };
  const colorOptions = (() => {
    const present = Array.from(new Set([
      ...Object.keys(counts),
      ...(matrix ? Object.keys(countMatrixColors(matrix)) : [])
    ])).filter((code) => colorOf(code));
    const set = new Set(present);
    present.sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b));
    // 图上有的 → 我管理的色号 → 套装外（仍可选，买来的图纸里可能有）
    const mine = managedList.filter((code) => !set.has(code));
    const inMine = new Set(managedList);
    return [...present, ...mine, ...ALL_CODES.filter((code) => !set.has(code) && !inMine.has(code))];
  })();
  const reviewReasons = result ? reviewReasonsFor(result, counts) : [];
  const pendingFooter = result ? pendingFooterNote(result, counts) : null;
  const verdictOk = !!result && result.confidence >= 0.9 && reviewReasons.length === 0 && correctedDifferences === 0;
  const focusSaveName = () => { const i = saveWrap.current?.querySelector<HTMLInputElement>("input"); i?.scrollIntoView({ block: "center" }); i?.focus(); };
  const checks = result ? headerChecks(result, counts) : [];
  const bgCount = result?.grid?.backgroundCells ?? 0;
  // 尺寸存疑提示：识别中、用户已手动指定尺寸、或点过“尺寸没错”时不显示（换新结果自动恢复）
  const sizeAsk = result && !notChart && !running && !ranForced && sizeDismissed !== result ? checkSize(result) : null;
  const noticeNodes: { key: string; sev: number; node: ReactNode }[] = [];
  if (result) {
    if (result.method === "none") noticeNodes.push({ key: "none", sev: 5, node: <div key="none" className="notice iron" style={{ margin: 12 }}>没有读到图例，也没能确定网格。可以框选图纸区域、手动填列数和行数后重新识别，或直接在下表手动添加。</div> });
    if (cap && capBad) noticeNodes.push({ key: "capbad", sev: 4, node: <div key="capbad" className="notice iron" style={{ margin: 12 }}><b>网格可能过细：</b>网格 {cap.cols}×{cap.rows} 最多 {fmt(cap.capacity)} 格，却数出 {fmt(cap.total)} 颗。请核对列数 / 行数，或手动改小后重新识别。</div> });
    if (sizeAsk) noticeNodes.push({ key: "size", sev: 3, node: (
      <div key="size" className="notice st-hint" role="status" data-testid="size-check" style={{ margin: 12 }}>
        <span><b>请确认尺寸：</b>{sizeAsk.reason}。</span>
        <span className="row">
          {sizeAsk.suggested ? <button type="button" className="btn btn-sm btn-primary" onClick={() => rerunWithSize(sizeAsk.suggested!)}>按 {sizeAsk.suggested.cols}×{sizeAsk.suggested.rows} 重新识别</button> : null}
          <button type="button" className="btn btn-sm" onClick={() => { setSettingsOpen(true); setTimeout(() => colsInput.current?.focus(), 0); }}>手动修改</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSizeDismissed(result)}>尺寸没错</button>
        </span>
      </div>
    ) });
    if (mismatches) noticeNodes.push({ key: "mismatch", sev: 2, node: <div key="mismatch" className="notice" style={{ margin: 12 }}>有 {mismatches} 个色号的图例数量和网格数出来的有差异{comparable && comparable !== mismatches ? `，其中 ${comparable} 个双方都读到了数字、可以直接对比` : ""}（高亮行）。请对照原图核对。</div> });
    if (result.paletteWarning) noticeNodes.push({ key: "palette", sev: 1, node: <div key="palette" className="notice" role="note" style={{ margin: 12 }}><b>色号体系提示：</b>{result.paletteWarning}</div> });
  }
  const noticeList = [...noticeNodes].sort((x, y) => y.sev - x.sev);
  const noticeShown = noticeList.length > 3 ? 2 : noticeList.length;
  return (
    <div className="ap-grid">
      <section className="stack">
        <div className="panel panel-pad stack">
          {matrix && !notChart ? (
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              <div className="seg" role="group" aria-label="图片视图">
                <button type="button" aria-pressed={view === "orig"} onClick={() => { setEditing(false); setView("orig"); }}>原图</button>
                <button type="button" aria-pressed={view === "restored"} onClick={() => setView("restored")}>复原预览</button>
              </div>
              {editing ? (
                <span className="chip chip-amber">编辑中 · 已改 {fmt(changedCells)} 格</span>
              ) : (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => startEditing("brush")}><Icon name="edit" size={14} />编辑格子</button>
                  <button type="button" className="btn btn-sm" onClick={() => startEditing("rect-erase")} title="拖动拉框一键擦除水印或多余区域"><Icon name="wand" size={14} />框选擦水印</button>
                </>
              )}
              {nonLegendCodes.length > 0 ? (
                <button type="button" className="btn btn-sm btn-ghost" onClick={clearNonLegendColors} title={`一键清空图例中不存在的色号（${nonLegendCodes.join("、")}），常用于清除水印杂色`}>
                  清除非图例杂色({nonLegendCodes.length})
                </button>
              ) : null}
            </div>
          ) : null}
          {view === "restored" && matrix && result?.grid && !notChart ? (
            <>
              {editing ? (
                <div className="pt-edit-bar">
                  <div className="seg" role="group" aria-label="格子编辑工具">
                    <button type="button" aria-pressed={tool === "pan"} onClick={() => setTool("pan")}>移动</button>
                    <button type="button" aria-pressed={tool === "brush"} onClick={() => setTool("brush")}>画笔</button>
                    <button type="button" aria-pressed={tool === "eraser"} onClick={() => setTool("eraser")}>橡皮</button>
                    <button type="button" aria-pressed={tool === "rect-erase"} onClick={() => setTool("rect-erase")} title="拖动拉框一键清空区域内所有格子（去水印神器）">框选擦除</button>
                    <button type="button" aria-pressed={tool === "pick"} onClick={() => setTool("pick")}>取色</button>
                  </div>
                  <label className="field pt-edit-color"><span>画笔颜色</span>
                    <select className="select" value={brushCode ?? ""} onChange={(e) => setBrushCode(e.target.value || null)}>
                      {!brushCode ? <option value="">先选一个色号</option> : null}
                      {colorOptions.map((code) => <option key={code} value={code}>{code} · {colorOf(code)?.nameZh ?? "未知"}</option>)}
                    </select>
                  </label>
                  <div className="seg" role="group" aria-label="笔刷大小">
                    {([1, 2, 3] as const).map((n) => <button key={n} type="button" aria-pressed={brushSize === n} onClick={() => setBrushSize(n)}>{n}×{n}</button>)}
                  </div>
                  <button type="button" className="btn btn-sm" onClick={undo} disabled={!editHistory.past.length}>撤销</button>
                  <button type="button" className="btn btn-sm" onClick={redo} disabled={!editHistory.future.length}>重做</button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={resetEdits} disabled={!matrixDirty}>还原识别</button>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => setEditing(false)}>完成</button>
                </div>
              ) : null}
              <MatrixView matrix={matrix} width={gridCols} height={gridRows} focusCode={editing ? null : focus}
                tool={editing ? tool : "pan"} brushCode={brushCode} brushSize={brushSize}
                onCellsChange={applyCells} onPickCode={pickMatrixCode} />
              {editing ? (
                <div className="pt-edit-whole">
                  <div className="row">
                    <span className="meta">整色修改</span>
                    <span className="chip">原色 {sourceCode ?? "未选"}</span>
                    <span className="meta" aria-hidden="true">→</span>
                    <span className="chip">画笔色 {brushCode ?? "未选"}</span>
                    <button type="button" className="btn btn-sm" onClick={() => applyWholeColor(brushCode)} disabled={!sourceCode || !brushCode || sourceCode === brushCode}>全部替换</button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => applyWholeColor(null)} disabled={!sourceCode}>删除该色</button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={recalcCounts}>按格子重算用量</button>
                  </div>
                  <p className="meta">点右侧用量表的色号选择“原色”。替换 / 删除都可撤销；双指仍可缩放。</p>
                </div>
              ) : null}
              <p className="meta">{editing ? "画笔拖动连续改色，橡皮拖动清空，取色点格子；抬笔后整笔一次提交。" : "按识别结果重新画出的拼豆图。对照原图看，哪里颜色不对就是识别错的地方。"}</p>
            </>
          ) : url && pixels ? <AnalysisImage url={url} srcW={pixels.width} srcH={pixels.height} region={region} onRegion={setRegion} selecting={selecting} grid={notChart ? null : result?.grid?.grid ?? null} matrix={notChart ? null : matrix} focusCode={focus} bgMask={notChart || matrixDirty ? null : result?.grid?.backgroundMask ?? null} showBg={showBg}
            pixels={pixels} reading={notChart ? null : result?.grid ?? null} checks={result?.checks} enhancedUrl={hdApplied ? hdUrl : null} view={hdView} /> : url ? <img src={url} alt="上传的图纸" /> : null}
          {!seed ? <EnhanceCard mode={hdMode} onMode={setHdMode} state={enhState} result={enh} applied={hdApplied && !!hdUrl} view={hdView} onView={setHdView} onDownload={downloadHd} disabled={running} /> : null}
          {bgCount > 0 && !notChart && !matrixDirty && view === "orig" ? (
            <label className="pt-check"><input type="checkbox" checked={showBg} onChange={(e) => setShowBg(e.target.checked)} />显示去掉的背景（{fmt(bgCount)} 格，已套灰）</label>
          ) : null}
          {focus && !notChart && !editing ? <div className="row"><span className="chip chip-iron">高亮 {focus}</span><button type="button" className="btn btn-sm btn-ghost" onClick={() => setFocus(null)}>取消高亮</button></div> : null}
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            <button className={`btn btn-sm${selecting ? " btn-primary" : ""}`} onClick={() => setSelecting((s) => !s)} aria-pressed={selecting}>{selecting ? "拖动框选中…" : "框选图纸区域"}</button>
            <button type="button" className="btn btn-sm" data-perspective-open disabled={!pixels || running} onClick={() => setPerspectiveOpen(true)} title="拖动四个角点将斜拍或畸变图纸拉正后重新识别">📐 透视拉正</button>
            {region ? <button className="btn btn-sm btn-ghost" onClick={() => setRegion(null)}>清除框选</button> : null}
            <span className="spacer" />
            <button className="btn btn-sm btn-ghost" onClick={requestClear}>{clearLabel}</button>
          </div>
          <details className="rc-settings" open={settingsOpen} onToggle={(e) => setSettingsOpen((e.currentTarget as HTMLDetailsElement).open)}>
            <summary>识别设置{settingsChanged ? <span className="chip chip-amber">已调整</span> : null}</summary>
            <div className="stack rc-settings-body">
              <label className="pt-check"><input type="checkbox" checked={ocr} onChange={(e) => setOcr(e.target.checked)} />读取图上的文字（色号、数量，需要几秒）</label>
              <label className="pt-check"><input type="checkbox" checked={cellCodes} onChange={(e) => setCellCodes(e.target.checked)} />读取格子里印的色号<span className="meta">（每格印了色号时更准，白色豆也不会漏）</span></label>
              <label className="pt-check"><input type="checkbox" checked={bgEmpty} onChange={(e) => setBgEmpty(e.target.checked)} />不统计背景格</label>
              <div className="row">
                <label className="field" style={{ width: 84 }}><span>列数</span><input ref={colsInput} className="input num" inputMode="numeric" placeholder="自动" value={cols} onChange={(e) => setCols(e.target.value)} /></label>
                <label className="field" style={{ width: 84 }}><span>行数</span><input className="input num" inputMode="numeric" placeholder="自动" value={rows} onChange={(e) => setRows(e.target.value)} /></label>
              </div>
            </div>
          </details>
          <div className="row"><span className="spacer" /><button className="btn" onClick={rerun} disabled={running || !pixels}>{running ? "识别中…" : "重新识别"}</button></div>
        </div>
        <div className="panel panel-pad">
          <div className="row" style={{ marginBottom: 6 }}><Icon name="sparkle" /><b>豆探</b><span className="meta">图纸助手</span></div>
          <AssistantTimeline steps={steps} running={running} />
          {error ? <div className="notice iron" role="alert">{error}</div> : null}
        </div>
      </section>

      <section className="stack">
        {notChart ? (
          <div className="panel panel-pad pt-notchart" role="status">
            <span className="pt-notchart-ic"><Icon name="gallery" size={22} /></span>
            <div className="stack" style={{ gap: 6 }}>
              <h3>这看起来是原图，不是图纸</h3>
              <p className="meta">{result?.notChartReason || "没有找到规则的拼豆格子，也没有色号图例。"}</p>
              <p className="meta">想把它做成拼豆？可以直接转换成图纸。</p>
            </div>
            <div className="row">
              {onGenerate ? <button type="button" className="btn btn-iron" onClick={onGenerate}><Icon name="wand" />用它生成图纸</button> : null}
              <button type="button" className="btn" onClick={() => setForceChart(true)}>仍然按图纸识别</button>
            </div>
          </div>
        ) : result ? (
          <div className="panel">
            <div className="panel-head">
              <h3>识别结果</h3>
              <div className="row">
                <span className="chip">{result.method === "none" ? "未识别到用量" : `采用：${METHOD_LABEL[result.method]}`}</span>
                <span className={`chip ${verdictOk ? "chip-leaf" : "chip-amber"}`} data-testid="verdict-chip">
                  {verdictOk ? "用量可直接用" : "建议核对用量"}
                  {result.cellCodesRead && result.cellCodeStats ? <span className="sr-only">格内色号 {result.cellCodeStats.cells != null && result.cellCodeStats.cellsTotal != null ? `${fmt(result.cellCodeStats.cells)}/${fmt(result.cellCodeStats.cellsTotal)} 格（${cellPct}%）` : `${result.cellCodeStats.read}/${result.cellCodeStats.clusters} 色`}</span> : null}
                </span>
              </div>
            </div>
            {result.method !== "none" && <p className="meta" style={{ margin: "0 12px 8px" }}>
              {result.grid
                ? result.steps.some(s => s.id === "swatch-cells" && s.status === "ok")
                  ? "已按图例色块、格子底色和重复印字逐格统计。"
                  : result.cellCodesRead
                  ? `格子位置按网格定位，格内文字提供了 ${result.cellCodeStats?.names?.length ?? result.cellCodeStats?.read ?? 0} 个色号作为配色依据。`
                  : "格子颜色来自图像匹配，尚无格内文字佐证。按格拼之前请对照原图。"
                : "只识别到用量，尚无逐格图纸。"}
            </p>}
            {result.grid && !Object.keys(result.legend?.counts ?? {}).length && <p className="meta" role="note" style={{ margin: "0 12px 8px" }}>未读到印刷图例，网格列显示逐格统计的用量。</p>}
            <details className="rc-basis">
              <summary>查看依据</summary>
              <div className="row">
                {colorConf != null ? <span className={`chip ${colorConf >= 80 ? "chip-leaf" : colorConf >= 50 ? "chip-amber" : "chip-iron"}`} title="只看格子颜色与色卡的吻合度，不含图例数字差异">颜色匹配 {colorConf}%</span> : null}
                {result.cellCodesRead && result.cellCodeStats ? <span className="chip chip-leaf" title={`读出了 ${result.cellCodeStats.read}/${result.cellCodeStats.clusters} 个颜色的格内色号，校正 ${result.cellCodeStats.overrides} 个颜色匹配`}>格内色号 {result.cellCodeStats.cells != null && result.cellCodeStats.cellsTotal != null ? `${fmt(result.cellCodeStats.cells)}/${fmt(result.cellCodeStats.cellsTotal)} 格（${cellPct}%）` : `${result.cellCodeStats.read}/${result.cellCodeStats.clusters} 色`}</span> : null}
                <span className={`chip ${conf >= 80 ? "chip-leaf" : conf >= 50 ? "chip-amber" : "chip-iron"}`} title="综合颜色、图例差异、图上标注与网格容量；有疑点时最高 69%">整体可信度 {conf}%</span>
              </div>
            </details>
            {result.whiteRing ? (
              <div className="rc-ring" data-white-ring style={{ padding: "4px 12px 0" }}>
                <label className="row" style={{ minHeight: 44, gap: 8, alignItems: "center", cursor: "pointer" }}>
                  <input type="checkbox" data-white-ring-toggle checked={result.whiteRing.applied} onChange={(e) => toggleRing(e.target.checked)} style={{ width: 20, height: 20 }} />
                  <span>去掉白色外圈（{fmt(result.whiteRing.total)} 格）</span>
                </label>
                <p className="meta" style={{ margin: 0 }}>
                  {Object.entries(result.whiteRing.removed).map(([c, n]) => `${c} ${fmt(n)} 格`).join("、")}：人物轮廓外面一圈白豆（原图把它算作豆子）。
                  {result.whiteRing.applied ? "去掉后外圈是黑色轮廓；采用量和网格已更新，印刷图例与图上标注保持原值。" : "现在保留着这一圈；这是原图印刷用量对应的网格。"}
                </p>
              </div>
            ) : null}
            {detachedWhite.length ? (
              <div className="notice" data-detached-white style={{ margin: "8px 12px 0" }}>
                <b>核对孤立浅色格</b>
                <details className="rc-more" style={{ margin: "4px 0 8px" }}>
                  <summary>查看 {fmt(detachedWhite.length)} 个自动当作空格的候选坐标</summary>
                  <p className="meta" style={{ margin: "4px 0 0" }}>{detachedWhite.map(([r, c, code]) => `列 ${c + 1}、行 ${r + 1}、${code}`).join("；")}。</p>
                </details>
                <button type="button" className="btn btn-sm" onClick={restoreDetachedWhiteIslands} disabled={!restorableDetachedWhite.length}>
                  恢复仍为空的 {fmt(restorableDetachedWhite.length)} 格
                </button>
                <button type="button" className="btn btn-sm btn-ghost" data-detached-white-undo onClick={undo} disabled={!editHistory.past.length}>
                  撤销上一步
                </button>
              </div>
            ) : null}
            {noticeList.slice(0, noticeShown).map((n) => n.node)}
            {noticeList.length > noticeShown ? (
              <details className="rc-more">
                <summary>还有 {noticeList.length - noticeShown} 条提示</summary>
                {noticeList.slice(noticeShown).map((n) => n.node)}
              </details>
            ) : null}
            {checks.length ? (
              <div className="pt-header" aria-label="图上标注核对">
                <span className="label">图上标注</span>
                <b className="num">{checks.map((c) => c.stated).join(" · ")}</b>
                <span className="pt-header-chips">
                  {checks.map((c) => (
                    <span key={c.key} className={`chip ${c.ok === true ? "chip-leaf" : c.ok === false ? "chip-amber" : ""}`}>
                      {c.label} {c.ok === true ? "一致" : c.ok === false ? `不符，读到 ${c.read}` : "未读到"}
                    </span>
                  ))}
                </span>
              </div>
            ) : null}
            {cap && reviewResult?.grid ? <p className="meta" style={{ padding: "8px 12px 0" }}>网格 {cap.cols}×{cap.rows}，逐格数到 <b className="num">{fmt(totalOf(reviewResult.grid.counts))}</b> 颗，当前采用 <b className="num">{fmt(cap.total)}</b> 颗。</p> : null}
            {pendingFooter && <p className="notice" role="note">{pendingFooter}</p>}
            {result.legend?.statedTotal != null ? <p className="meta" style={{ padding: "8px 12px 0" }}>图上标注的总数 {fmt(result.legend.statedTotal)}，当前合计 <DiffNumber value={totalOf(counts)} /></p> : null}
            {matrix ? <p className="meta" style={{ padding: "8px 12px 0" }}>{editing ? "点一个色号选为“原色”，再用上方整色按钮替换或删除；数量随格子改动增减。" : "点一个色号，图上只亮出它的格子。"}</p> : null}
            {!editing ? <LegendCorrectionEditor rows={reviewRows} corrections={corrections}
              onSet={(code, value, ocr) => { const next = setLegendCorrection(counts, corrections, code, value, ocr); setCounts(next.counts); setCorrections(next.corrections); touchCode(code); }}
              onUndo={(code) => { const next = undoLegendCorrection(counts, corrections, code); setCounts(next.counts); setCorrections(next.corrections); touchCode(code); }}
              onUndoAll={() => { const next = undoAllLegendCorrections(counts, corrections); setCounts(next.counts); setCorrections(next.corrections); }} /> : null}
            <div className="pt-count-controls">
              <ReviewFilter onlyReview={onlyReview} onChange={(v) => { setOnlyReview(v); setTouchedCodes(new Set()); }} reviewCount={reviewCount} total={reviewRows.length} />
              <CountSortToggle value={sortBy} onChange={setSortBy} />
            </div>
            <CountsEditor counts={counts} sortBy={sortBy} onChange={setCounts} diff={diff} checks={codeChecks} evidenceRows={reviewRows}
              visibleCodes={shownReviewCodes} onTouch={touchCode} touchedCodes={touchedCodes} stagger readOnly={editing}
              focusCode={editing ? sourceCode : focus} onPick={matrix ? (editing ? selectSource : pick) : undefined} />
          </div>
        ) : running ? <div className="panel empty pegboard"><h3>豆探正在分析…</h3><p>步骤会实时显示在左侧</p></div> : null}

        {aiOn && result && !notChart ? (
          <div className="panel panel-pad stack">
            <div className="row"><b>本地视觉模型</b><span className="spacer" /><button className="btn btn-sm" onClick={askAi} disabled={aiBusy}>{aiBusy ? "复核中…（可能要几十秒）" : "让本地视觉模型复核"}</button></div>
            {ai ? (
              <>
                <p className="meta">{ai.model} 给出 {Object.keys(ai.counts).length} 色，共 {fmt(totalOf(ai.counts))} 颗。{ai.notes ?? ""}</p>
                <div className="row"><button className="btn btn-sm" onClick={() => { setCounts(ai.counts); toast("已采用视觉模型的结果"); }}>采用它的结果</button><button className="btn btn-sm btn-ghost" onClick={() => setAi(null)}>忽略</button></div>
              </>
            ) : null}
          </div>
        ) : null}

        {result && !notChart && (result.enhance?.level === "low" || result.enhance?.level === "very-low") ? (
          <div className="notice st-hint" role="note" data-testid="low-quality-hint">
            <span><b>这张图偏{result.enhance.level === "very-low" ? "很" : ""}糊。</b>如果读出来的数量对不上，换一张更清楚的原图会更准。</span>
            <button type="button" className="btn btn-sm" aria-expanded={tipsOpen} onClick={() => setTipsOpen((o) => !o)}>{tipsOpen ? "收起小贴士" : "怎样拿到更清楚的图"}</button>
            {tipsOpen ? <TipsList /> : null}
          </div>
        ) : null}

        {result && !notChart ? (
          <div className="panel panel-pad" ref={saveWrap}>
            {hdBlob ? <label className="pt-check" style={{ marginBottom: 8 }}><input type="checkbox" checked={useHdSource} onChange={(e) => setUseHdSource(e.target.checked)} />用高清版作为原图（图库里保存放大后的图）</label> : null}
            <div className="stack" style={{ marginBottom: 8 }} data-kit-section>
              <KitSelect value={kitId} onChange={(id) => { setKitId(id); setKitOverrides({}); }} />
              <KitMapBlock plan={kitPlan} matrix={keepMatrixNow ? matrix : null} choice={kitChoice} onChoice={setKitChoice}
                onOverride={(from, to) => setKitOverrides((o) => { const n = { ...o }; if (to) n[from] = to; else delete n[from]; return n; })} />
            </div>
            {matrixDirty ? <div className="notice st-hint" role="status" style={{ marginBottom: 8 }}>已手动修改 {fmt(changedCells)} 格；保存时会保留修改后的矩阵，用量也会按改动增减。</div> : null}
            <label className="pt-check" style={{ marginBottom: 8 }}><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />我已对照原图核对（保存后标为「已核对」）</label>
            {onVerified ? <div className="row" style={{ marginBottom: 8 }}><button type="button" className="btn btn-sm" onClick={() => onVerified?.(editedPayload())}><Icon name="check" size={14} />标为已核对，返回队列</button><span className="meta">{hasUnsavedEdits ? "修改会一并带回批量队列" : "不会保存，回到队列后可继续批量保存"}</span></div> : null}
            <SaveForm defaultName={seed?.name || (file.name || "").replace(/\.[^.]+$/, "") || "新图纸"} defaultTags={seed?.tags} defaultStatus={seed?.status} busy={saving} success={savedOk} disabled={!hasPositiveUsage(counts)} formId="recognize-save-form" onNameChange={setSaveName} onSave={save} />
          </div>
        ) : null}

        {showSave && !formInView ? (
          <div className="rc-savebar" role="region" aria-label="保存图纸">
            <div className="rc-savebar-info">
              <span className="rc-savebar-name" title={saveName}>{saveName || "未命名图纸"}</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={focusSaveName}>改名</button>
              <span className={`chip ${verified ? "chip-leaf" : ""}`}>{verified ? "已核对" : "未核对"}</span>
            </div>
            <button className="btn btn-iron rc-savebar-btn" type="submit" form="recognize-save-form" data-success={savedOk ? "true" : undefined} disabled={saving || savedOk || !hasPositiveUsage(counts)}>{savedOk ? "已保存" : saving ? "保存中…" : "保存到图库"}</button>
          </div>
        ) : null}
      </section>
      {perspectiveOpen && url && pixels ? (
        <PerspectiveModal
          url={url}
          pixels={pixels}
          fileName={file.name}
          onClose={() => setPerspectiveOpen(false)}
          onApply={(warpedFile) => {
            setPerspectiveOpen(false);
            toast("已完成透视拉正，正在重新识别…");
            onFile(warpedFile);
          }}
        />
      ) : null}
      {confirmAsk ? (
        <ConfirmSheet
          title={confirmAsk.title}
          message={confirmAsk.message}
          confirmLabel={confirmAsk.confirmLabel}
          danger={confirmAsk.danger}
          onConfirm={() => { const job = confirmAsk.run; setConfirmAsk(null); job(); }}
          onCancel={() => setConfirmAsk(null)}
        />
      ) : null}
    </div>
  );
}
