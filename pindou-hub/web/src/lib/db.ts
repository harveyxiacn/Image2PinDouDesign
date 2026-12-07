// 本地优先存储：所有数据先写进本机 IndexedDB（浏览器 / Android WebView 都支持），
// 再由 sync.ts 与局域网 Hub 合并。界面通过 useData() 订阅内存快照。
import { useSyncExternalStore } from "react";
import {
  DEFAULT_PREFS,
  type CollectionName,
  type DeviceSettings,
  type ImageMeta,
  type Pattern,
  type RecordOf,
  type SharedPrefs,
  type Txn,
  uid
} from "./model";
import { isBuildState, mergeBuild, sameBuild, type BuildState } from "./build";
import { bumpStamp } from "./syncPlan";
import { reconcilePrefsRecord } from "./prefsMerge";

const DB_NAME = "pindou-hub";
const DB_VERSION = 1;
const COLLECTIONS: CollectionName[] = ["patterns", "txns", "images", "prefs"];

export type Snapshot = {
  ready: boolean;
  patterns: Pattern[];
  txns: Txn[];
  images: ImageMeta[];
  prefs: SharedPrefs;
  device: DeviceSettings;
  outbox: number;
};

type OutboxEntry = { key: string; collection: CollectionName; id: string; updatedAt: number };

/** 同步相关的本机元数据（不进 DeviceSettings，避免动数据模型）：Hub 数据库标识、与 Hub 的时钟偏差。 */
export type SyncMeta = { epoch: string; skew: number };
let syncMeta: SyncMeta = { epoch: "", skew: 0 };
export function getSyncMeta(): SyncMeta {
  return syncMeta;
}
export async function saveSyncMeta(patch: Partial<SyncMeta>): Promise<void> {
  const next = { ...syncMeta, ...patch };
  if (next.epoch === syncMeta.epoch && next.skew === syncMeta.skew) return;
  syncMeta = next;
  const db = await openDb();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put(next, "sync");
  await done(tx);
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of COLLECTIONS) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开本地数据库"));
  });
  return dbPromise;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("事务中止"));
  });
}

/** Run related writes and reads in the same transaction. Resolve only after commit. */
async function committedWrite<T>(db: IDBDatabase, stores: string[], work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const tx = db.transaction(stores, "readwrite");
  const committed = done(tx);
  try {
    const [, result] = await Promise.all([committed, work(tx)]);
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted by IndexedDB. */ }
    throw error;
  }
}

// ---------- in-memory snapshot + subscription ----------
function defaultDevice(): DeviceSettings {
  return {
    deviceId: uid("d"),
    deviceName: guessDeviceName(),
    hubUrl: "",
    token: "",
    cursor: 0,
    lastSyncAt: 0,
    autoSync: true
  };
}

function guessDeviceName(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/Android/i.test(ua)) return "Android 手机";
  if (/iPhone|iPad/i.test(ua)) return "iPhone / iPad";
  if (/Windows/i.test(ua)) return "Windows 电脑";
  if (/Mac/i.test(ua)) return "Mac";
  return "此设备";
}

let snapshot: Snapshot = {
  ready: false,
  patterns: [],
  txns: [],
  images: [],
  prefs: DEFAULT_PREFS,
  device: defaultDevice(),
  outbox: 0
};
const listeners = new Set<() => void>();

function emit(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

export function getSnapshot(): Snapshot {
  return snapshot;
}

export function useData(): Snapshot {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot,
    getSnapshot
  );
}

function sortPatterns(list: Pattern[]): Pattern[] {
  return list.filter((p) => !p.deleted).sort((a, b) => b.updatedAt - a.updatedAt);
}
function sortTxns(list: Txn[]): Txn[] {
  return list.filter((t) => !t.deleted).sort((a, b) => b.at - a.at);
}
function sortImages(list: ImageMeta[]): ImageMeta[] {
  return list.filter((i) => !i.deleted).sort((a, b) => b.createdAt - a.createdAt);
}

// 带墓碑的完整记录（同步与合并要用），界面快照里只放未删除的。
const raw: { [C in CollectionName]: Map<string, RecordOf<C>> } = {
  patterns: new Map(),
  txns: new Map(),
  images: new Map(),
  prefs: new Map()
};

