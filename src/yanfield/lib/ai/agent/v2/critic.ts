/**
 * A-2 / A-3 双层写后一致性终审器（Hybrid Critic）：
 * 1. Tier 1（0 Token 确定性快检，必跑）：
 *    - 校验 chapter_locks 锁金句冲突；
 *    - 校验 POV / 在场角色 blindSpots 与 misinformed 认知盲区泄密；
 *    - 校验已死亡/已失去状态实体被误写为存活/在场动作；
 *    - 校验本书编审手册 forbiddenTerms 时代违和禁用词（anachronism_term）；
 *    - 校验 activePovGuard 开启时非 POV 角色心理越界（pov_violation）。
 * 2. Tier 2（可选语义模型终审，无 Key / Demo / 超时 / 非法 JSON 自动静默回落 Tier 1）：
 *    - 通过 A-1 completeUnifiedJson 执行严格 JSON Schema 评审，聚焦 4 类高价值叙事问题：
 *      information_source_gap / ooc_voice_drift / motivation_gap / pacing_redundancy。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { z } from "zod";
import { completeUnifiedJson, resolveProfileForRole } from "@/lib/ai/providers/router";
import { listChapterLockViews } from "@/lib/locks/repo";
import { getBookMemoryDb, hasBookMemoryDb } from "@/lib/memory/db";
import { queryCharacterEpistemic, replayWorldState } from "@/lib/memory/replay";
import { readBookAgentPlaybook } from "./playbook";
import type { BookAgentPlaybook, CriticIssue, CriticReport, TextPatchProposal } from "./types";

const STOPWORDS = new Set([
  "已经", "知道", "发现", "其实", "真正", "秘密", "真相", "这个", "那个", "因为", "所以", "但是", "如果", "自己", "他们", "我们",
]);

const SEVERITY_RANK: Record<CriticIssue["severity"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const POV_INNER_THOUGHT_RE = /(?:心中暗想|心里清楚|内心盘算|心下暗忖|心里暗道|暗自思忖|心里盘算|心中暗道|心里明镜似的|心里明白|暗想道)/;

function extractDistinctiveKeywords(summary: string): string[] {
  const quoted: string[] = [];
  for (const m of summary.matchAll(/[「『“"]([^」』”"]{2,20})[」』”"]/g)) {
    if (m[1]?.trim()) quoted.push(m[1].trim());
  }
  const tokens = summary
    .replace(/[，。！？、；：（）()\[\]「」『』“”"'\s]+/g, " ")
    .split(" ")
    .map((s) => s.trim())
    .filter((s) => s.length >= 3 && !STOPWORDS.has(s));

  const out: string[] = [];
  for (const cand of [...quoted, ...tokens]) {
    if (!out.includes(cand)) out.push(cand);
    if (out.length >= 6) break;
  }
  return out;
}

function extractSentenceAround(text: string, needle: string): string {
  const idx = text.indexOf(needle);
  if (idx < 0) return needle;
  const start = Math.max(0, text.lastIndexOf("。", idx) + 1, text.lastIndexOf("\n", idx) + 1);
  const nextPeriod = text.indexOf("。", idx + needle.length);
  const nextNl = text.indexOf("\n", idx + needle.length);
  let end = text.length;
  if (nextPeriod >= 0) end = Math.min(end, nextPeriod + 1);
  if (nextNl >= 0) end = Math.min(end, nextNl);
  return text.slice(start, end).trim().slice(0, 120) || needle;
}

function sortAndDedupeIssues(issues: CriticIssue[]): CriticIssue[] {
  const seen = new Set<string>();
  const deduped: CriticIssue[] = [];
  for (const item of issues) {
    const key = `${item.type}:${item.quote ?? ""}:${item.reason.slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

function buildReportFromIssues(
  issues: CriticIssue[],
  tier: "rule_only" | "hybrid",
): CriticReport {
  const sorted = sortAndDedupeIssues(issues);
  const highCount = sorted.filter((i) => i.severity === "high").length;
  const medCount = sorted.filter((i) => i.severity === "medium").length;
  const lowCount = sorted.filter((i) => i.severity === "low").length;
  const score = Math.max(0, 100 - highCount * 35 - medCount * 15 - lowCount * 5);
  return {
    tier,
    passed: highCount === 0,
    score,
    issues: sorted,
    usedModelReview: tier === "hybrid",
  };
}

export interface RunCriticInput {
  novelId: string;
  chapterId: string | null;
  currentChapterSeq: number;
  draftText: string;
  castEntityIds?: string[];
  proposedPatches?: TextPatchProposal[];
  playbook?: BookAgentPlaybook;
  povCharacterName?: string;
}

export function runConsistencyCritic(input: RunCriticInput): CriticReport {
  const issues: CriticIssue[] = [];
  const draft = input.draftText ?? "";
  const playbook = input.playbook ?? readBookAgentPlaybook(input.novelId);

  // 1. 锁金句冲突快检
  if (input.chapterId) {
    const locks = listChapterLockViews(input.chapterId);
    for (const patch of input.proposedPatches ?? []) {
      if (patch.lockConflict) {
        issues.push({
          type: "lock_conflict",
          severity: "high",
          quote: patch.conflictingLocks?.[0]?.text ?? patch.anchorQuote.slice(0, 80),
          reason: "修订提案触碰了当前章节已锁定的金句区间，已自动阻断覆盖。",
          fixHint: "请调整修改锚点避开锁金句，或由作者手动解锁后再修订。",
        });
      }
    }
    if (issues.length === 0 && locks.length > 0 && draft.trim()) {
      for (const lock of locks) {
        const lockText = lock.quote?.trim();
        if (!lockText || lockText.length < 4) continue;
        const halfLen = Math.max(4, Math.floor(lockText.length * 0.6));
        const head = lockText.slice(0, halfLen);
        if (draft.includes(head) && !draft.includes(lockText)) {
          issues.push({
            type: "lock_conflict",
            severity: "high",
            quote: lockText.slice(0, 80),
            reason: `草稿疑似改写了当前章节锁金句「${lockText.slice(0, 40)}」的局部表述。`,
            fixHint: "保留锁金句原文一字不改，仅改写周围非锁定段落。",
          });
        }
      }
    }
  }

  // 2. A-3 Playbook 时代违和禁用词快检（anachronism_term）
  if (draft.trim() && playbook.forbiddenTerms.length > 0) {
    for (const term of playbook.forbiddenTerms) {
      if (!term || term.length < 2) continue;
      if (draft.includes(term)) {
        issues.push({
          type: "anachronism_term",
          severity: "medium",
          quote: extractSentenceAround(draft, term),
          reason: `草稿命中了本书编审手册中的违和禁用词「${term}」。`,
          fixHint: `将「${term}」替换为符合本书时代语境与文风铁律的表达。`,
        });
      }
    }
  }

  // 3. 认知盲区泄密、死亡状态矛盾与非 POV 心理越界快检
  if (hasBookMemoryDb(input.novelId) && draft.trim()) {
    const db = getBookMemoryDb(input.novelId);
    const targetSeq = Math.max(1, input.currentChapterSeq);
    const snapshot = replayWorldState(db, targetSeq);
    const entityRows = db
      .prepare("SELECT id, name, type, aliases_json FROM entities WHERE is_archived = 0")
      .all() as Array<{ id: string; name: string; type: string; aliases_json: string }>;
    const entityMetaById = new Map(entityRows.map((r) => [r.id, r]));

    const charIds =
      input.castEntityIds && input.castEntityIds.length > 0
        ? input.castEntityIds
        : entityRows.filter((e) => e.type === "character").slice(0, 8).map((e) => e.id);

    const seenLeakFacts = new Set<string>();
    for (const charId of charIds) {
      const meta = entityMetaById.get(charId);
      const charName = meta?.name ?? charId;
      const epistemic = queryCharacterEpistemic(db, charId, targetSeq);

      for (const blind of epistemic.blindSpots) {
        if (seenLeakFacts.has(`${charId}:${blind.id}`)) continue;
        const keywords = extractDistinctiveKeywords(blind.summary);
        const hitKw = keywords.find((kw) => draft.includes(kw));
        if (hitKw) {
          seenLeakFacts.add(`${charId}:${blind.id}`);
          issues.push({
            type: "epistemic_leak",
            severity: "high",
            quote: hitKw,
            reason: `角色「${charName}」在第 ${targetSeq} 章仍处于认知盲区（不知晓：${blind.summary.slice(0, 80)}），草稿疑似泄露关键信息「${hitKw}」。`,
            fixHint: `改写「${charName}」的台词或心理活动，删除其尚未获知的「${hitKw}」相关信息。`,
          });
        }
      }
    }

    // 已死亡实体仍在场发言/行动矛盾快检
    for (const [entId, st] of Object.entries(snapshot.entities)) {
      const meta = entityMetaById.get(entId);
      if (!meta || meta.type !== "character") continue;
      const isDead =
        st.alive === false ||
        st.status === "dead" ||
        st.status === "deceased" ||
        String(st.status ?? "").includes("死亡") ||
        String(st.condition ?? "").includes("死亡");
      if (!isDead) continue;
      let aliases: string[] = [];
      try {
        aliases = JSON.parse(meta.aliases_json || "[]");
      } catch {
        /* ignore */
      }
      const names = [meta.name, ...aliases].filter((n) => n && n.length >= 2);
      for (const n of names) {
        const activeActionPattern = new RegExp(
          `${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[说道笑冷笑道起身走向挥手抬头]`,
        );
        if (activeActionPattern.test(draft)) {
          issues.push({
            type: "state_contradiction",
            severity: "high",
            quote: n,
            reason: `实体「${meta.name}」在截至第 ${targetSeq} 章的重放状态中已标记死亡，但草稿描写其正在主动发言或行动。`,
            fixHint: `确认是否为回忆/闪回场景；若非回忆，请移除「${meta.name}」的在场动作。`,
          });
          break;
        }
      }
    }

    // A-3 非 POV 角色心理越界快检（pov_violation）
    const povName = input.povCharacterName?.trim();
    if (playbook.activePovGuard && povName) {
      const nonPovChars = entityRows.filter(
        (e) => e.type === "character" && e.name.trim() && e.name.trim() !== povName,
      );
      const sentences = draft.split(/[。！？\n]+/).map((s) => s.trim()).filter(Boolean);
      for (const ch of nonPovChars) {
        const hitSentence = sentences.find(
          (sent) => sent.includes(ch.name) && POV_INNER_THOUGHT_RE.test(sent),
        );
        if (hitSentence) {
          issues.push({
            type: "pov_violation",
            severity: "high",
            quote: hitSentence.slice(0, 100),
            reason: `当前开启了单 POV 视角护栏（主视角：${povName}），但草稿直接描写了非 POV 角色「${ch.name}」的内心想法。`,
            fixHint: `改为通过「${ch.name}」的微表情、动作停顿或语气变化，从「${povName}」视角侧面呈现。`,
          });
        }
      }
    }
  } else if (draft.trim() && playbook.activePovGuard && input.povCharacterName?.trim()) {
    // 无 memory.db 时也对明确出现「X心中暗想」的非 POV 句子做兜底检查
    const povName = input.povCharacterName.trim();
    const sentences = draft.split(/[。！？\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const sent of sentences) {
      if (!POV_INNER_THOUGHT_RE.test(sent) || sent.includes(povName)) continue;
      issues.push({
        type: "pov_violation",
        severity: "high",
        quote: sent.slice(0, 100),
        reason: `当前开启了单 POV 视角护栏（主视角：${povName}），该句疑似越界描写了其他角色的内心想法。`,
        fixHint: `改为从「${povName}」视角观察外部神态与动作细节。`,
      });
    }
  }

  return buildReportFromIssues(issues, "rule_only");
}

