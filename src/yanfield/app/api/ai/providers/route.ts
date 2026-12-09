import { NextResponse } from "next/server";
import { z } from "zod";
import { BUILTIN_PROVIDER_PRESETS } from "@/lib/ai/providers/presets";
import { ProviderGatewayError } from "@/lib/ai/providers/security";
import {
  createAiProfile,
  deleteAiProfile,
  getAiProfilesState,
  patchAiProfiles,
} from "@/lib/ai/providers/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const protocolSchema = z.enum(["openai_chat", "openai_responses", "anthropic", "gemini", "ollama"]);
const effortSchema = z.enum(["off", "low", "medium", "high"]);
const capabilitiesSchema = z.object({
  streaming: z.boolean().default(true),
  structuredOutput: z.enum(["json_schema", "json_object", "prompt_only"]).default("json_object"),
  promptCaching: z.enum(["none", "implicit_prefix", "anthropic_ephemeral"]).default("none"),
  reasoning: z.boolean().default(false),
  vision: z.boolean().default(false),
  customHeaders: z.boolean().optional(),
});

const createBodySchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(80),
  preset: z.string().trim().max(40).optional(),
  protocol: protocolSchema,
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(160),
  models: z.array(z.string().trim().min(1).max(160)).max(50).optional(),
  contextWindow: z.number().int().min(1024).max(4_000_000).default(128_000),
  maxOutputTokens: z.number().int().min(64).max(200_000).default(8_192),
  temperature: z.number().min(0).max(2).optional(),
  reasoningEffort: effortSchema.optional().default("off"),
  capabilities: capabilitiesSchema.default({
    streaming: true,
    structuredOutput: "json_object",
    promptCaching: "none",
    reasoning: false,
    vision: false,
  }),
  allowLocalhost: z.boolean().optional(),
  enabled: z.boolean().optional().default(true),
  apiKey: z.string().max(4000).optional(),
  setAsDefault: z.boolean().optional(),
});

const roleTargetSchema = z.union([
  z.string().trim().min(1),
  z.object({
    profileId: z.string().trim().min(1),
    model: z.string().trim().min(1).nullable().optional(),
  }),
]);

const roleAssignmentsSchema = z
  .object({
    writing: roleTargetSchema.nullable().optional(),
    extraction: roleTargetSchema.nullable().optional(),
    rewrite: roleTargetSchema.nullable().optional(),
    utility: roleTargetSchema.nullable().optional(),
    audit: roleTargetSchema.nullable().optional(),
  })
  .optional();

const patchBodySchema = z.object({
  profile: z
    .object({
      id: z.string().trim().min(1).max(80),
      name: z.string().trim().min(1).max(80).optional(),
      preset: z.string().trim().max(40).optional(),
      protocol: protocolSchema.optional(),
      baseUrl: z.string().trim().min(1).max(500).optional(),
      model: z.string().trim().min(1).max(160).optional(),
      models: z.array(z.string().trim().min(1).max(160)).max(50).optional(),
      contextWindow: z.number().int().min(1024).max(4_000_000).optional(),
      maxOutputTokens: z.number().int().min(64).max(200_000).optional(),
      temperature: z.number().min(0).max(2).optional(),
      reasoningEffort: effortSchema.optional(),
      capabilities: capabilitiesSchema.optional(),
      allowLocalhost: z.boolean().optional(),
      enabled: z.boolean().optional(),
      apiKey: z.string().max(4000).optional(),
      clearApiKey: z.boolean().optional(),
    })
    .optional(),
  defaultProfileId: z.string().trim().min(1).nullable().optional(),
  roleAssignments: roleAssignmentsSchema,
});

function gatewayJsonError(error: unknown) {
  if (error instanceof ProviderGatewayError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
      { status: error.status },
    );
  }
  if (error instanceof z.ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_REQUEST",
          message: error.issues[0]?.message ?? "参数校验失败",
          details: error.issues,
        },
      },
      { status: 400 },
    );
  }
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } },
    { status: 500 },
  );
}

export async function GET() {
  try {
    const state = getAiProfilesState();
    return NextResponse.json({
      ...state,
      presets: BUILTIN_PROVIDER_PRESETS,
    });
  } catch (error) {
    return gatewayJsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = createBodySchema.parse(await request.json());
    const state = await createAiProfile(body);
    return NextResponse.json(
      {
        ...state,
        presets: BUILTIN_PROVIDER_PRESETS,
      },
      { status: 201 },
    );
  } catch (error) {
    return gatewayJsonError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = patchBodySchema.parse(await request.json());
    const state = await patchAiProfiles(body);
    return NextResponse.json({
      ...state,
      presets: BUILTIN_PROVIDER_PRESETS,
    });
  } catch (error) {
    return gatewayJsonError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    let profileId = searchParams.get("profileId")?.trim() ?? "";
    if (!profileId) {
      try {
        const parsed = z.object({ profileId: z.string().trim().min(1) }).parse(await request.json());
        profileId = parsed.profileId;
      } catch {
        return NextResponse.json(
          { error: { code: "INVALID_REQUEST", message: "缺少 profileId 参数" } },
          { status: 400 },
        );
      }
    }
    const state = deleteAiProfile(profileId);
    return NextResponse.json({
      ...state,
      presets: BUILTIN_PROVIDER_PRESETS,
    });
  } catch (error) {
    return gatewayJsonError(error);
  }
}
