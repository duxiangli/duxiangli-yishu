"use client";

import * as React from "react";
import { Info, Copy, CircleAlert } from "lucide-react";
import { stripHtml, cn } from "@/lib/ui/cn";
import { useToast, Dialog, Button, Badge } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { PendingAction } from "./types";
import { ACTION_LABEL } from "./utils";

const TARGET_HINT: Record<PendingAction["action"]["type"], string> = {
  "save-blueprint": "该操作需在「章纲」页面确认保存", "save-entity": "该操作需在「设定」页面确认保存",
  "save-outline": "该操作需在「大纲」页面确认保存", "save-archive": "该操作需在「档案」页面确认保存",
  "replace-chapter": "写入位置：整章替换（需逐块审阅）", append: "写入位置：当前章节末尾",
  insert: "写入位置：编辑器当前光标处", "replace-selection": "写入位置：替换编辑器当前选中的正文",
  "agent-run": "任务与改动", "selection-reference": "引用正文",
};

export interface ActionReviewProps {
  pending: PendingAction | null; onClose: () => void; onApply: () => void;
  canApply: boolean; applyDisabledHint?: string; applying?: boolean;
}

function ReviewFooter({ copying, applying, canApply, disabledHint, onCopy, onClose, onApply }: {
  copying: boolean; applying: boolean; canApply: boolean; disabledHint: string;
  onCopy: () => void; onClose: () => void; onApply: () => void;
}) {
  const tr = useT();
  return (
    <div className='gap-2 items-center w-full flex'>
      <Button variant="ghost" size="sm" loading={copying} icon={<Copy className='size-3' />} onClick={onCopy}>
        {tr("复制内容")}
      </Button>
      <div className='gap-2 items-center flex ml-auto'>
        <Button variant="ghost" size="sm" onClick={onClose}>{tr("取消")}</Button>
        <Button variant="primary" size="sm" loading={applying} disabled={!canApply}
          title={canApply ? undefined : disabledHint} onClick={onApply}>{tr("应用到正文")}</Button>
      </div>
    </div>
  );
}

function ApplyHintBanner({ canApply, hint }: { canApply: boolean; hint: string }) {
  const tr = useT();
  if (!canApply) {
    return (
      <div className='leading-relaxed text-[12px] py-2 px-2.5 border-gold/30 border rounded-md gap-1.5 items-start flex text-ink-2 bg-gold-soft'>
        <CircleAlert className='text-gold shrink-0 size-3.5 mt-0.5' />
        <span className='flex-1 min-w-0'>{hint}</span>
      </div>
    );
  }
  return (
    <div className='leading-relaxed text-[11px] py-2 px-2.5 border-line border rounded-md gap-1.5 items-start flex text-ink-3 bg-surface-2'>
      <Info className='shrink-0 size-3.5 mt-0.5 text-ink-4' />
      <span className='flex-1 min-w-0'>{tr("AI 生成内容将写入正文，请先通读确认；应用后仍可使用编辑器的撤销操作。")}</span>
    </div>
  );
}

export function ActionReview(props: ActionReviewProps) {
  const tr = useT();
  const toastHub = useToast();
  const [copying, setCopying] = React.useState(false);
  const { pending, canApply } = props;
  if (!pending) return null;

  const { action, text } = pending;
  const preview = stripHtml(text);
  const mapped = ACTION_LABEL[action.type];
  const hintText = tr(TARGET_HINT[action.type] ?? "该操作需要人工确认");
  const disabledNote = props.applyDisabledHint ?? tr("当前页面没有可用的编辑器，无法写入正文。可先复制内容，回到编辑器后手动粘贴。");

  const copyPreview = async () => {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(preview);
      toastHub.toast({ title: tr("已复制到剪贴板"), tone: "success" });
    } catch {
      toastHub.toast({ title: tr("复制失败"), description: tr("浏览器未授予剪贴板权限"), tone: "error" });
    } finally {
      setCopying(false);
    }
  };

  const footer = (
    <ReviewFooter copying={copying} applying={props.applying ?? false} canApply={canApply} disabledHint={disabledNote}
      onCopy={() => void copyPreview()} onClose={props.onClose} onApply={props.onApply} />
  );

  return (
    <Dialog open onClose={props.onClose} width={620} footer={footer}
      title={tr("确认应用：{label}", { label: tr(mapped ?? action.label) })} description={hintText}>
      <div className='gap-2 flex-col flex'>
        <div className='gap-1.5 items-center flex-wrap flex'>
          <Badge tone="accent">{tr(mapped ?? action.type)}</Badge>
          {action.label && action.label !== mapped ? (
            <span className='text-[11px] text-ink-4'>{tr(action.label)}</span>
          ) : null}
          <span className='tabular-nums text-[11px] ml-auto text-ink-4'>{tr("{count} 字", { count: preview.length })}</span>
        </div>

        <ApplyHintBanner canApply={canApply} hint={disabledNote} />

        <div className={cn('leading-[1.95] text-[14px] font-serif py-2.5 px-3 border-line border rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-[46vh] text-ink-2 bg-paper scroll-thin')}>
          {preview || tr("（内容为空）")}
        </div>
      </div>
    </Dialog>
  );
}
