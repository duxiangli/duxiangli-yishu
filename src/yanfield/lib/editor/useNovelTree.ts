"use client";

import * as React from "react";
import * as api from "@/lib/client/api";
import type { Chapter, Volume } from "@/lib/types";
import type { MoveTarget, NovelTree, TreeActions, TreeVolume } from "./types";

interface UseNovelTreeOptions {
  novelId: string;
  initialChapterId?: string | null;
  /** 请求失败提示（通常直接接 toast） */
  onError?: (message: string) => void;
  /** 操作成功提示 */
  onSuccess?: (message: string) => void;
}

export interface UseNovelTreeResult {
  tree: NovelTree | null;
  initialChapter: Chapter | null;
  loading: boolean;
  error: string | null;
  /** 作品不存在（404）——页面展示专门的空状态 */
  notFound: boolean;
  actions: TreeActions;
}

type MessageSink = (message: string) => void;

interface TreeActionDeps {
  novelId: string;
  reload: () => Promise<void>;
  patchLocal: (chapterId: string, patch: Partial<Chapter>) => void;
  reportFailure: (cause: unknown) => string;
  notify: MessageSink;
}

const REQUEST_FAILED = Symbol("tree-request-failed");

function describeCause(cause: unknown): string {
  if (cause instanceof api.ApiError || cause instanceof Error) return cause.message;
  return "请求失败，请稍后重试";
}

function buildTreeActions(deps: TreeActionDeps): TreeActions {
  const { novelId, reload, patchLocal, reportFailure, notify } = deps;
  const attempt = async <T,>(work: () => Promise<T>): Promise<T | typeof REQUEST_FAILED> => {
    try {
      return await work();
    } catch (cause) {
      reportFailure(cause);
      return REQUEST_FAILED;
    }
  };

  return {
    async refresh() {
      await reload();
    },
    async createVolume(title) {
      const created = await attempt(() =>
        api.apiPost<Volume>("/api/volumes", { title, novelId }),
      );
      if (created === REQUEST_FAILED) return false;
      await reload();
      notify("已新建卷");
      return true;
    },
    async renameVolume(volumeId, title) {
      const result = await attempt(() =>
        api.apiPatch<Volume>(`/api/volumes/${volumeId}`, { title }),
      );
      if (result === REQUEST_FAILED) return false;
      await reload();
      return true;
    },
    async deleteVolume(volumeId) {
      const result = await attempt(() => api.apiDelete(`/api/volumes/${volumeId}`));
      if (result === REQUEST_FAILED) return false;
      await reload();
      notify("已删除卷");
      return true;
    },
    async moveVolume(volumeId, orderIndex) {
      const result = await attempt(() =>
        api.apiPatch<Volume>(`/api/volumes/${volumeId}`, { orderIndex }),
      );
      if (result === REQUEST_FAILED) return false;
      await reload();
      return true;
    },
    async createChapter(input) {
      const created = await attempt(() =>
        api.apiPost<Chapter>("/api/chapters", {
          title: input.title,
          volumeId: input.volumeId,
          novelId,
        }),
      );
      if (created === REQUEST_FAILED) return null;
      await reload();
      return created?.id ?? null;
    },
    async renameChapter(chapterId, title) {
      const result = await attempt(() =>
        api.apiPatch<Chapter>(`/api/chapters/${chapterId}`, { title }),
      );
      if (result === REQUEST_FAILED) return false;
      patchLocal(chapterId, { title });
      return true;
    },
    async deleteChapter(chapterId) {
      const result = await attempt(() => api.apiDelete(`/api/chapters/${chapterId}`));
      if (result === REQUEST_FAILED) return false;
      await reload();
      notify("已删除章节");
      return true;
    },
    async moveChapter(chapterId, target: MoveTarget) {
      const result = await attempt(() =>
        api.apiPost<Chapter>(`/api/chapters/${chapterId}/move`, {
          orderIndex: target.orderIndex,
          volumeId: target.volumeId,
        }),
      );
      if (result === REQUEST_FAILED) return false;
      await reload();
      return true;
    },
    patchChapterLocal: patchLocal,
  };
}

/**
 * 编辑器目录树：加载 + 卷 / 章增删改移；失败统一回调 onError。
 */
export function useNovelTree(options: UseNovelTreeOptions): UseNovelTreeResult {
  const { novelId, initialChapterId } = options;
  const [notFound, setNotFound] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [tree, setTree] = React.useState<NovelTree | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [initialChapter, setInitialChapter] = React.useState<Chapter | null>(null);

  const errorSink = React.useRef(options.onError);
  const successSink = React.useRef(options.onSuccess);
  React.useEffect(() => {
    errorSink.current = options.onError;
    successSink.current = options.onSuccess;
  });

  const reportFailure = React.useCallback((cause: unknown): string => {
    const message = describeCause(cause);
    errorSink.current?.(message);
    return message;
  }, []);

  const loadTree = React.useCallback(
    async (background = false): Promise<void> => {
      if (!background) setLoading(true);
      setError(null);
      setNotFound(false);
      try {
        const chapterQuery = !background && initialChapterId
          ? `&chapterId=${encodeURIComponent(initialChapterId)}`
          : "";
        const payload = await api.apiGet<NovelTree & { selectedChapter?: Chapter | null }>(
          `/api/novels/${novelId}/tree?view=summary${chapterQuery}`,
        );
        if (!payload || !payload.novel) throw new Error("目录数据格式异常");
        const volumes: TreeVolume[] = (payload.volumes ?? []).map((volume) => ({
          ...volume,
          chapters: volume.chapters ?? [],
        }));
        setTree({
          looseChapters: payload.looseChapters ?? [],
          volumes,
          novel: payload.novel,
        });
        if (!background) setInitialChapter(payload.selectedChapter ?? null);
      } catch (cause) {
        setTree(null);
        if (cause instanceof api.ApiError && cause.status === 404) setNotFound(true);
        else setError(reportFailure(cause));
      } finally {
        setLoading(false);
      }
    },
    [novelId, initialChapterId, reportFailure],
  );

  React.useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const reload = React.useCallback(() => loadTree(true), [loadTree]);

  api.useDataChanged(() => {
    void reload();
  }, ["agent"]);

  const patchChapterLocal = React.useCallback((chapterId: string, patch: Partial<Chapter>): void => {
    const patchOnce = (chapters: Chapter[]): Chapter[] | null => {
      const slot = chapters.findIndex((chapter) => chapter.id === chapterId);
      if (slot < 0) return null;
      const copy = chapters.slice();
      copy[slot] = { ...copy[slot], ...patch };
      return copy;
    };
    setTree((previous) => {
      if (previous === null) return previous;
      let modified = false;
      const volumes = previous.volumes.map((volume) => {
        const patched = patchOnce(volume.chapters);
        if (patched === null) return volume;
        modified = true;
        return { ...volume, chapters: patched };
      });
      let looseChapters = previous.looseChapters;
      const patchedLoose = patchOnce(previous.looseChapters);
      if (patchedLoose !== null) {
        modified = true;
        looseChapters = patchedLoose;
      }
      return modified ? { ...previous, volumes, looseChapters } : previous;
    });
  }, []);

  const notifySuccess = React.useCallback((message: string) => {
    successSink.current?.(message);
  }, []);

  const actions = React.useMemo<TreeActions>(
    () =>
      buildTreeActions({
        novelId,
        reload,
        patchLocal: patchChapterLocal,
        reportFailure,
        notify: notifySuccess,
      }),
    [novelId, reload, patchChapterLocal, reportFailure, notifySuccess],
  );

  return { tree, initialChapter, loading, error, notFound, actions };
}
