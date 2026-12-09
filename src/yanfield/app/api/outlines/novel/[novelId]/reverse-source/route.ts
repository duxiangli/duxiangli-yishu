import { ApiError, handle, ok } from "@/lib/api-utils"
import * as repo from "@/lib/repo"
import { hasReverseSource } from "@/lib/outline/reverse-outline"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 「从已有正文反推总纲」的真实材料包（只读）。
 *
 * 只返回作者已写出的内容：章节摘要、开篇/最新章节片段、人物/地点/伏笔档案与既有世界规则。
 * 前端据此判断是否展示反推入口，并把材料注入生成提示词，避免脱离已写内容白纸瞎编。
 */
export const GET = handle<{ novelId: string }>(async (_request, { params }) => {
  const novel = repo.getNovel(params.novelId)
  if (!novel) throw new ApiError("作品不存在", 404)

  const chapters = repo.listChapters(novel.id, true)
  const withContent = chapters.filter((chapter) => (chapter.content ?? "").trim())
  const strip = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const first = withContent[0];
  const last = withContent[withContent.length - 1];

  const characters = repo.listCharacters(novel.id);
  const outline = repo.getNovelOutline(novel.id);

  const source = {
    title: novel.title,
    synopsis: novel.synopsis ?? "",
    chapterSummaries: chapters
      .filter((chapter) => (chapter.summary ?? "").trim())
      .map((chapter) => ({ title: chapter.title, summary: chapter.summary ?? "" })),
    openingExcerpt: first ? strip(first.content ?? "").slice(0, 800) : "",
    latestExcerpt: last ? strip(last.content ?? "").slice(0, 800) : "",
    characters: characters.map((character) => ({
      name: character.name,
      identity: character.identity ?? "",
      role: character.role ?? "",
    })),
    locations: [] as string[],
    foreshadows: [] as string[],
    worldRules: outline?.worldRules ?? [],
    existingOutline: outline
      ? {
          premise: outline.premise,
          theme: outline.theme,
          tone: outline.tone,
          mainPlot: outline.mainPlot,
          ending: outline.ending,
          subplots: outline.subplots ?? [],
          characterArcs: outline.characterArcs ?? [],
          worldRules: outline.worldRules ?? [],
        }
      : null,
  };

  return ok({ ...source, hasSource: hasReverseSource(source) });
});
