/**
 * 逻辑审计（continuity_auditor）代码级前置体检模块（纯服务端、只读、毫秒级、0 模型成本）：
 * 1. 档案健康度体检：核查 story_archives 与派生 memory.db 的 chapters 表对比真实章节树，
 *    识别 MISMATCH（序号/标题串号、指向已删章节）、STALE（过期脏档案）、MISSING（紧邻前章无档案），
 *    命中 MISMATCH/STALE 时强制注入禁止据此报正文硬伤的硬指令。
 * 2. 确定性表层预扫：定位当前章高频加重副词/AI 套话的 [Pxx] 段落号；按作品题材/总纲/禁用词条件
 *    激活古代/架空现代词违和预扫（现代都市/科幻自动静默），并附带语境复核提示。
 * 3. 严格限流截断（默认 <= 950 字，硬顶 <= 1000 字），绝不挤占 12 步工具预算与上下文窗口。
 *
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { splitBlocks } from "@/lib/diff/blocks";
import { getBookMemoryDb, hasBookMemoryDb } from "@/lib/memory/db";
import * as repo from "@/lib/repo";
import type { ChapterSummary, Novel, NovelOutline, StoryArchive } from "@/lib/types";

export const AUDIT_PREFLIGHT_MARKER = "[前置体检单]";
export const DEFAULT_AUDIT_PREFLIGHT_MAX_CHARS = 950;
export const HARD_AUDIT_PREFLIGHT_MAX_CHARS = 1000;
export const MAX_PARAS_PER_TERM = 8;

export const AUDIT_DIRTY_ARCHIVE_DIRECTIVE =
  "凡标为 MISMATCH / STALE 的档案严禁直接作为判定正文冲突的依据；须以真实章节正文为准，若确属档案错误须归类为 [档案串号/过期] 并仅提交 propose_memory_patch，严禁据此报正文硬伤。";

export const AUDIT_ANACHRONISM_DISCLAIMER =
  "仅供结合语境复核，若属穿越者内心独白或刻意设定请勿误判。";

export const EMPHATIC_CLICHE_TERMS: readonly string[] = [
  "竟然",
  "居然",
  "陡然",
  "骤然",
  "猛然",
  "赫然",
  "死死",
  "狠狠",
  "重重",
  "硬生生",
  "活生生",
  "生生",
  "硬是",
  "足足",
  "整整",
  "堪堪",
  "浑身一震",
  "倒吸一口凉气",
  "瞳孔骤缩",
  "指节发白",
  "喉结滚动",
  "扯了扯嘴角",
];

// 长词排在短词前面，便于单段内去重（例如「底层逻辑」不再重复记为「逻辑」，「大概率」不再重复记为「概率」）
export const MODERN_ANACHRONISM_TERMS: readonly string[] = [
  "核心竞争力",
  "底层逻辑",
  "降维打击",
  "心理素质",
  "情绪价值",
  "性价比",
  "大概率",
  "逻辑",
  "概率",
  "效率",
  "反馈",
  "流程",
  "公里",
  "厘米",
  "毫米",
  "分钟",
  "秒钟",
  "赋能",
  "闭环",
  "复盘",
  "抓手",
  "内卷",
  "破防",
  "社死",
];

const EXPLICIT_MODERN_BAN_RE =
  /(?:禁(?:用|止)?现代(?:词|用语|口癖|词汇|术语)|不得(?:出现|使用)现代(?:词|用语|术语)|避免现代(?:词|用语|术语)|严禁现代(?:词|用语|术语)|禁用现代工业|古风用语|古代用语)/;

const HISTORICAL_GENRE_RE =
  /(?:历史|古代|古风|古言|架空历史|架空古|武侠|仙侠|修仙|修真|玄幻|宫斗|宅斗|朝堂|江湖|晚明|大明|明朝|明末|大唐|唐朝|大宋|宋朝|大清|清朝|大汉|汉朝|三国|战国|春秋|秦朝|隋唐|南北朝|两晋|元朝|民国|漕运|科举|书院|府衙|衙门|锦衣卫|皇宫|太守|县令|秀才|举人|宗门|仙门|修道|古装|穿越古代|穿回古代|穿明|穿唐|穿宋|穿清|穿汉)/;

const MODERN_OR_SCIFI_GENRE_RE =
  /(?:现代都市|都市言情|都市职场|都市异能|现代言情|现实题材|当代都市|都市|现代|科幻|赛博|星际|未来世界|太空歌剧|机甲|写字楼|互联网公司|程序员|职场|商战|校园|刑侦)/;

const STALE_LAG_THRESHOLD_MS = 1000;

export type ArchiveHealthTag = "MISMATCH" | "STALE" | "MISSING";

export interface ArchiveHealthFinding {
  tags: ArchiveHealthTag[];
  source: "story_archive" | "memory_db" | "chapter_tree";
  archiveId?: string;
  chapterId?: string | null;
  chapterSeq?: number | null;
  reason: string;
  priority: number;
}

export interface TermHitSummary {
  term: string;
  totalOccurrences: number;
  paragraphs: number[];
}

export interface SurfacePrescanResult {
  historicalMode: boolean;
  emphaticHits: TermHitSummary[];
  anachronismHits: TermHitSummary[];
}

export interface AuditPreflightResult {
  text: string;
  findings: ArchiveHealthFinding[];
  hasDirtyArchive: boolean;
  surface: SurfacePrescanResult;
}

export interface CanonicalChapterEntry {
  id: string;
  seq: number;
  title: string;
  updatedAt: string;
}

export interface MemoryChapterRow {
  id: string;
  seqOrder: number;
  title: string;
  state: string;
  dirtyReason?: string | null;
  verifiedAt?: string | null;
  updatedAt: string;
}

export interface AuditPreflightDataInput {
  novel?: Pick<Novel, "title" | "genre" | "tags" | "synopsis" | "styleGuide" | "forbiddenWords"> | null;
  outline?: Pick<NovelOutline, "premise" | "theme" | "tone" | "mainPlot" | "ending" | "subplots" | "worldRules"> | null;
  chapters: CanonicalChapterEntry[];
  currentChapterId: string | null;
  currentChapterContent: string;
  archives: StoryArchive[];
  memoryChapters?: MemoryChapterRow[];
  maxChars?: number;
}

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT_MAP: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
};

/** 解析阿拉伯数字或中文章节序号（支持 1–9999，如「2」「四」「十二」「一百零五」）。 */
export function parseChineseChapterNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  let total = 0;
  let current = 0;
  let sawValid = false;
  for (const ch of s) {
    if (ch in CN_DIGIT_MAP) {
      current = CN_DIGIT_MAP[ch];
      sawValid = true;
    } else if (ch in CN_UNIT_MAP) {
      const unit = CN_UNIT_MAP[ch];
      total += (current === 0 && unit === 10 && total === 0 ? 1 : current) * unit;
      current = 0;
      sawValid = true;
    } else {
      return null;
    }
  }
  const result = total + current;
  return sawValid && result > 0 ? result : null;
}

