"use client";

import { useState, type ReactNode } from "react";
import { Lock, Pencil, Plus, RefreshCw, ScrollText, Trash } from "lucide-react";
import { IconButton, Skeleton, Card, Button, Badge, Segmented, EmptyState, ConfirmDialog, useToast } from "@/components/ui/kit";
import { notifyDataChanged, apiDelete, useApi } from "@/lib/client/api";
import { useT, getYanfieldLocale, type Translate } from "@/lib/i18n";
import { PRESET_EN } from "@/lib/ai/preset-en";
import { AI_FEATURE_LABEL, type PromptPreset } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { PresetDialog } from "./PresetDialog";

export interface PresetsSectionProps { novelId?: string | null; }

interface CatalogAnswer { items: PromptPreset[]; }
type KindFilter = "all" | "custom" | "builtin";

const FILTER_NAMES: Record<KindFilter, string> = { all: "全部", custom: "自定义", builtin: "内置" };

function matchesFilter(entry: PromptPreset, filter: KindFilter): boolean {
  if (filter === "all") return true;
  return filter === "builtin" ? entry.isBuiltin : !entry.isBuiltin;
}

function orderPresets(entries: PromptPreset[]): PromptPreset[] {
  return entries.slice().sort((left, right) => {
    if (left.isBuiltin !== right.isBuiltin) return left.isBuiltin ? 1 : -1;
    return left.name.localeCompare(right.name, "zh-CN");
  });
}

function presetExcerpt(preset: PromptPreset): string {
  const pair = getYanfieldLocale() === "en" ? PRESET_EN[preset.name] : undefined;
  return pair?.systemPrompt || preset.systemPrompt || preset.userTemplate;
}

function PresetRow({ preset, tr, onEdit, onAskRemove }: { preset: PromptPreset; tr: Translate; onEdit: () => void; onAskRemove: () => void }) {
  const featureName = AI_FEATURE_LABEL[preset.feature];
  return (
    <Card className={cn("p-3", !preset.enabled && "opacity-60")}>
      <div className="items-start gap-2.5 flex">
        <div className="flex-1 min-w-0">
          <div className="flex-wrap items-center gap-1.5 flex">
            <span className="text-[12.5px] font-medium text-ink truncate">{tr(preset.name)}</span>
            {featureName !== preset.name ? <Badge tone="accent">{tr(featureName)}</Badge> : null}
            <Badge tone="default">{preset.modelRole === "prose" ? tr("长文任务") : tr("通用任务")}</Badge>
            {preset.isBuiltin ? <Badge tone="jade"><Lock className="inline size-2.5 mr-0.5" aria-hidden />{tr("内置")}</Badge> : null}
            {preset.enabled ? null : <Badge tone="danger">{tr("已停用")}</Badge>}
          </div>
          <p className="line-clamp-2 text-[10.5px] leading-5 text-ink-3 mt-1">{presetExcerpt(preset)}</p>
        </div>
        <div className="shrink-0 items-center gap-0.5 flex">
          <IconButton size="sm" label={preset.isBuiltin ? tr("查看内置预设") : tr("编辑预设")} onClick={onEdit}><Pencil className="size-3.5" /></IconButton>
          <IconButton size="sm" label={tr("删除预设")} disabled={preset.isBuiltin} onClick={onAskRemove}><Trash className="size-3.5" /></IconButton>
        </div>
      </div>
    </Card>
  );
}

export function PresetsSection({ novelId }: PresetsSectionProps) {
  const tr = useT();
  const feed = useApi<CatalogAnswer>(novelId ? `/api/presets?novelId=${encodeURIComponent(novelId)}` : "/api/presets");
  const toastBox = useToast();
  const [filter, setFilter] = useState<KindFilter>("custom");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<PromptPreset | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PromptPreset | null>(null);
  const [removing, setRemoving] = useState(false);

  const source = feed.data?.items ?? [];
  const shown = orderPresets(source.filter((entry) => matchesFilter(entry, filter)));
  const openCreate = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (preset: PromptPreset) => { setEditing(preset); setDialogOpen(true); };

  const dropPreset = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setRemoving(true);
    try {
      await apiDelete(`/api/presets/${target.id}`);
      await feed.refresh();
      notifyDataChanged("presets");
      toastBox.toast({ title: tr("已删除"), description: tr("「{name}」已移除", { name: target.name }), tone: "success" });
      setPendingDelete(null);
    } catch (cause) {
      toastBox.toast({ title: tr("删除失败"), description: cause instanceof Error ? cause.message : tr("请稍后再试"), tone: "error" });
    }
    setRemoving(false);
  };

  let content: ReactNode;
  if (feed.loading && source.length === 0) {
    content = <div className="space-y-2"><Skeleton className="w-full h-16" /><Skeleton className="w-full h-16" /><Skeleton className="w-full h-16" /></div>;
  } else if (feed.error) {
    content = (
      <Card className="flex items-center justify-between gap-3 border-danger/30 bg-danger/5 p-3.5">
        <p className="text-danger text-[12px]">{tr("预设加载失败：{error}", { error: feed.error })}</p>
        <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void feed.refresh()}>{tr("重试")}</Button>
      </Card>
    );
  } else if (shown.length === 0) {
    content = (
      <EmptyState
        icon={<ScrollText className="size-5" />} title={filter === "custom" ? tr("还没有自定义预设") : tr("暂无预设")}
        description={tr("内置预设由项目提供；你可以复制一份改造成自己的语气与规则。")}
        action={<Button variant="primary" icon={<Plus className="size-4" />} onClick={openCreate}>{tr("新建预设")}</Button>}
      />
    );
  } else {
    content = (
      <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1 scroll-thin">
        {shown.map((preset) => (
          <PresetRow key={preset.id} preset={preset} tr={tr} onEdit={() => openEdit(preset)} onAskRemove={() => setPendingDelete(preset)} />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex-wrap items-start justify-between gap-3 flex">
        <div>
          <h2 className="text-ink font-serif text-lg">{tr("提示词预设")}</h2>
          <p className="text-[12px] leading-6 text-ink-3 mt-1">{tr("预设供对应的快捷任务和编辑面板使用。自由对话按你这次的要求执行。")}</p>
        </div>
        <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={openCreate}>{tr("新建预设")}</Button>
      </div>
      <div className="flex-wrap items-center justify-between gap-2 flex">
        <Segmented
          size="sm" value={filter} onChange={(value) => setFilter(value as KindFilter)}
          options={(["all", "custom", "builtin"] as KindFilter[]).map((value) => ({ value, label: tr(FILTER_NAMES[value]) }))}
        />
      </div>
      {content}
      <PresetDialog
        open={dialogOpen} preset={editing} onClose={() => setDialogOpen(false)}
        onSaved={() => {
          setDialogOpen(false);
          void feed.refresh();
          toastBox.toast({ title: editing ? tr("已更新预设") : tr("已创建预设"), tone: "success" });
        }}
      />
      <ConfirmDialog
        open={pendingDelete !== null} title={tr("删除预设「{name}」", { name: pendingDelete?.name ?? "" })}
        description={tr("使用这个预设的场景会回退到内置提示词。")} confirmText={tr("删除预设")}
        danger loading={removing} onConfirm={() => void dropPreset()} onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
