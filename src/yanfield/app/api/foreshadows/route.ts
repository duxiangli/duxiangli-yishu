import type { Foreshadow } from "@/lib/types";
import { createForeshadow, listForeshadows } from "@/lib/repo";
import {
  FIELDS,
  RULES,
  defineCollectionRoutes,
  foreshadowChapterIssue,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<Foreshadow>({
  fields: FIELDS.foreshadow,
  list: (novelId) => listForeshadows(novelId),
  create: (novelId, input) => createForeshadow(novelId, input as Partial<Foreshadow> & { title: string }),
  requiredText: { key: "title", label: "伏笔标题" },
  enums: [RULES.foreshadowStatus],
  validate: (input, _body, novelId) =>
    foreshadowChapterIssue(input.plantedChapterId, novelId, "planted") ??
    foreshadowChapterIssue(input.payoffChapterId, novelId, "payoff"),
});

export const GET = routes.GET;
export const POST = routes.POST;
