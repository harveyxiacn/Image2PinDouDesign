// 本机草稿的 IndexedDB 存储层：版本化的小型 KV 封装（Promise API）+ 矩阵 RLE 编解码。
// 纯存储，不含业务校验；草稿的校验/规整仍由 drafts.ts 的 deserializeDraft 负责。

export const DRAFT_DB_NAME = "image2pindou-drafts";
export const DRAFT_DB_VERSION = 1;
export const DRAFT_STORE_NAME = "kv";

export type DraftMatrix = (string | null)[][];

export interface RleMatrix {
  width: number;
  height: number;
  // 色号表；runs 里的值为「表下标 + 1」，0 表示空格（null）。
  palette: string[];
  // 扁平 [值, 长度, 值, 长度, ...]，按行优先展开 width * height 格。
  runs: number[];
}

// 行优先把矩阵压成「连续相同色号」的段。缺失/非字符串格一律按 null 处理。
export function encodeMatrixRle(matrix: DraftMatrix, width?: number, height?: number): RleMatrix {
  const h = height ?? matrix.length;
  const w = width ?? (matrix[0]?.length ?? 0);
  const palette: string[] = [];
  const indexOf = new Map<string, number>();
  const runs: number[] = [];
  let last = -1;
  let length = 0;
  for (let y = 0; y < h; y += 1) {
    const row = matrix[y];
    for (let x = 0; x < w; x += 1) {
      const cell = row?.[x];
      let value = 0;
      if (typeof cell === "string") {
        let index = indexOf.get(cell);
        if (index === undefined) {
          palette.push(cell);
          index = palette.length;
          indexOf.set(cell, index);
        }
        value = index;
      }
      if (value === last) {
        length += 1;
      } else {
        if (length > 0) runs.push(last, length);
        last = value;
        length = 1;
      }
    }
  }
  if (length > 0) runs.push(last, length);
  return { width: w, height: h, palette, runs };
}

// 解码；数据结构不合法（来自存储，不可信）时抛错，由调用方决定如何处理。
export function decodeMatrixRle(encoded: RleMatrix): DraftMatrix {
  const { width, height, palette, runs } = encoded ?? ({} as RleMatrix);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0
    || width > 4096 || height > 4096 || !Array.isArray(palette) || !Array.isArray(runs) || runs.length % 2 !== 0) {
    throw new Error("Invalid RLE matrix");
  }
  const total = width * height;
  const flat: (string | null)[] = new Array(total);
  let pos = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const value = runs[i];
    const length = runs[i + 1];
    if (!Number.isInteger(value) || !Number.isInteger(length) || length < 1 || value < 0 || value > palette.length
      || pos + length > total) {
      throw new Error("Invalid RLE run");
    }
    const code = value === 0 ? null : palette[value - 1];
    if (value !== 0 && typeof code !== "string") throw new Error("Invalid RLE palette");
    flat.fill(code, pos, pos + length);
    pos += length;
  }
  if (pos !== total) throw new Error("RLE length mismatch");
  const matrix: DraftMatrix = [];
  for (let y = 0; y < height; y += 1) matrix.push(flat.slice(y * width, (y + 1) * width));
  return matrix;
}

// ---- IndexedDB 封装 ----

export function getIndexedDb(): IDBFactory | null {
  try {
    return typeof indexedDB !== "undefined" && indexedDB ? indexedDB : null;
  } catch {
    return null;
  }
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(DRAFT_DB_NAME, DRAFT_DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFT_STORE_NAME)) db.createObjectStore(DRAFT_STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

async function withStore<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | null
): Promise<T | undefined> {
  const db = await openDb(factory);
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(DRAFT_STORE_NAME, mode);
      const request = run(tx.objectStore(DRAFT_STORE_NAME));
      // 写操作以事务 complete 为准（数据已落盘），读操作同样等事务结束。
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

export function idbGet<T = unknown>(key: string, factory: IDBFactory | null = getIndexedDb()): Promise<T | undefined> {
  if (!factory) return Promise.reject(new Error("IndexedDB unavailable"));
  return withStore<T>(factory, "readonly", (store) => store.get(key) as IDBRequest<T>);
}

export async function idbSet(key: string, value: unknown, factory: IDBFactory | null = getIndexedDb()): Promise<void> {
  if (!factory) throw new Error("IndexedDB unavailable");
  await withStore(factory, "readwrite", (store) => store.put(value, key));
}

export async function idbDelete(key: string, factory: IDBFactory | null = getIndexedDb()): Promise<void> {
  if (!factory) throw new Error("IndexedDB unavailable");
  await withStore(factory, "readwrite", (store) => store.delete(key));
}

export async function idbClear(factory: IDBFactory | null = getIndexedDb()): Promise<void> {
  if (!factory) throw new Error("IndexedDB unavailable");
  await withStore(factory, "readwrite", (store) => store.clear());
}
