import { extractJson } from "@/lib/ai/prompts";
import type { CharacterRole, ForeshadowStatus, LocationKind, WorldCategory } from "@/lib/types";

const WORLD_CATEGORY_VALUES: WorldCategory[] = ["power", "faction", "item", "rule", "history", "custom"];
const CHARACTER_ROLE_VALUES: CharacterRole[] = ["protagonist", "antagonist", "supporting", "mentor", "ensemble", "other"];
const FORESHADOW_STATUS_VALUES: ForeshadowStatus[] = ["planted", "advanced", "paid", "dropped"];
const LOCATION_KIND_VALUES: LocationKind[] = [
  "continent", "country", "region", "city", "town", "village", "building", "interior", "route", "wild", "other",
];

function lookupTable<T extends string>(values: T[], aliases: Array<[string, T]>): Map<string, T> {
  const table = new Map<string, T>();
  for (const value of values) table.set(value, value);
  for (const [alias, value] of aliases) table.set(alias, value);
  return table;
}

const CATEGORY_TABLE = lookupTable(WORLD_CATEGORY_VALUES, [
  ["势力", "faction"], ["组织", "faction"], ["物品", "item"], ["规则", "rule"], ["历史", "history"], ["力量", "power"], ["体系", "power"],
]);
const ROLE_TABLE = lookupTable(CHARACTER_ROLE_VALUES, [
  ["主角", "protagonist"], ["反派", "antagonist"], ["配角", "supporting"], ["导师", "mentor"], ["群像", "ensemble"], ["其他", "other"],
]);
const STATUS_TABLE = lookupTable(FORESHADOW_STATUS_VALUES, [
  ["已埋设", "planted"], ["埋设", "planted"], ["推进中", "advanced"], ["已回收", "paid"], ["已放弃", "dropped"],
]);
const PLACE_TABLE = lookupTable(LOCATION_KIND_VALUES, [
  ["大洲", "continent"], ["洲", "continent"], ["国家", "country"], ["国", "country"], ["王国", "country"], ["帝国", "country"],
  ["地区", "region"], ["区域", "region"], ["州", "region"], ["郡", "region"], ["城市", "city"], ["城", "city"], ["都城", "city"],
  ["京城", "city"], ["城镇", "town"], ["镇", "town"], ["村庄", "village"], ["村", "village"], ["建筑", "building"], ["室内", "interior"],
  ["道路", "route"], ["野外", "wild"], ["自然", "wild"],
]);
const KIND_TABLE = new Map<string, CodexKind>([
  ["character", "character"], ["角色", "character"], ["人物", "character"],
  ["foreshadow", "foreshadow"], ["伏笔", "foreshadow"],
  ["location", "location"], ["地点", "location"], ["场所", "location"], ["城市", "location"],
]);

export type CodexKind = "world" | "character" | "location" | "foreshadow";
export type CodexOp = "create" | "update";

export interface CodexRelation {
  ref: string;
  relation: string;
}

/** 资料助手一次提案里的一张卡。title 对角色就是姓名。 */
export interface CodexItem {
  ref: string;
  op: CodexOp;
  kind: CodexKind;
  id: string | null;
  parentRef: string | null;
  title: string;
  /** 模型没写分类时为 null，更新已有卡时不要用默认值覆盖。 */
  category: WorldCategory | null;
  summary: string;
  content: string;
  relation: string;
  role: CharacterRole | null;
  identity: string;
  personality: string;
  relatesTo: CodexRelation | null;
  description: string;
  status: ForeshadowStatus | null;
  notes: string;
  /** 地点卡的类型。世界卡不用。 */
  placeKind: LocationKind | null;
  picked: boolean;
}

export interface CodexReply {
  message: string;
  items: CodexItem[];
}

export interface CodexCatalogCard {
  id: string;
  kind: CodexKind;
  title: string;
}

export interface CodexCatalogInput {
  worlds: { id: string; parentId: string | null; title: string; category: string }[];
  characters: { id: string; name: string; role: string }[];
  foreshadows: { id: string; title: string; status: string }[];
  locations?: { id: string; parentId: string | null; name: string; kind: string }[];
}

export interface CodexTurn {
  role: "user" | "assistant";
  content: string;
}

