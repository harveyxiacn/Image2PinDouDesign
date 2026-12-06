// Build the actual recognition UI into a caller-supplied temporary directory.
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const hub = fileURLToPath(new URL("../", import.meta.url));
if (!process.argv[2]) throw new Error("Pass a new build directory under TEMP");
const outDir = resolve(process.argv[2]);
const fromTemp = relative(tmpdir(), outDir);
if (!fromTemp || fromTemp.startsWith("..") || isAbsolute(fromTemp)) throw new Error("Build directory must be under TEMP");
let hooked = false;
await build({
  configFile: join(hub, "web/vite.config.ts"),
  build: { outDir, emptyOutDir: false },
  plugins: [{
    name: "eval-recognition-kit-option",
    enforce: "pre",
    transform(source, id) {
      if (!id.replaceAll("\\", "/").endsWith("/components/pattern/RecognizePanel.tsx")) return;
      const option = "dropWhiteRing: loadRingPref(), kitId,";
      if (!source.includes(option)) throw new Error("Recognition kit option moved; update the evaluation hook");
      hooked = true;
      return source.replace(option, `dropWhiteRing: loadRingPref(), ...((window as Window & { __phEvalKit?: string }).__phEvalKit === "omit" ? {} : { kitId: (window as Window & { __phEvalKit?: string }).__phEvalKit ?? kitId }),`);
    }
  }]
});
if (!hooked) throw new Error("Recognition UI was not included in the evaluation build");
process.exit(0);
