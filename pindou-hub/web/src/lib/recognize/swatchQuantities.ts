import type { PixelSource } from "./types";

/** A swatch position in source-image pixels. x is its horizontal centre and y its top edge. */
export type QuantitySwatch = { x: number; y: number; size: number; step: number };

export type SwatchQuantity = {
  index: number;
  value: number | null;
  /** Descending alternatives. A consumer must only apply value when confident is true. */
  alternatives: number[];
  confidence: number;
  confident: boolean;
};

/**
 * A compact typeface model built from a separate, already verified export.
 * It contains per-digit raster shapes only. It deliberately has no colour,
 * count, or source-image identity data.
 */
export type DigitPrototypes = Array<Float32Array | null>;

// These are deliberately generic 5 × 7 strokes. They corroborate the printed
// digit shapes but are not trained from any particular picture or colour code.
const DIGITS = [
  "01110 10001 10001 10001 10001 10001 01110",
  "00100 01100 00100 00100 00100 00100 01110",
  "01110 10001 00001 00010 00100 01000 11111",
  "01110 10001 00001 00110 00001 10001 01110",
  "10010 10010 10010 11111 00010 00010 00010",
  "11111 10000 10000 11110 00001 10001 01110",
  "01110 10001 10000 11110 10001 10001 01110",
  "11111 00001 00010 00010 00100 01000 01000",
  "01110 10001 10001 01110 10001 10001 01110",
  "01110 10001 10001 01111 00001 10001 01110"
].map((row) => [...row.replaceAll(" ", "")].map(Number));

type Ink = { values: Float32Array; width: number; height: number; left: number; top: number; right: number; bottom: number };

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 255;
}

/** Isolate only the quantity line. The wide crop absorbs sub-pixel ruler drift. */
function isolate(src: PixelSource, swatch: QuantitySwatch): Ink | null {
  const left = Math.max(0, Math.round(swatch.x - 0.48 * swatch.step));
  const right = Math.min(src.width, Math.round(swatch.x + 0.48 * swatch.step));
  const top = Math.max(0, Math.round(swatch.y + 1.07 * swatch.size));
  const bottom = Math.min(src.height, Math.round(swatch.y + 1.62 * swatch.size));
  const width = right - left, height = bottom - top;
  if (width < 6 || height < 5) return null;
  const luma: number[] = [];
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const p = (y * src.width + x) * 4;
    luma.push(0.299 * src.data[p] + 0.587 * src.data[p + 1] + 0.114 * src.data[p + 2]);
  }
  const paper = median(luma);
  const values = new Float32Array(width * height);
  let peak = 0;
  for (let i = 0; i < luma.length; i++) { values[i] = Math.max(0, paper - luma[i]); peak = Math.max(peak, values[i]); }
  if (peak < 35) return null;
  const cut = Math.max(18, peak * 0.32);
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (values[y * width + x] >= cut) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  if (x1 - x0 < 2 || y1 - y0 < 4) return null;
  return { values, width, height, left: x0, top: y0, right: x1, bottom: y1 };
}

function at(ink: Ink, x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sample = (xx: number, yy: number) => xx < 0 || yy < 0 || xx >= ink.width || yy >= ink.height ? 0 : ink.values[yy * ink.width + xx];
  return (sample(ix, iy) * (1 - fx) + sample(ix + 1, iy) * fx) * (1 - fy) +
    (sample(ix, iy + 1) * (1 - fx) + sample(ix + 1, iy + 1) * fx) * fy;
}

type Reading = { value: number; score: number };

function glyphPixels(ink: Ink, pos: number, count: number): Float32Array {
  const glyphW = ink.right - ink.left, glyphH = ink.bottom - ink.top;
  const advance = glyphW / count;
  const out = new Float32Array(35);
  let mean = 0;
  for (let gy = 0; gy < 7; gy++) for (let gx = 0; gx < 5; gx++) {
    const value = at(ink, ink.left + pos * advance + gx * Math.max(1, advance - .7) / 4,
      ink.top + gy * Math.max(1, glyphH - .45) / 6);
    out[gy * 5 + gx] = value;
    mean += value;
  }
  mean /= out.length;
  let length = 0;
  for (let i = 0; i < out.length; i++) { out[i] -= mean; length += out[i] * out[i]; }
  const scale = Math.sqrt(Math.max(1, length));
  for (let i = 0; i < out.length; i++) out[i] /= scale;
  return out;
}

