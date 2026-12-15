import * as repo from "@/lib/repo";
import { bad as deny, handle, notFound as missing } from "@/lib/api-utils";
import {
  asExportFormat as parseFormat,
  asExportScope as parseScope,
  buildExport as renderTextExport,
  buildExportResponse as textResponse,
  type ExportFormat,
  type ExportVolumeGroup,
} from "@/app/api/_lib/export";
import { asEpubScope as parseEpubScope, buildEpubExport as renderEpub, buildEpubResponse as epubResponse } from "@/app/api/_lib/epub";
import { queryParam as query } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ExportTree = NonNullable<ReturnType<typeof repo.getNovelTree>>;

const EPUB_SCOPES = new Set(["book", "volume", "chapter", "range"]);
const TEXT_SCOPES = new Set(["book", "volume", "chapter"]);
const FORMAT_OPTIONS = new Set(["md", "txt", "epub"]);

function replyEpub(request: Request, tree: ExportTree, groups: ExportVolumeGroup[]): Response {
  const requestedScope = query(request, "scope");
  if (requestedScope && !EPUB_SCOPES.has(requestedScope)) {
    return deny("scope 仅支持 book、volume、chapter 或 range");
  }
  const localeRaw = query(request, "locale");
  const rendered = renderEpub({
    novel: tree.novel,
    volumes: groups,
    looseChapters: tree.looseChapters,
    scope: parseEpubScope(requestedScope),
    id: query(request, "id"),
    from: query(request, "from"),
    to: query(request, "to"),
    locale: localeRaw === "en" ? "en" : "zh",
    language: query(request, "language"),
  });
  return epubResponse(rendered);
}

function replyVolume(tree: ExportTree, format: ExportFormat, id: string): Response {
  const volumeEntry = tree.volumes.find((entry) => entry.id === id);
  if (!volumeEntry) return missing("卷不存在");
  return textResponse(
    renderTextExport({
      novel: tree.novel, format, scope: "volume",
      volumes: [{ volume: volumeEntry, chapters: volumeEntry.chapters }],
      looseChapters: [],
    }),
  );
}

function replyChapter(tree: ExportTree, groups: ExportVolumeGroup[], format: ExportFormat, id: string): Response {
  const insideVolume = groups.flatMap((group) => group.chapters).find((entry) => entry.id === id);
  const chapterEntry = insideVolume ?? tree.looseChapters.find((entry) => entry.id === id);
  if (!chapterEntry) return missing("章节不存在");
  return textResponse(
    renderTextExport({
      novel: tree.novel, format, scope: "chapter",
      volumes: [], looseChapters: [chapterEntry],
    }),
  );
}

function replyText(
  request: Request,
  tree: ExportTree,
  groups: ExportVolumeGroup[],
  format: ExportFormat,
): Response {
  const requestedScope = query(request, "scope");
  if (requestedScope && !TEXT_SCOPES.has(requestedScope)) {
    return deny("scope 仅支持 book、volume 或 chapter");
  }
  const scope = parseScope(requestedScope);
  if (scope === "book") {
    return textResponse(
      renderTextExport({ novel: tree.novel, format, scope, volumes: groups, looseChapters: tree.looseChapters }),
    );
  }
  const id = query(request, "id");
  if (!id) {
    return deny(scope === "volume" ? "导出分卷需要提供 id（卷 ID）" : "导出单章需要提供 id（章节 ID）");
  }
  return scope === "volume" ? replyVolume(tree, format, id) : replyChapter(tree, groups, format, id);
}

export const GET = handle<{ novelId: string }>(async (request, { params }) => {
  const tree = repo.getNovelTree(params.novelId);
  if (!tree) return missing("作品不存在");

  const formatRaw = query(request, "format");
  if (formatRaw && !FORMAT_OPTIONS.has(formatRaw)) return deny("format 仅支持 md、txt 或 epub");
  const groups: ExportVolumeGroup[] = tree.volumes.map((volume) => ({ volume, chapters: volume.chapters }));
  return formatRaw === "epub"
    ? replyEpub(request, tree, groups)
    : replyText(request, tree, groups, parseFormat(formatRaw));
});
