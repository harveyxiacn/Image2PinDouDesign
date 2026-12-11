import { useMemo, useState } from "react";
import { Bead, Sheet, fmt, fmtTime, navigate, toast, DiffNumber } from "../ui";
import { useData, putRecords } from "../../lib/db";
import { colorOf } from "../../lib/palette";
import { demandByCode, stockByCode, stocktakeTxn, isActive } from "../../lib/inventory";
import { STATUS_LABEL, uid } from "../../lib/model";
import { levelOf } from "../../lib/stockview";
import { parseFen, perThousandText, unitFromFen, yuanText } from "../../lib/pricing";
import { colorStats } from "../../lib/colorStats";
import { analyzeFastMovers, type FastMoverRow } from "../../lib/fastMovers";
import { Sparkline } from "../insights/Sparkline";
import { currentSeller, defaultSellerId, listSellers, sellerNameMap, GONE_SELLER_LABEL } from "../../lib/sellers";
import { availablePackSizes } from "../../lib/packRounding";
import { SellerPick } from "./SellerPick";
import { addTxns, deviceId } from "./actions";
import "./stock.css";

const KIND: Record<string, string> = { purchase: "入库", consume: "消耗", adjust: "调整", stocktake: "盘点" };

/** 单个色号的详情抽屉：当前库存、快速增减、盘点、入库、最低库存、近期流水、用到它的图纸。 */
export function CodeSheet({ code, onClose }: { code: string; onClose: () => void }) {
  const data = useData();
  const color = colorOf(code);
  const stock = useMemo(() => stockByCode(data.txns), [data.txns]);
  const have = stock[code] ?? 0;
  const floor = data.prefs.minStock[code] ?? data.prefs.lowStock;
  const demand = useMemo(() => demandByCode(data.patterns, isActive), [data.patterns]);
  const need = demand[code] ?? 0;
  const level = levelOf(have, floor);
  const recent = useMemo(() => data.txns.filter((t) => t.code === code).slice(0, 8), [data.txns, code]);
  const using = useMemo(() => data.patterns.filter((p) => (p.counts[code] ?? 0) > 0 && p.status !== "idea"), [data.patterns, code]);

  const stats = useMemo(() => colorStats(code, data.txns, data.patterns), [code, data.txns, data.patterns]);
  const fastInfo = useMemo(() => analyzeFastMovers(data.patterns, data.txns, stock).byCode[code] ?? null, [data.patterns, data.txns, stock, code]);

  const [actual, setActual] = useState("");
  const [buyQty, setBuyQty] = useState("");
  const [paid, setPaid] = useState("");
  // 默认：最近一次记过的卖家 → 偏好里明确选的卖家 → 不记。用户改过就以用户为准。
  const defaultSeller = useMemo(() => defaultSellerId(data.prefs, data.txns), [data.prefs, data.txns]);
  const [pickedSeller, setPickedSeller] = useState<string | null>(null);
  const sellerId = pickedSeller ?? defaultSeller;
  const sellerNames = useMemo(() => sellerNameMap(data.prefs), [data.prefs]);
  const receiptSeller = useMemo(() => listSellers(data.prefs).find((s) => s.id === sellerId) ?? currentSeller(data.prefs), [data.prefs, sellerId]);
  const receiptPackSizes = useMemo(() => availablePackSizes(code, receiptSeller), [code, receiptSeller]);
  const [min, setMin] = useState(data.prefs.minStock[code] !== undefined ? String(data.prefs.minStock[code]) : "");

  const quick = async (delta: number) => {
    const at = Date.now();
    await addTxns([{ id: uid("t"), code, delta, kind: delta > 0 ? "purchase" : "adjust", note: delta > 0 ? "快速入库" : "快速减少", device: deviceId(), at, updatedAt: at }], `${code} ${delta > 0 ? "+" : "−"}${Math.abs(delta)}`);
  };
  const stocktake = async () => {
    const txn = stocktakeTxn(code, Number(actual), have, deviceId());
    if (!txn) { toast("数量没有变化"); return; }
    await addTxns([txn], `${code} 盘点为 ${fmt(Number(actual))}`);
    setActual("");
  };
  const buy = async () => {
    const qty = Math.round(Number(buyQty));
    if (!(qty > 0)) return;
    const at = Date.now();
    const fen = parseFen(paid);
    const unit = fen !== undefined ? unitFromFen(fen, qty) : undefined; // 元/颗：这次花的钱 ÷ 这次入库的颗数
    await addTxns([{ id: uid("t"), code, delta: qty, kind: "purchase", unitPrice: unit, ...(sellerId ? { sellerId } : {}), device: deviceId(), at, updatedAt: at }], `${code} 入库 ${fmt(qty)}${fen !== undefined ? ` · ${yuanText(fen)}` : ""}${sellerId ? ` · ${sellerNames[sellerId] ?? GONE_SELLER_LABEL}` : ""}`);
    setBuyQty(""); setPaid("");
  };
  const qtyNow = Math.round(Number(buyQty)) || 0;
  const paidFen = parseFen(paid);
  const derived = paidFen !== undefined && qtyNow > 0 ? perThousandText(paidFen, qtyNow) : undefined;
  const saveMin = async () => {
    const minStock = { ...data.prefs.minStock };
    const n = Math.round(Number(min));
    if (min.trim() === "" || !(n >= 0)) delete minStock[code]; else minStock[code] = n;
    await putRecords("prefs", [{ ...data.prefs, minStock, updatedAt: Date.now() }]);
    toast(min.trim() === "" ? `${code} 最低库存恢复默认 ${data.prefs.lowStock}` : `${code} 最低库存 ${n}`);
  };

  return (
    <Sheet title={<span className="bead-code"><Bead code={code} size={28} /><span className="code">{code}</span><span className="meta">{color?.nameZh}</span></span>} onClose={onClose}>
      <div className="sk-big">
        <div>
          <div className="label">当前库存</div>
          <div className="sk-big-num" aria-live="polite"><DiffNumber value={have} /> <span className="meta">颗</span></div>
        </div>
        <div className="stack" style={{ gap: 4, alignItems: "flex-start" }}>
          {level === "empty" ? <span className="chip chip-iron">没有了</span> : level === "low" ? <span className="chip chip-amber">偏少（低于 {fmt(floor)}）</span> : <span className="chip chip-leaf">够用</span>}
          {fastInfo?.isFast ? <span className="chip chip-amber" title={fastInfo.reason}>消耗特别快</span> : null}
          {need > 0 ? <span className={`chip ${need > have ? "chip-iron" : ""}`}>计划需要 {fmt(need)}</span> : null}
        </div>
        <span className="spacer" />
        <span className="meta code">{color?.hex}</span>
      </div>

      <div className="sk-quick" style={{ marginTop: 14 }}>
        {[100, 200, -100].map((d) => (
          <button
            key={d}
            type="button"
            className={`btn${d < 0 ? " sk-quick-neg" : ""}`}
            onClick={() => void quick(d)}
          >
            {d > 0 ? `+${d}` : `−${-d}`}
          </button>
        ))}
      </div>

      <form className="sk-sec" onSubmit={(e) => { e.preventDefault(); if (actual !== "") void stocktake(); }}>
        <span className="label">盘点（数一数盒里实际有多少）</span>
        <div className="sk-inline">
          <label className="field"><span className="sr-only">实际数量</span><input className="input num" type="number" inputMode="numeric" min={0} value={actual} onChange={(e) => setActual(e.target.value)} placeholder={`实际数量（现记 ${have}）`} /></label>
          <button type="submit" className="btn" disabled={actual === ""}>确认盘点</button>
        </div>
      </form>

      <form className="sk-sec" onSubmit={(e) => { e.preventDefault(); if (Number(buyQty) > 0) void buy(); }}>
        <span className="label">入库</span>
        <div className="sk-inline">
          <label className="field"><span>数量</span><input className="input num" type="number" inputMode="numeric" min={0} value={buyQty} onChange={(e) => setBuyQty(e.target.value)} /></label>
          <label className="field"><span>这次花了多少钱（元，选填）</span><input className="input num" type="number" inputMode="decimal" min={0} step="0.01" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="买这些一共付了多少" data-buy-paid /></label>
          <SellerPick value={sellerId} onChange={setPickedSeller} />
          <button type="submit" className="btn btn-primary" disabled={!(Number(buyQty) > 0)}>入库</button>
        </div>
        <div className="sk-packs" role="group" aria-label="按包装加数量">
          {receiptPackSizes.map((n) => <button key={n} type="button" className="btn btn-sm" data-pack={n} onClick={() => setBuyQty(String(qtyNow + n))}>+{fmt(n)} 颗一包</button>)}
          {qtyNow > 0 ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setBuyQty("")}>清空数量</button> : null}
        </div>
        {derived ? <p className="meta sk-derive" role="status" data-buy-derived>{derived}（每颗 ¥{(paidFen! / 100 / qtyNow).toPrecision(3)}），统计里按这个价格算。</p> : null}
      </form>

      <form className="sk-sec" onSubmit={(e) => { e.preventDefault(); void saveMin(); }}>
        <span className="label">最低库存（低于它就提醒补货）</span>
        <div className="sk-inline">
          <label className="field"><span className="sr-only">最低库存</span><input className="input num" type="number" inputMode="numeric" min={0} value={min} onChange={(e) => setMin(e.target.value)} placeholder={`默认 ${data.prefs.lowStock}`} /></label>
          <button type="submit" className="btn">保存</button>
        </div>
      </form>

      <ColorData code={code} stats={stats} names={sellerNames} fastInfo={fastInfo} />

      <details className="sk-sec sk-fold" open={using.length > 0 && using.length <= 3 ? true : undefined}>
        <summary><span className="label">用到它的图纸</span><span className="meta num">{using.length} 张</span></summary>
        {using.length ? (
          <div className="sk-list">
            {using.map((p) => (
              <a key={p.id} href={`#/pattern/${p.id}`} onClick={() => onClose()} style={{ color: "inherit", textDecoration: "none" }}>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                <span className="meta num">{fmt(p.counts[code] * Math.max(1, p.copies || 1))} 颗</span>
                <span className="chip">{STATUS_LABEL[p.status]}</span>
              </a>
            ))}
          </div>
        ) : <p className="meta">暂时没有计划中的图纸用到这个色号。</p>}
      </details>

      <details className="sk-sec sk-fold">
        <summary><span className="label">最近记录</span><span className="meta num">{recent.length} 条</span></summary>
        {recent.length ? (
          <div className="sk-list">
            {recent.map((t) => (
              <div key={t.id}>
                <span className="chip">{KIND[t.kind]}</span>
                <span className={`num ${t.delta > 0 ? (t.kind === "purchase" ? "sk-pos" : "sk-adj") : t.kind === "consume" ? "sk-neg" : "sk-adj"}`} style={{ fontWeight: 600 }}>{t.delta > 0 ? "+" : "−"}{fmt(Math.abs(t.delta))}</span>
                <span className="meta" style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.note ?? ""}</span>
                <span className="meta">{fmtTime(t.at)}</span>
              </div>
            ))}
          </div>
        ) : <p className="meta">还没有这个色号的记录。</p>}
        <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => { onClose(); navigate(`/history?code=${code}`); }}>查看全部记录</button>
      </details>
    </Sheet>
  );
}

