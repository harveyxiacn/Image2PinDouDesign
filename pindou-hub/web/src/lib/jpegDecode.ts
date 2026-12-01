// 识别用 JPEG 解码：与识别引擎调参、Node 评测（scripts/eval-recognition.mjs）同一个解码器 jpeg-js。
// 原因：浏览器自带解码器（createImageBitmap → getImageData）与 jpeg-js 的像素平均差约 1 级、边缘可达 27~52 级，
// 引擎里的阈值（格线范围、图例色块、OCR）会因此翻转，识别结果在浏览器里明显变差。
// 只用于识别路径；显示给用户的图片仍由浏览器解码。jpeg-js 动态 import，只在识别 JPEG 时才下载。
import type { PixelSource } from "@engine/types";

/** 超过这个像素数就退回浏览器解码器（jpeg-js 默认 100MP / 512MB） */
export const JPEG_MAX_MP = 64;
export const JPEG_MAX_MEMORY_MB = 640;

export type JpegInfo = { width: number; height: number; components: number; progressive: boolean; orientation: number };

/** 看文件头魔数 FF D8 FF，不看文件名 */
export function isJpegBytes(b: ArrayLike<number>): boolean {
  return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function exifOrientation(b: Uint8Array, start: number, end: number): number {
  // start 指向 "Exif\0\0" 之后的 TIFF 头
  if (end - start < 14) return 1;
  const le = b[start] === 0x49 && b[start + 1] === 0x49;
  if (!le && !(b[start] === 0x4d && b[start + 1] === 0x4d)) return 1;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  const ifd = start + u32(start + 4);
  if (ifd + 2 > end) return 1;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > end) break;
    if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
  }
  return 1;
}

/** 扫描 JPEG 段：尺寸、分量数、是否渐进、EXIF 方向。解析不了返回 null。 */
export function inspectJpeg(b: Uint8Array): JpegInfo | null {
  if (!isJpegBytes(b)) return null;
  let o = 2;
  let orientation = 1;
  let sof: { width: number; height: number; components: number; progressive: boolean } | null = null;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) { o++; continue; }
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
    if (m === 0xd9) break;
    const len = (b[o + 2] << 8) | b[o + 3];
    if (len < 2) return null;
    const body = o + 4;
    if (m === 0xe1 && b[body] === 0x45 && b[body + 1] === 0x78 && b[body + 2] === 0x69 && b[body + 3] === 0x66 && b[body + 4] === 0 && b[body + 5] === 0) {
      orientation = exifOrientation(b, body + 6, Math.min(b.length, o + 2 + len));
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      sof = { height: (b[body + 1] << 8) | b[body + 2], width: (b[body + 3] << 8) | b[body + 4], components: b[body + 5], progressive: m === 0xc2 || m === 0xc6 || m === 0xca || m === 0xce };
    }
    if (m === 0xda) break; // 扫描数据开始，头部信息已齐
    o += 2 + len;
  }
  return sof ? { ...sof, orientation } : null;
}

/** 是否交给 jpeg-js：方向非 1（浏览器会转正）、非 1/3 分量（CMYK 等）、超大、非标准的一律回退浏览器解码器 */
export function shouldUseJpegJs(info: JpegInfo | null): boolean {
  if (!info) return false;
  if (info.orientation !== 1) return false;
  if (info.components !== 1 && info.components !== 3) return false;
  if (info.width < 1 || info.height < 1) return false;
  return info.width * info.height <= JPEG_MAX_MP * 1e6;
}

export type JpegDecodeFn = (data: Uint8Array, opts: { useTArray: true; formatAsRGBA: true; maxMemoryUsageInMB: number; maxResolutionInMP: number }) => { width: number; height: number; data: Uint8Array };

/** 纯函数：用给定的 jpeg-js decode 解码；不适合或解码出错返回 null（由调用方回退到浏览器解码器）。 */
export function decodeJpegBytes(bytes: Uint8Array, decode: JpegDecodeFn): PixelSource | null {
  if (!shouldUseJpegJs(inspectJpeg(bytes))) return null;
  try {
    const j = decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: JPEG_MAX_MEMORY_MB, maxResolutionInMP: JPEG_MAX_MP });
    if (!j || !(j.width > 0) || !(j.height > 0) || j.data.length < j.width * j.height * 4) return null;
    return { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.width * j.height * 4) };
  } catch {
    return null;
  }
}

/** 面积平均缩小（与 scripts/eval-recognition.mjs 的 downscaleArea 同一算法），长边 ≤ maxSide 时原样返回。 */
export function downscaleArea(src: PixelSource, maxSide: number): PixelSource {
  const k = Math.max(src.width, src.height) / maxSide;
  if (k <= 1) return src;
  const w = Math.round(src.width / k), h = Math.round(src.height / k);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ya = y * k, yb = (y + 1) * k;
    for (let x = 0; x < w; x += 1) {
      const xa = x * k, xb = (x + 1) * k;
      let r = 0, g = 0, bl = 0, wt = 0;
      for (let sy = Math.floor(ya); sy < Math.min(src.height, Math.ceil(yb)); sy += 1) {
        const wy = Math.min(sy + 1, yb) - Math.max(sy, ya);
        for (let sx = Math.floor(xa); sx < Math.min(src.width, Math.ceil(xb)); sx += 1) {
          const wx = Math.min(sx + 1, xb) - Math.max(sx, xa);
          const i = (sy * src.width + sx) * 4;
          const ww = wx * wy;
          r += src.data[i] * ww; g += src.data[i + 1] * ww; bl += src.data[i + 2] * ww; wt += ww;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / wt; out[o + 1] = g / wt; out[o + 2] = bl / wt; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

// 只缓存最近一张：识别面板先后以 2400 / 5000 两个上限取同一张图，避免解码两次
let last: { blob: Blob; p: Promise<PixelSource | null> } | null = null;

/** 浏览器里解码 JPEG 为 RGBA（全尺寸）。不是 JPEG / 不适合 / 失败返回 null。 */
export function decodeJpegPixels(blob: Blob): Promise<PixelSource | null> {
  if (last && last.blob === blob) return last.p;
  const p = (async () => {
    try {
      const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
      if (!isJpegBytes(head)) return null;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!shouldUseJpegJs(inspectJpeg(bytes))) return null;
      await new Promise<void>((r) => setTimeout(r, 0)); // 先让界面刷新（解码在主线程，一张 1080×1606 约百毫秒级）
      const mod = (await import("jpeg-js")) as unknown as { decode?: JpegDecodeFn; default?: { decode: JpegDecodeFn } };
      const decode = (mod.decode ?? mod.default?.decode) as JpegDecodeFn | undefined;
      return decode ? decodeJpegBytes(bytes, decode) : null;
    } catch {
      return null;
    }
  })();
  last = { blob, p };
  void p.then((r) => { if (!r && last?.blob === blob) last = null; });
  return p;
}
