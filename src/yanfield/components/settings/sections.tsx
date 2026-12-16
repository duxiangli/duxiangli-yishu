"use client";

import * as React from "react";
import { BookOpen, Bot, Cloud, Cpu, Database, Info, Palette, PlugZap, RefreshCw, ScrollText, SlidersHorizontal, TriangleAlert, Type } from "lucide-react";
import { Button, Spinner, useMounted } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { isDesktopApp } from "@/lib/app-mode";
import { isLocalModeActive } from "@/lib/mobile/hub-connection";
import type { AppSettings } from "@/lib/types";
import { AboutSection } from "./AboutSection";
import { AgentSection } from "./AgentSection";
import { AppearanceSection } from "./AppearanceSection";
import { CloudSyncSection } from "./CloudSyncSection";
import { ContextSection } from "./ContextSection";
import { DataSection } from "./DataSection";
import { EditorSection } from "./EditorSection";
import { McpSection } from "./McpSection";
import { MemeDictSection } from "./MemeDictSection";
import { PresetsSection } from "./PresetsSection";
import { ProvidersSection } from "./ProvidersSection";
import type { SettingsEditor } from "./useSettingsEditor";

export type SettingsSectionKey = "providers" | "presets" | "agents" | "mcp" | "context" | "editor" | "appearance" | "data" | "cloudSync" | "memeDict" | "about";

export interface SettingsSectionMeta {
  key: SettingsSectionKey;
  label: string;
  description: string;
  standaloneDescription?: string;
  icon: React.ReactNode;
  desktopOnly?: boolean;
}

type Glyph = React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
const mark = (Glyph: Glyph) => React.createElement(Glyph, { className: "size-3.5", "aria-hidden": true });

interface SectionBlueprint {
  key: SettingsSectionKey;
  label: string;
  description: string;
  glyph: Glyph;
  standaloneDescription?: string;
  desktopOnly?: boolean;
}

const BLUEPRINTS: SectionBlueprint[] = [
  { key: "providers", label: "模型服务", description: "混合模型连接与多平台模型档位", standaloneDescription: "多平台模型档位与本地推理服务", glyph: Cpu },
  { key: "presets", label: "提示词预设", description: "白盒提示词，可改可恢复", glyph: ScrollText },
  { key: "agents", label: "智能体", description: "人设、职责与提示词要求", glyph: Bot },
  { key: "mcp", label: "MCP", description: "本地 stdio 工具服务", glyph: PlugZap },
  { key: "context", label: "AI 与上下文", description: "素材开关与 token 预算", glyph: SlidersHorizontal },
  { key: "editor", label: "编辑器", description: "字体、排版与编辑显示", glyph: Type },
  { key: "appearance", label: "外观", description: "主题与界面偏好", glyph: Palette },
  { key: "memeDict", label: "梗库词典", description: "配置、调试与宽屏查词", glyph: BookOpen },
  { key: "data", label: "数据", description: "备份、导出、导入书稿", glyph: Database },
  { key: "cloudSync", label: "云端同步与手机端", description: "本地/云端双模式切换、镜像冷备与手机配对", glyph: Cloud, desktopOnly: true },
  { key: "about", label: "关于", description: "版本、许可证与致谢", glyph: Info },
];

export const SETTINGS_SECTIONS: SettingsSectionMeta[] = BLUEPRINTS.map((entry) => ({
  key: entry.key,
  label: entry.label,
  description: entry.description,
  ...(entry.standaloneDescription ? { standaloneDescription: entry.standaloneDescription } : {}),
  ...(entry.desktopOnly ? { desktopOnly: true } : {}),
  icon: mark(entry.glyph),
}));

const KEY_SET = new Set<string>(SETTINGS_SECTIONS.map((entry) => entry.key));

export function isSettingsSectionKey(value: string): value is SettingsSectionKey {
  return KEY_SET.has(value);
}

const LOCAL_HIDDEN = new Set<SettingsSectionKey>(["agents", "mcp", "memeDict", "data", "presets"]);

export function useVisibleSettingsSections(): SettingsSectionMeta[] {
  const mounted = useMounted();
  return React.useMemo(() => {
    const desktop = mounted && isDesktopApp();
    const local = isLocalModeActive();
    return SETTINGS_SECTIONS.filter((entry) => {
      if (entry.desktopOnly && !desktop) return false;
      return !(local && LOCAL_HIDDEN.has(entry.key));
    });
  }, [mounted]);
}

export function SettingsSectionContent(props: {
  active: SettingsSectionKey;
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
  saveSettings: () => Promise<void>;
  novelId?: string | null;
  chapterId?: string | null;
  onCloseDialog?: () => void;
}) {
  const { active, settings, update, saveSettings, novelId, chapterId, onCloseDialog } = props;
  switch (active) {
    case "providers": return <ProvidersSection settings={settings} update={update} />;
    case "presets": return <PresetsSection />;
    case "agents": return <AgentSection settings={settings} update={update} />;
    case "mcp": return <McpSection />;
    case "context": return <ContextSection settings={settings} update={update} />;
    case "editor": return <EditorSection settings={settings} update={update} />;
    case "appearance": return <AppearanceSection settings={settings} update={update} />;
    case "memeDict": return <MemeDictSection settings={settings} update={update} novelId={novelId} chapterId={chapterId} onCloseDialog={onCloseDialog} />;
    case "data": return <DataSection saveSettings={saveSettings} />;
    case "cloudSync": return <CloudSyncSection />;
    case "about": return <AboutSection />;
    default: return null;
  }
}

const clockTime = (value: number): string => {
  const at = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return [at.getHours(), at.getMinutes(), at.getSeconds()].map(pad).join(":");
};

export function SettingsSaveStatus({ editor }: { editor: SettingsEditor }) {
  const tr = useT();
  if (editor.saveError) {
    return (
      <span className="items-center gap-1.5 text-[11.5px] text-danger flex">
        <TriangleAlert className="size-3.5" aria-hidden />{tr("保存失败")}
        <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3" />} onClick={() => void editor.saveNow()}>{tr("重试")}</Button>
      </span>
    );
  }
  if (editor.saving) {
    return <span className="items-center gap-1.5 text-[11.5px] text-ink-3 flex"><Spinner size="sm" />{tr("保存中…")}</span>;
  }
  if (editor.dirty) {
    return (
      <span className="items-center gap-1.5 text-[11.5px] text-gold flex">
        <span className="rounded-full bg-gold size-1.5" aria-hidden />{tr("有未保存的改动")}
      </span>
    );
  }
  return (
    <span className="text-ink-3 text-[11.5px]">
      {editor.lastSavedAt ? tr("已保存 · {clock}", { clock: clockTime(editor.lastSavedAt) }) : tr("改动会自动保存")}
    </span>
  );
}
