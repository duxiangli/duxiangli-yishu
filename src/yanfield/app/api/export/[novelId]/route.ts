import * as repo from "@/lib/repo";
import * as api from "@/lib/api-utils";
import * as exportLib from "@/app/api/_lib/export";
import * as epubLib from "@/app/api/_lib/epub";
import * as httpQuery from "@/app/api/_lib/http";
import type { ExportFormat, ExportVolumeGroup } from "@/app/api/_lib/export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type NovelTree = NonNullable<ReturnType<typeof repo.getNovelTree>>;

const EPUB_SCOPES = new Set(["book", "volume", "chapter", "range"]);
const TEXT_SCOPES = new Set(["book", "volume", "chapter"]);
const FORMATS = new Set(["md", "txt", "epub"]);

function buildEpubReply(request: Request, tree: NovelTree, groups: ExportVolumeGroup[]): Response {
  const scopeParam = httpQuery.queryParam(request, "scope");
  if (scopeParam && !EPUB_SCOPES.has(scopeParam)) {
    return api.bad("scope 仅支持 book、volume、chapter 或 range");
  }
  const locale = httpQuery.queryParam(request, "locale");
  const rendered = epubLib.buildEpubExport({
    novel: tree.novel,
    volumes: groups,
    looseChapters: tree.looseChapters,
    scope: epubLib.asEpubScope(scopeParam),
    id: httpQuery.queryParam(request, "id"),
    from: httpQuery.queryParam(request, "from"),
    to: httpQuery.queryParam(request, "to"),
    locale: locale === "en" ? "en" : "zh",
    language: httpQuery.queryParam(request, "language"),
  });
  return epubLib.buildEpubResponse(rendered);
}

function buildVolumeReply(tree: NovelTree, format: ExportFormat, id: string): Response {
  const volume = tree.volumes.find((item) => item.id === id);
  if (!volume) return api.notFound("卷不存在");
  const rendered = exportLib.buildExport({
    novel: tree.novel,
    format,
    scope: "volume",
    volumes: [{ volume, chapters: volume.chapters }],
    looseChapters: [],
  });
  return exportLib.buildExportResponse(rendered);
}

function buildChapterReply(tree: NovelTree, format: ExportFormat, id: string): Response {
  const inVolume = tree.volumes.flatMap((volume) => volume.chapters).find((item) => item.id === id);
  const chapter = inVolume ?? tree.looseChapters.find((item) => item.id === id);
  if (!chapter) return api.notFound("章节不存在");
  const rendered = exportLib.buildExport({
    novel: tree.novel,
    format,
    scope: "chapter",
    volumes: [],
    looseChapters: [chapter],
  });
  return exportLib.buildExportResponse(rendered);
}

function buildTextReply(
  request: Request,
  tree: NovelTree,
  groups: ExportVolumeGroup[],
  format: ExportFormat,
): Response {
  const scopeParam = httpQuery.queryParam(request, "scope");
  if (scopeParam && !TEXT_SCOPES.has(scopeParam)) {
    return api.bad("scope 仅支持 book、volume 或 chapter");
  }
  const scope = exportLib.asExportScope(scopeParam);
  if (scope === "book") {
    const rendered = exportLib.buildExport({
      novel: tree.novel,
      format,
      scope,
      volumes: groups,
      looseChapters: tree.looseChapters,
    });
    return exportLib.buildExportResponse(rendered);
  }
  const targetId = httpQuery.queryParam(request, "id");
  const volumeScope = scope === "volume";
  const missingTargetHint = volumeScope
    ? "导出分卷需要提供 id（卷 ID）"
    : "导出单章需要提供 id（章节 ID）";
  if (!targetId) return api.bad(missingTargetHint);
  return volumeScope
    ? buildVolumeReply(tree, format, targetId)
    : buildChapterReply(tree, format, targetId);
}

export const GET = api.handle<{ novelId: string }>(async (request, { params }) => {
  const tree = repo.getNovelTree(params.novelId);
  if (!tree) return api.notFound("作品不存在");

  const formatParam = httpQuery.queryParam(request, "format");
  if (formatParam && !FORMATS.has(formatParam)) {
    return api.bad("format 仅支持 md、txt 或 epub");
  }
  const groups: ExportVolumeGroup[] = tree.volumes.map((volume) => ({
    chapters: volume.chapters,
    volume,
  }));
  if (formatParam === "epub") return buildEpubReply(request, tree, groups);
  return buildTextReply(request, tree, groups, exportLib.asExportFormat(formatParam));
});
