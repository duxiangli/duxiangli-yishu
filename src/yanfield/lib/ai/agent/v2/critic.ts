/**
 * A-2 写后一致性终审器（Critic）：
 * 1. 0 Token 确定性快检：
 *    - 校验 chapter_locks 锁金句冲突（补丁锚点或草稿触碰锁定区间）；
 *    - 校验 POV / 在场角色 blindSpots 与 misinformed 认知盲区泄密；
 *    - 校验已死亡/已失去状态实体被误写为存活/在场动作。
 * 2. 可选轻量模型复审（离线或未配置时平滑使用确定性结果）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { listChapterLockViews } from "@/lib/locks/repo";
import { getBookMemoryDb, hasBookMemoryDb } from "@/lib/memory/db";
import { queryCharacterEpistemic, replayWorldState } from "@/lib/memory/replay";
import type { CriticIssue, CriticReport, TextPatchProposal } from "./types";

const STOPWORDS = new Set([
  "已经", "知道", "发现", "其实", "真正", "秘密", "真相", "这个", "那个", "因为", "所以", "但是", "如果", "自己", "他们", "我们",
]);

function extractDistinctiveKeywords(summary: string): string[] {
  // 提取引号内专名或 >= 3 字的核心词段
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

export interface RunCriticInput {
  novelId: string;
  chapterId: string | null;
  currentChapterSeq: number;
  draftText: string;
  castEntityIds?: string[];
  proposedPatches?: TextPatchProposal[];
}

export function runConsistencyCritic(input: RunCriticInput): CriticReport {
  const issues: CriticIssue[] = [];
  const draft = input.draftText ?? "";

  // 1. 锁金句冲突快检（检查提案补丁 + 检查草稿是否直接要求替换锁定金句）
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

  // 2. 认知盲区泄密 & 已死亡/失活状态矛盾快检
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

    // 3. 已死亡实体仍在场发言/行动矛盾快检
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
      try { aliases = JSON.parse(meta.aliases_json || "[]"); } catch {}
      const names = [meta.name, ...aliases].filter((n) => n && n.length >= 2);
      for (const n of names) {
        const activeActionPattern = new RegExp(`${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[说道笑冷笑道起身走向挥手抬头]`);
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
  }

  const highCount = issues.filter((i) => i.severity === "high").length;
  const medCount = issues.filter((i) => i.severity === "medium").length;
  const score = Math.max(0, 100 - highCount * 35 - medCount * 15);
  return {
    passed: highCount === 0,
    score,
    issues,
    usedModelReview: false,
  };
}
