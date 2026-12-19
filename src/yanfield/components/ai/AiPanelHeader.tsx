"use client";

import * as React from "react";
import Link from "next/link";
import { CircleAlert, Columns2, Cpu, MessagesSquare, Plus, Settings2, X } from "lucide-react";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { useT } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { IconButton, Tooltip } from "@/components/ui/kit";
import { openSettingsDialog } from "@/components/settings/open";
import type { ChatTab } from "./types";
import { MAX_SESSION_TABS } from "./use-ai-chat";
import { resolveAgent } from "./utils";

interface AiPanelHeaderProps {
  chapterTitle?: string | null;
  noProvider: boolean;
  onCompare: () => void;
  onHistory: () => void;
  onClose?: () => void;
  tabs: ChatTab[];
  activeKey: string;
  settings: AppSettings | null | undefined;
  onSelectTab: (key: string) => void;
  onCloseTab: (key: string) => void;
  onNewTab: () => void;
}

function openProviders(event: React.MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  openSettingsDialog("providers");
}

function stopAndClose(event: React.MouseEvent, key: string, onClose: (key: string) => void) {
  event.stopPropagation();
  onClose(key);
}

function onTabKey(event: React.KeyboardEvent, key: string, onSelect: (key: string) => void) {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    onSelect(key);
  }
}

function HeaderBrand({ chapterTitle }: { chapterTitle?: string | null }) {
  const tr = useT();
  return (
    <div className="items-center flex flex-1 gap-1.5 min-w-0">
      <span className="border-accent/15 bg-accent/6 items-center justify-center rounded-lg shrink-0 size-6 text-accent flex border">
        <Cpu className="size-3.5" />
      </span>
      <span className="font-serif shrink-0 text-[14px] text-ink whitespace-nowrap">{tr("写作助手")}</span>
      {chapterTitle ? (
        <span className="flex-1 min-w-0 text-[11px] text-ink-4 truncate dark:text-ink-3">
          · {chapterTitle}
        </span>
      ) : null}
    </div>
  );
}

function HeaderTools({ noProvider, onCompare, onHistory, onClose }: {
  noProvider: boolean;
  onCompare: () => void;
  onHistory: () => void;
  onClose?: () => void;
}) {
  const tr = useT();
  const tools = [
    { key: "compare", label: tr("多模型对比"), icon: <Columns2 className="size-4" />, run: onCompare },
    { key: "history", label: tr("历史会话"), icon: <MessagesSquare className="size-4" />, run: onHistory },
    { key: "settings", label: tr("模型与 API Key 设置"), icon: <Settings2 className="size-4" />, run: () => openSettingsDialog("providers") },
  ];
  return (
    <div className="items-center flex gap-1 ml-auto shrink-0">
      {noProvider ? (
        <Link
          href="/settings"
          onClick={openProviders}
          title={tr("还没有可用的 AI 模型，去设置添加模型档位或启用离线演示")}
          className="gap-1 hidden items-center md:inline-flex rounded-full shrink-0 border bg-gold-soft border-gold/30 px-2 py-0.5 text-gold text-[10.5px] transition-opacity duration-150 hover:opacity-80"
        >
          <CircleAlert className="size-3" />
          {tr("未配置模型")}
        </Link>
      ) : null}
      {tools.map((tool) => (
        <Tooltip key={tool.key} label={tool.label} side="bottom" align="end">
          <IconButton label={tool.label} onClick={tool.run}>{tool.icon}</IconButton>
        </Tooltip>
      ))}
      {onClose ? (
        <IconButton onClick={onClose} label={tr("关闭 AI 面板")}>
          <X className="size-4" />
        </IconButton>
      ) : null}
    </div>
  );
}

function ProviderNotice() {
  const tr = useT();
  return (
    <div className="items-start flex gap-1.5 border-gold/20 border-t bg-gold-soft/60 leading-relaxed px-3 py-1.5 text-[11px] text-gold dark:bg-gold-soft/40">
      <CircleAlert className="mt-0.5 shrink-0 size-3" />
      <span className="flex-1 min-w-0">
        <span className="md:hidden">{tr("暂未配置 AI 模型，去设置添加")}</span>
        <span className="hidden md:inline">
          {tr("还没有可用的 AI 模型，发送会失败；请到「设置 → 模型服务」添加并启用模型档位，或启用离线演示模式。")}
        </span>
      </span>
      <Link href="/settings" onClick={openProviders} className="shrink-0 underline underline-offset-2 hover:opacity-80 transition-opacity duration-150">
        {tr("去设置")}
      </Link>
    </div>
  );
}

function tabCaption(tab: ChatTab, settings: AppSettings | null | undefined): string {
  const agent = resolveAgent(tab.agentId, settings);
  const custom = tab.title.trim();
  return custom && custom !== agent.name ? custom : localizedAgentName(agent);
}

function AgentTab({ tab, active, closable, settings, onSelect, onClose }: {
  tab: ChatTab;
  active: boolean;
  closable: boolean;
  settings: AppSettings | null | undefined;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
}) {
  const tr = useT();
  const label = tabCaption(tab, settings);
  return (
    <div
      aria-pressed={active}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(tab.key)}
      onKeyDown={(event) => onTabKey(event, tab.key, onSelect)}
      className={cn(
        "cursor-pointer gap-1 max-w-[148px] px-2 py-1 rounded-sm shrink-0 text-[12px] transition-colors duration-150 flex items-center group/tab border",
        active ? "bg-surface-2 border-line text-ink" : "border-transparent hover:bg-surface-2 text-ink-3 hover:text-ink-2",
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      {closable ? (
        <button
          type="button"
          aria-label={tr("关闭会话")}
          onClick={(event) => stopAndClose(event, tab.key, onClose)}
          className="opacity-0 rounded-sm text-ink-4 group-hover/tab:opacity-100 focus-visible:opacity-100 focus-visible:outline-accent transition-opacity duration-150 hover:text-danger dark:text-ink-3"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * AI 面板顶部标题栏、未配置模型提醒横幅与多会话 Tab 条。
 */
export function AiPanelHeader({
  chapterTitle,
  noProvider,
  onCompare,
  onHistory,
  onClose,
  tabs,
  activeKey,
  settings,
  onSelectTab,
  onCloseTab,
  onNewTab,
}: AiPanelHeaderProps) {
  const tr = useT();
  const atLimit = tabs.length >= MAX_SESSION_TABS;
  const newLabel = atLimit ? tr("最多同时打开 3 个会话") : tr("新建会话");

  return (
    <header className="shrink-0 border-line border-b">
      <div className="items-center flex gap-2 px-4 py-3">
        <HeaderBrand chapterTitle={chapterTitle} />
        <HeaderTools noProvider={noProvider} onCompare={onCompare} onHistory={onHistory} onClose={onClose} />
      </div>
      {noProvider ? <ProviderNotice /> : null}
      <div className="items-center flex gap-1 px-2 pb-1.5">
        <div className="flex-1 gap-1 items-center min-w-0 overflow-x-auto scroll-hide flex">
          {tabs.map((tab) => (
            <AgentTab
              key={tab.key}
              tab={tab}
              active={tab.key === activeKey}
              closable={tabs.length > 1}
              settings={settings}
              onSelect={onSelectTab}
              onClose={onCloseTab}
            />
          ))}
          <Tooltip label={newLabel}>
            <IconButton label={tr("新建会话")} size="sm" onClick={onNewTab} disabled={atLimit}>
              <Plus className="size-3.5" />
            </IconButton>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
