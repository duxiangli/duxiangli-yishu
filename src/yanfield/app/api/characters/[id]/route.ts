import type { Character } from "@/lib/types";
import { deleteCharacter, getCharacter, updateCharacter } from "@/lib/repo";
import {
  DELETE_GUARDS,
  FIELDS,
  RULES,
  defineEntityItem,
  relationsIssue,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<Character>({
  fields: FIELDS.character,
  read: ({ id }) => getCharacter(id),
  update: (current, patch) => updateCharacter(current.id, patch as Partial<Character>),
  remove: (current) => deleteCharacter(current.id),
  deleteGuard: DELETE_GUARDS.character,
  notFound: "角色不存在",
  enums: [RULES.characterRole],
  trim: [{ key: "name", message: "角色名不能为空" }],
  validate: (patch) => relationsIssue(patch.relations),
  optimisticMessage: "资料已有新修改，请重新打开并核对后保存",
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
