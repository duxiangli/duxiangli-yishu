/**
 * A-3 服务端硬限 1 轮外科定向自修器（Critic Surgical Repair）：
 * - 服务端强制校验 repairRound === 1（若 > 1 抛出 E_REPAIR_LIMIT_REACHED 400）；
 * - 仅针对 criticReport 中 high / medium 问题生成最小化外科修订指令；
 * - 产出修订稿后强制再跑一次 Tier 1 快检（确认未破坏 chapter_locks 与未泄密），通过流式事件返回给前端审阅，绝不直写正文。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { ApiError } from "@/lib/api-utils";
import { resolveProfileForRole, streamUnifiedCompletion } from "@/lib/ai/providers/router";
import * as repo from "@/lib/repo";
import { runConsistencyCritic } from "./critic";
import { appendPlaybookToZoneA, readBookAgentPlaybook } from "./playbook";
import type { CriticReport } from "./types";

export class RepairLimitError extends ApiError {
  readonly code = "E_REPAIR_LIMIT_REACHED";
  constructor(message = "本轮定向自修已达服务端硬上限（最多允许 1 轮），请手动微调或重新生成。") {
    super(message, 400);
    this.name = "RepairLimitError";
  }
}

export interface RunCriticRepairInput {
  novelId: string;
  chapterId: string | null;
  draftText: string;
  criticReport: CriticReport;
  repairRound?: number;
  selection?: string;
  profileId?: string | null;
  zoneAPrefix?: string;
  castEntityIds?: string[];
  povCharacterName?: string;
  signal?: AbortSignal;
}

export type CriticRepairStreamEvent =
  | { type: "reasoning"; text: string }
  | { type: "delta"; text: string }
  | { type: "critic_report"; report: CriticReport }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    }
  | { type: "done"; repairRound: number; revisedText: string };

function computeChapterSeq(novelId: string, chapterId: string | null): number {
  if (!chapterId) return 1;
  const chapters = repo.listChapters(novelId);
  const idx = chapters.findIndex((c) => c.id === chapterId);
  return idx >= 0 ? idx + 1 : Math.max(1, chapters.length);
}

export function assertRepairRoundAllowed(repairRound?: number): number {
  const round = repairRound ?? 1;
  if (!Number.isInteger(round) || round < 1 || round > 1) {
    throw new RepairLimitError();
  }
  return round;
}

export async function* runCriticSurgicalRepair(
  input: RunCriticRepairInput,
): AsyncGenerator<CriticRepairStreamEvent> {
  const round = assertRepairRoundAllowed(input.repairRound);
  const targetIssues = (input.criticReport?.issues ?? []).filter(
    (i) => i.severity === "high" || i.severity === "medium",
  );
  const playbook = readBookAgentPlaybook(input.novelId);
  const zoneAPrefix = appendPlaybookToZoneA(input.zoneAPrefix, playbook);
  const currentChapterSeq = computeChapterSeq(input.novelId, input.chapterId);

  const routed =
    resolveProfileForRole("rewrite", input.profileId) ??
    resolveProfileForRole("writing", input.profileId);
  if (!routed) {
    throw new ApiError("未找到可用的模型档位，无法执行定向自修", 400);
  }

  const issueLines =
    targetIssues.length > 0
      ? targetIssues
          .map(
            (it, idx) =>
              `${idx + 1}. [${it.severity}/${it.type}] ${it.reason}${it.quote ? `（原句：${it.quote}）` : ""} -> 建议：${it.fixHint}`,
          )
          .join("\n")
      : "未发现中高危问题，请保持原稿润色并严守锁金句与视角约束。";

  const systemDynamicSuffix = [
    "你是精准外科修订编辑。仅针对下方列出的中高危终审问题做最小化定向修改，严禁无故大改未出问题的段落，严禁触碰或改写任何锁定金句，严禁泄露角色未知秘密。",
    "直接输出修订后的完整正文，不要附加解释说明。",
  ].join("\n");

  const userPrompt = [
    input.selection ? `【原文选中上下文】\n${input.selection}` : "",
    `【待修订草稿】\n${input.draftText}`,
    `【必须修复的终审问题清单（仅第 1 轮外科自修）】\n${issueLines}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  let revisedText = "";
  for await (const ev of streamUnifiedCompletion(
    "rewrite",
    {
      systemStaticPrefix: zoneAPrefix,
      systemDynamicSuffix,
      messages: [{ role: "user", content: userPrompt }],
      temperature: 0.3,
      signal: input.signal,
    },
    routed.profile.id,
  )) {
    input.signal?.throwIfAborted();
    if (ev.type === "reasoning_delta") {
      yield { type: "reasoning", text: ev.text };
    } else if (ev.type === "text_delta") {
      revisedText += ev.text;
      yield { type: "delta", text: ev.text };
    } else if (ev.type === "usage") {
      yield ev;
    }
  }

  // 产出修订稿后强制再跑一次 Tier 1 快检（二次确认未破坏 chapter_locks 与未泄密）
  const recheckReport = runConsistencyCritic({
    novelId: input.novelId,
    chapterId: input.chapterId,
    currentChapterSeq,
    draftText: revisedText,
    castEntityIds: input.castEntityIds,
    playbook,
    povCharacterName: input.povCharacterName,
  });

  yield { type: "critic_report", report: recheckReport };
  yield { type: "done", repairRound: round, revisedText };
}
