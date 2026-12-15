import { bad, handle, ok } from "@/lib/api-utils";
import { tx } from "@/lib/db";
import { sanitizeImportedHtml } from "@/lib/import/html";
import {
  MAX_IMPORT_APPLY_TEXT,
  MAX_IMPORT_CHAPTERS,
  MAX_IMPORT_NOVEL_TITLE,
  MAX_IMPORT_TITLE,
  MAX_IMPORT_VOLUME_TITLE,
} from "@/lib/import/limits";
import { ImportError } from "@/lib/import/types";
import * as repo from "@/lib/repo";
import type { ImportChapterDraft, Volume } from "@/lib/types";
import { isObject, readBody } from "@/app/api/_lib/http";
import { rethrowImportError } from "../_lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ApplyDraft extends ImportChapterDraft {
  volumeTitle?: string;
}

interface NewNovelMeta {
  title: string;
  genre?: string;
  synopsis?: string;
}

interface VolumeGroup {
  title: string;
  drafts: ApplyDraft[];
}

function rejectApply(message: string, status = 400) {
  return bad(message, status, { code: "IMPORT_APPLY_INVALID" });
}

function optionalLabel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ImportError("字段格式不正确", "IMPORT_APPLY_INVALID");
  return value.trim() || undefined;
}

function checkChapters(value: unknown): ApplyDraft[] | string {
  if (!Array.isArray(value) || value.length === 0) return "chapters 必须是非空数组";
  if (value.length > MAX_IMPORT_CHAPTERS) return `章节数超过上限（${MAX_IMPORT_CHAPTERS}）`;

  const accepted: ApplyDraft[] = [];
  for (const entry of value) {
    if (!isObject(entry)) return "章节格式不正确";
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const content = typeof entry.content === "string" ? entry.content : "";
    if (!title) return "章节标题不能为空";
    if (title.length > MAX_IMPORT_TITLE) return `章节标题不能超过 ${MAX_IMPORT_TITLE} 字`;
    if (!content.trim()) continue;
    const volumeTitle = typeof entry.volumeTitle === "string" ? entry.volumeTitle.trim() : "";
    if (volumeTitle.length > MAX_IMPORT_VOLUME_TITLE) return `卷名不能超过 ${MAX_IMPORT_VOLUME_TITLE} 字`;
    accepted.push(volumeTitle ? { title, content, volumeTitle } : { title, content });
  }
  return accepted.length > 0 ? accepted : "没有可导入的章节内容";
}

function checkNewNovel(value: unknown): NewNovelMeta | string {
  if (!isObject(value)) return "newNovel 格式不正确";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  if (!title) return "书名不能为空";
  if (title.length > MAX_IMPORT_NOVEL_TITLE) return `书名不能超过 ${MAX_IMPORT_NOVEL_TITLE} 字`;
  const genre = typeof value.genre === "string" ? value.genre.trim() : "";
  const synopsis = typeof value.synopsis === "string" ? value.synopsis.trim() : "";
  const meta: NewNovelMeta = { title };
  if (genre) meta.genre = genre;
  if (synopsis) meta.synopsis = synopsis;
  return meta;
}

function ensurePayloadSize(drafts: ApplyDraft[]): void {
  let totalBytes = 0;
  for (const draft of drafts) totalBytes += Buffer.byteLength(draft.content, "utf8");
  if (totalBytes > MAX_IMPORT_APPLY_TEXT) {
    throw new ImportError("已勾选章节正文超过 24MB，请减少勾选后重试", "IMPORT_APPLY_TOO_LARGE", 413, {
      limit: MAX_IMPORT_APPLY_TEXT,
      actual: totalBytes,
    });
  }
}

function groupByVolume(drafts: ApplyDraft[], targetVolume: Volume | undefined, fallbackTitle: string | undefined): VolumeGroup[] {
  if (targetVolume) return [{ title: targetVolume.title, drafts }];
  const buckets = new Map<string, ApplyDraft[]>();
  for (const draft of drafts) {
    const title = draft.volumeTitle || fallbackTitle || "第一卷";
    const existing = buckets.get(title);
    if (existing) existing.push(draft);
    else buckets.set(title, [draft]);
  }
  return [...buckets.entries()].map(([title, grouped]) => ({ title, drafts: grouped }));
}

function persistImport(
  newNovel: NewNovelMeta | undefined,
  novelId: string | undefined,
  targetVolumeId: string | undefined,
  fallbackVolumeTitle: string | undefined,
  drafts: ApplyDraft[],
) {
  return tx(() => {
    const novel = newNovel ? repo.createNovel(newNovel) : novelId ? repo.getNovel(novelId) : undefined;
    if (!novel) throw new ImportError("作品不存在", "IMPORT_APPLY_INVALID", 404);

    const existingVolume = targetVolumeId ? repo.getVolume(targetVolumeId) : undefined;
    if (targetVolumeId && (!existingVolume || existingVolume.novelId !== novel.id)) {
      throw new ImportError("目标卷不存在或不属于当前作品", "IMPORT_TARGET_VOLUME_NOT_FOUND", 404);
    }

    const groups = groupByVolume(drafts, existingVolume, fallbackVolumeTitle);
    const volumes = groups.map((group) =>
      existingVolume ? existingVolume : repo.createVolume(novel.id, { title: group.title }),
    );
    const chapters = [];
    for (let index = 0; index < groups.length; index += 1) {
      const volume = volumes[index];
      for (const draft of groups[index].drafts) {
        const content = sanitizeImportedHtml(draft.content);
        chapters.push(repo.createChapter(novel.id, { title: draft.title, volumeId: volume.id, content }));
      }
    }
    return { novel, volumes, chapters };
  });
}

export const POST = handle(async (request) => {
  try {
    const payload = await readBody(request);

    const novelId = optionalLabel(payload.novelId);
    const hasNewNovel = payload.newNovel !== undefined && payload.newNovel !== null;
    if (Boolean(novelId) === hasNewNovel) return rejectApply("novelId 与 newNovel 必须二选一");

    let newNovel: NewNovelMeta | undefined;
    if (hasNewNovel) {
      const normalized = checkNewNovel(payload.newNovel);
      if (typeof normalized === "string") return rejectApply(normalized);
      newNovel = normalized;
    }

    const drafts = checkChapters(payload.chapters);
    if (typeof drafts === "string") return rejectApply(drafts);
    ensurePayloadSize(drafts);

    const targetVolumeId = optionalLabel(payload.targetVolumeId);
    const fallbackVolumeTitle = optionalLabel(payload.volumeTitle);
    if (targetVolumeId && (fallbackVolumeTitle || drafts.some((draft) => draft.volumeTitle))) {
      throw new ImportError(
        "指定已有卷时不能再提交卷名，请只保留一种目标卷方式",
        "IMPORT_TARGET_VOLUME_CONFLICT",
        409,
      );
    }

    const result = persistImport(newNovel, novelId, targetVolumeId, fallbackVolumeTitle, drafts);
    return ok(
      {
        novel: { id: result.novel.id, title: result.novel.title },
        volume: result.volumes[0],
        volumes: result.volumes,
        chapters: result.chapters,
        created: {
          novels: newNovel ? 1 : 0,
          volumes: targetVolumeId ? 0 : result.volumes.length,
          chapters: result.chapters.length,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    rethrowImportError(error);
  }
});
