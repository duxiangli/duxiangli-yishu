/**
 * 弱网 / 离线本地草稿箱（纯逻辑 + 可注入存储）。
 *
 * - 按 (hubOrigin, bookId, chapterId) 分桶，记录拉取时的云端时间戳 baseUpdatedAt；
 * - 恢复联网后先比对云端 updatedAt：一致才静默回写；不一致走 M3 diff3 三方裁决：
 *   有基线正文且非同段双改 → 自动合并回写；同段双改/无基线 → 冲突卡片，绝不静默覆盖；
 * - 运行时走 IndexedDB（createIndexedDbDraftStorage），单测注入 createMemoryDraftStorage。
 */
import { mergeChapter, type ChapterVersion, type MergeConflict } from "@/lib/sync/merge";

export interface OfflineDraft {
  key: string;
  hubOrigin: string;
  bookId: string;
  chapterId: string;
  title: string;
  content: string;
  /** 拉取这份草稿时云端章节的 updatedAt；冲突判定只看它。 */
  baseUpdatedAt: string;
  /** M3：拉取时的云端正文/标题/结构字段快照，diff3 的 merge base（旧草稿可缺省）。 */
  baseContent?: string;
  baseTitle?: string;
  baseFields?: { summary?: string; notes?: string; status?: string; orderIndex?: number; volumeId?: string | null };
  localSavedAt: number;
}

export interface DraftStorage {
  get(key: string): Promise<OfflineDraft | null>;
  put(draft: OfflineDraft): Promise<void>;
  remove(key: string): Promise<void>;
  list(): Promise<OfflineDraft[]>;
}

export interface ServerChapter {
  updatedAt: string;
  title?: string;
  content?: string;
  summary?: string;
  notes?: string;
  status?: string;
  orderIndex?: number;
  volumeId?: string | null;
}

export interface DraftSyncDeps {
  /** 拉云端章节当前状态；章节不存在时返回 null。 */
  fetchServerChapter: (chapterId: string) => Promise<ServerChapter | null>;
  /** 回写草稿；expectedUpdatedAt 用于服务端乐观锁。 */
  pushDraft: (draft: OfflineDraft, expectedUpdatedAt: string) => Promise<{ updatedAt: string }>;
}

export type DraftSyncOutcome =
  | { status: "pushed"; draft: OfflineDraft; serverUpdatedAt: string; merged?: boolean }
  | { status: "conflict"; draft: OfflineDraft; serverUpdatedAt: string; server: ServerChapter; mergePreview?: string; mergeConflicts?: MergeConflict[] }
  | { status: "failed"; draft: OfflineDraft; message: string };

export type ConflictStrategy = "overwrite" | "discard" | "copy" | "merge";

export type ConflictResolution =
  | { status: "pushed"; text: string }
  | { status: "discarded"; text: string }
  | { status: "copied"; text: string }
  | { status: "merged"; text: string };

export function draftKey(hubOrigin: string, bookId: string, chapterId: string): string {
  return `${hubOrigin}|${bookId}|${chapterId}`;
}

/** 内存存储：单测与降级兜底都用它。 */
export function createMemoryDraftStorage(): DraftStorage {
  const map = new Map<string, OfflineDraft>();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async put(draft) {
      map.set(draft.key, { ...draft });
    },
    async remove(key) {
      map.delete(key);
    },
    async list() {
      return [...map.values()].map((item) => ({ ...item }));
    },
  };
}

/** IndexedDB 存储；环境不支持时返回 null，由调用方降级到内存存储。 */
export function createIndexedDbDraftStorage(dbName = "yanfield-offline-drafts"): DraftStorage | null {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb) return null;
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const request = idb.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("drafts")) db.createObjectStore("drafts", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB 打开失败"));
    });
  const withStore = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction("drafts", mode);
        const request = run(tx.objectStore("drafts"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB 操作失败"));
      });
    } finally {
      db.close();
    }
  };
  return {
    async get(key) {
      const value = await withStore<OfflineDraft | undefined>("readonly", (store) => store.get(key));
      return value ?? null;
    },
    async put(draft) {
      await withStore("readwrite", (store) => store.put(draft));
    },
    async remove(key) {
      await withStore("readwrite", (store) => store.delete(key));
    },
    async list() {
      const value = await withStore<OfflineDraft[]>("readonly", (store) => store.getAll());
      return value ?? [];
    },
  };
}

export interface SaveDraftInput {
  hubOrigin: string;
  bookId: string;
  chapterId: string;
  title: string;
  content: string;
  baseUpdatedAt: string;
  baseContent?: string;
  baseTitle?: string;
  baseFields?: OfflineDraft["baseFields"];
  now?: number;
}

/** 实时双写：把当前未同步内容落到本地草稿。 */
export async function saveOfflineDraft(storage: DraftStorage, input: SaveDraftInput): Promise<OfflineDraft> {
  const draft: OfflineDraft = {
    key: draftKey(input.hubOrigin, input.bookId, input.chapterId),
    hubOrigin: input.hubOrigin,
    bookId: input.bookId,
    chapterId: input.chapterId,
    title: input.title,
    content: input.content,
    baseUpdatedAt: input.baseUpdatedAt,
    ...(input.baseContent !== undefined ? { baseContent: input.baseContent } : {}),
    ...(input.baseTitle !== undefined ? { baseTitle: input.baseTitle } : {}),
    ...(input.baseFields ? { baseFields: input.baseFields } : {}),
    localSavedAt: input.now ?? Date.now(),
  };
  await storage.put(draft);
  return draft;
}

