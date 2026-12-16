"use client";

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import AppShell from "@/components/layout/AppShell";
import { Button, Skeleton } from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { applySurfaceDataset } from "@/lib/ui/theme";
import { cn } from "@/lib/ui/cn";
import { CloudSessionSection } from "@/components/auth/CloudSessionSection";
import { MobileHubSection } from "@/components/mobile/MobileHubSection";
import { getDesktopBridge, isStandaloneApp } from "@/lib/app-mode";
import { getActiveHubConnection, isMobileShell } from "@/lib/mobile/hub-connection";
import {
  SettingsSaveStatus,
  SettingsSectionContent,
  useVisibleSettingsSections,
  type SettingsSectionKey,
  type SettingsSectionMeta,
} from "@/components/settings/sections";
import { useSettingsEditor } from "@/components/settings/useSettingsEditor";

function activeCloudLink(): boolean {
  if (isMobileShell()) return Boolean(getActiveHubConnection());
  const cloud = getDesktopBridge()?.cloud;
  return Boolean(cloud);
}

function useCloudFlag(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (isMobileShell()) {
      setOn(activeCloudLink());
      return;
    }
    const cloud = getDesktopBridge()?.cloud;
    if (!cloud) return;
    let live = true;
    cloud.getState().then((state) => {
      if (live) setOn(Boolean(state && state.mode === "cloud" && state.connected));
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return on;
}

function PageNavRow({ item, selected, onPick }: { item: SettingsSectionMeta; selected: boolean; onPick: () => void }) {
  const tr = useT();
  return (
    <button
      type="button" onClick={onPick} aria-current={selected ? "page" : undefined}
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] transition-colors",
        selected ? "border-accent/40 bg-accent-soft font-medium text-accent" : "border-line bg-surface text-ink-3",
      )}
    >
      {item.icon}
      {tr(item.label)}
    </button>
  );
}

function SideNavRow({ item, selected, onPick }: { item: SettingsSectionMeta; selected: boolean; onPick: () => void }) {
  const tr = useT();
  return (
    <button
      type="button" onClick={onPick} aria-current={selected ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[12.5px] transition-colors",
        selected ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
      )}
    >
      {item.icon}
      {tr(item.label)}
    </button>
  );
}

export default function SettingsPage() {
  const tr = useT();
  const api = useApi<AppSettings>("/api/settings");
  const editor = useSettingsEditor(api.data, (value) => api.setData(value));
  const [tab, setTab] = useState<SettingsSectionKey>("providers");
  const cloudSync = useCloudFlag();

  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [tab]);

  const font = editor.settings?.proseFont;
  useEffect(() => {
    if (font) applySurfaceDataset("proseFont", font);
  }, [font]);

  useEffect(() => {
    if (!editor.dirty) return;
    const leave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [editor.dirty]);

  const tabs = useVisibleSettingsSections();
  const current = tabs.find((entry) => entry.key === tab) ?? tabs[0];
  const summary = isStandaloneApp() && current.standaloneDescription ? current.standaloneDescription : current.description;
  const headline = tr(
    cloudSync
      ? "已连接云端中枢：模型、提示词与写作偏好随中枢云端同步。{description}。"
      : "模型、提示词与写作偏好只保存在本机。{description}。",
    { description: tr(summary) },
  );

  let panel: ReactNode;
  if (api.loading && !editor.settings) {
    panel = <div className="space-y-4"><Skeleton className="w-full h-24" /><Skeleton className="w-full h-40" /><Skeleton className="w-full h-24" /></div>;
  } else if (api.error) {
    panel = (
      <div className="border border-danger/30 bg-danger/5 p-5 text-center rounded-lg">
        <p className="text-danger text-[12.5px]">{tr("设置加载失败：{error}", { error: api.error })}</p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => void api.refresh()}>{tr("重试")}</Button>
      </div>
    );
  } else {
    panel = <SettingsSectionContent active={tab} settings={editor.settings} update={editor.update} saveSettings={editor.saveForBackup} />;
  }

  return (
    <AppShell active="settings">
      <div className="@container/settings-page">
        <div className="w-full max-w-6xl px-4 py-6 @min-[768px]/settings-page:px-8 mx-auto">
          <header className="flex-wrap items-end justify-between gap-3 flex">
            <div>
              <h1 className="text-[24px] leading-tight text-ink @min-[640px]/settings-page:text-[28px] font-serif">{tr("设置")}</h1>
              <p className="text-[12px] leading-6 text-ink-3 mt-1">{headline}</p>
            </div>
            <div className="pb-0.5"><SettingsSaveStatus editor={editor} /></div>
          </header>
          <CloudSessionSection className="mt-4" /><MobileHubSection className="mt-4" />
          <div className="grid gap-6 @min-[1024px]/settings-page:grid-cols-[196px_minmax(0,1fr)] mt-5">
            <aside className="@min-[1024px]/settings-page:block hidden">
              <nav className="top-6 space-y-0.5 sticky" aria-label={tr("设置分区")}>
                {tabs.map((entry) => <SideNavRow key={entry.key} item={entry} selected={entry.key === tab} onPick={() => setTab(entry.key)} />)}
              </nav>
              <p className="px-3 text-[10.5px] leading-5 text-ink-3 mt-5">{tr("提示：设置是全局的；作品内的提示词与上下文可以在编辑器里单独覆盖。")}</p>
            </aside>
            <div className="@min-[1024px]/settings-page:hidden"><div className="flex-wrap gap-1.5 flex">{tabs.map((entry) => <PageNavRow key={entry.key} item={entry} selected={entry.key === tab} onPick={() => setTab(entry.key)} />)}</div></div>
            <div className="min-w-0 @container/settings">{panel}</div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
