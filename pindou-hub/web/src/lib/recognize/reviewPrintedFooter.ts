import { locateYugiFooterSwatches, resolveYugiSwatchCodes } from "./yugiSwatchCodes";
import { printedSwatchCodeCost } from "./printedSwatchCode";
import { readSwatchQuantities } from "./swatchQuantities";
import { measureSwatchGrid } from "./swatchGridEvidence";
import type { Counts, GridReading, PixelSource } from "./types";

type Change = { code: string; value: number; weight: number };
const sum = (counts: Counts) => Object.values(counts).reduce((a,b) => a+b,0);

/** Select whole observed changes. Partial quantities and invented balancing
 * colors would make an audit impossible. On a fully printed board, accepting
 * the corrections must also preserve or improve the measured total. */
export function capacityCompatibleChanges(current: Counts, changes: Change[], capacity: number): Change[] {
  const original = sum(current);
  const deltas = changes.map(c => c.value - (current[c.code] ?? 0));
  const low = deltas.reduce((n,v) => n + Math.min(0,v),0);
  const high = deltas.reduce((n,v) => n + Math.max(0,v),0);
  const span = high - low + 1;
  // Bound memory for corrupt input with extremely large printed numbers.
  if (!changes.length || span * changes.length > 4_000_000) return [];
  let scores = new Int32Array(span).fill(-1);
  scores[-low] = 0;
  const chosen: Uint8Array[] = [];
  for (let i=0; i<changes.length; i++) {
    const next = scores.slice(), take = new Uint8Array(span);
    for (let pos=0; pos<span; pos++) {
      if (scores[pos]<0) continue;
      const dest=pos+deltas[i], score=scores[pos]+changes[i].weight;
      if (dest>=0 && dest<span && score>next[dest]) { next[dest]=score; take[dest]=1; }
    }
    chosen.push(take); scores=next;
  }
  let best=-low;
  for (let pos=0; pos<span; pos++) {
    const total = original+low+pos;
    if (total>capacity || capacity-total>Math.abs(capacity-original)) continue;
    if (scores[pos]>scores[best] || (scores[pos]===scores[best] && Math.abs(capacity-total)<Math.abs(capacity-original-low-best))) best=pos;
  }
  const result: Change[] = [];
  for (let i=changes.length-1; i>=0; i--) {
    if (!chosen[i][best]) continue;
    result.push(changes[i]); best-=deltas[i];
  }
  return result;
}

export function reviewPrintedFooter(src: PixelSource, reading: GridReading, current: Counts, statedTotal: number | null, previousLegend: Counts) {
  const g=reading.grid, area=g.cols*g.rows;
  if (!reading.inkChart || !reading.backgroundAssigned || (reading.backgroundInkFrac ?? 0)<.9 ||
      sum(reading.counts)<.97*area || (statedTotal!==null && statedTotal!==area)) return null;
  const swatches=locateYugiFooterSwatches(src,g);
  if (swatches.length<12 || swatches.length>128) return null;
  const quantities=readSwatchQuantities(src,swatches);
  if (quantities.filter(q=>q.alternatives.length).length<swatches.length*.9) return null;
  const slots=resolveYugiSwatchCodes(swatches,{ordered:true,glyphCost:printedSwatchCodeCost(src,swatches)});
  // A strong path margin alone can occur when an unsorted legend is forced
  // into palette order. The path must also explain the actual printed colors.
  if (slots.filter(s => (s.candidates[0]?.distance ?? Infinity) <= 12).length < .85 * slots.length) return null;
  if (slots.filter(s=>(s.pathMargin ?? 0)>=5).length<slots.length*.48) return null;
  const votes=new Map<string, Map<number,number>>();
  const board=measureSwatchGrid(src,g,swatches,reading.matrix,votes);
  const confirmed=new Map<number,string>(), changes: Change[]=[];
  for (let i=0;i<slots.length;i++) {
    const slot=slots[i], code=slot.pathCode, margin=slot.pathMargin ?? 0;
    if (!code || margin<3) continue;
    // Adding a previously unseen code requires both a close physical match and
    // strong support from neighboring labels in the printed order.
    if (!current[code] && (margin<5 || slot.candidates[0].distance>8.5)) continue;
    const q=quantities[i], estimates=board[i], first=q.alternatives[0];
    const agrees=estimates.includes(first);
    let value: number | undefined;
    if (q.confidence>=.9 || (q.confidence>=.74 && agrees)) value=first;
    else if (estimates.every(n=>n===estimates[0]) && q.alternatives.slice(0,3).includes(estimates[0])) value=estimates[0];
    else if (q.alternatives.slice(0,2).includes(previousLegend[code])) value=previousLegend[code];
    if (!value || value>area) continue;
    confirmed.set(i,code);
    if (value!==current[code]) changes.push({code,value,weight:1000+Math.round(25*q.confidence)+(agrees ? 10 : 0)});
  }
  const plausible=new Set(slots.flatMap(s=>s.candidates.map(c=>c.code)));
  for (const [code, bySlot] of votes) {
    if (!current[code] || plausible.has(code)) continue;
    let supported=0, total=0;
    for (const [i,n] of bySlot) {
      total+=n;
      if (confirmed.has(i)) supported+=n;
    }
    if (supported>0 && supported>=.9*total) changes.push({code,value:0,weight:200});
  }
  const applied=capacityCompatibleChanges(current,changes,area);
  if (!applied.some(c=>c.value>0)) return null;
  const counts={...current};
  for (const {code,value} of applied) {
    if (value) counts[code]=value;
    else delete counts[code];
  }
  const colors = new Map(slots.flatMap(s => s.pathCode ? [[s.pathCode, s.rgb] as const] : []));
  return {counts, applied, colors};
}
