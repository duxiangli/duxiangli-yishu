import type { NovelListItem } from "./types";
import { apiUrl } from "@/lib/client/api";
import { getYanfieldLocale } from "@/lib/i18n/core";
import { downloadFile } from "@/components/review/download";

export interface EpubDownloadOptions {
  scope?: "book" | "volume" | "chapter" | "range";
  id?: string;
  from?: string;
  to?: string;
  language?: string;
  locale?: "zh" | "en";
}

function clickAnchor(href: string, download?: string): void {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.rel = "noopener";
  if (download) anchor.download = download;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** 触发浏览器下载导出文件（GET /api/export/[novelId] 返回 attachment）。 */
export function downloadNovelExport(
  novelId: string,
  options: { format?: "md" | "txt"; scope?: "book" | "chapter" | "volume"; id?: string } = {},
): void {
  const search = new URLSearchParams({ format: options.format ?? "md", scope: options.scope ?? "book" });
  if (options.id) search.set("id", options.id);
  clickAnchor(apiUrl(`/api/export/${encodeURIComponent(novelId)}?${search.toString()}`));
}

export async function downloadNovelEpub(novelId: string, options: EpubDownloadOptions = {}): Promise<void> {
  const search = new URLSearchParams({
    format: "epub",
    scope: options.scope ?? "book",
    locale: options.locale ?? getYanfieldLocale(),
    language: options.language ?? "und",
  });
  const optional: Array<[string, string | undefined]> = [
    ["id", options.id], ["from", options.from], ["to", options.to],
  ];
  for (const [key, value] of optional) if (value) search.set(key, value);
  await downloadFile(`/api/export/${encodeURIComponent(novelId)}?${search.toString()}`, "yanfield.epub");
}

const recentStamp = (novel: NovelListItem): string => novel.lastOpenedAt ?? novel.updatedAt;

const COMPARATORS: Record<string, (a: NovelListItem, b: NovelListItem) => number> = {
  created: (a, b) => b.createdAt.localeCompare(a.createdAt),
  words: (a, b) => (b.wordCount ?? 0) - (a.wordCount ?? 0),
  title: (a, b) => a.title.localeCompare(b.title, "zh-CN"),
  recent: (a, b) => recentStamp(b).localeCompare(recentStamp(a)),
};

/** 从 novels 列表过滤 + 排序（前端本地处理）。 */
export function filterAndSortNovels(
  items: NovelListItem[],
  options: { search: string; genre: string; sort: string },
): NovelListItem[] {
  const keyword = options.search.trim().toLowerCase();
  const matched = items.filter((novel) => {
    if (options.genre !== "all" && novel.genre !== options.genre) return false;
    if (!keyword) return true;
    return `${novel.title} ${novel.subtitle} ${novel.synopsis} ${novel.genre}`.toLowerCase().includes(keyword);
  });
  const compare = COMPARATORS[options.sort] ?? COMPARATORS.recent;
  return [...matched].sort(compare);
}
