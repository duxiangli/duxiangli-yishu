import { ok } from "@/lib/api-utils";
import type { Novel } from "@/lib/types";
import { createNovel } from "@/lib/repo";
import { listNovelSummaries } from "@/app/api/_lib/novels";
import { FIELDS, RULES, SYNC_EXISTS, defineCollectionRoutes, novelWordGoalIssue } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<Novel>({
  scope: "global",
  fields: FIELDS.novel,
  get: () => ok({ items: listNovelSummaries() }),
  create: (_scope, input) => createNovel(input as Parameters<typeof createNovel>[0]),
  requiredText: { key: "title", label: "作品标题" },
  enums: [RULES.novelStatus],
  validate: (input) => novelWordGoalIssue(input),
  syncExists: SYNC_EXISTS.novel,
});

export const GET = routes.GET;
export const POST = routes.POST;
