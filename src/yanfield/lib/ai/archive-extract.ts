import type * as types from "@/lib/types";

const FLOOR_TOKENS = 4096;
const CEILING_TOKENS = 16384;

/** 档案抽取业务数据（章节关联等元数据由外层补充）。 */
export type ArchivePayload = Pick<
  types.StoryArchive,
  | "conflicts"
  | "foreshadows"
  | "timeline"
  | "ledger"
  | "settingStates"
  | "characterStates"
  | "chapterSummary"
>;

function stepBudget(retryIndex: number, userCap: number): number {
  if (userCap > 0) return userCap;
  const grown = FLOOR_TOKENS * (retryIndex + 1);
  return grown > CEILING_TOKENS ? CEILING_TOKENS : grown;
}

/** 计算档案 JSON 的最大输出 token 数；思考模型的推理同样计入该额度。 */
export function archiveOutputBudget(
  modelMax?: number,
  retryIndex = 0,
  userCap = 0,
): number {
  const ceiling = stepBudget(retryIndex, userCap);
  if (typeof modelMax === "number" && modelMax > 0) {
    return modelMax < ceiling ? modelMax : ceiling;
  }
  if (userCap > 0) return userCap;
  return ceiling < FLOOR_TOKENS ? FLOOR_TOKENS : ceiling;
}

export const MANUAL_ARCHIVE_RULES = `本章档案此前由作者亲手修改，见下方【作者校订的档案】；作者写下的每个字段都应视作准确：
- 凡是作者填过的条目，请照原样保留下来，不可删掉或改写；同一个角色、设定、资源或伏笔沿用作者的表述，只把作者没填的字段补全。
- 正文里出现而作者修订稿尚未收录的新事实，照常补充即可。
- 万一作者的校订和正文明显冲突：保留作者版本，并向 conflicts 追加一条记录，topic 填「档案与正文不一致：<要点>」，detail 摘录正文原句，另外注明「档案已按你的校订保留，请同步修改正文」。`;

/** 返回档案篇幅约束；重试场景下收紧条目数与字数。 */
export function archiveLengthRules(retrying: boolean): string {
  if (retrying) {
    return "上一轮因篇幅过长被截断，本次请精简输出：chapterSummary 限制 80 字；各数组最多收录 6 条；单个字段限 30 字以内，写出要点即可，别整段照抄原文。";
  }
  return "本章档案请控制长度：chapterSummary 限制 150 字；各数组最多收录 12 条；单个字段限 60 字以内，写出要点即可，别整段照抄原文。";
}

const ARCHIVE_FIELDS = [
  "chapterSummary",
  "characterStates",
  "settingStates",
  "ledger",
  "timeline",
  "foreshadows",
  "conflicts",
] as const;

function orderedPayload(source: ArchivePayload): ArchivePayload {
  const pairs = ARCHIVE_FIELDS.map((field) => [field, source[field]] as const);
  return Object.fromEntries(pairs) as ArchivePayload;
}

const MANUAL_PREFIX = "【作者校订的档案】\n";

export function manualArchiveBlock(authored: ArchivePayload): string {
  const encoded = JSON.stringify(orderedPayload(authored));
  return MANUAL_PREFIX + encoded;
}

const textOrBlank = (input: string | undefined): string => (input ? input.trim() : "");

function isBlankField(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return value.trim().length === 0;
}

type MutableFields = { [key: string]: unknown };

function mergeByKey<T extends object>(
  authored: T[],
  generated: T[],
  keyFor: (entry: T) => string,
): T[] {
  const merged = authored.map((entry) => Object.assign({}, entry));
  const positions: Map<string, number> = new Map();
  merged.forEach((entry, position) => {
    const key = keyFor(entry);
    if (key.length === 0) return;
    if (!positions.has(key)) positions.set(key, position);
  });

  for (const entry of generated) {
    const key = keyFor(entry);
    const found = key.length > 0 ? positions.get(key) : undefined;
    if (found === undefined) {
      if (key.length > 0) positions.set(key, merged.length);
      merged.push(Object.assign({}, entry));
      continue;
    }
    const base = merged[found] as MutableFields;
    for (const pair of Object.entries(entry)) {
      const [field, incoming] = pair;
      if (typeof incoming !== "string") continue;
      if (!isBlankField(base[field])) continue;
      base[field] = incoming;
    }
  }
  return merged;
}

function timelineSignature(entry: { storyTime: string; event: string }): string {
  const pieces = [textOrBlank(entry.storyTime), textOrBlank(entry.event)];
  return pieces.some((piece) => piece.length > 0) ? pieces.join("|") : "";
}

function conflictSignature(entry: { topic: string; detail: string }): string {
  const topic = textOrBlank(entry.topic);
  if (topic.length > 0) return topic;
  return textOrBlank(entry.detail);
}

type MergeResult = { payload: ArchivePayload; newConflicts: number };

/** 兜底合并模型结果与作者手改版本，确保作者内容不丢失。 */
export function mergeManualArchive(
  authored: ArchivePayload,
  generated: ArchivePayload,
): MergeResult {
  const conflicts = mergeByKey(authored.conflicts, generated.conflicts, conflictSignature);
  const authoredSummary = textOrBlank(authored.chapterSummary);
  const payload: ArchivePayload = {
    conflicts,
    foreshadows: mergeByKey(authored.foreshadows, generated.foreshadows, (entry) => textOrBlank(entry.title)),
    timeline: mergeByKey(authored.timeline, generated.timeline, timelineSignature),
    ledger: mergeByKey(authored.ledger, generated.ledger, (entry) => textOrBlank(entry.name)),
    settingStates: mergeByKey(authored.settingStates, generated.settingStates, (entry) => textOrBlank(entry.title)),
    characterStates: mergeByKey(authored.characterStates, generated.characterStates, (entry) => textOrBlank(entry.name)),
    chapterSummary: authoredSummary.length > 0 ? authored.chapterSummary : generated.chapterSummary,
  };

  return { payload, newConflicts: conflicts.length - authored.conflicts.length };
}

export const ARCHIVE_TRUNCATED_MESSAGE =
  "本章档案内容量过大，模型还没写完就被截断了。系统已经替你自动精简并重试一轮；如果仍然失败，可以在设置中调大「单次输出上限」，换一个输出额度更充足的模型，或将本章拆成两章分别提取。";
