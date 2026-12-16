"use client";

import * as React from "react";
import { ExternalLink, Info, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { InkstoneMark } from "@/components/brand/InkstoneMark";
import { Badge, Button, Card, Switch } from "@/components/ui/kit";
import { DOCS_URL, GITHUB_URL, ISSUES_URL, VERSION } from "@/components/landing/constants";
import { BUILD_STAMP } from "@/lib/build-info";
import { useT, type Translate } from "@/lib/i18n";
import { getDesktopBridge, isDesktopApp, isStandaloneApp, type DesktopBridgeInfo, type DesktopUpdateResult } from "@/lib/app-mode";

const TECH_STACK = ["Electron", "React", "TypeScript", "Tailwind CSS v4", "TipTap", "SQLite", "lucide-react"];
const CREDIT_ROWS: [string, string][] = [
  ["React", "写作台界面"],
  ["TipTap", "沉浸式块级编辑器"],
  ["Tailwind CSS", "设计 token 与排版系统"],
  ["lucide-react", "图标"],
  ["node:sqlite", "零依赖本地数据库"],
  ["所有开源作者", "以及每一位愿意把故事写下去的人"],
];

function readableStamp(raw: string, locale: string): string {
  const time = Date.parse(raw);
  return Number.isNaN(time) ? raw : new Date(time).toLocaleString(locale, { hour12: false });
}

function updateOutcome(result: DesktopUpdateResult, tr: Translate): string {
  const map: Partial<Record<DesktopUpdateResult["status"], string>> = {
    offline: tr("当前处于离线状态，无法连接更新服务器。"),
    "up-to-date": tr("当前已是最新版本。"),
    "update-available": tr("发现新版本 {version}", { version: result.version ?? "" }),
    unsupported: tr("开发构建不接入更新通道；打包发布后此处会检查 GitHub Releases。"),
  };
  return map[result.status] ?? tr("暂时无法检查更新，请稍后重试。");
}

function ExternalAnchor({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-accent link-underline">
      {children}<ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

function InfoRows({ tr }: { tr: Translate }) {
  const rows: { name: string; body: React.ReactNode }[] = [
    { name: tr("仓库"), body: <ExternalAnchor href={GITHUB_URL}>{GITHUB_URL.replace("https://", "")}</ExternalAnchor> },
    { name: tr("文档"), body: <ExternalAnchor href={DOCS_URL}>{tr("使用说明")}</ExternalAnchor> },
    { name: tr("问题反馈"), body: <ExternalAnchor href={ISSUES_URL}>GitHub Issues</ExternalAnchor> },
    { name: tr("构建"), body: <span className="font-mono text-[11px] text-ink-2">{readableStamp(BUILD_STAMP, "zh-CN")}</span> },
    { name: tr("许可证"), body: tr("PolyForm Noncommercial 1.0.0 · 可自己用、修改与分享，不可商用") },
  ];
  return (
    <dl className="mt-3.5 space-y-2 border-t border-line pt-3 text-[12px]">
      {rows.map((row) => (
        <div key={row.name} className="flex items-center justify-between gap-3">
          <dt className="text-ink-3">{row.name}</dt><dd className="text-ink-2">{row.body}</dd>
        </div>
      ))}
    </dl>
  );
}

function CreditList({ tr }: { tr: Translate }) {
  return (
    <ul className="mt-2.5 grid gap-1.5 @min-[640px]/settings:grid-cols-2">
      {CREDIT_ROWS.map(([name, note]) => (
        <li key={name} className="text-[11.5px] text-ink-3">
          <span className="text-ink-2">{tr(name)}</span><span className="text-ink-3"> — {tr(note)}</span>
        </li>
      ))}
    </ul>
  );
}

export function AboutSection() {
  const tr = useT();
  const [desktopInfo, setDesktopInfo] = React.useState<DesktopBridgeInfo | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState("");

  React.useEffect(() => {
    if (!isDesktopApp()) return;
    void getDesktopBridge()?.getInfo().then(setDesktopInfo).catch(() => undefined);
  }, []);

  const toggleAutoCheck = async (enabled: boolean) => {
    const bridge = getDesktopBridge();
    if (!bridge || busy) return;
    setBusy(true); setNotice("");
    const result = await bridge.setAutoCheckUpdates(enabled).catch((error: unknown) => ({
      ok: false as const, error: error instanceof Error ? error.message : tr("更新设置保存失败"), autoCheckUpdates: enabled,
    }));
    if (!result.ok) setNotice(result.error || tr("更新设置保存失败"));
    else setDesktopInfo((current) => (current ? { ...current, autoCheckUpdates: result.autoCheckUpdates } : current));
    setBusy(false);
  };

  const runUpdateCheck = async () => {
    const bridge = getDesktopBridge();
    if (!bridge || busy) return;
    setBusy(true); setNotice("");
    try {
      setNotice(updateOutcome(await bridge.checkForUpdates(), tr));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : tr("暂时无法检查更新，请稍后重试。"));
    } finally {
      setBusy(false);
    }
  };

  const blurb = isStandaloneApp()
    ? tr("易书是本地运行的长篇写作台。书稿留在本机，模型用你配置的 DeepSeek 或本地推理服务。")
    : tr("易书是本地优先的长篇写作台，桌面端与浏览器独立版共用同一套书稿库。");

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-ink">{tr("关于")}</h2>
        <p className="mt-1 text-[12px] leading-6 text-ink-3">{blurb}</p>
        {isStandaloneApp() ? (
          <p className="mt-1 text-[11.5px] leading-6 text-ink-3">{tr("默认零后台外联；仅在你主动使用云端模型、手动检查更新或打开外部链接时发起网络请求。")}</p>
        ) : null}
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <InkstoneMark className="size-9" />
          <div><p className="font-serif text-[15px] text-ink">{tr("易书 Yishu")}</p><p className="font-mono text-[10.5px] text-ink-3">{VERSION} · {tr("不可商用")}</p></div>
          <Badge tone="jade">{tr("源码公开")}</Badge><Badge tone="gold">{tr("本地优先")}</Badge>
        </div>
        <InfoRows tr={tr} />
      </Card>

      {desktopInfo ? (
        <Card className="p-4">
          <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><RefreshCw className="size-3.5 text-ink-3" aria-hidden />{tr("离线与更新")}</h3>
          <div className="mt-3 space-y-3">
            <Switch checked={desktopInfo.autoCheckUpdates} disabled={busy} label={tr("启动时自动检查更新")} hint={tr("默认关闭以保持纯本地离线；开启后仅在启动时检查，离线自动跳过。")} onChange={(checked) => void toggleAutoCheck(checked)} />
            <Button variant="secondary" size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy} onClick={() => void runUpdateCheck()}>{tr("检查更新")}</Button>
            {notice ? <p role="status" className="text-[11.5px] leading-6 text-ink-2">{notice}</p> : null}
          </div>
        </Card>
      ) : null}

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><ShieldCheck className="size-3.5 text-ink-3" aria-hidden />{tr("你的数据属于你")}</h3>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("书稿与设定只保存在本机 SQLite；API Key 不进入书稿数据库，没有账号、没有云端同步、没有遥测。")}{" "}
          {tr("停服后可以整库备份或迁移到另一台电脑；迁移后请在目标环境重新配置 API Key，并勿将数据库或凭据库提交到公开仓库。")}
        </p>
      </Card>

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Info className="size-3.5 text-ink-3" aria-hidden />{tr("技术栈")}</h3>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {TECH_STACK.map((item) => <span key={item} className="rounded-sm border border-line bg-surface-2 px-2 py-0.5 font-mono text-[10.5px] text-ink-3">{item}</span>)}
        </div>
      </Card>

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Sparkles className="size-3.5 text-ink-3" aria-hidden />{tr("致谢")}</h3>
        <CreditList tr={tr} />
        <p className="mt-3 border-t border-line pt-2.5 text-[11px] text-ink-3">{tr("若易书帮你把一本书写完，欢迎回仓库点一颗星，或提交你改好的提示词。")}</p>
      </Card>
    </div>
  );
}
