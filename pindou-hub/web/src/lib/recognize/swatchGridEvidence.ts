import { rgbToLab } from "@engine/color";
import type { GridDetection, PixelSource } from "./types";

type RGB = { r: number; g: number; b: number };
/** Sample two narrow bands outside the centred cell text. The three quantiles
 * respond differently to ink and JPEG ringing; agreement is corroboration
 * for a printed number, not an independent reason to change the matrix. */
export function measureSwatchGrid(src: PixelSource, g: GridDetection, swatches: {rgb: RGB}[],
  matrix?: (string | null)[][], votes?: Map<string, Map<number, number>>): number[][] {
  const labs = swatches.map(s => rgbToLab(s.rgb));
  const hist = labs.map(() => [0,0,0]);
  const ys = [.13,.2225,.7775,.87], xs = [.15,.267,.383,.5,.617,.733,.85];
  const channels = [new Uint8Array(28),new Uint8Array(28),new Uint8Array(28)];
  const cache = new Map<number,number>();
  for (let row = 0; row < g.rows; row++) for (let col = 0; col < g.cols; col++) {
    let i = 0;
    for (const dy of ys) {
      const y = Math.max(0,Math.min(src.height-1,Math.floor(g.y0 + (row+dy)*g.pitchY)));
      for (const dx of xs) {
        const x = Math.max(0,Math.min(src.width-1,Math.floor(g.x0 + (col+dx)*g.pitchX)));
        const p = (y*src.width+x)*4;
        for (let ch=0; ch<3; ch++) channels[ch][i] = src.data[p+ch];
        i++;
      }
    }
    for (const channel of channels) channel.sort();
    for (let q=0; q<3; q++) {
      const index = [7,14,21][q];
      const r = channels[0][index], green = channels[1][index], b = channels[2][index];
      const key = (r << 16) | (green << 8) | b;
      let nearest = cache.get(key);
      if (nearest === undefined) {
        const lab = rgbToLab({r,g:green,b});
        let min = Infinity;
        nearest = 0;
        for (let j=0;j<labs.length;j++) {
          const other=labs[j];
          const d = (lab.l-other.l)**2 + (lab.a-other.a)**2 + (lab.b-other.b)**2;
          if (d < min) { nearest=j; min=d; }
        }
        cache.set(key,nearest);
      }
      hist[nearest][q]++;
      if (q === 1 && votes && matrix) {
        const code = matrix[row]?.[col];
        if (code) {
          let slots = votes.get(code);
          if (!slots) { slots = new Map(); votes.set(code, slots); }
          slots.set(nearest, (slots.get(nearest) ?? 0) + 1);
        }
      }
    }
  }
  return hist;
}
