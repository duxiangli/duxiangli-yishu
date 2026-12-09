/**
 * I-1 两阶段 `.zip` 书稿工程智能分析引擎：
 * - 阶段 1：0 Token 确定性目录树 + 标题/正文特征预分析 + 多人物/设定合集自动拆分；
 * - 阶段 2：可选 AI 深度语义纠正与字段补全（分批控 Token + Zod 强校验 + 单次修复重试 + 失败平滑降级阶段 1）；
 * - 短期分析会话缓存（TTL 30 分钟，含自动清理）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resolveTarget } from "@/lib/ai/engine";
import { streamCompletion } from "@/lib/ai/provider";
import { completeUnifiedJson, resolveProfileForRole } from "@/lib/ai/providers/router";
import { countWords } from "@/lib/ui/cn";
import { markdownToEditorHtml, type ReadProjectZipResult, type ZipDecodedTextFile } from "./zip-reader";
import type {
  ZipAnalysisCounts,
  ZipAnalysisMode,
  ZipAnalysisPreview,
  ZipAnalyzedItem,
  ZipAnalyzedItemFields,
  ZipDossierEntityType,
  ZipItemCategory,
  ZipOutlineScope,
} from "./zip-types";

const SESSION_TTL_MS = 30 * 60_000;
const AI_BATCH_SIZE = 5;
const AI_SNIPPET_CHARS = 800;

export interface ZipAnalysisSession {
  analysisId: string;
  fileName: string;
  mode: ZipAnalysisMode;
  createdAtMs: number;
  expiresAt: string;
  preview: ZipAnalysisPreview;
  itemsById: Map<string, ZipAnalyzedItem>;
}

const sessionStore = new Map<string, ZipAnalysisSession>();

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessionStore.entries()) {
    if (now - session.createdAtMs > SESSION_TTL_MS) {
      sessionStore.delete(id);
    }
  }
}

export function getZipAnalysisSession(analysisId: string): ZipAnalysisSession | undefined {
  pruneExpiredSessions();
  return sessionStore.get(analysisId);
}

export function deleteZipAnalysisSession(analysisId: string): void {
  sessionStore.delete(analysisId);
}

/* ============================================================================
 * 阶段 1：确定性目录树 + 内容特征预分析 & 合集拆分
 * ============================================================================ */

function stripExt(name: string): string {
  return name.replace(/\.(?:md|markdown|txt|docx|json)$/i, "");
}

function cleanDisplaySegment(raw: string): string {
  return raw
    .replace(/^\d+[_\-.\s、]+/, "")
    .trim();
}

function stripMarkdownSyntax(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^>\s?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractOutlineHeadings(text: string): string[] {
  const headings: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.trim().match(/^#{1,4}\s+(.+)$/);
    if (m) headings.push(m[1].trim().slice(0, 60));
    if (headings.length >= 12) break;
  }
  return headings;
}

function inferVolumeFromDir(dirPath: string): string | undefined {
  if (!dirPath) return undefined;
  const parts = dirPath.split("/").filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i];
    if (/第[一二三四五六七八九十百千万\d]+卷|卷[一二三四五六七八九十\d]+|volume|vol\b|part\b/i.test(seg)) {
      return cleanDisplaySegment(seg) || seg;
    }
  }
  if (parts.length >= 2) {
    const last = cleanDisplaySegment(parts[parts.length - 1]);
    if (last && !/^(?:正文|章节|chapters?|manuscript|文本)$/i.test(last)) {
      return last;
    }
  }
  return undefined;
}

