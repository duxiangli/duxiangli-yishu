"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as icons from "lucide-react";
import * as ui from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { type AppSettings } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { yanfieldPortal } from "@/lib/ui/portal";
import { applySurfaceDataset } from "@/lib/ui/theme";
import { type OpenSettingsContext } from "./open";
import { useVisibleSettingsSections, type SettingsSectionKey, type SettingsSectionMeta, SettingsSectionContent, SettingsSaveStatus } from "./sections";
import { useSettingsEditor, type SettingsEditor } from "./useSettingsEditor";

export interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  section?: SettingsSectionKey;
  context?: OpenSettingsContext;
}

function SettingsHeader({ editor, onClose }: { editor: SettingsEditor; onClose: () => void }) {
  const tr = useT();
  return (
    <header className="px-4 bg-surface/80 border-line border-b gap-3 justify-between items-center flex py-3">
      <div className="items-center min-w-0 flex gap-2">
        <span className="bg-surface-2 rounded-lg place-items-center shrink-0 size-7 grid text-ink-3">
          <icons.Settings2 className="size-3.5" aria-hidden />
        </span>
        <h2 className="text-[17px] font-serif text-ink">{tr("设置")}</h2>
      </div>
      <div className="items-center shrink-0 flex gap-2">
        <SettingsSaveStatus editor={editor} />
        <ui.IconButton label={tr("关闭设置")} onClick={onClose}>
          <icons.X className="size-4" />
        </ui.IconButton>
      </div>
    </header>
  );
}

function NavSidebar({ entries, current, onPick }: {
  entries: SettingsSectionMeta[];
  current: SettingsSectionKey;
  onPick: (key: SettingsSectionKey) => void;
}) {
  const tr = useT();
  return (
    <aside className="p-2.5 bg-surface-2/30 border-line border-r overflow-y-auto shrink-0 w-48 hidden scroll-thin @min-[720px]/settings:block">
      <nav className="space-y-0.5" aria-label={tr("设置分区")}>
        {entries.map((entry) => {
        const selected = entry.key === current;
        const tone = selected ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-surface-2 hover:text-ink";
        return (
          <button
            key={entry.key}
            type="button"
            onClick={() => onPick(entry.key)}
            aria-current={selected ? "page" : undefined}
            className={cn("flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-colors", tone)}
          >
            {entry.icon}
            {tr(entry.label)}
          </button>
        );
      })}
      </nav>
      <p className="leading-5 text-[10.5px] px-2.5 mt-4 text-ink-3">
        {tr("设置是全局的；")}{tr("作品内的提示词与上下文可以在编辑器里单独覆盖。")}
      </p>
    </aside>
  );
}

function NavSelect({ entries, current, onPick }: {
  entries: SettingsSectionMeta[];
  current: SettingsSectionKey;
  onPick: (key: SettingsSectionKey) => void;
}) {
  const tr = useT();
  return (
    <div className="py-2 px-4 border-line border-b @min-[720px]/settings:hidden">
      <select
        value={current}
        className="text-ink text-[12px] py-1.5 px-2.5 bg-surface border-line border rounded-xl w-full focus-visible:outline-accent"
        aria-label={tr("设置分区")}
        onChange={(event) => {
          const matched = entries.find((entry) => entry.key === event.target.value);
          if (matched) onPick(matched.key);
        }}
      >
        {entries.map((entry) => (
          <option key={entry.key} value={entry.key}>{tr(entry.label)}</option>
        ))}
      </select>
    </div>
  );
}

interface PanelBodyProps {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  current: SettingsSectionKey;
  settings: AppSettings | undefined;
  update: SettingsEditor["update"];
  saveSettings: SettingsEditor["saveForBackup"];
  novelId: string | null;
  chapterId: string | null;
  closeDialog: () => void;
}

