/**
 * REST 路由公共输入层：请求体、字段类型收敛、查询参数与枚举标签白名单。
 *
 * 类型解析采用注册表驱动（`COERCERS`）：新增字段类型只需登记一个转换器，
 * 不需要改动 `pickFields` 的分发结构。
 */
import { ApiError as RouteFailure, readJson } from "@/lib/api-utils";
import { AGENTS, AI_FEATURE_LABEL, ARCHIVE_STATUS_LABEL, CHAPTER_STATUS_LABEL, CHARACTER_ROLE_LABEL, CUSTOM_AGENT, FORESHADOW_STATUS_LABEL, NOVEL_STATUS_LABEL, WORLD_CATEGORY_LABEL, WORLD_IMPORTANCE_LABEL } from "@/lib/types";
import type { AgentId } from "@/lib/types";

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const rejected = (key: string, reason: string): RouteFailure => new RouteFailure(`字段 ${key} ${reason}`, 400);

/* ------------------------------ 基础转换器 ------------------------------ */

const textValue = (input: unknown, key: string): string => {
  if (typeof input !== "string") throw rejected(key, "必须是字符串");
  return input;
};

const finiteNumber = (input: unknown, key: string): number => {
  const candidate =
    typeof input === "number"
      ? input
      : typeof input === "string" && input.trim().length > 0
        ? Number(input)
        : Number.NaN;
  if (!Number.isFinite(candidate)) throw rejected(key, "必须是数字");
  return candidate;
};

const truthValue = (input: unknown, key: string): boolean => {
  if (typeof input === "boolean") return input;
  if (input === 1 || input === "1" || input === "true") return true;
  if (input === 0 || input === "0" || input === "false") return false;
  throw rejected(key, "必须是布尔值");
};

const textArray = (input: unknown, key: string): string[] => {
  const valid = Array.isArray(input) && input.every((entry) => typeof entry === "string");
  if (!valid) throw rejected(key, "必须是字符串数组");
  return input as string[];
};

const jsonValue = (input: unknown, key: string): unknown => {
  try {
    JSON.stringify(input);
  } catch {
    throw rejected(key, "必须是可序列化的 JSON 值");
  }
  return input;
};

export type FieldType = "str" | "num" | "bool" | "str|null" | "num|null" | "str[]" | "obj" | "json";
export type FieldSpec = Record<string, FieldType>;

type Coercer = (input: unknown, key: string) => unknown;

/** 字段类型 → 转换器；`null` 联合类型仅在字面量 null 时短路。 */
const COERCERS: Readonly<Record<FieldType, Coercer>> = {
  str: textValue,
  num: finiteNumber,
  bool: truthValue,
  "str|null": (input, key) => (input === null ? null : textValue(input, key)),
  "num|null": (input, key) => (input === null ? null : finiteNumber(input, key)),
  "str[]": textArray,
  obj: (input, key) => {
    if (!isObject(input)) throw rejected(key, "必须是对象");
    return input;
  },
  json: jsonValue,
};

/* ------------------------------ 请求体 ------------------------------ */

/** 读取 JSON body：空 body 或非对象 → 400 */
export async function readBody(request: Request): Promise<Json> {
  const parsed = await readJson<unknown>(request);
  if (!isObject(parsed) || Object.keys(parsed).length === 0) {
    throw new RouteFailure("请求体不能为空", 400);
  }
  return parsed;
}

/** 读取可选 JSON body：空 body 视为 {} */
export async function readOptionalBody(request: Request): Promise<Json> {
  const parsed = await readJson<unknown>(request);
  if (parsed === null || parsed === undefined) return {};
  if (!isObject(parsed)) throw new RouteFailure("请求体必须是 JSON 对象", 400);
  return parsed;
}

/* ------------------------------ 同步 ID 直通 ------------------------------ */

const SYNC_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 跨端同步创建时的可选 ID 直通：undefined = 未传（服务端生成）；
 * null = 格式非法；字符串 = 校验通过的调用方 ID（保持双端 ID 一致，免 idmap）。
 */
export function optionalSyncId(body: Json): string | null | undefined {
  if (!("id" in body) || body.id === undefined) return undefined;
  const candidate = body.id;
  if (typeof candidate !== "string" || !SYNC_ID_SHAPE.test(candidate)) return null;
  return candidate;
}

/* ------------------------------ 字段白名单 ------------------------------ */

/** 按 spec 从 body 中拾取字段并强校验类型（未传字段不出现） */
export function pickFields<T extends object = Record<string, unknown>>(body: Json, spec: FieldSpec): Partial<T> {
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(spec)) {
    const raw = body[key];
    if (raw === undefined) continue;
    const coerce = COERCERS[spec[key]];
    if (!coerce) continue;
    output[key] = coerce(raw, key);
  }
  return output as Partial<T>;
}

/** 必填非空字符串（自动 trim） */
export function requireString(body: Json, key: string, label = key): string {
  const raw = body[key];
  if (typeof raw !== "string" || raw.trim() === "") throw new RouteFailure(`${label}不能为空`, 400);
  return raw.trim();
}

/** 可选字符串（不 trim，保留用户输入） */
export function optionalString(body: Json, key: string): string | undefined {
  const raw = body[key];
  if (raw === undefined) return undefined;
  return textValue(raw, key);
}

/** 可选枚举字段 */
export function pickEnum<T extends string>(
  body: Json,
  key: string,
  allowed: readonly T[],
  label = key,
): T | undefined {
  const raw = body[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !allowed.includes(raw as T)) {
    throw new RouteFailure(`${label}取值不合法`, 400);
  }
  return raw as T;
}

/** 必填非空数组（元素类型由调用方校验） */
export function requireArray(body: Json, key: string, label = key): unknown[] {
  const raw = body[key];
  if (!Array.isArray(raw) || raw.length === 0) throw new RouteFailure(`${label}不能为空`, 400);
  return raw;
}

/* ------------------------------ 查询参数 ------------------------------ */

export function queryParam(request: Request, key: string): string | undefined {
  const raw = new URL(request.url).searchParams.get(key);
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

export function requireQueryParam(request: Request, key: string, label = key): string {
  const value = queryParam(request, key);
  if (!value) throw new RouteFailure(`缺少查询参数 ${label}`, 400);
  return value;
}

/* ------------------------------ 枚举常量 ------------------------------ */

const labelKeys = <T extends string>(labels: Record<T, string>): T[] => Object.keys(labels) as T[];

export const NOVEL_STATUSES = labelKeys(NOVEL_STATUS_LABEL);
export const CHAPTER_STATUSES = labelKeys(CHAPTER_STATUS_LABEL);
export const CHARACTER_ROLES = labelKeys(CHARACTER_ROLE_LABEL);
export const WORLD_CATEGORIES = labelKeys(WORLD_CATEGORY_LABEL);
export const WORLD_IMPORTANCES = labelKeys(WORLD_IMPORTANCE_LABEL);
export const FORESHADOW_STATUSES = labelKeys(FORESHADOW_STATUS_LABEL);
export const ARCHIVE_STATUSES = labelKeys(ARCHIVE_STATUS_LABEL);
export const AI_FEATURES = labelKeys(AI_FEATURE_LABEL);
export const AGENT_IDS = [...AGENTS.map((item) => item.id), CUSTOM_AGENT.id] as AgentId[];
