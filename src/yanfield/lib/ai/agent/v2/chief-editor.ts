/**
 * 全能工作助手 / 全能主编（chief_editor）多阶段编排中枢（服务端专用）：
 * 1. planChiefEditorStages: 根据用户自然语言与预设自动规划流水线阶段；
 * 2. 阶段 1（audit 槽位）：复用 audit-preflight 前置体检 + 分维深度审计；
 * 3. 阶段 2（Critic Filter）：双边铁证过滤误报 + 档案串号自动分流 propose_memory_patch + pauseOnMajorFork 分歧暂停；
 * 4. 阶段 3（rewrite 槽位）：复用查证预算 + 2 步专属 Patch-Commit Phase 提交逻辑修复/改写补丁（origin: logic_fix | rewrite）；
 * 5. 阶段 4（writing 槽位）：在阶段 3 合并稿之上做减法润色（origin: polish），严格锁定阶段 3 硬事实不回退；
 * 6. 阶段 5（self_verify）：纯代码硬回检（prose-purity-gate + 锁金句 + 表面AI套话/时代词新增回归 + 阶段3硬事实保留），
 *    命中异常最多触发 1 次定向回炉，仍不通过则自动剔除脏补丁，绝不污染正文或 AgentReview。
 *
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { rebuildBlockHtml, splitBlocks } from "@/lib/diff/blocks";
import { findLockViolations } from "@/lib/locks/guard";
import { listChapterLocks } from "@/lib/locks/repo";
import { resolveProfileForRole } from "@/lib/ai/providers/router";
import { encodeModelSelection, type ModelTaskRole } from "@/lib/ai/providers/types";
import * as repo from "@/lib/repo";
import type { ChapterLock, Novel, NovelOutline } from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import { parseAuditAttribution, type AuditAttributionSummary } from "../audit-attribution";
import { buildAuditPreflightBlock, buildAuditPreflightFromData } from "../audit-preflight";
import { validatePatchProsePurity } from "../prose-purity-gate";
import { tryMergePatchIntoParagraph } from "../patch-merge";
import { runAgentV2Loop, type AgentV2StreamEvent } from "./loop";
import { PROSE_RESTRAINT_RULE } from "./skills";
import type {
  ChiefEditorPausedState,
  ChiefEditorPreset,
  ChiefEditorStageId,
  ChiefEditorStageUpdate,
  MemoryPatchProposal,
  TextPatchOrigin,
  TextPatchProposal,
} from "./types";

export interface ChiefEditorPlan {
  preset: ChiefEditorPreset;
  stages: ChiefEditorStageId[];
  readOnlyIntent: boolean;
  auditFocus: "full" | "targeted" | "none";
  writeMode: "none" | "logic_fix" | "rewrite";
  includePolish: boolean;
  reason: string;
}

/** 跨阶段（audit / logic_fix / rewrite / polish / self_verify）累计 Token 预算默认值。 */
export const DEFAULT_CHIEF_EDITOR_TOKEN_BUDGET = 300_000;

function resolveTokenBudget(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);
  const fromEnv = Number(process.env.YANFIELD_CHIEF_EDITOR_TOKEN_BUDGET);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return Math.round(fromEnv);
  return DEFAULT_CHIEF_EDITOR_TOKEN_BUDGET;
}

const PURE_AUDIT_CUE_RE = /(?:只做(?:深度)?审计|深度审计|只挑刺|只查|只诊断|只做诊断|挑刺|体检|排查漏洞|逻辑审计|核查逻辑|查漏(?!并|补|修|改|润))/;
const EDIT_INTENT_RE = /(?:全面精修|精修|修改|改稿|修复|改写|重写|改成|润色|去\s*AI\s*味|扩写|打磨|查漏并润色|审查并修改|顺手改|直接改)/i;
const PURE_POLISH_CUE_RE = /(?:去\s*AI\s*味|润色|打磨(?:对话|文风|文字|节奏)|减法润色|别动剧情|不动剧情|不要动剧情|只润色)/i;
const AUDIT_OR_LOGIC_CUE_RE = /(?:审计|查漏|挑刺|逻辑|人设|硬规则|漏洞|核对|全面精修|精修|诊断|时间线|伏笔)/;
const REWRITE_CUE_RE = /(?:改成|改写|重写|扩写|拉高张力|对峙|冲突升级|重塑|把这(?:一段|段|部分)改)/;

/**
 * 纯规则 + 轻量语义识别用户诉求，自动规划本轮全能主编流水线阶段。
 */
export function planChiefEditorStages(
  message: string,
  preset: ChiefEditorPreset = "auto",
): ChiefEditorPlan {
  if (preset === "full_refine") {
    return {
      preset,
      stages: ["audit", "critic", "logic_fix", "polish", "self_verify"],
      readOnlyIntent: false,
      auditFocus: "full",
      writeMode: "logic_fix",
      includePolish: true,
      reason: "预设：全面精修（审 → 核 → 修 → 润 → 检）",
    };
  }
  if (preset === "deep_audit") {
    return {
      preset,
      stages: ["audit", "critic"],
      readOnlyIntent: true,
      auditFocus: "full",
      writeMode: "none",
      includePolish: false,
      reason: "预设：深度审计（只读审校 + 证伪复核）",
    };
  }
  if (preset === "rewrite_polish") {
    return {
      preset,
      stages: ["audit", "rewrite", "polish", "self_verify"],
      readOnlyIntent: false,
      auditFocus: "targeted",
      writeMode: "rewrite",
      includePolish: true,
      reason: "预设：改写 + 减法润色",
    };
  }

  const text = (message ?? "").trim();
  const hasPureAuditCue = PURE_AUDIT_CUE_RE.test(text);
  const hasEditIntent = EDIT_INTENT_RE.test(text);
  const hasPolishCue = PURE_POLISH_CUE_RE.test(text);
  const hasAuditOrLogicCue = AUDIT_OR_LOGIC_CUE_RE.test(text);
  const hasRewriteCue = REWRITE_CUE_RE.test(text);

  // 1) 纯审计 / 挑刺（不改正文）
  if (hasPureAuditCue && !hasEditIntent) {
    return {
      preset: "auto",
      stages: ["audit", "critic"],
      readOnlyIntent: true,
      auditFocus: "full",
      writeMode: "none",
      includePolish: false,
      reason: "自动规划：纯只读深度审计与证伪复核",
    };
  }

  // 2) 纯去 AI 味 / 润色（不动剧情）
  if (hasPolishCue && !hasAuditOrLogicCue && !hasRewriteCue) {
    return {
      preset: "auto",
      stages: ["polish", "self_verify"],
      readOnlyIntent: false,
      auditFocus: "none",
      writeMode: "none",
      includePolish: true,
      reason: "自动规划：减法润色 + 改后回检",
    };
  }

  // 3) 明确局部改写 / 重写（如「把这一段改成紧张对峙并核对人设」）
  if (hasRewriteCue) {
    const stages: ChiefEditorStageId[] = [];
    const needAudit = hasAuditOrLogicCue || /(?:核对|人设|一致|前文)/.test(text);
    if (needAudit) stages.push("audit");
    stages.push("rewrite");
    const needPolish = hasPolishCue && !/(?:不用润色|别润色)/.test(text);
    if (needPolish) stages.push("polish");
    stages.push("self_verify");
    return {
      preset: "auto",
      stages,
      readOnlyIntent: false,
      auditFocus: needAudit ? "targeted" : "none",
      writeMode: "rewrite",
      includePolish: needPolish,
      reason: needAudit ? "自动规划：聚焦核对 + 定向改写 + 回检" : "自动规划：定向改写 + 回检",
    };
  }

  // 4) 默认 / 全面精修（审 → 证伪分流 → 逻辑修复 → 减法润色 → 改后回检）
  return {
    preset: "auto",
    stages: ["audit", "critic", "logic_fix", "polish", "self_verify"],
    readOnlyIntent: false,
    auditFocus: "full",
    writeMode: "logic_fix",
    includePolish: true,
    reason: "自动规划：全面精修（审 → 核 → 修 → 润 → 检）",
  };
}

