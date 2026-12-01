// 在 pindou-hub 目录运行：对比 jpeg-js 解码与 eval-browser --dump-pixels 的浏览器像素。用法：node scripts/diff-decode.mjs <rgba目录> 关键字...
import { createRequire } from "node:module"; import { readFileSync, readdirSync } from "node:fs"; import { join } from "node:path";
const hub = process.cwd(), px = process.argv[2], names = process.argv.slice(3);
const jpeg = createRequire(join(hub, "package.json"))("jpeg-js");
for (const f of readdirSync(px)) {
  const m = /^(.*)\.(\d+)x(\d+)\.rgba$/.exec(f); if (!m) continue;
  const name = m[1].replaceAll("__", "/"); if (!names.some((n) => name.includes(n))) continue;
  const j = jpeg.decode(readFileSync(join(hub, "拼豆图", name)), { useTArray: true, formatAsRGBA: true });
  const b = readFileSync(join(px, f));
  console.log(name, "jpegjs", j.width, j.height, "browser", m[2], m[3]);
  if (j.width != m[2] || j.height != m[3]) continue;
  let sum = 0, mx = 0; const n = j.width * j.height; const hist = new Array(8).fill(0);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const d = Math.abs(j.data[i * 4 + c] - b[i * 4 + c]); sum += d; if (d > mx) mx = d; hist[Math.min(7, d)]++; }
  console.log("  mean", (sum / (3 * n)).toFixed(3), "max", mx, "hist0..7+", hist.join(","));
}
