"use client";

import { LoaderCircle, RefreshCw, Search, Users } from "lucide-react";
import { apiGet } from "@/lib/client/api";
import { cn } from "@/lib/ui/cn";
import { t, useT } from "@/lib/i18n";
import type { MentionOption } from "./types";
import { MENTION_TYPE_LABEL, MENTION_TYPE_ORDER } from "./utils";
import * as React from "react";

export interface MentionPickerProps {
  novelId: string;
  chapterId?: string | null;
  query: string;
  onPick: (option: MentionOption) => void;
  onClose: () => void;
  onRegisterFirstOption?: (pick: (() => boolean) | null) => void;
}

type RawRecord = Record<string, unknown>;

const ENDPOINT_PLAN: ReadonlyArray<readonly [MentionOption["type"], string]> = [
  ["chapter", "/api/chapters"],
  ["character", "/api/characters"],
  ["world", "/api/world"],
  ["location", "/api/locations"],
  ["foreshadow", "/api/foreshadows"],
  ["archive", "/api/archives"],
];

function pickText(row: RawRecord, fields: string[]): string {
  for (const field of fields) {
    const value = row[field];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

function readListRows(payload: unknown): RawRecord[] {
  let raw: unknown[] = [];
  if (Array.isArray(payload)) raw = payload;
  else if (payload && typeof payload === "object" && Array.isArray((payload as { items?: unknown }).items)) {
    raw = (payload as { items: unknown[] }).items;
  }
  return raw.filter((row): row is RawRecord => Boolean(row) && typeof row === "object");
}

interface OptionShape {
  titleKeys: string[];
  fallback: () => string;
  descKeys: string[];
  ordered?: boolean;
}

const SHAPES: Record<MentionOption["type"], OptionShape> = {
  chapter: { titleKeys: ["title", "name"], fallback: () => t("未命名章节"), descKeys: [], ordered: true },
  character: { titleKeys: ["name", "title"], fallback: () => t("未命名角色"), descKeys: ["role", "identity", "description"] },
  world: { titleKeys: ["name", "title"], fallback: () => t("未命名设定"), descKeys: ["category", "summary", "description"] },
  location: { titleKeys: ["name", "title"], fallback: () => t("未命名地点"), descKeys: ["summary", "kind"] },
  foreshadow: { titleKeys: ["title", "name"], fallback: () => t("未命名伏笔"), descKeys: ["status", "content", "description"] },
  archive: { titleKeys: ["chapterTitle", "title", "name"], fallback: () => t("未命名档案"), descKeys: ["summary", "content"] },
};

function buildMentionOption(type: MentionOption["type"], row: RawRecord): MentionOption | null {
  const id = pickText(row, ["id"]);
  if (!id) return null;
  const shape = SHAPES[type];
  const title = pickText(row, shape.titleKeys) || shape.fallback();
  const order = row["order"];
  const leading = shape.ordered && typeof order === "number" ? t("第 {order} 章 · ", { order }) : "";
  const description = shape.descKeys.length > 0 ? pickText(row, shape.descKeys) : "";
  return { type, id, label: leading + title, description };
}

async function loadReferenceOptions(novelId: string): Promise<{ options: MentionOption[]; warning: string | null }> {
  const scope = `?novelId=${encodeURIComponent(novelId)}`;
  const outcomes = await Promise.allSettled(
    ENDPOINT_PLAN.map(async ([type, path]) => {
      const extra = type === "chapter" ? "&view=summary" : "";
      const payload = await apiGet<unknown>(`${path}${scope}${extra}`);
      return { type, rows: readListRows(payload) };
    }),
  );
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
  if (rejected.length === outcomes.length) {
    const first = rejected[0];
    const reason = first?.status === "rejected" && first.reason instanceof Error ? first.reason.message : t("引用资料加载失败");
    throw new Error(reason);
  }
  const options: MentionOption[] = [];
  const seen = new Set<string>();
  for (const outcome of outcomes) {
    if (outcome.status !== "fulfilled") continue;
    for (const row of outcome.value.rows) {
      const option = buildMentionOption(outcome.value.type, row);
      if (!option) continue;
      const id = `${option.type}:${option.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      options.push(option);
    }
  }
  const warning = rejected.length > 0
    ? t("{count} 类资料加载失败，当前仅显示已成功加载的资料。", { count: rejected.length })
    : null;
  return { options, warning };
}

function SuggestionRow({ item, onPick }: { item: MentionOption; onPick: (option: MentionOption) => void }) {
  return (
    <button type="button" onClick={() => onPick(item)}
      className={cn(
        'duration-150 transition-colors text-left py-1.5 px-2 rounded-sm gap-2 items-start w-full flex',
        'focus-visible:outline-none focus-visible:bg-surface-2 hover:bg-surface-2',
      )}>
      <span className='flex-1 min-w-0'>
        <span className='text-[12.5px] truncate block text-ink'>{item.label}</span>
        {item.description ? <span className='text-[11px] truncate block mt-0.5 text-ink-4'>{item.description}</span> : null}
      </span>
    </button>
  );
}

export function MentionPicker({ novelId: bookId, query, onPick, onRegisterFirstOption }: MentionPickerProps) {
  const tr = useT();
  const [choices, setChoices] = React.useState<MentionOption[]>([]);
  const [busy, setBusy] = React.useState(true);
  const [warning, setWarning] = React.useState<string | null>(null);

  const retryLoad = React.useCallback(async () => {
    setBusy(true);
    setWarning(null);
    try {
      const result = await loadReferenceOptions(bookId);
      setChoices(result.options);
      setWarning(result.warning);
    } catch (failure) {
      setWarning(failure instanceof Error ? failure.message : tr("引用资料加载失败"));
    } finally {
      setBusy(false);
    }
  }, [bookId, tr]);

  React.useEffect(() => {
    let active = true;
    setBusy(true);
    setWarning(null);
    loadReferenceOptions(bookId)
      .then((result) => {
        if (!active) return;
        setChoices(result.options);
        setWarning(result.warning);
      })
      .catch((failure: unknown) => {
        if (active) setWarning(failure instanceof Error ? failure.message : tr("引用资料加载失败"));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [bookId, tr]);

  const matches = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = needle
      ? choices.filter((item) => item.label.toLowerCase().includes(needle) || (item.description ?? "").toLowerCase().includes(needle))
      : choices;
    return rows.slice(0, 40);
  }, [choices, query]);

  const buckets = React.useMemo(
    () =>
      MENTION_TYPE_ORDER.map((type) => ({ type, items: matches.filter((item) => item.type === type) }))
        .filter((bucket) => bucket.items.length > 0),
    [matches],
  );

  const pickFirst = React.useCallback(() => {
    const top = matches[0];
    if (!top) return false;
    onPick(top);
    return true;
  }, [matches, onPick]);

  React.useEffect(() => {
    onRegisterFirstOption?.(pickFirst);
    return () => onRegisterFirstOption?.(null);
  }, [onRegisterFirstOption, pickFirst]);

  const showEmpty = buckets.length === 0;
  return (
    <div className='border-line border rounded-md overflow-hidden mb-2 z-30 right-0 left-0 bottom-full absolute rise-in shadow-float bg-surface'>
      <div className='text-[11px] py-1.5 px-2.5 border-b gap-1.5 items-center flex text-ink-4 border-line'>
        <Search className='size-3' />
        <span className='truncate flex-1 min-w-0'>
          {query ? tr("引用资料：{query}", { query }) : tr("选择要引用的资料")}
        </span>
        {busy ? <LoaderCircle className='animate-spin size-3 text-ink-3' /> : null}
      </div>

      <div className='p-1 overflow-y-auto max-h-64 scroll-thin'>
        {showEmpty && warning ? (
          <div className='text-center py-4 px-3 gap-2 items-center flex-col flex'>
            <p className='text-[12px] text-danger'>{warning}</p>
            <button type="button" onClick={() => void retryLoad()}
              className='transition-colors text-[11px] py-1 px-2 border rounded-sm gap-1 items-center inline-flex hover:bg-surface-2 text-ink-2 border-line'>
              <RefreshCw className='size-3' /> {tr("重试")}
            </button>
          </div>
        ) : showEmpty ? (
          <div className='text-center py-5 px-3 gap-1.5 items-center flex-col flex'>
            <Users className='size-4 text-ink-4' />
            <p className='text-[12px] text-ink-3'>
              {busy ? tr("正在加载资料…") : query ? tr("没有匹配的资料") : tr("暂无可引用的资料")}
            </p>
            {!busy && choices.length === 0 ? (
              <p className='text-[11px] text-ink-4'>{tr("可先在「大纲 / 设定 / 档案」页创建内容")}</p>
            ) : null}
          </div>
        ) : (
          <>
            {warning ? <p className='text-[10.5px] py-1 px-2 text-gold' role="status">{warning}</p> : null}
            {buckets.map((bucket) => (
              <div key={bucket.type} className='mb-1 last:mb-0'>
                <div className='tracking-wide font-medium text-[10.5px] py-1 px-2 text-ink-4'>{tr(MENTION_TYPE_LABEL[bucket.type])}</div>
                {bucket.items.map((item) => (
                  <SuggestionRow key={`${item.type}:${item.id}`} item={item} onPick={onPick} />
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
