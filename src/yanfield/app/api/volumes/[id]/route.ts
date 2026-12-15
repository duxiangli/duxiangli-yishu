import type { Volume } from "@/lib/types";
import { deleteVolume, getVolume, updateVolume } from "@/lib/repo";
import { FIELDS, defineEntityItem } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<Volume>({
  fields: FIELDS.volume,
  read: ({ id }) => getVolume(id),
  update: (current, patch) => updateVolume(current.id, patch as Partial<Volume>),
  remove: (current) => deleteVolume(current.id),
  notFound: "卷不存在",
  trim: [{ key: "title", message: "卷标题不能为空" }],
  optimisticMessage: "卷已有新修改。请刷新后再试。",
  optimisticTiming: "after",
  transactional: true,
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