const semanticCriticIssueSchema = z.object({
  type: z.enum([
    "information_source_gap",
    "ooc_voice_drift",
    "motivation_gap",
    "pacing_redundancy",
  ]),
  severity: z.enum(["high", "medium", "low"]).default("medium"),
  quote: z.string().max(160).optional(),
  reason: z.string().min(1).max(300),
  fixHint: z.string().min(1).max(300),
});

const semanticCriticResponseSchema = z.object({
  issues: z.array(semanticCriticIssueSchema).max(12).default([]),
});

function cleanSemanticJson(raw: string): string {
  let cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);
  return cleaned;
}

export interface RunHybridCriticInput extends RunCriticInput {
  enableSemanticCritic?: boolean;
  profileId?: string | null;
  voiceSamplesText?: string;
  signal?: AbortSignal;
}

/**
 * A-3 双层混合终审（Tier 1 确定性快检 + 可选 Tier 2 语义模型终审，异常自动静默回落 Tier 1）。
 */
export async function runHybridCritic(input: RunHybridCriticInput): Promise<CriticReport> {
  const tier1 = runConsistencyCritic(input);
  if (input.enableSemanticCritic === false || !input.draftText?.trim()) {
    return tier1;
  }

  // 按优先级挑选可用档位：extraction -> utility -> 显式/默认档位
  const routed =
    resolveProfileForRole("extraction") ??
    resolveProfileForRole("utility") ??
    resolveProfileForRole("writing", input.profileId);
  if (!routed) {
    return tier1;
  }

  const blindSpotNotes: string[] = [];
  if (hasBookMemoryDb(input.novelId)) {
    try {
      const db = getBookMemoryDb(input.novelId);
      const targetSeq = Math.max(1, input.currentChapterSeq);
      const entityRows = db
        .prepare("SELECT id, name FROM entities WHERE type = 'character' AND is_archived = 0 LIMIT 6")
        .all() as Array<{ id: string; name: string }>;
      for (const ch of entityRows) {
        const ep = queryCharacterEpistemic(db, ch.id, targetSeq);
        if (ep.blindSpots.length > 0) {
          blindSpotNotes.push(
            `${ch.name} 不知晓：${ep.blindSpots.slice(0, 3).map((b) => b.summary).join("；")}`,
          );
        }
      }
    } catch {
      /* ignore */
    }
  }

  const systemPrompt =
    "你是严谨的长篇小说深度编审终审器。只输出严格 JSON：" +
    '{"issues":[{"type":"information_source_gap|ooc_voice_drift|motivation_gap|pacing_redundancy","severity":"high|medium|low","quote":"原文定位句","reason":"问题原因","fixHint":"可执行最小修改建议"}]}。' +
    "若无明显问题返回 {\"issues\":[]}。禁止输出 Markdown 代码块或多余解释。";

  const userPrompt = [
    `【待终审草稿】\n${input.draftText.slice(0, 4500)}`,
    blindSpotNotes.length > 0 ? `【角色认知盲区】\n${blindSpotNotes.join("\n")}` : "",
    input.voiceSamplesText ? `【角色历史口吻样本】\n${input.voiceSamplesText.slice(0, 1200)}` : "",
    input.povCharacterName ? `【当前主视角 POV】${input.povCharacterName}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const onParentAbort = () => controller.abort();
  input.signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    const res = await completeUnifiedJson(
      "extraction",
      {
        systemStaticPrefix: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
        temperature: 0.1,
        maxOutputTokens: 1400,
        responseFormat: { type: "json_object" },
        signal: controller.signal,
      },
      routed.profile.id,
    );
    const parsedJson = JSON.parse(cleanSemanticJson(res.text));
    const validated = semanticCriticResponseSchema.safeParse(parsedJson);
    if (!validated.success) {
      return tier1;
    }
    const mergedIssues: CriticIssue[] = [
      ...tier1.issues,
      ...validated.data.issues.map((i) => ({
        type: i.type,
        severity: i.severity,
        ...(i.quote ? { quote: i.quote } : {}),
        reason: i.reason,
        fixHint: i.fixHint,
      })),
    ];
    return buildReportFromIssues(mergedIssues, "hybrid");
  } catch {
    // 超时 / 无网络 / 非法 JSON / 上游 500：自动静默回落 Tier 1，绝不阻断生成
    return tier1;
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener("abort", onParentAbort);
  }
}
