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

  return (
    <header className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-lg border border-accent/15 bg-accent/6 text-accent">
            <Cpu className="size-3.5" />
          </span>
          <span className="shrink-0 whitespace-nowrap font-serif text-[14px] text-ink">{tr("写作助手")}</span>
          {chapterTitle ? (
            <span className="min-w-0 flex-1 truncate text-[11px] text-ink-4 dark:text-ink-3">
              · {chapterTitle}
            </span>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {noProvider ? (
            <Link
              href="/settings"
              onClick={(event) => {
                event.preventDefault();
                openSettingsDialog("providers");
              }}
              title={tr("还没有可用的 AI 模型，去设置添加模型档位或启用离线演示")}
              className="hidden shrink-0 items-center gap-1 rounded-full border border-gold/30 bg-gold-soft px-2 py-0.5 text-[10.5px] text-gold transition-opacity duration-150 hover:opacity-80 md:inline-flex"
            >
              <CircleAlert className="size-3" />
              {tr("未配置模型")}
            </Link>
          ) : null}
          <Tooltip label={tr("多模型对比")} side="bottom" align="end">
            <IconButton label={tr("多模型对比")} onClick={onCompare}>
              <Columns2 className="size-4" />
            </IconButton>
          </Tooltip>
          <Tooltip label={tr("历史会话")} side="bottom" align="end">
            <IconButton label={tr("历史会话")} onClick={onHistory}>
              <MessagesSquare className="size-4" />
            </IconButton>
          </Tooltip>
          <Tooltip label={tr("模型与 API Key 设置")} side="bottom" align="end">
            <IconButton label={tr("模型与 API Key 设置")} onClick={() => openSettingsDialog("providers")}>
              <Settings2 className="size-4" />
            </IconButton>
          </Tooltip>
          {onClose ? (
            <IconButton label={tr("关闭 AI 面板")} onClick={onClose}>
              <X className="size-4" />
            </IconButton>
          ) : null}
        </div>
      </div>

      {noProvider ? (
        <div className="flex items-start gap-1.5 border-t border-gold/20 bg-gold-soft/60 px-3 py-1.5 text-[11px] leading-relaxed text-gold dark:bg-gold-soft/40">
          <CircleAlert className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0 flex-1">
            {/* 窄屏只留一句：抽屉里不再出现第二处、第三处同义警告 */}
            <span className="md:hidden">{tr("暂未配置 AI 模型，去设置添加")}</span>
            <span className="hidden md:inline">
              {tr("还没有可用的 AI 模型，发送会失败；请到「设置 → 模型服务」添加并启用模型档位，或启用离线演示模式。")}
            </span>
          </span>
          <Link
            href="/settings"
            onClick={(event) => {
              event.preventDefault();
              openSettingsDialog("providers");
            }}
            className="shrink-0 underline underline-offset-2 transition-opacity duration-150 hover:opacity-80"
          >
            {tr("去设置")}
          </Link>
        </div>
      ) : null}

      <div className="flex items-center gap-1 px-2 pb-1.5">
        <div className="scroll-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const active = tab.key === activeKey;
            const tabAgent = resolveAgent(tab.agentId, settings);
            const rawLabel = tab.title.trim();
            const label = rawLabel && rawLabel !== tabAgent.name ? rawLabel : localizedAgentName(tabAgent);
            return (
              <div
                key={tab.key}
                role="button"
                tabIndex={0}
                aria-pressed={active}
                onClick={() => onSelectTab(tab.key)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectTab(tab.key);
                  }
                }}
                className={cn(
                  "group/tab flex max-w-[148px] shrink-0 cursor-pointer items-center gap-1 rounded-sm border px-2 py-1 text-[12px] transition-colors duration-150",
                  active ? "border-line bg-surface-2 text-ink" : "border-transparent text-ink-3 hover:bg-surface-2 hover:text-ink-2",
                )}
              >
                <span className="min-w-0 truncate">{label}</span>
                {tabs.length > 1 ? (
                  <button
                    type="button"
                    aria-label={tr("关闭会话")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onCloseTab(tab.key);
                    }}
                    className="rounded-sm text-ink-4 opacity-0 transition-opacity duration-150 hover:text-danger group-hover/tab:opacity-100 dark:text-ink-3"
                  >
                    <X className="size-3" />
                  </button>
                ) : null}
              </div>
            );
          })}
          <Tooltip label={tabs.length >= MAX_SESSION_TABS ? tr("最多同时打开 3 个会话") : tr("新建会话")}>
            <IconButton label={tr("新建会话")} size="sm" onClick={onNewTab} disabled={tabs.length >= MAX_SESSION_TABS}>
              <Plus className="size-3.5" />
            </IconButton>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
