import type { Foreshadow } from "@/lib/types";
import { deleteForeshadow, updateForeshadow } from "@/lib/repo";
import {
  FIELDS,
  RULES,
  defineEntityItem,
  findForeshadowById,
  foreshadowChapterIssue,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<Foreshadow>({
  fields: FIELDS.foreshadow,
  read: ({ id }) => findForeshadowById(id),
  update: (current, patch) => updateForeshadow(current.id, patch as Partial<Foreshadow>),
  remove: (current) => deleteForeshadow(current.id),
  notFound: "伏笔不存在",
  enums: [RULES.foreshadowStatus],
  trim: [{ key: "title", message: "伏笔标题不能为空" }],
  validate: (patch, _body, current) =>
    foreshadowChapterIssue(patch.plantedChapterId, current.novelId, "planted") ??
    foreshadowChapterIssue(patch.payoffChapterId, current.novelId, "payoff"),
  optimisticMessage: "资料已有新修改，请重新打开并核对后保存",
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
