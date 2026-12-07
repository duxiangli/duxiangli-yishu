import { NextResponse } from "next/server";
import { z } from "zod";
import { listProfileModels } from "@/lib/ai/providers/router";
import { ProviderGatewayError } from "@/lib/ai/providers/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  profileId: z.string().trim().min(1),
});

export async function POST(request: Request) {
  try {
    const body = bodySchema.parse(await request.json());
    const models = await listProfileModels(body.profileId, request.signal);
    return NextResponse.json({ profileId: body.profileId, models });
  } catch (error) {
    if (error instanceof ProviderGatewayError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status },
      );
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: { code: "INVALID_REQUEST", message: error.issues[0]?.message ?? "参数校验失败" } },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } },
      { status: 500 },
    );
  }
}