const CURRENT_PARA_ANCHOR_RE = /\[P\d+\]|第\s*\d+\s*段/;
const CONFLICT_SOURCE_RE =
  /(?:第[0-9零〇一二两三四五六七八九十百千]{1,6}章|世界硬规则|硬规则|总纲|档案|arch_[a-zA-Z0-9_-]+|前章|前文|设定|人物卡|规则条款|【定位】[\s\S]{0,80}(?:冲突|不符|矛盾|违背|越界))/;

/**
 * 确定性双边铁证校验：核验一条 [正文硬伤] 是否具备当前章 [Pxx] 锚点与明确冲突来源。
 */
export function hasBilateralEvidence(itemText: string): boolean {
  const s = (itemText ?? "").trim();
  if (!s) return false;
  return CURRENT_PARA_ANCHOR_RE.test(s) && CONFLICT_SOURCE_RE.test(s);
}

const MAJOR_FORK_MUTUAL_EXCLUSION_RE = /(?:方案[①②12]|互斥|叙事\/因果代价|需作者拍板|请作者拍板|二选一)/;
const USER_PREDECIDED_RE = /(?:按方案|直接改|按你的判断|不用问我|全权处理|自行决定|直接修)/;

export interface CriticFilterResult {
  verifiedProseDefects: string[];
  filteredFalsePositives: string[];
  archiveIssues: string[];
  priorChapterConflicts: string[];
  openQuestions: string[];
  majorForks: string[];
  memoryPatches: MemoryPatchProposal[];
}

/**
 * 阶段 2 证伪复核与分流闸门：
 * - 核验每条 [正文硬伤] 双边证据，无双边证据者降级为误报/待拍板；
 * - 将 [档案串号/过期] 自动分流为 propose_memory_patch 提案；
 * - 识别需作者拍板的 [前章遗留矛盾] 或高代价互斥方案。
 */
export function runCriticFilter(
  auditReport: string,
  userMessage: string,
): CriticFilterResult {
  const parsed: AuditAttributionSummary = parseAuditAttribution(auditReport);
  const verifiedProseDefects: string[] = [];
  const filteredFalsePositives: string[] = [];
  const archiveIssues = parsed.archiveIssueItems.map((i) => i.text);
  const priorChapterConflicts = parsed.priorChapterConflictItems.map((i) => i.text);
  const openQuestions = parsed.openQuestionItems.map((i) => i.text);
  const majorForks: string[] = [];

  if (parsed.hasStructuredTags) {
    for (const item of parsed.proseDefectItems) {
      if (hasBilateralEvidence(item.text)) {
        verifiedProseDefects.push(item.text);
        if (MAJOR_FORK_MUTUAL_EXCLUSION_RE.test(item.text)) {
          majorForks.push(item.text);
        }
      } else {
        filteredFalsePositives.push(item.text);
        openQuestions.push(item.text);
      }
    }
  } else if (auditReport.trim()) {
    // 兼容无标签报告：若含定位与改法，作为单条待核验项放行
    if (auditReport.includes("【定位】") && auditReport.includes("【改法】")) {
      verifiedProseDefects.push(auditReport.trim());
    }
  }

  for (const conflict of priorChapterConflicts) {
    majorForks.push(conflict);
  }

  const userPredecided = USER_PREDECIDED_RE.test(userMessage ?? "");
  const effectiveMajorForks = userPredecided ? [] : majorForks;

  const memoryPatches: MemoryPatchProposal[] = archiveIssues.map((text, idx) => ({
    id: uid("mp"),
    patchType: "note_correction",
    payload: {
      source: "chief_editor_critic",
      index: idx + 1,
      finding: text.slice(0, 600),
    },
    reason: text.split("\n")[0]?.replace(/^\s*\d+[.、]\s*/, "").slice(0, 140) || "修正串号或过期记忆档案",
  }));

  return {
    verifiedProseDefects,
    filteredFalsePositives,
    archiveIssues,
    priorChapterConflicts,
    openQuestions,
    majorForks: effectiveMajorForks,
    memoryPatches,
  };
}

