"use client";

import * as React from "react";
import { Search } from "lucide-react";
import { GENRE_ALL, SORT_OPTIONS, type SortKey } from "./types";
import { GENRES } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { Input } from "@/components/ui/kit";

export type LibraryToolbarProps = {
  /** 当前筛选结果的作品数量。 */
  readonly count: number;
  /** 当前排序维度。 */
  readonly sort: SortKey;
  onSortChange: (value: SortKey) => void;
  /** 当前类型筛选值；`GENRE_ALL` 表示不限类型。 */
  readonly genre: string;
  onGenreChange: (value: string) => void;
  /** 当前搜索关键词。 */
  readonly search: string;
  onSearchChange: (value: string) => void;
};

interface PillOption<T extends string> {
  value: T;
  label: string;
}

/** 药丸按钮的公共外观：圆角、细描边、短过渡。 */
const PILL_BASE = "shrink-0 rounded-xl border px-3 py-1.5 text-[12.5px] transition-colors duration-200";
const PILL_IDLE = "border-line bg-surface text-ink-3 hover:border-line-strong hover:text-ink";
const PILL_ACTIVE = "border-accent bg-accent-soft text-accent";

/**
 * 单选药丸组：选项多时横向滚动，不换行也不挤压搜索框。
 * 选中态用 `aria-pressed` 表达，屏幕阅读器能读出当前档位。
 */
function PillGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<PillOption<T>>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="scroll-thin flex items-center gap-1.5 overflow-x-auto">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`${PILL_BASE} ${active ? PILL_ACTIVE : PILL_IDLE}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 书架工具栏：搜索 + 类型筛选 + 排序。
 *
 * 三个控件各占一行：窄屏下不会互相挤扁，宽屏下也保持同样的阅读顺序。
 */
export function LibraryToolbar({
  count,
  sort,
  onSortChange,
  genre,
  onGenreChange,
  search,
  onSearchChange,
}: LibraryToolbarProps) {
  const tr = useT();

  const genreOptions = React.useMemo<ReadonlyArray<PillOption<string>>>(
    () => [
      { value: GENRE_ALL, label: tr("全部类型") },
      ...GENRES.map((name) => ({ value: name, label: tr(name) })),
    ],
    [tr],
  );

  const sortOptions = React.useMemo<ReadonlyArray<PillOption<SortKey>>>(
    () => SORT_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) })),
    [tr],
  );

  return (
    <section className="rounded-2xl border border-line bg-surface/70 p-3 backdrop-blur">
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 sm:max-w-sm">
            <Input
              prefix={<Search className="size-3.5" />}
              aria-label={tr("搜索作品")}
              placeholder={tr("搜索书名或简介…")}
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </div>
          <p className="ml-auto shrink-0 text-[11.5px] text-ink-3">{tr("共 {count} 部", { count })}</p>
        </div>

        <PillGroup label={tr("类型筛选")} options={genreOptions} value={genre} onChange={onGenreChange} />
        <PillGroup label={tr("排序方式")} options={sortOptions} value={sort} onChange={onSortChange} />
      </div>
    </section>
  );
}
