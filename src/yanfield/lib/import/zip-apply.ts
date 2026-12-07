/**
 * I-1 `.zip` 分析结果单事务原子落盘：
 * - 单事务写入 yanfield.db（作品、卷章富文本、大纲、世界观设定、角色/地点档案、叙事/伏笔笔记）
 * - 同步初始化并写入 Per-Book memory.db（chapters / entities / entity_aliases / hooks / summaries）
 * - 递增 schema_meta.static_zone_version 并原子刷盘 ledger/*.json
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { tx } from "@/lib/db";
import { syncEntityAliasesFromEntities } from "@/lib/memory/aliases";
import { getBookMemoryDb } from "@/lib/memory/db";
import { flushBookLedgerFromDb } from "@/lib/memory/disk-writer";
import {
  stripHtmlToPlainText,
  upsertMemoryChapter,
  upsertMemoryEntity,
  upsertMemoryHook,
  upsertMemorySummary,
} from "@/lib/memory/repo";
import * as repo from "@/lib/repo";
import type { CharacterRole, MemoryEntityType, WorldCategory } from "@/lib/types";
import { ImportError } from "./types";
import { deleteZipAnalysisSession, getZipAnalysisSession } from "./zip-ai-analyzer";
import { markdownToEditorHtml } from "./zip-reader";
import type { ZipAnalyzedItem, ZipApplyOverride, ZipApplyRequest, ZipApplyResult } from "./zip-types";

const WORLD_CATEGORIES = new Set<WorldCategory>([
  "power",
  "faction",
  "item",
  "history",
  "rule",
  "custom",
]);

function mapWorldCategory(raw?: string): WorldCategory {
  if (!raw) return "rule";
  const lower = raw.toLowerCase();
  if (WORLD_CATEGORIES.has(lower as WorldCategory)) return lower as WorldCategory;
  if (/地理|城|山|海|location|geography/i.test(raw)) return "custom";
  if (/势力|门派|官|制度|faction/i.test(raw)) return "faction";
  if (/历史|年表|时代|history/i.test(raw)) return "history";
  if (/道具|器物|法宝|item/i.test(raw)) return "item";
  if (/力量|境界|体系|power/i.test(raw)) return "power";
  return "rule";
}

function mapCharacterRole(raw?: string): CharacterRole {
  if (raw === "protagonist" || raw === "supporting" || raw === "antagonist") {
    return raw;
  }
  return "supporting";
}

function applyOverridesToItems(
  itemsById: Map<string, ZipAnalyzedItem>,
  overrides: ZipApplyOverride[] = [],
): ZipAnalyzedItem[] {
  const overrideMap = new Map(overrides.map((o) => [o.itemId, o]));
  const merged: ZipAnalyzedItem[] = [];

  for (const orig of itemsById.values()) {
    const ov = overrideMap.get(orig.itemId);
    const next: ZipAnalyzedItem = {
      ...orig,
      fields: { ...orig.fields },
    };
    if (ov) {
      if (ov.category) next.category = ov.category;
      if (typeof ov.included === "boolean") next.included = ov.included;
      if (typeof ov.title === "string" && ov.title.trim()) next.title = ov.title.trim().slice(0, 120);
      if (typeof ov.volumeTitle === "string") {
        next.volumeTitle = ov.volumeTitle.trim() || undefined;
        next.fields.volumeTitle = next.volumeTitle;
      }
      if (typeof ov.order === "number" && Number.isFinite(ov.order)) next.order = ov.order;
      if (ov.fields && typeof ov.fields === "object") {
        next.fields = { ...next.fields, ...ov.fields };
      }
    }
    merged.push(next);
  }

  return merged
    .filter((item) => item.included && item.category !== "ignore")
    .sort((a, b) => a.order - b.order);
}

function bumpStaticZoneVersion(novelId: string): void {
  const db = getBookMemoryDb(novelId);
  const now = new Date().toISOString();
  const row = db
    .prepare("SELECT value FROM schema_meta WHERE key = 'static_zone_version'")
    .get() as { value?: string } | undefined;
  const cur = Number.parseInt(row?.value ?? "1", 10);
  const next = Number.isFinite(cur) && cur >= 1 ? cur + 1 : 2;
  db.prepare(
    `INSERT INTO schema_meta (key, value, updated_at)
     VALUES ('static_zone_version', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(String(next), now);
}

export function applyProjectZipAnalysis(req: ZipApplyRequest): ZipApplyResult {
  const analysisId = typeof req.analysisId === "string" ? req.analysisId.trim() : "";
  if (!analysisId) {
    throw new ImportError("缺少 analysisId", "ZIP_APPLY_INVALID", 400);
  }
  const session = getZipAnalysisSession(analysisId);
  if (!session) {
    throw new ImportError("分析会话已过期或不存在，请重新上传解析 ZIP", "ZIP_ANALYSIS_EXPIRED", 404);
  }

  const targetMode = req.targetMode === "merge_book" ? "merge_book" : "new_book";
  const selectedItems = applyOverridesToItems(session.itemsById, req.overrides);
  if (selectedItems.length === 0) {
    throw new ImportError("请至少保留一条可导入条目", "ZIP_APPLY_EMPTY", 400);
  }

  const bookTitle =
    (typeof req.bookTitle === "string" && req.bookTitle.trim()) ||
    session.preview.summary.suggestedBookTitle ||
    "导入作品";

  // 1. 单事务原子写入 yanfield.db
  const dbWrite = tx(() => {
    const novel =
      targetMode === "new_book"
        ? repo.createNovel({ title: bookTitle.slice(0, 80) })
        : req.targetBookId
          ? repo.getNovel(req.targetBookId)
          : undefined;
    if (!novel) {
      throw new ImportError("目标作品不存在", "ZIP_TARGET_BOOK_NOT_FOUND", 404);
    }

    const chapterItems = selectedItems.filter((i) => i.category === "chapter");
    const outlineItems = selectedItems.filter((i) => i.category === "outline");
    const settingItems = selectedItems.filter((i) => i.category === "setting");
    const dossierItems = selectedItems.filter((i) => i.category === "dossier");
    const narrativeItems = selectedItems.filter((i) => i.category === "narrative");

    // 卷与章节
    const volumeByTitle = new Map<string, ReturnType<typeof repo.createVolume>>();
    for (const existingVol of repo.listVolumes(novel.id)) {
      volumeByTitle.set(existingVol.title, existingVol);
    }
    const createdChapters: Array<{
      chapter: ReturnType<typeof repo.createChapter>;
      summary?: string;
    }> = [];
    let createdVolumesCount = 0;

    for (const item of chapterItems) {
      const volName = (item.volumeTitle || item.fields.volumeTitle || "第一卷").slice(0, 60);
      let volume = volumeByTitle.get(volName);
      if (!volume) {
        volume = repo.createVolume(novel.id, { title: volName });
        volumeByTitle.set(volName, volume);
        createdVolumesCount += 1;
      }
      const htmlContent = markdownToEditorHtml(item.rawText ?? item.previewText);
      const chapter = repo.createChapter(novel.id, {
        title: item.title.slice(0, 80),
        volumeId: volume.id,
        content: htmlContent,
      });
      createdChapters.push({ chapter, summary: item.fields.chapterSummary });
    }

    // 纲章与大纲
    const bookOutlineParts: string[] = [];
    for (const item of outlineItems) {
      const body = (item.rawText ?? item.previewText).trim();
      const scope = item.fields.outlineScope ?? "book";
      if (scope === "volume") {
        const matchedVol = [...volumeByTitle.values()].find(
          (v) => item.title.includes(v.title) || v.title.includes(item.title),
        );
        if (matchedVol) {
          repo.updateVolume(matchedVol.id, { summary: body.slice(0, 2000) });
        } else {
          bookOutlineParts.push(`【${item.title}】\n${body}`);
        }
      } else {
        bookOutlineParts.push(`【${item.title}】\n${body}`);
      }
      // 完整大纲另存一份可读笔记便于在设定/灵感侧查全貌
      repo.createWorld(novel.id, {
        title: `大纲 · ${item.title}`.slice(0, 80),
        category: "custom",
        content: body,
        tags: ["大纲", scope],
      });
    }
    if (bookOutlineParts.length > 0) {
      const mergedSynopsis = [novel.synopsis, ...bookOutlineParts]
        .filter((s) => Boolean(s && s.trim()))
        .join("\n\n")
        .slice(0, 4000);
      repo.updateNovel(novel.id, { synopsis: mergedSynopsis });
    }

    // 世界观设定
    const createdWorlds: Array<ReturnType<typeof repo.createWorld>> = [];
    for (const item of settingItems) {
      const world = repo.createWorld(novel.id, {
        title: item.title.slice(0, 80),
        category: mapWorldCategory(item.fields.settingCategory),
        content: (item.rawText ?? item.previewText).trim(),
        tags: (item.fields.tags ?? ["世界观"]).slice(0, 8),
      });
      createdWorlds.push(world);
    }

    // 角色与实体档案
    const createdCharacters: Array<ReturnType<typeof repo.createCharacter>> = [];
    const createdLocations: Array<ReturnType<typeof repo.createLocation>> = [];
    const createdExtraEntities: Array<{
      id: string;
      type: MemoryEntityType;
      name: string;
      aliases: string[];
      baseState: Record<string, unknown>;
    }> = [];

    for (const item of dossierItems) {
      const entityType = item.fields.entityType ?? "character";
      const body = (item.rawText ?? item.previewText).trim();
      const aliases = (item.fields.aliases ?? []).filter(Boolean).slice(0, 10);

      if (entityType === "location") {
        const loc = repo.createLocation(novel.id, {
          name: item.title.slice(0, 60),
          summary: item.fields.bio || body.slice(0, 600),
          tags: aliases.slice(0, 6),
        });
        createdLocations.push(loc);
      } else if (entityType === "faction" || entityType === "item") {
        const w = repo.createWorld(novel.id, {
          title: item.title.slice(0, 80),
          category: entityType === "faction" ? "faction" : "item",
          content: body,
          tags: [...new Set([entityType === "faction" ? "势力" : "道具", ...aliases])].slice(0, 8),
        });
        createdExtraEntities.push({
          id: w.id,
          type: entityType === "faction" ? "faction" : "item",
          name: w.title,
          aliases,
          baseState: { summary: item.fields.bio || body.slice(0, 300) },
        });
      } else {
        const ch = repo.createCharacter(novel.id, {
          name: item.title.slice(0, 60),
          aliases,
          role: mapCharacterRole(item.fields.role),
          gender: item.fields.gender ?? "",
          identity: item.fields.identity ?? "",
          personality: item.fields.traits ?? "",
          goals: item.fields.bio ?? body.slice(0, 400),
          secrets: item.fields.secrets ?? "",
          tags: item.fields.relationships?.slice(0, 6) ?? [],
        });
        createdCharacters.push(ch);
      }
    }

    // 叙事、文风规范与伏笔
    const createdForeshadows: Array<ReturnType<typeof repo.createForeshadow>> = [];
    const firstChapterId = createdChapters[0]?.chapter.id ?? repo.listChapters(novel.id)[0]?.id ?? null;

    for (const item of narrativeItems) {
      const body = (item.rawText ?? item.previewText).trim();
      repo.createSparkNote({
        novelId: novel.id,
        chapterId: firstChapterId,
        content: `【${item.title}】\n${body}`,
        source: "manual",
      });
      if (item.fields.narrativeKind === "style") {
        repo.createWorld(novel.id, {
          title: `文风规范 · ${item.title}`.slice(0, 80),
          category: "custom",
          content: body,
          tags: ["文风", "叙事规范"],
        });
      }
      for (const fsItem of item.fields.foreshadows ?? []) {
        const fs = repo.createForeshadow(novel.id, {
          title: fsItem.title.slice(0, 80),
          description: fsItem.description.slice(0, 500),
          status: "planted",
          plantedChapterId: firstChapterId,
        });
        createdForeshadows.push(fs);
      }
    }

    return {
      novel,
      createdVolumesCount,
      createdChapters,
      outlineItems,
      createdWorlds,
      createdCharacters,
      createdLocations,
      createdExtraEntities,
      narrativeItems,
      createdForeshadows,
    };
  });

  // 2. 同步写入 Per-Book memory.db（chapters / entities / entity_aliases / hooks / summaries）+ 刷盘 ledger/*.json
  const memDb = getBookMemoryDb(dbWrite.novel.id);
  const allChapters = repo.listChapters(dbWrite.novel.id);
  const seqByChapterId = new Map<string, number>();

  for (let i = 0; i < allChapters.length; i += 1) {
    const ch = allChapters[i];
    const seqOrder = i + 1;
    seqByChapterId.set(ch.id, seqOrder);
    const plain = stripHtmlToPlainText(ch.content);
    upsertMemoryChapter(dbWrite.novel.id, {
      id: ch.id,
      title: ch.title,
      seqOrder,
      bodyText: plain,
    });
  }

  let memoryEntitiesCount = 0;

  for (const ch of dbWrite.createdCharacters) {
    upsertMemoryEntity(dbWrite.novel.id, {
      id: ch.id,
      type: "character",
      name: ch.name,
      aliases: ch.aliases,
      baseState: {
        role: ch.role,
        identity: ch.identity,
        personality: ch.personality,
        goals: ch.goals,
      },
    });
    memoryEntitiesCount += 1;
  }

  for (const loc of dbWrite.createdLocations) {
    upsertMemoryEntity(dbWrite.novel.id, {
      id: loc.id,
      type: "location",
      name: loc.name,
      aliases: loc.tags,
      baseState: { summary: loc.summary },
    });
    memoryEntitiesCount += 1;
  }

  for (const w of dbWrite.createdWorlds) {
    const type: MemoryEntityType =
      w.category === "faction" ? "faction" : w.category === "item" ? "item" : "concept";
    upsertMemoryEntity(dbWrite.novel.id, {
      id: w.id,
      type,
      name: w.title,
      aliases: [],
      baseState: { category: w.category, summary: w.content.slice(0, 300) },
    });
    memoryEntitiesCount += 1;
  }

  for (const extra of dbWrite.createdExtraEntities) {
    upsertMemoryEntity(dbWrite.novel.id, {
      id: extra.id,
      type: extra.type,
      name: extra.name,
      aliases: extra.aliases,
      baseState: extra.baseState,
    });
    memoryEntitiesCount += 1;
  }

  // 初始章纲摘要写入 summaries
  for (const { chapter, summary } of dbWrite.createdChapters) {
    if (summary && summary.trim()) {
      const seq = seqByChapterId.get(chapter.id) ?? 1;
      upsertMemorySummary(dbWrite.novel.id, {
        level: "chapter",
        chapterId: chapter.id,
        startSeq: seq,
        endSeq: seq,
        content: summary.trim().slice(0, 300),
      });
    }
  }

  // 初始伏笔写入 hooks
  for (const fs of dbWrite.createdForeshadows) {
    if (!fs.plantedChapterId) continue;
    const seq = seqByChapterId.get(fs.plantedChapterId) ?? 1;
    upsertMemoryHook(dbWrite.novel.id, {
      id: fs.id,
      title: fs.title,
      description: fs.description || fs.title,
      plantedChapterId: fs.plantedChapterId,
      plantedSeqOrder: seq,
      state: "open",
    });
  }

  // 同步实体别名表、递增 static_zone_version 并原子刷盘 ledger/*.json
  syncEntityAliasesFromEntities(memDb);
  bumpStaticZoneVersion(dbWrite.novel.id);
  flushBookLedgerFromDb(dbWrite.novel.id, memDb);

  // 销毁临时分析会话
  deleteZipAnalysisSession(analysisId);

  return {
    bookId: dbWrite.novel.id,
    bookTitle: dbWrite.novel.title,
    counts: {
      chapters: dbWrite.createdChapters.length,
      volumes: dbWrite.createdVolumesCount,
      outlines: dbWrite.outlineItems.length,
      settings: dbWrite.createdWorlds.length,
      dossiers:
        dbWrite.createdCharacters.length +
        dbWrite.createdLocations.length +
        dbWrite.createdExtraEntities.length,
      narrative: dbWrite.narrativeItems.length,
      memoryEntities: memoryEntitiesCount,
    },
  };
}
