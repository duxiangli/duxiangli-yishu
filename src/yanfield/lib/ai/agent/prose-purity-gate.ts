/**
 * 单一公共「正文准入门禁」（Prose Entry Purity Gate）：
 * 所有写入 revisedText / workingHtml / AgentReview 的路径（包括 propose_text_patch、
 * Agent 3.0 0-patch 回退组装及旧版 proseEditor）都必须经过本模块校验。
 * 纯逻辑模块，零服务端依赖，可供服务端执行器与单测共同引用。
 */

// INVARIANT: chat reports / 0-patch runs must never enter revisedText or AgentReview

export interface PatchProsePurityCheckResult {
  ok: boolean;
  category?: "markdown" | "internal_field" | "editorial_meta";
  matchedRule?: string;
  reason?: string;
}

export interface ProsePurityForbiddenRule {
  category: "markdown" | "internal_field" | "editorial_meta";
  label: string;
  pattern: RegExp;
}

export const PROSE_PURITY_FORBIDDEN_RULES: ReadonlyArray<ProsePurityForbiddenRule> = [
  // 1. Markdown 结构符号（加粗、任意级别行首标题 #~###### / ###、行首无序列表）
  {
    category: "markdown",
    label: "Markdown 加粗符号 (**)",
    pattern: /\*\*/,
  },
  {
    category: "markdown",
    label: "Markdown 标题符号 (#)",
    pattern: /(?:^|\r?\n)[ \t]*#{1,6}[ \t]+|###/,
  },
  {
    category: "markdown",
    label: "Markdown 行首无序列表 (- )",
    pattern: /(?:^|\r?\n)[ \t]*-[ \t]+/,
  },
  // 2. 内部工具/技术字段名、反引号技术 ID 或键值表达式
  {
    category: "internal_field",
    label: "内部工具/技术字段名",
    pattern: /\b(?:paragraphIndex|searchText|replaceText|patchOnly|tool_call)\b/,
  },
  {
    category: "internal_field",
    label: "反引号技术 ID 或字段表达式",
    pattern: /`(?:(?:mp|ch|arch|run|nov|ent|fs|loc|ctx|mem|patch)_[a-zA-Z0-9_-]+|[^`\r\n]{1,40}=[^`\r\n]{1,80})`/,
  },
  {
    category: "internal_field",
    label: "内部实体/补丁 ID 或技术参数",
    pattern: /\b(?:(?:mp|ch|arch|nov|ent)_[a-zA-Z0-9_-]{6,}|chapterSeq\s*=)/,
  },
  // 3. 典型审校/执行汇报元话术与状态标签
  {
    category: "editorial_meta",
    label: "审校汇报元话术",
    pattern:
      /核验结论|主动跳过|等作者在方案|待修项|清单\s*\d+|锚点补丁|本轮执行结果|已提交提案|已提交记忆补丁|记忆补丁提案|【定位】|未改动任何正文|\[(?:error|warn)\]/i,
  },
];

export function validatePatchProsePurity(text: string): PatchProsePurityCheckResult {
  for (const rule of PROSE_PURITY_FORBIDDEN_RULES) {
    const match = text.match(rule.pattern);
    if (match) {
      const token = match[0].trim() || match[0];
      return {
        ok: false,
        category: rule.category,
        matchedRule: `${rule.label}: ${token}`,
        reason: `拒绝提交：replacementText 包含非小说正文的${rule.label}（命中「${token}」），判定为助手审校汇报而非小说正文。请勿通过 propose_text_patch 写入正文，直接将跳过说明、未改理由或核验结论改发到最终聊天回复中。`,
      };
    }
  }
  return { ok: true };
}

/**
 * 任何候选正文在写入 revisedText / workingHtml / AgentReview 前的统一准入闸门：
 * 同时检查原始文本（防止 Markdown 在清洗前被剥壳）与清洗后的纯文本。
 */
export function guardCandidateProseForReview(
  rawText: string,
  plainText?: string,
): { ok: true; text: string } | { ok: false; result: PatchProsePurityCheckResult } {
  const rawCheck = validatePatchProsePurity(rawText);
  if (!rawCheck.ok) {
    return { ok: false, result: rawCheck };
  }
  const normalized = plainText ?? rawText;
  if (normalized !== rawText) {
    const plainCheck = validatePatchProsePurity(normalized);
    if (!plainCheck.ok) {
      return { ok: false, result: plainCheck };
    }
  }
  return { ok: true, text: normalized };
}

export interface FinalTextProseFallbackParams {
  patchOnly: boolean;
  readOnlySkill: boolean;
  toolCallCount: number;
  memoryPatchCount: number;
  textPatchCount: number;
  rawSummary: string;
  plainRevised: string;
}

export interface FinalTextProseFallbackDecision {
  allowed: boolean;
  reason?: string;
  purity?: PatchProsePurityCheckResult;
}

/**
 * 判断 0-patch 回合是否允许把助手最终文本（finalText / run.summary）作为章节修订稿兜底。
 *
 * 硬性契约（不可违背）：
 * 1. patchOnly === true、只读技能（如 continuity_auditor）、或本轮存在任何工具调用/记忆补丁但有效正文补丁为 0 时，一律禁止兜底；
 * 2. 即便允许兜底，也必须同时通过原始文本与清洗文本的公共正文净化门禁（validatePatchProsePurity）。
 */
export function canFallbackFinalTextToChapterProse(
  params: FinalTextProseFallbackParams,
): FinalTextProseFallbackDecision {
  // INVARIANT: chat reports / 0-patch runs must never enter revisedText or AgentReview
  if (params.patchOnly) {
    return { allowed: false, reason: "patch_only_mode" };
  }
  if (params.readOnlySkill) {
    return { allowed: false, reason: "read_only_skill" };
  }
  if (params.textPatchCount > 0) {
    return { allowed: false, reason: "explicit_text_patches_present" };
  }
  if (params.toolCallCount > 0 || params.memoryPatchCount > 0) {
    return { allowed: false, reason: "zero_text_patch_after_tool_calls" };
  }
  if (!params.rawSummary.trim() || !params.plainRevised.trim()) {
    return { allowed: false, reason: "empty_text" };
  }
  const guard = guardCandidateProseForReview(params.rawSummary, params.plainRevised);
  if (!guard.ok) {
    return { allowed: false, reason: "prose_purity_rejected", purity: guard.result };
  }
  return { allowed: true };
}
