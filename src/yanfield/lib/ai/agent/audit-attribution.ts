/**
 * 逻辑审计（continuity_auditor）报告归因解析与「按诊断修改正文」分流组装（纯函数，前后端共享，0 服务端依赖）。
 *
 * 四类归因标签：
 * - [正文硬伤]       -> 允许进入 patchOnly 正文待修改清单
 * - [档案串号/过期]   -> 分流至记忆补丁，严禁改动正文
 * - [前章遗留矛盾]   -> 需作者拍板以哪章为准，未经拍板严禁擅改正文
 * - [疑点待拍板]     -> 证据不足或语境多义，未经拍板严禁擅改正文
 */

export type AuditAttributionCategory =
  | "proseDefect"
  | "archiveIssue"
  | "priorChapterConflict"
  | "openQuestion";

export const AUDIT_ATTRIBUTION_TAGS: Readonly<Record<AuditAttributionCategory, string>> = {
  proseDefect: "[正文硬伤]",
  archiveIssue: "[档案串号/过期]",
  priorChapterConflict: "[前章遗留矛盾]",
  openQuestion: "[疑点待拍板]",
};

export const AUDIT_PATCH_ONLY_ISOLATION_DIRECTIVE =
  "[档案串号/过期] 已分流至记忆补丁，严禁改动正文；[前章遗留矛盾] 与 [疑点待拍板] 未经作者在输入框明确拍板前严禁擅改正文。";

export interface AuditAttributionItem {
  category: AuditAttributionCategory;
  tag: string;
  text: string;
}

export interface AuditAttributionCounts {
  proseDefect: number;
  archiveIssue: number;
  priorChapterConflict: number;
  openQuestion: number;
  total: number;
}

export interface AuditAttributionSummary {
  hasStructuredTags: boolean;
  counts: AuditAttributionCounts;
  items: AuditAttributionItem[];
  proseDefectItems: AuditAttributionItem[];
  archiveIssueItems: AuditAttributionItem[];
  priorChapterConflictItems: AuditAttributionItem[];
  openQuestionItems: AuditAttributionItem[];
}

const SECTION_HEADING_RE = /^(?:#{1,6}\s+|[一二三四五六七八九十]+、)/;
const GENERIC_LIST_ITEM_RE = /^(?:[-*•]\s+|\d+[.、)）]\s+)/;
// 兼容列表前缀、加粗、可选 [error]/[warn]/[info] 级别标，以及半角/全角方括号
const TAGGED_ITEM_HEAD_RE =
  /^(?:(?:[-*•]\s+|\d+[.、)）]\s+)?)(?:\*\*\s*)?(?:(?:\[(?:error|warn|warning|info|高|中|低)\]|【(?:error|warn|warning|info|高|中|低)】)\s*)?(?:\*\*\s*)?[\[【]\s*(正文硬伤|档案串号\s*\/\s*过期|前章遗留矛盾|疑点待拍板)\s*[\]】]/i;

function normalizeCategory(rawLabel: string): AuditAttributionCategory {
  const compact = rawLabel.replace(/\s+/g, "");
  if (compact === "正文硬伤") return "proseDefect";
  if (compact === "档案串号/过期") return "archiveIssue";
  if (compact === "前章遗留矛盾") return "priorChapterConflict";
  return "openQuestion";
}

/**
 * 解析逻辑审计报告中的四类归因条目与计数。
 * 若报告为历史无标签格式，返回 hasStructuredTags: false，由调用方平滑回退完整报告。
 */
