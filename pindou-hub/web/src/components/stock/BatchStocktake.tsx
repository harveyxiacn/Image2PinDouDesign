// 批量快速盘点 + 批量设低库存 + AI 语音报数盘点弹窗
import { useMemo, useRef, useState } from "react";
import { Bead, Icon, Sheet, fmt, toast } from "../ui";
import { putRecords, useData } from "../../lib/db";
import { compareCodes, stockByCode } from "../../lib/inventory";
import { uid, type Txn } from "../../lib/model";
import { ALL_CODES, colorOf } from "../../lib/palette";
import { seriesOf } from "../../lib/stockview";
import { parseVoiceStocktake } from "../../lib/voiceStocktake";
import { addTxns, deviceId } from "./actions";
import "./stock.css";

type Props = { onClose: () => void };

type SpeechRecognitionCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export function BatchStocktake({ onClose }: Props) {
  const data = useData();
  const stock = useMemo(() => stockByCode(data.txns), [data.txns]);
  const [series, setSeries] = useState("A");
  const [onlyRecorded, setOnlyRecorded] = useState(true);
  const [draftQty, setDraftQty] = useState<Record<string, string>>({});
  const [draftFloor, setDraftFloor] = useState<Record<string, string>>({});
  const [voiceText, setVoiceText] = useState("");
  const [listening, setListening] = useState(false);
  const [saving, setSaving] = useState(false);
  const recRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);

  const seriesList = useMemo(() => [...new Set(ALL_CODES.map(seriesOf))].sort((a, b) => compareCodes(a + "1", b + "1")), []);
  const rows = useMemo(() => {
    const base = onlyRecorded ? Object.keys(stock).filter((c) => colorOf(c)) : ALL_CODES;
    return base
      .filter((c) => !series || seriesOf(c) === series)
      .sort(compareCodes);
  }, [onlyRecorded, series, stock]);

  const changedQtyEntries = useMemo(() => {
    const out: Array<{ code: string; current: number; next: number }> = [];
    for (const [code, val] of Object.entries(draftQty)) {
      const trimmed = val.trim();
      if (trimmed === "") continue;
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n < 0) continue;
      const rounded = Math.round(n);
      const current = stock[code] ?? 0;
      if (rounded !== current) out.push({ code, current, next: rounded });
    }
    return out;
  }, [draftQty, stock]);

  const changedFloorEntries = useMemo(() => {
    const out: Array<{ code: string; floor: number }> = [];
    for (const [code, val] of Object.entries(draftFloor)) {
      const trimmed = val.trim();
      if (trimmed === "") continue;
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n < 0) continue;
      out.push({ code, floor: Math.round(n) });
    }
    return out;
  }, [draftFloor]);

  const applyVoiceText = (text: string) => {
    const parsed = parseVoiceStocktake(text);
    if (!parsed.length) {
      toast("未识别到“色号 + 数量”，试试如：A1 剩 300，H7 1200，C9 没了");
      return;
    }
    setDraftQty((prev) => {
      const next = { ...prev };
      for (const item of parsed) next[item.code] = String(item.qty);
      return next;
    });
    setSeries("");
    setOnlyRecorded(false);
    toast(`已解析 ${parsed.length} 个色号，确认后点击下方保存`);
  };

  const toggleVoice = () => {
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      toast("当前浏览器不支持语音识别，可直接在下方输入框粘贴报数文本");
      return;
    }
    const rec = new Ctor();
    rec.lang = "zh-CN";
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (ev) => {
      let chunk = "";
      for (let i = 0; i < ev.results.length; i += 1) {
        chunk += ev.results[i][0]?.transcript ?? "";
        chunk += "，";
      }
      setVoiceText((prev) => (prev ? `${prev} ${chunk}` : chunk).trim());
    };
    rec.onerror = () => { setListening(false); toast("语音识别中断，请检查麦克风权限"); };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const commit = async () => {
    if (!changedQtyEntries.length && !changedFloorEntries.length) {
      toast("没有需要保存的变动");
      return;
    }
    setSaving(true);
    try {
      const now = Date.now();
      const batchId = uid("chk");
      const dev = deviceId();
      if (changedQtyEntries.length) {
        const txns: Txn[] = changedQtyEntries.map(({ code, current, next }) => ({
          id: uid("t"),
          code,
          delta: next - current,
          absoluteQty: next,
          kind: "stocktake",
          batchId,
          note: "快速批量盘点",
          device: dev,
          at: now,
          updatedAt: now
        }));
        await addTxns(txns, `已完成 ${txns.length} 色盘点`);
      }
      if (changedFloorEntries.length) {
        const nextMinStock = { ...data.prefs.minStock };
        for (const { code, floor } of changedFloorEntries) nextMinStock[code] = floor;
        await putRecords("prefs", [{ ...data.prefs, minStock: nextMinStock, updatedAt: Date.now() }]);
        toast(`已更新 ${changedFloorEntries.length} 色最低库存线`);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      title="快速批量盘点 & 语音报数"
      onClose={onClose}
      footer={
        <div className="sk-st-foot">
          <span className="meta num">待盘点 {changedQtyEntries.length} 色 · 改预警 {changedFloorEntries.length} 色</span>
          <div className="row">
            <button type="button" className="btn" onClick={onClose}>取消</button>
            <button type="button" className="btn btn-iron" disabled={saving || (!changedQtyEntries.length && !changedFloorEntries.length)} onClick={() => void commit()}>
              {saving ? "保存中…" : "保存盘点结果"}
            </button>
          </div>
        </div>
      }
    >
      <div className="stack">
        <div className="panel sk-st-voice">
          <div className="sk-st-voice-head">
            <strong>语音 / 文本一键报数</strong>
            <button type="button" className={`btn btn-sm ${listening ? "btn-iron" : ""}`} onClick={toggleVoice}>
              <Icon name="wand" />{listening ? "停止录音" : "开始语音报数"}
            </button>
          </div>
          <form className="sk-st-voice-row" onSubmit={(e) => { e.preventDefault(); applyVoiceText(voiceText); }}>
            <input
              className="input"
              placeholder="例如：A1 剩 300，H7 1200，C9 没了"
              aria-label="语音或文本报数内容"
              value={voiceText}
              onChange={(e) => setVoiceText(e.target.value)}
            />
            <button type="submit" className="btn btn-sm">解析填入</button>
          </form>
        </div>

        <div className="sk-st-bar">
          <div className="inv-scroll sk-scroll">
            <div className="seg" role="group" aria-label="色系">
              <button type="button" aria-pressed={series === ""} onClick={() => setSeries("")}>全部</button>
              {seriesList.map((s) => (
                <button key={s} type="button" aria-pressed={series === s} onClick={() => setSeries(s)}>{s}</button>
              ))}
            </div>
          </div>
          <label className="sk-st-check">
            <input type="checkbox" checked={onlyRecorded} onChange={(e) => setOnlyRecorded(e.target.checked)} />
            仅显示已有记录色号
          </label>
        </div>

        <div className="sk-st-wrap">
          <table className="sk-st-table">
            <thead>
              <tr>
                <th>色号</th>
                <th className="r">系统库存</th>
                <th>实盘数量</th>
                <th>最低库存线</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((code) => {
                const c = colorOf(code);
                const have = stock[code] ?? 0;
                const floor = data.prefs.minStock[code] ?? data.prefs.lowStock;
                return (
                  <tr key={code}>
                    <td>
                      <span className="sk-st-code">
                        <Bead code={code} size={18} />
                        <b className="code">{code}</b>
                        {c?.nameZh ? <span className="meta sk-st-name">{c.nameZh}</span> : null}
                      </span>
                    </td>
                    <td className="r num">{fmt(have)}</td>
                    <td>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        className="input num sk-st-qty"
                        aria-label={`${code} 实盘数量`}
                        placeholder={String(have)}
                        value={draftQty[code] ?? ""}
                        onChange={(e) => setDraftQty((p) => ({ ...p, [code]: e.target.value }))}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        className="input num sk-st-floor"
                        aria-label={`${code} 最低库存线`}
                        placeholder={String(floor)}
                        value={draftFloor[code] ?? ""}
                        onChange={(e) => setDraftFloor((p) => ({ ...p, [code]: e.target.value }))}
                      />
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr><td colSpan={4} className="meta sk-st-empty">当前筛选下暂无色号</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Sheet>
  );
}
