/**
 * 「按诊断修改」待发任务的请求上下文合并规则（纯函数，便于离线验收）。
 *
 * 优先级：消息级重试的已存上下文 > 当前待发任务态 > 0 补丁卡片「重试」建立的 continuation > 无（彻底清空）。
 * 点 ×、发送完成、切换会话/章节任一处清空后，patchOnly / 附带诊断报告 / 目标章节都必须回落，
 * 绝不把上一轮的诊断报告或改稿模式串进下一轮普通问答。
 */

export interface PatchOnlyTaskLike {
  patchOnly?: boolean;
  scenePackText?: string;
  targetChapterId?: string;
}

export interface PatchOnlyContinuationLike {
  patchOnly?: boolean;
  skipReadTools?: boolean;
  scenePackText?: string;
  chapterId?: string | null;
  /** 上一轮实际发出的指令（含作者补充批注），重试时必须一并带上 */
  originalPrompt?: string;
}

export interface PatchOnlyRequestInput {
  /** 是否为消息级重试（沿用该消息已存的 requestContext） */
  retry: boolean;
  savedPatchOnly?: boolean;
  savedSkipReadTools?: boolean;
  savedScenePackText?: string;
  savedChapterId?: string | null;
  /** 当前待发任务态（点 × / 发送完成 / 切会话或章节后为 null） */
  task?: PatchOnlyTaskLike | null;
  /** 0 补丁卡片「重试」建立的 continuation */
  continuation?: PatchOnlyContinuationLike | null;
  /** continuation 是否命中本次发送 */
  continuationActive?: boolean;
  /** 作者在输入框里最终确认发送的文案（可能含补充批注） */
  text: string;
  /** 兜底章节（编辑器当前章节） */
  fallbackChapterId?: string | null;
}

export interface PatchOnlyRequestResult {
  patchOnly?: boolean;
  skipReadTools?: boolean;
  scenePackText?: string;
  chapterId: string | null;
  /** 实际发给后端的消息：重试时在原指令（含作者批注）后追加本次重试说明 */
  outgoingText: string;
}

export function resolvePatchOnlyRequest(input: PatchOnlyRequestInput): PatchOnlyRequestResult {
  const { retry, task, continuation, continuationActive, text } = input;
  if (retry) {
    return {
      patchOnly: input.savedPatchOnly === true ? true : undefined,
      skipReadTools: input.savedSkipReadTools === true ? true : undefined,
      scenePackText: input.savedScenePackText,
      chapterId: input.savedChapterId ?? input.fallbackChapterId ?? null,
      outgoingText: text,
    };
  }
  const fromTask = task?.patchOnly === true;
  const fromContinuation = Boolean(continuationActive && continuation?.patchOnly);
  const skipReadTools = Boolean(continuationActive && continuation?.skipReadTools);
  const scenePackText = task?.scenePackText ?? (continuationActive ? continuation?.scenePackText : undefined);
  const chapterId =
    task?.targetChapterId
    ?? (continuationActive ? continuation?.chapterId ?? undefined : undefined)
    ?? input.fallbackChapterId
    ?? null;
  const originalPrompt = continuationActive ? continuation?.originalPrompt : undefined;
  return {
    patchOnly: fromTask || fromContinuation || skipReadTools ? true : undefined,
    skipReadTools: skipReadTools ? true : undefined,
    scenePackText,
    chapterId,
    outgoingText: fromContinuation && originalPrompt ? `${originalPrompt}\n\n${text}` : text,
  };
}

const SKIP_READ_PATCH_HINT_RE =
  /(?:工具已关闭|无法(?:再)?提交\s*propose_text_patch|propose_text_patch|未能(?:调用|提交)补丁|定稿补丁|修改补丁|【改法】|【定位】|改为[「『“"]|替换为[「『“"]|改为：|改法：)/i;

/**
 * 判断一次 0 补丁结束的改稿运行是否应展示「跳过查证，立即提交补丁」轻量兜底按钮。
 */
export function shouldOfferSkipReadPatchCommit(input: {
  settled: boolean;
  hasChapterChange: boolean;
  patchOnly?: boolean;
  readOnlySkill?: boolean;
  skillId?: string;
  reply: string;
}): boolean {
  if (!input.settled || input.hasChapterChange) return false;
  if (input.readOnlySkill) return false;
  const writablePatchRun =
    input.patchOnly === true || input.skillId === "scene_writer" || input.skillId === "character_polish";
  if (!writablePatchRun) return false;
  const trimmed = (input.reply ?? "").trim();
  if (!trimmed) return false;
  return SKIP_READ_PATCH_HINT_RE.test(trimmed);
}