function classifyByRules(file: ZipDecodedTextFile): {
  category: ZipItemCategory;
  confidence: number;
  reason: string;
  outlineScope?: ZipOutlineScope;
  entityType?: ZipDossierEntityType;
} {
  const pathLower = file.path.toLowerCase();
  const baseName = stripExt(file.fileName);
  const headText = file.text.slice(0, 1200);

  // 强目录与文件名信号
  if (/大纲|细纲|纲章|卷纲|总纲|剧情脉络|分章纲|outline|synopsis|plot/i.test(pathLower)) {
    const scope: ZipOutlineScope = /卷纲|volume/i.test(pathLower)
      ? "volume"
      : /分章|细纲|chapter/i.test(pathLower)
        ? "chapter"
        : "book";
    return { category: "outline", confidence: 0.92, reason: "目录/文件名匹配大纲与纲章特征", outlineScope: scope };
  }

  if (/人物|角色|档案|幕僚|群像|cast|character|dossier|势力档案|地点档案|道具/i.test(pathLower)) {
    const entityType: ZipDossierEntityType = /地点|地名|location/i.test(pathLower)
      ? "location"
      : /势力|门派|组织|faction/i.test(pathLower)
        ? "faction"
        : /道具|法宝|器物|item/i.test(pathLower)
          ? "item"
          : "character";
    return { category: "dossier", confidence: 0.92, reason: "目录/文件名匹配角色与实体档案特征", entityType };
  }

  if (/世界观|设定|制度|地理|规则|时间线|官制|典章|world|setting|lore|timeline/i.test(pathLower)) {
    return { category: "setting", confidence: 0.9, reason: "目录/文件名匹配世界观与制度设定特征" };
  }

  if (/叙事|文风|伏笔|口吻|禁区|写作规范|参考|史料|style|narrative|foreshadow|reference/i.test(pathLower)) {
    return { category: "narrative", confidence: 0.9, reason: "目录/文件名匹配叙事规范/伏笔/参考笔记特征" };
  }

  if (
    /正文|章节|chapters?|manuscript/i.test(file.dirPath) ||
    /^第[一二三四五六七八九十百千万\d]+[章节回话幕]|^chapter\s*\d+/i.test(cleanDisplaySegment(baseName))
  ) {
    return { category: "chapter", confidence: 0.93, reason: "目录/文件名匹配正文与章节序号特征" };
  }

  // 内容启发式初判（低置信，便于 AI 二阶段纠正或人工复核）
  if (/(?:性别|身份|性格|核心作用|别名|外貌|秘密)\s*[:：]/.test(headText)) {
    return { category: "dossier", confidence: 0.78, reason: "正文包含人物档案结构化字段", entityType: "character" };
  }
  if (/(?:总纲|主线|第一卷|核心冲突|分章细纲)/.test(headText) && countWords(file.text) < 4000) {
    return { category: "outline", confidence: 0.68, reason: "正文包含大纲结构关键词（低置信）", outlineScope: "book" };
  }
  if (/(?:制度|体系|疆域|年表|规则|境界|律法)/.test(headText) && !/[“「『][^”」』]{6,}[”」』]/.test(headText)) {
    return { category: "setting", confidence: 0.66, reason: "正文偏向世界观说明（低置信）" };
  }
  if (/(?:文风|叙事视角|禁区|伏笔清单|口吻)/.test(headText)) {
    return { category: "narrative", confidence: 0.68, reason: "正文偏向叙事规范或伏笔记录（低置信）" };
  }

  // 模糊文件名（如 笔记A.md / 草稿2.txt）给低置信标记
  const hasDialogue = /[“「『][^”」』]{4,}[”」』]/.test(headText);
  if (hasDialogue && countWords(file.text) >= 120) {
    return { category: "chapter", confidence: 0.62, reason: "文件名较模糊，按叙事对话特征暂归正文（低置信）" };
  }
  return { category: "narrative", confidence: 0.55, reason: "文件名与内容特征较模糊，建议 AI 或人工复核" };
}

