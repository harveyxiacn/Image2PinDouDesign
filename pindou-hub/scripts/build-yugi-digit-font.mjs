#!/usr/bin/env node
// Regenerate the generic game-card footer digit typeface from the independently
// audited 00R export. It emits only ten normalized digit rasters, never its
// swatch codes or quantities. Run from pindou-hub:
//   node scripts/build-yugi-digit-font.mjs
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const hub = resolve(here, "..");
const root = resolve(hub, "..");
const require = createRequire(import.meta.url);
const jpeg = require("jpeg-js");
const { createServer } = await import(new URL(`file:///${join(hub, "node_modules/vite/dist/node/index.js").replaceAll("\\", "/")}`));
const server = await createServer({
  configFile: join(hub, "web/vite.config.ts"), root: join(hub, "web"), appType: "custom", logLevel: "error",
  server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }
});
try {
  const quantities = await server.ssrLoadModule("/src/lib/recognize/swatchQuantities.ts");
  const footer = await server.ssrLoadModule("/src/lib/recognize/yugiSwatchCodes.ts");
  const reference = JSON.parse(readFileSync(join(root, "analysis/gallery31-20261118/final/00r-reference.json"), "utf8"));
  const [prefix, audit] = Object.entries(reference)[0];
  const run = JSON.parse(readFileSync(join(root, "analysis/gallery31-20261118/final/candidate.json"), "utf8"));
  const row = run.find((candidate) => candidate.file.startsWith(prefix));
  if (!row?.gridGeometry) throw new Error("00R grid geometry is unavailable");
  const raw = jpeg.decode(readFileSync(join(hub, "拼豆图", row.name)), { useTArray: true, formatAsRGBA: true });
  const source = { width: raw.width, height: raw.height, data: new Uint8ClampedArray(raw.data.buffer, raw.data.byteOffset, raw.data.length) };
  const font = quantities.buildDigitPrototypes(source, footer.locateYugiFooterSwatches(source, row.gridGeometry), Object.values(audit.counts));
  if (font.filter(Boolean).length !== 10) throw new Error("The independent source did not supply all ten digits");
  console.log("export const DEFAULT_DIGIT_PROTOTYPES: DigitPrototypes = [");
  for (const glyph of font) console.log(`  new Float32Array([${[...glyph].map((value) => Number(value.toFixed(5))).join(",")}]),`);
  console.log("];" );
} finally {
  await server.close();
}
