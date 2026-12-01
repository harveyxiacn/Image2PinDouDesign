import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { decodeJpegBytes, downscaleArea, inspectJpeg, isJpegBytes, shouldUseJpegJs, type JpegDecodeFn } from "../lib/jpegDecode";

const jpeg = createRequire(import.meta.url)("jpeg-js") as { encode: (i: { width: number; height: number; data: Uint8Array }, q: number) => { data: Uint8Array }; decode: JpegDecodeFn };

function makeJpeg(w = 37, h = 23): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    data[i] = (x * 7) % 256; data[i + 1] = (y * 11) % 256; data[i + 2] = (x * y) % 256; data[i + 3] = 255;
  }
  return new Uint8Array(jpeg.encode({ width: w, height: h, data }, 90).data);
}

/** 在 SOI 之后插入一个带 Orientation 的 EXIF APP1 段 */
function withOrientation(src: Uint8Array, orientation: number, littleEndian: boolean): Uint8Array {
  const t: number[] = littleEndian ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0] : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8];
  const u16 = (v: number) => (littleEndian ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const entry = [...u16(0x0112), ...u16(3), ...(littleEndian ? [1, 0, 0, 0] : [0, 0, 0, 1]), ...u16(orientation), 0, 0];
  const tiff = [...t, ...u16(1), ...entry, 0, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = body.length + 2;
  const seg = [0xff, 0xe1, len >> 8, len & 255, ...body];
  const out = new Uint8Array(src.length + seg.length);
  out.set(src.subarray(0, 2), 0); out.set(seg, 2); out.set(src.subarray(2), 2 + seg.length);
  return out;
}

describe("jpegDecode：识别用 JPEG 解码", () => {
  it("像素与直接用 jpeg-js 解码完全一致", () => {
    const bytes = makeJpeg();
    const direct = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true } as never);
    const px = decodeJpegBytes(bytes, jpeg.decode)!;
    expect(px).not.toBeNull();
    expect([px.width, px.height]).toEqual([37, 23]);
    expect(px.data.length).toBe(direct.data.length);
    expect(Buffer.from(px.data.buffer, px.data.byteOffset, px.data.length).equals(Buffer.from(direct.data))).toBe(true);
  });

  it("按魔数判断 JPEG，不看扩展名", () => {
    expect(isJpegBytes(makeJpeg())).toBe(true);
    expect(isJpegBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false); // PNG
    expect(isJpegBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]))).toBe(false); // WebP
    expect(isJpegBytes(new Uint8Array([0xff, 0xd8]))).toBe(false); // 太短
    expect(decodeJpegBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), jpeg.decode)).toBeNull();
  });

  it("读出尺寸与分量数", () => {
    const info = inspectJpeg(makeJpeg(40, 30))!;
    expect(info).toMatchObject({ width: 40, height: 30, components: 3, progressive: false, orientation: 1 });
  });

  it("EXIF 方向非 1 时回退浏览器解码器（它会转正），方向为 1 仍用 jpeg-js", () => {
    const base = makeJpeg();
    for (const le of [true, false]) {
      expect(inspectJpeg(withOrientation(base, 6, le))!.orientation).toBe(6);
      expect(decodeJpegBytes(withOrientation(base, 6, le), jpeg.decode)).toBeNull();
      expect(decodeJpegBytes(withOrientation(base, 3, le), jpeg.decode)).toBeNull();
      expect(decodeJpegBytes(withOrientation(base, 1, le), jpeg.decode)).not.toBeNull();
    }
  });

  it("不适合的 JPEG（4 分量 / 超大）回退", () => {
    expect(shouldUseJpegJs({ width: 10, height: 10, components: 4, progressive: false, orientation: 1 })).toBe(false);
    expect(shouldUseJpegJs({ width: 9000, height: 9000, components: 3, progressive: false, orientation: 1 })).toBe(false);
    expect(shouldUseJpegJs({ width: 4000, height: 6000, components: 3, progressive: true, orientation: 1 })).toBe(true);
    expect(shouldUseJpegJs(null)).toBe(false);
  });

  it("jpeg-js 抛错或返回异常数据时返回 null（调用方回退浏览器解码器）", () => {
    const bytes = makeJpeg();
    expect(decodeJpegBytes(bytes, () => { throw new Error("boom"); })).toBeNull();
    expect(decodeJpegBytes(bytes, () => ({ width: 10, height: 10, data: new Uint8Array(4) }))).toBeNull();
    expect(decodeJpegBytes(bytes.subarray(0, 30), jpeg.decode)).toBeNull(); // 截断
  });

  it("downscaleArea：长边不超限原样返回，超限按比例缩小", () => {
    const px = decodeJpegBytes(makeJpeg(100, 50), jpeg.decode)!;
    expect(downscaleArea(px, 100)).toBe(px);
    const s = downscaleArea(px, 40);
    expect([s.width, s.height]).toEqual([40, 20]);
  });
});
