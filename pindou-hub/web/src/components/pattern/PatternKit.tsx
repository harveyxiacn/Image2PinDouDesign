// 图纸详情里的“套装：MARD 221 色”小标签 + 换套装的弹层（有套装外的颜色时先预览对照，确认才换）。
import { useMemo, useState } from "react";
import { putRecords, useData } from "../../lib/db";
import { effectiveKitId, kitName, kitOutside, type KitOverrides } from "../../lib/kitMap";
import { matrixOf } from "../../lib/matrix";
import type { Pattern } from "../../lib/model";
import { BLOCK_TEXT, hasBuildProgress, recolorBlock } from "../../lib/recolor";
import { Sheet, fmt, toast } from "../ui";
import { KitMapBlock, KitSelect, useKitPlan } from "./KitMap";
import { buildRecolored, saveRecolored } from "./stockRecolorApply";

export function PatternKit({ pattern }: { pattern: Pattern }) {
  const data = useData();
  const current = effectiveKitId(pattern, data.prefs);
  const [open, setOpen] = useState(false);
  const [kitId, setKitId] = useState(current);
  const [overrides, setOverrides] = useState<KitOverrides>({});
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const matrix = useMemo(() => matrixOf(pattern), [pattern]);
  const outsideNow = useMemo(() => kitOutside(pattern.counts, current), [pattern.counts, current]);
  const plan = useKitPlan(pattern.counts, matrix, kitId, overrides);
  const block = recolorBlock(pattern);
  const progress = hasBuildProgress(pattern);
  const cellsChange = plan.rows.length > 0 && !block;
  const same = kitId === (pattern.buildKitId ? current : "") && !cellsChange;

  const openSheet = () => { setKitId(current); setOverrides({}); setAck(false); setOpen(true); };
  const apply = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const before = pattern;
      if (cellsChange) {
        const { next, stale } = await buildRecolored(pattern, plan, "kit", plan);
        await saveRecolored([next]);
        toast(`已换成 ${kitName(kitId)}：${plan.rows.length} 色、${fmt(plan.changedBeads)} 颗${stale ? "（预览图没能重画，还是旧颜色）" : ""}`, {
          label: "撤销", run: () => void putRecords("patterns", [{ ...before, updatedAt: Math.max(Date.now(), next.updatedAt + 1) }])
        });
      } else {
        await putRecords("patterns", [{ ...pattern, buildKitId: kitId, updatedAt: Math.max(Date.now(), pattern.updatedAt + 1) }]);
        toast(`套装改为 ${kitName(kitId)}`, { label: "撤销", run: () => void putRecords("patterns", [{ ...before, updatedAt: Date.now() + 2 }]) });
      }
      setOpen(false);
    } catch (e) { toast(e instanceof Error ? `换套装失败：${e.message}` : "换套装失败"); } finally { setBusy(false); }
  };

  return (
    <>
      <button type="button" className={`chip km-chipbtn ${outsideNow.length ? "chip-amber" : ""}`} data-kit-chip data-kit-id={current}
        title="点一下换这张图纸用的套装" onClick={openSheet}>
        套装：{kitName(current)}{outsideNow.length ? ` · ${outsideNow.length} 色不在套装内` : ""}
      </button>
      {open ? (
        <Sheet title="这张图纸用哪个套装拼" onClose={() => setOpen(false)}
          footer={<>
            <button className="btn" onClick={() => setOpen(false)}>取消</button>
            <button className="btn btn-primary" data-kit-apply disabled={busy || same || (cellsChange && progress && !ack)} onClick={() => void apply()}>
              {cellsChange ? `换成 ${kitName(kitId)} 并换色` : "只改套装"}
            </button>
          </>}>
          <div className="stack" data-kit-sheet>
            <KitSelect value={kitId} onChange={(id) => { setKitId(id); setOverrides({}); setAck(false); }} />
            {plan.rows.length ? (
              <>
                <KitMapBlock plan={plan} matrix={matrix} showPreview={!block}
                  onOverride={(from, to) => setOverrides((o) => { const n = { ...o }; if (to) n[from] = to; else delete n[from]; return n; })} />
                {block ? <p className="notice" role="note" data-kit-blocked>{BLOCK_TEXT[block]}。所以只改套装标签，图纸颜色不动；套装外的颜色需要另外买。</p> : null}
                {cellsChange && progress ? (
                  <label className="sr-ack notice" role="note">
                    <input type="checkbox" data-kit-ack checked={ack} onChange={(e) => setAck(e.target.checked)} />
                    <span>这张图纸已经拼了一部分。已拼的格子仍记作“已拼”，但按新颜色算；实际已经放上去的豆子颜色不会变。确认要继续。</span>
                  </label>
                ) : null}
              </>
            ) : <p className="meta">这张图纸用的颜色都在 {kitName(kitId)} 里，只改套装标签，颜色不动。</p>}
            {pattern.stockRecolor ? <p className="meta">这张图纸换过色；想回到识别时的原样，请用详情页里的“恢复原色”。</p> : null}
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