function parseDossierFields(sectionHeading: string, body: string, defaultType: ZipDossierEntityType): {
  name: string;
  fields: ZipAnalyzedItemFields;
} {
  // 去掉序号与括号注释：如 "6. 徐温（新晋核心幕僚）" -> name="徐温", roleHint="新晋核心幕僚"
  const cleanedHeading = sectionHeading
    .replace(/^\d+[.、)\s]+/, "")
    .replace(/^人物[一二三四五六七八九十\d]*[:：\s]*/, "")
    .trim();
  const parenMatch = cleanedHeading.match(/^([^（(]+?)\s*[（(]([^）)]+)[）)]/);
  const name = (parenMatch ? parenMatch[1] : cleanedHeading).trim().slice(0, 60) || "未命名实体";
  const parenRole = parenMatch ? parenMatch[2].trim() : "";

  const extractField = (pattern: RegExp): string => {
    const m = body.match(pattern);
    return m ? stripMarkdownSyntax(m[1]).slice(0, 300) : "";
  };

  const gender = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?性别(?:\*\*)?\s*[:：]\s*([^\n]+)/);
  const identity = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?(?:身份|职位|出身|头衔)(?:\*\*)?\s*[:：]\s*([^\n]+)/);
  const traits = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?(?:性格|特点|特征|气质)(?:\*\*)?\s*[:：]\s*([^\n]+)/);
  const roleDesc = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?(?:核心作用|定位|角色定位|剧情作用)(?:\*\*)?\s*[:：]\s*([^\n]+)/);
  const secrets = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?(?:秘密|隐秘|弱点|动机)(?:\*\*)?\s*[:：]\s*([^\n]+)/);
  const aliasLine = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?(?:别名|绰号|字号|称呼|外号)(?:\*\*)?\s*[:：]\s*([^\n]+)/);
  const relLine = extractField(/(?:^|\n)\s*[-*•]?\s*(?:\*\*)?(?:关系|人际关系|关联人物)(?:\*\*)?\s*[:：]\s*([^\n]+)/);

  const aliases = aliasLine
    ? aliasLine
        .split(/[、,，/；;\s]+/)
        .map((s) => s.trim())
        .filter((s) => s && s !== name)
        .slice(0, 8)
    : [];

  const relationships = relLine
    ? relLine
        .split(/[、,，；;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];

  let role = "supporting";
  const combinedRole = `${parenRole} ${identity} ${roleDesc}`;
  if (/主角|男主|女主|主人公|protagonist/i.test(combinedRole)) role = "protagonist";
  else if (/反派|宿敌|幕后黑手|antagonist/i.test(combinedRole)) role = "antagonist";
  else if (/核心|重要|主要|幕僚|搭档|main/i.test(combinedRole)) role = "main";

  return {
    name,
    fields: {
      entityType: defaultType,
      aliases,
      role,
      gender: gender || undefined,
      identity: identity || parenRole || undefined,
      traits: traits || undefined,
      bio: roleDesc || stripMarkdownSyntax(body).slice(0, 400),
      secrets: secrets || undefined,
      relationships,
    },
  };
}

