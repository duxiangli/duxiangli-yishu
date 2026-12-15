import type { Chapter } from "@/lib/types";
import { deleteChapter, getChapter, updateChapter } from "@/lib/repo";
import {
  DELETE_GUARDS,
  FIELDS,
  RULES,
  applyChapterContentEffects,
  defineEntityItem,
  prepareChapterWordCount,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<Chapter>({
  fields: FIELDS.chapterPatch,
  read: ({ id }) => getChapter(id),
  update: (current, patch) => updateChapter(current.id, patch as Partial<Chapter>),
  remove: (current) => deleteChapter(current.id),
  deleteGuard: DELETE_GUARDS.chapter,
  notFound: "章节不存在",
  enums: [RULES.chapterStatus],
  trim: [{ key: "title", message: "章节标题不能为空" }],
  prepare: prepareChapterWordCount,
  afterUpdate: (next, current, patch) => applyChapterContentEffects(current, next, patch),
  optimisticMessage: "章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。",
  optimisticTiming: "after",
  noLookupBeforePatch: true,
  transactional: true,
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