function PanelBody(props: PanelBodyProps) {
  const tr = useT();
  if (props.loading) {
    return (
      <div className="space-y-4">
        <ui.Skeleton className="w-full h-24 rounded-2xl" />
        <ui.Skeleton className="w-full h-40 rounded-2xl" />
        <ui.Skeleton className="w-full h-24 rounded-2xl" />
      </div>
    );
  }
  if (props.error) {
    return (
      <div className="p-5 bg-danger/5 border-danger/30 border rounded-2xl text-center">
        <p className="text-danger text-[12.5px]">{tr("设置加载失败：{error}", { error: props.error })}</p>
        <ui.Button variant="secondary" size="sm" className="mt-3" onClick={props.onRetry}>{tr("重试")}</ui.Button>
      </div>
    );
  }
  return (
    <SettingsSectionContent
      active={props.current}
      settings={props.settings}
      update={props.update}
      saveSettings={props.saveSettings}
      novelId={props.novelId}
      chapterId={props.chapterId}
      onCloseDialog={props.closeDialog}
    />
  );
}

export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onClose, section, context } = props;
  const tr = useT();
  const mounted = ui.useMounted();
  const query = useApi<AppSettings>("/api/settings");
  const editor = useSettingsEditor(query.data, (next) => query.setData(next), { active: open });
  const wasOpenRef = useRef(false);
  const saveNowRef = useRef(editor.saveNow);
  saveNowRef.current = editor.saveNow;
  const [current, setCurrent] = useState<SettingsSectionKey>("providers");
  const sectionEntries = useVisibleSettingsSections();
  const bounds = useYanfieldPanelBounds(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(open && mounted, panelRef);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [current]);

  useEffect(() => {
    if (open && section) setCurrent(section);
  }, [open, section]);

  useEffect(() => {
    // 关闭弹窗立即刷盘（不等待 600ms 防抖）；失败保留原稿与错误状态，重开后可重试。
    if (wasOpenRef.current && !open) void saveNowRef.current().catch(() => undefined);
    wasOpenRef.current = open;
  }, [open]);

  const proseFont = editor.settings?.proseFont;
  useEffect(() => {
    if (proseFont) applySurfaceDataset("proseFont", proseFont);
  }, [proseFont]);

  ui.useOverlayEscape(panelRef, open && mounted, onClose);
  if (!present) return null;

  const frameStyle = bounds
    ? { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, right: "auto" as const, bottom: "auto" as const }
    : { inset: 0 };

  return createPortal(
    <div
      ref={panelRef}
      {...motion}
      data-yf-overlay
      className="backdrop-blur-[2px] bg-black/35 z-[70] fixed yf-overlay-motion @container/settings"
      style={frameStyle}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="@min-[720px]/settings:items-center justify-center h-full flex pointer-events-none yf-dialog-motion @min-[720px]/settings:p-6">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr("设置")}
          className={cn("@min-[720px]/settings:h-[82%] shadow-float bg-surface border-line @min-[720px]/settings:border overflow-hidden flex-col w-full h-full flex pointer-events-auto @min-[720px]/settings:rounded-2xl @min-[720px]/settings:max-w-5xl")}
        >
          <SettingsHeader editor={editor} onClose={onClose} />
          <div className="flex-col flex-1 min-h-0 flex @min-[720px]/settings:flex-row">
            <NavSidebar entries={sectionEntries} current={current} onPick={setCurrent} />
            <NavSelect entries={sectionEntries} current={current} onPick={setCurrent} />
            <div
              ref={scrollRef}
              data-yf-layout="settings"
              className="@min-[720px]/settings:px-6 py-4 px-4 overflow-y-auto flex-1 min-w-0 min-h-0 @container/settings scroll-thin @min-[720px]/settings:py-5"
            >
              <PanelBody
                loading={Boolean(query.loading && !editor.settings)}
                error={editor.settings ? null : (query.error ?? null)}
                onRetry={() => void query.refresh()}
                current={current}
                settings={editor.settings}
                update={editor.update}
                saveSettings={editor.saveForBackup}
                novelId={context?.novelId ?? null}
                chapterId={context?.chapterId ?? null}
                closeDialog={onClose}
              />
            </div>
          </div>
        </div>
      </div>
    </div>,
    yanfieldPortal(),
  );
}
