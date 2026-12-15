import { defineCodexOrderRoutes } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCodexOrderRoutes();

export const GET = routes.GET;
export const POST = routes.POST;
