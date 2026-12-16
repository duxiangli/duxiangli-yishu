"use client";

import { useMemo, useEffect, useRef, useState, type DragEvent, type PointerEvent } from "react";
import { ArrowUp, ArrowDown, GripVertical, Layers, MoreHorizontal, Pencil, Trash2, Plus, Sparkles } from "lucide-react";
import { Dropdown, Badge, Button, Dialog, Input, ConfirmDialog, IconButton, EmptyState, useToast } from "@/components/ui/kit";
import { apiPatch, apiPost, apiDelete, useApi, notifyDataChanged } from "@/lib/client/api";
import { sameListOrderIndex } from "@/lib/editor/reorder";
import { useT, type Translate } from "@/lib/i18n";
import type { Volume, VolumeOutline } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { AiAssistSheet } from "./ai-assist";
import { AiTextField, PanelCard, SaveBar, PanelSkeleton, InlineError, StringListEditor, unwrapEntity } from "./form-kit";

export interface VolumePanelProps {
  novelId: string;
  volumes: Volume[];
  chapters: { id: string; volumeId: string | null }[];
  selectedVolumeId: string | null;
  onSelectVolume: (volumeId: string) => void;
  onVolumesChanged: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  loading?: boolean;
}

interface OutlineDraft { summary: string; arcGoal: string; keyEvents: string[]; foreshadowPlan: string[]; }

interface OutlinePaneProps {
  novelId: string; volume: Volume; chapterCount: number;
  onSaved: () => void; onDirtyChange?: (dirty: boolean) => void;
}

const AI_EDIT_TARGETS = [
  { value: "arcGoal", label: "本卷目标" }, { value: "summary", label: "本卷简介与核心冲突" },
];

function outlineFrom(outline: VolumeOutline): OutlineDraft {
  return { summary: outline.summary, arcGoal: outline.arcGoal, keyEvents: outline.keyEvents.slice(), foreshadowPlan: outline.foreshadowPlan.slice() };
}

