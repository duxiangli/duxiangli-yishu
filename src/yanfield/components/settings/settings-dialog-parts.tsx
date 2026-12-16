"use client";

import { Settings2, X } from "lucide-react";
import { Button, IconButton, Skeleton } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { SettingsSaveStatus, SettingsSectionContent, type SettingsSectionKey } from "./sections";
import type { SettingsEditor } from "./useSettingsEditor";

export function DialogTopBar({ editor, onClose }: { editor: SettingsEditor; onClose: () => void }) {
  const tr = useT();
  return (
    <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <Settings2 className="size-4 shrink-0 text-ink-3" aria-hidden />
        <h2 className="font-serif text-[17px] text-ink">{tr("设置")}</h2>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <SettingsSaveStatus editor={editor} />
        <IconButton label={tr("关闭设置")} onClick={onClose}><X className="size-4" /></IconButton>
      </div>
    </header>
  );
}

export interface DialogBodyProps {
  loading: boolean;
  error: string | null;
  retry: () => void;
  active: SettingsSectionKey;
  settings: AppSettings | undefined;
  update: SettingsEditor["update"];
  saveSettings: SettingsEditor["saveForBackup"];
  novelId: string | null;
  chapterId: string | null;
  onCloseDialog: () => void;
}

export function DialogBody({
  loading,
  error,
  retry,
  active,
  settings,
  update,
  saveSettings,
  novelId,
  chapterId,
  onCloseDialog,
}: DialogBodyProps) {
  const tr = useT();
  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-lg border border-danger/30 bg-danger/5 p-5 text-center">
        <p className="text-[12.5px] text-danger">{tr("设置加载失败：{error}", { error })}</p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={retry}>{tr("重试")}</Button>
      </div>
    );
  }
  return (
    <SettingsSectionContent
      active={active}
      settings={settings}
      update={update}
      saveSettings={saveSettings}
      novelId={novelId}
      chapterId={chapterId}
      onCloseDialog={onCloseDialog}
    />
  );
}
