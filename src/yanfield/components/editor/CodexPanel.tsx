"use client";

import * as React from "react";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  GripVertical,
  MapPin,
  MapPinned,
  Package,
  Plus,
  ScrollText,
  Search,
  User,
} from "lucide-react";
import { Button, Dropdown, EmptyState, Input, Skeleton, useToast } from "@/components/ui/kit";
import { apiPost, useApi, useDataChanged } from "@/lib/client/api";
import { orderCodexEntries, type CodexGroup, type CodexOrder } from "@/lib/editor/codex-order";
import { toItems } from "@/lib/editor/normalize";
import {
  WORLD_IMPORTANCE_LABEL,
  type Chapter,
  type Character,
  type Foreshadow,
  type Location,
  type Volume,
  type WorldSetting,
} from "@/lib/types";
import { worldRows } from "@/lib/editor/world-tree";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { openReferenceWindow } from "./ReferenceWindows";
import { reindexChaptersByVolume, sortChaptersByVolume } from "@/components/outline/form-kit";
import { CharacterEditor } from "@/components/cards/CharacterEditor";
import { WorldEditor } from "@/components/cards/WorldEditor";
import { ForeshadowEditor } from "@/components/cards/ForeshadowEditor";
import { LocationEditor } from "@/components/cards/LocationEditor";

interface CodexPanelProps {
  novelId: string;
}

/** 命令面板（⌘K）里点中某张卡后要打开的请求 */
export interface PendingCodexCard {
  novelId: string;
  kind: EntryKind;
  id: string;
}

type EntryKind = "character" | "location" | "world" | "foreshadow";

type CodexItem =
  | { kind: "character"; data: Character }
  | { kind: "location"; data: Location }
  | { kind: "world"; data: WorldSetting }
  | { kind: "foreshadow"; data: Foreshadow };

type Compose = { kind: EntryKind; record: CodexItem | null } | null;

const KNOWN_KINDS: ReadonlySet<string> = new Set(["character", "world", "location", "foreshadow"]);
const LORE_GROUPS: ReadonlySet<string> = new Set(["locations", "world", "items"]);

/** 页面还没挂载时命令面板先派发的打开请求，先暂存一份。 */
let queuedCard: PendingCodexCard | null = null;

export function stashPendingCodexCard(pending: PendingCodexCard): void {
  queuedCard = pending;
}

function pullQueuedCard(): PendingCodexCard | null {
  const saved = queuedCard;
  queuedCard = null;
  return saved;
}

function flattenFields(values: Array<string | string[] | undefined | null>): string {
  const parts: string[] = [];
  for (const value of values) {
    if (Array.isArray(value)) parts.push(value.join(" "));
    else if (value) parts.push(value);
  }
  return parts.join(" ").toLowerCase();
}

function searchText(item: CodexItem): string {
  switch (item.kind) {
    case "character": {
      const c = item.data;
      return flattenFields([c.name, c.identity, c.personality, c.goals, c.currentState, c.aliases, c.tags]);
    }
    case "location": {
      const p = item.data;
      return flattenFields([p.name, p.summary, p.sensory, p.layout, p.occupants, p.rules, p.aliases, p.tags]);
    }
    case "world": {
      const w = item.data;
      return flattenFields([w.title, w.summary, w.content, w.tags]);
    }
    default: {
      const f = item.data;
      return flattenFields([f.title, f.description, f.notes]);
    }
  }
}

function matchesNeedle(item: CodexItem, needle: string): boolean {
  if (needle.length === 0) return true;
  return searchText(item).includes(needle);
}

function labelOf(item: CodexItem): string {
  return item.kind === "character" || item.kind === "location" ? item.data.name : item.data.title;
}

function blurbOf(item: CodexItem): string {
  switch (item.kind) {
    case "character":
      return item.data.identity;
    case "foreshadow":
      return item.data.description;
    default:
      return item.data.summary;
  }
}

