"use client";

import { useReducer, useState } from "react";
import { Plus, Trash, ScrollText, RefreshCw, Pencil, Lock } from "lucide-react";
import { PRESET_EN } from "@/lib/ai/preset-en";
import { notifyDataChanged, apiDelete, useApi } from "@/lib/client/api";
import { useT, getYanfieldLocale, type Translate } from "@/lib/i18n";
import { AI_FEATURE_LABEL, type PromptPreset } from "@/lib/types";
import {
  useToast, Skeleton, Segmented, IconButton, EmptyState,
  ConfirmDialog, Card, Button, Badge,
} from "@/components/ui/kit";
import { PresetDialog } from "./PresetDialog";

export type PresetsSectionProps = { novelId?: string | null };

type KindFilter = "all" | "custom" | "builtin";
type CatalogReply = { items: PromptPreset[] };
type DialogState =
  | { open: false }
  | { open: true; target: PromptPreset | null };

const FILTER_ORDER: ReadonlyArray<KindFilter> = ["all", "custom", "builtin"];
const FILTER_LABEL: Readonly<Record<KindFilter, string>> = {
  all: "全部",
  builtin: "内置",
  custom: "自定义",
};

function passesFilter(entry: PromptPreset, filter: KindFilter): boolean {
  if (filter === "all") return true;
  return filter === "builtin" ? entry.isBuiltin : !entry.isBuiltin;
}

function sortPresets(entries: PromptPreset[]): PromptPreset[] {
  return entries.slice().sort((left, right) => {
    if (left.isBuiltin !== right.isBuiltin) return left.isBuiltin ? 1 : -1;
    return left.name.localeCompare(right.name, "zh-CN");
  });
}

function presetsEndpoint(id?: string | null): string {
  if (!id) return "/api/presets";
  const query = new URLSearchParams({ novelId: id }).toString();
  return `/api/presets?${query}`;
}

function excerptOf(preset: PromptPreset): string {
  const english = getYanfieldLocale() === "en" ? PRESET_EN[preset.name] : undefined;
  return english?.systemPrompt || preset.systemPrompt || preset.userTemplate;
}

function PresetItem({ preset, tr, onEdit, onAskRemove }: {
  preset: PromptPreset;
  tr: Translate;
  onEdit: () => void;
  onAskRemove: () => void;
}) {
  const feature = AI_FEATURE_LABEL[preset.feature];
  const scopeLabel = preset.modelRole === "prose" ? "长文任务" : "通用任务";

  return (
    <Card className={preset.enabled ? "p-3" : "p-3 opacity-60"}>
      <div className="gap-2.5 flex items-start">
        <div className="flex-1 min-w-0">
          <div className="gap-1.5 flex flex-wrap items-center">
            <span className="truncate text-[12.5px] font-medium text-ink">{tr(preset.name)}</span>
            {feature !== preset.name ? <Badge tone="accent">{tr(feature)}</Badge> : null}
            <Badge>{tr(scopeLabel)}</Badge>
            {preset.isBuiltin ? (
              <Badge tone="jade">
                {tr("内置")}
                <Lock className="inline size-2.5 ml-0.5" aria-hidden />
              </Badge>
            ) : null}
            {preset.enabled ? null : <Badge tone="danger">{tr("已停用")}</Badge>}
          </div>
          <p className="mt-1.5 line-clamp-2 text-[10.5px] leading-5 text-ink-4">{excerptOf(preset)}</p>
        </div>

        <div className="shrink-0 flex items-center gap-1">
          <IconButton size="sm" label={preset.isBuiltin ? tr("查看内置") : tr("编辑")} onClick={onEdit}>
            <Pencil className="size-3.5" />
          </IconButton>
          <IconButton size="sm" label={tr("删除预设")} disabled={preset.isBuiltin} onClick={onAskRemove}>
            <Trash className="size-4" />
          </IconButton>
        </div>
      </div>
    </Card>
  );
}

