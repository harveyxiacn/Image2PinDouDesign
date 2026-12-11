// 接下来拼：挑好想拼的图纸排成队，按顺序分库存，告诉你哪几张现在就能拼、缺哪些色、要买几包。
// 只在偏好里存一个图纸 id 列表；不改图纸状态，也不动采购清单自己的“计入哪些图纸”。
import { useMemo, useState } from "react";
import { putRecords, useData } from "../lib/db";
import { stockByCode } from "../lib/inventory";
import { STATUS_LABEL, totalOf, type Pattern, type Txn } from "../lib/model";
import { analyzeQueue, restockText, validQueue, verdictText, type QueueRow } from "../lib/buildQueue";
import { planPatternsWithinBudget } from "../lib/budgetPlanner";
import { formatMoney } from "../lib/purchase";
import { currentSeller } from "../lib/sellers";
import { Bead, Icon, Sheet, fmt, navigate, toast } from "../components/ui";
import { Thumb } from "../components/pattern/PatternCard";
import { useTransit } from "../components/orders/store";
import { copyText } from "../components/stock/download";
import { addToBuildQueue, moveInBuildQueue, removeFromBuildQueue } from "../components/queue/queueStore";
import "../components/queue/queue.css";
import "./Queue.css";

const CHIP: Record<QueueRow["verdict"], { text: (r: QueueRow) => string; cls: string }> = {
  ready: { text: () => "可以拼", cls: "chip chip-leaf" },
  short: { text: (r) => `缺 ${r.short.length} 色共 ${fmt(r.shortBeads)} 颗`, cls: "chip chip-amber" },
  readyAfterArrival: { text: () => "到货后可拼", cls: "chip chip-iron" }
};

const hasMatrix = (p: Pattern) => !!(p.matrixRle || p.matrix);

async function startBuild(p: Pattern) {
  if (p.status === "idea" || p.status === "planned") await putRecords("patterns", [{ ...p, status: "making", updatedAt: Math.max(Date.now(), p.updatedAt + 1) }]);
  navigate(`/build/${p.id}`);
}

