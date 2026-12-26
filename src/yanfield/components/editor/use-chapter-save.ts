"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import { ApiError, apiGet, apiPatch } from "@/lib/client/api";
import { sameChapterDraft } from "@/lib/editor/draft-recovery";
import type { ChapterPatch, TreeActions } from "@/lib/editor/types";
import { useChapterDraft } from "@/lib/editor/useChapterDraft";
import type { AppSettings, Chapter } from "@/lib/types";
import type { EditorSaveGuard } from "@/lib/editor/navigation";
import { useT } from "@/lib/i18n";
import { useToast } from "@/components/ui/kit";
import { getActiveHubConnection, hubOrigin } from "@/lib/mobile/hub-connection";
import { draftKey, saveOfflineDraft } from "@/lib/mobile/offline-drafts";
import { getDraftStatus, markOfflineStashed } from "@/lib/mobile/draft-status";
import { settlePushedDraft } from "@/lib/mobile/draft-sync";
import { getDraftStorage, isNetworkError, refreshPendingCount } from "@/lib/mobile/draft-runtime";

interface UseChapterSaveOptions {
  chapter: Chapter | null;
  chapterId: string | null;
  settings: AppSettings | null | undefined;
  actions: TreeActions;
  saveGuard: EditorSaveGuard;
  editor: Editor | null;
}

interface RecoveryDialogState {
  visible: boolean;
  reading: boolean;
}

type RecoveryDialogEvent =
  | { kind: "show" }
  | { kind: "hide" }
  | { kind: "beginRead" }
  | { kind: "endRead" };

function reduceRecoveryDialog(state: RecoveryDialogState, event: RecoveryDialogEvent): RecoveryDialogState {
  switch (event.kind) {
    case "show":
      return { ...state, visible: true };
    case "hide":
      return { ...state, visible: false };
    case "beginRead":
      return { ...state, reading: true };
    case "endRead":
      return { ...state, reading: false };
    default:
      return state;
  }
}

interface MirrorSlot {
  store: ReturnType<typeof getDraftStorage>;
  key: string | null;
}

/**
 * 章节草稿编辑、自动/手动保存、409 重试调和、临时草稿恢复与离开提示。
 */
