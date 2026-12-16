"use client";

import * as React from "react";
import * as api from "@/lib/client/api";
import type { Chapter, ChapterStatus } from "@/lib/types";
import * as recovery from "./draft-recovery";
import { createSaveQueue } from "./save-queue";
import type { ChapterPatch, SaveState } from "./types";

/** 当前章节的本地草稿，是编辑器的唯一事实来源。 */
export interface ChapterDraft {
  wordCount: number;
  status: ChapterStatus;
  summary: string;
  content: string;
  title: string;
  expectedUpdatedAt?: string | null;
  chapterId: string;
}

interface ChapterDraftHookOptions {
  /** 当前打开章节；null 表示未打开任何章节 */
  chapter: Chapter | null;
  /** 浏览器临时草稿不可用时的提示 */
  onRecoveryError?: (message: string) => void;
  /** 保存失败提示 */
  onError?: (message: string) => void;
  /** 实际落库的 PATCH 请求 */
  onPersist(
    chapterId: string,
    patch: ChapterPatch,
    expectedUpdatedAt: string | null,
    baseline: ChapterDraft | null,
  ): Promise<Chapter>;
  /** 是否启用自动保存 */
  autoSave?: boolean;
  /** 停止输入后延迟多久自动保存（毫秒，默认 1200） */
  delayMs?: number;
}

export interface ChapterDraftApi {
  recoveryDraft: ChapterDraft | null;
  hasConflict: boolean;
  draft: ChapterDraft | null;
  saveState: SaveState;
  lastSavedAt: string | null;
  /** 是否存在尚未落库的改动（离开页面提示用） */
  hasUnsaved: boolean;
  hasUnsavedNow: () => boolean;
  getSavedRevision: (chapterId: string) => string | null;
  restoreRecovery: () => void;
  discardRecovery: (chapterId: string) => void;
  setTitle: (title: string) => void;
  setContent: (html: string, wordCount: number) => void;
  setSummary: (summary: string) => void;
  setStatus: (status: ChapterStatus) => void;
  /** 立即保存（Ctrl/Cmd+S、切章前、离开页面时） */
  flush: () => Promise<void>;
  /** 取消待执行的自动保存 */
  cancel: () => void;
  adoptSaved: (chapter: Chapter) => void;
}

const RECOVERY_COPY = {
  stashFailed: "无法保存浏览器临时草稿，请留在写作台并复制正文后重试保存。",
  cleanupFailed: "章节已保存，但无法清理浏览器临时草稿。",
  restoreBlocked: "请先恢复或丢弃当前章节的临时草稿。",
  readFailed: "无法读取浏览器临时草稿，请确认浏览器存储可用。",
  discardFailed: "无法移除浏览器临时草稿，请检查浏览器存储后重试。",
} as const;

function snapshotOf(chapter: Chapter): ChapterDraft {
  return {
    wordCount: chapter.wordCount,
    status: chapter.status,
    summary: chapter.summary,
    content: chapter.content,
    title: chapter.title,
    expectedUpdatedAt: chapter.updatedAt,
    chapterId: chapter.id,
  };
}

function payloadOf(draft: ChapterDraft): ChapterPatch {
  return {
    status: draft.status,
    wordCount: draft.wordCount,
    summary: draft.summary,
    content: draft.content,
    title: draft.title,
  };
}

function holdsChapter(slot: ChapterDraft | null, chapterId: string): boolean {
  return slot !== null && slot.chapterId === chapterId;
}

function runStorage(
  task: (store: Storage) => void,
  onProblem: (message: string, cause: unknown) => void,
  message: string,
): void {
  try {
    task(window.sessionStorage);
  } catch (cause) {
    onProblem(message, cause);
  }
}

/**
 * 章节草稿与自动保存：
 * - 输入停止 delayMs 后自动 PATCH；
 * - 保存过程中继续输入不会丢，待保存标记会在成功后触发下一轮；
 * - 切章 / 卸载时冲刷未保存内容，必要时把草稿暂存到浏览器存储并在下次打开时恢复。
 */