function Row({ row, index, last, pattern }: { row: QueueRow; index: number; last: boolean; pattern: Pattern | undefined }) {
  const [open, setOpen] = useState(false);
  const label = `「${row.name}」`;
  const chip = CHIP[row.verdict];
  return (
    <li className="qu-row" data-queue-row data-id={row.id} data-state={row.verdict}>
      <span className="qu-no num" aria-hidden="true">{index + 1}</span>
      <a className="qu-main pressable" href={`#/pattern/${row.id}`} aria-label={`${row.name}，查看图纸`}>
        <span className="qu-thumb"><Thumb id={pattern?.previewId} fallbackId={pattern?.imageId} alt="" /></span>
        <span className="qu-body">
          <span className="qu-name">{row.name}</span>
          <span className="meta">{row.copies > 1 ? `${row.copies} 份 · ` : ""}约 {fmt(row.needed)} 颗（含损耗）{pattern ? ` · ${STATUS_LABEL[pattern.status]}` : ""}</span>
        </span>
      </a>
      <span className="qu-chip"><span className={chip.cls} data-queue-chip>{chip.text(row)}</span></span>
      <span className="qu-acts">
        <button type="button" className="btn qu-ico" data-queue-up disabled={index === 0} aria-label={`上移${label}`} onClick={() => void moveInBuildQueue(row.id, -1)}>↑</button>
        <button type="button" className="btn qu-ico" data-queue-down disabled={last} aria-label={`下移${label}`} onClick={() => void moveInBuildQueue(row.id, 1)}>↓</button>
        <button type="button" className="btn btn-ghost qu-ico" data-queue-remove aria-label={`从接下来拼里移除${label}`} onClick={() => void removeFromBuildQueue(row.id)}><Icon name="x" /></button>
      </span>
      {row.verdict === "ready" && pattern ? (
        <span className="qu-go">
          {hasMatrix(pattern) && pattern.status !== "done"
            ? <button type="button" className="btn btn-primary" data-queue-start onClick={() => void startBuild(pattern)}>{pattern.build ? "继续拼" : "开始拼"}</button>
            : <a className="btn" href={`#/pattern/${row.id}`}>查看图纸</a>}
        </span>
      ) : null}
      {row.short.length ? (
        <div className="qu-miss">
          <button type="button" className="btn btn-sm btn-ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起缺的颜色" : `看缺哪些颜色（${row.short.length} 色）`}</button>
          {open ? (
            <ul className="qu-miss-list" data-queue-missing>
              {row.short.map((s) => (
                <li key={s.code} data-code={s.code}>
                  <Bead code={s.code} size={18} /><b className="code">{s.code}</b>
                  <span className="meta num">要 {fmt(s.need)}，轮到它时只剩 {fmt(s.have)}，缺 {fmt(s.gap)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

const STATUS_ORDER: Record<Pattern["status"], number> = { making: 0, planned: 1, idea: 2, done: 3 };

function Picker({ patterns, queued, onClose }: { patterns: Pattern[]; queued: Set<string>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const all = useMemo(() => patterns
    .filter((p) => !p.deleted && p.status !== "done" && !queued.has(p.id))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt - a.updatedAt), [patterns, queued]);
  const key = q.trim().toLowerCase();
  const shown = useMemo(() => (key ? all.filter((p) => p.name.toLowerCase().includes(key) || p.tags.some((t) => t.toLowerCase().includes(key)) || Object.keys(p.counts).some((c) => c.toLowerCase() === key)) : all), [all, key]);
  const LIMIT = 60;
  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const confirm = async () => { await addToBuildQueue(picked); onClose(); };
  return (
    <Sheet title="选要拼的图纸" onClose={onClose} footer={
      <><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn btn-iron" data-queue-add-confirm disabled={!picked.length} onClick={() => void confirm()}>{picked.length ? `加入 ${picked.length} 张` : "加入"}</button></>
    }>
      <div className="stack" data-queue-picker>
        <label className="field"><span>搜索名字、标签或色号</span><input className="input" type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="如 皮卡丘、A1" /></label>
        {!all.length ? <p className="meta">没有可加的图纸了：其他图纸要么已在队列里，要么已完成。</p> : !shown.length ? <p className="meta">没有符合的图纸。</p> : (
          <ul className="qu-pick">
            {shown.slice(0, LIMIT).map((p) => (
              <li key={p.id}>
                <label className="qu-pick-row" data-queue-pick data-id={p.id}>
                  <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} aria-label={`选择${p.name}`} />
                  <span className="qu-thumb"><Thumb id={p.previewId} fallbackId={p.imageId} alt="" /></span>
                  <span className="qu-body"><span className="qu-name">{p.name}</span><span className="meta">{STATUS_LABEL[p.status]} · {fmt(totalOf(p.counts) * Math.max(1, p.copies || 1))} 颗{p.copies > 1 ? ` · ${p.copies} 份` : ""}</span></span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {shown.length > LIMIT ? <p className="meta">还有 {shown.length - LIMIT} 张没列出，输入名字搜索。</p> : null}
      </div>
    </Sheet>
  );
}

const BUDGET_PRESETS = [
  { key: "0", label: "¥0 零花费清库存", value: 0 },
  { key: "20", label: "¥20", value: 20 },
  { key: "50", label: "¥50", value: 50 },
  { key: "custom", label: "自定义", value: null }
] as const;

function BudgetAssistant({
  patterns,
  stock,
  txns,
  lossRate,
  queued
}: {
  patterns: Pattern[];
  stock: Record<string, number>;
  txns: Txn[];
  lossRate: number;
  queued: Set<string>;
}) {
  const [preset, setPreset] = useState<(typeof BUDGET_PRESETS)[number]["key"]>("0");
  const [customInput, setCustomInput] = useState("30");
  const [sortBy, setSortBy] = useState<"cost" | "value">("cost");
  const [applying, setApplying] = useState(false);

  const budgetYuan = useMemo(() => {
    if (preset === "custom") {
      const n = Number(customInput);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    }
    return Number(preset);
  }, [preset, customInput]);

  const plan = useMemo(
    () => planPatternsWithinBudget(patterns, stock, txns, budgetYuan, { lossRate, sortBy }),
    [patterns, stock, txns, budgetYuan, lossRate, sortBy]
  );

  const applyPlan = async () => {
    if (!plan.items.length || applying) return;
    setApplying(true);
    try {
      const now = Date.now();
      const toPlan = plan.items
        .map((it) => it.pattern)
        .filter((p) => p.status !== "planned")
        .map((p) => ({ ...p, status: "planned" as const, updatedAt: Math.max(now, p.updatedAt + 1) }));
      if (toPlan.length) {
        await putRecords("patterns", toPlan);
      }
      const idsToQueue = plan.items.map((it) => it.pattern.id);
      await addToBuildQueue(idsToQueue);
      toast(`已将 ${plan.items.length} 张推荐图纸加入「计划拼」并排入队列`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "加入计划拼失败");
    } finally {
      setApplying(false);
    }
  };

  return (
    <details className="panel qu-budget" data-budget-assistant>
      <summary className="qu-budget-head">
        <span className="row" style={{ gap: 8 }}>
          <Icon name="sparkle" size={18} />
          <b>预算选图助手</b>
          <span className="meta">预算内最划算拼哪几张</span>
        </span>
        <span className="chip num">
          {plan.items.length ? `¥${plan.budget} 可拼 ${plan.items.length} 张` : `¥${plan.budget} 暂无可拼`}
        </span>
      </summary>
      <div className="qu-budget-body stack">
        <div className="row qu-budget-controls">
          <div className="seg" role="group" aria-label="预算预设">
            {BUDGET_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={preset === p.key}
                onClick={() => setPreset(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>
          {preset === "custom" ? (
            <label className="row qu-budget-custom">
              <span className="meta">¥</span>
              <input
                className="input num"
                type="number"
                min="0"
                step="5"
                inputMode="decimal"
                aria-label="自定义预算（元）"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                style={{ width: 88 }}
              />
            </label>
          ) : null}
          <span className="spacer" />
          <div className="seg" role="group" aria-label="选图偏好">
            <button type="button" aria-pressed={sortBy === "cost"} onClick={() => setSortBy("cost")}>省钱优先</button>
            <button type="button" aria-pressed={sortBy === "value"} onClick={() => setSortBy("value")}>性价比优先</button>
          </div>
        </div>

        {!plan.candidateCount ? (
          <p className="meta" style={{ margin: 0 }}>图库里还没有「想法」或「计划拼」状态的候选图纸。</p>
        ) : !plan.items.length ? (
          <p className="meta" style={{ margin: 0 }}>在 ¥{plan.budget.toFixed(2)} 预算内暂时没有能拼完的候选图纸，试试提高预算或补充库存。</p>
        ) : (
          <>
            <div className="qu-budget-summary">
              <span>推荐组合 <b className="num">{plan.items.length}</b> 张</span>
              <span>共 <b className="num">{fmt(plan.totalBeads)}</b> 颗</span>
              <span>预计补货 <b className="num">{formatMoney(plan.totalCost)}</b></span>
              <span>剩余预算 <b className="num">{formatMoney(plan.remainingBudget)}</b></span>
            </div>
            <ul className="qu-budget-list">
              {plan.items.map((it, idx) => (
                <li key={it.pattern.id} className="qu-budget-item">
                  <span className="qu-no num">{idx + 1}</span>
                  <a className="qu-main pressable" href={`#/pattern/${it.pattern.id}`}>
                    <span className="qu-thumb"><Thumb id={it.pattern.previewId} fallbackId={it.pattern.imageId} alt="" /></span>
                    <span className="qu-body">
                      <span className="qu-name">{it.pattern.name}</span>
                      <span className="meta">
                        {fmt(it.beads)} 颗 · {STATUS_LABEL[it.pattern.status]}
                        {queued.has(it.pattern.id) ? " · 已在队列" : ""}
                      </span>
                    </span>
                  </a>
                  <span className={`chip num ${it.gapCost <= 0 ? "chip-leaf" : "chip-amber"}`}>
                    {it.gapCost <= 0 ? "零花费" : `补货 ≈ ${formatMoney(it.gapCost)}`}
                  </span>
                </li>
              ))}
            </ul>
            <div className="row">
              <span className="meta">共享库存实时扣减模拟，无采购价时按 ¥1.8/千颗 兜底估算。</span>
              <span className="spacer" />
              <button type="button" className="btn btn-iron" data-budget-apply disabled={applying} onClick={() => void applyPlan()}>
                {applying ? "加入中…" : `一键加入计划拼（${plan.items.length} 张）`}
              </button>
            </div>
          </>
        )}
      </div>
    </details>
  );
}

export default function Queue() {
  const { patterns, txns, prefs } = useData();
  const { transit, subtract } = useTransit();
  const [picking, setPicking] = useState(false);
  const stock = useMemo(() => stockByCode(txns), [txns]);
  const seller = useMemo(() => currentSeller(prefs), [prefs]);
  const ids = useMemo(() => validQueue(prefs.buildQueue, patterns), [prefs.buildQueue, patterns]);
  const byId = useMemo(() => new Map(patterns.map((p) => [p.id, p])), [patterns]);
  const result = useMemo(() => analyzeQueue({
    queue: ids, patterns, stock, lossRate: prefs.lossRate, transit: subtract ? transit : undefined,
    lowStock: prefs.lowStock, minStock: prefs.minStock, price1200: prefs.price1200, seller
  }), [ids, patterns, stock, prefs.lossRate, prefs.lowStock, prefs.minStock, prefs.price1200, transit, subtract, seller]);
  const queued = useMemo(() => new Set(ids), [ids]);
  const text = useMemo(() => restockText(result), [result]);
  const inventoryReady = !!prefs.inventoryStartedAt || txns.some((t) => !t.deleted);
  const copy = async () => { toast((await copyText(text)) ? "已复制补货清单" : "复制失败，请手动选择文字"); };
  const buyRows = result.buy;

  return (
    <div className="qu" data-queue-page>
      <div className="page-head">
        <div><h1>接下来拼</h1><p>挑好接下来想拼的图纸，按顺序排队。库存会一张一张往下分，告诉你哪几张现在就能拼、哪里要补货。</p></div>
        <div className="row"><button type="button" className="btn btn-iron" data-queue-add onClick={() => setPicking(true)}><Icon name="plus" />加图纸</button></div>
      </div>

      <BudgetAssistant patterns={patterns} stock={stock} txns={txns} lossRate={prefs.lossRate} queued={queued} />

      {!ids.length ? (
        <section className="panel empty pegboard" data-queue-verdict data-state="empty">
          <h3>还没有选要拼的图纸</h3>
          <p>把想拼的图纸排成一队，这里会按顺序用库存分一遍：前几张可以直接拼，后面缺什么、要买几包，一眼看清。图库、图纸详情、「下一张拼什么」里都能直接加进来。</p>
          <button type="button" className="btn btn-iron" data-queue-add onClick={() => setPicking(true)}><Icon name="plus" />挑选图纸</button>
        </section>
      ) : (
        <>
          {!inventoryReady ? <div className="notice" role="note"><span><b>库存还没录入</b>，下面会把所有颜色都当成缺货。</span><span className="spacer" /><a className="btn btn-sm" href="#/inventory">去录入现有豆子</a></div> : null}
          <section className="panel panel-pad qu-verdict" data-queue-verdict data-state={result.state} role="status">
            <p className="qu-verdict-text">{verdictText(result)}</p>
            <p className="meta">共 {ids.length} 张，约需 {fmt(result.totalNeeded)} 颗（含份数和损耗）。{result.transitUsed && Object.keys(result.transitUsed).length ? "已把在途订单算进去。" : ""}{result.lowAfter.length ? ` 全部拼完后 ${result.lowAfter.slice(0, 4).map((l) => l.code).join("、")}${result.lowAfter.length > 4 ? " 等" : ""} 会低于最低库存。` : ""}</p>
            <div className="row">
              <a className="btn" href="#/shopping">去采购清单</a>
              <button type="button" className="btn" data-queue-copy disabled={!text} onClick={() => void copy()}><Icon name="copy" />复制补货清单</button>
            </div>
          </section>

          <ol className="qu-list" aria-label="接下来拼的图纸，按顺序">
            {result.rows.map((r, i) => <Row key={r.id} row={r} index={i} last={i === result.rows.length - 1} pattern={byId.get(r.id)} />)}
          </ol>

          {buyRows.length ? (
            <section className="panel qu-restock" aria-labelledby="qu-restock-h" data-queue-restock>
              <div className="panel-head"><h3 id="qu-restock-h">补货清单</h3><span className="meta">按当前卖家整单报价估算</span></div>
              <ul className="qu-buy">
                {buyRows.map((b) => (
                  <li key={b.code} className="qu-buy-row" data-queue-restock-row data-code={b.code}>
                    <span className="qu-buy-code"><Bead code={b.code} size={20} /><b className="code">{b.code}</b></span>
                    <span className="qu-buy-cell"><span className="meta">缺口</span><b className="num">{fmt(b.shortfall)} 颗</b>{b.inTransit ? <span className="meta">在途补 {fmt(b.inTransit)}</span> : null}</span>
                    <span className="qu-buy-cell"><span className="meta">建议买</span><b className="num">{b.need > 0 ? b.packText : "在途够了"}</b></span>
                    <span className="qu-buy-cell"><span className="meta">预计成本</span><b className="num">{b.need > 0 ? formatMoney(b.cost) : "—"}</b></span>
                  </li>
                ))}
              </ul>
              <p className="qu-total" data-queue-total><b>合计</b> {result.packCount} 包 · {fmt(result.buyBeads)} 颗 · <b className="num">{formatMoney(result.cost)}</b><span className="meta">（队列缺口估算，不含运费；不含按未来消耗额外囤货）</span></p>
            </section>
          ) : null}
        </>
      )}
      {picking ? <Picker patterns={patterns} queued={queued} onClose={() => setPicking(false)} /> : null}
    </div>
  );
}