function importanceOf(item: CodexItem): "high" | "medium" | "low" | null {
  if (item.kind === "world") {
    const w = item.data;
    return w.category === "item" || w.importance !== "medium" ? w.importance : null;
  }
  if (item.kind === "location" && item.data.importance !== "medium") {
    return item.data.importance;
  }
  return null;
}

const IMPORTANCE_CLASS: Record<"high" | "medium" | "low", string> = {
  high: "bg-accent/10 text-accent",
  low: "bg-surface-2 text-ink-4",
  medium: "bg-jade/10 text-jade",
};

function parentIdOf(item: CodexItem): string | null {
  return "parentId" in item.data ? item.data.parentId : null;
}

function toggleId(prev: Set<string>, id: string): Set<string> {
  const next = new Set(prev);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function CodexGroupHeader({
  icon,
  title,
  count,
  collapsed,
  locked,
  onToggle,
  treeActions,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
  collapsed: boolean;
  locked: boolean;
  onToggle: () => void;
  treeActions: React.ReactNode;
}) {
  const tr = useT();
  return (
    <div className="text-ink-3 mb-1.5 flex items-center gap-1.5 px-2 text-[11px] font-semibold tracking-wide">
      <button
        type="button"
        disabled={locked}
        aria-expanded={!collapsed}
        aria-label={collapsed ? tr("展开{title}", { title }) : tr("收起{title}", { title })}
        onClick={onToggle}
        className="focus-visible:outline-accent hover:text-ink flex min-w-0 flex-1 items-center gap-1.5 rounded text-left"
      >
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", !collapsed && "rotate-90")} />
        {icon}
        <span>{title}</span>
        <span className="tabular-nums">{count}</span>
      </button>
      {treeActions}
    </div>
  );
}

/**
 * 左栏「设定」：角色 / 世界观 / 伏笔 的分组速查。
 * 点击条目直接打开编辑器，写作时不用先离开章节。
 */
export function CodexPanel({ novelId }: CodexPanelProps) {
  const tr = useT();
  const toastApi = useToast();
  const notify = toastApi.toast;

  const orderResource = useApi<CodexOrder>(`/api/codex-order?novelId=${encodeURIComponent(novelId)}`);
  const charactersRes = useApi<unknown>(`/api/characters?novelId=${encodeURIComponent(novelId)}`);
  const locationsRes = useApi<unknown>(`/api/locations?novelId=${encodeURIComponent(novelId)}`);
  const worldRes = useApi<unknown>(`/api/world?novelId=${encodeURIComponent(novelId)}`);
  const foreshadowsRes = useApi<unknown>(`/api/foreshadows?novelId=${encodeURIComponent(novelId)}`);
  const chaptersRes = useApi<unknown>(`/api/chapters?view=summary&novelId=${encodeURIComponent(novelId)}`);
  const volumesRes = useApi<unknown>(`/api/volumes?novelId=${encodeURIComponent(novelId)}`);

  const characters = React.useMemo(() => toItems<Character>(charactersRes.data), [charactersRes.data]);
  const locations = React.useMemo(() => toItems<Location>(locationsRes.data), [locationsRes.data]);
  const world = React.useMemo(() => toItems<WorldSetting>(worldRes.data), [worldRes.data]);
  const foreshadows = React.useMemo(() => toItems<Foreshadow>(foreshadowsRes.data), [foreshadowsRes.data]);

  /** 编辑器需要全书章号的章节列表（chapter.orderIndex 只在卷内唯一） */
  const bookChapters = React.useMemo(() => {
    const rows = toItems<Chapter>(chaptersRes.data);
    const volumes = toItems<Volume>(volumesRes.data);
    return reindexChaptersByVolume(sortChaptersByVolume(rows, volumes), volumes);
  }, [chaptersRes.data, volumesRes.data]);

  const [query, setQuery] = React.useState("");
  const [scope, setScope] = React.useState("all");
  const [collapsedIds, setCollapsedIds] = React.useState<Set<string>>(() => new Set());
  const [foldedGroups, setFoldedGroups] = React.useState<Set<string>>(() => new Set());
  const [compose, setCompose] = React.useState<Compose>(null);
  const waitingRef = React.useRef<PendingCodexCard | null>(null);

  const dragRef = React.useRef<{ group: CodexGroup; id: string; parent: string | null } | null>(null);
  const savingRef = React.useRef(false);
  const [dropTarget, setDropTarget] = React.useState<{ id: string; after: boolean } | null>(null);

  const refreshLists = React.useCallback(() => {
    void charactersRes.refresh();
    void locationsRes.refresh();
    void worldRes.refresh();
    void foreshadowsRes.refresh();
  }, [charactersRes.refresh, locationsRes.refresh, worldRes.refresh, foreshadowsRes.refresh]);

  useDataChanged(() => {
    void charactersRes.refresh();
    void locationsRes.refresh();
    void worldRes.refresh();
    void foreshadowsRes.refresh();
  });

  const reorder = async (group: CodexGroup, id: string, anchor: string, after: boolean) => {
    if (savingRef.current || id === anchor) return;
    savingRef.current = true;
    try {
      const savedOrder = await apiPost<CodexOrder>("/api/codex-order", { novelId, group, id, anchor, after });
      orderResource.setData(savedOrder);
    } catch (error) {
      notify({
        title: tr("资料排序未保存"),
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
    } finally {
      savingRef.current = false;
    }
  };

  const needle = query.trim().toLowerCase();
  const buckets = React.useMemo(() => {
    const entriesOf = <T,>(list: T[], kind: EntryKind) =>
      list.map((data) => ({ kind, data }) as unknown as CodexItem);
    const keep = (items: CodexItem[]) => items.filter((item) => matchesNeedle(item, needle));
    return {
      characters: keep(entriesOf(characters, "character")),
      locations: keep(entriesOf(locations, "location")),
      world: keep(entriesOf(world.filter((w) => w.category !== "item"), "world")),
      items: keep(entriesOf(world.filter((w) => w.category === "item"), "world")),
      foreshadows: keep(entriesOf(foreshadows, "foreshadow")),
    };
  }, [characters, locations, world, foreshadows, needle]);

  const pendingData = charactersRes.loading || locationsRes.loading || worldRes.loading || foreshadowsRes.loading;
  const settledRef = React.useRef(!pendingData);
  settledRef.current = !pendingData;

  const itemTotal = world.filter((w) => w.category === "item").length;
  const grandTotal = characters.length + locations.length + world.length + foreshadows.length;
  const loreTotal = locations.length + world.length;
  const visibleGroup = (key: string) => scope === "all" || scope === key || (scope === "lore" && LORE_GROUPS.has(key));
  const matchedCount =
    (visibleGroup("characters") ? buckets.characters.length : 0) +
    (visibleGroup("locations") ? buckets.locations.length : 0) +
    (visibleGroup("world") ? buckets.world.length : 0) +
    (visibleGroup("items") ? buckets.items.length : 0) +
    (visibleGroup("foreshadows") ? buckets.foreshadows.length : 0);

  const kinds: Array<{ key: CodexGroup; title: string; icon: React.ReactNode; entries: CodexItem[]; count: number }> = [
    { key: "characters", title: tr("角色"), icon: <User className="size-3.5" />, entries: buckets.characters, count: characters.length },
    { key: "locations", title: tr("地点"), icon: <MapPinned className="size-3.5" />, entries: buckets.locations, count: locations.length },
    { key: "world", title: tr("世界观"), icon: <MapPin className="size-3.5" />, entries: buckets.world, count: world.length - itemTotal },
    { key: "items", title: tr("物品"), icon: <Package className="size-3.5" />, entries: buckets.items, count: itemTotal },
    { key: "foreshadows", title: tr("伏笔"), icon: <ScrollText className="size-3.5" />, entries: buckets.foreshadows, count: foreshadows.length },
  ];

  const filterTabs = [
    { id: "all", text: tr("全部"), number: grandTotal },
    { id: "characters", text: tr("角色"), number: characters.length },
    { id: "lore", text: tr("设定"), number: loreTotal },
    { id: "foreshadows", text: tr("伏笔"), number: foreshadows.length },
  ];

  const lookup = React.useMemo(() => {
    const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((item) => [item.id, item]));
    return {
      character: byId(characters),
      location: byId(locations),
      world: byId(world),
      foreshadow: byId(foreshadows),
    };
  }, [characters, locations, world, foreshadows]);

  const locate = React.useCallback(
    (kind: string | undefined, id: string): CodexItem | null => {
      if (kind === "character") {
        const hit = lookup.character.get(id);
        return hit ? { kind: "character", data: hit } : null;
      }
      if (kind === "location") {
        const hit = lookup.location.get(id);
        return hit ? { kind: "location", data: hit } : null;
      }
      if (kind === "world") {
        const hit = lookup.world.get(id);
        return hit ? { kind: "world", data: hit } : null;
      }
      if (kind === "foreshadow") {
        const hit = lookup.foreshadow.get(id);
        return hit ? { kind: "foreshadow", data: hit } : null;
      }
      return null;
    },
    [lookup],
  );

  const focusCard = React.useCallback(
    (kind: string | undefined, id: string | undefined): boolean => {
      if (!id) return false;
      const record = locate(kind, id);
      if (!record) return false;
      setCompose({ kind: record.kind, record });
      return true;
    },
    [locate],
  );

  const startCreate = (kind: EntryKind) => setCompose({ kind, record: null });
  const dismissEditor = () => setCompose(null);
  const afterSaved = (kind: EntryKind, data: CodexItem["data"]) => {
    refreshLists();
    setCompose({ kind, record: { kind, data } as CodexItem });
  };
  const afterDeleted = () => {
    refreshLists();
    setCompose(null);
  };

  React.useEffect(() => {
    const queued = pullQueuedCard();
    if (!queued || queued.novelId !== novelId) return;
    waitingRef.current = queued;
    if (focusCard(queued.kind, queued.id)) waitingRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    const onOpenRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: string; id?: string }>).detail;
      pullQueuedCard();
      if (!detail?.id || !detail.kind || !KNOWN_KINDS.has(detail.kind)) return;
      if (focusCard(detail.kind, detail.id)) {
        waitingRef.current = null;
        return;
      }
      waitingRef.current = settledRef.current
        ? null
        : { novelId, kind: detail.kind as EntryKind, id: detail.id };
    };
    window.addEventListener("yanfield:open-card", onOpenRequest);
    return () => window.removeEventListener("yanfield:open-card", onOpenRequest);
  }, [novelId, focusCard]);

  React.useEffect(() => {
    const waiting = waitingRef.current;
    if (!waiting) return;
    if (focusCard(waiting.kind, waiting.id)) {
      waitingRef.current = null;
      return;
    }
    if (settledRef.current) waitingRef.current = null;
  }, [focusCard, charactersRes.loading, locationsRes.loading, worldRes.loading, foreshadowsRes.loading]);

  const displayNameFor = (record: CodexItem) => labelOf(record);
  const hasAnything = grandTotal > 0;

  return (
    <div className="w-full min-w-0 h-full min-h-0 flex-col flex">
      <div className="border-b border-line px-2.5 py-2 shrink-0 space-y-2">
        <div className="items-center gap-1.5 flex">
          <div className="min-w-0 flex-1">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tr("搜索设定")}
              aria-label={tr("搜索设定")}
              prefix={<Search className="size-3.5" aria-hidden />}
              className="h-8 text-[12px]"
            />
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 shrink-0 px-2 text-[12px]"
            onClick={() => openReferenceWindow({ id: "codex:all", kind: "codex", novelId, title: tr("资料包") })}
          >
            {tr("撕离")}
          </Button>
          <Dropdown
            trigger={
              <Button variant="secondary" size="sm" className="h-8 shrink-0 gap-1 px-2 text-[12px]">
                <Plus className="size-3.5" aria-hidden />
                {tr("新建")}
              </Button>
            }
            items={[
              { label: tr("角色"), icon: <User className="size-3.5" />, onSelect: () => startCreate("character") },
              { label: tr("地点"), icon: <MapPinned className="size-3.5" />, onSelect: () => startCreate("location") },
              { label: tr("设定"), icon: <MapPin className="size-3.5" />, onSelect: () => startCreate("world") },
              { label: tr("伏笔"), icon: <ScrollText className="size-3.5" />, onSelect: () => startCreate("foreshadow") },
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-1 rounded-md bg-surface-2 p-1" role="group" aria-label={tr("资料分类")}>
          {filterTabs.map((tab) => {
            const selected = scope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setScope(tab.id)}
                className={cn(
                  "flex flex-[1_0_auto] items-center justify-center gap-1 whitespace-nowrap rounded px-1 py-1.5 text-[11px] transition-colors",
                  selected ? "bg-surface text-ink shadow-sm" : "text-ink-3 hover:text-ink",
                )}
              >
                {tab.text}
                <span className="text-[10px] tabular-nums text-ink-4">{tab.number}</span>
              </button>
            );
          })}
        </div>
        {needle ? (
          <p className="px-1 text-[11px] tabular-nums text-ink-3">
            {tr("{matched} / {total} 条", { matched: matchedCount, total: grandTotal })}
          </p>
        ) : null}
      </div>

      <div key={scope} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {pendingData && !hasAnything ? (
          <div className="space-y-1.5 px-1 py-1">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-11 w-full" />
            ))}
          </div>
        ) : !hasAnything ? (
          <div className="px-2 py-6">
            <EmptyState
              icon={<ScrollText className="size-5" />}
              title={tr("还没有设定")}
              description={tr("点右上角「新建」选类型，打开一张卡。整段材料可以用「交给助手」交给右侧输入框。")}
            />
          </div>
        ) : matchedCount === 0 ? (
          <p className="px-2 py-6 text-center text-[12px] text-ink-3">
            {query.trim()
              ? tr("没有匹配“{query}”的资料", { query: query.trim() })
              : tr("此分类还没有资料")}
          </p>
        ) : (
          <div className="space-y-3">
            {kinds
              .filter((group) => visibleGroup(group.key))
              .map((group) => {
                if (group.entries.length === 0) return null;
                const ordered = orderCodexEntries(
                  group.entries,
                  orderResource.data?.[group.key] ?? [],
                  (entry) => entry.data.id,
                );
                const idIndex = new Map(ordered.map((entry) => [entry.data.id, entry]));
                const parentOf = (entry: CodexItem) => {
                  const parent = parentIdOf(entry);
                  return parent && idIndex.has(parent) ? parent : null;
                };
                const siblingBuckets = new Map<string | null, CodexItem[]>();
                for (const entry of ordered) {
                  const parent = parentOf(entry);
                  const list = siblingBuckets.get(parent) ?? [];
                  list.push(entry);
                  siblingBuckets.set(parent, list);
                }
                const nested = (group.key === "world" || group.key === "items" || group.key === "locations") && !needle;
                const treeSettings = nested
                  ? ordered.flatMap((entry) =>
                      entry.kind === "world" || entry.kind === "location" ? [entry.data] : [],
                    )
                  : [];
                const parents = new Set(
                  treeSettings.map((setting) => setting.parentId).filter((id): id is string => Boolean(id)),
                );
                const isFolded = !needle && foldedGroups.has(group.key);
                const rows: Array<{ entry: CodexItem; depth: number }> = nested
                  ? worldRows(treeSettings, collapsedIds).map(({ setting, depth }) => ({
                      entry: idIndex.get(setting.id)!,
                      depth,
                    }))
                  : ordered.map((entry) => ({ entry, depth: 0 }));

                return (
                  <section key={group.key} aria-label={group.title}>
                    <CodexGroupHeader
                      icon={group.icon}
                      title={group.title}
                      count={group.entries.length}
                      collapsed={isFolded}
                      locked={Boolean(needle)}
                      onToggle={() => setFoldedGroups((prev) => toggleId(prev, group.key))}
                      treeActions={
                        nested && !isFolded && parents.size > 0 ? (
                          <span className="ml-auto flex gap-2 font-normal tracking-normal">
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedIds((prev) => {
                                  const next = new Set(prev);
                                  parents.forEach((id) => next.delete(id));
                                  return next;
                                })
                              }
                              className="hover:text-accent"
                            >
                              {tr("全部展开")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setCollapsedIds((prev) => new Set([...prev, ...parents]))}
                              className="hover:text-accent"
                            >
                              {tr("全部收起")}
                            </button>
                          </span>
                        ) : null
                      }
                    />
                    {isFolded ? null : (
                      <div className={nested ? "pl-3" : undefined}>
                        {rows.map(({ entry, depth }) => {
                          const id = entry.data.id;
                          const title = displayNameFor(entry);
                          const parent = parentOf(entry);
                          const siblings = siblingBuckets.get(parent) ?? [];
                          const branch =
                            (entry.kind === "world" || entry.kind === "location") && parents.has(entry.data.id);
                          const folded = collapsedIds.has(id);
                          const sortable = !needle && siblings.length > 1;
                          const acceptsDrop = () =>
                            sortable &&
                            dragRef.current?.group === group.key &&
                            dragRef.current.parent === parent &&
                            dragRef.current.id !== id;
                          const importance = importanceOf(entry);
                          const blurb = blurbOf(entry);
                          const dropClass =
                            dropTarget?.id === id
                              ? dropTarget.after
                                ? "after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-accent"
                                : "before:absolute before:inset-x-0 before:top-0 before:border-t-2 before:border-accent"
                              : null;

                          return (
                            <div
                              key={`${entry.kind}:${id}`}
                              className={cn(
                                "group/card relative flex min-w-0 items-start",
                                dropClass,
                              )}
                              onDragOver={(event) => {
                                if (!acceptsDrop()) return;
                                event.preventDefault();
                                event.dataTransfer.dropEffect = "move";
                                const box = event.currentTarget.getBoundingClientRect();
                                const after = event.clientY > box.top + box.height / 2;
                                setDropTarget((current) =>
                                  current?.id === id && current.after === after ? current : { id, after },
                                );
                              }}
                              onDrop={(event) => {
                                if (!acceptsDrop() || !dragRef.current) return;
                                event.preventDefault();
                                const box = event.currentTarget.getBoundingClientRect();
                                void reorder(
                                  group.key,
                                  dragRef.current.id,
                                  id,
                                  event.clientY > box.top + box.height / 2,
                                );
                                dragRef.current = null;
                                setDropTarget(null);
                              }}
                              onDragLeave={(event) => {
                                if (
                                  !(event.relatedTarget instanceof Node) ||
                                  !event.currentTarget.contains(event.relatedTarget)
                                ) {
                                  setDropTarget((current) => (current?.id === id ? null : current));
                                }
                              }}
                              style={{ marginInlineStart: Math.min(depth, 6) * 10 }}
                            >
                              {branch ? (
                                <button
                                  type="button"
                                  aria-label={folded ? tr("展开{title}", { title }) : tr("收起{title}", { title })}
                                  aria-expanded={!folded}
                                  className="mt-1 flex size-5 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink focus-visible:outline-accent"
                                  onClick={() => setCollapsedIds((prev) => toggleId(prev, id))}
                                >
                                  <ChevronRight
                                    className={cn("size-3.5 transition-transform", !folded && "rotate-90")}
                                  />
                                </button>
                              ) : (
                                <span className="w-5 shrink-0" />
                              )}
                              <button
                                type="button"
                                onClick={() => setCompose({ kind: entry.kind, record: entry })}
                                className="block w-full min-w-0 rounded px-2 py-1.5 text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <span className="shrink-0 text-ink-3">
                                    {branch ? (
                                      folded ? (
                                        <Folder className="size-3.5" />
                                      ) : (
                                        <FolderOpen className="size-3.5" />
                                      )
                                    ) : (
                                      group.icon
                                    )}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                    {title}
                                  </span>
                                  {importance ? (
                                    <span
                                      title={tr("重要程度：{level}", { level: tr(WORLD_IMPORTANCE_LABEL[importance]) })}
                                      className={cn(
                                        "shrink-0 rounded px-1 text-[10px] leading-4",
                                        IMPORTANCE_CLASS[importance],
                                      )}
                                    >
                                      {tr("重要 · {level}", { level: tr(WORLD_IMPORTANCE_LABEL[importance]) })}
                                    </span>
                                  ) : null}
                                </span>
                                {blurb ? (
                                  <span className="mt-0.5 block truncate pl-[22px] text-[11px] leading-5 text-ink-3">
                                    {blurb}
                                  </span>
                                ) : null}
                              </button>
                              {sortable ? (
                                <button
                                  type="button"
                                  draggable
                                  aria-label={tr("调整“{title}”的顺序", { title })}
                                  title={tr("拖动排序，也可按上或下方向键")}
                                  className="mt-1 flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-ink-3 opacity-50 hover:bg-surface-2 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-accent active:cursor-grabbing"
                                  onDragStart={(event) => {
                                    dragRef.current = { group: group.key, id, parent };
                                    event.dataTransfer.effectAllowed = "move";
                                    event.dataTransfer.setData("text/plain", title);
                                  }}
                                  onDragEnd={() => {
                                    dragRef.current = null;
                                    setDropTarget(null);
                                  }}
                                  onKeyDown={(event) => {
                                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                                    event.preventDefault();
                                    const down = event.key === "ArrowDown";
                                    const position = siblings.findIndex((item) => item.data.id === id);
                                    const anchor = siblings[position + (down ? 1 : -1)];
                                    if (anchor) void reorder(group.key, id, anchor.data.id, down);
                                  }}
                                >
                                  <GripVertical className="size-3.5" aria-hidden />
                                </button>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
          </div>
        )}
      </div>

      <CharacterEditor
        open={compose?.kind === "character"}
        novelId={novelId}
        character={compose?.record?.kind === "character" ? compose.record.data : null}
        characters={characters}
        chapters={bookChapters}
        onClose={dismissEditor}
        onSaved={(saved) => afterSaved("character", saved)}
        onDeleted={afterDeleted}
        presentation="float"
      />
      <WorldEditor
        open={compose?.kind === "world"}
        novelId={novelId}
        setting={compose?.record?.kind === "world" ? compose.record.data : null}
        settings={world}
        chapters={bookChapters}
        onClose={dismissEditor}
        onSaved={(saved) => afterSaved("world", saved)}
        onDeleted={afterDeleted}
        presentation="float"
        defaultCategory="rule"
      />
      <LocationEditor
        open={compose?.kind === "location"}
        novelId={novelId}
        place={compose?.record?.kind === "location" ? compose.record.data : null}
        places={locations}
        chapters={bookChapters}
        onClose={dismissEditor}
        onSaved={(saved) => afterSaved("location", saved)}
        onDeleted={afterDeleted}
        presentation="float"
      />
      <ForeshadowEditor
        open={compose?.kind === "foreshadow"}
        novelId={novelId}
        foreshadow={compose?.record?.kind === "foreshadow" ? compose.record.data : null}
        chapters={bookChapters}
        onClose={dismissEditor}
        onSaved={(saved) => afterSaved("foreshadow", saved)}
        onDeleted={afterDeleted}
        presentation="float"
      />
    </div>
  );
}