export const CODEX_SYSTEM = `你是长篇小说项目的资料整理助手。作者会贴来一段世界观、人物、地点或伏笔材料，也可能用一句话让你修改上一版清单。
请只回复一个 JSON 对象，不要 Markdown 代码块，也不要额外说明：
{"message":"一两句给作者看的话","items":[{"ref":"lan","op":"create","kind":"world|location|character|foreshadow","id":null,"parentRef":null,"title":"","category":"faction|item|rule|history|power|custom","placeKind":"continent|country|region|city|town|village|building|interior|route|wild|other","summary":"","content":"","relation":"位于|相邻","role":"supporting","identity":"","personality":"","relatesTo":null,"description":"","status":"planted","notes":"","picked":true}]}
整理口径：
- 有正式名字的势力、组织、规则、物品、历史与力量体系各建一张世界卡。category 里没有“地理”；国家归入地点卡（placeKind=country），不要建成世界卡。凡有名字的大洲、国家、地区、城市、城镇、村庄、建筑、室内、道路或野外区域，各建一张地点卡（kind 填 location，placeKind 按行政或空间层级选择）。有名字的人物各建一张角色卡。没有明确情节作用的线索不必建伏笔卡。
- 道路、街巷、建筑和道具只有在牵动剧情（推进主线、承载伏笔或有特殊使用规则）时才建卡；一次性道具与普通过场场景不建。拿不准就先不建，在 message 里把名字列出来问作者是否需要建卡。地点卡的 summary 写初见印象，content 写声音、光线、气味与到达路线。
- 有名字或带明确悬念钩子（信物、暗号、身世、未兑现的约定等）的线索，每条建一张伏笔卡：kind 填 "foreshadow"，title 是伏笔标题，description 写「埋下了什么、准备如何收束」，notes 写提醒，status 从 planted / advanced / paid / dropped 中选。
- 只为材料或对话里确实出现过的线索建伏笔卡，不要凭空补造不存在的伏笔。
- parentRef 按空间层级填写：城市挂在国家下，街区挂在城市下，房间挂在建筑下。parentRef 只能指向另一张地点卡，不能指向势力卡；找不到合适上级就留空。两国接壤时 relation 写「相邻」。
- 气候、人口统计口径、里制与舆图绘制方式都写进国家卡的 content，不要另拆成「气候格局」「生计」之类子卡。
- 没有名字的路人不要建卡，把原句记在相关人物的 identity 字段里。
- 每张卡的 content 或 identity 只写材料中关于它自己的事实，不要把整段材料抄进每张卡，也不得编造没出现的人名、距离或制度。
- 目录里已经有同名卡时 op 填 update，id 用目录给出的 id，不要再新建一张。要挂到已有卡下时，parentRef 直接填该卡 id。
- 修改已有卡时只填需要改的字段。作者上一版清单里 picked 为 false 的条目不要重新放回，除非作者这次明确要求。
- 信息不足，或作者只是在提问时，items 留空数组，在 message 里只问一个最关键的问题。`;

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function mappedOr<T>(value: unknown, table: Map<string, T>, fallbackWhenUnknown: T | null): T | null {
  const text = trimmedText(value);
  if (!text) return null;
  return table.get(text) ?? fallbackWhenUnknown;
}

function placeKindValue(value: unknown): LocationKind | null {
  return mappedOr(value, PLACE_TABLE, null);
}

function kindValue(value: unknown): CodexKind {
  return KIND_TABLE.get(trimmedText(value)) ?? "world";
}

function relationValue(value: unknown): CodexRelation | null {
  const row = plainRecord(value);
  if (!row) return null;
  const ref = trimmedText(row.ref) || trimmedText(row.target) || trimmedText(row.name);
  const relation = trimmedText(row.relation);
  if (!ref || !relation) return null;
  return { ref, relation };
}

function parentRefOf(row: Record<string, unknown>): string | null {
  const candidate = trimmedText(row.parentRef) || trimmedText(row.parentId) || trimmedText(row.parent);
  return candidate || null;
}

function opOf(row: Record<string, unknown>): CodexOp {
  const raw = trimmedText(row.op);
  return raw === "update" || raw === "更新" ? "update" : "create";
}

function codexItemFrom(row: Record<string, unknown>, position: number): CodexItem | null {
  const title = trimmedText(row.title) || trimmedText(row.name);
  if (!title) return null;
  return {
    ref: trimmedText(row.ref) || `n${position + 1}`,
    op: opOf(row),
    kind: kindValue(row.kind),
    id: trimmedText(row.id) || null,
    parentRef: parentRefOf(row),
    title,
    category: mappedOr(row.category, CATEGORY_TABLE, "custom"),
    summary: trimmedText(row.summary),
    content: trimmedText(row.content),
    relation: trimmedText(row.relation),
    role: mappedOr(row.role, ROLE_TABLE, "supporting"),
    identity: trimmedText(row.identity),
    personality: trimmedText(row.personality),
    relatesTo: relationValue(row.relatesTo),
    description: trimmedText(row.description),
    status: mappedOr(row.status, STATUS_TABLE, "planted"),
    notes: trimmedText(row.notes),
    placeKind: placeKindValue(row.placeKind) ?? placeKindValue(row.locationKind),
    picked: row.picked !== false,
  };
}

