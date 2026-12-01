// 网格检测稳定性探针（在 pindou-hub 目录运行）：node scripts/grid-probe.mjs <rgba目录> 关键字... [--blur]
// 对同一张图比较 jpeg-js 解码、浏览器解码、浏览器解码 + 轻度平滑 三种像素上 detectGrid 的结果。
import { createRequire } from "node:module"; import { readFileSync, readdirSync } from "node:fs"; import { join } from "node:path";
const hub = process.cwd(); const px = process.argv[2]; const names = process.argv.slice(3).filter((a) => !a.startsWith("--"));
const url = (p) => new URL(`file:///${p.replaceAll("\\", "/").replace(/^\//, "")}`).href;
const { createServer } = await import(url(join(hub, "node_modules/vite/dist/node/index.js")));
const server = await createServer({ configFile: join(hub, "web/vite.config.ts"), root: join(hub, "web"), appType: "custom", logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
const grid = await server.ssrLoadModule("/src/lib/recognize/grid.ts");
const jpeg = createRequire(join(hub, "package.json"))("jpeg-js");
const blur = (s) => { const { width: w, height: h, data: d } = s; const o = new Uint8ClampedArray(d.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) { let a = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; a += d[(yy * w + xx) * 4 + c]; n++; } o[(y * w + x) * 4 + c] = a / n; } return { width: w, height: h, data: o }; };
globalThis.__phGridDebug = (i) => { if (process.argv.includes("--dbg") && i.K >= 30) console.log("   DBG", JSON.stringify(i)); };
const show = (t, g) => console.log(`  ${t}: ${g ? `${g.cols}x${g.rows} pitch ${g.pitchX.toFixed(2)}/${g.pitchY.toFixed(2)} score ${g.score.toFixed(3)}` : "null"}`);
for (const f of readdirSync(px)) {
  const m = /^(.*)\.(\d+)x(\d+)\.rgba$/.exec(f); if (!m) continue;
  const name = m[1].replaceAll("__", "/"); if (!names.some((n) => name.includes(n))) continue;
  const j = jpeg.decode(readFileSync(join(hub, "拼豆图", name)), { useTArray: true, formatAsRGBA: true });
  const b = readFileSync(join(px, f));
  const A = { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.length) };
  const B = { width: +m[2], height: +m[3], data: new Uint8ClampedArray(b.buffer, b.byteOffset, b.length) };
  console.log(name);
  show("jpegjs ", grid.detectGrid(A, null)); show("browser", grid.detectGrid(B, null)); console.log("-- jpegjs"); grid.detectGrid(A,null); console.log("-- browser"); grid.detectGrid(B,null);
}
await server.close(); process.exit(0);
