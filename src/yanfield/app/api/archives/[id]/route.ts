import { deleteArchive, getArchive } from "@/lib/repo";
import { defineReadDeleteItem } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineReadDeleteItem({
  read: ({ id }) => getArchive(id),
  remove: (current) => deleteArchive(current.id),
  notFound: "档案不存在",
});

export const GET = routes.GET;
export const DELETE = routes.DELETE;