function normForAnchorMatch(text: string): string {
  return text.replace(/[\s\u3000“”"‘’'`·—–\-…,.，。！？!?：:；;、（）()【】\[\]]+/g, "");
}

function stripEdgeNewlines(text: string): string {
  return text.replace(/^[\r\n]+|[\r\n]+$/g, "");
}

/**
 * 将补丁列表定位并合并到章节 HTML（保留未命中块原样 HTML 与块间空白）。
 */
export function applyPatchesToChapterHtml(
  sourceHtml: string,
  patches: readonly TextPatchProposal[],
): {
  html: string;
  blockIndexByPatch: number[];
  originalBlocks: string[];
  finalBlocks: string[];
} {
  const originalBlockList = splitBlocks(sourceHtml);
  const originalBlocks = originalBlockList.map((b) => stripEdgeNewlines(b.text));
  const working = [...originalBlocks];
  const dirty = new Map<number, string>();
  const blockIndexByPatch: number[] = [];

  for (const patch of patches) {
    const anchor = stripEdgeNewlines(patch.anchorQuote ?? "").trim();
    const repl = stripEdgeNewlines(patch.replacementText ?? "");
    let matchedIdx = -1;

    if (
      typeof patch.paragraphIndex === "number" &&
      patch.paragraphIndex >= 1 &&
      patch.paragraphIndex <= working.length
    ) {
      const idx = patch.paragraphIndex - 1;
      if (!anchor || working[idx].includes(anchor) || normForAnchorMatch(working[idx]).includes(normForAnchorMatch(anchor))) {
        matchedIdx = idx;
      }
    }
    if (matchedIdx < 0 && anchor) {
      matchedIdx = working.findIndex((b) => b.includes(anchor));
    }
    if (matchedIdx < 0 && anchor) {
      const normAnchor = normForAnchorMatch(anchor);
      if (normAnchor.length >= 4) {
        matchedIdx = working.findIndex((b) => normForAnchorMatch(b).includes(normAnchor));
      }
    }

    if (matchedIdx >= 0) {
      // 锚点必须真实命中该块才能合入；未命中（如同段已被前一条补丁改写）一律记为「未能定位」，
      // 绝不能用 replacementText 整段覆写，静默吃掉原段其余正文。
      const nextText = tryMergePatchIntoParagraph(working[matchedIdx], anchor, repl);
      if (nextText === null) {
        matchedIdx = -1;
      } else {
        working[matchedIdx] = nextText;
        dirty.set(matchedIdx, nextText);
      }
    }
    blockIndexByPatch.push(matchedIdx);
  }

  const html = originalBlockList
    .map((block, index) => {
      const next = dirty.get(index);
      return next === undefined ? block.html : rebuildBlockHtml(block.html, next);
    })
    .join("");

  return {
    html,
    blockIndexByPatch,
    originalBlocks,
    finalBlocks: working,
  };
}

/**
 * 将阶段 3 与阶段 4 产出的补丁合并为面向原章的一致补丁数组（同段叠加时以原章为锚、以润色后文本为最终 replacementText）。
 */
export function mergeStagePatchesAgainstOriginal(
  sourceHtml: string,
  stage3Patches: readonly TextPatchProposal[],
  stage4Patches: readonly TextPatchProposal[],
): TextPatchProposal[] {
  const originalBlockList = splitBlocks(sourceHtml);
  const originalBlocks = originalBlockList.map((b) => stripEdgeNewlines(b.text));
  const byBlock = new Map<number, TextPatchProposal>();
  const unmapped: TextPatchProposal[] = [];

  const stage3Applied = applyPatchesToChapterHtml(sourceHtml, stage3Patches);
  for (let i = 0; i < stage3Patches.length; i += 1) {
    const patch = stage3Patches[i];
    const bIdx = stage3Applied.blockIndexByPatch[i];
    if (bIdx >= 0) {
      byBlock.set(bIdx, {
        ...patch,
        paragraphIndex: bIdx + 1,
        anchorQuote: originalBlocks[bIdx],
        replacementText: stage3Applied.finalBlocks[bIdx],
      });
    } else {
      unmapped.push(patch);
    }
  }

  const stage4Applied = applyPatchesToChapterHtml(stage3Applied.html, stage4Patches);
  for (let i = 0; i < stage4Patches.length; i += 1) {
    const patch = stage4Patches[i];
    const bIdx = stage4Applied.blockIndexByPatch[i];
    if (bIdx >= 0) {
      const prev = byBlock.get(bIdx);
      byBlock.set(bIdx, {
        ...patch,
        paragraphIndex: bIdx + 1,
        anchorQuote: originalBlocks[bIdx],
        replacementText: stage4Applied.finalBlocks[bIdx],
        // 若该段既做了逻辑修复又做了润色，保留 logic_fix/rewrite 主来源并在理由中并列说明
        origin: prev?.origin ?? patch.origin ?? "polish",
        reason: prev ? `${prev.reason}；润色：${patch.reason}` : patch.reason,
      });
    } else {
      unmapped.push(patch);
    }
  }

  return [
    ...[...byBlock.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p),
    ...unmapped,
  ];
}

export interface PatchVerificationIssue {
  patchIndex: number;
  paragraphIndex?: number;
  code: "PROSE_PURITY" | "LOCK_VIOLATION" | "NEW_CLICHE_OR_ANACHRONISM" | "STAGE3_FACT_REVERTED";
  message: string;
}

export interface ChiefEditorVerificationResult {
  passed: boolean;
  issues: PatchVerificationIssue[];
  failingPatchIndices: number[];
  validPatches: TextPatchProposal[];
  rejectedPatches: TextPatchProposal[];
}

/**
 * 阶段 5 改后纯代码硬回检：
 * 1. prose-purity-gate 全量校验；
 * 2. 锁金句完整性校验；
 * 3. audit-preflight 表层扫描对比改前/改后，拦截新引入的高频 AI 味加重词或历史题材现代出戏词；
 * 4. 核对阶段 3 逻辑修复块未被阶段 4 润色意外回滚到原章错误文本。
 */
export function verifyChiefEditorPatches(input: {
  beforeHtml: string;
  patches: readonly TextPatchProposal[];
  stage3FixedBlockMap?: ReadonlyMap<number, { beforeText: string; fixedText: string }>;
  chapterLocks?: readonly ChapterLock[];
  novel?: Pick<Novel, "title" | "genre" | "tags" | "synopsis" | "styleGuide" | "forbiddenWords"> | null;
  outline?: Pick<NovelOutline, "premise" | "theme" | "tone" | "mainPlot" | "ending" | "subplots" | "worldRules"> | null;
}): ChiefEditorVerificationResult {
  const issues: PatchVerificationIssue[] = [];
  const failingSet = new Set<number>();

  const applied = applyPatchesToChapterHtml(input.beforeHtml, input.patches);
  const beforeScan = buildAuditPreflightFromData({
    novel: input.novel,
    outline: input.outline,
    chapters: [],
    currentChapterId: null,
    currentChapterContent: input.beforeHtml,
    archives: [],
  }).surface;

  for (let i = 0; i < input.patches.length; i += 1) {
    const patch = input.patches[i];
    const bIdx = applied.blockIndexByPatch[i];
    const paraNum = bIdx >= 0 ? bIdx + 1 : patch.paragraphIndex;
    const origText = bIdx >= 0 ? applied.originalBlocks[bIdx] : stripEdgeNewlines(patch.anchorQuote ?? "");
    const nextText = bIdx >= 0 ? applied.finalBlocks[bIdx] : stripEdgeNewlines(patch.replacementText ?? "");

    // 1) 正文纯度门禁（prose-purity-gate）
    const purity = validatePatchProsePurity(patch.replacementText ?? "");
    if (!purity.ok) {
      failingSet.add(i);
      issues.push({
        patchIndex: i,
        paragraphIndex: paraNum,
        code: "PROSE_PURITY",
        message: `[P${paraNum ?? "?"}] 正文纯度门禁拦截：${purity.reason}`,
      });
    }

    // 2) 锁金句完整性校验
    if (input.chapterLocks && input.chapterLocks.length > 0 && origText) {
      const relevantLocks = input.chapterLocks.filter((l) => l.status === "active" && origText.includes(l.quote));
      if (relevantLocks.length > 0 && findLockViolations(origText, nextText, relevantLocks).length > 0) {
        failingSet.add(i);
        issues.push({
          patchIndex: i,
          paragraphIndex: paraNum,
          code: "LOCK_VIOLATION",
          message: `[P${paraNum ?? "?"}] 修改触碰了章节锁金句，禁止覆盖`,
        });
      }
    }

    // 3) 表层扫描对比改前/改后：拦截新引入的高频加重副词/AI 套话或历史题材现代出戏词
    const blockBeforeSurface = buildAuditPreflightFromData({
      novel: input.novel,
      outline: input.outline,
      chapters: [],
      currentChapterId: null,
      currentChapterContent: `<p>${origText}</p>`,
      archives: [],
    }).surface;
    const blockAfterSurface = buildAuditPreflightFromData({
      novel: input.novel,
      outline: input.outline,
      chapters: [],
      currentChapterId: null,
      currentChapterContent: `<p>${nextText}</p>`,
      archives: [],
    }).surface;

    const beforeEmphaticCounts = new Map(blockBeforeSurface.emphaticHits.map((h) => [h.term, h.totalOccurrences]));
    const newEmphatic = blockAfterSurface.emphaticHits
      .filter((h) => h.totalOccurrences > (beforeEmphaticCounts.get(h.term) ?? 0))
      .map((h) => h.term);

    const beforeAnachronismCounts = new Map(blockBeforeSurface.anachronismHits.map((h) => [h.term, h.totalOccurrences]));
    const newAnachronisms = beforeScan.historicalMode
      ? blockAfterSurface.anachronismHits
          .filter((h) => h.totalOccurrences > (beforeAnachronismCounts.get(h.term) ?? 0))
          .map((h) => h.term)
      : [];

    if (newEmphatic.length > 0 || newAnachronisms.length > 0) {
      failingSet.add(i);
      const parts: string[] = [];
      if (newEmphatic.length > 0) parts.push(`新引入 AI 味加重词/套话：${newEmphatic.join("、")}`);
      if (newAnachronisms.length > 0) parts.push(`新引入时代出戏现代词：${newAnachronisms.join("、")}`);
      issues.push({
        patchIndex: i,
        paragraphIndex: paraNum,
        code: "NEW_CLICHE_OR_ANACHRONISM",
        message: `[P${paraNum ?? "?"}] ${parts.join("；")}`,
      });
    }

    // 4) 阶段 3 逻辑修复未被阶段 4 意外回滚到原章错误文本
    if (bIdx >= 0 && input.stage3FixedBlockMap?.has(bIdx)) {
      const s3 = input.stage3FixedBlockMap.get(bIdx)!;
      if (s3.fixedText !== s3.beforeText && nextText === s3.beforeText) {
        failingSet.add(i);
        issues.push({
          patchIndex: i,
          paragraphIndex: paraNum,
          code: "STAGE3_FACT_REVERTED",
          message: `[P${paraNum ?? "?"}] 阶段 4 润色意外将阶段 3 的逻辑修复回滚为了原章文本`,
        });
      }
    }
  }

  const failingPatchIndices = [...failingSet].sort((a, b) => a - b);
  const validPatches = input.patches.filter((_, idx) => !failingSet.has(idx));
  const rejectedPatches = input.patches.filter((_, idx) => failingSet.has(idx));

  return {
    passed: issues.length === 0,
    issues,
    failingPatchIndices,
    validPatches,
    rejectedPatches,
  };
}

export type ChiefEditorStreamEvent =
  | AgentV2StreamEvent
  | { type: "stage_update"; update: ChiefEditorStageUpdate }
  | { type: "chief_editor_paused"; paused: ChiefEditorPausedState };

export interface RunChiefEditorInput {
  novelId: string;
  chapterId: string | null;
  message: string;
  selection?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  castEntityIds?: string[];
  /** 若用户手动在会话里指定了模型覆盖，则各阶段尊重用户覆盖；未指定则按阶段自动路由最强槽位模型 */
  userOverrideProfileId?: string | null;
  userOverrideModel?: string | null;
  preset?: ChiefEditorPreset;
  pauseOnMajorFork?: boolean;
  resumeState?: ChiefEditorPausedState | null;
  scenePackText?: string;
  allowMcp?: boolean;
  zoneAPrefix?: string;
  baseDynamicContext?: string;
  /** 跨阶段累计 Token 上限（默认 300_000；也可用 YANFIELD_CHIEF_EDITOR_TOKEN_BUDGET 覆盖）。 */
  tokenBudget?: number;
  signal?: AbortSignal;
}

function resolveStageModel(
  role: ModelTaskRole,
  overrideProfileId?: string | null,
  overrideModel?: string | null,
): { selectionId?: string; modelLabel: string } {
  const resolved = resolveProfileForRole(role, overrideProfileId ?? undefined, overrideModel ?? undefined);
  if (!resolved) return { selectionId: overrideProfileId ?? undefined, modelLabel: "默认模型" };
  return {
    selectionId: encodeModelSelection(resolved.profile.id, resolved.profile.model),
    modelLabel: `${resolved.profile.name} / ${resolved.profile.model}`,
  };
}

function buildNumberedChapterText(html: string, title: string): string {
  const blocks = splitBlocks(html);
  if (!blocks.length) return "";
  const numbered = blocks.map((b, i) => `[P${i + 1}] ${stripEdgeNewlines(b.text)}`).join("\n");
  const clipped = numbered.length > 14000 ? `${numbered.slice(0, 14000)}\n…（后续段落如需查看可调用 read_chapter_slice）` : numbered;
  return `【当前章节带段号原文：${title}（共 ${blocks.length} 段）】\n调用 propose_text_patch 时请填写 paragraphIndex 与原文 anchorQuote，replacementText 只放纯小说正文：\n${clipped}`;
}

export async function* runChiefEditorOrchestrator(
  input: RunChiefEditorInput,
): AsyncGenerator<ChiefEditorStreamEvent> {
  const novel = repo.getNovel(input.novelId);
  const outline = repo.getNovelOutline(input.novelId);
  const chapter = input.chapterId ? repo.getChapter(input.chapterId) : null;
  const sourceHtml = chapter?.content ?? "";
  const chapterTitle = chapter?.title ?? "当前章节";
  const pauseOnMajorFork = input.pauseOnMajorFork !== false;

  const isResuming = Boolean(input.resumeState);
  const plan: ChiefEditorPlan = isResuming
    ? {
        preset: input.resumeState!.preset,
        stages: input.resumeState!.plannedStages.filter((s) => s !== "audit" && s !== "critic"),
        readOnlyIntent: false,
        auditFocus: "none",
        writeMode: input.resumeState!.plannedStages.includes("rewrite") ? "rewrite" : "logic_fix",
        includePolish: input.resumeState!.plannedStages.includes("polish"),
        reason: "从重大分歧暂停态续跑，直接衔接阶段 3–5",
      }
    : planChiefEditorStages(input.message, input.preset ?? "auto");

  yield {
    type: "stage_update",
    update: {
      stage: "plan",
      status: "done",
      summary: `${plan.reason}（${plan.stages.join(" → ")}）`,
    },
  };

  let auditReport = input.resumeState?.auditReport ?? "";
  let verifiedProseDefects: string[] = input.resumeState?.verifiedProseDefects ?? [];
  let filteredFalsePositives: string[] = [];
  let memoryPatchesEmitted: MemoryPatchProposal[] = [];
  let totalSteps = 0;

  // 跨阶段累计 Token 熔断：超预算后不再启动新阶段，避免一次「全面精修」把整本书的额度烧光。
  const tokenBudget = resolveTokenBudget(input.tokenBudget);
  let usedTokens = 0;
  const trackUsage = (ev: { type: string; inputTokens?: number; outputTokens?: number }) => {
    if (ev.type !== "usage") return;
    usedTokens += (ev.inputTokens ?? 0) + (ev.outputTokens ?? 0);
  };
  const overBudget = (): boolean => usedTokens >= tokenBudget;
  const budgetSkipUpdate = (
    stage: ChiefEditorStageId,
    role: ModelTaskRole,
    modelLabel: string,
  ): ChiefEditorStreamEvent => ({
    type: "stage_update",
    update: {
      stage,
      status: "skipped",
      role,
      modelLabel,
      summary: `累计已消耗约 ${usedTokens} tokens，超过本轮主编预算上限 ${tokenBudget}，不再启动该阶段`,
    },
  });

  // =========================================================================
  // 阶段 1：前置体检 + 分维深度审计（audit 槽位）
  // =========================================================================
  if (plan.stages.includes("audit") && overBudget()) {
    const auditModel = resolveStageModel("audit", input.userOverrideProfileId, input.userOverrideModel);
    yield budgetSkipUpdate("audit", "audit", auditModel.modelLabel);
  } else if (plan.stages.includes("audit")) {
    const auditModel = resolveStageModel("audit", input.userOverrideProfileId, input.userOverrideModel);
    yield {
      type: "stage_update",
      update: {
        stage: "audit",
        status: "running",
        role: "audit",
        modelLabel: auditModel.modelLabel,
        summary: "正在执行代码级前置体检与分维深度审计…",
      },
    };

    const preflight = buildAuditPreflightBlock({
      novelId: input.novelId,
      chapterId: input.chapterId,
    });
    const focusPrompt =
      plan.auditFocus === "targeted"
        ? "【聚焦核对模式】请仅围绕用户改写诉求相关的人物认知边界、人设口吻与直接关联前情快速核对，输出紧凑结论。"
        : "【分维深度审计】请按以下 3 维交叉核查：① 逻辑/账目/时辰/世界硬规则；② 人物认知边界/OOC/伏笔；③ 文风/节奏/时代出戏词。每条问题必须带四类归因标签（[正文硬伤] / [档案串号/过期] / [前章遗留矛盾] / [疑点待拍板]）与双边 [Pxx] 定位锚点。";

    const auditDynamicContext = [
      preflight.text,
      input.baseDynamicContext,
      focusPrompt,
    ]
      .filter((s) => Boolean(s && s.trim()))
      .join("\n\n");

    let stage1Text = "";
    for await (const ev of runAgentV2Loop({
      novelId: input.novelId,
      chapterId: input.chapterId,
      skill: "continuity_auditor",
      message: input.message,
      selection: input.selection,
      history: input.history,
      castEntityIds: input.castEntityIds,
      profileId: auditModel.selectionId,
      enableCritic: false,
      allowMcp: input.allowMcp,
      zoneAPrefix: input.zoneAPrefix,
      dynamicSystemContext: auditDynamicContext,
      signal: input.signal,
    })) {
      input.signal?.throwIfAborted();
      trackUsage(ev);
      if (ev.type === "text_delta") {
        stage1Text += ev.text;
      } else if (ev.type === "done") {
        totalSteps += ev.totalSteps;
      } else if (ev.type === "usage" || ev.type === "tool_call_start" || ev.type === "tool_call_result" || ev.type === "reasoning_delta") {
        yield ev;
      }
    }
    auditReport = stage1Text.trim();

    yield {
      type: "stage_update",
      update: {
        stage: "audit",
        status: "done",
        role: "audit",
        modelLabel: auditModel.modelLabel,
        summary: preflight.hasDirtyArchive
          ? "已完成分维审计（已触发脏档案防误报保护）"
          : "已完成分维深度审计",
      },
    };
  }

  // =========================================================================
  // 阶段 2：证伪复核与分流闸门（Critic Filter）
  // =========================================================================
  if (plan.stages.includes("critic")) {
    const auditModel = resolveStageModel("audit", input.userOverrideProfileId, input.userOverrideModel);
    yield {
      type: "stage_update",
      update: {
        stage: "critic",
        status: "running",
        role: "audit",
        modelLabel: auditModel.modelLabel,
        summary: "正在核验双边铁证、过滤误报并分流档案补丁…",
      },
    };

    const critic = runCriticFilter(auditReport, input.message);
    verifiedProseDefects = critic.verifiedProseDefects;
    filteredFalsePositives = critic.filteredFalsePositives;
    memoryPatchesEmitted = critic.memoryPatches;

    for (const mp of memoryPatchesEmitted) {
      yield { type: "memory_patch_proposal", proposal: mp };
    }

    // 重大分歧暂停开关：仅当后续打算改正文且存在高代价分歧/前章遗留矛盾时暂停
    if (
      !plan.readOnlyIntent &&
      pauseOnMajorFork &&
      critic.majorForks.length > 0 &&
      (plan.stages.includes("logic_fix") || plan.stages.includes("rewrite"))
    ) {
      const pausedState: ChiefEditorPausedState = {
        auditReport,
        verifiedProseDefects,
        majorForks: critic.majorForks,
        plannedStages: plan.stages,
        preset: plan.preset,
      };
      yield {
        type: "stage_update",
        update: {
          stage: "critic",
          status: "paused",
          role: "audit",
          modelLabel: auditModel.modelLabel,
          filteredFalsePositives: filteredFalsePositives.length,
          summary: `检出 ${critic.majorForks.length} 处需拍板的重大分歧，已暂停等待确认`,
        },
      };
      yield { type: "chief_editor_paused", paused: pausedState };

      const forkBrief = [
        "### 主编执行简报（已在分歧处暂停，未改动正文）",
        "",
        `本轮已核验通过 **${verifiedProseDefects.length}** 条正文硬伤` +
          (filteredFalsePositives.length > 0 ? `、自动过滤 **${filteredFalsePositives.length}** 条无双边铁证误报` : "") +
          (memoryPatchesEmitted.length > 0 ? `、已将 **${memoryPatchesEmitted.length}** 条档案问题分流为记忆补丁提案` : "") +
          "。",
        "",
        "以下条目涉及前章遗留矛盾或高代价互斥方案，请先拍板后再推进正文修改：",
        ...critic.majorForks.map((f, i) => `${i + 1}. ${f}`),
        "",
        "请在下方直接回复你的拍板方案（例如「按方案①改本章」或「跳过第 1 条，其余直接修润」），我将跳过重审直接衔接阶段 3–5 执行修改。",
      ].join("\n");
      yield { type: "text_delta", text: forkBrief };
      yield { type: "done", finishReason: "stop", totalSteps };
      return;
    }

    yield {
      type: "stage_update",
      update: {
        stage: "critic",
        status: "done",
        role: "audit",
        modelLabel: auditModel.modelLabel,
        filteredFalsePositives: filteredFalsePositives.length,
        summary: `核实硬伤 ${verifiedProseDefects.length} 条 · 过滤误报 ${filteredFalsePositives.length} 条 · 分流档案 ${memoryPatchesEmitted.length} 条`,
      },
    };

    // 纯只读审计意图：直接输出审计报告 + 复核简报，严格 0 正文补丁
    if (plan.readOnlyIntent) {
      const brief = [
        auditReport,
        "",
        "---",
        `> 主编复核摘要：核实正文硬伤 ${verifiedProseDefects.length} 条 · 过滤无铁证误报 ${filteredFalsePositives.length} 条 · 分流档案补丁 ${memoryPatchesEmitted.length} 条（只读审计模式，未改动正文）。`,
      ].join("\n");
      yield { type: "text_delta", text: brief };
      yield { type: "done", finishReason: "stop", totalSteps };
      return;
    }
  }

  // 若无目标章节正文，无法执行正文修补阶段
  if (!chapter) {
    yield { type: "text_delta", text: auditReport || "未指定目标章节，请打开具体章节后再执行全能主编精修。" };
    yield { type: "done", finishReason: "stop", totalSteps };
    return;
  }

  // =========================================================================
  // 阶段 3：手术刀级逻辑修复 / 定向改写（rewrite 槽位）
  // =========================================================================
  const stage3Patches: TextPatchProposal[] = [];
  const stage3FixedBlockMap = new Map<number, { beforeText: string; fixedText: string }>();
  let stage3Html = sourceHtml;
  const runStage3 = plan.stages.includes("logic_fix") || plan.stages.includes("rewrite");
  const stage3Id: ChiefEditorStageId = plan.stages.includes("rewrite") ? "rewrite" : "logic_fix";
  const stage3Origin: TextPatchOrigin = stage3Id === "rewrite" ? "rewrite" : "logic_fix";

  if (runStage3 && overBudget()) {
    const rewriteModel = resolveStageModel("rewrite", input.userOverrideProfileId, input.userOverrideModel);
    yield budgetSkipUpdate(stage3Id, "rewrite", rewriteModel.modelLabel);
  } else if (runStage3) {
    const rewriteModel = resolveStageModel("rewrite", input.userOverrideProfileId, input.userOverrideModel);
    const shouldSkipLogicFix =
      stage3Id === "logic_fix" &&
      !isResuming &&
      plan.stages.includes("critic") &&
      verifiedProseDefects.length === 0;

    if (shouldSkipLogicFix) {
      yield {
        type: "stage_update",
        update: {
          stage: stage3Id,
          status: "skipped",
          role: "rewrite",
          modelLabel: rewriteModel.modelLabel,
          summary: "未检出需改写的正文硬伤，跳过逻辑修复阶段",
        },
      };
    } else {
      yield {
        type: "stage_update",
        update: {
          stage: stage3Id,
          status: "running",
          role: "rewrite",
          modelLabel: rewriteModel.modelLabel,
          summary: stage3Id === "rewrite" ? "正在执行定向改写并提交补丁…" : "正在针对核实硬伤执行手术刀级逻辑修复…",
        },
      };

      const numberedOriginal = buildNumberedChapterText(sourceHtml, chapterTitle);
      const stage3TaskContext = [
        input.baseDynamicContext,
        numberedOriginal,
        verifiedProseDefects.length > 0
          ? `【核实通过的待修 [正文硬伤] 清单（仅修以下条目，严禁改动档案问题条目）】\n${verifiedProseDefects.map((d, i) => `${i + 1}. ${d}`).join("\n")}`
          : auditReport
            ? `【参考审计要点】\n${auditReport.slice(0, 3000)}`
            : "",
        isResuming ? `【作者拍板决定】\n${input.message}` : "",
        `【阶段 3 纪律】所有正文改动必须通过 propose_text_patch 提交（附准确 paragraphIndex、anchorQuote、纯小说正文 replacementText 与简明 reason）。`,
      ]
        .filter((s) => Boolean(s && s.trim()))
        .join("\n\n");

      for await (const ev of runAgentV2Loop({
        novelId: input.novelId,
        chapterId: input.chapterId,
        skill: "scene_writer",
        message:
          stage3Id === "rewrite"
            ? input.message
            : `请仅针对核实通过的正文硬伤${isResuming ? "与作者拍板决定" : ""}调用 propose_text_patch 提交精准修复补丁。`,
        selection: input.selection,
        castEntityIds: input.castEntityIds,
        profileId: rewriteModel.selectionId,
        patchOnly: true,
        maxSteps: 8,
        maxReadToolCalls: 6,
        enableCritic: false,
        allowMcp: input.allowMcp,
        zoneAPrefix: input.zoneAPrefix,
        dynamicSystemContext: stage3TaskContext,
        signal: input.signal,
      })) {
        input.signal?.throwIfAborted();
        trackUsage(ev);
        if (ev.type === "text_patch") {
          stage3Patches.push({ ...ev.proposal, origin: stage3Origin });
        } else if (ev.type === "memory_patch_proposal") {
          memoryPatchesEmitted.push(ev.proposal);
          yield ev;
        } else if (ev.type === "done") {
          totalSteps += ev.totalSteps;
        } else if (ev.type === "usage" || ev.type === "tool_call_start" || ev.type === "tool_call_result" || ev.type === "reasoning_delta") {
          yield ev;
        }
      }

      if (stage3Patches.length > 0) {
        const applied3 = applyPatchesToChapterHtml(sourceHtml, stage3Patches);
        stage3Html = applied3.html;
        for (let i = 0; i < stage3Patches.length; i += 1) {
          const bIdx = applied3.blockIndexByPatch[i];
          if (bIdx >= 0) {
            stage3FixedBlockMap.set(bIdx, {
              beforeText: applied3.originalBlocks[bIdx],
              fixedText: applied3.finalBlocks[bIdx],
            });
          }
        }
      }

      yield {
        type: "stage_update",
        update: {
          stage: stage3Id,
          status: "done",
          role: "rewrite",
          modelLabel: rewriteModel.modelLabel,
          summary: `已产出 ${stage3Patches.length} 条${stage3Id === "rewrite" ? "改写" : "逻辑修复"}补丁`,
        },
      };
    }
  }

  // =========================================================================
  // 阶段 4：减法润色（writing 槽位，按需启用）
  // =========================================================================
  const stage4Patches: TextPatchProposal[] = [];
  if (plan.stages.includes("polish") && overBudget()) {
    const writingModel = resolveStageModel("writing", input.userOverrideProfileId, input.userOverrideModel);
    yield budgetSkipUpdate("polish", "writing", writingModel.modelLabel);
  } else if (plan.stages.includes("polish")) {
    const writingModel = resolveStageModel("writing", input.userOverrideProfileId, input.userOverrideModel);
    // 若是 full_refine 且阶段 1-2 检出 0 正文硬伤、仅含档案问题且用户没有单独强调润色，则按需仍可执行润色；
    // 除非显式为纯档案问题且无需改稿（此处仅当 plan.includePolish 为 true 才运行）。
    yield {
      type: "stage_update",
      update: {
        stage: "polish",
        status: "running",
        role: "writing",
        modelLabel: writingModel.modelLabel,
        summary: "正在基于当前稿执行减法润色与去 AI 味精修…",
      },
    };

    const numberedForPolish = buildNumberedChapterText(stage3Html, chapterTitle);
    const lockedFactsText =
      stage3Patches.length > 0
        ? `【阶段 3 已锁定硬事实（严禁回退或篡改）】\n${stage3Patches
            .map((p, i) => `${i + 1}. [P${p.paragraphIndex ?? "?"}] ${p.reason}（已修为：「${p.replacementText.slice(0, 80)}」）`)
            .join("\n")}`
        : "";

    const polishDynamicContext = [
      input.baseDynamicContext,
      numberedForPolish,
      lockedFactsText,
      PROSE_RESTRAINT_RULE,
      "【阶段 4 减法润色指令】只通过 propose_text_patch 提交精准润色补丁：砍掉高频加重副词（竟然/居然/陡然/硬生生/死死/狠狠等）与工业味微动作，打磨对白与画面感，严禁引入现代出戏词，严禁篡改阶段 3 已修复的数字、时辰、器物与剧情事实。",
    ]
      .filter((s) => Boolean(s && s.trim()))
      .join("\n\n");

    for await (const ev of runAgentV2Loop({
      novelId: input.novelId,
      chapterId: input.chapterId,
      skill: "scene_writer",
      message:
        plan.writeMode === "none"
          ? input.message
          : "请在不改动阶段 3 硬事实与剧情节点的前提下，通过 propose_text_patch 执行减法润色与去 AI 味精修。",
      selection: input.selection,
      castEntityIds: input.castEntityIds,
      profileId: writingModel.selectionId,
      patchOnly: true,
      skipReadTools: true,
      maxSteps: 4,
      enableCritic: false,
      allowMcp: false,
      zoneAPrefix: input.zoneAPrefix,
      dynamicSystemContext: polishDynamicContext,
      signal: input.signal,
    })) {
      input.signal?.throwIfAborted();
      trackUsage(ev);
      if (ev.type === "text_patch") {
        stage4Patches.push({ ...ev.proposal, origin: "polish" });
      } else if (ev.type === "done") {
        totalSteps += ev.totalSteps;
      } else if (ev.type === "usage" || ev.type === "tool_call_start" || ev.type === "tool_call_result" || ev.type === "reasoning_delta") {
        yield ev;
      }
    }

    yield {
      type: "stage_update",
      update: {
        stage: "polish",
        status: "done",
        role: "writing",
        modelLabel: writingModel.modelLabel,
        summary: `已产出 ${stage4Patches.length} 条减法润色补丁`,
      },
    };
  }

  // =========================================================================
  // 阶段 5：改后自动回检与最多 1 次定向回炉（self_verify）
  // =========================================================================
  let combinedPatches = mergeStagePatchesAgainstOriginal(sourceHtml, stage3Patches, stage4Patches);
  let retryCount = 0;
  let rejectedPatches: TextPatchProposal[] = [];

  if (plan.stages.includes("self_verify")) {
    const rewriteModel = resolveStageModel("rewrite", input.userOverrideProfileId, input.userOverrideModel);
    yield {
      type: "stage_update",
      update: {
        stage: "self_verify",
        status: "running",
        role: "rewrite",
        modelLabel: rewriteModel.modelLabel,
        summary: "正在执行正文纯度、锁金句、AI 套话/时代词回归与硬事实回检…",
      },
    };

    const chapterLocks = listChapterLocks(chapter.id);
    let verification = verifyChiefEditorPatches({
      beforeHtml: sourceHtml,
      patches: combinedPatches,
      stage3FixedBlockMap,
      chapterLocks,
      novel,
      outline,
    });

    // 若命中异常，带具体失败清单触发最多 1 次定向回炉修正（超预算时不再回炉，避免继续烧额度）
    if (!verification.passed && combinedPatches.length > 0 && overBudget()) {
      yield budgetSkipUpdate("self_verify", "rewrite", rewriteModel.modelLabel);
    } else if (!verification.passed && combinedPatches.length > 0) {
      retryCount = 1;
      const issueListText = verification.issues.map((it, idx) => `${idx + 1}. ${it.message}`).join("\n");
      const failingPatchesText = verification.failingPatchIndices
        .map((idx) => {
          const p = combinedPatches[idx];
          return `- [P${p.paragraphIndex ?? "?"}] 原锚点：「${p.anchorQuote.slice(0, 80)}」 | 异常改稿：「${p.replacementText.slice(0, 100)}」`;
        })
        .join("\n");

      const retryPatches: TextPatchProposal[] = [];
      const retryContext = [
        buildNumberedChapterText(sourceHtml, chapterTitle),
        `【改后回检失败清单（仅修正以下问题补丁）】\n${issueListText}\n\n【待修正补丁】\n${failingPatchesText}`,
        PROSE_RESTRAINT_RULE,
        "【回炉要求】请仅针对上述回检失败的段落重新调用 propose_text_patch：必须输出纯小说正文（严禁 Markdown、编号或解释语），删除新引入的加重副词/时代出戏词，完整保留锁金句与阶段 3 硬事实。",
      ].join("\n\n");

      for await (const ev of runAgentV2Loop({
        novelId: input.novelId,
        chapterId: input.chapterId,
        skill: "scene_writer",
        message: "请根据回检失败清单定向修正上述异常补丁，直接调用 propose_text_patch 提交。",
        profileId: rewriteModel.selectionId,
        patchOnly: true,
        skipReadTools: true,
        maxSteps: 3,
        enableCritic: false,
        allowMcp: false,
        zoneAPrefix: input.zoneAPrefix,
        dynamicSystemContext: retryContext,
        signal: input.signal,
      })) {
        input.signal?.throwIfAborted();
        trackUsage(ev);
        if (ev.type === "text_patch") {
          retryPatches.push(ev.proposal);
        } else if (ev.type === "done") {
          totalSteps += ev.totalSteps;
        } else if (ev.type === "usage" || ev.type === "tool_call_start" || ev.type === "tool_call_result") {
          yield ev;
        }
      }

      if (retryPatches.length > 0) {
        // 用回炉补丁替换同段失败补丁，保留原来源标签
        const nextCombined = [...verification.validPatches];
        const failedOriginByPara = new Map<number, TextPatchOrigin | undefined>();
        for (const idx of verification.failingPatchIndices) {
          const p = combinedPatches[idx];
          if (p.paragraphIndex) failedOriginByPara.set(p.paragraphIndex, p.origin);
        }
        for (const rp of retryPatches) {
          const preservedOrigin = (rp.paragraphIndex ? failedOriginByPara.get(rp.paragraphIndex) : undefined) ?? "polish";
          nextCombined.push({ ...rp, origin: preservedOrigin });
        }
        combinedPatches = mergeStagePatchesAgainstOriginal(sourceHtml, [], nextCombined);
        // 恢复合并后的 origin（mergeStagePatchesAgainstOriginal(..., [], next) 会保留每个 patch 自身 origin）
        verification = verifyChiefEditorPatches({
          beforeHtml: sourceHtml,
          patches: combinedPatches,
          stage3FixedBlockMap,
          chapterLocks,
          novel,
          outline,
        });
      }
    }

    combinedPatches = verification.validPatches;
    rejectedPatches = verification.rejectedPatches;

    yield {
      type: "stage_update",
      update: {
        stage: "self_verify",
        status: "done",
        role: "rewrite",
        modelLabel: rewriteModel.modelLabel,
        retryCount,
        rejectedPatches: rejectedPatches.length,
        summary:
          rejectedPatches.length > 0
            ? `回检通过 ${combinedPatches.length} 条 · 回炉 ${retryCount} 次 · 自动剔除 ${rejectedPatches.length} 条异常补丁`
            : retryCount > 0
              ? `回炉 1 次后全部 ${combinedPatches.length} 条补丁通过回检`
              : `全部 ${combinedPatches.length} 条补丁一次通过回检`,
      },
    };
  }

  // 发射全部通过回检的补丁提案给 run.ts 汇总为唯一 AgentReview 候选
  for (const patch of combinedPatches) {
    yield { type: "text_patch", proposal: patch };
  }

  // 输出精简《主编执行简报》（纯对话汇报，由 prose-purity-gate 保证绝不拼入正文）
  const logicCount = combinedPatches.filter((p) => p.origin === "logic_fix").length;
  const rewriteCount = combinedPatches.filter((p) => p.origin === "rewrite").length;
  const polishCount = combinedPatches.filter((p) => p.origin === "polish").length;

  const summaryLines: string[] = ["### 主编执行简报"];
  if (combinedPatches.length > 0) {
    const breakdown: string[] = [];
    if (logicCount > 0) breakdown.push(`逻辑修复 ${logicCount} 处`);
    if (rewriteCount > 0) breakdown.push(`改写 ${rewriteCount} 处`);
    if (polishCount > 0) breakdown.push(`文风润色 ${polishCount} 处`);
    summaryLines.push(
      `已汇总 **${combinedPatches.length}** 处通过回检的正文修订（${breakdown.join(" · ")}），请点击下方按钮进入正文审阅并逐处确认或微调。`,
    );
  } else {
    summaryLines.push("本轮未生成可写入正文的有效补丁，原章正文保持未改动。");
  }
  if (filteredFalsePositives.length > 0) {
    summaryLines.push(`- 证伪复核：自动过滤 ${filteredFalsePositives.length} 条缺少双边铁证的疑似误报。`);
  }
  if (memoryPatchesEmitted.length > 0) {
    summaryLines.push(`- 档案分流：已生成 ${memoryPatchesEmitted.length} 条记忆补丁建议，请单独确认是否写回档案。`);
  }
  if (retryCount > 0) {
    summaryLines.push(`- 改后回检：触发 ${retryCount} 次定向回炉修正。`);
  }
  if (rejectedPatches.length > 0) {
    summaryLines.push(`- 拦截剔除：${rejectedPatches.length} 条补丁二次回检仍未通过纯度/回退门禁，已自动拦截未送入正文。`);
  }

  yield { type: "text_delta", text: summaryLines.join("\n") };
  yield { type: "done", finishReason: "stop", totalSteps };
}
