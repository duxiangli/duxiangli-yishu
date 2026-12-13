"use client";

/**
 * 双端冲突处理卡片（M3 升级）：云端这一章已被电脑端改过时弹出，绝不静默覆盖。
 * 有合并预览时提供三方差异视图（基线/本地草稿/云端/合并预览）与「采用合并结果」。
 */
import * as React from "react";
import { Button } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { MergeConflict } from "@/lib/sync/merge";
import type { ConflictStrategy, OfflineDraft } from "@/lib/mobile/offline-drafts";

export interface DraftConflictCardProps {
  draft: OfflineDraft;
  busy: boolean;
  onResolve: (strategy: ConflictStrategy) => void;
  mergePreview?: string;
  mergeConflicts?: MergeConflict[];
  serverContent?: string;
}

function DiffBlock({ label, text }: { label: string; text?: string }) {
  const tr = useT();
  return (
    <details className="rounded-lg bg-surface-2 px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-medium text-ink-2">{label}</summary>
      <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all text-[11px] leading-5 text-ink">{text ?? tr("缺席（已删除）")}</pre>
    </details>
  );
}

export function DraftConflictCard({ draft, busy, onResolve, mergePreview, mergeConflicts, serverContent }: DraftConflictCardProps) {
  const tr = useT();
  const [showDiff, setShowDiff] = React.useState(false);
  return (
    <div
      data-testid="draft-conflict-card"
      role="alertdialog"
      aria-label={tr("云端这一章已被电脑端改过")}
      className="fixed inset-x-0 bottom-0 z-[95] mx-auto w-full max-w-md px-4"
      style={{ paddingBottom: "max(1rem, var(--yf-bottom-pad, env(safe-area-inset-bottom, 0px)))" }}
    >
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-float">
        <p className="text-[14px] font-semibold text-ink">{tr("云端这一章已被电脑端改过")}</p>
        <p className="mt-1 text-[12px] leading-5 text-ink-3">
          {tr("为避免覆盖别人的改动，请选择如何处理手机上的草稿。")}
        </p>
        <p className="mt-2 line-clamp-2 rounded-lg bg-surface-2 px-3 py-2 text-[12px] leading-5 text-ink-2">
          {draft.title}
        </p>
        {mergePreview !== undefined ? (
          <div className="mt-2 space-y-1.5" data-testid="draft-conflict-diff">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-ink-3">
                {mergeConflicts?.length ? `${tr("冲突明细")}：${mergeConflicts.length}` : tr("合并预览")}
              </p>
              <Button variant="ghost" size="sm" onClick={() => setShowDiff((v) => !v)}>
                {showDiff ? tr("收起三方差异") : tr("查看三方差异")}
              </Button>
            </div>
            {showDiff ? (
              <div className="space-y-1.5">
                <DiffBlock label={tr("基线版本")} text={draft.baseContent} />
                <DiffBlock label={tr("本地草稿")} text={draft.content} />
                <DiffBlock label={tr("云端版本")} text={serverContent} />
                <DiffBlock label={tr("合并预览")} text={mergePreview} />
                {mergeConflicts?.length ? (
                  <ul className="space-y-1 text-[10.5px] text-ink-2">
                    {mergeConflicts.map((c, i) => (
                      <li key={i} className="rounded-sm bg-surface-2 px-2 py-1">
                        {c.type === "field" ? `${tr("字段冲突")}：${c.field}` : c.type === "delete-edit" ? tr("删除-编辑冲突") : `${tr("段落冲突")} #${(c.index ?? 0) + 1}`}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="mt-3 flex flex-col gap-2">
          {mergePreview !== undefined ? (
            <Button variant="primary" size="md" fullWidth loading={busy} data-testid="draft-merge-button" onClick={() => onResolve("merge")}>
              {tr("采用合并结果")}
            </Button>
          ) : null}
          <Button variant={mergePreview !== undefined ? "secondary" : "primary"} size="md" fullWidth loading={busy} onClick={() => onResolve("overwrite")}>
            {tr("以手机草稿覆盖")}
          </Button>
          <Button variant="secondary" size="md" fullWidth disabled={busy} onClick={() => onResolve("discard")}>
            {tr("放弃草稿用云端版")}
          </Button>
          <Button variant="ghost" size="md" fullWidth disabled={busy} onClick={() => onResolve("copy")}>
            {tr("复制手机草稿")}
          </Button>
        </div>
      </div>
    </div>
  );
}