/** 从档案标题或摘要开头提取首个「第X章」序号。 */
export function extractLeadingChapterSeq(text: string): number | null {
  const head = text.trim().slice(0, 120);
  if (!head) return null;
  const match = head.match(/第([0-9零〇一二两三四五六七八九十百千]{1,8})章/);
  if (!match?.[1]) return null;
  return parseChineseChapterNumber(match[1]);
}

function normalizeCoreTitle(raw: string): string {
  let s = raw.trim();
  if (!s) return "";
  // 若形如「第2章《第四章 一碗稠粥买三条命》：...」，优先取书名号内部作为标题核心
  const guillemet = s.match(/《([^》]{1,80})》/);
  if (guillemet?.[1]) {
    s = guillemet[1].trim();
  } else {
    s = s.split(/[\r\n]/)[0]?.trim() ?? s;
  }
  s = s.replace(/^第[0-9零〇一二两三四五六七八九十百千]{1,8}章[\s:：·\-—.、]*/g, "");
  return s.replace(/[\s《》「」『』“”"'·\-—:：.,，。!?！？]/g, "").toLowerCase();
}

function parseTimestampMs(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function isChapterNewerThan(chapterUpdatedAt?: string | null, archiveUpdatedAt?: string | null): boolean {
  const chMs = parseTimestampMs(chapterUpdatedAt);
  const archMs = parseTimestampMs(archiveUpdatedAt);
  if (chMs === null || archMs === null) return false;
  return chMs - archMs > STALE_LAG_THRESHOLD_MS;
}

/**
 * 题材感知开关：仅当作品题材/标签/简介/文风指南/总纲/世界硬规则命中古代/历史/架空/武侠/仙侠
 * 或显式「禁现代词」信号时开启现代词违和预扫；现代都市/科幻默认静默。
 */
export function isHistoricalGenreContext(
  novel?: Pick<Novel, "title" | "genre" | "tags" | "synopsis" | "styleGuide" | "forbiddenWords"> | null,
  outline?: Pick<NovelOutline, "premise" | "theme" | "tone" | "mainPlot" | "ending" | "subplots" | "worldRules"> | null,
): boolean {
  const pieces: string[] = [];
  if (novel) {
    pieces.push(
      novel.genre ?? "",
      ...(novel.tags ?? []),
      novel.synopsis ?? "",
      novel.styleGuide ?? "",
      ...(novel.forbiddenWords ?? []),
    );
  }
  if (outline) {
    pieces.push(
      outline.premise ?? "",
      outline.theme ?? "",
      outline.tone ?? "",
      outline.mainPlot ?? "",
      outline.ending ?? "",
      ...(outline.subplots ?? []),
      ...(outline.worldRules ?? []),
    );
  }
  const combined = pieces.join("\n");
  if (!combined.trim()) return false;
  if (EXPLICIT_MODERN_BAN_RE.test(combined)) return true;

  const hasHistorical = HISTORICAL_GENRE_RE.test(combined);
  if (!hasHistorical) return false;

  const primaryGenreText = [novel?.genre ?? "", ...(novel?.tags ?? []), outline?.tone ?? ""].join(" ");
  if (HISTORICAL_GENRE_RE.test(primaryGenreText)) return true;
  if (MODERN_OR_SCIFI_GENRE_RE.test(primaryGenreText)) return false;

  return !MODERN_OR_SCIFI_GENRE_RE.test(combined);
}

function scanParagraphTerms(paragraphs: string[], terms: readonly string[], avoidOverlap: boolean): TermHitSummary[] {
  const byTerm = new Map<string, { total: number; paras: number[] }>();
  for (let i = 0; i < paragraphs.length; i += 1) {
    const text = paragraphs[i];
    if (!text) continue;
    const occupied: Array<[number, number]> = [];
    for (const term of terms) {
      let from = 0;
      let paraHits = 0;
      while (from < text.length) {
        const idx = text.indexOf(term, from);
        if (idx < 0) break;
        const end = idx + term.length;
        const overlaps = avoidOverlap && occupied.some(([s, e]) => idx < e && end > s);
        if (!overlaps) {
          paraHits += 1;
          if (avoidOverlap) occupied.push([idx, end]);
        }
        from = end;
      }
      if (paraHits > 0) {
        let entry = byTerm.get(term);
        if (!entry) {
          entry = { total: 0, paras: [] };
          byTerm.set(term, entry);
        }
        entry.total += paraHits;
        entry.paras.push(i + 1);
      }
    }
  }

  return [...byTerm.entries()]
    .map(([term, info]) => ({
      term,
      totalOccurrences: info.total,
      paragraphs: info.paras,
    }))
    .sort((a, b) => b.totalOccurrences - a.totalOccurrences || (a.paragraphs[0] ?? 0) - (b.paragraphs[0] ?? 0));
}

function formatTermHits(hits: TermHitSummary[], maxTerms: number): string {
  return hits
    .slice(0, maxTerms)
    .map((h) => {
      const shown = h.paragraphs.slice(0, MAX_PARAS_PER_TERM).map((p) => `[P${p}]`).join("");
      const suffix = h.paragraphs.length > MAX_PARAS_PER_TERM ? "等" : "";
      return `${h.term}(${h.totalOccurrences}):${shown}${suffix}`;
    })
    .join("；");
}

function inspectArchiveHealth(input: AuditPreflightDataInput): ArchiveHealthFinding[] {
  const findings: ArchiveHealthFinding[] = [];
  const chapterById = new Map<string, CanonicalChapterEntry>();
  const chapterBySeq = new Map<number, CanonicalChapterEntry>();
  for (const ch of input.chapters) {
    chapterById.set(ch.id, ch);
    chapterBySeq.set(ch.seq, ch);
  }
  const currentChapter = input.currentChapterId ? chapterById.get(input.currentChapterId) ?? null : null;
  const currentSeq = currentChapter?.seq ?? null;

  const archivedChapterIds = new Set<string>();
  const verifiedMemoryChapterIds = new Set<string>();

  const priorityForSeq = (seq: number | null | undefined, hasMismatch: boolean): number => {
    let score = hasMismatch ? 0 : 10;
    if (currentSeq !== null && seq !== null && seq !== undefined) {
      const dist = Math.abs(seq - currentSeq);
      if (dist === 0) score += 0;
      else if (dist === 1) score += 1;
      else score += 2 + Math.min(dist, 50) * 0.01;
    } else {
      score += 5;
    }
    return score;
  };

  // 1) 主库 story_archives 体检
  for (const arch of input.archives) {
    if (arch.chapterId) archivedChapterIds.add(arch.chapterId);
    const tags: ArchiveHealthTag[] = [];
    const reasons: string[] = [];

    if (!arch.chapterId) {
      // 无关联 chapterId 的孤立档案：若摘要/标题带章号且对应章存在但标题不符也记 MISMATCH
      const headerSeq = extractLeadingChapterSeq(arch.chapterSummary) ?? extractLeadingChapterSeq(arch.chapterTitle);
      if (arch.status === "stale") {
        tags.push("STALE");
        reasons.push("档案状态为 stale");
      }
      if (headerSeq !== null) {
        const realBySeq = chapterBySeq.get(headerSeq);
        if (realBySeq) {
          const archCore = normalizeCoreTitle(arch.chapterTitle || arch.chapterSummary);
          const realCore = normalizeCoreTitle(realBySeq.title);
          if (archCore && realCore && archCore !== realCore) {
            tags.push("MISMATCH");
            reasons.push(`未绑 chapterId 且标题与真实第${realBySeq.seq}章《${realBySeq.title}》不符`);
          }
        }
      }
      if (tags.length > 0) {
        findings.push({
          tags,
          source: "story_archive",
          archiveId: arch.id,
          chapterId: null,
          chapterSeq: headerSeq,
          reason: reasons.join("；"),
          priority: priorityForSeq(headerSeq, tags.includes("MISMATCH")),
        });
      }
      continue;
    }

    const real = chapterById.get(arch.chapterId);
    if (!real) {
      findings.push({
        tags: ["MISMATCH"],
        source: "story_archive",
        archiveId: arch.id,
        chapterId: arch.chapterId,
        chapterSeq: arch.orderIndex > 0 ? arch.orderIndex : null,
        reason: `指向已删除/不存在的章节 ${arch.chapterId}`,
        priority: priorityForSeq(null, true),
      });
      continue;
    }

    const mismatchParts: string[] = [];
    if (arch.orderIndex > 0 && arch.orderIndex !== real.seq) {
      mismatchParts.push(`档案序号第${arch.orderIndex}章≠真实第${real.seq}章`);
    }
    const summarySeq = extractLeadingChapterSeq(arch.chapterSummary);
    if (summarySeq !== null && summarySeq !== real.seq) {
      mismatchParts.push(`摘要头标第${summarySeq}章≠真实第${real.seq}章`);
    }
    const titleSeq = extractLeadingChapterSeq(arch.chapterTitle);
    if (titleSeq !== null && titleSeq !== real.seq) {
      mismatchParts.push(`档案标题标第${titleSeq}章≠真实第${real.seq}章`);
    }
    const archTitleCore = normalizeCoreTitle(arch.chapterTitle);
    const realTitleCore = normalizeCoreTitle(real.title);
    if (archTitleCore && realTitleCore && archTitleCore !== realTitleCore) {
      mismatchParts.push(`档案标题「${arch.chapterTitle.slice(0, 24)}」≠真实《${real.title.slice(0, 24)}》`);
    }
    if (mismatchParts.length > 0) {
      tags.push("MISMATCH");
      reasons.push(mismatchParts.join("，"));
    }

    const staleParts: string[] = [];
    if (arch.status === "stale") {
      staleParts.push("档案状态为 stale");
    }
    if (isChapterNewerThan(real.updatedAt, arch.updatedAt)) {
      staleParts.push("正文更新时间晚于档案");
    }
    if (staleParts.length > 0) {
      tags.push("STALE");
      reasons.push(staleParts.join("，"));
    }

    if (tags.length > 0) {
      findings.push({
        tags,
        source: "story_archive",
        archiveId: arch.id,
        chapterId: real.id,
        chapterSeq: real.seq,
        reason: reasons.join("；"),
        priority: priorityForSeq(real.seq, tags.includes("MISMATCH")),
      });
    }
  }

  // 2) 派生 memory.db chapters 表体检（仅当存在时）
  for (const mem of input.memoryChapters ?? []) {
    if (mem.state === "verified") {
      verifiedMemoryChapterIds.add(mem.id);
    }
    const real = chapterById.get(mem.id);
    const tags: ArchiveHealthTag[] = [];
    const reasons: string[] = [];

    if (!real) {
      findings.push({
        tags: ["MISMATCH"],
        source: "memory_db",
        chapterId: mem.id,
        chapterSeq: mem.seqOrder,
        reason: `记忆库章节 ${mem.id}（第${mem.seqOrder}章）在主库不存在`,
        priority: priorityForSeq(null, true),
      });
      continue;
    }

    const mismatchParts: string[] = [];
    if (mem.seqOrder > 0 && mem.seqOrder !== real.seq) {
      mismatchParts.push(`记忆库序号第${mem.seqOrder}章≠真实第${real.seq}章`);
    }
    const memCore = normalizeCoreTitle(mem.title);
    const realCore = normalizeCoreTitle(real.title);
    if (memCore && realCore && memCore !== realCore) {
      mismatchParts.push(`记忆库标题「${mem.title.slice(0, 20)}」≠真实《${real.title.slice(0, 20)}》`);
    }
    if (mismatchParts.length > 0) {
      tags.push("MISMATCH");
      reasons.push(mismatchParts.join("，"));
    }

    const staleParts: string[] = [];
    if (mem.state === "dirty") {
      staleParts.push("记忆库状态为 dirty");
    }
    if (isChapterNewerThan(real.updatedAt, mem.updatedAt)) {
      staleParts.push("正文更新时间晚于记忆库");
    }
    if (staleParts.length > 0) {
      tags.push("STALE");
      reasons.push(staleParts.join("，"));
    }

    if (tags.length > 0) {
      findings.push({
        tags,
        source: "memory_db",
        chapterId: real.id,
        chapterSeq: real.seq,
        reason: reasons.join("；"),
        priority: priorityForSeq(real.seq, tags.includes("MISMATCH")),
      });
    }
  }

  // 3) 紧邻前章 MISSING 检查
  if (currentSeq !== null && currentSeq > 1) {
    const prev = chapterBySeq.get(currentSeq - 1);
    if (prev && !archivedChapterIds.has(prev.id) && !verifiedMemoryChapterIds.has(prev.id)) {
      findings.push({
        tags: ["MISSING"],
        source: "chapter_tree",
        chapterId: prev.id,
        chapterSeq: prev.seq,
        reason: `紧邻前章第${prev.seq}章《${prev.title.slice(0, 24)}》(${prev.id})无档案且无已核验记忆，请直接用 read_chapter_slice 核对前章正文，严禁脑补前情`,
        priority: 3,
      });
    }
  }

  return findings.sort((a, b) => a.priority - b.priority);
}

function formatFindingLine(f: ArchiveHealthFinding): string {
  const badge = `[${f.tags.join("/")}]`;
  const refParts: string[] = [];
  if (f.archiveId) refParts.push(f.archiveId);
  if (f.chapterId) refParts.push(f.chapterId);
  const ref = refParts.length > 0 ? `${refParts.join(" / ")} ` : "";
  return `- ${badge} ${ref}${f.reason}`;
}

/**
 * 纯内存计算前置体检单（便于单元测试与服务端复用），保证输出总长严格 <= maxChars（硬顶 <= 1000 字）。
 */
export function buildAuditPreflightFromData(input: AuditPreflightDataInput): AuditPreflightResult {
  const maxChars = Math.min(
    HARD_AUDIT_PREFLIGHT_MAX_CHARS,
    Math.max(240, input.maxChars ?? DEFAULT_AUDIT_PREFLIGHT_MAX_CHARS),
  );

  const findings = inspectArchiveHealth(input);
  const hasDirtyArchive = findings.some((f) => f.tags.includes("MISMATCH") || f.tags.includes("STALE"));

  const paragraphs = input.currentChapterContent
    ? splitBlocks(input.currentChapterContent).map((b) => b.text.replace(/^[\r\n]+|[\r\n]+$/g, ""))
    : [];
  const historicalMode = isHistoricalGenreContext(input.novel, input.outline);
  const emphaticHits = paragraphs.length > 0 ? scanParagraphTerms(paragraphs, EMPHATIC_CLICHE_TERMS, true) : [];
  const anachronismHits =
    historicalMode && paragraphs.length > 0 ? scanParagraphTerms(paragraphs, MODERN_ANACHRONISM_TERMS, true) : [];

  const surface: SurfacePrescanResult = {
    historicalMode,
    emphaticHits,
    anachronismHits,
  };

  if (findings.length === 0 && emphaticHits.length === 0 && anachronismHits.length === 0) {
    return {
      text: "",
      findings,
      hasDirtyArchive,
      surface,
    };
  }

  const lines: string[] = [AUDIT_PREFLIGHT_MARKER];
  let currentLen = AUDIT_PREFLIGHT_MARKER.length;

  const tryPush = (line: string): boolean => {
    const addition = 1 + line.length;
    if (currentLen + addition > maxChars) return false;
    lines.push(line);
    currentLen += addition;
    return true;
  };

  // 1) 档案健康度体检（硬指令优先保底，绝不被截断）
  if (findings.length > 0) {
    tryPush("【1. 档案健康度】");
    if (hasDirtyArchive) {
      tryPush(AUDIT_DIRTY_ARCHIVE_DIRECTIVE);
    }
    let omitted = 0;
    for (const f of findings) {
      const formatted = formatFindingLine(f);
      if (!tryPush(formatted)) {
        omitted += 1;
      }
    }
    if (omitted > 0) {
      tryPush(`- …另有 ${omitted} 条档案异常已折叠`);
    }
  }

  // 2) 表层预扫（0 命中则整体省略）
  if (anachronismHits.length > 0 || emphaticHits.length > 0) {
    const surfaceHeader = "【2. 表层预扫（当前章 [Pxx]）】";
    const reserveForHeader = surfaceHeader.length + 1;
    if (currentLen + reserveForHeader < maxChars) {
      const surfaceLines: string[] = [];
      let budget = maxChars - currentLen - reserveForHeader;

      if (anachronismHits.length > 0) {
        const prefix = "- 疑似现代词：";
        const suffix = `（${AUDIT_ANACHRONISM_DISCLAIMER}）`;
        // 尽量塞入更多词条，但必保 disclaimer 完整
        for (let count = Math.min(anachronismHits.length, 10); count >= 1; count -= 1) {
          const candidate = `${prefix}${formatTermHits(anachronismHits, count)}${suffix}`;
          if (candidate.length + 1 <= budget) {
            surfaceLines.push(candidate);
            budget -= candidate.length + 1;
            break;
          }
        }
      }

      if (emphaticHits.length > 0) {
        const prefix = "- 高频加重词/套话：";
        for (let count = Math.min(emphaticHits.length, 10); count >= 1; count -= 1) {
          const candidate = `${prefix}${formatTermHits(emphaticHits, count)}`;
          if (candidate.length + 1 <= budget) {
            surfaceLines.push(candidate);
            budget -= candidate.length + 1;
            break;
          }
        }
      }

      if (surfaceLines.length > 0) {
        tryPush(surfaceHeader);
        for (const l of surfaceLines) {
          tryPush(l);
        }
      }
    }
  }

  const text = lines.join("\n").slice(0, maxChars);
  return {
    text,
    findings,
    hasDirtyArchive,
    surface,
  };
}

function loadCanonicalChapters(novelId: string): CanonicalChapterEntry[] {
  const tree = repo.getNovelTree(novelId, false);
  const flat: ChapterSummary[] = tree
    ? [...tree.volumes.flatMap((v) => v.chapters), ...tree.looseChapters]
    : repo.listChapters(novelId, false);
  return flat.map((ch, idx) => ({
    id: ch.id,
    seq: idx + 1,
    title: ch.title,
    updatedAt: ch.updatedAt,
  }));
}

function loadMemoryChaptersReadOnly(novelId: string): MemoryChapterRow[] {
  if (!hasBookMemoryDb(novelId)) return [];
  try {
    const db = getBookMemoryDb(novelId);
    const rows = db
      .prepare(
        `SELECT id, seq_order, title, state, dirty_reason, verified_at, updated_at
         FROM chapters
         ORDER BY seq_order ASC`,
      )
      .all() as Array<{
      id: string;
      seq_order: number;
      title: string;
      state: string;
      dirty_reason: string | null;
      verified_at: string | null;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      seqOrder: r.seq_order,
      title: r.title,
      state: r.state,
      dirtyReason: r.dirty_reason,
      verifiedAt: r.verified_at,
      updatedAt: r.updated_at,
    }));
  } catch {
    return [];
  }
}

export interface BuildAuditPreflightOptions {
  novelId: string;
  chapterId?: string | null;
  maxChars?: number;
}

/**
 * 服务端入口：只读读取主库与派生 memory.db，生成紧凑 [前置体检单]。
 */
export function buildAuditPreflightBlock(options: BuildAuditPreflightOptions): AuditPreflightResult {
  const novel = repo.getNovel(options.novelId);
  const outline = repo.getNovelOutline(options.novelId);
  const chapters = loadCanonicalChapters(options.novelId);
  const archives = repo.listArchives(options.novelId);
  const memoryChapters = loadMemoryChaptersReadOnly(options.novelId);
  const currentChapter = options.chapterId ? repo.getChapter(options.chapterId) : null;

  return buildAuditPreflightFromData({
    novel,
    outline,
    chapters,
    currentChapterId: options.chapterId ?? null,
    currentChapterContent: currentChapter?.content ?? "",
    archives,
    memoryChapters,
    maxChars: options.maxChars,
  });
}