export async function listPendingDrafts(storage: DraftStorage, hubOrigin?: string): Promise<OfflineDraft[]> {
  const all = await storage.list();
  const scoped = hubOrigin ? all.filter((item) => item.hubOrigin === hubOrigin) : all;
  return scoped.sort((a, b) => a.localSavedAt - b.localSavedAt);
}

/**
 * 恢复联网后的同步：云端未改（updatedAt === baseUpdatedAt）才静默回写并清草稿；
 * 云端已改一律返回 conflict，绝不静默覆盖。
 */
export async function syncOfflineDraft(
  storage: DraftStorage,
  draft: OfflineDraft,
  deps: DraftSyncDeps,
): Promise<DraftSyncOutcome> {
  let server: ServerChapter | null;
  try {
    server = await deps.fetchServerChapter(draft.chapterId);
  } catch (error) {
    return { status: "failed", draft, message: error instanceof Error ? error.message : String(error) };
  }
  if (!server) return { status: "failed", draft, message: "云端找不到这一章" };
  if (server.updatedAt !== draft.baseUpdatedAt) {
    // M3：有基线正文 → diff3 三方裁决；非同段双改自动合并回写，同段双改冲突保双端。
    if (draft.baseContent !== undefined) {
      const bf = draft.baseFields ?? {};
      const baseVer: ChapterVersion = {
        content: draft.baseContent,
        title: draft.baseTitle ?? draft.title,
        summary: bf.summary ?? "",
        notes: bf.notes ?? "",
        status: bf.status ?? "draft",
        orderIndex: bf.orderIndex ?? 0,
        volumeId: bf.volumeId ?? null,
      };
      const localVer: ChapterVersion = { ...baseVer, content: draft.content, title: draft.title };
      const remoteVer: ChapterVersion = {
        content: server.content ?? "",
        title: server.title ?? draft.title,
        summary: server.summary ?? baseVer.summary,
        notes: server.notes ?? baseVer.notes,
        status: server.status ?? baseVer.status,
        orderIndex: server.orderIndex ?? baseVer.orderIndex,
        volumeId: server.volumeId ?? baseVer.volumeId,
      };
      const merged = mergeChapter(baseVer, localVer, remoteVer);
      if (merged.clean) {
        const mergedDraft: OfflineDraft = { ...draft, title: merged.fields.title, content: merged.content };
        try {
          const pushed = await deps.pushDraft(mergedDraft, server.updatedAt);
          await storage.remove(draft.key);
          return { status: "pushed", draft: mergedDraft, serverUpdatedAt: pushed.updatedAt, merged: true };
        } catch (error) {
          return { status: "failed", draft, message: error instanceof Error ? error.message : String(error) };
        }
      }
      return { status: "conflict", draft, serverUpdatedAt: server.updatedAt, server, mergePreview: merged.content, mergeConflicts: merged.conflicts };
    }
    return { status: "conflict", draft, serverUpdatedAt: server.updatedAt, server };
  }
  try {
    const pushed = await deps.pushDraft(draft, server.updatedAt);
    await storage.remove(draft.key);
    return { status: "pushed", draft, serverUpdatedAt: pushed.updatedAt };
  } catch (error) {
    return { status: "failed", draft, message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 冲突卡片的三种明确选择：
 * - overwrite：以手机草稿覆盖云端（用云端最新 updatedAt 做乐观锁）；
 * - discard：放弃草稿，改用云端版（清本地草稿）；
 * - copy：只把手机草稿文本交出去复制，草稿原样保留。
 */
export async function resolveDraftConflict(
  storage: DraftStorage,
  draft: OfflineDraft,
  strategy: ConflictStrategy,
  deps: DraftSyncDeps,
  mergePreview?: string,
): Promise<ConflictResolution> {
  if (strategy === "copy") return { status: "copied", text: draft.content };
  if (strategy === "merge") {
    if (mergePreview === undefined) throw new Error("没有可用的合并预览");
    const server = await deps.fetchServerChapter(draft.chapterId);
    if (!server) throw new Error("云端找不到这一章，无法合并");
    const mergedDraft: OfflineDraft = { ...draft, content: mergePreview };
    await deps.pushDraft(mergedDraft, server.updatedAt);
    await storage.remove(draft.key);
    return { status: "merged", text: mergePreview };
  }
  const server = await deps.fetchServerChapter(draft.chapterId);
  if (strategy === "discard") {
    await storage.remove(draft.key);
    return { status: "discarded", text: server?.content ?? "" };
  }
  if (!server) throw new Error("云端找不到这一章，无法覆盖");
  await deps.pushDraft(draft, server.updatedAt);
  await storage.remove(draft.key);
  return { status: "pushed", text: draft.content };
}
