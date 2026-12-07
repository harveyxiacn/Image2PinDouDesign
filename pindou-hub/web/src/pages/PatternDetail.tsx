// 焦点元素：拼豆图纸本身（可缩放的图）与它旁边的用量/库存缺口表。
import { useEffect, useMemo, useState } from "react";
import { putRecords, softDelete, useData } from "../lib/db";
import { consumeTxns, countsToCsv, stockByCode, compareCodes, planReopen, readiness, refundTxns, reopenedPattern } from "../lib/inventory";
import { METHOD_LABEL, STATUS_LABEL, totalOf, type Counts, type Pattern, type PatternStatus } from "../lib/model";
import { PALETTE, colorOf } from "../lib/palette";
import { ConfirmSheet, Icon, Sheet, fmt, fmtTime, navigate, toast, useBlobUrl, useRoute, DiffNumber } from "../components/ui";
import MatrixView from "../components/pattern/MatrixView";
import MatrixEditor from "../components/pattern/MatrixEditor";
import { editedPatternPatch } from "../lib/patternEdit";
import ZoomImage from "../components/pattern/ZoomImage";
import DetailTable from "../components/pattern/DetailTable";
import CountsEditor from "../components/pattern/CountsEditor";
import CountSortToggle, { type CountSort } from "../components/pattern/CountSortToggle";
import { cleanCounts } from "../components/pattern/save";
import LegendCorrectionEditor from "../components/pattern/LegendCorrectionEditor";
import { legendCorrectionReasons, setLegendCorrection, undoAllLegendCorrections, undoLegendCorrection, type LegendCorrections } from "../lib/recognize/legendCorrection";
import { savedLegendSnapshot, selectSavedReviewRows } from "../lib/recognize/reviewEvidence";
import { matrixOf } from "../lib/matrix";
import { getHighResolutionCellSize, renderDesignToBlob } from "@engine/rendering";
import { previewCellSize } from "../lib/generate";
import { sheetPlan } from "../lib/sheetExport";
import { parseTags } from "../components/pattern/SaveForm";
import { WorkFields, draftToInput, newDraft, type WorkDraft } from "../components/worklog/WorkFields";
import { WorkPanel } from "../components/worklog/WorkPanel";
import { StockRecolorCard } from "../components/pattern/StockRecolor";
import { PatternKit } from "../components/pattern/PatternKit";
import { ShortageSwapEntry } from "../components/pattern/ShortageSwap";
import { AddToQueueButton } from "../components/queue/AddToQueueButton";
import { completedPattern, withCompletionUndone } from "../lib/worklog";
import { estimatePatternCost } from "../lib/patternCost";
import { releaseImages } from "../lib/images";
import "../components/pattern/pattern.css";
import "./PatternDetail.css";

const STEPS: PatternStatus[] = ["idea", "planned", "making", "done"];
type View = "matrix" | "preview" | "source";

function download(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 局域网 http 页面没有剪贴板权限，走兜底 */ }
  const ta = document.createElement("textarea");
  ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  return ok;
}

