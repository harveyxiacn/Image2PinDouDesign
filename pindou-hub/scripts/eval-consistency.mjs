// 验证自洽度：对若干评测结果 JSON（同一批图纸的不同读法 / 不同运行），看“absErr 更低的读法是否得分更高”。
// 用法（在 pindou-hub 目录）：node scripts/eval-consistency.mjs 标签1=结果1.json 标签2=结果2.json ...
import { readFileSync } from "node:fs";
import { join } from "node:path";
const hub = process.cwd();
const url = (p) => new URL(`file:///${p.replaceAll("\\", "/").replace(/^\//, "")}`).href;
const { createServer } = await import(url(join(hub, "node_modules/vite/dist/node/index.js")));
const server = await createServer({ configFile: join(hub, "web/vite.config.ts"), root: join(hub, "web"), appType: "custom", logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
const { consistency } = await server.ssrLoadModule("/src/lib/recognize/consistency.ts");
const runs = process.argv.slice(2).map((a) => { const [label, path] = a.split("="); return { label, recs: new Map(JSON.parse(readFileSync(path, "utf8")).map((r) => [r.name, r])) }; });
const ev = (r) => {
  const cs = /^(\d+)\/(\d+)/.exec(r.cellStats ?? "");
  return consistency({ headerCols: r.header?.cols, headerRows: r.header?.rows, headerTotal: r.header?.total, cols: r.cols, rows: r.rows, gridScore: r.ring?.gridScore ?? null, statedTotal: r.statedTotal, legendCounts: r.legendCounts, counts: r.counts ?? {}, cellRead: cs ? +cs[1] : null, cellClusters: cs ? +cs[2] : null });
};
let agree = 0, disagree = 0, tie = 0;
const names = [...runs[0].recs.keys()];
const scoreAll = [];
for (const name of names) {
  const vs = runs.map((r) => { const rec = r.recs.get(name); if (!rec) return null; const c = ev(rec); return { label: r.label, abs: rec.metrics?.absErr ?? null, score: c.score, failed: c.failed, total: rec.total }; }).filter(Boolean);
  scoreAll.push({ name, vs });
  const withT = vs.filter((v) => v.abs != null);
  if (!withT.length) continue;
  console.log(`${name}: ` + vs.map((v) => `${v.label}[abs ${v.abs} sc ${v.score == null ? "-" : v.score.toFixed(2)}]`).join("  "));
  for (let i = 0; i < withT.length; i++) for (let j = i + 1; j < withT.length; j++) {
    const a = withT[i], b = withT[j];
    if (a.abs === b.abs || a.score == null || b.score == null) continue;
    const good = a.abs < b.abs ? a : b, bad = a.abs < b.abs ? b : a;
    if (good.score > bad.score) agree++; else if (good.score < bad.score) disagree++; else tie++;
  }
}
console.log(`\n成对比较（absErr 不同的读法）：得分正确 ${agree}，反了 ${disagree}，持平（分不出） ${tie}`);
// 分布：absErr 为 0 的读法得分；absErr 较大的读法得分
const zero = scoreAll.flatMap((x) => x.vs.filter((v) => v.abs === 0 && v.score != null).map((v) => v.score));
const bad = scoreAll.flatMap((x) => x.vs.filter((v) => v.abs != null && v.abs >= 100 && v.score != null).map((v) => v.score));
const stat = (a) => a.length ? `n=${a.length} min ${Math.min(...a).toFixed(2)} med ${a.sort((x, y) => x - y)[a.length >> 1].toFixed(2)} max ${Math.max(...a).toFixed(2)}` : "n=0";
console.log(`absErr=0 的读法得分：${stat(zero)}\nabsErr>=100 的读法得分：${stat(bad)}`);
const all = scoreAll.flatMap((x) => x.vs.filter((v) => v.score != null));
console.log(`所有读法中得分 < 0.6 的占 ${(all.filter((v) => v.score < 0.6).length)}/${all.length}`);
await server.close(); process.exit(0);
