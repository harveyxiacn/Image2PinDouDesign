// 图纸识别的 OCR 引擎和英文模型随工坊静态包发布，运行时不访问第三方 CDN。
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const nodeModules = path.join(root, "node_modules");
const output = path.join(root, "public", "ocr");
mkdirSync(output, { recursive: true });

function copy(source, name = path.basename(source)) {
  if (!existsSync(source)) throw new Error(`[ocr-assets] missing ${source}`);
  copyFileSync(source, path.join(output, name));
}

copy(path.join(nodeModules, "tesseract.js", "dist", "worker.min.js"));
const core = path.join(nodeModules, "tesseract.js-core");
for (const name of readdirSync(core)) {
  if (/^tesseract-core.*-lstm\.(wasm\.js|wasm)$/.test(name)) copy(path.join(core, name));
}
const data = path.join(nodeModules, "@tesseract.js-data", "eng");
const trained = ["4.0.0_best_int", "4.0.0", "4.0.0_fast"]
  .map(version => path.join(data, version, "eng.traineddata.gz"))
  .find(existsSync);
if (!trained) throw new Error("[ocr-assets] missing eng.traineddata.gz");
copy(trained, "eng.traineddata.gz");

const chineseData = path.join(nodeModules, "@tesseract.js-data", "chi_sim");
const chineseTrained = ["4.0.0_best_int", "4.0.0", "4.0.0_fast"]
  .map(version => path.join(chineseData, version, "chi_sim.traineddata.gz"))
  .find(existsSync);
if (!chineseTrained) throw new Error("[ocr-assets] missing chi_sim.traineddata.gz");
copy(chineseTrained, "chi_sim.traineddata.gz");
