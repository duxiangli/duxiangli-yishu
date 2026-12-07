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
import type { ImportChapterDraft } from "@/lib/types";
import { isObject, readBody } from "@/app/api/_lib/http";
import { rethrowImportError } from "../_lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ApplyDraft extends ImportChapterDraft {
  volumeTitle?: string;
}

interface NewNovelInput {
  title: string;
  genre?: string;
  synopsis?: string;
}

function invalid(message: string, status = 400, code = "IMPORT_APPLY_INVALID") {
  return bad(message, status, { code });
}

function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ImportError("字段格式不正确", "IMPORT_APPLY_INVALID");
  return value.trim() || undefined;
}

function normalizeDrafts(value: unknown): ApplyDraft[] | string {
  if (!Array.isArray(value) || value.length === 0) return "chapters 必须是非空数组";
  if (value.length > MAX_IMPORT_CHAPTERS) return `章节数超过上限（${MAX_IMPORT_CHAPTERS}）`;

  const drafts: ApplyDraft[] = [];
  for (const item of value) {
    if (!isObject(item)) return "章节格式不正确";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const content = typeof item.content === "string" ? item.content : "";
    if (!title) return "章节标题不能为空";
    if (title.length > MAX_IMPORT_TITLE) return `章节标题不能超过 ${MAX_IMPORT_TITLE} 字`;
    if (!content.trim()) continue;
    const volumeTitle = typeof item.volumeTitle === "string" ? item.volumeTitle.trim() : "";
    if (volumeTitle.length > MAX_IMPORT_VOLUME_TITLE) return `卷名不能超过 ${MAX_IMPORT_VOLUME_TITLE} 字`;
    drafts.push({ title, content, ...(volumeTitle ? { volumeTitle } : {}) });
  }
  if (drafts.length === 0) return "没有可导入的章节内容";
  return drafts;
}

function normalizeNewNovel(value: unknown): NewNovelInput | string {
  if (!isObject(value)) return "newNovel 格式不正确";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  if (!title) return "书名不能为空";
  if (title.length > MAX_IMPORT_NOVEL_TITLE) return `书名不能超过 ${MAX_IMPORT_NOVEL_TITLE} 字`;
  const genre = typeof value.genre === "string" ? value.genre.trim() : "";
  const synopsis = typeof value.synopsis === "string" ? value.synopsis.trim() : "";
  return { title, ...(genre ? { genre } : {}), ...(synopsis ? { synopsis } : {}) };
}

function assertApplySize(drafts: ApplyDraft[]): void {
  const textBytes = drafts.reduce((sum, draft) => sum + Buffer.byteLength(draft.content, "utf8"), 0);
  if (textBytes > MAX_IMPORT_APPLY_TEXT) {
    throw new ImportError("已勾选章节正文超过 24MB，请减少勾选后重试", "IMPORT_APPLY_TOO_LARGE", 413, {
      limit: MAX_IMPORT_APPLY_TEXT,
      actual: textBytes,
    });
  }
}

export const POST = handle(async (request) => {
  try {
    const body = await readBody(request);

    const novelId = optionalText(body.novelId);
    const hasNewNovel = body.newNovel !== undefined && body.newNovel !== null;
    if (Boolean(novelId) === hasNewNovel) {
      return invalid("novelId 与 newNovel 必须二选一");
    }

    let newNovel: NewNovelInput | undefined;
    if (hasNewNovel) {
      const normalized = normalizeNewNovel(body.newNovel);
      if (typeof normalized === "string") return invalid(normalized);
      newNovel = normalized;
    }

    const drafts = normalizeDrafts(body.chapters);
    if (typeof drafts === "string") return invalid(drafts);
    assertApplySize(drafts);

    const targetVolumeId = optionalText(body.targetVolumeId);
    const bodyVolumeTitle = optionalText(body.volumeTitle);
    if (targetVolumeId && (bodyVolumeTitle || drafts.some((draft) => draft.volumeTitle))) {
      throw new ImportError(
        "指定已有卷时不能再提交卷名，请只保留一种目标卷方式",
        "IMPORT_TARGET_VOLUME_CONFLICT",
        409,
      );
    }

    const result = tx(() => {
      const novel = newNovel
        ? repo.createNovel(newNovel)
        : novelId
          ? repo.getNovel(novelId)
          : undefined;
      if (!novel) throw new ImportError("作品不存在", "IMPORT_APPLY_INVALID", 404);

      const targetVolume = targetVolumeId ? repo.getVolume(targetVolumeId) : undefined;
      if (targetVolumeId && (!targetVolume || targetVolume.novelId !== novel.id)) {
        throw new ImportError("目标卷不存在或不属于当前作品", "IMPORT_TARGET_VOLUME_NOT_FOUND", 404);
      }

      const groups: Array<{ title: string; drafts: ApplyDraft[] }> = [];
      if (targetVolume) {
        groups.push({ title: targetVolume.title, drafts });
      } else {
        const byTitle = new Map<string, ApplyDraft[]>();
        for (const draft of drafts) {
          const title = draft.volumeTitle || bodyVolumeTitle || "第一卷";
          const group = byTitle.get(title);
          if (group) group.push(draft);
          else byTitle.set(title, [draft]);
        }
        for (const [title, group] of byTitle) groups.push({ title, drafts: group });
      }

      const volumes = groups.map((group) => targetVolume ?? repo.createVolume(novel.id, { title: group.title }));
      const chapters = groups.flatMap((group, index) => {
        const volume = volumes[index];
        return group.drafts.map((draft) => {
          const content = sanitizeImportedHtml(draft.content);
          return repo.createChapter(novel.id, {
            title: draft.title,
            volumeId: volume.id,
            content,
          });
        });
      });

      return { novel, volumes, chapters };
    });

    return ok({
      novel: { id: result.novel.id, title: result.novel.title },
      volume: result.volumes[0],
      volumes: result.volumes,
      chapters: result.chapters,
      created: {
        novels: newNovel ? 1 : 0,
        volumes: targetVolumeId ? 0 : result.volumes.length,
        chapters: result.chapters.length,
      },
    }, { status: 201 });
  } catch (error) {
    rethrowImportError(error);
  }
});
