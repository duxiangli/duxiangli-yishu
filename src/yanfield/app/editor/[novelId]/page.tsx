"use client";

import { use, type ReactElement } from "react";
import { EditorWorkbench } from "@/components/editor/EditorWorkbench";

type RouteParams = { novelId: string };
type RouteQuery = { chapterId?: string | string[] };

interface RouteContext {
  searchParams: Promise<RouteQuery>;
  params: Promise<RouteParams>;
}

function firstText(value: string | string[] | undefined): string | null {
  const picked = Array.isArray(value) ? value[0] : value;
  const trimmed = picked?.trim();
  return trimmed ? trimmed : null;
}

/**
 * 写作台路由：Next 15 的 params / searchParams 都是 Promise，
 * 客户端组件里用 use() 解包后再把初始章节交给工作台。
 */
export default function EditorRoute(context: RouteContext): ReactElement {
  const { novelId } = use(context.params);
  const query = use(context.searchParams);
  return (
    <EditorWorkbench
      initialChapterId={firstText(query.chapterId)}
      key={novelId}
      novelId={novelId}
    />
  );
}