function splitDossierSections(
  file: ZipDecodedTextFile,
  defaultType: ZipDossierEntityType,
): Array<{ title: string; body: string; fields: ZipAnalyzedItemFields }> {
  const lines = file.text.split("\n");
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let current: { heading: string; lines: string[] } | null = null;

  for (const line of lines) {
    const m = line.trim().match(/^#{2,3}\s+(.+?)\s*#*$/);
    if (m) {
      if (current) sections.push(current);
      current = { heading: m[1].trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push(current);

  const validSections = sections.filter((s) => s.lines.join("\n").trim().length >= 8);
  if (validSections.length < 2) {
    const parsed = parseDossierFields(cleanDisplaySegment(stripExt(file.fileName)), file.text, defaultType);
    return [{ title: parsed.name, body: file.text, fields: parsed.fields }];
  }

  return validSections.map((sec) => {
    const body = sec.lines.join("\n").trim();
    const parsed = parseDossierFields(sec.heading, body, defaultType);
    return { title: parsed.name, body, fields: parsed.fields };
  });
}

function extractForeshadowsFromText(text: string): Array<{ title: string; description: string }> {
  const results: Array<{ title: string; description: string }> = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!/^[-*+\d.]/.test(line)) continue;
    const clean = stripMarkdownSyntax(line.replace(/^[-*+\d.)、\s]+/, ""));
    if (!clean || clean.length < 4) continue;
    if (/伏笔|悬念|埋线|暗线|回收|铺垫/.test(clean) || /^[^:：]{2,20}[:：]/.test(clean)) {
      const colonIdx = clean.search(/[:：]/);
      const title = (colonIdx > 1 && colonIdx <= 28 ? clean.slice(0, colonIdx) : clean.slice(0, 24)).trim();
      const description = (colonIdx > 1 ? clean.slice(colonIdx + 1) : clean).trim();
      results.push({ title, description: description || title });
      if (results.length >= 12) break;
    }
  }
  return results;
}

function buildRuleItems(files: ZipDecodedTextFile[]): ZipAnalyzedItem[] {
  const items: ZipAnalyzedItem[] = [];
  let orderCounter = 1;

  for (const file of files) {
    const cls = classifyByRules(file);
    const baseTitle = cleanDisplaySegment(stripExt(file.fileName)) || stripExt(file.fileName);

    if (cls.category === "dossier") {
      const split = splitDossierSections(file, cls.entityType ?? "character");
      for (const sec of split) {
        const itemId = `zip_item_${orderCounter}`;
        items.push({
          itemId,
          sourcePath: file.path,
          sourceExt: file.ext,
          category: "dossier",
          confidence: cls.confidence,
          lowConfidence: cls.confidence < 0.72,
          included: true,
          title: sec.title,
          order: orderCounter,
          previewText: stripMarkdownSyntax(sec.body).slice(0, 240),
          wordCount: countWords(sec.body),
          rawText: sec.body,
          reason: split.length > 1 ? `${cls.reason}（已按小节拆分为独立实体）` : cls.reason,
          fields: sec.fields,
        });
        orderCounter += 1;
      }
      continue;
    }

    const itemId = `zip_item_${orderCounter}`;
    const volumeTitle = cls.category === "chapter" ? inferVolumeFromDir(file.dirPath) : undefined;
    const renderedHtml = cls.category === "chapter" ? markdownToEditorHtml(file.text) : undefined;
    const fields: ZipAnalyzedItemFields = {};

    if (cls.category === "chapter") {
      fields.volumeTitle = volumeTitle;
      fields.chapterSummary = stripMarkdownSyntax(file.text).slice(0, 140);
    } else if (cls.category === "outline") {
      fields.outlineScope = cls.outlineScope ?? "book";
    } else if (cls.category === "setting") {
      fields.settingCategory = /地理|疆域|城池/.test(file.path + file.text.slice(0, 200))
        ? "geography"
        : /制度|官制|律法|势力|派系/.test(file.path + file.text.slice(0, 200))
          ? "faction"
          : /时间|年表|历史/.test(file.path + file.text.slice(0, 200))
            ? "history"
            : "rules";
      fields.tags = [cleanDisplaySegment(file.dirPath.split("/")[0] || "世界观")].filter(Boolean);
    } else if (cls.category === "narrative") {
      const foreshadows = extractForeshadowsFromText(file.text);
      fields.narrativeKind = foreshadows.length > 0 && /伏笔/.test(file.path + file.text.slice(0, 300))
        ? "foreshadow"
        : /文风|口吻|禁区/.test(file.path + file.text.slice(0, 300))
          ? "style"
          : "reference";
      if (foreshadows.length > 0) fields.foreshadows = foreshadows;
    }

    items.push({
      itemId,
      sourcePath: file.path,
      sourceExt: file.ext,
      category: cls.category,
      confidence: cls.confidence,
      lowConfidence: cls.confidence < 0.72,
      included: cls.category !== "ignore",
      title: baseTitle,
      volumeTitle,
      order: orderCounter,
      previewText: stripMarkdownSyntax(file.text).slice(0, 240),
      wordCount: countWords(file.text),
      rawText: file.text,
      renderedHtml,
      reason: cls.reason,
      fields,
    });
    orderCounter += 1;
  }

  return items;
}

/* ============================================================================
 * 阶段 2：AI 深度语义纠正与字段补全（Zod 强校验 + 单次修复重试 + 降级保底）
 * ============================================================================ */

const aiItemOverrideSchema = z.object({
  itemId: z.string().min(1),
  category: z.enum(["chapter", "outline", "setting", "dossier", "narrative", "ignore"]),
  confidence: z.number().min(0).max(1).optional(),
  title: z.string().max(120).optional(),
  volumeTitle: z.string().max(80).optional(),
  chapterSummary: z.string().max(160).optional(),
  reason: z.string().max(120).optional(),
  fields: z
    .object({
      outlineScope: z.enum(["book", "volume", "chapter"]).optional(),
      linkedChapterHint: z.string().max(80).optional(),
      settingCategory: z.string().max(40).optional(),
      tags: z.array(z.string().max(30)).max(8).optional(),
      entityType: z.enum(["character", "faction", "location", "item"]).optional(),
      aliases: z.array(z.string().max(40)).max(10).optional(),
      role: z.string().max(30).optional(),
      traits: z.string().max(200).optional(),
      bio: z.string().max(400).optional(),
      narrativeKind: z.enum(["style", "foreshadow", "reference", "pov"]).optional(),
      foreshadows: z
        .array(z.object({ title: z.string().max(60), description: z.string().max(240) }))
        .max(10)
        .optional(),
    })
    .optional(),
});

const aiBatchResponseSchema = z.object({
  suggestedBookTitle: z.string().max(80).optional(),
  items: z.array(aiItemOverrideSchema),
});

export type ZipAiCompleteFn = (systemPrompt: string, userPrompt: string) => Promise<string>;

async function defaultAiComplete(systemPrompt: string, userPrompt: string): Promise<string | null> {
  // 允许测试通过环境变量指向本地 127.0.0.1 Mock AI 接口
  const mockUrl = process.env.YANFIELD_ZIP_AI_MOCK_URL?.trim();
  if (mockUrl) {
    const parsed = new URL(mockUrl);
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
      return null;
    }
    const res = await fetch(mockUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ systemPrompt, userPrompt }),
    });
    if (!res.ok) throw new Error(`Mock AI HTTP ${res.status}`);
    return await res.text();
  }

  // 优先复用 A-1 五协议统一网关（自动获得 HTTP 400 结构化降级与 <think> 思考流剥离）
  const routed = resolveProfileForRole("extraction");
  if (routed) {
    const res = await completeUnifiedJson("extraction", {
      systemStaticPrefix: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
      temperature: 0.1,
      maxOutputTokens: 4096,
      responseFormat: { type: "json_object" },
    });
    return res.text;
  }

  let target: ReturnType<typeof resolveTarget> | null = null;
  try {
    target = resolveTarget("chat");
  } catch {
    return null;
  }
  if (!target || target.provider.kind === "demo") {
    return null;
  }

  let output = "";
  for await (const chunk of streamCompletion({
    provider: target.provider,
    model: target.model,
    thinkingLevel: "off",
    temperature: 0.1,
    maxTokens: 4096,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  })) {
    if (chunk.type === "delta") output += chunk.text;
  }
  return output;
}

