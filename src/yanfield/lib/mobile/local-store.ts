/**
 * 移动壳 local 态主存储：IndexedDB 库 yanfield-local（可注入内存实现供单测）。
 *
 * - 与只读镜像 yanfield-read-cache、草稿箱 yanfield-offline-drafts 互不干扰；
 * - 密钥仅存 profileKeys store（本地设备内），公共状态一律掩码 hasApiKey；
 * - snapshot/restore 供「重启持久化」单测与未来导出迁移使用；不改后端 schema。
 */
export const LOCAL_STORE_NAMES = [
  "novels",
  "volumes",
  "chapters",
  "settings",
  "providers",
  "profiles",
  "profileKeys",
  "idmap",
  "outlines",
  "blueprints",
] as const;
export type LocalStoreName = (typeof LOCAL_STORE_NAMES)[number];

export interface LocalStore {
  get<T>(store: LocalStoreName, key: string): Promise<T | null>;
  put<T>(store: LocalStoreName, key: string, value: T): Promise<void>;
  delete(store: LocalStoreName, key: string): Promise<void>;
  list<T>(store: LocalStoreName): Promise<T[]>;
  snapshot(): Promise<Partial<Record<LocalStoreName, Array<{ key: string; value: unknown }>>>>;
  restore(data: Partial<Record<LocalStoreName, Array<{ key: string; value: unknown }>>>): Promise<void>;
  /**
   * 原子读改写：同一键的读与写必须在不可分割的临界区内完成。
   * 内存实现同步完成；IndexedDB 实现在同一个 readwrite 事务内 get → updater → put，
   * 避免与其它设置写回交错导致丢失更新。updater 必须同步且不抛异步错误。
   */
  update<T>(store: LocalStoreName, key: string, updater: (current: T | null) => T): Promise<T>;
}

export function createMemoryLocalStore(): LocalStore {
  const maps = new Map<LocalStoreName, Map<string, unknown>>();
  const map = (s: LocalStoreName) => {
    let m = maps.get(s);
    if (!m) { m = new Map(); maps.set(s, m); }
    return m;
  };
  return {
    async get(s, k) { return (map(s).get(k) as never) ?? null; },
    async put(s, k, v) { map(s).set(k, v); },
    async delete(s, k) { map(s).delete(k); },
    async list(s) { return [...map(s).values()] as never[]; },
    async snapshot() {
      const out: Partial<Record<LocalStoreName, Array<{ key: string; value: unknown }>>> = {};
      for (const s of LOCAL_STORE_NAMES) out[s] = [...map(s).entries()].map(([key, value]) => ({ key, value }));
      return out;
    },
    async restore(data) {
      for (const s of LOCAL_STORE_NAMES) {
        map(s).clear();
        for (const entry of data[s] ?? []) map(s).set(entry.key, entry.value);
      }
    },
    async update(s, k, updater) {
      const current = (map(s).get(k) as never) ?? null;
      const next = updater(current);
      map(s).set(k, next as never);
      return next;
    },
  };
}

export function createIndexedDbLocalStore(dbName = "yanfield-local"): LocalStore | null {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb) return null;
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const request = idb.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of LOCAL_STORE_NAMES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB 打开失败"));
    });
  const withStore = async <T>(s: LocalStoreName, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(s, mode);
        const request = run(tx.objectStore(s));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB 操作失败"));
      });
    } finally {
      db.close();
    }
  };
  return {
    async get<T>(s: LocalStoreName, k: string): Promise<T | null> {
      const v = await withStore<unknown>(s, "readonly", (st) => st.get(k));
      return (v ?? null) as T | null;
    },
    async put(s, k, v) { await withStore(s, "readwrite", (st) => st.put(v, k)); },
    async update<T>(s: LocalStoreName, k: string, updater: (current: T | null) => T): Promise<T> {
      const db = await open();
      try {
        return await new Promise<T>((resolve, reject) => {
          const tx = db.transaction(s, "readwrite");
          const objectStore = tx.objectStore(s);
          const request = objectStore.get(k);
          let next: T | undefined;
          let failure: unknown = null;
          request.onsuccess = () => {
            try {
              next = updater((request.result ?? null) as T | null);
              objectStore.put(next, k);
            } catch (error) {
              failure = error;
              try { tx.abort(); } catch { /* 事务可能已结束 */ }
              reject(error);
            }
          };
          request.onerror = () => reject(request.error ?? new Error("IndexedDB 读取失败"));
          tx.oncomplete = () => resolve(next as T);
          tx.onerror = () => reject(failure ?? tx.error ?? new Error("IndexedDB 写回失败"));
          tx.onabort = () => reject(failure ?? tx.error ?? new Error("IndexedDB 写回已中止"));
        });
      } finally {
        db.close();
      }
    },
    async delete(s, k) { await withStore(s, "readwrite", (st) => st.delete(k)); },
    async list(s) { return (await withStore<unknown[]>(s, "readonly", (st) => st.getAll())) as never[]; },
    async snapshot() {
      const out: Partial<Record<LocalStoreName, Array<{ key: string; value: unknown }>>> = {};
      for (const s of LOCAL_STORE_NAMES) {
        const db = await open();
        try {
          const entries = await new Promise<Array<{ key: string; value: unknown }>>((resolve, reject) => {
            const tx = db.transaction(s, "readonly");
            const store = tx.objectStore(s);
            const keysReq = store.getAllKeys();
            const valsReq = store.getAll();
            tx.oncomplete = () => {
              const keys = keysReq.result as string[];
              const vals = valsReq.result as unknown[];
              resolve(keys.map((key, i) => ({ key, value: vals[i] })));
            };
            tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 快照失败"));
          });
          out[s] = entries;
        } finally {
          db.close();
        }
      }
      return out;
    },
    async restore(data) {
      for (const s of LOCAL_STORE_NAMES) {
        await withStore(s, "readwrite", (st) => st.clear());
        for (const entry of data[s] ?? []) await withStore(s, "readwrite", (st) => st.put(entry.value, entry.key));
      }
    },
  };
}

let singleton: LocalStore | null = null;
export function getLocalStore(): LocalStore {
  if (!singleton) singleton = createIndexedDbLocalStore() ?? createMemoryLocalStore();
  return singleton;
}
/** 单测注入内存存储；传 null 恢复默认单例逻辑。 */
export function setLocalStoreForTest(store: LocalStore | null): void {
  singleton = store;
}