function shapeScore(sample: Float32Array, digit: number, prototypes?: DigitPrototypes): number {
  const trained = prototypes?.[digit];
  if (trained) {
    let dot = 0;
    for (let i = 0; i < sample.length; i++) dot += sample[i] * trained[i];
    return dot;
  }
  const expected = DIGITS[digit];
  const mean = expected.reduce((sum, value) => sum + value, 0) / expected.length;
  let squared = 0, dot = 0;
  for (let i = 0; i < sample.length; i++) {
    const template = expected[i] - mean;
    squared += template * template;
    dot += sample[i] * template;
  }
  return dot / Math.sqrt(Math.max(1, squared));
}

/**
 * Learn just the printed digit typeface from independently verified quantities.
 * Callers should only pass a different source image from the one they score.
 */
export function buildDigitPrototypes(src: PixelSource, swatches: QuantitySwatch[], values: Array<number | null>): DigitPrototypes {
  const samples: Array<Float32Array[]> = Array.from({ length: 10 }, () => []);
  for (let index = 0; index < swatches.length; index++) {
    const value = values[index];
    const ink = value && value > 0 ? isolate(src, swatches[index]) : null;
    if (!ink) continue;
    const digits = String(value);
    for (let pos = 0; pos < digits.length; pos++) samples[Number(digits[pos])].push(glyphPixels(ink, pos, digits.length));
  }
  return samples.map((all) => {
    if (!all.length) return null;
    const prototype = new Float32Array(35);
    for (const sample of all) for (let i = 0; i < prototype.length; i++) prototype[i] += sample[i];
    let length = 0;
    for (let i = 0; i < prototype.length; i++) { prototype[i] /= all.length; length += prototype[i] * prototype[i]; }
    const scale = Math.sqrt(Math.max(1, length));
    for (let i = 0; i < prototype.length; i++) prototype[i] /= scale;
    return prototype;
  });
}

/**
 * Generic footer typeface, generated from the separately audited 00R export.
 * The checked-in data contains only ten normalized glyph rasters. Regenerate it
 * with `scripts/build-yugi-digit-font.mjs`; do not add per-image values here.
 */
export const DEFAULT_DIGIT_PROTOTYPES: DigitPrototypes = [
  [-.24538,.05964,.31459,.18083,-.2252,.04792,.0407,-.16275,.0828,.08041,.08134,.04043,.00706,.0862,.12882,.09666,.24359,-.09799,-.08972,.14267,.08231,.14784,-.24025,-.14311,.13562,-.25784,.03793,.31374,.21071,-.25985,-.24429,-.15969,-.0745,-.10447,-.25678],
  [-.17286,.04395,.05302,-.08904,-.12621,.04973,.24433,.15863,-.0385,-.08022,-.14159,.1274,.12898,-.04757,-.09215,-.17086,.10986,.1271,-.0435,-.11664,-.15868,.11857,.13238,-.03798,-.1165,.05489,.24652,.24894,.09145,.00789,-.10452,-.07194,-.07459,-.11484,-.14546],
  [-.16948,.21742,.33358,.14528,-.18941,-.02265,-.04713,-.08249,.06849,.06067,-.1965,-.15678,.12953,.14224,-.0631,-.18971,.0101,.1716,.046,-.20359,.09742,.03223,-.18404,-.2046,-.20398,.21841,.24086,.18988,.18355,-.00922,-.0975,-.04372,-.04718,-.04825,-.12794],
  [-.18677,.22052,.37483,.10078,-.19816,-.00575,-.0411,-.07983,.13725,.03833,-.19069,-.15557,.14621,.12927,-.04158,-.19925,-.15169,.15564,.13359,-.06292,.11233,-.08197,-.18571,.13526,.10013,-.06645,.21423,.25285,.14682,-.12563,-.20424,-.07225,-.02825,-.11098,-.20926],
  [.12792,.04956,-.15136,.00454,.00061,.18484,.0953,-.15025,.04215,.07268,.19313,.23818,.12914,.19119,.08496,.04266,.13847,.15845,.21906,.08539,-.19473,-.19648,-.14862,.04781,.08153,-.19958,-.19682,-.15526,.03069,.02327,-.20058,-.19943,-.18511,-.12752,-.1358],
  [-.21142,.13824,.34922,.3109,-.06476,-.1837,.22052,-.03945,-.06757,-.1644,-.17764,.23553,.21236,.07697,-.20339,-.18743,.10879,.27737,.17165,-.14926,.08273,-.02022,-.19057,.02394,-.02174,-.00865,.11609,.09936,.07635,-.10921,-.20779,-.11317,-.0616,-.10709,-.21097],
  [-.10095,.23053,.32,.10261,-.21211,.01893,-.04462,-.12213,-.05388,-.09376,.12521,.15591,.08363,-.05184,-.21685,.12687,.13635,.07025,.04208,-.05318,.04765,-.1176,-.21374,.06906,.09568,-.05877,.17507,.24954,.14292,-.17552,-.1933,-.07967,-.04841,-.13021,-.22575],
  [.06477,.3171,.34897,.36335,.10991,-.08182,-.06616,-.03549,.23726,.16012,-.15742,-.14107,-.01112,.12785,.00568,-.15393,-.13056,.11095,.06832,-.1403,-.11074,.0508,.10774,-.08334,-.14337,-.08541,.12004,.10911,-.15781,-.16215,-.14998,-.08826,-.08156,-.1617,-.15976],
  [-.00603,.29961,.29324,.09147,-.30024,.059,-.14141,-.14393,.01995,.0627,.07443,.16482,.17156,.14934,-.12973,.08666,.23087,.22636,.13234,-.15545,.10317,-.27781,-.27705,-.02993,.14409,.06347,.02884,.06214,.08237,-.08508,-.20571,-.1503,-.14588,-.20988,-.28802],
  [-.2236,.18827,.29197,.03262,-.22692,.12173,-.02439,-.1282,.09124,.02519,-.0253,.09935,.10106,.24168,.10096,-.2358,.02765,.09372,.25092,.09401,.06664,-.15399,-.23675,.09377,.0887,-.13061,.09722,.22184,.06545,-.16417,-.24397,-.11783,-.07456,-.16065,-.24724]
].map((glyph) => new Float32Array(glyph));

