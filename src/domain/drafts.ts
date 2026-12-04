import { countMatrixColors } from "./conversion";
import { sanitizeBoardPins } from "./boards";
import { decodeMatrixRle, encodeMatrixRle, getIndexedDb, idbGet, idbSet, type RleMatrix } from "./draftStorage";
import type { BeadDesign, ConversionSettings } from "./types";

export const DRAFTS_STORAGE_KEY = "image2pindou:design-drafts:v1";
export const MAX_LOCAL_DRAFTS = 6;

// 把 localStorage 里的一条草稿原始值校验/规整为 BeadDesign。
// 校验规则与 App.tsx 原有实现逐字节一致：boardWidth/Height 必须为 1..208 的整数，
// matrix 逐格只保留 validCodes 中的色号（其余置 null），colorCounts 一律重算。
export function deserializeDraft(
  raw: unknown,
  index: number,
  validCodes: ReadonlySet<string>
): BeadDesign | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<BeadDesign>;
  const width = Number(value.boardWidth);
  const height = Number(value.boardHeight);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 208 || height > 208) {
    return null;
  }
  const rawMatrix = Array.isArray(value.matrix) ? value.matrix : [];
  const matrix = Array.from({ length: height }, (_, y) => {
    const rawRow = Array.isArray(rawMatrix[y]) ? rawMatrix[y] : [];
    return Array.from({ length: width }, (_, x) => {
      const code = rawRow[x];
      return typeof code === "string" && validCodes.has(code) ? code : null;
    });
  });
  return {
    id: typeof value.id === "string" && value.id.startsWith("draft-") ? value.id : `draft-restored-${index}-${Date.now()}`,
    fileName: typeof value.fileName === "string" ? value.fileName : `本机草稿 ${index + 1}`,
    boardWidth: width,
    boardHeight: height,
    matrix,
    colorCounts: countMatrixColors(matrix),
    settings: sanitizeDraftSettings(value.settings)
  };
}

// settings 来自 localStorage / 导入文件，不可信：只规整会影响渲染循环的数值字段。
function sanitizeDraftSettings(raw: unknown): ConversionSettings | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const settings = raw as ConversionSettings;
  if (!("boardTilePins" in settings)) return settings;
  const pins = Number(settings.boardTilePins);
  const safe = sanitizeBoardPins(Number.isFinite(pins) ? pins : undefined);
  return safe === settings.boardTilePins ? settings : { ...settings, boardTilePins: safe };
}

// 草稿的可 JSON 序列化表示：只保留反序列化所需的字段，colorCounts 在读取时重算。
export function serializeDraft(design: BeadDesign): unknown {
  return {
    id: design.id,
    fileName: design.fileName,
    boardWidth: design.boardWidth,
    boardHeight: design.boardHeight,
    matrix: design.matrix,
    settings: design.settings
  };
}

export function loadDesignDrafts(validCodes: ReadonlySet<string>): BeadDesign[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DRAFTS_STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_LOCAL_DRAFTS).map((candidate, index) =>
      deserializeDraft(candidate, index, validCodes)
    ).filter((draft): draft is BeadDesign => Boolean(draft));
  } catch {
    return [];
  }
}

// 返回是否真正写入成功；隐私模式或存储空间不足时不阻断编辑，但调用方应提示草稿未保存。
export function persistDesignDrafts(drafts: BeadDesign[]): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(
      DRAFTS_STORAGE_KEY,
      JSON.stringify(drafts.slice(0, MAX_LOCAL_DRAFTS).map(serializeDraft))
    );
    return true;
  } catch {
    return false;
  }
}

// ---- IndexedDB 持久化层（localStorage 保留为兼容 / 回退路径）----

export const DRAFTS_IDB_KEY = "drafts";
export const DRAFTS_SAVE_DEBOUNCE_MS = 500;

interface StoredDraftRecord {
  version: 1;
  savedAt: number;
  drafts: Array<{
    id: string;
    fileName: string;
    boardWidth: number;
    boardHeight: number;
    matrix: RleMatrix;
    settings?: ConversionSettings;
  }>;
}

export function serializeDraftRle(design: BeadDesign): StoredDraftRecord["drafts"][number] {
  return {
    id: design.id,
    fileName: design.fileName,
    boardWidth: design.boardWidth,
    boardHeight: design.boardHeight,
    matrix: encodeMatrixRle(design.matrix, design.boardWidth, design.boardHeight),
    settings: design.settings
  };
}

// 存储里取出的记录不可信：逐条解压，再走与 localStorage 相同的 deserializeDraft 校验。
export function deserializeStoredDrafts(record: unknown, validCodes: ReadonlySet<string>): BeadDesign[] {
  if (!record || typeof record !== "object") return [];
  const list = (record as Partial<StoredDraftRecord>).drafts;
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_LOCAL_DRAFTS).map((item, index) => {
    try {
      if (!item || typeof item !== "object") return null;
      return deserializeDraft({ ...item, matrix: decodeMatrixRle(item.matrix) }, index, validCodes);
    } catch {
      return null;
    }
  }).filter((draft): draft is BeadDesign => Boolean(draft));
}