/** 从模型输出里取出说明和卡片清单。解析失败返回 null。 */
export function parseCodexReply(text: string): CodexReply | null {
  const record = plainRecord(extractJson<unknown>(text));
  if (!record) return null;
  const rows = Array.isArray(record.items) ? record.items : [];
  const items: CodexItem[] = [];
  for (let position = 0; position < rows.length; position += 1) {
    const row = plainRecord(rows[position]);
    if (!row) continue;
    const item = codexItemFrom(row, position);
    if (item) items.push(item);
  }
  const message = trimmedText(record.message);
  if (!message && items.length === 0) return null;
  return { message, items };
}

function uniqueRef(ref: string, taken: Set<string>, nextCount: number): string {
  if (!taken.has(ref)) return ref;
  return `${ref}-${nextCount + 1}`;
}

function cleanInputItems(items: CodexItem[]): CodexItem[] {
  const takenRefs = new Set<string>();
  const cleaned: CodexItem[] = [];
  for (const item of items) {
    const title = item.title.trim();
    if (!title) continue;
    const preferredRef = item.ref.trim() || title;
    const ref = uniqueRef(preferredRef, takenRefs, cleaned.length);
    takenRefs.add(ref);
    const relation = item.relation.trim();
    const blocksParent = (item.kind === "world" || item.kind === "location") && relation.includes("相邻");
    cleaned.push({
      ...item,
      ref,
      title,
      relation,
      parentRef: blocksParent ? null : item.parentRef,
    });
  }
  return cleaned;
}

function sameScopeKey(kind: CodexKind, title: string): string {
  return `${kind}:${title}`;
}

function resolveParentRefs(items: CodexItem[], catalog: CodexCatalogCard[]): CodexItem[] {
  const refSet = new Set(items.map((item) => item.ref));
  const sameScopeByTitle = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "world" || item.kind === "location") sameScopeByTitle.set(sameScopeKey(item.kind, item.title), item.ref);
  }
  const catalogParentByTitle = new Map<string, string>();
  for (const card of catalog) {
    if (card.kind === "world" || card.kind === "location") catalogParentByTitle.set(sameScopeKey(card.kind, card.title), card.id);
  }
  return items.map((item) => {
    if (item.kind !== "world" && item.kind !== "location") return item;
    if (!item.parentRef || refSet.has(item.parentRef)) return item;
    const titleMatch = sameScopeByTitle.get(sameScopeKey(item.kind, item.parentRef));
    if (titleMatch) return { ...item, parentRef: titleMatch };
    const catalogMatch = catalogParentByTitle.get(sameScopeKey(item.kind, item.parentRef));
    return catalogMatch ? { ...item, parentRef: catalogMatch } : item;
  });
}

function resolveUpdateTargets(items: CodexItem[], catalog: CodexCatalogCard[]): CodexItem[] {
  const catalogByKey = new Map<string, CodexCatalogCard>();
  for (const card of catalog) catalogByKey.set(sameScopeKey(card.kind, card.title), card);
  const committedIds = new Set<string>();
  return items.map((item) => {
    if (item.op === "update" && item.id) {
      committedIds.add(item.id);
      return item;
    }
    const match = catalogByKey.get(sameScopeKey(item.kind, item.title));
    if (!match || committedIds.has(match.id)) return { ...item, op: "create", id: null };
    committedIds.add(match.id);
    return { ...item, op: "update", id: match.id };
  });
}

/** 同名已有卡改为更新；相邻不挂父级；parentRef 写成标题时改成 ref。 */
export function prepareCodexItems(items: CodexItem[], catalog: CodexCatalogCard[]): CodexItem[] {
  const cleaned = cleanInputItems(items);
  const linked = resolveParentRefs(cleaned, catalog);
  return resolveUpdateTargets(linked, catalog);
}

function parentsBeforeChildren(items: CodexItem[]): CodexItem[] {
  const byRef = new Map<string, CodexItem>();
  for (const item of items) {
    if (!byRef.has(item.ref)) byRef.set(item.ref, item);
  }
  const settled = new Set<string>();
  const output: CodexItem[] = [];
  const walk = (item: CodexItem, ancestry: Set<string>): void => {
    if (settled.has(item.ref) || ancestry.has(item.ref)) return;
    ancestry.add(item.ref);
    if (item.parentRef) {
      const parent = byRef.get(item.parentRef);
      if (parent) walk(parent, ancestry);
    }
    ancestry.delete(item.ref);
    settled.add(item.ref);
    output.push(item);
  };
  for (const item of items) walk(item, new Set<string>());
  return output;
}