const days = (n: number) => (n > 365 ? "一年以上" : `约 ${fmt(n)} 天`);

/** “这个颜色的数据”：库存走势 + 月均用量、够用多久、单价。数据少就直说，不画没意义的图。 */
function ColorData({ code, stats: s, names, fastInfo }: { code: string; stats: ReturnType<typeof colorStats>; names: Record<string, string>; fastInfo: FastMoverRow | null }) {
  const label = `${code} 近几个月库存走势：从 ${fmt(s.series[0].qty)} 颗到现在 ${fmt(s.stock)} 颗，最低 ${fmt(s.seriesMin)}，最高 ${fmt(s.seriesMax)}。`;
  const price = s.price;
  const perK = (v: number) => `¥${(v * 1000).toFixed(1)}/千颗`;
  // 至少两个卖家有价格才比较；按各卖家的加权均价，最低的就是“最便宜”
  const cheapest = price && price.sellers.length >= 2 ? price.sellers[0] : null;
  return (
    <div className="sk-sec" data-color-data>
      <span className="label">这个颜色的数据</span>
      {s.thin ? <p className="meta" data-color-thin>记录太少，先用一段时间再看。</p> : <Sparkline points={s.series} min={s.seriesMin} max={s.seriesMax} label={label} />}
      <dl className="sk-facts">
        <div data-fact="use"><dt>月均用量</dt><dd>{s.monthlyUse === null ? <span className="meta">记录太少</span> : s.monthlyUse === 0 ? <span className="meta">最近没用过</span> : <><b className="num">{fmt(s.monthlyUse)}</b> 颗/月</>}</dd></div>
        <div data-fact="cover"><dt>按现在的用法还够用</dt><dd>{s.stock <= 0 ? <span className="meta">没有库存</span> : s.daysOfCover === null ? <span className="meta">{s.monthlyUse === null ? "记录太少" : "最近没在用"}</span> : <b className="num">{days(s.daysOfCover)}</b>}</dd></div>
        <div data-fact="price"><dt>平均单价</dt><dd>{price ? <><b className="num">{perK(price.avg)}</b>{price.count > 1 ? <span className="meta">（{price.count} 次入库，最低 {perK(price.min)}）</span> : null}</> : <span className="meta">没记过价格</span>}</dd></div>
        <div data-fact="last"><dt>最近单价</dt><dd>{price ? <b className="num">{perK(price.last)}</b> : <span className="meta">—</span>}</dd></div>
      </dl>
      {cheapest ? <p className="meta sk-cheapest" data-cheapest-seller={cheapest.sellerId}>最便宜：{names[cheapest.sellerId] ?? GONE_SELLER_LABEL} {perK(cheapest.avg)}（{cheapest.count} 次）{price!.unrecordedCount > 0 ? `；另有 ${price!.unrecordedCount} 次没记卖家` : ""}</p> : null}
      {fastInfo ? <p className="meta">已完成消耗：累计 <b className="num">{fmt(fastInfo.consumed)}</b> 颗{fastInfo.donePatterns > 0 ? `（出现在 ${fastInfo.donePatterns} 张已完成图纸）` : ""} · {fastInfo.reason}。</p> : null}
      {s.planned > 0 ? <p className="meta">计划中的图纸一共要用 {fmt(s.planned)} 颗（未含损耗）。</p> : null}
    </div>
  );
}
