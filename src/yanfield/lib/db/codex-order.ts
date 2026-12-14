import type { CodexGroup, CodexOrder } from "@/lib/editor/codex-order";
import { all, parseJson, run } from "./index";

/**
 * 写作台资料列表的顺序。
 *
 * 顺序只影响「资料」侧栏的排列，不改卡片内容，因此单独一张 `codex_order`
 * 表按 `(novel_id, group_key)` 存一个 id 数组；缺组的作品按自然顺序展示。
 */

/** 同组再存即覆盖，避免读改写之间产生重复行。 */
const UPSERT_ORDER = `INSERT INTO codex_order (novel_id, group_key, ids) VALUES (?, ?, ?)
  ON CONFLICT(novel_id, group_key) DO UPDATE SET ids = excluded.ids`;

interface OrderRow {
  group_key: CodexGroup;
  ids: string;
}

export function getCodexOrder(novelId: string): CodexOrder {
  const rows = all<OrderRow>("SELECT group_key, ids FROM codex_order WHERE novel_id = ?", [novelId]);
  const order: CodexOrder = {};
  for (const row of rows) order[row.group_key] = parseJson<string[]>(row.ids, []);
  return order;
}

export function saveCodexOrder(novelId: string, group: CodexGroup, ids: string[]): void {
  run(UPSERT_ORDER, [novelId, group, JSON.stringify(ids)]);
}
