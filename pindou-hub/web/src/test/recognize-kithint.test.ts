import { describe, expect, it } from "vitest";
import { MARD_PALETTE } from "@engine/palette";
import { kitCodeSet, kitFromText } from "../lib/recognize/kitHint";
import { parseHeaderText } from "../lib/recognize/legend";
import { buildChipPalette } from "../lib/recognize/assistant";

describe("kit hint from header text", () => {
  it("reads Mard221 spellings", () => {
    expect(kitFromText("画像素 | Mard221")).toBe("mard-221");
    expect(kitFromText("MARD 221 色")).toBe("mard-221");
    expect(kitFromText("mard-265")).toBe("mard-265");
    expect(kitFromText("Mard22l")).toBe("mard-221"); // 1 读成 l
    expect(kitFromText("MardZ21")).toBeNull();
    expect(kitFromText("Mard 999")).toBeNull();
    expect(kitFromText("尺寸 46x51 · 18 色")).toBeNull();
  });
  it("parseHeaderText carries the kit without disturbing size / total", () => {
    const h = parseHeaderText("画像素 | Mard221");
    expect(h.kit).toBe("mard-221");
    expect(h.cols).toBeNull();
    expect(h.total).toBeNull();
    expect(h.colors).toBeNull();
    expect(parseHeaderText("尺寸:55x61 9色 1806颗").kit).toBeUndefined();
  });
  it("kitCodeSet: kit ids → code sets, 291 / unknown → unrestricted", () => {
    const s = kitCodeSet("mard-221")!;
    expect(s.size).toBe(221);
    expect(s.has("ZG6") || s.has("R25") || s.has("P21")).toBe(false);
    expect(s.has("H2")).toBe(true);
    expect(kitCodeSet("mard-291")).toBeNull();
    expect(kitCodeSet("nope")).toBeNull();
    expect(kitCodeSet(null)).toBeNull();
  });
});

describe("chip colour guess prefers the kit", () => {
  const rgbOf = (code: string) => MARD_PALETTE.find((c) => c.code === code)!.rgb;
  it("a ZG6-coloured chip is named inside the kit when a kit is given, and may be ZG6 without one", () => {
    const chip = { ...rgbOf("ZG6") };
    const free = buildChipPalette([chip], new Map([[chip, { code: null, count: 5 }]]));
    expect(free[0].code).toBe("ZG6");
    const kit = kitCodeSet("mard-221")!;
    const inKit = buildChipPalette([chip], new Map([[chip, { code: null, count: 5 }]]), kit);
    expect(kit.has(inKit[0].code)).toBe(true);
  });
  it("falls back to the whole palette when nothing in the kit is close", () => {
    const chip = { ...rgbOf("ZG6") };
    const tiny = new Set(["H2"]);
    const out = buildChipPalette([chip], new Map([[chip, { code: null, count: 5 }]]), tiny);
    expect(out[0].code).toBe("ZG6");
  });
});
