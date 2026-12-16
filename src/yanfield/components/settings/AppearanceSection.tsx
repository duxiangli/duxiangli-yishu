"use client";

import type { ReactNode } from "react";
import { Languages, Moon, Palette, Sun, SunMoon, Type } from "lucide-react";
import { Card, Input, Segmented, Slider, Switch, useToast } from "@/components/ui/kit";
import { setAppLocale } from "@/lib/i18n/app-locale";
import { translateFor, useLocale, useT, type Translate } from "@/lib/i18n";
import { isStandaloneApp } from "@/lib/app-mode";
import { UI_FONT_OPTIONS, applyTheme, applyUiFont, type ThemeMode, type UiFont } from "@/lib/ui/theme";
import type { AppSettings } from "@/lib/types";

export interface AppearanceSectionProps { settings: AppSettings | undefined; update: (patch: Partial<AppSettings>) => void; }

const THEMES: { mode: ThemeMode; title: string; mark: ReactNode }[] = [
  { mode: "light", title: "宣纸", mark: <Sun className="size-3.5" aria-hidden /> },
  { mode: "dark", title: "夜航", mark: <Moon className="size-3.5" aria-hidden /> },
  { mode: "system", title: "跟随系统", mark: <SunMoon className="size-3.5" aria-hidden /> },
];
const FONT_TEXT: Record<UiFont, string> = { standard: "标准", large: "大", xlarge: "特大" };

function Block({ title, icon, children, tr }: { title: string; icon?: ReactNode; children: ReactNode; tr: Translate }) {
  return (
    <Card className="p-4">
      <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">{icon}<span>{tr(title)}</span></h3>
      {children}
    </Card>
  );
}

function ThemePicker({ current, tr, onPick }: { current: ThemeMode; tr: Translate; onPick: (mode: ThemeMode) => void }) {
  return (
    <Segmented
      value={current}
      onChange={(raw) => onPick(raw === "dark" || raw === "system" ? raw : "light")}
      options={THEMES.map((item) => ({ value: item.mode, label: <span className="flex items-center gap-1.5">{item.mark}{tr(item.title)}</span> }))}
    />
  );
}

export function AppearanceSection({ settings, update }: AppearanceSectionProps) {
  const tr = useT();
  const locale = useLocale();
  const box = useToast();
  if (!settings) return null;

  const chooseTheme = (mode: ThemeMode) => {
    applyTheme(mode, true);
    update({ theme: mode });
    box.toast({ title: tr("主题已切换"), description: mode === "system" ? tr("跟随系统外观") : mode === "dark" ? tr("夜航") : tr("宣纸"), tone: "success" });
  };

  const changeLocale = (raw: string) => {
    const next = raw === "en" ? "en" : "zh";
    if (next === locale) return;
    setAppLocale(next);
    box.toast({ title: translateFor(next, "语言已切换"), description: next === "en" ? "English" : translateFor(next, "中文"), tone: "success" });
  };

  const changeSize = (raw: string) => {
    if (raw !== "standard" && raw !== "large" && raw !== "xlarge") return;
    applyUiFont(raw, true);
    update({ uiFont: raw });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-ink">{tr("外观")}</h2>
        <p className="mt-1 text-[12px] leading-6 text-ink-3">{tr("主题与写作行为偏好都在这里；正文字体、字号与页面留白在「编辑器」里调整。所有改动即时生效并自动保存。")}</p>
      </div>

      <Block title="主题" icon={<Palette className="size-3.5 text-ink-3" aria-hidden />} tr={tr}>
        <div className="mt-3"><ThemePicker current={settings.theme} tr={tr} onPick={chooseTheme} /></div>
        <p className="mt-2 text-[11px] text-ink-3">{tr("宣纸是暖白纸感，夜航是低亮度深色；跟随系统会随操作系统切换。")}</p>
      </Block>

      {isStandaloneApp() ? (
        <Block title="界面语言" icon={<Languages className="size-3.5 text-ink-3" aria-hidden />} tr={tr}>
          <div className="mt-3">
            <Segmented value={locale} onChange={changeLocale} options={[{ value: "zh", label: tr("中文") }, { value: "en", label: "English" }]} />
          </div>
          <p className="mt-2 text-[11px] text-ink-3">{tr("独立版界面语言即时生效；书稿内容不会被翻译。")}</p>
        </Block>
      ) : null}

      <Block title="界面字号" icon={<Type className="size-3.5 text-ink-3" aria-hidden />} tr={tr}>
        <div className="mt-3">
          <Segmented value={settings.uiFont ?? "standard"} onChange={changeSize} options={UI_FONT_OPTIONS.map((size) => ({ value: size, label: tr(FONT_TEXT[size]) }))} />
        </div>
        <p className="mt-2 text-[11px] text-ink-3">{tr("只放大左栏、菜单、列表这些界面文字；正文的字号仍在「编辑器」里调。")}</p>
      </Block>

      <Block title="写作行为" tr={tr}>
        <div className="mt-3 space-y-4">
          <div className="grid gap-x-6 gap-y-3 @min-[640px]/settings:grid-cols-2">
            <Switch checked={settings.autoSave} onChange={(checked) => update({ autoSave: checked })} label={tr("自动保存")} hint={tr("停笔片刻后自动写入本地数据库")} />
            <Switch checked={settings.typewriterMode} onChange={(checked) => update({ typewriterMode: checked })} label={tr("打字机模式")} hint={tr("光标始终保持在屏幕中部")} />
            <Switch checked={settings.focusMode} onChange={(checked) => update({ focusMode: checked })} label={tr("专注模式")} hint={tr("隐藏侧栏，只留正文")} />
          </div>
          <Slider
            label={tr("自动保存延迟")} min={400} max={3000} step={100} value={settings.autoSaveDelayMs}
            hint={tr("{seconds} 秒", { seconds: (settings.autoSaveDelayMs / 1000).toFixed(1) })}
            disabled={!settings.autoSave} onChange={(delay) => update({ autoSaveDelayMs: delay })}
          />
          <div className="max-w-xs">
            <Input
              label={tr("每日字数目标")} type="number" min={0} max={50000} step={500}
              value={String(settings.dailyWordGoal)} hint={tr("用于书架与概览的今日进度提醒")}
              onChange={(event) => {
                const n = Number(event.target.value);
                update({ dailyWordGoal: Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0 });
              }}
            />
          </div>
        </div>
      </Block>
    </div>
  );
}