function publish(collections: CollectionName[]) {
  const next: Partial<Snapshot> = {};
  if (collections.includes("patterns")) next.patterns = sortPatterns([...raw.patterns.values()]);
  if (collections.includes("txns")) next.txns = sortTxns([...raw.txns.values()]);
  if (collections.includes("images")) next.images = sortImages([...raw.images.values()]);
  if (collections.includes("prefs")) {
    const prefs = raw.prefs.get("shared");
    next.prefs = prefs && !prefs.deleted ? { ...DEFAULT_PREFS, ...prefs } : DEFAULT_PREFS;
  }
  emit(next);
}

export async function initDb(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([...COLLECTIONS, "meta", "outbox"], "readonly");
  const results = await Promise.all(COLLECTIONS.map((name) => promisify(tx.objectStore(name).getAll())));
  const device = (await promisify(tx.objectStore("meta").get("device"))) as DeviceSettings | undefined;
  const outbox = await promisify(tx.objectStore("outbox").count());
  const storedSync = (await promisify(tx.objectStore("meta").get("sync"))) as Partial<SyncMeta> | undefined;
  if (storedSync) syncMeta = { epoch: typeof storedSync.epoch === "string" ? storedSync.epoch : "", skew: Number.isFinite(storedSync.skew) ? Number(storedSync.skew) : 0 };
  COLLECTIONS.forEach((name, index) => {
    const map = raw[name] as Map<string, unknown>;
    map.clear();
    for (const record of results[index] as Array<{ id: string }>) map.set(record.id, record);
  });
  const resolvedDevice = { ...defaultDevice(), ...(device ?? {}) };
  if (!device) await saveDevice(resolvedDevice);
  publish(COLLECTIONS);
  emit({ ready: true, device: resolvedDevice, outbox });
}

export async function saveDevice(patch: Partial<DeviceSettings>): Promise<DeviceSettings> {
  const next = { ...snapshot.device, ...patch };
  const db = await openDb();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put(next, "device");
  await done(tx);
  emit({ device: next });
  return next;
}

/** 本地写入：保存记录并登记到发件箱，等待同步。 */
export async function putRecords<C extends CollectionName>(collection: C, records: Array<RecordOf<C>>): Promise<void> {
  if (!records.length) return;
  const db = await openDb();
  const { saved, outbox } = await committedWrite(db, [collection, "outbox"], async tx => {
    const store = tx.objectStore(collection);
    const queue = tx.objectStore("outbox");
    const saved: RecordOf<C>[] = [];
    const now = Date.now();
    for (const incoming of records) {
      const existing: RecordOf<C> | undefined = await promisify(store.get(incoming.id));
      const unchanged = existing && existing.updatedAt === incoming.updatedAt && JSON.stringify(existing) === JSON.stringify(incoming);
      const record = unchanged ? incoming : { ...incoming, updatedAt: bumpStamp(incoming.updatedAt, existing?.updatedAt, syncMeta.skew, now) };
      store.put(record);
      const entry: OutboxEntry = { key: `${collection}/${record.id}`, collection, id: record.id, updatedAt: record.updatedAt };
      queue.put(entry);
      saved.push(record);
    }
    return { saved, outbox: await promisify(queue.count()) };
  });
  const map = raw[collection] as Map<string, RecordOf<C>>;
  for (const record of saved) map.set(record.id, record);
  publish([collection]);
  emit({ outbox });
  notifyLocalChange();
}

