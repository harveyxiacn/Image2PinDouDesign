// 焦点：“这周能拼什么 / 还要买多少”——进行中的图纸的备豆进度 + 一个大数字（要买的总颗数）和「去采购」。
import { useMemo, useState } from "react";
import { Bead, Icon, fmt, fmtTime, navigate, DiffNumber } from "../components/ui";
import { useData } from "../lib/db";
import { syncNow, useSyncState } from "../lib/sync";
import { demandByCode, isActive, readiness, shoppingList, stockByCode, stockWithTransit } from "../lib/inventory";
import { packCountOfRow } from "../lib/packRounding";
import { price1200Of } from "../lib/forecast";
import { currentSeller, withPrice1200 } from "../lib/sellers";
import { useTransit } from "../components/orders/store";
import { levelOf, groupLedger, collectionsByTag } from "../lib/stockview";
import { METHOD_LABEL, totalOf } from "../lib/model";
import { BatchEntry } from "../components/stock/BatchEntry";
import { CodeSheet } from "../components/stock/CodeSheet";
import { KitInit } from "../components/stock/KitInit";
import { UsageChart } from "../components/dash/UsageChart";
import { ForecastCard } from "../components/insights/ForecastCard";
import { NextUpCard } from "../components/insights/NextUpCard";
import { OrdersCard } from "../components/orders/OrdersCard";
import { Collections } from "../components/dash/Collections";
import "../components/stock/stock.css";
import "./Dashboard.css";

const SKIP_KEY = "ph.dash.onboardSkipped";
const readSkipped = () => { try { return localStorage.getItem(SKIP_KEY) === "1"; } catch { return false; } };

const KIND_LABEL: Record<string, string> = { purchase: "入库", consume: "消耗", adjust: "调整", stocktake: "盘点", mixed: "混合" };

