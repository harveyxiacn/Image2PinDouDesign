// 焦点：局域网同步——Hub 电脑上是大号配对码 + 二维码，手机上是配对表单；其下是偏好、数据备份、外观。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { ConfirmSheet, Icon, fmt, fmtTime, toast } from "../components/ui";
import { exportRecords, getSnapshot, putRecords, saveDevice, useData } from "../lib/db";
import { hubInfo, localPairInfo, pairWithHub, syncNow, unpair, useSyncState } from "../lib/sync";
import { normalizeKitId, selectablePaletteKits } from "../lib/palette";
import { currentSeller } from "../lib/sellers";
import { availableDefaultPackSizes } from "../lib/packRounding";
import type { CollectionName } from "../lib/model";
import { checkBackup } from "../lib/backupCheck";
import { copyText, downloadText } from "../components/stock/download";
import { readTheme, saveTheme, type ThemePref } from "../components/stock/theme";
import "./Settings.css";

type Info = Awaited<ReturnType<typeof hubInfo>>;
type Local = Awaited<ReturnType<typeof localPairInfo>>;

export default function Settings() {
  const data = useData();
  const sync = useSyncState();
  const [local, setLocal] = useState<Local>(null);
  const [info, setInfo] = useState<Info>(null);
  const [qr, setQr] = useState("");
  const paired = Boolean(data.device.hubUrl && data.device.token);

  useEffect(() => { void localPairInfo().then(setLocal); }, []);
  useEffect(() => {
    if (!paired) { setInfo(null); return; }
    let alive = true;
    void hubInfo().then((i) => { if (alive) setInfo(i); });
    return () => { alive = false; };
  }, [paired, sync.lastSyncAt]);
  const hubUrl = local?.addresses?.[0]?.url ?? "";
  useEffect(() => {
    if (!hubUrl) { setQr(""); return; }
    let alive = true;
    QRCode.toDataURL(hubUrl, { margin: 1, width: 296 }).then((u) => { if (alive) setQr(u); }).catch(() => setQr(""));
    return () => { alive = false; };
  }, [hubUrl]);

  return (
    <div className="set">
      <div className="page-head"><div><h1>同步与设置</h1><p>数据默认只存在每台设备自己里；在同一个 Wi-Fi 下连上电脑 Hub，设备之间就会自动合并。</p></div></div>
      <SyncSection local={local} info={info} qr={qr} paired={paired} />
      <PrefsSection />
      <DataSection />
      <ThemeSection />
    </div>
  );
}

function CopyBtn({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-sm btn-ghost set-copy" aria-label={`复制${label}`}
      onClick={async () => { const ok = await copyText(text); toast(ok ? `已复制${label}` : "复制失败，请手动选择文字"); if (ok) { setDone(true); window.setTimeout(() => setDone(false), 1500); } }}>
      <Icon name={done ? "check" : "copy"} size={16} />{done ? "已复制" : "复制"}
    </button>
  );
}

