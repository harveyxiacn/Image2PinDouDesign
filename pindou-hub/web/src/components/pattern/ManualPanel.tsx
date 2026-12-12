import { useMemo, useRef, useState } from "react";
import { parseLegendText } from "../../lib/recognize/legend";
import { ALL_CODES, managedCodes, normalizeKitId } from "../../lib/palette";
import { useData } from "../../lib/db";
import { stockByCode } from "../../lib/inventory";
import { saveImage } from "../../lib/images";
import type { Counts } from "../../lib/model";
import { parseWorkshopUsage, type WorkshopUsagePreview } from "../../lib/workshopUsage";
import { findPlannedPatternDuplicates, formatDuplicatePatternNotice } from "../../lib/patternDuplicates";
import { ConfirmSheet, navigate, toast } from "../ui";
import CountsEditor from "./CountsEditor";
import ImageDrop from "./ImageDrop";
import SaveForm, { type SaveValues } from "./SaveForm";
import { createPattern } from "./save";

const VALID = new Set(ALL_CODES);

export default function ManualPanel() {
  const [counts, setCounts] = useState<Counts>({});
  const [text, setText] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [usagePreview, setUsagePreview] = useState<WorkshopUsagePreview | null>(null);
  const [usageErrors, setUsageErrors] = useState<string[]>([]);
  const [readingUsageFile, setReadingUsageFile] = useState(false);
  const [duplicateAsk, setDuplicateAsk] = useState<{ values: SaveValues; message: string } | null>(null);
  const usageFile = useRef<HTMLInputElement>(null);
  const data = useData();
  const managed = useMemo(() => new Set(managedCodes(normalizeKitId(data.prefs.kitId), stockByCode(data.txns))), [data.prefs.kitId, data.txns]);
  const outside = Object.keys(counts).filter((c) => !managed.has(c));

  const previewWorkshopUsage = (source: string) => {
    const parsed = parseWorkshopUsage(source);
    setUsagePreview(parsed.ok ? parsed.preview : null);
    setUsageErrors(parsed.ok ? [] : parsed.errors);
    setNote("");
  };

  const clearUsagePreview = () => { setUsagePreview(null); setUsageErrors([]); };

  const isCsvPaste = (source: string) => {
    const first = source.replace(/^\uFEFF/, "").split(/\r?\n/).find((line) => line.trim()) ?? "";
    // CSV 表头缺失或损坏也要按表格校验，避免自由文本解析器将 HEX 误作数量。
    return /^\s*"?色号"?\s*[,，\t]/.test(first) || /[,，\t]\s*"?#[\da-fA-F]{6}"?\s*[,，\t]/.test(source);
  };

  const parse = () => {
    if (isCsvPaste(text)) { previewWorkshopUsage(text); return; }
    clearUsagePreview();
    const reading = parseLegendText(text, VALID);
    if (!reading.items.length) { setNote("没有解析出色号。格式示例：A1 120, H7×300"); return; }
    const next = { ...counts };
    let replaced = 0;
    for (const [code, n] of Object.entries(reading.counts)) { if (next[code] !== undefined && next[code] !== n) replaced++; next[code] = n; }
    setCounts(next); setText("");
    setNote(`已设置 ${reading.items.length} 个色号的用量（覆盖同色号${replaced ? `，其中 ${replaced} 个数值已更新` : ""}，其它色号保留）`);
  };

  const readWorkshopUsageFile = async (file: File) => {
    clearUsagePreview();
    setReadingUsageFile(true);
    setNote("");
    try {
      const source = await file.text();
      setText(source);
      previewWorkshopUsage(source);
    }
    catch { setUsagePreview(null); setUsageErrors(["无法读取这个文件，请选择工坊导出的 CSV 或文本文件。"]); }
    finally { setReadingUsageFile(false); }
  };

  const applyWorkshopUsage = () => {
    if (!usagePreview) return;
    setCounts({ ...usagePreview.counts });
    clearUsagePreview(); setText("");
    setNote(`已替换为工坊用量：${usagePreview.colorCount} 个色号，共 ${usagePreview.total.toLocaleString("zh-CN")} 颗。保存后才会加入计划。`);
  };

  const hasUsage = Object.values(counts).some((n) => n > 0);

  const save = async (values: SaveValues) => {
    if (!hasUsage) { toast("用量不能全为 0"); return; }
    if (values.status === "planned") {
      const duplicates = findPlannedPatternDuplicates(data.patterns, counts);
      if (duplicates.length) {
        setDuplicateAsk({ values, message: formatDuplicatePatternNotice(duplicates) });
        return;
      }
    }
    await persist(values);
  };

  const persist = async (values: SaveValues) => {
    setSaving(true);
    try {
      const meta = image ? await saveImage(image, image.name, "source") : null;
      const p = await createPattern(values, { kind: "manual", method: "manual", counts, imageId: meta?.id, confidence: 1 });
      toast("已保存到图库");
      navigate(`/pattern/${p.id}`);
    } catch (e) { toast(e instanceof Error ? e.message : "保存失败"); setSaving(false); }
  };

  return (
    <div className="ap-grid">
      <section className="stack">
        <div className="panel panel-pad stack">
          <label className="field"><span>粘贴用量文字或工坊 CSV</span>
            <textarea className="textarea code" rows={4} value={text} disabled={readingUsageFile}
              onChange={(e) => { setText(e.target.value); clearUsagePreview(); setNote(""); }}
              data-workshop-usage-text placeholder={"A1 120, H7×300\nB12: 45"} />
          </label>
          <div className="row">
            <button className="btn btn-sm" onClick={parse} disabled={!text.trim() || readingUsageFile} data-workshop-usage-parse>
              {isCsvPaste(text) ? "预览工坊用量" : "解析并设置用量"}
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => usageFile.current?.click()} disabled={readingUsageFile}>选择工坊 CSV</button>
            <input ref={usageFile} type="file" hidden accept=".csv,text/csv,text/plain" data-workshop-usage-file onChange={(event) => {
              const file = event.target.files?.[0]; event.target.value = "";
              if (file) void readWorkshopUsageFile(file);
            }} />
            {readingUsageFile ? <span className="meta" role="status">正在读取文件…</span> : null}
            {note ? <span className="meta" role="status">{note}</span> : null}
          </div>
          {usageErrors.length ? <div className="stack" role="alert" data-workshop-usage-errors>
            <b>工坊用量未导入</b>
            <ul className="meta">{usageErrors.map((error) => <li key={error}>{error}</li>)}</ul>
          </div> : null}
          {usagePreview ? <div className="stack" role="status" data-workshop-usage-preview>
            <b>工坊用量预览</b>
            <span className="meta">{usagePreview.colorCount} 个色号，共 {usagePreview.total.toLocaleString("zh-CN")} 颗。将完整替换当前编辑用量，不会与现有数值叠加。</span>
            <div className="row"><button className="btn btn-sm" onClick={applyWorkshopUsage} data-workshop-usage-apply>替换当前用量</button><button className="btn btn-sm btn-ghost" onClick={clearUsagePreview} data-workshop-usage-cancel>取消</button></div>
          </div> : null}
        </div>
        <div className="panel panel-pad stack">
          <b>参考图（可选）</b>
          {image ? <div className="row"><span className="meta">{image.name}</span><button className="btn btn-sm btn-ghost" onClick={() => setImage(null)}>移除</button></div> : <ImageDrop compact title="添加一张图" onFile={setImage} />}
        </div>
      </section>
      <section className="stack">
        <div className="panel"><div className="panel-head"><h3>用量</h3></div><CountsEditor counts={counts} onChange={setCounts} />
          {outside.length ? <p className="meta" role="status" data-outside-hint style={{ padding: "0 14px 12px" }}>{outside.join("、")} 不在你的色卡套装里（也没有库存）。可以照常保存，只是这些颜色需要另外购买。</p> : null}
        </div>
        <div className="panel panel-pad"><SaveForm defaultName="" busy={saving} disabled={!hasUsage || readingUsageFile || !!usagePreview || !!duplicateAsk} onSave={save} /></div>
      </section>
      {duplicateAsk ? <ConfirmSheet
        title="已有相同用量的计划"
        message={duplicateAsk.message}
        confirmLabel="仍要保存"
        onConfirm={() => { setDuplicateAsk(null); void persist(duplicateAsk.values); }}
        onCancel={() => setDuplicateAsk(null)}
      /> : null}
    </div>
  );
}