/** 先写父级世界卡和地点卡，再写角色和伏笔。 */
export function orderedCodexItems(items: CodexItem[]): CodexItem[] {
  const picked = items.filter((item) => item.picked);
  const report: CodexItem[] = [];
  report.push(...parentsBeforeChildren(picked.filter((item) => item.kind === "world")));
  report.push(...parentsBeforeChildren(picked.filter((item) => item.kind === "location")));
  report.push(...picked.filter((item) => item.kind === "character"));
  report.push(...picked.filter((item) => item.kind === "foreshadow"));
  return report;
}

function firstItemByRef(items: CodexItem[]): Map<string, CodexItem> {
  const index = new Map<string, CodexItem>();
  for (const item of items) {
    if (!index.has(item.ref)) index.set(item.ref, item);
  }
  return index;
}

function collectDescendants(items: CodexItem[], rootRef: string): Set<string> {
  const affected = new Set<string>([rootRef]);
  const pending = [rootRef];
  while (pending.length > 0) {
    const parentRef = pending.pop();
    if (parentRef === undefined) break;
    for (const item of items) {
      if (item.parentRef === parentRef && !affected.has(item.ref)) {
        affected.add(item.ref);
        pending.push(item.ref);
      }
    }
  }
  return affected;
}

function collectAncestors(byRef: Map<string, CodexItem>, ref: string): Set<string> {
  const affected = new Set<string>([ref]);
  let current = byRef.get(ref);
  while (current?.parentRef) {
    const parent = byRef.get(current.parentRef);
    if (!parent) break;
    affected.add(parent.ref);
    current = parent;
  }
  return affected;
}

export function setCodexPicked(items: CodexItem[], ref: string, picked: boolean): CodexItem[] {
  const affected = picked ? collectAncestors(firstItemByRef(items), ref) : collectDescendants(items, ref);
  return items.map((item) => (affected.has(item.ref) ? { ...item, picked } : item));
}

function catalogLines<T>(rows: T[] | undefined, limit: number, format: (row: T) => string): string {
  const lines = (rows ?? []).slice(0, limit).map(format);
  return lines.length > 0 ? lines.join("\n") : "（无）";
}

export function formatCodexCatalog(input: CodexCatalogInput): string {
  const blocks: Array<[string, string]> = [
    ["世界", catalogLines(input.worlds, 80, (item) => `- id=${item.id} parent=${item.parentId ?? ""} title=${item.title} category=${item.category}`)],
    ["地点", catalogLines(input.locations, 80, (item) => `- id=${item.id} parent=${item.parentId ?? ""} name=${item.name} kind=${item.kind}`)],
    ["角色", catalogLines(input.characters, 80, (item) => `- id=${item.id} name=${item.name} role=${item.role}`)],
    ["伏笔", catalogLines(input.foreshadows, 40, (item) => `- id=${item.id} title=${item.title} status=${item.status}`)],
  ];
  return blocks.map(([heading, body]) => `${heading}：\n${body}`).join("\n");
}

/** 写进提示词的正文节选上限（字符）。约两千字，足够模型定位人物和设定。 */
export const CODEX_CONTEXT_LIMIT = 2000;

/** 把正文节选裁到提示词上限；超出时保留开头并明确标注已截断。 */
export function truncateCodexContext(text: string, limit: number = CODEX_CONTEXT_LIMIT): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit)}…（已截断）`;
}

function dialogTranscript(history: CodexTurn[]): string {
  return history
    .slice(-6)
    .map((turn) => `${turn.role === "assistant" ? "助手" : "作者"}：${turn.content.slice(0, 4000)}`)
    .join("\n");
}

export function buildCodexUserPrompt(input: {
  catalog: string;
  history: CodexTurn[];
  draft: CodexItem[];
  message: string;
  /** 当前章节正文节选；为空时提示词里不出现正文段（保持旧行为）。 */
  contextText?: string;
}): string {
  const transcript = dialogTranscript(input.history);
  const pendingDraft = input.draft.length > 0 ? JSON.stringify(input.draft) : "（无）";
  const excerpt = truncateCodexContext(input.contextText ?? "");
  const parts: string[] = ["这是资料整理。", `【已有卡片】\n${input.catalog}`];
  if (excerpt) parts.push(`【当前章节正文节选】\n${excerpt}`);
  parts.push(`【对话】\n${transcript || "（无）"}`);
  parts.push(`【上一份待写入清单】\n${pendingDraft}`);
  parts.push(`【作者这次说】\n${input.message.trim()}`);
  return parts.join("\n\n");
}

/** 世界卡要写入的父级。undefined 表示这次不改父级。 */
export function codexParentId(item: CodexItem, ids: ReadonlyMap<string, string>): string | null | undefined {
  if (item.kind !== "world" && item.kind !== "location") return undefined;
  if (item.parentRef) {
    if (ids.has(item.parentRef)) return ids.get(item.parentRef) ?? null;
    return item.parentRef;
  }
  if (item.relation.includes("相邻") || item.op === "create") return null;
  return undefined;
}
