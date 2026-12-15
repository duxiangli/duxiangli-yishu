/**
 * 书架列表汇总：在 Novel 基础上追加卷 / 章 / 字数统计。
 * 统计口径统一通过 `repo.getNovelTree` 获取，不直接触碰 SQL。
 */
import type { Novel } from "@/lib/types";
import * as repo from "@/lib/repo";

export type NovelSummary = Novel & {
  volumeCount: number; chapterCount: number; wordCount: number; doneChapters: number; lastChapterId: string | null;
};

function buildSummary(novel: Novel): NovelSummary {
  const treeView = repo.getNovelTree(novel.id);
  const volumeList = treeView ? treeView.volumes : [];
  const chapterList = [
    ...volumeList.flatMap((entry) => entry.chapters),
    ...(treeView ? treeView.looseChapters : []),
  ];
  let totalWords = 0;
  let finished = 0;
  for (const chapter of chapterList) {
    totalWords += chapter.wordCount;
    if (chapter.status === "done") finished += 1;
  }
  const tail = chapterList[chapterList.length - 1];
  return {
    ...novel,
    volumeCount: volumeList.length,
    chapterCount: chapterList.length,
    wordCount: totalWords,
    doneChapters: finished,
    lastChapterId: tail ? tail.id : null,
  };
}

export function listNovelSummaries(): NovelSummary[] {
  return repo.listNovels().map(buildSummary);
}
