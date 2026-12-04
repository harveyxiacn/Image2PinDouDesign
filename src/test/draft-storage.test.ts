// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeMatrixRle, encodeMatrixRle, idbGet, idbSet, idbDelete, idbClear } from "../domain/draftStorage";
import {
  DRAFTS_IDB_KEY,
  DRAFTS_STORAGE_KEY,
  DraftPersister,
  deserializeStoredDrafts,
  persistDesignDrafts,
  serializeDraft,
  serializeDraftRle
} from "../domain/drafts";
import type { BeadDesign } from "../domain/types";

// ---- 最小内存版 IndexedDB 垫片（jsdom 没有 indexedDB）----
interface FakeOptions { failOpen?: boolean; failPut?: boolean; failGet?: boolean }

function createFakeIdb(options: FakeOptions = {}) {
  const data = new Map<string, unknown>();
  let stores = false;
  const later = (fn: () => void) => { setTimeout(fn, 0); };
  const factory = {
    open() {
      const request: Record<string, any> = { result: null, error: null };
      later(() => {
        if (options.failOpen) { request.error = new Error("open failed"); request.onerror?.(); return; }
        const db = {
          objectStoreNames: { contains: () => stores },
          createObjectStore: () => { stores = true; },
          close: () => undefined,
          transaction() {
            const tx: Record<string, any> = { error: null };
            tx.objectStore = () => {
              const op = (fn: () => unknown, fail: boolean) => {
                const req: Record<string, any> = { result: undefined };
                later(() => {
                  if (fail) { tx.error = new Error("tx failed"); tx.onabort?.(); return; }
                  req.result = fn();
                  tx.oncomplete?.();
                });
                return req;
              };
              return {
                get: (key: string) => op(() => structuredClone(data.get(key)), Boolean(options.failGet)),
                put: (value: unknown, key: string) => op(() => { data.set(key, structuredClone(value)); return key; }, Boolean(options.failPut)),
                delete: (key: string) => op(() => { data.delete(key); }, false),
                clear: () => op(() => { data.clear(); }, false)
              };
            };
            return tx;
          }
        };
        request.result = db;
        if (!stores) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    }
  } as unknown as IDBFactory;
  return { factory, data };
}

const VALID = new Set(["A1", "B2", "C3", "D4", "H7"]);

function randomMatrix(w: number, h: number, codes: string[], seed = 1) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  return Array.from({ length: h }, () => Array.from({ length: w }, () => {
    const r = Math.floor(rnd() * (codes.length + 1));
    return r === codes.length ? null : codes[r];
  }));
}

function makeDraft(id: string, matrix: (string | null)[][] = [["A1", null], ["B2", "B2"]]): BeadDesign {
  return {
    id, fileName: `草稿-${id}`, boardWidth: matrix[0].length, boardHeight: matrix.length, matrix,
    colorCounts: {}
  };
}

describe("matrix RLE", () => {
  it("round-trips a 208x208 random matrix exactly", () => {
    const m = randomMatrix(208, 208, ["A1", "B2", "C3", "D4"]);
    expect(decodeMatrixRle(encodeMatrixRle(m))).toEqual(m);
  });
  it("handles all-same, all-different, all-empty and zero-size", () => {
    const same = Array.from({ length: 208 }, () => Array<string | null>(208).fill("A1"));
    const encSame = encodeMatrixRle(same);
    expect(encSame.runs).toEqual([1, 208 * 208]);
    expect(decodeMatrixRle(encSame)).toEqual(same);

    const codes = Array.from({ length: 208 * 208 }, (_, i) => `K${i}`);
    const diff = Array.from({ length: 208 }, (_, y) => codes.slice(y * 208, (y + 1) * 208));
    const encDiff = encodeMatrixRle(diff);
    expect(encDiff.runs.length).toBe(208 * 208 * 2);
    expect(decodeMatrixRle(encDiff)).toEqual(diff);

    const empty = Array.from({ length: 10 }, () => Array<string | null>(7).fill(null));
    expect(decodeMatrixRle(encodeMatrixRle(empty))).toEqual(empty);
    expect(decodeMatrixRle(encodeMatrixRle([]))).toEqual([]);
  });
  it("rejects malformed encodings", () => {
    expect(() => decodeMatrixRle({ width: 2, height: 2, palette: ["A1"], runs: [1, 3] })).toThrow();
    expect(() => decodeMatrixRle({ width: 2, height: 2, palette: ["A1"], runs: [2, 4] })).toThrow();
    expect(() => decodeMatrixRle({ width: 2, height: 2, palette: ["A1"], runs: [1, 5] })).toThrow();
  });
});

describe("idb wrapper", () => {
  it("get/set/delete/clear against the fake", async () => {
    const { factory } = createFakeIdb();
    await idbSet("k", { a: 1 }, factory);
    expect(await idbGet("k", factory)).toEqual({ a: 1 });
    await idbDelete("k", factory);
    expect(await idbGet("k", factory)).toBeUndefined();
    await idbSet("x", 1, factory);
    await idbClear(factory);
    expect(await idbGet("x", factory)).toBeUndefined();
    await expect(idbGet("x", null)).rejects.toThrow();
  });
});

describe("DraftPersister", () => {
  beforeEach(() => { window.localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); });

  it("stored drafts are re-validated on load", async () => {
    const d = makeDraft("draft-1", [["A1", "ZZ"], [null, "B2"]]);
    const record = { version: 1, savedAt: 1, drafts: [serializeDraftRle(d), { bogus: true }] };
    const restored = deserializeStoredDrafts(record, VALID);
    expect(restored).toHaveLength(1);
    expect(restored[0].matrix).toEqual([["A1", null], [null, "B2"]]);
  });

  it("migrates localStorage drafts to IndexedDB, then removes the key", async () => {
    const { factory, data } = createFakeIdb();
    persistDesignDrafts([makeDraft("draft-a"), makeDraft("draft-b")]);
    expect(window.localStorage.getItem(DRAFTS_STORAGE_KEY)).not.toBeNull();
    const p = new DraftPersister({ factory });
    const loaded = await p.load(VALID);
    expect(loaded.map((d) => d.id)).toEqual(["draft-a", "draft-b"]);
    expect(window.localStorage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();
    expect(deserializeStoredDrafts(data.get(DRAFTS_IDB_KEY), VALID).map((d) => d.id)).toEqual(["draft-a", "draft-b"]);
    // 新会话只从 IDB 读
    const again = await new DraftPersister({ factory }).load(VALID);
    expect(again.map((d) => d.id)).toEqual(["draft-a", "draft-b"]);
  });

  it("keeps localStorage when the IndexedDB migration write fails", async () => {
    const { factory } = createFakeIdb({ failPut: true });
    persistDesignDrafts([makeDraft("draft-a")]);
    const loaded = await new DraftPersister({ factory }).load(VALID);
    expect(loaded.map((d) => d.id)).toEqual(["draft-a"]);
    expect(window.localStorage.getItem(DRAFTS_STORAGE_KEY)).not.toBeNull();
  });

  it("falls back to localStorage when IndexedDB cannot be opened or read, and never writes IDB", async () => {
    const { factory, data } = createFakeIdb({ failOpen: true });
    persistDesignDrafts([makeDraft("draft-a")]);
    const p = new DraftPersister({ factory });
    const loaded = await p.load(VALID);
    expect(loaded.map((d) => d.id)).toEqual(["draft-a"]);
    p.schedule([makeDraft("draft-a"), makeDraft("draft-z")]); // 同步写 localStorage
    expect(JSON.parse(window.localStorage.getItem(DRAFTS_STORAGE_KEY) ?? "[]")).toHaveLength(2);
    expect(data.size).toBe(0);
  });

  it("without IndexedDB behaves exactly like the old synchronous localStorage path", () => {
    const p = new DraftPersister({ factory: null });
    expect(p.available).toBe(false);
    expect(p.saveNow([makeDraft("draft-a")])).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(DRAFTS_STORAGE_KEY) ?? "[]")[0]).toEqual(serializeDraft(makeDraft("draft-a")));
    p.schedule([]);
    expect(window.localStorage.getItem(DRAFTS_STORAGE_KEY)).toBe("[]");
  });

  it("debounces writes ~500ms and flush writes immediately", async () => {
    const { factory, data } = createFakeIdb();
    const p = new DraftPersister({ factory });
    await p.load(VALID);
    vi.useFakeTimers();
    p.schedule([makeDraft("draft-1")]);
    p.schedule([makeDraft("draft-1"), makeDraft("draft-2")]);
    await vi.advanceTimersByTimeAsync(400);
    expect(data.size).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(deserializeStoredDrafts(data.get(DRAFTS_IDB_KEY), VALID)).toHaveLength(2);

    p.schedule([makeDraft("draft-3")]);
    p.flush();
    // flush 同步留一份 localStorage 兜底
    expect(JSON.parse(window.localStorage.getItem(DRAFTS_STORAGE_KEY) ?? "[]")[0].id).toBe("draft-3");
    await vi.advanceTimersByTimeAsync(50);
    expect(deserializeStoredDrafts(data.get(DRAFTS_IDB_KEY), VALID).map((d) => d.id)).toEqual(["draft-3"]);
    expect(window.localStorage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();
  });

  it("saveNow falls back to localStorage when the IDB write fails", async () => {
    const { factory } = createFakeIdb({ failPut: true });
    const p = new DraftPersister({ factory });
    await p.load(VALID);
    expect(await p.saveNow([makeDraft("draft-1")])).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(DRAFTS_STORAGE_KEY) ?? "[]")).toHaveLength(1);
  });

  it("merges a newer localStorage copy (crash safety net) with IDB contents", async () => {
    const { factory } = createFakeIdb();
    const first = new DraftPersister({ factory });
    await first.load(VALID);
    await first.saveNow([makeDraft("draft-1"), makeDraft("draft-2")]);
    persistDesignDrafts([makeDraft("draft-1", [["C3", "C3"], ["C3", "C3"]])]);
    const loaded = await new DraftPersister({ factory }).load(VALID);
    expect(loaded.map((d) => d.id)).toEqual(["draft-1", "draft-2"]);
    expect(loaded[0].matrix[0][0]).toBe("C3");
    expect(window.localStorage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();
  });

  it("reports localStorage vs IndexedDB size for six 208x208 drafts", () => {
    const palette = ["A1", "B2", "C3", "D4", "H7", "E5", "F6", "G7", "K1", "K2", "K3", "K4"];
    const drafts = Array.from({ length: 6 }, (_, n) => {
      // 12 色 8x8 色块 + 少量空白，模拟真实图纸
      const matrix = Array.from({ length: 208 }, (_, y) => Array.from({ length: 208 }, (_, x) => {
        const block = Math.floor(y / 8) * 31 + Math.floor(x / 8) * 17 + n;
        return block % 13 === 12 ? null : palette[block % 12];
      }));
      return makeDraft(`draft-${n}`, matrix);
    });
    const ls = JSON.stringify(drafts.map(serializeDraft)).length;
    const rle = JSON.stringify({ version: 1, drafts: drafts.map(serializeDraftRle) }).length;
    console.log(`DRAFT-SIZE localStorage=${ls} bytes, IndexedDB(RLE, JSON-equivalent)=${rle} bytes`);
    expect(rle).toBeLessThan(ls / 5);
  });
});