function escapeControlCharsInJsonStrings(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else if (ch === "\b") {
        out += "\\b";
      } else if (ch === "\f") {
        out += "\\f";
      } else {
        const code = ch.charCodeAt(0);
        if (code < 0x20) {
          out += `\\u${code.toString(16).padStart(4, "0")}`;
        } else {
          out += ch;
        }
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

function extractBalancedJsonObjects(input: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(input.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return candidates;
}

export function cleanJsonText(raw: string): string {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // 优先按平衡大括号提取可解析的顶层 JSON 对象，避免前后自然语言中的 `{...}` 破坏 JSON.parse
  for (const candidate of extractBalancedJsonObjects(cleaned)) {
    const escaped = escapeControlCharsInJsonStrings(candidate);
    try {
      JSON.parse(escaped);
      return escaped;
    } catch {
      /* try next balanced object */
    }
  }

  let fallback = cleaned;
  const firstBrace = fallback.indexOf("{");
  const lastBrace = fallback.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    fallback = fallback.slice(firstBrace, lastBrace + 1);
  }
  return escapeControlCharsInJsonStrings(fallback);
}

async function refineWithAi(
  items: ZipAnalyzedItem[],
  aiCompleteFn?: ZipAiCompleteFn,
): Promise<{ usedAi: boolean; suggestedBookTitle?: string; fallbackReason?: string }> {
  const systemPrompt =
    "你是小说书稿工程智能分拣器。根据提供的压缩包目录树与每文件前 800 字摘要，纠正模糊文件的分类并补全结构化字段。" +
    '只输出严格 JSON：{"suggestedBookTitle":"可选书名","items":[{"itemId":"...","category":"chapter|outline|setting|dossier|narrative|ignore","confidence":0.9,"title":"可选标题","volumeTitle":"可选卷名","chapterSummary":"可选150字内章纲","reason":"简短理由","fields":{"entityType":"character|faction|location|item","aliases":["..."],"role":"...","traits":"...","bio":"...","settingCategory":"...","tags":["..."],"outlineScope":"book|volume|chapter","narrativeKind":"style|foreshadow|reference|pov","foreshadows":[{"title":"...","description":"..."}]}}]}。禁止输出任何 Markdown 代码块或多余文字。';

  let usedAi = false;
  let suggestedBookTitle: string | undefined;
  let fallbackReason: string | undefined;
  const byId = new Map(items.map((item) => [item.itemId, item]));

  for (let i = 0; i < items.length; i += AI_BATCH_SIZE) {
    const batch = items.slice(i, i + AI_BATCH_SIZE);
    const payload = batch.map((it) => ({
      itemId: it.itemId,
      sourcePath: it.sourcePath,
      ruleCategory: it.category,
      ruleConfidence: it.confidence,
      title: it.title,
      headings: extractOutlineHeadings(it.rawText ?? ""),
      snippet: (it.rawText ?? "").slice(0, AI_SNIPPET_CHARS),
    }));
    const userPrompt = `请分拣以下书稿工程条目（共 ${payload.length} 条）：\n${JSON.stringify(payload)}`;

    let parsed: z.infer<typeof aiBatchResponseSchema> | null = null;
    let lastError = "";

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const promptForAttempt =
          attempt === 0
            ? userPrompt
            : `${userPrompt}\n\n上次输出未通过 JSON 校验（${lastError}），请严格按 JSON Schema 重新输出合法 JSON。`;
        const raw = aiCompleteFn
          ? await aiCompleteFn(systemPrompt, promptForAttempt)
          : await defaultAiComplete(systemPrompt, promptForAttempt);
        if (raw === null) {
          return { usedAi: false, fallbackReason: "未配置在线 AI 模型，已使用纯本地规则分析" };
        }
        const json = JSON.parse(cleanJsonText(raw));
        const validated = aiBatchResponseSchema.safeParse(json);
        if (validated.success) {
          parsed = validated.data;
          break;
        }
        lastError = validated.error.issues.map((iss) => iss.message).join("; ").slice(0, 120);
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    if (!parsed) {
      fallbackReason = `AI 输出校验失败，已自动降级为阶段 1 规则结果（${lastError || "无效 JSON"}）`;
      continue;
    }

    usedAi = true;
    if (parsed.suggestedBookTitle?.trim() && !suggestedBookTitle) {
      suggestedBookTitle = parsed.suggestedBookTitle.trim();
    }

    for (const upd of parsed.items) {
      const target = byId.get(upd.itemId);
      if (!target) continue;
      target.category = upd.category;
      target.included = upd.category !== "ignore";
      if (typeof upd.confidence === "number") {
        target.confidence = upd.confidence;
        target.lowConfidence = upd.confidence < 0.72;
      } else {
        target.confidence = Math.max(target.confidence, 0.85);
        target.lowConfidence = false;
      }
      if (upd.title?.trim()) target.title = upd.title.trim();
      if (upd.volumeTitle?.trim()) {
        target.volumeTitle = upd.volumeTitle.trim();
        target.fields.volumeTitle = upd.volumeTitle.trim();
      }
      if (upd.chapterSummary?.trim()) {
        target.fields.chapterSummary = upd.chapterSummary.trim().slice(0, 150);
      }
      if (upd.reason?.trim()) target.reason = upd.reason.trim();
      if (upd.fields) {
        target.fields = { ...target.fields, ...upd.fields };
      }
      if (target.category === "chapter" && !target.renderedHtml && target.rawText) {
        target.renderedHtml = markdownToEditorHtml(target.rawText);
      }
    }
  }

  return { usedAi, suggestedBookTitle, fallbackReason };
}

export function computeAnalysisCounts(items: ZipAnalyzedItem[]): ZipAnalysisCounts {
  const volumeSet = new Set<string>();
  const counts: ZipAnalysisCounts = {
    chapters: 0,
    volumes: 0,
    outlines: 0,
    settings: 0,
    dossiers: 0,
    narrative: 0,
    ignored: 0,
  };
  for (const item of items) {
    if (!item.included || item.category === "ignore") {
      counts.ignored += 1;
      continue;
    }
    if (item.category === "chapter") {
      counts.chapters += 1;
      volumeSet.add(item.volumeTitle || item.fields.volumeTitle || "第一卷");
    } else if (item.category === "outline") {
      counts.outlines += 1;
    } else if (item.category === "setting") {
      counts.settings += 1;
    } else if (item.category === "dossier") {
      counts.dossiers += 1;
    } else if (item.category === "narrative") {
      counts.narrative += 1;
    }
  }
  counts.volumes = volumeSet.size;
  return counts;
}

export async function analyzeProjectZip(input: {
  fileName: string;
  zipResult: ReadProjectZipResult;
  mode: ZipAnalysisMode;
  aiCompleteFn?: ZipAiCompleteFn;
}): Promise<ZipAnalysisPreview> {
  pruneExpiredSessions();

  const items = buildRuleItems(input.zipResult.files);
  let usedAi = false;
  let aiFallbackReason: string | undefined;
  let suggestedBookTitle = cleanDisplaySegment(stripExt(input.fileName)) || "导入作品";

  if (input.mode === "ai") {
    const aiRes = await refineWithAi(items, input.aiCompleteFn);
    usedAi = aiRes.usedAi;
    aiFallbackReason = aiRes.fallbackReason;
    if (aiRes.suggestedBookTitle) suggestedBookTitle = aiRes.suggestedBookTitle;
  }

  const analysisId = `zipana_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const nowMs = Date.now();
  const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();

  const counts = computeAnalysisCounts(items);
  const lowConfidenceItemIds = items.filter((i) => i.lowConfidence && i.included).map((i) => i.itemId);

  const clientItems: ZipAnalyzedItem[] = items.map((item) => ({
    ...item,
    // 客户端预览不传输整本超大 rawText，仅传 previewText 与截断 renderedHtml
    rawText: undefined,
    renderedHtml: item.renderedHtml ? item.renderedHtml.slice(0, 4000) : undefined,
  }));

  const preview: ZipAnalysisPreview = {
    analysisId,
    fileName: input.fileName,
    mode: input.mode,
    expiresAt,
    summary: {
      counts,
      lowConfidenceItemIds,
      usedAi,
      ...(aiFallbackReason ? { aiFallbackReason } : {}),
      suggestedBookTitle,
    },
    items: clientItems,
    skippedFiles: input.zipResult.skippedFiles,
    warnings: [
      ...input.zipResult.warnings,
      ...(aiFallbackReason ? [aiFallbackReason] : []),
    ],
  };

  sessionStore.set(analysisId, {
    analysisId,
    fileName: input.fileName,
    mode: input.mode,
    createdAtMs: nowMs,
    expiresAt,
    preview,
    itemsById: new Map(items.map((item) => [item.itemId, item])),
  });

  return preview;
}