export function parseAuditAttribution(report: string): AuditAttributionSummary {
  const lines = (report ?? "").replace(/\r\n/g, "\n").split("\n");
  const items: AuditAttributionItem[] = [];

  let currentCategory: AuditAttributionCategory | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentCategory) return;
    const joined = currentLines.join("\n").trim();
    if (joined) {
      items.push({
        category: currentCategory,
        tag: AUDIT_ATTRIBUTION_TAGS[currentCategory],
        text: joined,
      });
    }
    currentCategory = null;
    currentLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const headMatch = trimmed.match(TAGGED_ITEM_HEAD_RE);
    if (headMatch?.[1]) {
      flush();
      currentCategory = normalizeCategory(headMatch[1]);
      currentLines = [rawLine.trimEnd()];
      continue;
    }

    if (!currentCategory) continue;

    // 遇到新大节标题（如「二、简要核验结论」或「### ...」）或未带标签的新一级列表项时收口当前条目
    if (SECTION_HEADING_RE.test(trimmed)) {
      flush();
      continue;
    }
    if (GENERIC_LIST_ITEM_RE.test(trimmed) && !/^\s+/.test(rawLine)) {
      flush();
      continue;
    }

    currentLines.push(rawLine.trimEnd());
  }
  flush();

  const proseDefectItems = items.filter((i) => i.category === "proseDefect");
  const archiveIssueItems = items.filter((i) => i.category === "archiveIssue");
  const priorChapterConflictItems = items.filter((i) => i.category === "priorChapterConflict");
  const openQuestionItems = items.filter((i) => i.category === "openQuestion");

  return {
    hasStructuredTags: items.length > 0,
    counts: {
      proseDefect: proseDefectItems.length,
      archiveIssue: archiveIssueItems.length,
      priorChapterConflict: priorChapterConflictItems.length,
      openQuestion: openQuestionItems.length,
      total: items.length,
    },
    items,
    proseDefectItems,
    archiveIssueItems,
    priorChapterConflictItems,
    openQuestionItems,
  };
}

export interface BuildAuditPatchOnlyScenePackResult {
  scenePackText: string;
  summary: AuditAttributionSummary;
  /** 结构化归因报告且没有任何 [正文硬伤] 条目时为 true */
  noProseDefects: boolean;
}

/**
 * 按归因分流组装「按诊断修改正文」（patchOnly）的附带任务载荷：
 * - 带 4 类标签的结构化报告：仅将 [正文硬伤] 列入待修改正文清单，强制附带隔离纪律；
 * - 0 条 [正文硬伤]：明确禁止擅改正文，除非作者在输入框中明确拍板；
 * - 无标签旧格式报告：平滑回退完整诊断报告。
 */
export function buildAuditPatchOnlyScenePack(
  report: string,
  disciplineText?: string,
): BuildAuditPatchOnlyScenePackResult {
  const trimmedReport = (report ?? "").trim();
  const summary = parseAuditAttribution(trimmedReport);
  const discipline = disciplineText?.trim() ?? "";

  if (!summary.hasStructuredTags) {
    const body = `【诊断报告】\n${trimmedReport}`;
    return {
      scenePackText: discipline ? `${body}\n\n${discipline}` : body,
      summary,
      noProseDefects: false,
    };
  }

  const c = summary.counts;
  const headerLines = [
    `【诊断归因分流】正文硬伤 ${c.proseDefect} 条 · 档案串号/过期 ${c.archiveIssue} 条 · 前章遗留矛盾 ${c.priorChapterConflict} 条 · 疑点待拍板 ${c.openQuestion} 条`,
    `【归因隔离纪律】${AUDIT_PATCH_ONLY_ISOLATION_DIRECTIVE}`,
  ];

  const noProseDefects = c.proseDefect === 0;
  let targetSection: string;
  if (noProseDefects) {
    targetSection =
      "【待修改正文清单】\n本次诊断未发现 [正文硬伤]。除非作者在输入框中明确拍板修改哪条 [前章遗留矛盾] 或 [疑点待拍板]，否则严禁调用 propose_text_patch 改动任何正文（若需修复档案串号/过期，仅提交 propose_memory_patch）。";
  } else {
    const numberedProseItems = summary.proseDefectItems
      .map((item, idx) => {
        // 若条目本身已以数字序号开头则保留原样，否则补统一序号
        const stripped = item.text.replace(/^\s*(?:[-*•]\s+|\d+[.、)）]\s+)/, "");
        return `${idx + 1}. ${stripped}`;
      })
      .join("\n\n");
    targetSection = `【待修改正文清单（仅针对以下 [正文硬伤] 调用 propose_text_patch）】\n${numberedProseItems}`;
  }

  const parts = [headerLines.join("\n"), targetSection];
  if (discipline) parts.push(discipline);

  return {
    scenePackText: parts.join("\n\n"),
    summary,
    noProseDefects,
  };
}
