import { locationParentError, createLocation, listLocations } from "@/lib/repo";
import type { Location } from "@/lib/types";
import { FIELDS, RULES, defineCollectionRoutes } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<Location>({
  fields: FIELDS.location,
  list: (novelId) => listLocations(novelId),
  create: (novelId, input) => createLocation(novelId, input as Partial<Location> & { name: string }),
  requiredText: { key: "name", label: "地点名" },
  enums: [RULES.locationKind, RULES.worldImportance],
  validate: (input, _body, novelId) =>
    locationParentError(input.parentId as string | null | undefined, novelId),
});

export const GET = routes.GET;
export const POST = routes.POST;
