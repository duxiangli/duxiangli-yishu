"use client";

import type { ReactNode } from "react";
import { Sun, Moon, SunMoon, Type, Palette, Languages } from "lucide-react";
import { Card, Input, Segmented, Slider, Switch, useToast } from "@/components/ui/kit";
import { applyTheme, applyUiFont, UI_FONT_OPTIONS, type ThemeMode, type UiFont } from "@/lib/ui/theme";
import { translateFor, useT, useLocale, type Translate } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/app-locale";
import { isStandaloneApp } from "@/lib/app-mode";
import type { AppSettings } from "@/lib/types";

export type AppearanceSectionProps = {
  update: (patch: Partial<AppSettings>) => void;
  settings: AppSettings | undefined;
};

const MODE_CAPTION: Readonly<Record<ThemeMode, string>> = {
  system: "跟随系统外观",
  dark: "深色",
  light: "浅色",
};

type ThemeChoice = { caption: string; mode: ThemeMode; glyph: ReactNode };

const THEME_CHOICES: ReadonlyArray<ThemeChoice> = [
  { caption: "浅色", mode: "light", glyph: <Sun className="size-3.5" aria-hidden /> },
  { caption: "深色", mode: "dark", glyph: <Moon className="size-3.5" aria-hidden /> },
  { caption: "跟随系统", mode: "system", glyph: <SunMoon className="size-3.5" aria-hidden /> },
];

const SIZE_CAPTIONS: Readonly<Record<UiFont, string>> = { standard: "标准", large: "大", xlarge: "特大" };

const BEHAVIOR_SWITCHES: ReadonlyArray<{
  field: "autoSave" | "typewriterMode" | "focusMode";
  caption: string;
  note: string;
}> = [
  { field: "autoSave", caption: "自动保存", note: "停笔片刻后自动写入本地数据库" },
  { field: "typewriterMode", caption: "打字机模式", note: "光标始终保持在屏幕中部" },
  { field: "focusMode", caption: "专注模式", note: "隐藏侧栏，只留正文" },
];

function SettingGroup({ caption, glyph, tr, children }: {
  caption: string;
  glyph?: ReactNode;
  tr: Translate;
  children: ReactNode;
}) {
  return (
    <Card className="p-4">
      <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
        {glyph}
        <span>{tr(caption)}</span>
      </h3>
      {children}
    </Card>
  );
}

function ThemeSegmented({ current, tr, onPick }: { current: ThemeMode; tr: Translate; onPick: (mode: ThemeMode) => void }) {
  return (
    <Segmented
      value={current}
      onChange={(raw) => onPick(raw === "dark" || raw === "system" ? raw : "light")}
      options={THEME_CHOICES.map((choice) => ({
        value: choice.mode,
        label: (
          <span className="flex items-center gap-1.5">
            {choice.glyph}
            {tr(choice.caption)}
          </span>
        ),
      }))}
    />
  );
}

export function AppearanceSection(props: AppearanceSectionProps) {
  const { settings, update } = props;
  const tr = useT();
  const locale = useLocale();
  const { toast } = useToast();
  if (settings === undefined) return null;

  const switchTheme = (next: ThemeMode) => {
    applyTheme(next, true);
    update({ theme: next });
    const caption = tr(MODE_CAPTION[next]);
    toast({ tone: "success", description: caption, title: tr("主题已切换") });
  };

  const switchLocale = (raw: string) => {
    const next = raw === "en" ? "en" : "zh";
    if (next === locale) return;
    setAppLocale(next);
    const label = next === "en" ? "English" : translateFor(next, "中文");
    toast({ tone: "success", description: label, title: translateFor(next, "语言已切换") });
  };

  const switchSize = (raw: string) => {
    const picked = UI_FONT_OPTIONS.find((option) => option === raw);
    const finished = picked === "large" || picked === "xlarge" || picked === "standard";
    if (!finished || picked === undefined) return;
    applyUiFont(picked, true);
    update({ uiFont: picked });
  };

  const currentSize = settings.uiFont ?? "standard";
  const autoDelay = (settings.autoSaveDelayMs / 1000).toFixed(1);

  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <h2 className="font-serif text-[19px] text-ink">{tr("外观")}</h2>
        <p className="text-[12px] leading-6 text-ink-3">
          {tr("主题与写作行为都在这里；正文字体与留白在「编辑器」里调。改动即时生效并自动保存。")}
        </p>
      </header>

      <SettingGroup caption="主题" glyph={<Palette aria-hidden className="size-3.5 text-ink-4" />} tr={tr}>
        <div className="mt-3">
          <ThemeSegmented current={settings.theme} tr={tr} onPick={switchTheme} />
        </div>
        <p className="mt-2 text-[11px] text-ink-3">
          {tr("浅色清爽，深色降低亮度；跟随系统会随操作系统切换。")}
        </p>
      </SettingGroup>

      {isStandaloneApp() ? (
        <SettingGroup caption="界面语言" glyph={<Languages aria-hidden className="size-3.5 text-ink-4" />} tr={tr}>
          <div className="mt-3">
            <Segmented
              value={locale}
              onChange={switchLocale}
              options={[
                { value: "zh", label: tr("中文") },
                { value: "en", label: "English" },
              ]}
            />
          </div>
          <p className="mt-1.5 text-[11px] leading-5 text-ink-4">
            {tr("独立版界面语言即时生效；书稿内容不会被翻译。")}
          </p>
        </SettingGroup>
      ) : null}

      <SettingGroup caption="界面字号" glyph={<Type aria-hidden className="size-3.5 text-ink-4" />} tr={tr}>
        <div className="mt-3">
          <Segmented
            value={currentSize}
            onChange={switchSize}
            options={UI_FONT_OPTIONS.map((size) => ({ value: size, label: tr(SIZE_CAPTIONS[size]) }))}
          />
        </div>
        <p className="mt-2 text-[11px] text-ink-3">
          {tr("只放大左栏、菜单与列表等界面文字；正文字号仍在「编辑器」里调。")}
        </p>
      </SettingGroup>

      <SettingGroup caption="写作行为" tr={tr}>
        <div className="mt-3 space-y-3.5">
          <div className="grid gap-x-6 gap-y-3 @min-[640px]/settings:grid-cols-2">
            {BEHAVIOR_SWITCHES.map((item) => (
              <Switch
                key={item.field}
                checked={Boolean(settings[item.field])}
                onChange={(checked) => update({ [item.field]: checked })}
                label={tr(item.caption)}
                hint={tr(item.note)}
              />
            ))}
          </div>

          <Slider
            min={400}
            max={3000}
            step={100}
            label={tr("自动保存延迟")}
            value={settings.autoSaveDelayMs}
            disabled={!settings.autoSave}
            hint={tr("{seconds} 秒", { seconds: autoDelay })}
            onChange={(delay) => update({ autoSaveDelayMs: delay })}
          />

          <div className="max-w-xs">
            <Input
              type="number"
              min={0}
              max={50000}
              step={500}
              label={tr("每日字数目标")}
              value={String(settings.dailyWordGoal)}
              hint={tr("用于今日进度提醒")}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                update({ dailyWordGoal: Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0 });
              }}
            />
          </div>
        </div>
      </SettingGroup>
    </div>
  );
}