export function useChapterSave({
  chapter,
  chapterId,
  settings,
  actions,
  saveGuard,
  editor,
}: UseChapterSaveOptions) {
  const { toast } = useToast();
  const tr = useT();
  const saveDelay = settings?.autoSaveDelayMs ?? 1200;
  const autoSaveEnabled = settings?.autoSave ?? true;

  const reportSaveFailure = React.useCallback(
    (message: string) => {
      // 断网已降级为本地暂存：只让状态胶囊提示「离线暂存中（已保本地）」，不弹报错打断码字。
      if (getDraftStatus().offline) return;
      toast({ tone: "error", title: tr("保存失败"), description: message, duration: 6000 });
    },
    [toast, tr],
  );
  const reportDraftProblem = React.useCallback(
    (message: string) => {
      toast({ tone: "error", title: tr("临时草稿提示"), description: message, duration: 8000 });
    },
    [toast, tr],
  );

  // 草稿分桶要 bookId；用 ref 避免 persist 函数随 chapter 变化重建而打乱自动保存节奏。
  const bookIdRef = React.useRef("");
  bookIdRef.current = chapter?.novelId ?? "";

  const patchLocalTitle = React.useCallback((patch: ChapterPatch): ChapterPatch => {
    const parts = { ...patch };
    const rawTitle = parts.title;
    delete parts.title;
    if (rawTitle === undefined) return parts;
    const squeezed = rawTitle.trim();
    if (!squeezed) throw new Error(tr("章节标题不能为空，请填写标题后保存。"));
    return { ...parts, title: squeezed };
  }, [tr]);

  const mirrorToLocal = React.useCallback(async (
    chapterKey: string,
    patch: ChapterPatch,
    baseline: Parameters<typeof sameChapterDraft>[0] | null,
    expectedUpdatedAt: string | null,
  ): Promise<MirrorSlot> => {
    const store = getDraftStorage();
    const link = getActiveHubConnection();
    if (!store || !link) return { store, key: null };
    const origin = hubOrigin(link.hubUrl);
    const slotKey = draftKey(origin, bookIdRef.current, chapterKey);
    const draftTitle = patch.title ?? baseline?.title ?? "";
    const draftBody = patch.content ?? baseline?.content ?? "";
    const envelope = {
      hubOrigin: origin,
      bookId: bookIdRef.current,
      chapterId: chapterKey,
      title: draftTitle,
      content: draftBody,
      baseUpdatedAt: expectedUpdatedAt ?? "",
      ...(baseline && baseline.content !== undefined ? { baseContent: baseline.content } : {}),
      ...(baseline && baseline.title !== undefined ? { baseTitle: baseline.title } : {}),
      ...(baseline ? { baseFields: { summary: baseline.summary, status: baseline.status } } : {}),
    };
    await saveOfflineDraft(store, envelope).catch(() => undefined);
    return { store, key: slotKey };
  }, []);

  /** 真正落库：PATCH 成功后把结果同步回目录树（不整树刷新，避免打断写作） */
  const commitChapter = React.useCallback(async (
    id: string,
    patch: ChapterPatch,
    expectedUpdatedAt: string | null,
    baseline: Parameters<typeof sameChapterDraft>[0] | null,
  ): Promise<Chapter> => {
    const safePatch = patchLocalTitle(patch);
    const endpoint = `/api/chapters/${id}`;
    const mirror = await mirrorToLocal(id, safePatch, baseline, expectedUpdatedAt);
    try {
      const persisted = await saveGuard.runExclusive(id, async (): Promise<Chapter> => {
        const body = { ...safePatch, expectedUpdatedAt };
        try {
          return await apiPatch<Chapter>(endpoint, body);
        } catch (cause) {
          if (!(cause instanceof ApiError) || cause.status !== 409 || !baseline) throw cause;
          const remoteNow = await apiGet<Chapter>(endpoint);
          const remoteDraft = { ...remoteNow, chapterId: remoteNow.id };
          // A directory move can change the timestamp without changing the draft.
          if (!sameChapterDraft(baseline, remoteDraft)) throw cause;
          return apiPatch<Chapter>(endpoint, { ...safePatch, expectedUpdatedAt: remoteNow.updatedAt });
        }
      });
      if (mirror.store && mirror.key) {
        // 云端已回写：删本地暂存草稿的同时必须清掉该章的冲突卡片，
        // 否则保存成功后页面仍残留「云端这一章已被电脑端改过」。
        await settlePushedDraft(mirror.store, mirror.key);
        void refreshPendingCount();
      }
      actions.patchChapterLocal(id, persisted);
      return persisted;
    } catch (cause) {
      if (mirror.store && isNetworkError(cause)) {
        // 断网降级：内容已保本地，不弹报错打断码字，由状态胶囊提示「离线暂存中（已保本地）」。
        markOfflineStashed();
      }
      throw cause;
    }
  }, [actions, mirrorToLocal, patchLocalTitle, saveGuard]);

  const draftApi = useChapterDraft({
    chapter,
    delayMs: saveDelay,
    autoSave: autoSaveEnabled,
    onPersist: commitChapter,
    onError: reportSaveFailure,
    onRecoveryError: reportDraftProblem,
  });
  const { draft, recoveryDraft, hasConflict, flush, adoptSaved, setTitle, restoreRecovery } = draftApi;

  React.useEffect(() => {
    const unregister = saveGuard.register(flush);
    return () => {
      unregister();
    };
  }, [saveGuard, flush]);

  const manualSave = React.useCallback(() => {
    void flush().catch((cause) => {
      console.error("[yanfield] 手动保存失败:", cause);
    });
  }, [flush]);

  // 切章瞬间 draft 还停留在上一章，用 chapterId 对齐后再驱动 UI，避免标题/字数闪一下
  const forOpenChapter = <T extends { chapterId: string }>(candidate: T | null): T | null => {
    if (candidate === null || chapter === null || candidate.chapterId !== chapter.id) return null;
    return candidate;
  };
  const activeDraft = forOpenChapter(draft);
  const activeRecovery = forOpenChapter(recoveryDraft);

  const [dialog, dispatchDialog] = React.useReducer(reduceRecoveryDialog, { visible: false, reading: false });
  React.useEffect(() => dispatchDialog({ kind: "hide" }), [chapterId]);

  const chapterPointerRef = React.useRef(chapterId);
  chapterPointerRef.current = chapterId;

  const restoreSavedVersion = React.useCallback(async () => {
    const usable = Boolean(chapter) && (Boolean(activeRecovery) || hasConflict);
    if (!chapter || !usable) return;
    dispatchDialog({ kind: "beginRead" });
    try {
      const chapterKey = chapter.id;
      await saveGuard.runExclusive(chapterKey, async () => {
        const latest = await apiGet<Chapter>(`/api/chapters/${chapterKey}`);
        if (chapterPointerRef.current !== latest.id) return;
        adoptSaved(latest);
        actions.patchChapterLocal(latest.id, latest);
        draftApi.discardRecovery(latest.id);
        if (editor && !editor.isDestroyed) {
          editor.commands.setContent(latest.content || "<p></p>", { emitUpdate: false });
        }
        dispatchDialog({ kind: "hide" });
      });
    } catch (cause) {
      const description = cause instanceof Error ? cause.message : tr("请稍后重试。");
      toast({ tone: "error", title: tr("读取已保存章节失败"), description });
    } finally {
      dispatchDialog({ kind: "endRead" });
    }
  }, [chapter, activeRecovery, hasConflict, saveGuard, adoptSaved, actions, draftApi, editor, toast, tr]);

  const renameChapterThroughDraft = React.useCallback(async (targetId: string, draftTitle: string) => {
    const flushingCurrent = targetId === chapterId && Boolean(activeDraft) && !activeRecovery;
    if (!flushingCurrent) return actions.renameChapter(targetId, draftTitle);
    setTitle(draftTitle);
    try {
      await flush();
      return true;
    } catch {
      return false;
    }
  }, [actions, chapterId, activeDraft, activeRecovery, setTitle, flush]);

  const directoryActions = React.useMemo(
    () => ({ ...actions, renameChapter: renameChapterThroughDraft }),
    [actions, renameChapterThroughDraft],
  );

  /* ---------------- 离开页面提示 ---------------- */
  React.useEffect(() => {
    if (!draftApi.hasUnsaved) return;
    const guardUnload = (event: BeforeUnloadEvent) => {
      if (!draftApi.hasUnsavedNow()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guardUnload);
    return () => window.removeEventListener("beforeunload", guardUnload);
  }, [draftApi.hasUnsaved, draftApi.hasUnsavedNow]);

  const setDiscardRecoveryOpen = React.useCallback((open: boolean) => {
    dispatchDialog({ kind: open ? "show" : "hide" });
  }, []);

  return {
    saveState: draftApi.saveState,
    lastSavedAt: draftApi.lastSavedAt,
    getSavedRevision: draftApi.getSavedRevision,
    hasConflict: draftApi.hasConflict,
    restoreRecovery,
    setTitle,
    setContent: draftApi.setContent,
    setStatus: draftApi.setStatus,
    flush,
    adoptSaved,
    saveChapter: manualSave,
    activeDraft,
    activeRecovery,
    discardRecoveryOpen: dialog.visible,
    setDiscardRecoveryOpen,
    discardRecoveryLoading: dialog.reading,
    useSavedVersion: restoreSavedVersion,
    directoryActions,
    currentChapterRef: chapterPointerRef,
  };
}