export interface DraftPersisterOptions {
  // 测试注入；默认取全局 indexedDB。传 null 表示不可用。
  factory?: IDBFactory | null;
  debounceMs?: number;
}

// 草稿持久化控制器。
// - IndexedDB 不可用（隐私模式 / jsdom）：schedule/saveNow 同步写 localStorage，与旧行为完全一致。
// - IndexedDB 可用：schedule 防抖后写 IDB（写入串行化）；IDB 写失败时回退写 localStorage；
//   仅当 IDB 写成功后才移除 localStorage 里的旧数据。
// - 启动读取 IDB 失败时，本会话不碰 IDB（避免用不完整数据覆盖），全部写 localStorage。
export class DraftPersister {
  readonly available: boolean;
  private readonly factory: IDBFactory | null;
  private readonly debounceMs: number;
  private idbWritable: boolean;
  private pending: BeadDesign[] | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private ready: Promise<unknown> = Promise.resolve();

  constructor(options: DraftPersisterOptions = {}) {
    this.factory = options.factory === undefined ? getIndexedDb() : options.factory;
    this.debounceMs = options.debounceMs ?? DRAFTS_SAVE_DEBOUNCE_MS;
    this.available = this.factory !== null && typeof window !== "undefined";
    this.idbWritable = this.available;
  }

  // 启动加载：合并 localStorage（较新，优先）与 IDB 的草稿；有 localStorage 数据时迁移进 IDB。
  load(validCodes: ReadonlySet<string>): Promise<BeadDesign[]> {
    const run = async (): Promise<BeadDesign[]> => {
      const legacy = loadDesignDrafts(validCodes);
      if (!this.available) return legacy;
      let stored: BeadDesign[];
      try {
        stored = deserializeStoredDrafts(await idbGet(DRAFTS_IDB_KEY, this.factory), validCodes);
      } catch {
        // 读失败：不覆盖 IDB，继续用 localStorage（可能为空）。
        this.idbWritable = false;
        return legacy;
      }
      const legacyIds = new Set(legacy.map((draft) => draft.id));
      const merged = [...legacy, ...stored.filter((draft) => !legacyIds.has(draft.id))].slice(0, MAX_LOCAL_DRAFTS);
      if (legacy.length > 0) {
        // 迁移：writeIdb 仅在 IDB 写成功后才删除 localStorage；失败则原数据保持不动。
        await this.writeIdb(merged);
      }
      return merged;
    };
    const promise = run();
    this.ready = promise.catch(() => undefined);
    return promise;
  }

  // 防抖保存（编辑频繁时用）。
  schedule(drafts: BeadDesign[]): void {
    if (!this.idbWritable) {
      persistDesignDrafts(drafts);
      return;
    }
    this.pending = drafts;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.startPendingWrite();
    }, this.debounceMs);
  }

  // 立即保存（用户显式保存/导入）。无 IDB 时同步返回 boolean。
  saveNow(drafts: BeadDesign[]): boolean | Promise<boolean> {
    if (!this.idbWritable) return persistDesignDrafts(drafts);
    this.cancelTimer();
    this.pending = null;
    return this.enqueue(drafts);
  }

  // 页面隐藏/关闭时冲刷未写入的编辑。异步 IDB 事务在页面卸载时不保证完成，
  // 所以同时同步写一份 localStorage 兜底（失败无害）；下次启动会合并并迁回 IDB。
  flush(): void {
    if (this.timer === null && this.pending === null) return;
    this.cancelTimer();
    const drafts = this.pending;
    this.pending = null;
    if (!drafts) return;
    persistDesignDrafts(drafts);
    void this.enqueue(drafts, false);
  }

  private cancelTimer() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private startPendingWrite() {
    const drafts = this.pending;
    this.pending = null;
    if (drafts) void this.enqueue(drafts);
  }

  private enqueue(drafts: BeadDesign[], fallback = true): Promise<boolean> {
    const result = this.queue.then(() => this.ready).then(() => this.writeIdb(drafts, fallback));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async writeIdb(drafts: BeadDesign[], fallback = true): Promise<boolean> {
    const limited = drafts.slice(0, MAX_LOCAL_DRAFTS);
    try {
      const record: StoredDraftRecord = { version: 1, savedAt: Date.now(), drafts: limited.map(serializeDraftRle) };
      await idbSet(DRAFTS_IDB_KEY, record, this.factory);
    } catch {
      // IDB 写失败：回退到 localStorage，旧数据不删除。
      return fallback ? persistDesignDrafts(limited) : false;
    }
    try {
      window.localStorage.removeItem(DRAFTS_STORAGE_KEY);
    } catch {
      // 移除失败无碍：下次启动会合并后再迁移。
    }
    return true;
  }
}
