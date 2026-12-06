// 缺色可用库存代替：图纸详情里的入口 + 选择弹层（逻辑在 lib/shortageSwap.ts，落盘复用 recolor 的 applyRecolor）。
import { useEffect, useMemo, useRef, useState } from "react";
import { putRecords, useData } from "../../lib/db";
import { slowMovers } from "../../lib/colorStats";
import { demandByCode, isActive, stockByCode } from "../../lib/inventory";
import { matrixOf, type Matrix } from "../../lib/matrix";
import type { Counts, Pattern } from "../../lib/model";
import { colorOf } from "../../lib/palette";
import { BLOCK_TEXT, hasBuildProgress, recolorBlock } from "../../lib/recolor";
import {
  STRATEGY_LABEL, buildSwapPlan, defaultStrategy, shortColors, swapCandidates, toRecolorPlan, withSwapRecord,
  type Candidate, type ShortColor, type SwapChoice, type SwapInput, type SwapStrategy
} from "../../lib/shortageSwap";
import { BeadCode, Sheet, fmt, toast } from "../ui";
import { buildRecolored, saveRecolored } from "./stockRecolorApply";
import "./ShortageSwap.css";

/** 这张图纸的换色输入：库存、其它图纸占用、压箱底色。 */
function useSwapInput(pattern: Pattern): SwapInput {
  const data = useData();
  const stock = useMemo(() => stockByCode(data.txns), [data.txns]);
  const otherDemand = useMemo(() => demandByCode(data.patterns, (p) => isActive(p) && p.id !== pattern.id), [data.patterns, pattern.id]);
  const slow = useMemo(() => new Set(slowMovers(data.txns, data.patterns).map((s) => s.code)), [data.txns, data.patterns]);
  const matrix = matrixOf(pattern);
  return useMemo(
    () => ({ counts: pattern.counts, matrix, copies: Math.max(1, pattern.copies || 1), stock, otherDemand, slow }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pattern.counts, pattern.matrix, pattern.matrixRle, pattern.copies, stock, otherDemand, slow]
  );
}

function blockOf(pattern: Pattern): string | null {
  const b = recolorBlock(pattern);
  if (b) return BLOCK_TEXT[b];
  if (hasBuildProgress(pattern)) return "这张图纸已经开始拼了，中途换色会和手上已放的豆子对不上，先不提供代替";
  return null;
}

/** 用颜色名称拼“A6 杏橙”。 */
function nameOf(code: string): string {
  const c = colorOf(code);
  return c ? `${code} ${c.nameZh}` : code;
}

