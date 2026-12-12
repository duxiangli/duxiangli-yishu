"use client";

/**
 * 双端冲突处理卡片：云端这一章已被电脑端改过时弹出，绝不静默覆盖。
 */
import * as React from "react";
import { Button } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { ConflictStrategy, OfflineDraft } from "@/lib/mobile/offline-drafts";

export interface DraftConflictCardProps {
  draft: OfflineDraft;
  busy: boolean;
  onResolve: (strategy: ConflictStrategy) => void;
}

export function DraftConflictCard({ draft, busy, onResolve }: DraftConflictCardProps) {
  const tr = useT();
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
        <div className="mt-3 flex flex-col gap-2">
          <Button variant="primary" size="md" fullWidth loading={busy} onClick={() => onResolve("overwrite")}>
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
