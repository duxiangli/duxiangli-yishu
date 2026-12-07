/**
 * A-3 本书编审手册（BookAgentPlaybook）持久化与 Zone A 确定性序列化：
 * - 落盘路径：<dataDir>/books/<novelId>/agent-playbook.json（严格复用安全路径校验，零密钥）；
 * - 保存时递增 Per-Book memory.db 的 schema_meta.static_zone_version；
 * - 非空时确定性序列化为「本书编审铁律」稳态注入 systemStaticPrefix（Zone A）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import fs from "node:fs";
import { z } from "zod";
import { bookMemoryDir, getBookMemoryDb, hasBookMemoryDb } from "@/lib/memory/db";
import { assertSafeId, atomicWriteJsonFile, resolveWithinRoot } from "@/lib/memory/fs-safe";
import type { BookAgentPlaybook } from "./types";

const stringListSchema = z
  .array(z.string().trim().min(1).max(160))
  .max(40)
  .default([]);

export const bookAgentPlaybookInputSchema = z.object({
  povRule: z.enum(["unlimited", "limited_third", "first_person"]).default("unlimited"),
  activePovGuard: z.boolean().default(false),
  styleDos: stringListSchema,
  styleDonts: stringListSchema,
  forbiddenTerms: z.array(z.string().trim().min(1).max(60)).max(80).default([]),
  pinnedDecisions: stringListSchema,
});

export type BookAgentPlaybookInput = z.infer<typeof bookAgentPlaybookInputSchema>;

export function defaultBookAgentPlaybook(): BookAgentPlaybook {
  return {
    version: 1,
    povRule: "unlimited",
    activePovGuard: false,
    styleDos: [],
    styleDonts: [],
    forbiddenTerms: [],
    pinnedDecisions: [],
    updatedAt: "",
  };
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const s = raw.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function bookPlaybookPath(novelId: string): string {
  const safeId = assertSafeId(novelId, "novelId");
  return resolveWithinRoot(bookMemoryDir(safeId), "agent-playbook.json");
}

export function readBookAgentPlaybook(novelId: string): BookAgentPlaybook {
  const filePath = bookPlaybookPath(novelId);
  if (!fs.existsSync(filePath)) return defaultBookAgentPlaybook();
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<BookAgentPlaybook>;
    const parsed = bookAgentPlaybookInputSchema.safeParse(raw);
    if (!parsed.success) return defaultBookAgentPlaybook();
    return {
      version: typeof raw.version === "number" && raw.version >= 1 ? raw.version : 1,
      povRule: parsed.data.povRule,
      activePovGuard: parsed.data.activePovGuard,
      styleDos: dedupeStrings(parsed.data.styleDos),
      styleDonts: dedupeStrings(parsed.data.styleDonts),
      forbiddenTerms: dedupeStrings(parsed.data.forbiddenTerms),
      pinnedDecisions: dedupeStrings(parsed.data.pinnedDecisions),
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    };
  } catch {
    return defaultBookAgentPlaybook();
  }
}

function bumpBookStaticZoneVersion(novelId: string): number | null {
  if (!hasBookMemoryDb(novelId)) return null;
  const db = getBookMemoryDb(novelId);
  const now = new Date().toISOString();
  const row = db
    .prepare("SELECT value FROM schema_meta WHERE key = 'static_zone_version'")
    .get() as { value?: string } | undefined;
  const cur = Number.parseInt(row?.value ?? "1", 10);
  const next = Number.isFinite(cur) && cur >= 1 ? cur + 1 : 2;
  db.prepare(
    `INSERT INTO schema_meta (key, value, updated_at)
     VALUES ('static_zone_version', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(String(next), now);
  return next;
}

export function saveBookAgentPlaybook(
  novelId: string,
  input: Partial<BookAgentPlaybookInput>,
): { playbook: BookAgentPlaybook; staticZoneVersion: number | null } {
  const current = readBookAgentPlaybook(novelId);
  const merged = bookAgentPlaybookInputSchema.parse({
    povRule: input.povRule ?? current.povRule,
    activePovGuard: input.activePovGuard ?? current.activePovGuard,
    styleDos: input.styleDos ?? current.styleDos,
    styleDonts: input.styleDonts ?? current.styleDonts,
    forbiddenTerms: input.forbiddenTerms ?? current.forbiddenTerms,
    pinnedDecisions: input.pinnedDecisions ?? current.pinnedDecisions,
  });

  const playbook: BookAgentPlaybook = {
    version: current.version,
    povRule: merged.povRule,
    activePovGuard: merged.activePovGuard,
    styleDos: dedupeStrings(merged.styleDos),
    styleDonts: dedupeStrings(merged.styleDonts),
    forbiddenTerms: dedupeStrings(merged.forbiddenTerms),
    pinnedDecisions: dedupeStrings(merged.pinnedDecisions),
    updatedAt: new Date().toISOString(),
  };

  atomicWriteJsonFile(bookPlaybookPath(novelId), playbook);
  const staticZoneVersion = bumpBookStaticZoneVersion(novelId);
  return { playbook, staticZoneVersion };
}

export function isPlaybookEmpty(playbook: BookAgentPlaybook): boolean {
  return (
    playbook.povRule === "unlimited" &&
    !playbook.activePovGuard &&
    playbook.styleDos.length === 0 &&
    playbook.styleDonts.length === 0 &&
    playbook.forbiddenTerms.length === 0 &&
    playbook.pinnedDecisions.length === 0
  );
}

const POV_LABEL: Record<BookAgentPlaybook["povRule"], string> = {
  unlimited: "不限视角",
  limited_third: "第三人称限制视角",
  first_person: "第一人称视角",
};

/**
 * 确定性字段排序序列化为「本书编审铁律」稳态段落，供 Zone A 字节级缓存命中。
 */
export function serializePlaybookToZoneA(playbook: BookAgentPlaybook): string {
  if (isPlaybookEmpty(playbook)) return "";
  const lines: string[] = ["【本书编审铁律】"];
  lines.push(`- 叙事视角规则：${POV_LABEL[playbook.povRule]}${playbook.activePovGuard ? "（严格禁止非 POV 角色心理越界）" : ""}`);
  if (playbook.styleDos.length > 0) {
    lines.push(`- 文风铁律：${playbook.styleDos.join("；")}`);
  }
  if (playbook.styleDonts.length > 0) {
    lines.push(`- 绝对禁区：${playbook.styleDonts.join("；")}`);
  }
  if (playbook.forbiddenTerms.length > 0) {
    lines.push(`- 违和禁用词：${playbook.forbiddenTerms.join("、")}`);
  }
  if (playbook.pinnedDecisions.length > 0) {
    lines.push(`- 长期编审备注：${playbook.pinnedDecisions.join("；")}`);
  }
  return lines.join("\n");
}

export function appendPlaybookToZoneA(
  zoneAPrefix: string | undefined,
  playbook: BookAgentPlaybook,
): string | undefined {
  const block = serializePlaybookToZoneA(playbook);
  if (!block) return zoneAPrefix;
  if (!zoneAPrefix?.trim()) return block;
  if (zoneAPrefix.includes("【本书编审铁律】")) return zoneAPrefix;
  return `${zoneAPrefix.trim()}\n\n${block}`;
}
