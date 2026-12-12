"use client";

import * as React from "react";
import AppShell from "@/components/layout/AppShell";
import { Skeleton } from "@/components/ui/kit";
import { Button } from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { applySurfaceDataset } from "@/lib/ui/theme";
import { cn } from "@/lib/ui/cn";
import {
  SettingsSaveStatus,
  SettingsSectionContent,
  useVisibleSettingsSections,
  type SettingsSectionKey,
} from "@/components/settings/sections";
import { useSettingsEditor } from "@/components/settings/useSettingsEditor";
import { CloudSessionSection } from "@/components/auth/CloudSessionSection";
import { MobileHubSection } from "@/components/mobile/MobileHubSection";
import { getDesktopBridge, isStandaloneApp } from "@/lib/app-mode";
import { getActiveHubConnection, isMobileShell } from "@/lib/mobile/hub-connection";

export default function SettingsPage() {
  const tr = useT();
  const settingsApi = useApi<AppSettings>("/api/settings");
  const editor = useSettingsEditor(settingsApi.data, (value) => settingsApi.setData(value));
  const [active, setActive] = React.useState<SettingsSectionKey>("providers");
  // 副标题区分本机 / 云端：移动壳看激活中枢，桌面端看云端桥接状态
  const [cloudSync, setCloudSync] = React.useState(false);
  React.useEffect(() => {
    if (isMobileShell()) {
      setCloudSync(Boolean(getActiveHubConnection()));
      return undefined;
    }
    const cloud = getDesktopBridge()?.cloud;
    if (!cloud) return undefined;
    let alive = true;
    void cloud.getState().then((state) => {
      if (alive) setCloudSync(Boolean(state && state.mode === "cloud" && state.connected));
    });
    return () => {
      alive = false;
    };
  }, []);

  // Keep the page-level tab switch at the top, matching the settings dialog.
  React.useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [active]);

  // 正文字体设置生效到全站（globals.css 的 html[data-prose-font="sans"] 规则）
  const proseFont = editor.settings?.proseFont;
  React.useEffect(() => {
    if (proseFont) applySurfaceDataset("proseFont", proseFont);
  }, [proseFont]);

  React.useEffect(() => {
    if (!editor.dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [editor.dirty]);

  const sections = useVisibleSettingsSections();
  const activeMeta = sections.find((item) => item.key === active) ?? sections[0];
  const activeDescription = isStandaloneApp() && activeMeta.standaloneDescription
    ? activeMeta.standaloneDescription
    : activeMeta.description;

  return (
    <AppShell active="settings">
      <div className="@container/settings-page">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 @min-[768px]/settings-page:px-8">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-serif text-[24px] leading-tight text-ink @min-[640px]/settings-page:text-[28px]">{tr("设置")}</h1>
            <p className="mt-1 text-[12px] leading-6 text-ink-3">
              {tr(
                cloudSync
                  ? "已连接云端中枢：模型、提示词与写作偏好随中枢云端同步。{description}。"
                  : "模型、提示词与写作偏好只保存在本机。{description}。",
                { description: tr(activeDescription) },
              )}
            </p>
          </div>
          <div className="pb-0.5">
            <SettingsSaveStatus editor={editor} />
          </div>
        </header>

        {/* 仅在启用云端鉴权且已登录时渲染；本机回环与桌面壳保持零入口。 */}
        <CloudSessionSection className="mt-4" />
        {/* 移动壳专属：当前中枢、测速、切换中枢与退出登录。 */}
        <MobileHubSection className="mt-4" />

        <div className="mt-5 grid gap-6 @min-[1024px]/settings-page:grid-cols-[196px_minmax(0,1fr)]">
          {/* 桌面端左侧竖向导航 */}
          <aside className="hidden @min-[1024px]/settings-page:block">
            <nav className="sticky top-6 space-y-0.5" aria-label={tr("设置分区")}>
              {sections.map((section) => (
                <button
                  key={section.key}
                  type="button"
                  onClick={() => setActive(section.key)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[12.5px] transition-colors",
                    active === section.key
                      ? "bg-accent-soft font-medium text-accent"
                      : "text-ink-3 hover:bg-surface-2 hover:text-ink",
                  )}
                  aria-current={active === section.key ? "page" : undefined}
                >
                  {section.icon}
                  {tr(section.label)}
                </button>
              ))}
            </nav>
            <p className="mt-5 px-3 text-[10.5px] leading-5 text-ink-3">
              {tr("提示：设置是全局的；作品内的提示词与上下文可以在编辑器里单独覆盖。")}
            </p>
          </aside>

          {/* 移动端横向分区 Tab */}
          <div className="@min-[1024px]/settings-page:hidden">
            <div className="flex flex-wrap gap-1.5">
              {sections.map((section) => (
                <button
                  key={section.key}
                  type="button"
                  onClick={() => setActive(section.key)}
                  className={cn(
                    "flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] transition-colors",
                    active === section.key
                      ? "border-accent/40 bg-accent-soft font-medium text-accent"
                      : "border-line bg-surface text-ink-3",
                  )}
                  aria-current={active === section.key ? "page" : undefined}
                >
                  {section.icon}
                  {tr(section.label)}
                </button>
              ))}
            </div>
          </div>

          <div className="@container/settings min-w-0">
            {settingsApi.loading && !editor.settings ? (
              <div className="space-y-4">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : settingsApi.error ? (
              <div className="rounded-lg border border-danger/30 bg-danger/5 p-5 text-center">
                <p className="text-[12.5px] text-danger">{tr("设置加载失败：{error}", { error: settingsApi.error })}</p>
                <Button variant="secondary" size="sm" className="mt-3" onClick={() => void settingsApi.refresh()}>
                  {tr("重试")}
                </Button>
              </div>
            ) : (
              <SettingsSectionContent active={active} settings={editor.settings} update={editor.update} saveSettings={editor.saveForBackup} />
            )}
          </div>
        </div>
      </div>
      </div>
    </AppShell>
  );
}
