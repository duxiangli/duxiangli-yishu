"use client";

import { useMemo } from "react";
import { useDataChanged, useApi } from "@/lib/client/api";
import type { ChapterBlueprint, Chapter, ID } from "@/lib/types";

export interface BlueprintIndex {
  filled: Set<ID>; byChapter: Map<ID, ChapterBlueprint>; pending: Set<ID>;
  total: number; loading: boolean;
}

const DEFAULT_WORD_TARGET = 2500;
const SUBSCRIPTION_TOPICS = ["agent", "blueprint", "blueprint-review"];
const EMPTY_ROWS: ChapterBlueprint[] = [];
const EMPTY_IDS: ID[] = [];

/** 任意一个章纲字段偏离空默认值，就视为作者已填写。 */
export const hasBlueprintContent = (blueprint: ChapterBlueprint): boolean => {
  const textCandidates = [blueprint.goal, blueprint.conflict, blueprint.emotionalArc, blueprint.pov, blueprint.notes];
  for (const value of textCandidates) {
    if (value && value.trim().length > 0) return true;
  }
  const collections = [blueprint.scenes, blueprint.plotPoints, blueprint.hooks];
  for (const collection of collections) {
    if (collection && collection.length > 0) return true;
  }
  if (blueprint.targetWords !== DEFAULT_WORD_TARGET) return true;
  return blueprint.suspense !== "medium" || blueprint.twist !== "medium";
};

export const useBlueprintIndex = (novelId: string, chapters: Chapter[]): BlueprintIndex => {
  const chapterSignature = chapters.map((chapter) => chapter.id).join("|");
  const endpoint = novelId ? `/api/blueprints?novelId=${encodeURIComponent(novelId)}` : null;
  const { data, loading, refresh } = useApi<{ items: ChapterBlueprint[]; pendingChapterIds?: ID[] }>(endpoint, [chapterSignature]);
  useDataChanged(refresh, SUBSCRIPTION_TOPICS);

  const rows = data?.items ?? EMPTY_ROWS;
  const pendingIds = data?.pendingChapterIds ?? EMPTY_IDS;

  const byChapter = useMemo(() => {
    const index = new Map<ID, ChapterBlueprint>();
    for (const row of rows) {
      if (row.novelId === novelId && hasBlueprintContent(row)) index.set(row.chapterId, row);
    }
    return index;
  }, [rows, novelId]);

  const pending = useMemo(() => new Set<ID>(pendingIds), [pendingIds]);
  const filled = useMemo(() => new Set<ID>(byChapter.keys()), [byChapter]);
  const total = chapters.length;
  return { filled, byChapter, pending, total, loading: Boolean(loading && !data) };
};