export default function PatternDetail({ id }: { id: string }) {
  const data = useData();
  const pattern = data.patterns.find((p) => p.id === id);
  const stock = useMemo(() => stockByCode(data.txns), [data.txns]);
  const inventoryReady = !!data.prefs.inventoryStartedAt || data.txns.some((t) => !t.deleted);
  const previewUrl = useBlobUrl(pattern?.previewId);
  const sourceUrl = useBlobUrl(pattern?.imageId);
  const review = data.images.find((image) => image.id === pattern?.imageId)?.legendReview;
  const [view, setView] = useState<View | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editing, setEditing] = useState<Counts | null>(null);
  /** 编辑用量时的暂存图例校正；取消前绝不落盘。 */
  const [editingCorrections, setEditingCorrections] = useState<LegendCorrections | null>(null);
  const [sortBy, setSortBy] = useState<CountSort>("code");
  const [confirm, setConfirm] = useState(false);
  const [deleteAsk, setDeleteAsk] = useState(false);
  const [leaveHref, setLeaveHref] = useState<string | null>(null);
  // 已完成的图纸要改回别的状态：先问扣掉的豆子怎么处理
  const [reopen, setReopen] = useState<PatternStatus | null>(null);
  const [tagText, setTagText] = useState("");
  const [editingCells, setEditingCells] = useState(false);
  const [editDirty, setEditDirty] = useState(false);
  const [liveCounts, setLiveCounts] = useState<Counts | null>(null);
  const [savingCells, setSavingCells] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  // 标记完成时顺手记下的完工信息（日期、照片、评分、标签、用时、备注）
  const [draft, setDraft] = useState<WorkDraft>(() => newDraft(Date.now()));
  const [completing, setCompleting] = useState(false);
  useEffect(() => { if (confirm) setDraft(newDraft(Date.now(), pattern?.build)); }, [confirm]); // eslint-disable-line react-hooks/exhaustive-deps
  const { query } = useRoute();
  const askDone = query.get("done") === "1";
  // 从拼装模式完成后跳回来：自动打开“标记完成”（只开一次）
  useEffect(() => { if (askDone && pattern && pattern.status !== "done") setConfirm(true); }, [askDone, !!pattern]); // eslint-disable-line react-hooks/exhaustive-deps

  // 有未保存的格子修改时，点任何站内链接（导航栏等）都先弹出确认抽屉；关闭标签页由 useLeaveGuard 负责
  useEffect(() => {
    if (!editDirty) return;
    const onClick = (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      const a = (e.target as HTMLElement | null)?.closest?.<HTMLAnchorElement>("a[href^='#/']");
      if (!a) return;
      const href = a.getAttribute("href");
      if (!href) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveHref(href);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [editDirty]);

  if (!pattern) {
    return (
      <div className="empty pegboard pd-notfound">
        <h3>找不到这张图纸</h3>
        <p>它可能已被删除，或还没从其他设备同步过来。</p>
        <a className="btn" href="#/gallery"><Icon name="back" />回到图库</a>
      </div>
    );
  }

  const save = (patch: Partial<Pattern>) => putRecords("patterns", [{ ...pattern, ...patch, updatedAt: Math.max(Date.now(), pattern.updatedAt + 1) }]);
  const copies = Math.max(1, pattern.copies || 1);
  const total = totalOf(pattern.counts);
  const costEst = estimatePatternCost(pattern.counts, data.txns, copies);
  const matrix = matrixOf(pattern);
  const hasMatrix = !!matrix && !!pattern.width && !!pattern.height;
  const available: View[] = [...(hasMatrix ? ["matrix" as const] : []), ...(pattern.previewId ? ["preview" as const] : []), ...(pattern.imageId ? ["source" as const] : [])];
  const current: View | null = view && available.includes(view) ? view : available[0] ?? null;
  const used = Object.keys(pattern.counts).filter((c) => pattern.counts[c] > 0).length;
  const savedSource = pattern.stockRecolor?.origCounts ?? pattern.counts;
  const reviewedCodes = Object.keys(review?.counts ?? {});
  const reviewCodes = review?.complete
    ? Array.from(new Set([...reviewedCodes, ...Object.keys(savedSource), ...Object.keys(review.recognitionCounts)]))
    : reviewedCodes;
  const discrepancy = (code: string) => Math.abs((review?.counts[code] ?? 0) - (review?.recognitionCounts[code] ?? 0));
  reviewCodes.sort((a, b) => discrepancy(b) - discrepancy(a) || compareCodes(a, b));
  const canCorrectSavedLegend = pattern.kind === "recognized" && !pattern.stockRecolor;
  // 早期记录只存了 correction.ocr。把这条真正读过的值合成只读快照，
  // 这样撤回校正后仍能看见原读数；从未读到的色号仍是“未读到”。
  const savedLegend = savedLegendSnapshot(pattern.recognitionLegend, pattern.legendCorrections);
  const savedEvidenceParts = [
    savedLegend ? "原图图例" : null,
    pattern.recognitionGrid ? "逐格网格" : null,
    pattern.recognitionCounts ? "原色采用量" : null
  ].filter((part): part is string => !!part);
  const savedEvidenceHint = savedEvidenceParts.length
    ? `这张图纸保存了${savedEvidenceParts.join("、")}；它们不会被这次编辑或格子修改覆盖。${savedEvidenceParts.length < 3 ? `未保存的${[!savedLegend && "图例", !pattern.recognitionGrid && "网格", !pattern.recognitionCounts && "原色采用量"].filter(Boolean).join("、")}会显示“未读到”。` : ""}`
    : "这是一张旧图，未保留原图的图例、网格或原色采用读数；不能把现在手填的数量当成 OCR，缺失项会显示“未读到”。";
  const savedEvidenceRows = editing && canCorrectSavedLegend ? selectSavedReviewRows(editing, {
    legend: savedLegend,
    grid: pattern.recognitionGrid,
    baseline: pattern.recognitionCounts,
    verifiedPrint: pattern.recognitionLegendVerified,
    corrections: editingCorrections ?? {}
  }) : undefined;

  const startUsageEdit = () => {
    setEditing({ ...pattern.counts });
    setEditingCorrections({ ...pattern.legendCorrections });
  };
  const cancelUsageEdit = () => { setEditing(null); setEditingCorrections(null); };
  const saveUsageEdit = async () => {
    if (!editing) return;
    const corrections = editingCorrections ?? {};
    const keptReasons = (pattern.reviewReasons ?? []).filter((reason) => !reason.startsWith("人工校正图例："));
    const reviewReasons = [...legendCorrectionReasons(corrections), ...keptReasons];
    await save({
      counts: cleanCounts(editing),
      // 用量编辑绝不能改写 recognition* 原图证据，也不会写库存流水。
      // 老记录若仅在 correction.ocr 留下读数，这次保存把它冻结为正式快照；
      // 之后撤回 correction / 刷新页面仍能看见真正读过的原图例。
      recognitionLegend: savedLegend ? { ...savedLegend } : undefined,
      legendCorrections: Object.keys(corrections).length ? corrections : undefined,
      reviewReasons: reviewReasons.length ? reviewReasons : undefined
    });
    cancelUsageEdit();
    toast("用量已更新");
  };

  const startBuild = () => {
    if (pattern.status === "idea" || pattern.status === "planned") void save({ status: "making" });
    navigate(`/build/${pattern.id}`);
  };
  const closeCellEditor = () => { setEditingCells(false); setEditDirty(false); setLiveCounts(null); };
  const saveCells = async (edited: NonNullable<typeof matrix>, counts: Counts, original: NonNullable<typeof matrix>) => {
    const patch = editedPatternPatch(pattern, original, edited, counts);
    if (!patch) { closeCellEditor(); return; }
    const before = pattern;
    setSavingCells(true);
    try {
      await save(patch);
      closeCellEditor();
      toast("格子修改已保存", { label: "撤销", run: () => void putRecords("patterns", [{ ...before, updatedAt: Date.now() + 1 }]) });
    } catch (e) { toast(e instanceof Error ? `保存失败：${e.message}` : "保存失败"); }
    finally { setSavingCells(false); }
  };

  const rename = async () => {
    const name = (renaming ?? "").trim();
    setRenaming(null);
    if (name && name !== pattern.name) await save({ name });
  };

  const reopenPlan = planReopen(pattern, data.txns);
  const setStatus = (s: PatternStatus) => {
    if (s === pattern.status) return;
    if (s === "done") { setConfirm(true); return; }
    if (pattern.status === "done" && reopenPlan.ask) { setReopen(s); return; }
    // 没扣过库存的完成（或扣的记录已找不到）：直接改状态；若带着“已扣库存”标记则一并清掉
    if (pattern.status !== "done") { void putRecords("patterns", [{ ...pattern, status: s, updatedAt: Math.max(Date.now(), pattern.updatedAt + 1) }]); return; }
    // 刚刚才标记完成、记录还是空白的，多半是点错了：把那条空记录一起撤掉（可撤销）；有照片/备注的真实记录不动
    const before = pattern;
    const at = Date.now();
    const { pattern: cleaned, removed } = withCompletionUndone(pattern, at, { onlyBlankWithin: 30 * 60_000 });
    void putRecords("patterns", [reopenedPattern(cleaned, s, at)]);
    if (removed) toast(`已改回${STATUS_LABEL[s]}，刚才那条空白的完工记录也撤掉了`, { label: "撤销", run: () => void putRecords("patterns", [{ ...before, updatedAt: Date.now() + 2 }]) });
  };

  /** 重新打开已完成的图纸。refund = 把当初扣的豆子用新的“调整”流水放回库存；否则库存保持不变。 */
  const reopenTo = async (s: PatternStatus, refund: boolean) => {
    setReopen(null);
    const before = pattern;
    const at = Date.now();
    const refunds = refund ? refundTxns(reopenPlan.originals, pattern, STATUS_LABEL[s], data.device.deviceId, at) : [];
    if (refunds.length) await putRecords("txns", refunds);
    // 选“放回库存”= 当初点错了：这次完成留下的完工记录一并撤掉；选“保持已扣除”= 做成了，记录留着
    const { pattern: cleaned, removed } = refund ? withCompletionUndone(pattern, at) : { pattern, removed: undefined };
    await putRecords("patterns", [reopenedPattern(cleaned, s, at)]);
    releaseImages([removed?.photoId]);
    const back = refunds.reduce((a, t) => a + t.delta, 0);
    const tail = removed ? "，这次的完工记录也撤掉了" : "";
    toast(back > 0 ? `已改回${STATUS_LABEL[s]}，${fmt(back)} 颗豆子放回了库存${tail}` : `已改回${STATUS_LABEL[s]}，库存保持已扣除${tail}`, {
      label: "撤销",
      run: async () => {
        if (refunds.length) await softDelete("txns", refunds.map((t) => t.id));
        await putRecords("patterns", [{ ...before, updatedAt: Date.now() + 2 }]);
      }
    });
  };

  const complete = async (deduct: boolean) => {
    if (completing) return;
    setCompleting(true);
    const before = pattern;
    let input: Awaited<ReturnType<typeof draftToInput>>;
    try { input = await draftToInput(draft, Date.now()); } finally { setCompleting(false); }
    setConfirm(false);
    if (input.photoFailed) toast("照片没存上，已不带照片记录完成");
    const finish = (base: Pattern) => putRecords("patterns", [completedPattern(base, input.input)]);
    if (deduct && !pattern.consumed) {
      const txns = consumeTxns(pattern, data.device.deviceId);
      await putRecords("txns", txns);
      await finish({ ...pattern, consumed: true });
      toast(`已完成，扣除 ${fmt(total * copies)} 颗`, {
        label: "撤销",
        run: async () => {
          await softDelete("txns", txns.map((t) => t.id));
          await putRecords("patterns", [{ ...before, updatedAt: Date.now() }]);
          releaseImages([input.input.photoId], 0); // 撤销后这次新存的成品照片没人用了
        }
      });
    } else {
      await finish(pattern);
      toast("已标记完成", { label: "撤销", run: async () => { await putRecords("patterns", [{ ...before, updatedAt: Date.now() }]); releaseImages([input.input.photoId], 0); } });
    }
  };

  const remove = async () => {
    setDeleteAsk(false);
    const before = pattern;
    await softDelete("patterns", [pattern.id]);
    navigate("/gallery");
    toast("已删除图纸", { label: "撤销", run: () => void putRecords("patterns", [{ ...before, deleted: false, updatedAt: Date.now() + 1 }]) });
  };

  const rowsFor = () => Object.keys(pattern.counts).filter((c) => pattern.counts[c] > 0).sort((a, b) => pattern.counts[b] - pattern.counts[a] || compareCodes(a, b));
  const exportCsv = () => {
    const rows = rowsFor().map((c) => ({ code: c, name: colorOf(c)?.nameZh ?? "", each: pattern.counts[c], total: pattern.counts[c] * copies, stock: Math.max(0, stock[c] ?? 0), gap: Math.max(0, pattern.counts[c] * copies - Math.max(0, stock[c] ?? 0)) }));
    const csv = countsToCsv(rows, [["code", "色号"], ["name", "颜色"], ["each", "每份"], ["total", `×${copies} 份`], ["stock", "库存"], ["gap", "缺口"]]);
    download(`${pattern.name}-用量.csv`, new Blob([csv], { type: "text/csv;charset=utf-8" }));
  };
  // 导出图纸 PNG：黑线分格、边上标数字、底部色号统计，和小红书上常见的图纸一样（画法在引擎的 sheet 模式里）
  const sheet = sheetPlan(pattern, matrix);
  const exportSheet = async () => {
    if (!sheet.ok || sheetBusy) return;
    setSheetBusy(true);
    try {
      const cellSize = previewCellSize(sheet.design, getHighResolutionCellSize(sheet.design));
      const blob = await renderDesignToBlob(sheet.design, PALETTE, { cellSize, showLabels: true, boardLineEvery: sheet.boardLineEvery, showCoordinates: true, sheet: true });
      download(sheet.fileName, blob);
      toast(`已导出 ${sheet.fileName}`);
    } catch (e) { toast(e instanceof Error ? `导出图纸失败：${e.message}` : "导出图纸失败"); }
    finally { setSheetBusy(false); }
  };
  const copyUsage = async () => {
    const text = `${pattern.name}${copies > 1 ? `（×${copies} 份）` : ""}\n` + rowsFor().map((c) => `${c} ${pattern.counts[c] * copies}`).join("\n") + `\n共 ${fmt(total * copies)} 颗，${used} 色`;
    toast((await copyText(text)) ? "用量已复制" : "复制失败，请手动选择");
  };

  const addTags = () => {
    const add = parseTags(tagText);
    setTagText("");
    if (add.length) void save({ tags: Array.from(new Set([...pattern.tags, ...add])) });
  };

  const short = confirm && !pattern.consumed ? readiness(pattern, stock).missing : [];

  return (
    <div>
      <a className="btn btn-ghost btn-sm" href="#/gallery" style={{ marginBottom: 8 }}><Icon name="back" />图库</a>
      <header className="pd-head">
        <div className="pd-title">
          {renaming !== null ? (
            <input className="input" autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onBlur={rename}
              onKeyDown={(e) => { if (e.key === "Enter") void rename(); if (e.key === "Escape") setRenaming(null); }} aria-label="图纸名称" />
          ) : (
            <>
              <h1>{pattern.name}</h1>
              <button className="btn btn-ghost btn-sm" onClick={() => setRenaming(pattern.name)} aria-label="重命名"><Icon name="edit" /></button>
            </>
          )}
        </div>
        <div className="pd-controls">
          <div className="pd-controls-main">
            <div className="seg" role="group" aria-label="状态">
              {STEPS.map((s) => <button key={s} type="button" aria-pressed={pattern.status === s} onClick={() => setStatus(s)}>{STATUS_LABEL[s]}</button>)}
            </div>
            <div className="pd-stepper" role="group" aria-label="份数">
              <span className="meta">份数</span>
              <button type="button" className="btn btn-sm" onClick={() => void save({ copies: Math.max(1, copies - 1) })} disabled={copies <= 1} aria-label="减少一份">−</button>
              <b className="num" style={{ minWidth: 24, textAlign: "center" }} aria-live="polite"><DiffNumber value={copies} format={String} /></b>
              <button type="button" className="btn btn-sm" onClick={() => void save({ copies: Math.min(99, copies + 1) })} aria-label="增加一份">+</button>
            </div>
            {pattern.verifiedAt == null ? (
              <button type="button" className="btn btn-sm" onClick={() => void save({ verifiedAt: Date.now() }).then(() => toast("已标为核对过"))}>标为已核对</button>
            ) : <span className="chip chip-leaf"><Icon name="check" size={12} />已核对</span>}
          </div>
          <div className="pd-controls-meta">
            <span className="meta num">{METHOD_LABEL[pattern.method]} · {fmt(total)} 颗 · {used} 色{pattern.width ? ` · ${pattern.width}×${pattern.height}` : ""} · 更新 {fmtTime(pattern.updatedAt)}</span>
            {costEst.estimatedTotal !== null ? (
              <span
                className="chip num"
                title={`按入库加权均价估算（已定价色号占比 ${Math.round(costEst.coverage * 100)}%，含 ×${copies} 份）`}
              >
                材料成本 ≈ ¥{costEst.estimatedTotal.toFixed(2)}
              </span>
            ) : null}
            {pattern.confidence != null ? <span className={`chip num ${pattern.confidence >= 0.8 ? "chip-leaf" : pattern.confidence >= 0.5 ? "chip-amber" : "chip-iron"}`} title="综合颜色、图例差异、图上标注与网格容量；有疑点时最高 69%">整体可信度 {Math.round(pattern.confidence * 100)}%</span> : null}
            {pattern.colorMatch != null ? <span className="chip num" title="只看格子颜色与色卡的吻合度">颜色匹配 {Math.round(pattern.colorMatch * 100)}%</span> : null}
            {pattern.consumed ? <span className="chip chip-leaf">已扣库存</span> : null}
            <PatternKit pattern={pattern} />
          </div>
        </div>
      </header>

      {pattern.reviewReasons?.length ? (
        <div className="notice" role="note" style={{ marginBottom: 12 }}>
          <span><b>保存时的自动检查：</b>{pattern.reviewReasons.join("；")}。{pattern.verifiedAt == null ? "对照原图确认后，点上方「标为已核对」。" : ""}</span>
        </div>
      ) : null}

      <div className="pd-grid">
        <section className="panel panel-pad pd-image stack">
          {(available.length > 1 && !editingCells) || (current === "matrix" && matrix && !editingCells) ? (
            <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
              {available.length > 1 ? (
                <div className="seg" role="group" aria-label="图片视图">
                  {available.map((v) => <button key={v} aria-pressed={current === v} onClick={() => setView(v)}>{v === "matrix" ? "拼豆图" : v === "preview" ? "预览图" : "原图"}</button>)}
                </div>
              ) : <span />}
              {current === "matrix" && matrix ? <button className="btn btn-sm" onClick={() => { setFocus(null); setEditingCells(true); }}><Icon name="edit" />编辑格子</button> : null}
            </div>
          ) : null}
          {current === "matrix" && matrix && editingCells ? (
            <MatrixEditor matrix={matrix} counts={pattern.counts} width={pattern.width!} height={pattern.height!}
              onSave={saveCells} onCancel={closeCellEditor} onCountsChange={setLiveCounts} onDirtyChange={setEditDirty} saving={savingCells} />
          ) : current === "matrix" && matrix ? (
            <MatrixView matrix={matrix} width={pattern.width!} height={pattern.height!} focusCode={focus} />
          ) : current === "preview" ? (
            previewUrl ? <ZoomImage src={previewUrl} alt="预览图" /> : <div className="empty pegboard">图片同步中…</div>
          ) : current === "source" ? (
            sourceUrl ? <ZoomImage src={sourceUrl} alt="原图" /> : <div className="empty pegboard">图片同步中…</div>
          ) : <div className="empty pegboard"><h3>没有图片</h3><p>这张图纸是手动录入的</p></div>}
          {focus ? (
            <div className="row">
              <span className="chip chip-iron">高亮 {focus}</span>
              <button className="btn btn-sm btn-ghost" onClick={() => setFocus(null)}>取消高亮</button>
              {current !== "matrix" && hasMatrix ? <button className="btn btn-sm" onClick={() => setView("matrix")}>在拼豆图上查看</button> : null}
            </div>
          ) : null}
          {focus && !hasMatrix ? <p className="meta">这张图纸没有保存每格的颜色，无法在图上高亮。</p> : null}
        </section>

        <section className="stack">
          {review && <details className="panel panel-pad pd-review" open={query.get("review") === "1" || undefined}>
            <summary>原图用量复核 · {review.complete ? "完整图例" : Object.keys(review.counts).length ? "部分可读" : "缺少图例"}</summary>
            <p className="meta">{review.note}</p>
            {Object.keys(review.counts).length > 0 && <>
              <p className="meta">每份颗数，含纸面描边。「保存原色」取这条记录换色前的用量。「自动识别」为 {review.reviewedAt} 复核时的结果。</p>
              <div className="row"><button className="btn btn-sm" onClick={() => setView("source")}>查看原图</button>
                <button className="btn btn-sm" onClick={async () => {
                  const lines = reviewedCodes.slice().sort(compareCodes).map(code => `${code}\t${review.counts[code]}`);
                  const copied = await copyText([`色号\t${review.complete ? "原图用量" : "已核对的部分用量"}（每份）`, ...lines].join("\n"));
                  toast(copied ? "已复制核对用量" : "复制失败，请重试");
                }}>复制已核对用量</button></div>
              <table className="table"><thead><tr><th>色号</th><th>原图核对</th><th>保存原色</th><th>自动识别</th></tr></thead><tbody>
                {reviewCodes.map(code =>
                  <tr key={code}><th scope="row">{code}</th><td>{review.counts[code] ?? 0}</td><td>{savedSource[code] ?? 0}</td><td>{review.recognitionCounts[code] ?? 0}</td></tr>
                )}
              </tbody></table>
            </>}
          </details>}
          <div className="panel">
            <div className="panel-head">
              <h3>用量与库存</h3>
              {editing ? (
                <div className="row">
                  <button className="btn btn-sm btn-ghost" onClick={cancelUsageEdit}>取消</button>
                  <button className="btn btn-sm btn-primary" onClick={() => void saveUsageEdit()}>保存</button>
                </div>
              ) : <button className="btn btn-sm" onClick={startUsageEdit}><Icon name="edit" />编辑用量</button>}
            </div>
            <CountSortToggle value={sortBy} onChange={setSortBy} />
            {editing ? <>
              {canCorrectSavedLegend && savedEvidenceRows ? <>
                <p className="meta pd-legend-snapshot" data-original-legend>{savedEvidenceHint}</p>
                <LegendCorrectionEditor rows={savedEvidenceRows} corrections={editingCorrections ?? {}}
                  onSet={(code, value, ocr) => {
                    const next = setLegendCorrection(editing, editingCorrections ?? {}, code, value, ocr);
                    setEditing(next.counts); setEditingCorrections(next.corrections);
                  }}
                  onUndo={(code) => {
                    const next = undoLegendCorrection(editing, editingCorrections ?? {}, code);
                    setEditing(next.counts); setEditingCorrections(next.corrections);
                  }}
                  onUndoAll={() => {
                    const next = undoAllLegendCorrections(editing, editingCorrections ?? {});
                    setEditing(next.counts); setEditingCorrections(next.corrections);
                  }} />
              </> : pattern.kind === "recognized" && pattern.stockRecolor ? <p className="notice" data-original-legend-locked>这张图纸已按库存/套装换色；当前数量是替代色，不能与原图图例混用。请先恢复原色，再校正原图例。</p> : null}
              <CountsEditor counts={editing} sortBy={sortBy} onChange={setEditing} evidenceRows={savedEvidenceRows} />
            </> : <DetailTable counts={editingCells && liveCounts ? liveCounts : pattern.counts} copies={copies} stock={stock} inventoryReady={inventoryReady} focusCode={focus} sortBy={sortBy} onPick={(c) => setFocus((f) => (f === c ? null : c))} />}
          </div>

          <ShortageSwapEntry pattern={pattern} inventoryReady={inventoryReady} />

          <StockRecolorCard pattern={pattern} />

          <div className="panel panel-pad stack">
            <div className="pd-actions">
              {hasMatrix && pattern.status !== "done" ? <button className="btn btn-primary" onClick={startBuild}>{pattern.build ? "继续拼" : "开始拼"}</button> : null}
              {pattern.status !== "done" ? <AddToQueueButton id={pattern.id} /> : null}
              {pattern.status !== "done" ? <button className="btn btn-iron" onClick={() => setConfirm(true)} disabled={!total}><Icon name="check" />标记完成</button> : null}
              {hasMatrix ? <a className="btn" href={`#/print/${pattern.id}`} data-print-link>打印分板图纸</a> : null}
              <button className="btn" onClick={exportCsv} disabled={!total}><Icon name="download" />导出 CSV</button>
              <button className="btn" data-export-sheet data-busy={sheetBusy ? "true" : undefined} onClick={() => void exportSheet()} disabled={!sheet.ok || sheetBusy} aria-busy={sheetBusy} title={sheet.ok ? "导出带黑线分格、边缘数字和底部色号统计的图纸图片" : sheet.reason}><Icon name="download" />{sheetBusy ? "正在生成…" : "导出图纸 PNG"}</button>
              <button className="btn" onClick={copyUsage} disabled={!total}><Icon name="copy" />复制用量</button>
              <button type="button" className="btn btn-ghost" onClick={() => setDeleteAsk(true)}><Icon name="trash" />删除</button>
            </div>
            {!sheet.ok ? <p className="meta" data-export-sheet-reason>不能导出图纸 PNG：{sheet.reason}。</p> : null}
          </div>

          <WorkPanel pattern={pattern} />

          <div className="panel panel-pad stack">
            <span className="label">标签</span>
            <div className="pd-tags">
              {pattern.tags.map((t) => (
                <span className="chip pd-tag" key={t}>
                  <span>{t}</span>
                  <button type="button" className="pd-tag-del" aria-label={`移除标签 ${t}`} onClick={() => void save({ tags: pattern.tags.filter((x) => x !== t) })}><Icon name="x" size={12} /></button>
                </span>
              ))}
              <form className="pd-tag-form" onSubmit={(e) => { e.preventDefault(); addTags(); }}>
                <input className="input pd-tag-input" placeholder="添加标签" value={tagText} onChange={(e) => setTagText(e.target.value)} aria-label="添加标签" />
                <button type="submit" className="btn btn-sm" disabled={!tagText.trim()}>添加</button>
              </form>
            </div>
            <label className="field"><span>备注</span>
              <textarea className="textarea" key={pattern.updatedAt} defaultValue={pattern.notes} placeholder="例如：用哪块板、烫多久…" onBlur={(e) => { if (e.target.value !== pattern.notes) void save({ notes: e.target.value }); }} />
            </label>
          </div>
        </section>
      </div>

      {confirm ? (
        <Sheet title="标记完成" onClose={() => setConfirm(false)}
          footer={<>
            <button className="btn" disabled={completing} onClick={() => void complete(false)}>只标记完成</button>
            {!pattern.consumed ? <button className="btn btn-iron" disabled={completing} onClick={() => void complete(true)}>扣除库存并完成</button> : null}
          </>}>
          {pattern.consumed ? <p>这张图纸已经扣过库存，只会更新状态。</p> : <p>将从库存扣除 <b className="num">{fmt(total * copies)}</b> 颗（<b className="num">{used}</b> 色{copies > 1 ? `，${copies} 份` : ""}）。库存不足的色号会变成负数，之后可在“豆盒库存”里盘点修正。</p>}
          {!pattern.consumed && inventoryReady && short.length ? (
            <div data-short-list>
              <p className="meta" style={{ marginTop: 8 }}>其中 <b className="num">{short.length}</b> 个色号库存不够，扣完会变成负数：</p>
              <p style={{ marginTop: 4 }}>{short.slice(0, 8).map((m) => <span className="chip chip-amber" key={m.code} style={{ marginRight: 6, marginBottom: 4 }}>{m.code} 差 {fmt(m.need - m.have)}</span>)}{short.length > 8 ? <span className="meta">等 {short.length} 个</span> : null}</p>
            </div>
          ) : null}
          <h4 className="wk-sheet-h">完工记录（都可以不填，之后也能补）</h4>
          <WorkFields draft={draft} now={Date.now()} onChange={setDraft} />
        </Sheet>
      ) : null}
      {reopen ? (
        <Sheet title="重新打开这张图纸" onClose={() => setReopen(null)}
          footer={<>
            <button className="btn" data-reopen-keep onClick={() => void reopenTo(reopen, false)}>保持已扣除</button>
            <button className="btn btn-primary" data-reopen-refund onClick={() => void reopenTo(reopen, true)}>把豆子放回库存</button>
          </>}>
          <div data-reopen-ask>
            <p>这张图纸标记完成时，从库存扣掉了 <b className="num">{fmt(reopenPlan.beads)}</b> 颗（<b className="num">{reopenPlan.colors}</b> 色）。要改成“{STATUS_LABEL[reopen]}”，这些豆子怎么处理？</p>
            <p className="meta"><b>放回库存</b>：当初是点错了、其实没拼，豆子会作为一条新的“调整”记录加回来（记录里能看到）。<br /><b>保持已扣除</b>：这张已经拼好了，你想再拼一份，库存不变。</p>
            <p className="meta">两种选择都会让图纸重新出现在采购清单里；之后可以在提示里撤销。</p>
          </div>
        </Sheet>
      ) : null}
      {deleteAsk ? (
        <ConfirmSheet
          title="删除图纸"
          message={`确定删除“${pattern.name}”？删除后可在底部提示中撤销。`}
          confirmLabel="确认删除"
          danger
          onConfirm={() => void remove()}
          onCancel={() => setDeleteAsk(false)}
        />
      ) : null}
      {leaveHref ? (
        <ConfirmSheet
          title="放弃未保存的格子修改？"
          message="格子的修改还没保存，离开后将丢失当前编辑内容。"
          confirmLabel="离开页面"
          danger
          onConfirm={() => {
            const target = leaveHref;
            setLeaveHref(null);
            closeCellEditor();
            navigate(target);
          }}
          onCancel={() => setLeaveHref(null)}
        />
      ) : null}
    </div>
  );
}
