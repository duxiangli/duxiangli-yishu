"use client";

import * as React from "react";
import * as api from "@/lib/client/api";
import type { Chapter } from "@/lib/types";

interface ContentRequest {
  chapterId: string | null;
  revision: number;
}

interface ContentSnapshot {
  request: ContentRequest;
  data?: Chapter;
  error?: string;
}

/**
 * 同一时刻只取一章正文；请求身份同时防范快速 A → B → A 切换时旧响应串台。
 */
export function useChapterContent(chapterId: string | null, initialChapter: Chapter | null = null) {
  const [revision, refresh] = React.useReducer((attempt: number) => attempt + 1, 0);
  const request = React.useMemo<ContentRequest>(() => ({ chapterId, revision }), [chapterId, revision]);
  const [snapshot, setSnapshot] = React.useState<ContentSnapshot | null>(null);
  const seededRequest = React.useRef<ContentRequest | null>(null);
  const seededChapter = React.useRef<string | null>(null);

  React.useEffect(() => {
    const activeId = request.chapterId;
    if (activeId === null) return;
    if (initialChapter !== null && initialChapter.id === activeId) {
      if (seededRequest.current === request) return;
      if (seededChapter.current !== initialChapter.id) {
        seededRequest.current = request;
        seededChapter.current = initialChapter.id;
        setSnapshot({ request, data: initialChapter });
        return;
      }
    }
    const cancellation = new AbortController();
    const signal = cancellation.signal;
    api.apiGet<Chapter>(`/api/chapters/${activeId}`, { signal })
      .then((data) => {
        if (!signal.aborted) setSnapshot({ request, data });
      })
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        const message = cause instanceof Error ? cause.message : "正文加载失败";
        setSnapshot({ request, error: message });
      });
    return () => cancellation.abort();
  }, [request, initialChapter]);

  const visible = snapshot !== null && snapshot.request === request ? snapshot : null;
  return { data: visible?.data, error: visible?.error, refresh };
}
