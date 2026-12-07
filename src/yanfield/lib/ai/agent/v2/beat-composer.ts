/**
 * A-3 逐节拍长章编排器（Beat-by-Beat Composer）：
 * - 当 skill === "scene_writer"、approvedBeats.length >= 2 且 composeMode === "beat_by_beat" 时启用；
 * - 顺序逐拍生成每节拍正文：固定 Zone A + 当前节拍目标/禁泄密护栏 + 上一拍末尾 ~300 字衔接锚点；
 * - 每拍完成后立刻跑 0 Token Tier 1 快检并发射 beat_progress 事件；
 * - 全拍完成后拼接完整草稿并执行一次最终 runHybridCritic，支持中途 AbortSignal 秒停并保留已完成节拍。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { streamUnifiedCompletion } from "@/lib/ai/providers/router";
import { runConsistencyCritic, runHybridCritic } from "./critic";
import type { BookAgentPlaybook, BeatPlanItem, CriticReport } from "./types";

export interface RunBeatComposerInput {
  novelId: string;
  chapterId: string | null;
  currentChapterSeq: number;
  message: string;
  selection?: string;
  approvedBeats: BeatPlanItem[];
  profileId?: string | null;
  zoneAPrefix?: string;
  dynamicSystemContext?: string;
  playbook: BookAgentPlaybook;
  castEntityIds?: string[];
  povCharacterName?: string;
  enableCritic?: boolean;
  enableSemanticCritic?: boolean;
  signal?: AbortSignal;
}

export type BeatComposerStreamEvent =
  | {
      type: "beat_progress";
      beatIndex: number;
      totalBeats: number;
      status: "running" | "done" | "aborted";
      tier1IssuesCount: number;
    }
  | { type: "reasoning_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "critic_report"; report: CriticReport }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    }
  | { type: "done"; finishReason?: string; totalSteps: number };

const TAIL_ANCHOR_CHARS = 300;

export async function* runBeatByBeatComposer(
  input: RunBeatComposerInput,
): AsyncGenerator<BeatComposerStreamEvent> {
  const beats = input.approvedBeats;
  const totalBeats = beats.length;
  const completedDrafts: string[] = [];
  let prevTailAnchor = "";

  for (let idx = 0; idx < totalBeats; idx += 1) {
    const beat = beats[idx];
    const beatIndex = idx + 1;
    if (input.signal?.aborted) {
      yield { type: "beat_progress", beatIndex, totalBeats, status: "aborted", tier1IssuesCount: 0 };
      break;
    }

    yield { type: "beat_progress", beatIndex, totalBeats, status: "running", tier1IssuesCount: 0 };

    const beatDynamic = [
      input.dynamicSystemContext?.trim() || "",
      `【逐节拍精写模式：第 ${beatIndex}/${totalBeats} 拍】`,
      `- 本拍核心目标：${beat.goal}`,
      beat.participants.length > 0 ? `- 本拍出场角色：${beat.participants.join("、")}` : "",
      `- 本拍核心冲突：${beat.conflict}`,
      beat.epistemicGuardrails.length > 0
        ? `- 本拍禁泄密护栏：${beat.epistemicGuardrails.join("；")}`
        : "",
      "请直接输出本节拍的连贯小说正文，不要输出节拍编号或标题。",
    ]
      .filter(Boolean)
      .join("\n");

    const userContent = [
      idx === 0 && input.selection ? `【前文选中锚点】\n${input.selection}` : "",
      idx === 0 ? `【作者写作指令】\n${input.message}` : `【继续撰写第 ${beatIndex}/${totalBeats} 拍】${beat.goal}`,
      prevTailAnchor
        ? `【上一拍末尾衔接锚点（自然承接，切勿重复原文）】\n${prevTailAnchor}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    let beatText = "";
    if (idx > 0 && completedDrafts.length > 0) {
      yield { type: "text_delta", text: "\n\n" };
    }

    try {
      for await (const ev of streamUnifiedCompletion(
        "writing",
        {
          systemStaticPrefix: input.zoneAPrefix,
          systemDynamicSuffix: beatDynamic,
          messages: [{ role: "user", content: userContent }],
          temperature: 0.6,
          signal: input.signal,
        },
        input.profileId,
      )) {
        if (input.signal?.aborted) {
          yield { type: "beat_progress", beatIndex, totalBeats, status: "aborted", tier1IssuesCount: 0 };
          return;
        }
        if (ev.type === "reasoning_delta") {
          yield { type: "reasoning_delta", text: ev.text };
        } else if (ev.type === "text_delta") {
          beatText += ev.text;
          yield { type: "text_delta", text: ev.text };
        } else if (ev.type === "usage") {
          yield ev;
        }
      }
    } catch (err) {
      if (input.signal?.aborted) {
        yield { type: "beat_progress", beatIndex, totalBeats, status: "aborted", tier1IssuesCount: 0 };
        return;
      }
      throw err;
    }

    if (input.signal?.aborted) {
      yield { type: "beat_progress", beatIndex, totalBeats, status: "aborted", tier1IssuesCount: 0 };
      return;
    }

    completedDrafts.push(beatText);
    prevTailAnchor = beatText.slice(-TAIL_ANCHOR_CHARS);

    // 每完成一拍立刻执行 0 Token Tier 1 快检
    const tier1 = runConsistencyCritic({
      novelId: input.novelId,
      chapterId: input.chapterId,
      currentChapterSeq: input.currentChapterSeq,
      draftText: beatText,
      castEntityIds: input.castEntityIds,
      playbook: input.playbook,
      povCharacterName: input.povCharacterName,
    });

    yield {
      type: "beat_progress",
      beatIndex,
      totalBeats,
      status: "done",
      tier1IssuesCount: tier1.issues.length,
    };
  }

  const fullDraft = completedDrafts.join("\n\n").trim();
  if (input.enableCritic !== false && fullDraft && !input.signal?.aborted) {
    const finalReport = await runHybridCritic({
      novelId: input.novelId,
      chapterId: input.chapterId,
      currentChapterSeq: input.currentChapterSeq,
      draftText: fullDraft,
      castEntityIds: input.castEntityIds,
      playbook: input.playbook,
      povCharacterName: input.povCharacterName,
      enableSemanticCritic: input.enableSemanticCritic,
      profileId: input.profileId,
      signal: input.signal,
    });
    yield { type: "critic_report", report: finalReport };
  }

  yield { type: "done", finishReason: "stop", totalSteps: completedDrafts.length };
}
