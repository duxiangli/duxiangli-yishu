/**
 * 移动端只读离线镜像（书架 / 卷章目录 / 章节正文）。
 *
 * - 仅移动壳启用；按 hubOrigin 隔离，IndexedDB 库 yanfield-read-cache，不改后端 schema；
 * - 联网拉取成功时自动写入；断网或网络错误时由 apiGet 回退读取，并广播「离线缓存」标识；
 * - 与 offline-drafts 的写队列互不干扰：这里只存服务端返回的只读快照。
 */
import { getActiveHubConnection, hubOrigin, isMobileShell } from "./hub-connection";
import { setCacheFallback } from "./draft-status";

export type ReadCacheKind = "novels" | "tree" | "chapter";

interface ReadCacheEntry {
  key: string;
  hubOrigin: string;
  kind: ReadCacheKind;
  id: string;
  payload: unknown;
  cachedAt: number;
}

interface ReadCacheStorage {
  get(key: string): Promise<ReadCacheEntry | null>;
  put(entry: ReadCacheEntry): Promise<void>;
}

function createMemoryReadCache(): ReadCacheStorage {
  const map = new Map<string, ReadCacheEntry>();
  return {
    async get(key) { return map.get(key) ?? null; },
    async put(entry) { map.set(entry.key, entry); },
  };
}

function createIndexedDbReadCache(): ReadCacheStorage | null {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb) return null;
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const request = idb.open("yanfield-read-cache", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("entries")) db.createObjectStore("entries", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB 打开失败"));
    });
  const withStore = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction("entries", mode);
        const request = run(tx.objectStore("entries"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB 操作失败"));
      });
    } finally {
      db.close();
    }
  };
  return {
    async get(key) {
      const value = await withStore<ReadCacheEntry | undefined>("readonly", (store) => store.get(key));
      return value ?? null;
    },
    async put(entry) {
      await withStore("readwrite", (store) => store.put(entry));
    },
  };
}

let storage: ReadCacheStorage | null = null;
function readCacheStorage(): ReadCacheStorage {
  if (!storage) storage = createIndexedDbReadCache() ?? createMemoryReadCache();
  return storage;
}

function cacheKey(origin: string, kind: ReadCacheKind, id: string): string {
  return `${origin}|${kind}|${id}`;
}

/** 只缓存三类只读 GET；其余请求一律不入库。 */
export function classifyReadCacheUrl(url: string): { kind: ReadCacheKind; id: string } | null {
  const path = url.split("?")[0];
  if (path === "/api/novels") return { kind: "novels", id: "list" };
  const tree = /^\/api\/novels\/([^/]+)\/tree$/.exec(path);
  if (tree) return { kind: "tree", id: decodeURIComponent(tree[1]) };
  const chapter = /^\/api\/chapters\/([^/]+)$/.exec(path);
  if (chapter) return { kind: "chapter", id: decodeURIComponent(chapter[1]) };
  return null;
}

/** 与 draft-runtime.isNetworkError 同语义；此处独立实现避免 api ↔ runtime 循环依赖。 */
export function isNetworkFailure(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (error instanceof TypeError) return true;
  return error instanceof Error && /network|fetch failed|failed to fetch/i.test(error.message);
}

export async function cacheReadResponse(kind: ReadCacheKind, id: string, payload: unknown): Promise<void> {
  if (!isMobileShell()) return;
  const connection = getActiveHubConnection();
  if (!connection) return;
  const origin = hubOrigin(connection.hubUrl);
  try {
    await readCacheStorage().put({ key: cacheKey(origin, kind, id), hubOrigin: origin, kind, id, payload, cachedAt: Date.now() });
  } catch {
    /* 缓存写失败不影响在线链路 */
  }
}

export async function readCachedResponse<T>(kind: ReadCacheKind, id: string): Promise<T | null> {
  if (!isMobileShell()) return null;
  const connection = getActiveHubConnection();
  if (!connection) return null;
  try {
    const entry = await readCacheStorage().get(cacheKey(hubOrigin(connection.hubUrl), kind, id));
    return entry ? (entry.payload as T) : null;
  } catch {
    return null;
  }
}

export function noteCacheFallback(): void {
  setCacheFallback(true);
}

export function noteLiveFetch(): void {
  setCacheFallback(false);
}