export function PresetsSection(props: PresetsSectionProps) {
  const { novelId } = props;
  const tr = useT();
  const { toast } = useToast();
  const feed = useApi<CatalogReply>(presetsEndpoint(novelId));
  const [filter, setFilter] = useState<KindFilter>("custom");
  const [dialog, dispatchDialog] = useReducer(
    (_state: DialogState, next: DialogState) => next,
    { open: false } as DialogState,
  );
  const [pendingDelete, setPendingDelete] = useState<PromptPreset | null>(null);
  const [removing, setRemoving] = useState(false);

  const source = feed.data?.items ?? [];
  const shown = sortPresets(source.filter((entry) => passesFilter(entry, filter)));

  const askNew = () => dispatchDialog({ open: true, target: null });
  const editingExisting = dialog.open && dialog.target !== null;
  const askEdit = (preset: PromptPreset) => dispatchDialog({ open: true, target: preset });

  const dropPreset = async () => {
    if (pendingDelete === null) return;
    const target = pendingDelete;
    setRemoving(true);
    try {
      await apiDelete(`/api/presets/${target.id}`);
      await feed.refresh();
      notifyDataChanged("presets");
      toast({
        tone: "success",
        description: tr("「{name}」已移除", { name: target.name }),
        title: tr("已删除"),
      });
      setPendingDelete(null);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : tr("请稍后再试");
      toast({ tone: "error", description: detail, title: tr("删除失败") });
    }
    setRemoving(false);
  };

  const renderList = () => {
    if (feed.loading && source.length === 0) {
      return (
        <div className="space-y-2.5">
          {[0, 1, 2].map((slot) => (
            <Skeleton key={slot} className="h-14 w-full" />
          ))}
        </div>
      );
    }
    if (feed.error) {
      return (
        <Card className="flex items-center gap-3 rounded-2xl border-danger/25 bg-danger/5 p-3.5">
          <p className="min-w-0 flex-1 text-[12px] leading-5 text-danger">
            {tr("预设读取失败：{error}", { error: feed.error })}
          </p>
          <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => void feed.refresh()}>
            {tr("重试")}
          </Button>
        </Card>
      );
    }
    if (shown.length === 0) {
      const emptyTitle = filter === "custom" ? tr("还没有自定义预设") : tr("暂无预设");
      return (
        <EmptyState
          icon={<ScrollText className="size-5" />}
          description={tr("内置预设出自项目；可复制一份改成自己的语气与规则。")}
          title={emptyTitle}
          action={
            <Button icon={<Plus className="size-4" />} onClick={askNew} variant="primary">
              {tr("新建预设")}
            </Button>
          }
        />
      );
    }
    return (
      <div className="scroll-thin max-h-[540px] space-y-2.5 overflow-y-auto pr-1">
        {shown.map((preset) => (
          <PresetItem
            key={preset.id}
            preset={preset}
            tr={tr}
            onEdit={() => askEdit(preset)}
            onAskRemove={() => setPendingDelete(preset)}
          />
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between items-start gap-3">
        <header>
          <h2 className="font-serif text-[19px] text-ink-2">{tr("提示词预设")}</h2>
          <p className="mt-1.5 text-[12px] leading-5 text-ink-3">
            {tr("预设供快捷任务与编辑面板使用；自由对话按本次要求执行。")}
          </p>
        </header>
        <Button
          size="sm"
          variant="primary"
          icon={<Plus className="size-3.5" />}
          onClick={askNew}
        >
          {tr("新建预设")}
        </Button>
      </div>

      <div className="flex items-center gap-2 pt-0.5">
        <Segmented
          size="sm"
          value={filter}
          onChange={(value) => setFilter(value as KindFilter)}
          options={FILTER_ORDER.map((value) => ({ value, label: tr(FILTER_LABEL[value]) }))}
        />
      </div>

      {renderList()}

      <PresetDialog
        preset={editingExisting ? dialog.target : null}
        onSaved={() => {
          const savedMessage = editingExisting ? tr("预设已更新") : tr("预设已创建");
          dispatchDialog({ open: false });
          void feed.refresh();
          toast({ tone: "success", title: savedMessage });
        }}
        open={dialog.open}
        onClose={() => dispatchDialog({ open: false })}
      />

      <ConfirmDialog
        danger
        open={pendingDelete !== null}
        loading={removing}
        confirmText={tr("删除预设")}
        description={tr("用到它的场景会回退到内置提示词。")}
        title={tr("删除预设「{name}」", { name: pendingDelete?.name ?? "" })}
        onClose={() => {
          if (!removing) setPendingDelete(null);
        }}
        onConfirm={() => void dropPreset()}
      />
    </div>
  );
}