function VolumeOutlinePane({ novelId, volume, chapterCount, onSaved, onDirtyChange }: OutlinePaneProps) {
  const translate = useT();
  const toastBox = useToast();
  const { data, loading, error, refresh } = useApi<VolumeOutline>(`/api/outlines/volume/${volume.id}`);
  const [draft, setDraft] = useState<OutlineDraft | null>(null);
  const [title, setTitle] = useState(volume.title);
  const [saving, setSaving] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const dirtyRef = useRef(false);
  const syncedTitle = useRef(volume.title);

  const baseline = useMemo(() => (data ? outlineFrom(data) : null), [data]);

  useEffect(() => {
    if (!baseline) return;
    setDraft((previous) => (dirtyRef.current && previous ? previous : baseline));
  }, [baseline]);

  useEffect(() => {
    if (volume.title === syncedTitle.current) return;
    syncedTitle.current = volume.title;
    setTitle(volume.title);
  }, [volume.title]);

  const dirty = Boolean((draft && baseline && JSON.stringify(draft) !== JSON.stringify(baseline)) || title !== volume.title);
  const busy = saving || dirty;

  useEffect(() => {
    dirtyRef.current = dirty;
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const updateDraft = <K extends keyof OutlineDraft>(key: K, value: OutlineDraft[K]) => {
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));
  };

  const persist = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const nextTitle = title.trim() || volume.title;
      const saved = await apiPatch<VolumeOutline>(`/api/outlines/volume/${volume.id}`, draft);
      if (nextTitle !== volume.title || draft.summary !== volume.summary) {
        await apiPatch<Volume>(`/api/volumes/${volume.id}`, { title: nextTitle, summary: draft.summary });
      }
      setDraft(outlineFrom(saved));
      setTitle(nextTitle);
      onSaved();
      notifyDataChanged("outline");
      toastBox.toast({ title: translate("卷纲已保存"), tone: "success" });
    } catch (cause) {
      toastBox.toast({ title: translate("保存卷纲失败"), description: cause instanceof Error ? cause.message : String(cause), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const adopt = (text: string, target: string) => {
    if (target === "arcGoal") updateDraft("arcGoal", text);
    else if (target === "summary") updateDraft("summary", text);
  };

  return (
    <div className="border-t border-line pt-3.5 space-y-3">
      <div className="items-center justify-between gap-2 flex">
        <div className="items-center gap-2 flex">
          <Badge tone="accent">{translate("第 {index} 卷", { index: volume.orderIndex + 1 })}</Badge>
          <span className="text-ink-3 text-[11px]">{translate("{count} 章", { count: chapterCount })}</span>
        </div>
        <Button variant="ghost" size="sm" className="px-2 text-[12px] text-accent hover:bg-accent-soft h-7" icon={<Sparkles className="size-3.5" />} disabled={!draft} onClick={() => setAiOpen(true)}>
          {translate("AI 生成")}
        </Button>
      </div>

      {error && !data ? <InlineError message={error} onRetry={() => void refresh()} /> : null}
      {!draft ? (loading ? <PanelSkeleton rows={3} /> : <p className="text-ink-3 text-[12.5px]">{translate("卷纲加载中…")}</p>) : (
        <>
          <Input label={translate("卷名")} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={translate("第一卷 · …")} />
          <AiTextField label="本卷目标" field="本卷目标" feature="outline-volume" novelId={novelId} value={draft.arcGoal} onChange={(value) => updateDraft("arcGoal", value)} rows={2} placeholder={translate("这一卷结束时，故事必须发生什么变化。")} />
          <AiTextField label="本卷简介与核心冲突" field="本卷简介与核心冲突" feature="outline-volume" novelId={novelId} value={draft.summary} onChange={(value) => updateDraft("summary", value)} rows={3} placeholder={translate("核心冲突是什么？情绪怎么走（起—压—扬）？")} hint={translate("本卷简介、核心冲突与情绪曲线写在一起；关键事件和伏笔计划在下方单独维护。")} />
          <div>
            <div className="text-[14px] font-medium text-ink-2 mb-1.5">{translate("关键事件")}</div>
            <StringListEditor items={draft.keyEvents} onChange={(items) => updateDraft("keyEvents", items)} placeholder={translate("按发生顺序写")} emptyHint={translate("列出本卷 3–6 个关键事件。")} ai={{ feature: "outline-volume", novelId, field: "本卷关键事件" }} />
          </div>
          <div>
            <div className="text-[14px] font-medium text-ink-2 mb-1.5">{translate("伏笔计划")}</div>
            <StringListEditor items={draft.foreshadowPlan} onChange={(items) => updateDraft("foreshadowPlan", items)} placeholder={translate("埋什么、何时收")} emptyHint={translate("本卷打算埋设 / 回收哪些伏笔。")} ai={{ feature: "outline-volume", novelId, field: "本卷伏笔计划" }} />
          </div>
        </>
      )}

      <div className={cn("pt-0.5", busy && "border-t border-line pt-2.5")}>
        <SaveBar dirty={dirty} saving={saving} onSave={persist} hint={translate("卷纲会随正文写作进入 AI 上下文")} />
      </div>

      <AiAssistSheet
        open={aiOpen} onClose={() => setAiOpen(false)} title={translate("AI 生成 · 卷纲")} feature="outline-volume" novelId={novelId}
        instruction="请根据本书总纲与已有章节，为下面选中的卷纲字段写一段可直接使用的成稿，约 120–200 字；具体到事件与人物选择，避免空话。"
        targets={AI_EDIT_TARGETS.map((item) => ({ ...item, label: translate(item.label) }))}
        onAdopt={adopt}
      />
    </div>
  );
}

function VolumeNameDialog({ kind, open, busy, title, onTitle, onSubmit, onClose, translate }: {
  kind: "create" | "rename";
  open: boolean;
  busy: boolean;
  title: string;
  onTitle: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  translate: Translate;
}) {
  const isCreate = kind === "create";
  const heading = isCreate ? translate("新建分卷") : translate("重命名分卷");
  const confirmLabel = isCreate ? translate("创建") : translate("保存");
  return (
    <Dialog
      open={open} onClose={() => { if (!busy) onClose(); }} title={heading}
      description={isCreate ? translate("分卷是长篇的节奏单位：一卷一个阶段目标，章数按实际需要写。") : undefined}
      footer={
        <div className="items-center justify-end gap-2 flex">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{translate("取消")}</Button>
          <Button variant="primary" size="sm" loading={busy} disabled={!title.trim()} onClick={onSubmit}>{confirmLabel}</Button>
        </div>
      }
    >
      <Input autoFocus label={translate("卷名")} value={title} placeholder={translate("例如：第一卷 · 退潮")} onChange={(event) => onTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") onSubmit(); }} />
    </Dialog>
  );
}

export function VolumePanel({
  novelId, volumes, chapters, selectedVolumeId, onSelectVolume, onVolumesChanged, onDirtyChange, loading = false,
}: VolumePanelProps) {
  const translate = useT();
  const toastBox = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [savingNew, setSavingNew] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Volume | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [removing, setRemoving] = useState<Volume | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const sourceDragId = useRef<string | null>(null);
  const pendingDropRef = useRef<number | null>(null);

  const selectedVolume = volumes.find((volume) => volume.id === selectedVolumeId) ?? null;
  const countChapters = (volumeId: string) => chapters.filter((chapter) => chapter.volumeId === volumeId).length;

  const reportFailure = (title: string, cause: unknown) => {
    toastBox.toast({ title, description: cause instanceof Error ? cause.message : String(cause), tone: "error" });
  };

  const refreshVolumes = () => {
    onVolumesChanged();
    notifyDataChanged("volumes");
  };

  const runWithBusy = async (setter: (on: boolean) => void, failureTitle: string, task: () => Promise<void>) => {
    setter(true);
    try { await task(); } catch (cause) { reportFailure(failureTitle, cause); } finally { setter(false); }
  };

  const rememberDropAt = (index: number) => {
    pendingDropRef.current = index;
    setDropAt(index);
  };

  const resetDrag = () => {
    sourceDragId.current = null;
    pendingDropRef.current = null;
    setDropAt(null);
  };

  const createVolume = async () => {
    const title = newTitle.trim();
    if (!title) return;
    await runWithBusy(setSavingNew, translate("新建分卷失败"), async () => {
      const created = unwrapEntity(await apiPost<Volume>("/api/volumes", { novelId, title }));
      setCreateOpen(false);
      setNewTitle("");
      refreshVolumes();
      onSelectVolume(created.id);
      toastBox.toast({ title: translate("已新建分卷"), description: `《${title}》`, tone: "success" });
    });
  };

  const openRename = (volume: Volume) => {
    setRenameTarget(volume);
    setRenameTitle(volume.title);
  };

  const submitRename = async () => {
    if (!renameTarget) return;
    const title = renameTitle.trim();
    if (!title) return;
    const targetId = renameTarget.id;
    await runWithBusy(setSavingRename, translate("重命名失败"), async () => {
      await apiPatch<Volume>(`/api/volumes/${targetId}`, { title });
      setRenameTarget(null);
      refreshVolumes();
      toastBox.toast({ title: translate("卷已重命名"), description: title, tone: "success" });
    });
  };

  const moveVolume = async (volume: Volume, orderIndex: number) => {
    await apiPatch<Volume>(`/api/volumes/${volume.id}`, { orderIndex })
      .then(() => refreshVolumes())
      .catch((cause: unknown) => reportFailure(translate("调整分卷顺序失败"), cause));
  };

  const submitRemove = async () => {
    if (!removing) return;
    const targetId = removing.id;
    await runWithBusy(setRemovingBusy, translate("删除分卷失败"), async () => {
      await apiDelete(`/api/volumes/${targetId}`);
      const rest = volumes.filter((volume) => volume.id !== targetId);
      if (selectedVolumeId === targetId && rest[0]) onSelectVolume(rest[0].id);
      setRemoving(null);
      refreshVolumes();
      toastBox.toast({ title: translate("已删除分卷"), description: translate("卷内章节已移到未分卷"), tone: "success" });
    });
  };

  const dropPosition = (clientY: number, index: number, rect: DOMRect) => index + (clientY > rect.top + rect.height / 2 ? 1 : 0);

  const finishDrop = (fromId: string | null, insertAt: number | null) => {
    if (!fromId || insertAt === null) return;
    const fromIndex = volumes.findIndex((volume) => volume.id === fromId);
    if (fromIndex < 0) return;
    const orderIndex = sameListOrderIndex(fromIndex, insertAt);
    if (orderIndex === null) return;
    void moveVolume(volumes[fromIndex], orderIndex);
  };

  const isMousePointer = (event: { pointerType: string }) => event.pointerType === "mouse";

  const onRowDragOver = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (!sourceDragId.current) return;
    event.preventDefault(); rememberDropAt(dropPosition(event.clientY, index, event.currentTarget.getBoundingClientRect()));
  };

  const onRowDrop = (event: DragEvent<HTMLDivElement>, index: number) => {
    const fromId = sourceDragId.current;
    event.preventDefault(); const insertAt = dropPosition(event.clientY, index, event.currentTarget.getBoundingClientRect());
    resetDrag();
    finishDrop(fromId, insertAt);
  };

  const onHandleDragStart = (event: DragEvent<HTMLSpanElement>, volume: Volume) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", volume.title);
    sourceDragId.current = volume.id;
  };

  const onHandlePointerDown = (event: PointerEvent<HTMLSpanElement>, volume: Volume) => {
    if (isMousePointer(event)) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    sourceDragId.current = volume.id;
  };

  const onHandlePointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    if (isMousePointer(event) || !sourceDragId.current) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    // 面板挂在 shadow root 内时 document 只能命中宿主，必须先在事件节点所属 root 上查询 [data-volume-index] 行。
    const root = event.currentTarget.getRootNode() as Document | ShadowRoot;
    const hit = typeof (root as ShadowRoot).elementFromPoint === "function"
      ? (root as ShadowRoot).elementFromPoint(event.clientX, event.clientY)
      : document.elementFromPoint(event.clientX, event.clientY);
    const row = hit?.closest("[data-volume-index]");
    if (!(row instanceof HTMLElement)) return;
    const rowIndex = Number(row.dataset.volumeIndex ?? "0");
    rememberDropAt(dropPosition(event.clientY, rowIndex, row.getBoundingClientRect()));
  };

  const onHandlePointerUp = (event: PointerEvent<HTMLSpanElement>) => {
    if (isMousePointer(event)) return;
    const fromId = sourceDragId.current; const insertAt = pendingDropRef.current;
    resetDrag();
    finishDrop(fromId, insertAt);
  };

  const onHandlePointerCancel = (event: PointerEvent<HTMLSpanElement>) => {
    if (isMousePointer(event)) return;
    resetDrag();
  };

  return (
    <PanelCard
      title={translate("卷纲")} icon={<Layers className="size-4" />} description={translate("分卷目标、关键事件与伏笔计划")}
      actions={<Button variant="ghost" size="sm" className="px-2 text-[12px] h-7" icon={<Plus className="size-3.5" />} onClick={() => setCreateOpen(true)}>{translate("新建卷")}</Button>}
    >
      {volumes.length === 0 ? (
        loading ? <PanelSkeleton rows={3} /> : (
          <EmptyState
            icon={<Layers className="size-5" />} title={translate("还没有分卷")} description={translate("长篇建议先分卷：一卷一个阶段目标，节奏更稳。")}
            action={<Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreateOpen(true)}>{translate("新建第一卷")}</Button>}
            className="bg-transparent px-2 py-8 border-0"
          />
        )
      ) : (
        <div className="space-y-4">
          <div className="scroll-thin max-h-[236px] space-y-1 overflow-auto pr-1 yf-volume-list">
            {volumes.map((volume, index) => {
              const active = volume.id === selectedVolumeId;
              return (
                <div
                  key={volume.id} data-volume-index={index}
                  onDragOver={(event) => onRowDragOver(event, index)} onDrop={(event) => onRowDrop(event, index)}
                  className={cn(
                    "flex items-stretch gap-0.5 rounded-md border pr-1 transition-colors",
                    active ? "border-accent/40 bg-accent-soft" : "border-transparent bg-surface-2 hover:border-line-strong hover:bg-surface-3",
                    dropAt === index && "shadow-[inset_0_2px_0_0_var(--color-accent)]",
                  )}
                >
                  <span
                    draggable aria-label={translate("拖动调整分卷顺序")} title={translate("拖动排序")}
                    onDragStart={(event) => onHandleDragStart(event, volume)} onDragEnd={resetDrag}
                    onPointerDown={(event) => onHandlePointerDown(event, volume)} onPointerMove={onHandlePointerMove}
                    onPointerUp={onHandlePointerUp} onPointerCancel={onHandlePointerCancel}
                    className="cursor-grab touch-none items-center pl-1 text-ink-4 active:cursor-grabbing flex"
                  >
                    <GripVertical className="size-3.5" />
                  </span>
                  <button
                    type="button" onClick={() => onSelectVolume(volume.id)} onDoubleClick={() => openRename(volume)}
                    className="flex-1 px-1 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 min-w-0"
                    title={translate("单击编辑卷纲，双击重命名")}
                  >
                    <div className="items-center gap-2 flex">
                      <span className={cn("shrink-0 text-[12px] tabular-nums", active ? "text-accent" : "text-ink-3")}>{translate("第 {index} 卷", { index: index + 1 })}</span>
                      <span className="flex-1 truncate text-[13.5px] font-medium text-ink min-w-0">{volume.title}</span>
                      <span className="text-[12px] text-ink-3 shrink-0">{translate("{count} 章", { count: countChapters(volume.id) })}</span>
                    </div>
                    {volume.summary ? <p className="truncate text-[12px] text-ink-3 mt-0.5">{volume.summary}</p> : null}
                  </button>
                  <div className="items-center flex">
                    <Dropdown
                      align="end" width={168}
                      items={[
                        { label: translate("重命名"), icon: <Pencil className="size-3.5" />, onSelect: () => openRename(volume) },
                        { label: translate("上移"), icon: <ArrowUp className="size-3.5" />, disabled: index <= 0, onSelect: () => void moveVolume(volume, index - 1) },
                        { label: translate("下移"), icon: <ArrowDown className="size-3.5" />, disabled: index >= volumes.length - 1, onSelect: () => void moveVolume(volume, index + 1) },
                        { separator: true },
                        { label: translate("删除卷"), icon: <Trash2 className="size-3.5" />, danger: true, onSelect: () => setRemoving(volume) },
                      ]}
                      trigger={<IconButton label={translate("分卷设置")} size="sm" className="text-ink-3"><MoreHorizontal className="size-3.5" /></IconButton>}
                    />
                  </div>
                </div>
              );
            })}
            {dropAt === volumes.length ? <div className="rounded-full bg-accent h-0.5" /> : null}
          </div>

          {selectedVolume ? (
            <VolumeOutlinePane key={selectedVolume.id} novelId={novelId} volume={selectedVolume} chapterCount={countChapters(selectedVolume.id)} onSaved={onVolumesChanged} onDirtyChange={onDirtyChange} />
          ) : (
            <p className="border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-3 rounded-md">{translate("选择左上方的一卷开始编辑卷纲。")}</p>
          )}
        </div>
      )}

      <VolumeNameDialog kind="create" open={createOpen} busy={savingNew} title={newTitle} onTitle={setNewTitle} onSubmit={() => void createVolume()} onClose={() => setCreateOpen(false)} translate={translate} />
      <VolumeNameDialog kind="rename" open={renameTarget !== null} busy={savingRename} title={renameTitle} onTitle={setRenameTitle} onSubmit={() => void submitRename()} onClose={() => setRenameTarget(null)} translate={translate} />
      <ConfirmDialog
        open={removing !== null} title={translate("删除这一卷？")}
        description={removing ? translate("卷「{title}」和卷纲会被删除。卷里的章节会移到未分卷，正文还在。", { title: removing.title }) : undefined}
        confirmText={translate("删除")} danger loading={removingBusy} onConfirm={() => void submitRemove()}
        onClose={() => { if (!removingBusy) setRemoving(null); }}
      />
    </PanelCard>
  );
}
