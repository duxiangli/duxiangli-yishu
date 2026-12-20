"use client";

import { apiPost } from "@/lib/client/api";
import type { GoldenSnippetsOperation } from "@/lib/golden-snippets";
import type { AppSettings } from "@/lib/types";

/** 设置页/编辑器/闪念三处金句入口共用的原子写入：只提交操作，不提交整数组快照。 */
export function mutateGoldenSnippets(operation: GoldenSnippetsOperation): Promise<AppSettings> {
  return apiPost<AppSettings>("/api/settings", { goldenSnippetsOp: operation });
}
