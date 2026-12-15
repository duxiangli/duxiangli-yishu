import type { Character } from "@/lib/types";
import { createCharacter, listCharacters } from "@/lib/repo";
import { FIELDS, RULES, defineCollectionRoutes, relationsIssue } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<Character>({
  fields: FIELDS.character,
  list: (novelId) => listCharacters(novelId),
  create: (novelId, input) => createCharacter(novelId, input as Partial<Character> & { name: string }),
  requiredText: { key: "name", label: "角色名" },
  enums: [RULES.characterRole],
  validate: (input) => relationsIssue(input.relations),
});

export const GET = routes.GET;
export const POST = routes.POST;
