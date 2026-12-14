import { NextResponse } from "next/server";
import { z } from "zod";
import { listAdhocModelCatalog, listProfileModelCatalog } from "@/lib/ai/providers/router";
import { ProviderGatewayError } from "@/lib/ai/providers/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const protocolSchema = z.enum([
  "openai_chat",
  "openai_responses",
  "anthropic",
  "gemini",
  "ollama",
]);

const bodySchema = z.union([
  z.object({
    protocol: protocolSchema,
    baseUrl: z.string().trim().min(1),
    apiKey: z.string().optional(),
    profileId: z.string().trim().optional(),
    allowLocalhost: z.boolean().optional(),
  }),
  z.object({
    profileId: z.string().trim().min(1),
  }),
]);

export async function POST(request: Request) {
  try {
    const body = bodySchema.parse(await request.json());
    // 显式契约：source=live 才是「在线拉取成功」；fallback 时 models 恒为空并带脱敏原因，
    // 前端据此如实提示，绝不把预设列表伪装成在线结果。
    if ("protocol" in body) {
      const catalog = await listAdhocModelCatalog(
        {
          protocol: body.protocol,
          baseUrl: body.baseUrl,
          apiKey: body.apiKey,
          profileId: body.profileId,
          allowLocalhost: body.allowLocalhost,
        },
        request.signal,
      );
      return NextResponse.json({ profileId: body.profileId ?? null, ...catalog });
    }
    const catalog = await listProfileModelCatalog(body.profileId, request.signal);
    return NextResponse.json({ profileId: body.profileId, ...catalog });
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