/**
 * Decode a number directly from the bitmap. It returns a value only where its
 * full shape and its runner-up agree enough to be safe. This is intentionally
 * conservative: it is evidence for a legend, never a way to fill a missing row.
 */
function decode(ink: Ink, prototypes?: DigitPrototypes): Reading[] {
  const glyphW = ink.right - ink.left, glyphH = ink.bottom - ink.top;
  const readings: Reading[] = [];
  for (let count = 1; count <= 4; count++) {
    const advance = glyphW / count;
    if (advance < glyphH * 0.26 || advance > glyphH * 1.16) continue;
    const perDigit: Array<Array<{ digit: number; score: number }>> = [];
    for (let pos = 0; pos < count; pos++) {
      const scores: Array<{ digit: number; score: number }> = [];
      const sample = glyphPixels(ink, pos, count);
      for (let digit = 0; digit < 10; digit++) scores.push({ digit, score: shapeScore(sample, digit, prototypes) - 0.016 * Math.abs(advance / glyphH - .67) });
      perDigit.push(scores.sort((a, b) => b.score - a.score));
    }
    // Keep two candidates at each position. This captures single ambiguous glyphs
    // while keeping the Cartesian search bounded (16 candidates per width).
    let paths: Reading[] = [{ value: 0, score: 0 }];
    for (const possibilities of perDigit) {
      paths = paths.flatMap((path) => possibilities.slice(0, 2).map(({ digit, score }) => ({ value: path.value * 10 + digit, score: path.score + score })))
        .filter((path) => !(String(path.value).length > 1 && String(path.value).startsWith("0")));
    }
    readings.push(...paths.map((path) => ({ ...path, score: path.score / count - 0.032 * Math.abs(glyphW / glyphH - count * .62) })));
  }
  const best = new Map<number, number>();
  for (const reading of readings) best.set(reading.value, Math.max(best.get(reading.value) ?? -Infinity, reading.score));
  return [...best].map(([value, score]) => ({ value, score })).sort((a, b) => b.score - a.score).slice(0, 5);
}

export function readSwatchQuantities(src: PixelSource, swatches: QuantitySwatch[], prototypes: DigitPrototypes | undefined = DEFAULT_DIGIT_PROTOTYPES): SwatchQuantity[] {
  return swatches.map((swatch, index) => {
    const ink = isolate(src, swatch);
    if (!ink) return { index, value: null, alternatives: [], confidence: 0, confident: false };
    const candidates = decode(ink, prototypes);
    const best = candidates[0];
    if (!best) return { index, value: null, alternatives: [], confidence: 0, confident: false };
    const next = candidates[1]?.score ?? -1;
    const confidence = Math.max(0, Math.min(1, 0.5 + 0.38 * best.score + 0.85 * (best.score - next)));
    // The shape quality and margin rule avoids changing a usage value solely from
    // one blurry digit. Callers can still inspect alternatives when it is false.
    const confident = confidence >= .74 && best.score >= .43 && best.value > 0;
    return { index, value: confident ? best.value : null, alternatives: candidates.map((candidate) => candidate.value), confidence, confident };
  });
}

export const swatchQuantityTest = { isolate, decode, glyphPixels };
