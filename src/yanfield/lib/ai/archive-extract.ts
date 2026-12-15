import type { StoryArchive } from "@/lib/types";

/** 档案提取的结构化结果（不含 id、章节等元数据）。 */
export type ArchivePayload = Pick<
  StoryArchive,
  "chapterSummary" | "characterStates" | "settingStates" | "ledger" | "timeline" | "foreshadows" | "conflicts"
>;

const BUDGET_BASE = 4096;
const BUDGET_CAP = 16384;

function wantedBudget(attempt: number, configuredMax: number): number {
  if (configuredMax > 0) return configuredMax;
  return Math.min(BUDGET_CAP, BUDGET_BASE * (attempt + 1));
}

/**
 * 档案 JSON 的输出上限：思考型模型的推理也会占用这部分额度，2000 这类小值很容易截断。
 * 有模型声明的上限就不超过它；没有声明时用一个大多数模型都接受的默认值。
 */
export function archiveOutputBudget(declaredMax?: number, attempt = 0, configuredMax = 0): number {
  const wanted = wantedBudget(attempt, configuredMax);
  if (declaredMax && declaredMax > 0) return Math.min(declaredMax, wanted);
  if (configuredMax > 0) return configuredMax;
  return Math.max(BUDGET_BASE, wanted);
}

/** 控制档案篇幅，避免长章节把输出撑爆；重试时用更严格的精简版。 */
export function archiveLengthRules(compact: boolean): string {
  if (compact) {
    return "篇幅要求（上一次输出超长被截断，这次务必精简）：chapterSummary 不超过 80 字；每个数组最多 6 条，只留最关键项；每个字段不超过 30 字，只写要点，切勿复述原文。";
  }
  return "篇幅要求：chapterSummary 不超过 150 字；每个数组最多 12 条；每个字段不超过 60 字，只写要点，不要大段复述原文。";
}

export const MANUAL_ARCHIVE_RULES = `作者已经亲手校订过本章档案（见【作者校订的档案】），凡是作者写下的内容都视为准确：
- 作者已经写出的条目必须原样保留，不得删除或改写；同一个角色 / 设定 / 资源 / 伏笔继续沿用作者的写法，只能补写作者留空的字段。
- 正文中出现、但作者校订稿里还没有的新事实，照常补充。
- 若作者校订的内容与正文明显对不上：以作者版本为准保留，并在 conflicts 中新增一条，topic 写成「档案与正文不一致：<要点>」，detail 引用正文原句，同时注明「档案已按你的校订保留，请同步修改正文」。`;

function selectPayload(archive: ArchivePayload): ArchivePayload {
  const { chapterSummary, characterStates, settingStates, ledger, timeline, foreshadows, conflicts } = archive;
  return { chapterSummary, characterStates, settingStates, ledger, timeline, foreshadows, conflicts };
}

export function manualArchiveBlock(archive: ArchivePayload): string {
  return `【作者校订的档案】\n${JSON.stringify(selectPayload(archive))}`;
}

const cleanText = (value: string | undefined): string => (value ?? "").trim();

/** 同 key 的条目以作者版本为准，作者留空的字段才用 AI 的；AI 新增的条目追加在后面。 */
function mergeEntries<T extends object>(manual: T[], incoming: T[], identify: (entry: T) => string): T[] {
  const merged = manual.map((entry) => ({ ...entry }));
  const firstIndexByKey = new Map<string, number>();
  merged.forEach((entry, index) => {
    const key = identify(entry);
    if (key && !firstIndexByKey.has(key)) firstIndexByKey.set(key, index);
  });
  for (const next of incoming) {
    const key = identify(next);
    const existingIndex = key ? firstIndexByKey.get(key) : undefined;
    if (existingIndex === undefined) {
      if (key) firstIndexByKey.set(key, merged.length);
      merged.push({ ...next });
      continue;
    }
    const target = merged[existingIndex] as Record<string, unknown>;
    for (const [field, value] of Object.entries(next)) {
      const current = target[field];
      if (typeof current === "string" && !cleanText(current) && typeof value === "string") {
        target[field] = value;
      }
    }
  }
  return merged;
}

const timelineIdentity = (entry: { storyTime: string; event: string }): string => {
  const combined = `${cleanText(entry.storyTime)}|${cleanText(entry.event)}`;
  return combined === "|" ? "" : combined;
};

/**
 * 兜底合并：即使模型没有遵守「保留作者条目」，作者写过的内容也不会丢。
 * 返回合并结果和新增的冲突条数，方便界面提醒作者去改正文。
 */
export function mergeManualArchive(manual: ArchivePayload, extracted: ArchivePayload): { payload: ArchivePayload; newConflicts: number } {
  const conflicts = mergeEntries(manual.conflicts, extracted.conflicts, (entry) => cleanText(entry.topic) || cleanText(entry.detail));
  const payload: ArchivePayload = {
    chapterSummary: cleanText(manual.chapterSummary) ? manual.chapterSummary : extracted.chapterSummary,
    characterStates: mergeEntries(manual.characterStates, extracted.characterStates, (entry) => cleanText(entry.name)),
    settingStates: mergeEntries(manual.settingStates, extracted.settingStates, (entry) => cleanText(entry.title)),
    ledger: mergeEntries(manual.ledger, extracted.ledger, (entry) => cleanText(entry.name)),
    timeline: mergeEntries(manual.timeline, extracted.timeline, timelineIdentity),
    foreshadows: mergeEntries(manual.foreshadows, extracted.foreshadows, (entry) => cleanText(entry.title)),
    conflicts,
  };
  return { payload, newConflicts: conflicts.length - manual.conflicts.length };
}

export const ARCHIVE_TRUNCATED_MESSAGE =
  "本章档案信息量过大，模型输出在完成前被截断（系统已自动压缩并重试过一次）。可以在设置里调高「单次输出上限」、改用输出额度更充裕的模型，或者把这章拆成两章分别提取。";
