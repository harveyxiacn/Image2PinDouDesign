import { useMemo, useState } from "react";
import { parseLegendText } from "../../lib/recognize/legend";
import { ALL_CODES, managedCodes, normalizeKitId } from "../../lib/palette";
import { useData } from "../../lib/db";
import { stockByCode } from "../../lib/inventory";
import { saveImage } from "../../lib/images";
import type { Counts } from "../../lib/model";
import { navigate, toast } from "../ui";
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
  const data = useData();
  const managed = useMemo(() => new Set(managedCodes(normalizeKitId(data.prefs.kitId), stockByCode(data.txns))), [data.prefs.kitId, data.txns]);
  const outside = Object.keys(counts).filter((c) => !managed.has(c));

  const parse = () => {
    const reading = parseLegendText(text, VALID);
    if (!reading.items.length) { setNote("没有解析出色号。格式示例：A1 120, H7×300"); return; }
    const next = { ...counts };
    let replaced = 0;
    for (const [code, n] of Object.entries(reading.counts)) { if (next[code] !== undefined && next[code] !== n) replaced++; next[code] = n; }
    setCounts(next); setText("");
    setNote(`已设置 ${reading.items.length} 个色号的用量（覆盖同色号${replaced ? `，其中 ${replaced} 个数值已更新` : ""}，其它色号保留）`);
  };

  const hasUsage = Object.values(counts).some((n) => n > 0);

  const save = async (values: SaveValues) => {
    if (!hasUsage) { toast("用量不能全为 0"); return; }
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
          <label className="field"><span>粘贴用量文字</span>
            <textarea className="textarea code" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={"A1 120, H7×300\nB12: 45"} />
          </label>
          <div className="row"><button className="btn btn-sm" onClick={parse} disabled={!text.trim()}>解析并设置用量</button>{note ? <span className="meta" role="status">{note}</span> : null}</div>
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
        <div className="panel panel-pad"><SaveForm defaultName="" busy={saving} disabled={!hasUsage} onSave={save} /></div>
      </section>
    </div>
  );
}