export async function softDelete(collection: CollectionName, ids: string[]): Promise<void> {
  const now = Date.now();
  const records = ids
    .map((id) => (raw[collection] as Map<string, { id: string; updatedAt: number }>).get(id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    // 时间戳由 putRecords 统一校正并保证大于旧版本
    .map((r) => ({ ...r, deleted: true, updatedAt: now }));
  await putRecords(collection, records as never);
}

/** 合并来自 Hub 的记录：只接受比本地新的版本；不进发件箱。 */
export async function mergeRemote(changes: Array<{ collection: CollectionName; id: string; data: unknown; updatedAt: number; deleted: boolean }>): Promise<number> {
  if (!changes.length) return 0;
  const db = await openDb();
  const touched = new Set<CollectionName>();
  const accepted: Array<{ collection: CollectionName; record: { id: string; updatedAt: number } }> = [];
  const pendingBuild = new Map<string, BuildState>();
  const pendingPrefs = new Map<string, object[]>();
  await committedWrite(db, [...COLLECTIONS], async tx => {
    for (const change of changes) {
      if (!COLLECTIONS.includes(change.collection)) continue;
      const store = tx.objectStore(change.collection);
      const local: { updatedAt: number } | undefined = await promisify(store.get(change.id));
      // 拼装进度合并钩子：本地和远端都有 pattern.build 时先记下两边的并集（只增不减，清空重来除外），
      // 其余字段仍按后写者胜；循环结束后，若胜出一方的进度比并集少，就当作一次本地修改重新写入，让对方也收到。
      if (change.collection === "patterns" && !change.deleted) {
        const lb = (local as Pattern | undefined)?.build;
        const rb = (change.data as { build?: unknown } | null)?.build;
        if (local && !(local as Pattern).deleted && isBuildState(lb) && isBuildState(rb)) {
          pendingBuild.set(change.id, mergeBuild(pendingBuild.get(change.id) ?? lb, rb) as BuildState);
        }
      }
      // 偏好合并钩子：偏好整条记录仍按后写者胜，但 prefs.orders（每张订单后写者胜 + 收货记录并集）和
      // prefs.sellers（每个卖家后写者胜 + 删除墓碑）按各自的规则合并；这里只记下两边的来源，决定见 prefsMerge.ts。
      if (change.collection === "prefs" && !change.deleted && local && !(local as { deleted?: boolean }).deleted) {
        const list = pendingPrefs.get(change.id) ?? [local as object];
        if (change.data && typeof change.data === "object") list.push(change.data as object);
        pendingPrefs.set(change.id, list);
      }
      if (local && local.updatedAt >= change.updatedAt) continue;
      const record = { ...(change.data as object), id: change.id, updatedAt: change.updatedAt, deleted: change.deleted || undefined };
      store.put(record);
      accepted.push({ collection: change.collection, record });
      touched.add(change.collection);
    }
  });
  for (const { collection, record } of accepted) {
    (raw[collection] as Map<string, { updatedAt: number }>).set(record.id, record);
  }
  publish([...touched]);
  const rewrite: Pattern[] = [];
  for (const [id, pending] of pendingBuild) {
    const cur = (raw.patterns as Map<string, Pattern>).get(id);
    if (!cur || cur.deleted) continue;
    const m = mergeBuild(isBuildState(cur.build) ? cur.build : undefined, pending);
    if (m && !sameBuild(m, cur.build)) rewrite.push({ ...cur, build: m });
  }
  if (rewrite.length) await putRecords("patterns", rewrite);
  // 偏好：胜出的那条记录若缺少另一边的订单 / 卖家，就当作一次本机修改写回（putRecords 会给它更新的时间戳并进发件箱），让对方也收到
  const prefsRewrite: Array<{ id: string; updatedAt: number }> = [];
  for (const [id, sources] of pendingPrefs) {
    const cur = (raw.prefs as unknown as Map<string, { id: string; updatedAt: number; deleted?: boolean }>).get(id);
    if (!cur || cur.deleted) continue;
    const next = reconcilePrefsRecord(cur as typeof cur & { orders?: unknown; sellers?: unknown; sellersDeleted?: unknown }, sources, Date.now());
    if (next) prefsRewrite.push(next);
  }
  if (prefsRewrite.length) await putRecords("prefs", prefsRewrite as never);
  return accepted.length;
}

export async function readOutbox(): Promise<Array<{ collection: CollectionName; id: string; data: unknown; updatedAt: number; deleted: boolean }>> {
  const db = await openDb();
  const tx = db.transaction([...COLLECTIONS, "outbox"], "readonly");
  const entries: OutboxEntry[] = await promisify(tx.objectStore("outbox").getAll());
  const changes = await Promise.all(entries.map(async entry => {
    const record: { id: string; updatedAt: number; deleted?: boolean } | undefined =
      await promisify(tx.objectStore(entry.collection).get(entry.id));
    if (!record) return null;
    const { deleted, ...data } = record;
    return { collection: entry.collection, id: entry.id, data, updatedAt: record.updatedAt, deleted: Boolean(deleted) };
  }));
  return changes.filter(change => change !== null);
}

/** Hub 数据库被恢复/替换后：把本机所有记录（含墓碑）重新放进发件箱。只是重新上传，Hub 仍按“后写者胜”决定取舍，不删除任何记录。 */
export async function requeueAll(): Promise<number> {
  const db = await openDb();
  const { n, outbox } = await committedWrite(db, [...COLLECTIONS, "outbox"], async tx => {
    const store = tx.objectStore("outbox");
    let n = 0;
    for (const collection of COLLECTIONS) {
      const records: Array<{ id: string; updatedAt: number }> = await promisify(tx.objectStore(collection).getAll());
      for (const record of records) {
        const entry: OutboxEntry = { key: `${collection}/${record.id}`, collection, id: record.id, updatedAt: record.updatedAt };
        store.put(entry);
        n++;
      }
    }
    return { n, outbox: await promisify(store.count()) };
  });
  emit({ outbox });
  return n;
}

/** 同步成功后清掉已送达的发件箱项（期间又被修改过的保留到下一轮）。 */
export async function ackOutbox(sent: Array<{ collection: CollectionName; id: string; updatedAt: number }>): Promise<void> {
  const db = await openDb();
  const outbox = await committedWrite(db, ["outbox"], async tx => {
    const store = tx.objectStore("outbox");
    for (const item of sent) {
      const key = `${item.collection}/${item.id}`;
      const queued: OutboxEntry | undefined = await promisify(store.get(key));
      if (queued?.updatedAt === item.updatedAt) store.delete(key);
    }
    return promisify(store.count());
  });
  emit({ outbox });
}

// ---------- blobs (images) ----------
export async function putBlob(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("blobs", "readwrite");
  tx.objectStore("blobs").put(blob, id);
  await done(tx);
  blobUrlCache.delete(id);
  for (const listener of blobListeners) listener(id);
}

export async function getBlob(id: string): Promise<Blob | undefined> {
  const db = await openDb();
  const tx = db.transaction("blobs", "readonly");
  return (await promisify(tx.objectStore("blobs").get(id))) as Blob | undefined;
}

export async function listBlobIds(): Promise<string[]> {
  const db = await openDb();
  const tx = db.transaction("blobs", "readonly");
  return (await promisify(tx.objectStore("blobs").getAllKeys())) as string[];
}

const blobUrlCache = new Map<string, string>();
const blobListeners = new Set<(id: string) => void>();
export function onBlobAdded(listener: (id: string) => void): () => void {
  blobListeners.add(listener);
  return () => blobListeners.delete(listener);
}

/** 某张图片的缩略图 blob id（= 缩略图内容的 SHA-256）；老记录没有。 */
export function thumbIdOf(id: string): string | undefined {
  const img = raw.images.get(id);
  return img && !img.deleted ? img.thumbId : undefined;
}

export async function blobUrl(id: string, variant: "original" | "thumb" = "original"): Promise<string | null> {
  const key = variant === "thumb" ? thumbIdOf(id) : id;
  if (!key) return null;
  const cached = blobUrlCache.get(key);
  if (cached) return cached;
  const blob = await getBlob(key);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  blobUrlCache.set(key, url);
  return url;
}

// ---------- local-change hook for auto sync ----------
let localChangeHandler: (() => void) | null = null;
export function setLocalChangeHandler(handler: (() => void) | null) {
  localChangeHandler = handler;
}
function notifyLocalChange() {
  localChangeHandler?.();
}

/** 整机备份：导出全部记录（含图片元数据，不含图片本体）。 */
export function exportRecords() {
  return COLLECTIONS.flatMap((collection) =>
    [...(raw[collection] as Map<string, { id: string; updatedAt: number; deleted?: boolean }>).values()]
      .map((record) => ({ collection, id: record.id, data: record, updatedAt: record.updatedAt, deleted: Boolean(record.deleted) })));
}
