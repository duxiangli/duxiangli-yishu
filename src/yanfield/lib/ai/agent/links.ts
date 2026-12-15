import type { EntityKind } from "./types";

export type AgentLinkKind = "chapter" | "volume" | "world" | "location";

export interface LinkField {
  kind: AgentLinkKind;
  label: string;
}

const LINK_RULES: ReadonlyArray<{
  owner: EntityKind;
  aliases: Readonly<Record<string, LinkField>>;
}> = [
  { owner: "chapter", aliases: { volumeId: { kind: "volume", label: "所属卷" } } },
  { owner: "world", aliases: { parentId: { kind: "world", label: "所属设定" } } },
  { owner: "location", aliases: { parentId: { kind: "location", label: "上级地点" } } },
  {
    owner: "foreshadow",
    aliases: {
      plantedChapterId: { kind: "chapter", label: "埋设章节" },
      payoffChapterId: { kind: "chapter", label: "回收章节" },
    },
  },
];

const LINK_INDEX = new Map<string, LinkField>();
for (const rule of LINK_RULES) {
  for (const [field, spec] of Object.entries(rule.aliases)) {
    LINK_INDEX.set(`${rule.owner}.${field}`, { ...spec });
  }
}

export function agentLinkField(kind: EntityKind, field: string): LinkField | undefined {
  const found = LINK_INDEX.get(`${kind}.${field}`);
  return found ? { ...found } : undefined;
}

export function agentLinkKey(kind: AgentLinkKind, id: string): string {
  return `${kind}:${id}`;
}