export function useChapterDraft(options: ChapterDraftHookOptions): ChapterDraftApi {
  const {
    chapter,
    onRecoveryError,
    onError,
    onPersist,
    autoSave = true,
    delayMs = 1200,
  } = options;

  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [lastSavedAt, setLastSavedAt] = React.useState<string | null>(null);
  const [recoveryDraft, setRecoveryDraft] = React.useState<ChapterDraft | null>(null);
  const [hasConflict, setHasConflict] = React.useState(false);
  const [unsavedFlag, setUnsavedFlag] = React.useState(false);
  const [draft, setDraft] = React.useState<ChapterDraft | null>(null);

  const liveDraft = React.useRef<ChapterDraft | null>(null);
  const savedBase = React.useRef<ChapterDraft | null>(null);
  const pendingWrite = React.useRef(false);
  const dirtyLocal = React.useRef(false);
  const stashedRecovery = React.useRef<ChapterDraft | null>(null);
  const conflictError = React.useRef<api.ApiError | null>(null);
  const timerId = React.useRef<number | null>(null);
  const latestChapter = React.useRef<Chapter | null>(chapter);

  const persistById = React.useRef(onPersist);
  const failureSink = React.useRef(onError);
  const recoveryFailureSink = React.useRef(onRecoveryError);
  React.useEffect(() => {
    persistById.current = onPersist;
    failureSink.current = onError;
    recoveryFailureSink.current = onRecoveryError;
    latestChapter.current = chapter;
  });

  const onRecoveryProblem = React.useCallback((message: string, cause: unknown): void => {
    console.error("[yanfield] 临时草稿:", cause);
    recoveryFailureSink.current?.(message);
  }, []);

  const storeRecovery = React.useCallback((value: ChapterDraft | null): void => {
    stashedRecovery.current = value;
    setRecoveryDraft(value);
  }, []);

  const savedRevisionOf = React.useCallback((chapterId: string): string | null => {
    const base = savedBase.current;
    if (base === null || base.chapterId !== chapterId) return null;
    return base.expectedUpdatedAt ?? null;
  }, []);

  const anyUnsaved = React.useCallback(
    (): boolean => dirtyLocal.current || stashedRecovery.current !== null,
    [],
  );

  const backupDraft = React.useCallback((): void => {
    const current = liveDraft.current;
    if (current === null || !dirtyLocal.current) return;
    runStorage(
      (store) => recovery.writeRecoveryDraft(store, current),
      onRecoveryProblem,
      RECOVERY_COPY.stashFailed,
    );
  }, [onRecoveryProblem]);

  const cancelTimer = React.useCallback((): void => {
    if (timerId.current === null) return;
    window.clearTimeout(timerId.current);
    timerId.current = null;
  }, []);

  const writeDraft = React.useCallback(async (): Promise<void> => {
    const current = liveDraft.current;
    if (current === null) return;
    pendingWrite.current = false;
    setSaveState("saving");
    try {
      const saved = await persistById.current(
        current.chapterId,
        payloadOf(current),
        current.expectedUpdatedAt ?? null,
        savedBase.current,
      );
      runStorage(
        (store) => recovery.removeMatchingRecoveryDraft(store, current),
        onRecoveryProblem,
        RECOVERY_COPY.cleanupFailed,
      );
      if (holdsChapter(liveDraft.current, current.chapterId)) {
        const fresh = snapshotOf(saved);
        savedBase.current = fresh;
        const stillPending = pendingWrite.current;
        const next = stillPending
          ? { ...liveDraft.current!, expectedUpdatedAt: saved.updatedAt }
          : fresh;
        liveDraft.current = next;
        setDraft(next);
        dirtyLocal.current = stillPending;
        setLastSavedAt(saved.updatedAt);
        setSaveState(stillPending ? "dirty" : "saved");
        setUnsavedFlag(stillPending);
      }
    } catch (cause) {
      if (holdsChapter(liveDraft.current, current.chapterId)) {
        pendingWrite.current = true;
        dirtyLocal.current = true;
        setSaveState("error");
        setUnsavedFlag(true);
        if (cause instanceof api.ApiError && cause.status === 409) {
          conflictError.current = cause;
          setHasConflict(true);
          backupDraft();
        }
      }
      if (!(cause instanceof api.ApiError && cause.status === 409)) {
        failureSink.current?.(cause instanceof Error ? cause.message : "保存失败");
      }
      throw cause;
    }
  }, [onRecoveryProblem, backupDraft]);

  const [drainWrites] = React.useState(() =>
    createSaveQueue(() => pendingWrite.current && liveDraft.current !== null, writeDraft),
  );

  const flush = React.useCallback((): Promise<void> => {
    cancelTimer();
    if (stashedRecovery.current !== null) {
      recoveryFailureSink.current?.(RECOVERY_COPY.restoreBlocked);
      return Promise.reject(new Error(RECOVERY_COPY.restoreBlocked));
    }
    if (conflictError.current !== null) return Promise.reject(conflictError.current);
    return drainWrites();
  }, [cancelTimer, drainWrites]);

  const armTimer = React.useCallback((): void => {
    cancelTimer();
    if (!autoSave || conflictError.current !== null) return;
    timerId.current = window.setTimeout(() => {
      timerId.current = null;
      void flush().catch(() => {});
    }, delayMs);
  }, [autoSave, delayMs, cancelTimer, flush]);

  // 切章：清空旧章状态并按当前章节重新播种（调用方负责先 flush 旧章）
  const activeChapterId = chapter === null ? null : chapter.id;
  React.useEffect(() => {
    cancelTimer();
    if (liveDraft.current !== null && liveDraft.current.chapterId !== activeChapterId) backupDraft();
    pendingWrite.current = false;
    dirtyLocal.current = false;
    storeRecovery(null);
    conflictError.current = null;
    setHasConflict(false);
    savedBase.current = null;
    const active = latestChapter.current;
    if (active === null) {
      liveDraft.current = null;
      setDraft(null);
      setSaveState("idle");
      setLastSavedAt(null);
      setUnsavedFlag(false);
      return;
    }
    const fresh = snapshotOf(active);
    savedBase.current = fresh;
    liveDraft.current = fresh;
    setDraft(fresh);
    setSaveState("idle");
    setLastSavedAt(active.updatedAt);
    setUnsavedFlag(false);
    try {
      const recovered = recovery.readRecoveryDraft(window.sessionStorage, active.id);
      if (recovered !== null && recovery.sameChapterDraft(recovered, fresh)) {
        recovery.removeMatchingRecoveryDraft(window.sessionStorage, recovered);
      } else {
        storeRecovery(recovered);
      }
    } catch (cause) {
      onRecoveryProblem(RECOVERY_COPY.readFailed, cause);
    }
    // 仅跟随章节 id 重置：同章内容更新（保存回写、AI 应用）不得重置草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChapterId]);

  const editDraft = React.useCallback(
    (fields: Partial<Omit<ChapterDraft, "chapterId">>): void => {
      const previous = liveDraft.current;
      if (previous === null) return;
      const next: ChapterDraft = { ...previous, ...fields };
      liveDraft.current = next;
      setDraft(next);
      pendingWrite.current = true;
      dirtyLocal.current = true;
      setUnsavedFlag(true);
      if (conflictError.current !== null) {
        backupDraft();
        return;
      }
      setSaveState("dirty");
      armTimer();
    },
    [armTimer, backupDraft],
  );

  const setTitle = React.useCallback((title: string) => editDraft({ title }), [editDraft]);
  const setContent = React.useCallback(
    (content: string, wordCount: number) => editDraft({ content, wordCount }),
    [editDraft],
  );
  const setSummary = React.useCallback((summary: string) => editDraft({ summary }), [editDraft]);
  const setStatus = React.useCallback((status: ChapterStatus) => editDraft({ status }), [editDraft]);

  React.useEffect(() => {
    const onPageHide = (): void => backupDraft();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      backupDraft();
      if (dirtyLocal.current) {
        void flush().catch((cause) => {
          console.error("[yanfield] 离开写作台时保存失败:", cause);
        });
      }
    };
  }, [flush, backupDraft]);

  const restoreRecovery = React.useCallback(() => {
    if (recoveryDraft === null || liveDraft.current?.chapterId !== recoveryDraft.chapterId) return;
    if (savedBase.current?.expectedUpdatedAt !== recoveryDraft.expectedUpdatedAt) {
      savedBase.current = null;
    }
    liveDraft.current = recoveryDraft;
    pendingWrite.current = true;
    dirtyLocal.current = true;
    setDraft(recoveryDraft);
    setUnsavedFlag(true);
    setSaveState("dirty");
    storeRecovery(null);
  }, [recoveryDraft, storeRecovery]);

  const discardRecovery = React.useCallback((id: string) => {
    if (liveDraft.current?.chapterId !== id) return;
    try {
      const stored = recovery.readRecoveryDraft(window.sessionStorage, id);
      if (stored !== null) recovery.removeMatchingRecoveryDraft(window.sessionStorage, stored);
      storeRecovery(null);
    } catch (cause) {
      onRecoveryProblem(RECOVERY_COPY.discardFailed, cause);
    }
  }, [onRecoveryProblem, storeRecovery]);

  const adoptSaved = React.useCallback((saved: Chapter) => {
    if (liveDraft.current?.chapterId !== saved.id) return;
    cancelTimer();
    const next = snapshotOf(saved);
    savedBase.current = next;
    conflictError.current = null;
    setHasConflict(false);
    liveDraft.current = next;
    pendingWrite.current = false;
    dirtyLocal.current = false;
    setDraft(next);
    setUnsavedFlag(false);
    setSaveState("saved");
    setLastSavedAt(saved.updatedAt);
  }, [cancelTimer]);

  return {
    recoveryDraft,
    hasConflict,
    draft,
    saveState,
    lastSavedAt,
    hasUnsaved: unsavedFlag || recoveryDraft !== null,
    hasUnsavedNow: anyUnsaved,
    getSavedRevision: savedRevisionOf,
    restoreRecovery,
    discardRecovery,
    setTitle,
    setContent,
    setSummary,
    setStatus,
    flush,
    cancel: cancelTimer,
    adoptSaved,
  };
}
