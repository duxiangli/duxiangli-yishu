"use client";

import type { NovelListItem } from "./types";
import { NovelCard } from "./NovelCard";
import { Skeleton } from "@/components/ui/kit";

/**
 * 书架网格的列数档位：窄屏两列起，随视口逐步加到五列。
 * 卡片本身是固定比例的封面块，列数变多只影响一屏能看多少部作品。
 */
const SHELF_COLUMNS = "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5";

export type NovelGridProps = {
  /** 要展示的作品，已经由页面筛好序。 */
  readonly items: NovelListItem[];
  /** 请求删除某部作品（页面负责二次确认）。 */
  readonly onDelete: (novel: NovelListItem) => void;
  /** 请求编辑作品信息；不传时卡片菜单里不出现这一项。 */
  readonly onEdit?: (novel: NovelListItem) => void;
};

/** 作品卡片栅格：一部作品一张卡，卡内自带封面、书名与字数进度。 */
export function NovelGrid({ items, onDelete, onEdit }: NovelGridProps) {
  const cards = items.map((book) => (
    <NovelCard
      key={book.id}
      novel={book}
      onEdit={onEdit}
      onDelete={onDelete}
    />
  ));
  return <div className={SHELF_COLUMNS}>{cards}</div>;
}

type SkeletonProps = {
  /** 要占位的卡片数量，默认按一屏五列两行铺满。 */
  readonly count?: number;
};

/**
 * 骨架卡的四条占位：封面一块、书名一条、简介两条。
 * 行数与真实卡片的视觉重量对齐，避免加载完成时页面跳一下。
 */
const PLACEHOLDER_ROWS: ReadonlyArray<string> = [
  "aspect-[3/4] w-full rounded-xl",
  "mt-3.5 h-3.5 w-2/3 rounded-full",
  "mt-2 h-3 w-full rounded-full",
  "mt-1.5 h-2.5 w-3/4 rounded-full",
];

/** 栅格加载态：与真实卡片同宽同高，替换时不产生位移。 */
export function NovelGridSkeleton({ count = 10 }: SkeletonProps) {
  const slots = Array.from({ length: count }, (_, slot) => slot);
  return (
    <div className={SHELF_COLUMNS} aria-hidden="true">
      {slots.map((slot) => (
        <div key={slot} className="rounded-2xl border border-line bg-surface p-3">
          {PLACEHOLDER_ROWS.map((row, index) => (
            <Skeleton key={index} className={row} />
          ))}
        </div>
      ))}
    </div>
  );
}
