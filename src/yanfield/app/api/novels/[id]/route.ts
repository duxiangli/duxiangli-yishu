import type { Novel } from "@/lib/types";
import { getNovel, updateNovel } from "@/lib/repo";
import {
  DELETE_GUARDS,
  FIELDS,
  RULES,
  defineEntityItem,
  novelWordGoalIssue,
  removeNovelWithAssets,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<Novel>({
  fields: FIELDS.novel,
  read: ({ id }) => getNovel(id),
  update: (current, patch) => updateNovel(current.id, patch as Partial<Novel>),
  remove: removeNovelWithAssets,
  deleteGuard: DELETE_GUARDS.novel,
  notFound: "作品不存在",
  enums: [RULES.novelStatus],
  trim: [{ key: "title", message: "作品标题不能为空" }],
  validate: (patch) => novelWordGoalIssue(patch),
  optimisticMessage: "作品已有新修改。请刷新后再试。",
  optimisticTiming: "after",
  transactional: true,
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
