import { createHash } from "node:crypto";
import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * M2 同步清单：单书批量版本摘要（contentHash 查询时计算，零 schema 变更）。
 * 同步引擎以此为远端快照做基线三方决策；hub 无状态，基线只存客户端。
 * 卷/章含结构字段（title/summary/orderIndex/status/volumeId），
 * 使重排兄弟 updatedAt 噪声不会误判为内容变更。
 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const novel = repo.getNovel(params.id);
  if (!novel) return notFound("作品不存在");
  return ok({
    novel: {
      id: novel.id,
      updatedAt: novel.updatedAt,
      title: novel.title,
      status: novel.status,
      subtitle: novel.subtitle,
      author: novel.author,
      genre: novel.genre,
      tags: novel.tags,
      synopsis: novel.synopsis,
      coverKey: novel.coverKey,
      wordGoal: novel.wordGoal,
      targetChapters: novel.targetChapters,
      styleGuide: novel.styleGuide,
      pov: novel.pov,
      forbiddenWords: novel.forbiddenWords,
    },
    volumes: repo.listVolumes(params.id).map((volume) => ({
      id: volume.id,
      updatedAt: volume.updatedAt,
      orderIndex: volume.orderIndex,
      title: volume.title,
      summary: volume.summary,
    })),
    chapters: repo.listChapters(params.id, true).map((chapter) => ({
      id: chapter.id,
      volumeId: chapter.volumeId,
      orderIndex: chapter.orderIndex,
      status: chapter.status,
      title: chapter.title,
      summary: chapter.summary,
      notes: chapter.notes,
      updatedAt: chapter.updatedAt,
      wordCount: chapter.wordCount,
      contentHash: sha256(chapter.content),
    })),
  });
});
