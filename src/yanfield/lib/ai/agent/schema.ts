import { z } from "zod";
import type { EntityKind, Fields } from "./types";

const TEXT_LIMIT = 100000;
const LIST_ITEM_LIMIT = 5000;
const LIST_LENGTH_LIMIT = 100;
const NAME_LIMIT = 200;

const longText = z.string().max(TEXT_LIMIT);
const requiredName = z.string().trim().min(1).max(NAME_LIMIT);
const textList = z.array(z.string().max(LIST_ITEM_LIMIT)).max(LIST_LENGTH_LIMIT);
const tension = z.enum(["low", "medium", "high"]);
const importance = z.enum(["high", "medium", "low"]);

const sceneSchema = z.object({
  id: z.string(),
  title: longText,
  summary: longText,
  purpose: longText,
  emotion: longText,
  characters: textList.describe("Names as the author writes them. Use names in this text field."),
  location: longText.describe("Place name as the author writes it. Use the name in this text field."),
});

const chapterFields = z.object({
  title: requiredName,
  content: longText,
  summary: longText,
  notes: longText,
  volumeId: z.string().nullable(),
  orderIndex: z.number().int().nonnegative(),
});

const blueprintFields = z.object({
  goal: longText,
  pov: longText,
  conflict: longText,
  emotionalArc: longText,
  scenes: z.array(sceneSchema).max(30),
  plotPoints: textList,
  hooks: textList,
  suspense: tension,
  twist: tension,
  targetWords: z.number().int().min(100).max(20000),
  notes: longText,
});

const characterFields = z.object({
  name: requiredName,
  aliases: textList,
  role: z.enum(["protagonist", "antagonist", "supporting", "mentor", "ensemble", "other"]),
  gender: longText,
  age: longText,
  identity: longText,
  appearance: longText,
  personality: longText,
  goals: longText,
  secrets: longText,
  arc: longText,
  speechStyle: longText,
  currentState: longText,
  tags: textList,
});

const worldFields = z.object({
  title: requiredName,
  category: z.enum(["power", "faction", "item", "rule", "history", "custom"]),
  importance,
  parentId: z.string().nullable(),
  summary: longText,
  content: longText,
  tags: textList,
});

const locationFields = z.object({
  name: requiredName,
  aliases: textList,
  kind: z.enum([
    "continent", "country", "region", "city", "town", "village", "building", "interior", "route", "wild", "other",
  ]),
  importance,
  parentId: z.string().nullable(),
  summary: longText,
  sensory: longText,
  layout: longText,
  occupants: longText,
  rules: longText,
  storyRole: longText,
  currentState: longText,
  tags: textList,
});

const foreshadowFields = z.object({
  title: requiredName,
  description: longText,
  notes: longText,
  status: z.enum(["planted", "advanced", "paid", "dropped"]),
});

const outlineFields = z.object({
  premise: longText,
  theme: longText,
  tone: longText,
  mainPlot: longText,
  subplots: textList,
  characterArcs: z.array(z.object({ character: longText, arc: longText })),
  worldRules: textList,
  ending: longText,
  hooks: textList,
});

const volumeOutlineFields = z.object({
  summary: longText,
  arcGoal: longText,
  keyEvents: textList,
  foreshadowPlan: textList,
});

export const patchSchemas = {
  chapter: z.object(chapterFields.shape).partial().strict(),
  blueprint: z.object(blueprintFields.shape).partial().strict(),
  character: z.object(characterFields.shape).partial().strict(),
  world: z.object(worldFields.shape).partial().strict(),
  location: z.object(locationFields.shape).partial().strict(),
  foreshadow: z.object(foreshadowFields.shape).partial().strict(),
  outline: z.object(outlineFields.shape).partial().strict(),
  "volume-outline": z.object(volumeOutlineFields.shape).partial().strict(),
} satisfies Record<EntityKind, z.ZodType>;

export function validatePatch(kind: EntityKind, value: unknown): Fields {
  const parsed = patchSchemas[kind].parse(value) as Fields;
  if (Object.keys(parsed).length === 0) throw new Error("没有可修改的字段");
  return parsed;
}

/** AI prose is always plain text. Never accept executable HTML from a model. */
export function proseHtml(value: string): string {
  const escape = (line: string) => line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return value
    .trim()
    .split(/\n+/)
    .filter((line) => line.length > 0)
    .map((line) => `<p>${escape(line)}</p>`)
    .join("");
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((left, right) => left.localeCompare(right));
  const ordered: Record<string, unknown> = {};
  for (const key of keys) ordered[key] = sortValue(record[key]);
  return ordered;
}

export function sameFields(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortValue(a)) === JSON.stringify(sortValue(b));
}