/** 图纸详情：用量表下面的一小条。有缺色且已录入库存时才出现。 */
export function ShortageSwapEntry({ pattern, inventoryReady }: { pattern: Pattern; inventoryReady: boolean }) {
  const input = useSwapInput(pattern);
  const [open, setOpen] = useState(false);
  const shorts = useMemo(() => shortColors(input), [input]);
  const firsts = useMemo(() => shorts.slice(0, 3).map((s) => ({ s, cand: swapCandidates(input, s.code)[0] })), [shorts, input]);
  if (!inventoryReady || pattern.status === "done" || pattern.consumed || !shorts.length) return null;
  const any = firsts.some((f) => f.cand);
  const block = blockOf(pattern);
  return (
    <div className="panel panel-pad stack sw-entry" data-swap-entry role="region" aria-label="缺色可用库存代替">
      <div className="sw-lines">
        {firsts.map(({ s, cand }) => (
          <p key={s.code} data-swap-line={s.code}>
            <b>{s.code}</b> 缺 <b className="num">{fmt(s.shortfall)}</b>
            {cand ? <> · 可用 <b>{nameOf(cand.code)}</b> 代替{cand.slow ? <span className="chip chip-leaf sw-badge">压箱底</span> : null}</> : <span className="meta"> · 库存里没有相近又富余的颜色</span>}
          </p>
        ))}
        {shorts.length > firsts.length ? <p className="meta">另有 {shorts.length - firsts.length} 个颜色也缺</p> : null}
      </div>
      {block ? <p className="meta" data-swap-blocked>{block}。</p> : null}
      {any ? <div className="row"><button className="btn btn-primary" data-swap-open onClick={() => setOpen(true)}>缺色可用库存代替…</button></div> : <p className="meta" data-swap-none>没有颜色相近、库存又富余的色号可以代替，需要补货。</p>}
      {open ? <ShortageSwapSheet pattern={pattern} input={input} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

type Pick = { to: string; strategy: SwapStrategy } | "none";

/** 按用户的选择逐个缺色走一遍：前面用掉的富余不会再给后面的；选择失效时退回默认。 */
function resolve(input: SwapInput, shorts: ShortColor[], picks: Record<string, Pick>) {
  const claimed: Counts = {};
  const view: Array<{ short: ShortColor; cands: Candidate[]; chosen: SwapChoice | null }> = [];
  for (const short of shorts) {
    const cands = swapCandidates(input, short.code, claimed);
    const pick = picks[short.code];
    let chosen: SwapChoice | null = null;
    if (pick !== "none") {
      const cand = (pick && cands.find((c) => c.code === pick.to)) || cands[0];
      if (cand) {
        let strategy: SwapStrategy = pick && cand.code === pick.to ? pick.strategy : defaultStrategy(short, cand);
        if (!(strategy === "all" ? cand.all : cand.partial)) strategy = strategy === "all" ? "partial" : "all";
        const fit = strategy === "all" ? cand.all : cand.partial;
        if (fit) { chosen = { from: short.code, to: cand.code, strategy }; claimed[cand.code] = (claimed[cand.code] ?? 0) + fit.beads; }
      }
    }
    view.push({ short, cands, chosen });
  }
  return view;
}

const MAX_SHOWN = 5;

function ShortageSwapSheet({ pattern, input, onClose }: { pattern: Pattern; input: SwapInput; onClose: () => void }) {
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [busy, setBusy] = useState(false);
  const shorts = useMemo(() => shortColors(input), [input]);
  const view = useMemo(() => resolve(input, shorts, picks), [input, shorts, picks]);
  const choices = useMemo(() => view.flatMap((v) => (v.chosen ? [v.chosen] : [])), [view]);
  const plan = useMemo(() => buildSwapPlan(input, choices), [input, choices]);
  const block = blockOf(pattern);
  const copies = input.copies;

  const apply = async () => {
    if (busy || block || !plan.rows.length) return;
    setBusy(true);
    try {
      const before = pattern;
      const { next, stale } = await buildRecolored(pattern, toRecolorPlan(plan, pattern), "instock");
      const final = withSwapRecord(next, plan);
      await saveRecolored([final]);
      onClose();
      toast(`已按库存换色：${plan.rows.map((r) => `${r.from}→${r.to} ${r.cells} 格`).join("、")}${stale ? "（预览图没能重画，还是旧颜色）" : ""}`, {
        label: "撤销", run: () => void putRecords("patterns", [{ ...before, updatedAt: Math.max(Date.now(), final.updatedAt + 1) }])
      });
    } catch (e) { toast(e instanceof Error ? `换色失败：${e.message}` : "换色失败"); } finally { setBusy(false); }
  };

  return (
    <Sheet title="缺色用库存代替" wide onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" data-swap-apply disabled={busy || !!block || !plan.rows.length} onClick={() => void apply()}>采用</button>
      </>}>
      <div className="stack sw-sheet" data-swap-sheet>
        <p className="meta">下面只推荐颜色相近、库存又用不完的色号，不会动其它图纸要用的豆子。点“采用”之前什么都不会改，采用后可以在图纸里“恢复原色”。</p>
        {block ? <p className="notice" role="note" data-swap-blocked>{block}。</p> : null}
        {view.map(({ short, cands, chosen }) => (
          <section className="sw-block" key={short.code} data-swap-short={short.code}>
            <header className="sw-head">
              <BeadCode code={short.code} showName />
              <span className="meta">要 <span className="num">{fmt(short.need)}</span> · 库存 <span className="num">{fmt(short.have)}</span> · 缺 <b className="num sw-gap">{fmt(short.shortfall)}</b></span>
            </header>
            {cands.length ? (
              <div className="sw-cands" role="radiogroup" aria-label={`${short.code} 用哪个颜色代替`}>
                {cands.slice(0, MAX_SHOWN).map((c) => {
                  const on = chosen?.to === c.code;
                  const fit = on ? (chosen!.strategy === "all" ? c.all : c.partial) : (c.partial ?? c.all);
                  return (
                    <button type="button" role="radio" aria-checked={on} key={c.code} className="sw-cand" data-swap-cand={c.code} data-on={on || undefined}
                      onClick={() => setPicks((p) => ({ ...p, [short.code]: { to: c.code, strategy: defaultStrategy(short, c) } }))}>
                      <BeadCode code={c.code} showName />
                      <span className="sw-cand-meta">
                        <span className={`chip ${c.label === "相近" ? "" : "chip-leaf"}`} title={`色差 ${c.deltaE.toFixed(1)}`}>{c.label}</span>
                        {c.slow ? <span className="chip chip-amber">压箱底</span> : null}
                        {c.plenty && !c.slow ? <span className="chip">富余多</span> : null}
                        <span className="meta">可动用 <span className="num">{fmt(c.spare)}</span>{fit ? <> → <span className="num">{fmt(fit.spareAfter)}</span></> : null}</span>
                      </span>
                    </button>
                  );
                })}
                <button type="button" role="radio" aria-checked={!chosen} className="sw-cand sw-none" data-swap-cand-none data-on={!chosen || undefined}
                  onClick={() => setPicks((p) => ({ ...p, [short.code]: "none" }))}>
                  <span>这个颜色不代替，之后补货</span>
                </button>
              </div>
            ) : <p className="meta" data-swap-no-cand>库存里没有颜色相近、数量又够的色号，这个颜色需要补货。</p>}
            {chosen ? <StrategyPick short={short} cand={cands.find((c) => c.code === chosen.to)!} strategy={chosen.strategy} copies={copies} hasMatrix={!!input.matrix}
              onChange={(strategy) => setPicks((p) => ({ ...p, [short.code]: { to: chosen.to, strategy } }))} /> : null}
          </section>
        ))}

        {plan.rows.length ? (
          <div className="stack" data-swap-summary>
            <p>
              换 <b className="num">{fmt(plan.changedCells)}</b> 格{copies > 1 ? "（每份）" : ""}，总颗数不变。
              {plan.fullyCovered ? <b className="sw-ok"> 换完以后，这张图纸需要的颜色库存都够了。</b> : <> 换完还缺：{plan.stillShort.map((s) => `${s.code} ${fmt(s.gap)}`).join("、")}。</>}
            </p>
            {plan.skipped.length ? <p className="meta">{plan.skipped.map((s) => `${s.from}→${s.to}：${s.reason}`).join("；")}</p> : null}
            {input.matrix && plan.newMatrix
              ? <SwapPreview before={input.matrix} after={plan.newMatrix} changed={plan.changed} />
              : <p className="meta">这张图纸没有保存每格的颜色，没法预览，只会按颗数换。</p>}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function StrategyPick({ short, cand, strategy, copies, hasMatrix, onChange }: { short: ShortColor; cand: Candidate; strategy: SwapStrategy; copies: number; hasMatrix: boolean; onChange: (s: SwapStrategy) => void }) {
  const modes = (["partial", "all"] as SwapStrategy[]).filter((m) => (m === "all" ? cand.all : cand.partial));
  const fit = strategy === "all" ? cand.all : cand.partial;
  return (
    <div className="stack sw-strategy">
      {modes.length > 1 ? (
        <div className="seg" role="group" aria-label="怎么换" data-swap-strategy>
          {modes.map((m) => <button type="button" key={m} aria-pressed={strategy === m} data-swap-strategy-btn={m} onClick={() => onChange(m)}>{STRATEGY_LABEL[m]}</button>)}
        </div>
      ) : null}
      {fit ? (
        <p className="meta" data-swap-detail>
          {strategy === "all"
            ? <>{short.code} 全部换成 {cand.code}：{fmt(fit.cells)} 格{copies > 1 ? `（每份，共用 ${cand.code} ${fmt(fit.beads)} 颗）` : ""}{hasMatrix ? `，${fit.regions} 块` : ""}。图里不再有 {short.code}。</>
            : <>只换刚好补上缺口的 {fmt(fit.cells)} 格{copies > 1 ? `（每份，共用 ${cand.code} ${fmt(fit.beads)} 颗）` : ""}{hasMatrix ? `：${fit.partialRegion ? `${fit.regions - 1} 块整块 + 1 块的一部分` : `${fit.regions} 块整块`}，每块仍是一个颜色，先换最小的块` : ""}。{short.code} 还会留下一部分。</>}
          {cand.slow ? ` ${cand.code} 在库存里放了很久，正好用掉。` : ""}
        </p>
      ) : null}
    </div>
  );
}

const CHANGE_LINE = "#e11d48";

/** 前后对照：左边原样、右边换后；要换的格子描边，其余淡一点。 */
const NO_CHANGES: Array<[number, number, string]> = [];

export function SwapPreview({ before, after, changed }: { before: Matrix; after: Matrix; changed: Array<[number, number, string]> }) {
  return (
    <div className="sw-preview" data-swap-preview>
      <figure><MiniChart matrix={before} changed={NO_CHANGES} label="换之前" /><figcaption className="meta">换之前</figcaption></figure>
      <figure><MiniChart matrix={after} changed={changed} label="换之后（红框是换掉的格子）" /><figcaption className="meta">换之后 · 红框是要换的格子</figcaption></figure>
    </div>
  );
}

export function MiniChart({ matrix, changed, label }: { matrix: Matrix; changed: Array<[number, number, string]>; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = matrix.length;
  const w = h ? matrix[0].length : 0;
  const cell = Math.max(2, Math.min(12, Math.floor(240 / Math.max(1, w, h))));
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.width = w * cell;
    canvas.height = h * cell;
    ctx.fillStyle = "#f4efe4";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const hit = new Set(changed.map(([y, x]) => y * w + x));
    const dim = hit.size > 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < matrix[y].length; x++) {
      const code = matrix[y][x];
      if (!code) continue;
      ctx.globalAlpha = dim && !hit.has(y * w + x) ? 0.38 : 1;
      ctx.fillStyle = colorOf(code)?.hex ?? "#999";
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = CHANGE_LINE;
    ctx.lineWidth = cell >= 6 ? 2 : 1;
    for (const k of hit) {
      const y = Math.floor(k / w), x = k % w;
      ctx.strokeRect(x * cell + 0.5, y * cell + 0.5, cell - 1, cell - 1);
    }
  }, [matrix, changed, w, h, cell]);
  return <canvas ref={ref} className="sw-canvas" role="img" aria-label={label} />;
}
