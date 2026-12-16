"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { Button, useToast } from "@/components/ui/kit";
import { codexParentId, orderedCodexItems, setCodexPicked, type CodexItem } from "@/lib/ai/codex";
import { apiGet, apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import { cn } from "@/lib/ui/cn";
import { useT, type Translate } from "@/lib/i18n";
import { CHARACTER_ROLE_LABEL, FORESHADOW_STATUS_LABEL, LOCATION_KIND_LABEL, WORLD_CATEGORY_LABEL, type Character, type Foreshadow, type Location, type WorldSetting } from "@/lib/types";

const ENDPOINT_OF: Record<CodexItem["kind"], string> = {
  character: "/api/characters", location: "/api/locations", foreshadow: "/api/foreshadows", world: "/api/world",
};

interface SaveOutcome { id: string; droppedParent: string | null; }

interface ParentResolution { parentId: string | null | undefined; droppedParent: string | null; }

function resolveParent(entry: CodexItem, table: ReadonlyMap<string, string>, remoteIds: ReadonlySet<string>): ParentResolution {
  let candidate: string | null | undefined;
  try {
    candidate = codexParentId(entry, table);
  } catch {
    candidate = undefined;
  }
  if (!entry.parentRef) return { parentId: candidate, droppedParent: null };
  if (candidate === null || candidate === undefined) {
    return { parentId: entry.op === "create" ? null : undefined, droppedParent: entry.parentRef };
  }
  if (entry.op === "update" && entry.id && candidate === entry.id) {
    return { parentId: undefined, droppedParent: entry.parentRef };
  }
  const known = new Set(table.values()).has(candidate) || remoteIds.has(candidate);
  if (known) return { parentId: candidate, droppedParent: null };
  return { parentId: entry.op === "create" ? null : undefined, droppedParent: entry.parentRef };
}

function payloadPairs(entry: CodexItem, parent: ParentResolution): Array<[string, unknown]> {
  const pairs: Array<[string, unknown]> = [];
  if (entry.kind === "character") {
    pairs.push(["name", entry.title.trim()]);
    if (entry.role) pairs.push(["role", entry.role]);
    else if (entry.op === "create") pairs.push(["role", "supporting"]);
    if (entry.identity || entry.summary) pairs.push(["identity", entry.identity || entry.summary]);
    if (entry.personality) pairs.push(["personality", entry.personality]);
    return pairs;
  }
  if (entry.kind === "location") {
    pairs.push(["name", entry.title.trim()]);
    if (entry.placeKind) pairs.push(["kind", entry.placeKind]);
    else if (entry.op === "create") pairs.push(["kind", "other"]);
    if (entry.summary) pairs.push(["summary", entry.summary]);
    if (entry.content) pairs.push(["sensory", entry.content]);
    if (parent.parentId !== undefined) pairs.push(["parentId", parent.parentId]);
    return pairs;
  }
  if (entry.kind === "foreshadow") {
    pairs.push(["title", entry.title.trim()]);
    if (entry.status) pairs.push(["status", entry.status]);
    else if (entry.op === "create") pairs.push(["status", "planted"]);
    if (entry.description || entry.content) pairs.push(["description", entry.description || entry.content]);
    if (entry.notes || entry.summary) pairs.push(["notes", entry.notes || entry.summary]);
    return pairs;
  }
  pairs.push(["title", entry.title.trim()]);
  if (entry.category) pairs.push(["category", entry.category]);
  else if (entry.op === "create") pairs.push(["category", "custom"]);
  if (entry.summary) pairs.push(["summary", entry.summary]);
  if (entry.content) pairs.push(["content", entry.content]);
  if (parent.parentId !== undefined) pairs.push(["parentId", parent.parentId]);
  return pairs;
}

async function persistEntry(novelId: string, entry: CodexItem, table: ReadonlyMap<string, string>, remoteIds: ReadonlySet<string>): Promise<SaveOutcome> {
  const needsParent = entry.kind === "location" || entry.kind === "world";
  const parent: ParentResolution = needsParent
    ? resolveParent(entry, table, remoteIds)
    : { parentId: undefined, droppedParent: null };
  const payload = Object.fromEntries(payloadPairs(entry, parent));
  const base = ENDPOINT_OF[entry.kind];
  const targetId = entry.op === "update" && entry.id ? entry.id : null;
  const saved = targetId
    ? await apiPatch<{ id: string }>(`${base}/${targetId}`, payload)
    : await apiPost<{ id: string }>(base, { novelId, ...payload });
  return { id: saved.id, droppedParent: parent.droppedParent };
}

async function loadRemoteIds(novelId: string, kind: "world" | "location"): Promise<Set<string>> {
  const path = kind === "world" ? "/api/world" : "/api/locations";
  const payload = await apiGet<{ items?: Array<WorldSetting | Location> }>(`${path}?novelId=${encodeURIComponent(novelId)}`);
  return new Set((payload?.items ?? []).map((row) => row.id));
}

function kindLine(entry: CodexItem, tr: Translate): string {
  if (entry.kind === "character") {
    return entry.role ? tr("角色 · {role}", { role: tr(CHARACTER_ROLE_LABEL[entry.role]) }) : tr("角色");
  }
  if (entry.kind === "location") {
    return entry.placeKind ? tr("地点 · {kind}", { kind: tr(LOCATION_KIND_LABEL[entry.placeKind]) }) : tr("地点");
  }
  if (entry.kind === "foreshadow") {
    return entry.status ? tr("伏笔 · {status}", { status: tr(FORESHADOW_STATUS_LABEL[entry.status]) }) : tr("伏笔");
  }
  return entry.category ? tr(WORLD_CATEGORY_LABEL[entry.category]) : tr("设定");
}

function ProposalRow({ entry, disabled, onPick }: { entry: CodexItem; disabled: boolean; onPick: (picked: boolean) => void }) {
  const tr = useT();
  const changeNote = entry.op === "update" ? tr(" · 修改已有") : tr(" · 新建");
  const suffix = entry.relation ? ` · ${entry.relation}` : "";
  return (
    <label className='py-0.5 px-1 gap-2 items-start flex'>
      <input type="checkbox" className='mt-1' checked={entry.picked} disabled={disabled} onChange={(event) => onPick(event.target.checked)} />
      <span className='min-w-0'>
        <span className='font-medium text-[13px] block text-ink'>{entry.title}</span>
        <span className='text-[11px] block text-ink-3'>{kindLine(entry, tr)}{changeNote}{suffix}</span>
      </span>
    </label>
  );
}

function ProposalNode({ entry, entries, depth, disabled, onPick }: {
  entry: CodexItem; entries: CodexItem[]; depth: number; disabled: boolean; onPick: (ref: string, picked: boolean) => void;
}) {
  const kids = entries.filter((candidate) => candidate.parentRef === entry.ref);
  return (
    <li>
      <div style={{ paddingLeft: depth * 14 }}>
        <ProposalRow entry={entry} disabled={disabled} onPick={(picked) => onPick(entry.ref, picked)} />
      </div>
      {kids.length > 0 ? (
        <ul className='space-y-1 mt-1'>
          {kids.map((child) => (
            <ProposalNode key={child.ref} entry={child} entries={entries} depth={depth + 1} disabled={disabled} onPick={onPick} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function CodexProposal({ novelId, items: initialItems, applied, superseded = false, onChange, onApplied }: {
  novelId: string; items: CodexItem[]; applied: boolean; superseded?: boolean;
  onChange: (items: CodexItem[]) => void; onApplied: () => void;
}) {
  const tr = useT();
  const toaster = useToast();
  const [saving, setSaving] = React.useState(false);
  const [interrupted, setInterrupted] = React.useState(false);
  const doneStore = React.useRef<Map<string, string>>(new Map());
  const [orphanTitles, setOrphanTitles] = React.useState<string[]>([]);

  const entryList = initialItems;
  const worldEntries = entryList.filter((entry) => entry.kind === "world");
  const worldRefSet = new Set(worldEntries.map((entry) => entry.ref));
  const worldTop = worldEntries.filter((entry) => !entry.parentRef || !worldRefSet.has(entry.parentRef));
  const placeEntries = entryList.filter((entry) => entry.kind === "location");
  const placeRefSet = new Set(placeEntries.map((entry) => entry.ref));
  const placeTop = placeEntries.filter((entry) => !entry.parentRef || !placeRefSet.has(entry.parentRef));
  const people = entryList.filter((entry) => entry.kind === "character");
  const clues = entryList.filter((entry) => entry.kind === "foreshadow");
  const tickedCount = entryList.filter((entry) => entry.picked).length;
  const readOnly = applied || superseded;
  const orderedPicks = orderedCodexItems(entryList);
  const completedMap = doneStore.current;
  const leftCount = orderedPicks.filter((entry) => !completedMap.has(entry.ref)).length;
  const completedCount = orderedPicks.length - leftCount;
  const canRetry = leftCount > 0 && (completedCount > 0 || interrupted);

  const rememberOrphans = (titles: string[]) => {
    if (titles.length === 0) return;
    setOrphanTitles((previous) => Array.from(new Set([...previous, ...titles])));
  };

  const commit = async () => {
    if (saving || readOnly) return;
    const planned = orderedCodexItems(entryList);
    const queue = planned.filter((entry) => !doneStore.current.has(entry.ref));
    if (queue.length === 0) return;
    setSaving(true);
    const idTable = new Map<string, string>();
    for (const entry of entryList) {
      if (entry.op === "update" && entry.id) idTable.set(entry.ref, entry.id);
    }
    for (const [ref, id] of doneStore.current) idTable.set(ref, id);
    const orphans: string[] = [];
    let completedNow = 0;
    try {
      const worldIds = queue.some((entry) => entry.kind === "world" && entry.parentRef)
        ? await loadRemoteIds(novelId, "world")
        : new Set<string>();
      const placeIds = queue.some((entry) => entry.kind === "location" && entry.parentRef)
        ? await loadRemoteIds(novelId, "location")
        : new Set<string>();
      for (const entry of queue) {
        const remoteIds = entry.kind === "location" ? placeIds : worldIds;
        const saved = await persistEntry(novelId, entry, idTable, remoteIds);
        doneStore.current.set(entry.ref, saved.id);
        idTable.set(entry.ref, saved.id);
        if (saved.droppedParent) orphans.push(entry.title.trim() || entry.ref);
        completedNow += 1;
      }
    } catch (failure) {
      setInterrupted(true);
      rememberOrphans(orphans);
      const pending = queue.length - completedNow;
      toaster.toast({
        title: completedNow > 0
          ? tr("已写入 {done} 张，还有 {remaining} 张待重试", { done: completedNow, remaining: pending })
          : tr("写入中断"),
        description: tr("{reason}。重试只补写剩余 {remaining} 张，已成功的不重复创建。", {
          reason: failure instanceof Error ? failure.message : tr("请再试一次"), remaining: pending,
        }),
        tone: "error",
      });
      return;
    } finally {
      setSaving(false);
    }
    setInterrupted(false);
    rememberOrphans(orphans);
    notifyDataChanged();
    onApplied();
    toaster.toast({
      title: tr("已写入 {count} 张卡", { count: planned.length }),
      description: orphans.length > 0
        ? tr("{count} 张卡的父级无法确认：新建卡已按无父级写入、已有卡保留原父级（{titles}）", {
            count: orphans.length, titles: orphans.join(tr("、")),
          })
        : undefined,
      tone: "success",
    });
  };

  const paintNode = (entry: CodexItem, depth: number, pool: CodexItem[]) => (
    <ProposalNode key={entry.ref} entry={entry} entries={pool} depth={depth} disabled={readOnly} onPick={(ref, picked) => onChange(setCodexPicked(entryList, ref, picked))} />
  );
  const pickRow = (entry: CodexItem) => (
    <ProposalRow key={entry.ref} entry={entry} disabled={readOnly} onPick={(picked) => onChange(setCodexPicked(entryList, entry.ref, picked))} />
  );

  return (
    <div className={cn('py-2 px-2 border-line border rounded-md mt-2 bg-paper', superseded && "opacity-60")}>
      <ul className='space-y-1'>{worldTop.map((entry) => paintNode(entry, 0, worldEntries))}</ul>
      {placeTop.length > 0 ? <ul className='space-y-1 mt-2'>{placeTop.map((entry) => paintNode(entry, 0, placeEntries))}</ul> : null}
      {people.length > 0 ? <ul className='space-y-1 mt-2'>{people.map((entry) => <li key={entry.ref}>{pickRow(entry)}</li>)}</ul> : null}
      {clues.length > 0 ? <ul className='space-y-1 mt-2'>{clues.map((entry) => <li key={entry.ref}>{pickRow(entry)}</li>)}</ul> : null}
      {applied ? <p className='text-[12px] mt-2 text-jade'>{tr("已写入")}</p> : null}
      {superseded ? <p className='text-[12px] mt-2 text-ink-4'>{tr("已被下一条清单替换")}</p> : null}
      {orphanTitles.length > 0 ? (
        <p className='text-[12px] mt-2 text-gold'>
          {tr("父级无法确认，新建卡已按无父级写入、已有卡保留原父级：{titles}", { titles: orphanTitles.join(tr("、")) })}
        </p>
      ) : null}
      {canRetry && !applied ? (
        <p className='text-[12px] mt-2 text-ink-3'>
          {tr("已写入 {written} 张，剩余 {remaining} 张待重试（已成功的不重复写入）", { written: completedCount, remaining: leftCount })}
        </p>
      ) : null}
      {!applied ? (
        <Button className='mt-2' size="sm" variant="primary" icon={<Check className='size-3.5' />} loading={saving}
          disabled={tickedCount === 0 || readOnly} onClick={() => void commit()}>
          {canRetry ? tr("重试剩余 {remaining} 张", { remaining: leftCount }) : tr("写入选中的")}
        </Button>
      ) : null}
    </div>
  );
}
