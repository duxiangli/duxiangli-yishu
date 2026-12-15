import type { FieldSpec, FieldType } from "./http";

const LOCATION_FIELD_ENTRIES: ReadonlyArray<readonly [string, FieldType]> = [
  ["name", "str"],
  ["aliases", "str[]"],
  ["kind", "str"],
  ["importance", "str"],
  ["parentId", "str|null"],
  ["summary", "str"],
  ["sensory", "str"],
  ["layout", "str"],
  ["occupants", "str"],
  ["rules", "str"],
  ["storyRole", "str"],
  ["currentState", "str"],
  ["tags", "str[]"],
  ["aiVisible", "bool"],
  ["revealAtChapter", "num|null"],
  ["pinned", "bool"],
];

export const LOCATION_FIELDS: FieldSpec = Object.fromEntries(LOCATION_FIELD_ENTRIES);