const PHASE_TEXT: Record<string, string> = { idle: "已同步", syncing: "同步中…", error: "同步失败", offline: "设备离线", unpaired: "未连接" };
const sizeText = (n: number) => (n === 0 ? "0 KB" : n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function SyncSection({ local, info, qr, paired }: { local: Local; info: Info; qr: string; paired: boolean }) {
  const data = useData();
  const sync = useSyncState();
  const [addr, setAddr] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [unpairAsk, setUnpairAsk] = useState(false);
  const [name, setName] = useState(data.device.deviceName);
  const imageCount = data.images.filter((img) => !img.deleted).length;
  const imageMb = data.images.filter((img) => !img.deleted).reduce((sum, img) => sum + (img.bytes || 0), 0) / 1024 / 1024;

  const pair = async () => {
    setBusy(true); setErr("");
    try { const hub = await pairWithHub(addr, code); toast(`已连接 ${hub}`); setCode(""); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <section className="set-sec">
      <h3>局域网同步</h3>
      {local ? (
        <div className="panel set-hub pegboard">
          {qr ? <img className="set-qr" src={qr} alt="Hub 地址二维码" width={148} height={148} /> : null}
          <div className="stack" style={{ gap: 8 }}>
            <strong>这台电脑就是 Hub</strong>
            <div><div className="label">配对码</div><div className="set-pair" aria-label={`配对码 ${local.pairCode.split("").join(" ")}`}>{local.pairCode}</div></div>
            <div className="meta">手机打开下面的地址（或扫码），输入配对码：</div>
            <div>{local.addresses.map((a) => <div key={a.url} className="row set-addr-row"><code className="code set-addr">{a.url} <span className="meta">{a.name}</span></code><CopyBtn text={a.url} label="Hub 地址" /></div>)}</div>
          </div>
        </div>
      ) : !paired ? (
        <div className="panel panel-pad stack">
          <p className="meta">在电脑上打开拼豆仓 Hub，页面上会显示地址和 6 位配对码。手机和电脑需连着同一个 Wi-Fi。</p>
          <form className="set-form" onSubmit={(e) => { e.preventDefault(); void pair(); }}>
            <label className="field"><span>Hub 地址</span><input className="input" inputMode="url" autoCapitalize="off" placeholder="192.168.1.20:8787" value={addr} onChange={(e) => setAddr(e.target.value)} /></label>
            <label className="field"><span>配对码</span><input className="input code" inputMode="numeric" maxLength={6} placeholder="6 位数字" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>
            <button className="btn btn-iron" type="submit" disabled={busy || !addr.trim() || code.length !== 6}>{busy ? "连接中…" : "配对"}</button>
          </form>
          {err ? <div className="notice iron" role="alert">{err}</div> : null}
        </div>
      ) : null}

      {paired ? (
        <div className="panel panel-pad stack" style={{ marginTop: local ? 12 : 0 }}>
          <div className={`set-status ${sync.phase}`} role="status" aria-live="polite">
            <span className={`sync-dot ${sync.phase}`} aria-hidden="true" />
            <div className="set-status-t"><strong>{PHASE_TEXT[sync.phase] ?? sync.phase}</strong>{sync.message && sync.phase !== "idle" ? <span className="meta">{sync.message}</span> : <span className="meta">上次同步 {fmtTime(sync.lastSyncAt || data.device.lastSyncAt)}</span>}</div>
            {sync.phase === "error" || sync.phase === "offline" ? <button className="btn btn-sm btn-iron" onClick={() => void syncNow()}><Icon name="sync" />重试</button> : null}
          </div>
          <div className="set-kv">
            <span>已连接</span><span>{sync.hubName || info?.name || data.device.hubUrl}</span>
            <span>地址</span><span className="row set-addr-row"><span className="code set-addr">{data.device.hubUrl}</span><CopyBtn text={data.device.hubUrl} label="Hub 地址" /></span>
            <span>上次同步</span><span>{fmtTime(sync.lastSyncAt || data.device.lastSyncAt)}</span>
            <span>待上传</span><span className="num">{data.outbox} 条</span>
            <span>图片体积</span><span className="num">{imageCount} 张 · {imageMb.toFixed(1)} MB</span>
            <span>上次传输</span><span className="num">上传 {sync.lastUpBlobs} 张 · {sizeText(sync.lastUpBytes)} / 下载 {sync.lastDownBlobs} 张 · {sizeText(sync.lastDownBytes)}</span>
          </div>
          <div className="row">
            <button className="btn btn-primary" disabled={sync.phase === "syncing"} onClick={() => void syncNow()}><Icon name="sync" />{sync.phase === "syncing" ? "同步中…" : "立即同步"}</button>
            {!local ? <button type="button" className="btn" onClick={() => setUnpairAsk(true)}>断开</button> : null}
            <label className="row" style={{ marginLeft: 8, minHeight: 36 }}><input type="checkbox" checked={data.device.autoSync} onChange={(e) => void saveDevice({ autoSync: e.target.checked })} style={{ width: 18, height: 18, accentColor: "var(--iron)" }} />自动同步</label>
          </div>
        </div>
      ) : null}

      <div className="panel panel-pad stack" style={{ marginTop: 12 }}>
        <div className="set-kv">
          <span>本设备名称</span>
          <span className="row"><input className="input" value={name} onChange={(e) => setName(e.target.value)} aria-label="设备名称" style={{ flex: 1, minWidth: 120 }} /><button className="btn btn-sm" disabled={!name.trim() || name === data.device.deviceName} onClick={() => void saveDevice({ deviceName: name.trim() }).then(() => toast("已保存设备名称"))}>保存</button></span>
          {info ? (
            <>
              <span>已见设备</span><span>{info.stats.devices.length ? info.stats.devices.map((d) => `${d.name}（${fmtTime(d.lastSeen)}）`).join("、") : "—"}</span>
              <span>本地识图 AI</span>
              <span>{info.ai.available ? <span className="chip chip-leaf">可用 · {info.ai.model}</span> : <span className="chip chip-amber">未启用</span>}
                {!info.ai.available ? <span className="meta" style={{ display: "block", marginTop: 4 }}>{info.ai.reason ? `${info.ai.reason}。` : ""}在 Hub 电脑安装 Ollama，运行 <code className="code">ollama pull qwen2.5vl:7b</code> 即可。</span> : null}</span>
            </>
          ) : null}
        </div>
      </div>
      {unpairAsk ? (
        <ConfirmSheet
          title="断开电脑 Hub"
          message="断开后数据仍保留在本机，只是不再与电脑同步。确定断开？"
          confirmLabel="确定断开"
          danger
          onConfirm={() => { setUnpairAsk(false); void unpair(); }}
          onCancel={() => setUnpairAsk(false)}
        />
      ) : null}
    </section>
  );
}

function PrefsSection() {
  const { prefs } = useData();
  const [low, setLow] = useState(String(prefs.lowStock));
  const [pack, setPack] = useState(String(prefs.packSize));
  const [packMode, setPackMode] = useState<"auto" | "fixed">(prefs.packMode === "fixed" ? "fixed" : "auto");
  const [loss, setLoss] = useState(String(Math.round(prefs.lossRate * 1000) / 10));
  const [kit, setKit] = useState(() => normalizeKitId(prefs.kitId));
  const seller = useMemo(() => currentSeller(prefs), [prefs]);
  const fixedPackOptions = useMemo(() => availableDefaultPackSizes(seller), [seller]);
  const selectedPack = Math.max(1, Math.round(Number(pack)) || 0);
  const fixedPack = fixedPackOptions.includes(selectedPack) ? selectedPack : (fixedPackOptions[0] ?? 1200);
  const save = async () => {
    await putRecords("prefs", [{
      ...prefs, lowStock: Math.max(0, Math.round(Number(low)) || 0), packSize: fixedPack, packMode,
      lossRate: Math.max(0, Number(loss) || 0) / 100, kitId: kit, updatedAt: Date.now()
    }]);
    toast("偏好已保存");
  };
  return (
    <section className="set-sec">
      <h3>偏好</h3>
      <div className="panel panel-pad stack">
        <div className="set-prefs">
          <label className="field"><span>低库存阈值（颗）</span><input className="input num" type="number" inputMode="numeric" min={0} value={low} onChange={(e) => setLow(e.target.value)} /></label>
          <label className="field"><span>包装规格</span><select className="select" aria-label="包装规格方式" data-set-pack-mode value={packMode} onChange={(e) => { const next = e.target.value === "fixed" ? "fixed" : "auto"; setPackMode(next); if (next === "fixed") setPack(String(fixedPack)); }}><option value="auto">按当前卖家在售包装自动搭配</option><option value="fixed">固定规格</option></select></label>
          {packMode === "fixed" ? <label className="field"><span>默认包装规格（颗/包）</span><select className="select" value={String(fixedPack)} onChange={(e) => setPack(e.target.value)}>{fixedPackOptions.map((n) => <option key={n} value={n}>{fmt(n)} 颗</option>)}</select></label> : null}
          <label className="field"><span>损耗率（%）</span><input className="input num" type="number" inputMode="decimal" min={0} value={loss} onChange={(e) => setLoss(e.target.value)} /></label>
          <label className="field"><span>默认色卡套装</span><select className="select" value={kit} onChange={(e) => setKit(e.target.value)}>{selectablePaletteKits(kit).map((k) => <option key={k.id} value={k.id}>{k.name}（{k.codes.length} 色）</option>)}</select></label>
        </div>
        <div className="row"><button className="btn btn-primary" onClick={save}>保存偏好</button><span className="meta">偏好会随同步在所有设备间共享。</span></div>
        <p className="meta">默认报价会自动使用 1200 颗包；A–M 色号在自动模式下也会按 4000 颗套餐计算。固定与逐色规格只显示当前卖家实际出售的包装。</p>
        <p className="meta"><a href="#/purchase?sellers=1" data-settings-sellers>卖家资料</a>：各家的报价、运费和包邮门槛，在采购方案里选用。</p>
      </div>
    </section>
  );
}

function DataSection() {
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => { if (e.usage != null) setUsage({ used: e.usage, quota: e.quota ?? 0 }); }).catch(() => undefined);
  }, []);
  const mb = (n: number) => (n / 1048576 >= 10 ? Math.round(n / 1048576) : Math.round(n / 104857.6) / 10);

  const exportJson = useCallback(() => {
    const records = exportRecords();
    downloadText(`拼豆仓备份-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: "pindou-hub", exportedAt: Date.now(), records }), "application/json");
    toast(`已导出 ${records.length} 条记录（不含图片文件）`);
  }, []);
  const importJson = async (f: File) => {
    setBusy(true);
    try {
      const check = checkBackup(await f.text());
      if (!check.ok) { toast(check.message); return; }
      const list = check.records;
      const local = new Map(exportRecords().map((r) => [`${r.collection}/${r.id}`, r.updatedAt]));
      const by = new Map<CollectionName, Array<Record<string, unknown>>>();
      for (const r of list) {
        if ((local.get(`${r.collection}/${r.id}`) ?? -1) >= r.updatedAt) continue;
        const rec = { ...(r.data as object), id: r.id, updatedAt: r.updatedAt, deleted: r.deleted || undefined };
        const arr = by.get(r.collection as CollectionName) ?? [];
        arr.push(rec); by.set(r.collection as CollectionName, arr);
      }
      let n = 0;
      for (const [collection, records] of by) { await putRecords(collection, records as never); n += records.length; }
      const head = n ? `已导入 ${n} 条较新的记录` : "备份里没有比本机更新的记录";
      toast(check.message ? `${head}。${check.message}` : head);
    } catch { toast("导入失败：文件无法解析"); }
    finally { setBusy(false); if (file.current) file.current.value = ""; }
  };
  const exportFullBundle = async () => {
    const dev = getSnapshot().device;
    if (!dev.hubUrl || !dev.token) {
      toast("需要先连接电脑 Hub 才能导出含图片的完整备份");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${dev.hubUrl}/api/backup/bundle`, { headers: { "x-pindou-token": dev.token } });
      if (!res.ok) throw new Error(`Hub 返回 ${res.status}`);
      const text = await res.text();
      downloadText(`拼豆仓全量含图备份-${new Date().toISOString().slice(0, 10)}.json`, text, "application/json");
      toast("已导出含全部图片原件的完整备份");
    } catch (e) {
      toast(e instanceof Error ? `全量备份失败：${e.message}` : "全量备份失败");
    } finally {
      setBusy(false);
    }
  };
  const runBlobGc = async () => {
    const dev = getSnapshot().device;
    if (!dev.hubUrl || !dev.token) {
      toast("需要先连接电脑 Hub 才能清理服务端孤儿图片");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${dev.hubUrl}/api/gc-blobs?graceMs=0`, { method: "POST", headers: { "x-pindou-token": dev.token } });
      if (!res.ok) throw new Error(`Hub 返回 ${res.status}`);
      const stats = await res.json() as { scanned: number; removed: number; freedBytes: number };
      toast(stats.removed > 0
        ? `已清理 ${stats.removed} 个孤儿图片，释放 ${mb(stats.freedBytes)} MB`
        : `扫描 ${stats.scanned} 个图片，没有需要清理的孤儿文件`);
    } catch (e) {
      toast(e instanceof Error ? `清理失败：${e.message}` : "清理失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="set-sec">
      <h3>数据</h3>
      <div className="panel panel-pad stack">
        <p className="meta">轻量备份包含图纸、库存记录和偏好；如需包含全部图片原件，可使用「含图全量备份」。导入只收比本机更新的记录，不会覆盖你新改的内容。</p>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn" onClick={exportJson}><Icon name="download" />导出备份 JSON</button>
          <button className="btn" disabled={busy} onClick={() => void exportFullBundle()}><Icon name="download" />含图全量备份</button>
          <button className="btn" disabled={busy} onClick={() => file.current?.click()}><Icon name="upload" />导入备份</button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => void runBlobGc()}>清理孤儿图片</button>
          <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importJson(f); }} />
        </div>
        {usage ? <p className="meta">本机已用存储 <span className="num">{mb(usage.used)} MB</span>{usage.quota ? <>，浏览器配额约 <span className="num">{fmt(usage.quota / 1048576)} MB</span></> : null}</p> : null}
      </div>
    </section>
  );
}

function ThemeSection() {
  const [theme, setTheme] = useState<ThemePref>(readTheme());
  return (
    <section className="set-sec">
      <h3>外观</h3>
      <div className="panel panel-pad">
        <div className="seg" role="group" aria-label="外观">
          {([["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]] as const).map(([id, label]) => (
            <button key={id} aria-pressed={theme === id} onClick={() => { setTheme(id); saveTheme(id); }}>{label}</button>
          ))}
        </div>
      </div>
    </section>
  );
}
