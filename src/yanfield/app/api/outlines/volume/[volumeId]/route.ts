import type { VolumeOutline } from "@/lib/types";
import { saveVolumeOutline } from "@/lib/repo";
import { FIELDS, VOLUME_OUTLINE_READ, defineEntityItem } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<VolumeOutline, { volumeId: string }>({
  fields: FIELDS.volumeOutline,
  read: VOLUME_OUTLINE_READ,
  update: (current, patch) => saveVolumeOutline(current.volumeId, patch as Partial<VolumeOutline>),
  notFound: "卷不存在",
  allowEmptyPatch: true,
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
