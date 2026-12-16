/**
 * 易书写作台的英文词典。
 *
 * 键是调用处书写的中文原文；缺译时回退中文而不是裸键。条目按产品功能域分片，
 * 同键出现在多个分片时以后出现的为准，因此分片合并顺序必须保持稳定。
 * 当句子依赖 params.count 时值可为 `{ one, other }`；`{name}` 占位符需与中文键一致。
 */
import type { TranslateValue } from "./core";
import { common } from "./en/common";
import { library } from "./en/library";
import { editor } from "./en/editor";
import { ai } from "./en/ai";
import { settings } from "./en/settings";
import { cards } from "./en/cards";
import { outline } from "./en/outline";
import { archives } from "./en/archives";
import { landing } from "./en/landing";
import { presets } from "./en/presets";
import { server } from "./en/server";
import { universe } from "./en/universe";
import { review } from "./en/review";
import { mcp } from "./en/mcp";
import { sandbox } from "./en/sandbox";
import { exportUi } from "./en/export";
import { statsUi } from "./en/stats";
import { memes } from "./en/memes";
import { importUi } from "./en/import";
import { mobile } from "./en/mobile";

/** 分片合并顺序：后出现的分片覆盖同键的前值。 */
const AREA_SHARDS: ReadonlyArray<Record<string, TranslateValue>> = [
  common,
  library,
  editor,
  ai,
  settings,
  cards,
  outline,
  archives,
  landing,
  presets,
  server,
  universe,
  review,
  mcp,
  sandbox,
  exportUi,
  statsUi,
  memes,
  importUi,
  mobile,
];

function combineShards(shards: ReadonlyArray<Record<string, TranslateValue>>): Record<string, TranslateValue> {
  const combined: Record<string, TranslateValue> = {};
  for (const shard of shards) Object.assign(combined, shard);
  return combined;
}

export const en: Record<string, TranslateValue> = combineShards(AREA_SHARDS);