export default function Dashboard() {
  const data = useData();
  const sync = useSyncState();
  const [batch, setBatch] = useState(false);
  const [kitInit, setKitInit] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [invSkipped, setInvSkipped] = useState(readSkipped);
  const skipOnboard = () => { setInvSkipped(true); try { localStorage.setItem(SKIP_KEY, "1"); } catch { /* 无痕模式等：本次会话内仍然生效 */ } };

  const inventoryReady = !!data.prefs.inventoryStartedAt || data.txns.some((t) => !t.deleted);
  const stock = useMemo(() => stockByCode(data.txns), [data.txns]);
  const active = useMemo(() => data.patterns.filter(isActive), [data.patterns]);
  const demand = useMemo(() => demandByCode(data.patterns, isActive), [data.patterns]);
  const { transit, transitTotal, subtract } = useTransit();
  // 和采购清单同一个卖家、同一个 1200 颗单价、同一套取整，这里的包数 / 颗数才会和清单页一致
  const seller = useMemo(() => withPrice1200(currentSeller(data.prefs), price1200Of(data.prefs)), [data.prefs]);
  const buy = useMemo(() => shoppingList(stockWithTransit(stock, transit, subtract), demand, data.prefs, true, seller), [stock, transit, subtract, demand, data.prefs, seller]);
  const collections = useMemo(() => collectionsByTag(data.patterns, stock), [data.patterns, stock]);
  const buyTotal = buy.reduce((a, r) => a + r.buy, 0);
  const demandTotal = Object.values(demand).reduce((a, n) => a + Math.max(0, n), 0);
  const shortCount = buy.filter((r) => r.reason === "shortfall").length;
  // 包是买的单位：自动搭配的色号取搭配里的真实包数（4000 / 1200），固定规格的按自己的包装颗数折成包；“实际缺”是扣完库存后的净缺口（整包前）
  const buyPacks = buy.reduce((a, r) => a + packCountOfRow(r, data.prefs), 0);
  const netShort = buy.reduce((a, r) => a + r.shortfall, 0);
  const low = useMemo(() => Object.keys(stock).map((code) => ({ code, have: stock[code], floor: data.prefs.minStock[code] ?? data.prefs.lowStock }))
    .filter((c) => c.have > 0 && levelOf(c.have, c.floor) === "low").sort((a, b) => a.have / (a.floor || 1) - b.have / (b.floor || 1)), [stock, data.prefs]);
  const totalBeads = Object.values(stock).reduce((a, v) => a + Math.max(0, v), 0);
  const inStock = Object.values(stock).filter((v) => v > 0).length;
  const recent = useMemo(() => groupLedger(data.txns, data.patterns).flatMap((d) => d.groups).slice(0, 6), [data.txns, data.patterns]);

  const sheets = (
    <>
      {batch ? <BatchEntry onClose={() => setBatch(false)} /> : null}
      {kitInit ? <KitInit onClose={() => setKitInit(false)} /> : null}
      {open ? <CodeSheet code={open} onClose={() => setOpen(null)} /> : null}
    </>
  );

  if (!data.patterns.length && !data.txns.length) {
    return (
      <div className="dash">
        <div className="page-head"><div><h1>总览</h1></div></div>
        <section className="panel pegboard dash-welcome">
          <h2>欢迎来到拼豆仓</h2>
          <p className="meta">记下手上有哪些豆子、要做哪些图纸，它会告诉你还差什么、该买多少。</p>
          <a className="btn btn-iron" href="#/add">添加第一张图纸</a>
          <div className="dash-steps">
            <div className="dash-step"><span className="n">1</span><h4>添加第一张图纸</h4><p className="meta">拍下或上传图纸识别用量，也能用照片生成。</p>
              <div className="row"><a className="btn btn-sm" href="#/add?mode=recognize">识别图纸</a><a className="btn btn-sm btn-ghost" href="#/add?mode=generate">生成图纸</a></div></div>
            <div className="dash-step"><span className="n">2</span><h4>再录入现有库存（可稍后）</h4><p className="meta">按套装一次初始化，或逐个色号入库。</p>
              <div className="row"><button className="btn btn-sm" onClick={() => setKitInit(true)}>按套装初始化库存</button><button className="btn btn-sm btn-ghost" onClick={() => setBatch(true)}>批量入库</button></div></div>
            <div className="dash-step"><span className="n">3</span><h4>看采购清单</h4><p className="meta">把图纸标为“计划拼”，缺哪些色一目了然。</p>
              <div className="row"><a className="btn btn-sm" href="#/shopping">采购清单</a></div></div>
          </div>
        </section>
        {sheets}
      </div>
    );
  }

  return (
    <div className="dash">
      <div className="page-head">
        <div><h1>总览</h1><p>这周能拼什么，还要买多少。</p></div>
        <div className="dash-quick">
          <a className="btn" href="#/add?mode=recognize"><Icon name="scan" />识别图纸</a>
          <a className="btn" href="#/add?mode=generate"><Icon name="wand" />生成图纸</a>
          <button className="btn" onClick={() => setBatch(true)}><Icon name="plus" />入库</button>
        </div>
      </div>

      {!inventoryReady && !invSkipped ? (
        <div className="notice dash-onboard" role="note">
          <span><b>先录入现有库存？</b>没录入时，图纸只显示「需要哪些色」，不会把 0 当成缺货。</span>
          <span className="spacer" />
          <button className="btn btn-sm btn-primary" onClick={() => setKitInit(true)}>按套装录入</button>
          <button className="btn btn-sm" onClick={() => setBatch(true)}>批量入库</button>
          <button className="btn btn-sm btn-ghost" onClick={skipOnboard}>跳过，先看需求</button>
        </div>
      ) : null}

      <section className="panel dash-hero" aria-label="本周计划">
        <div className="dash-hero-list">
          {!inventoryReady && active.length ? <p className="meta" style={{ padding: "10px 16px 0" }}>库存还没录入：下面只列出每张图纸需要的色号。</p> : null}
          {active.length ? active.slice(0, 6).map((p) => {
            const r = readiness(p, stock);
            const copies = Math.max(1, p.copies || 1);
            const ready = r.makeable >= copies;
            return (
              <div className="dash-pat" key={p.id}>
                <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                  <a className="name" href={`#/pattern/${p.id}`}>{p.name}</a>
                  <span className="meta">{copies > 1 ? `计划 ${copies} 份 · ` : ""}{!inventoryReady ? `需要 ${Object.keys(p.counts).filter((c) => p.counts[c] > 0).length} 色` : ready ? "豆子够做" : `库存能做 ${r.makeable} 份`}</span>
                </div>
                <div className="stack" style={{ gap: 4 }}>
                  {inventoryReady ? (
                    <>
                      <div className="row" style={{ justifyContent: "space-between", gap: 4 }}><span className="meta">备豆</span><span className="meta num">{Math.round(r.coverage * 100)}%</span></div>
                      <div className={`meter ${ready ? "ok" : r.coverage > 0.6 ? "low" : "short"}`}><i style={{ width: `${Math.min(100, r.coverage * 100)}%` }} /></div>
                    </>
                  ) : null}
                </div>
                {!inventoryReady ? (
                  <div className="dash-pat-miss">
                    <span className="meta">需要</span>
                    {Object.entries(p.counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([code, n]) => <button key={code} className="btn btn-ghost btn-sm" style={{ padding: "0 4px" }} title={`${code} 需要 ${fmt(n * copies)}`} onClick={() => setOpen(code)}><Bead code={code} size={18} /><span className="code">{code}</span></button>)}
                  </div>
                ) : r.missing.length ? (
                  <div className="dash-pat-miss">
                    <span className="meta">还差</span>
                    {r.missing.slice(0, 8).map((m) => <button key={m.code} className="btn btn-ghost btn-sm" style={{ padding: "0 4px" }} title={`${m.code} 缺 ${fmt(m.need - m.have)}`} onClick={() => setOpen(m.code)}><Bead code={m.code} size={18} /><span className="code">{m.code}</span></button>)}
                    {r.missing.length > 8 ? <span className="meta">等 {r.missing.length} 色</span> : null}
                  </div>
                ) : null}
              </div>
            );
          }) : (
            <div className="empty"><h3>没有计划拼的图纸</h3><p>把图纸标为“计划拼”或“制作中”，这里会显示备豆进度。</p><a className="btn" href="#/gallery">去图库</a></div>
          )}
          {active.length > 6 ? <div style={{ padding: "8px 16px" }}><a className="meta" href="#/gallery?status=planned">还有 {active.length - 6} 张计划拼的图纸</a></div> : null}
        </div>
        <div className="dash-hero-buy pegboard">
          <span className="label">{inventoryReady ? "建议采购（按整包）" : "计划需要"}</span>
          {inventoryReady && transitTotal > 0 && <span className="meta">{subtract ? "已计入在途订单" : "未计入在途订单"}</span>}
          {!inventoryReady ? (
            <>
              <div className="big"><DiffNumber value={demandTotal} /><span className="meta"> 颗</span></div>
              <div className="meta">库存未录入，先按净需求看；录入库存后这里会扣掉已有豆子。</div>
              <a className="btn" href="#/shopping">看采购清单</a>
            </>
          ) : buyTotal > 0 ? (
            <>
              <div className="big" data-dash-buy-packs={buyPacks}><DiffNumber value={buyPacks} /><span className="meta"> 包</span></div>
              <div className="meta">{buy.length} 个色号{shortCount ? `，其中 ${shortCount} 色缺货` : "，都是补货提醒"}</div>
              <div className="meta dash-buy-beads" data-dash-buy-beads>{netShort > 0 ? <>实际缺 <b className="num">{fmt(netShort)}</b> 颗，按整包买共 <b className="num">{fmt(buyTotal)}</b> 颗</> : <>按整包买共 <b className="num">{fmt(buyTotal)}</b> 颗</>}</div>
              <button className="btn btn-iron" onClick={() => navigate("/shopping")}><Icon name="cart" />去采购</button>
            </>
          ) : (
            <>
              <div className="big" style={{ color: "var(--leaf)" }}>0</div>
              <div className="meta">当前无需追加采购</div>
              <a className="btn" href="#/shopping">看采购清单</a>
            </>
          )}
        </div>
      </section>

      <div className="dash-strip" aria-label="库存概况">
        <div><span className="label">仓库现货（颗）</span><b className="num">{inventoryReady ? <DiffNumber value={totalBeads} /> : "—"}</b></div>
        <div><span className="label">计划待消耗（颗）</span><b className="num">{fmt(demandTotal)}</b></div>
        <div><span className="label">有货色号</span><b className="num">{inventoryReady ? inStock : "—"}</b></div>
        <div><span className="label">低于库存线（色）</span><b className="num" style={{ color: low.length ? "var(--amber)" : undefined }}>{low.length}</b></div>
      </div>

      <NextUpCard />
      <ForecastCard />
      <OrdersCard />

      <div className="dash-two">
        <section className="panel" aria-labelledby="dash-col-h">
          <div className="panel-head"><h3 id="dash-col-h">合集</h3><a className="meta" href="#/gallery?group=tag">按标签看图库</a></div>
          <Collections items={collections} />
        </section>
        <section className="panel" aria-labelledby="dash-use-h">
          <div className="panel-head"><h3 id="dash-use-h">色号用量</h3><span className="meta">计划需求 vs 库存 · 前 10 色</span></div>
          <UsageChart demand={demand} stock={stock} onOpen={setOpen} inventoryReady={inventoryReady} />
        </section>
      </div>

      <div className="grid-2" style={{ alignItems: "start", marginTop: 16 }}>
        <section className="panel">
          <div className="panel-head"><h3>低于库存线</h3><a className="meta" href="#/inventory">豆盒库存</a></div>
          {low.length ? (
            <div className="dash-low">
              {low.slice(0, 16).map((c) => <button key={c.code} onClick={() => setOpen(c.code)} aria-label={`${c.code} 剩 ${c.have} 颗`}><Bead code={c.code} size={22} /><span className="code" style={{ fontWeight: 600 }}>{c.code}</span><span className="q">{fmt(c.have)}</span></button>)}
            </div>
          ) : <div className="empty" style={{ padding: 24 }}>{inStock ? "没有偏少的色号。" : "还没有库存记录。"}</div>}
        </section>
        <section className="panel">
          <div className="panel-head"><h3>最近动态</h3><a className="meta" href="#/history">全部记录</a></div>
          {recent.length ? recent.map((g) => g.type === "pattern" ? (
            <div className="dash-act" key={g.key}><span className="chip">新图纸</span><a className="t" href={`#/pattern/${g.pattern.id}`} style={{ color: "inherit" }}>{g.pattern.name}</a><span className="meta">{METHOD_LABEL[g.pattern.method]} · {fmt(totalOf(g.pattern.counts))} 颗</span><span className="meta">{fmtTime(g.at)}</span></div>
          ) : (
            <div className="dash-act" key={g.key}><span className={`chip ${g.kind === "purchase" ? "chip-leaf" : g.kind === "consume" ? "chip-iron" : "chip-amber"}`}>{KIND_LABEL[g.kind]}</span><span className="t">{g.note || `${g.codes} 个色号`}</span><span className="num" style={{ fontWeight: 600 }}>{g.delta > 0 ? "+" : g.delta < 0 ? "−" : "±"}{fmt(Math.abs(g.delta))}</span><span className="meta">{fmtTime(g.at)}</span></div>
          )) : <div className="empty" style={{ padding: 24 }}>还没有动态。</div>}
        </section>
      </div>

      <a className="meta" href="#/insights" style={{ display: "inline-block", marginTop: 16 }}>查看数据洞察 →</a>

      <div className="dash-sync">
        <span className={`sync-dot ${sync.phase}`} />
        <span>{sync.phase === "unpaired" ? "数据只在这台设备上" : `${sync.hubName || "Hub"}：${sync.message || (sync.phase === "idle" ? "已同步" : sync.phase)}`}{sync.lastSyncAt ? ` · 上次同步 ${fmtTime(sync.lastSyncAt)}` : ""}</span>
        {sync.phase === "error" || sync.phase === "offline" ? (
          <button type="button" className="btn btn-sm" data-dash-sync-retry onClick={() => void syncNow()}><Icon name="sync" size={14} />重试</button>
        ) : null}
        <a href="#/settings">{sync.phase === "unpaired" ? "连接电脑 Hub" : "同步设置"}</a>
      </div>
      {sheets}
    </div>
  );
}
