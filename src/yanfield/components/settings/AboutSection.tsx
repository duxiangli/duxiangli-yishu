"use client";

import * as React from "react";
import { ExternalLink, Info, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { InkstoneMark } from "@/components/brand/InkstoneMark";
import { Badge, Button, Card, Switch } from "@/components/ui/kit";
import { GITHUB_URL, DOCS_URL, ISSUES_URL, VERSION } from "@/components/landing/constants";
import { BUILD_STAMP } from "@/lib/build-info";
import { useT } from "@/lib/i18n";
import { getDesktopBridge, isDesktopApp, isStandaloneApp, type DesktopBridgeInfo, type DesktopUpdateResult } from "@/lib/app-mode";

const STACK = ["DeepSeek Harness", "React", "TypeScript", "Tailwind CSS v4", "TipTap", "SQLite", "lucide-react"];

/** build 脚本写的是 UTC 时间，展示成本地时间更好核对。 */
function buildStampLabel(stamp: string): string {
  const parsed = Date.parse(stamp);
  if (Number.isNaN(parsed)) return stamp;
  return new Date(parsed).toLocaleString("zh-CN", { hour12: false });
}

const CREDITS = [
  { name: "React", note: "写作台界面" },
  { name: "TipTap", note: "沉浸式块级编辑器" },
  { name: "Tailwind CSS", note: "设计 token 与排版系统" },
  { name: "lucide-react", note: "图标" },
  { name: "node:sqlite", note: "零依赖本地数据库" },
  { name: "所有开源作者", note: "以及每一位愿意把故事写下去的人" },
];

export function AboutSection() {
  const tr = useT();
  const [desktopInfo, setDesktopInfo] = React.useState<DesktopBridgeInfo | null>(null);
  const [updateBusy, setUpdateBusy] = React.useState(false);
  const [updateMessage, setUpdateMessage] = React.useState("");

  React.useEffect(() => {
    if (!isDesktopApp()) return;
    void getDesktopBridge()?.getInfo().then(setDesktopInfo).catch(() => undefined);
  }, []);

  async function setAutoCheckUpdates(enabled: boolean) {
    const bridge = getDesktopBridge();
    if (!bridge || updateBusy) return;
    setUpdateBusy(true);
    setUpdateMessage("");
    try {
      const result = await bridge.setAutoCheckUpdates(enabled);
      if (!result.ok) throw new Error(result.error || tr("更新设置保存失败"));
      setDesktopInfo((current) => current ? { ...current, autoCheckUpdates: result.autoCheckUpdates } : current);
    } catch (error) {
      setUpdateMessage(error instanceof Error ? error.message : tr("更新设置保存失败"));
    } finally {
      setUpdateBusy(false);
    }
  }

  function describeUpdateResult(result: DesktopUpdateResult): string {
    if (result.status === "offline") return tr("当前处于离线状态，无法连接更新服务器。");
    if (result.status === "up-to-date") return tr("当前已是最新版本。");
    if (result.status === "update-available") return tr("发现新版本 {version}", { version: result.version ?? "" });
    if (result.status === "unsupported") return tr("开发构建不接入更新通道；打包发布后此处会检查 GitHub Releases。");
    return tr("暂时无法检查更新，请稍后重试。");
  }

  async function checkForUpdates() {
    const bridge = getDesktopBridge();
    if (!bridge || updateBusy) return;
    setUpdateBusy(true);
    setUpdateMessage("");
    try {
      const result = await bridge.checkForUpdates();
      setUpdateMessage(describeUpdateResult(result));
    } catch (error) {
      setUpdateMessage(error instanceof Error ? error.message : tr("暂时无法检查更新，请稍后重试。"));
    } finally {
      setUpdateBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-ink">{tr("关于")}</h2>
        <p className="mt-1 text-[12px] leading-6 text-ink-3">{isStandaloneApp()
          ? tr("易书是本地运行的长篇写作台。书稿留在本机，模型用你配置的 DeepSeek 或本地推理服务。")
          : tr("易书是 DeepSeek Harness 里的写作台。书稿留在本机，模型用当前 profile 里已经配好的服务。")}</p>
        {isStandaloneApp() ? (
          <p className="mt-1 text-[11.5px] leading-6 text-ink-3">
            {tr("默认零后台外联；仅在你主动使用云端模型、手动检查更新或打开外部链接时发起网络请求。")}
          </p>
        ) : null}
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <InkstoneMark className="size-9" />
          <div>
            <p className="font-serif text-[15px] text-ink">{tr("易书 Yishu")}</p>
            <p className="font-mono text-[10.5px] text-ink-3">{VERSION} · {tr("不可商用")}</p>
          </div>
          <Badge tone="jade">{tr("源码公开")}</Badge>
          <Badge tone="gold">{tr("本地优先")}</Badge>
        </div>
        <dl className="mt-3.5 space-y-2 border-t border-line pt-3 text-[12px]">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-3">{tr("仓库")}</dt>
            <dd>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-accent link-underline"
              >
                {GITHUB_URL.replace("https://", "")}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-3">{tr("文档")}</dt>
            <dd>
              <a href={DOCS_URL} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-accent link-underline">
                {tr("使用说明")}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-3">{tr("问题反馈")}</dt>
            <dd>
              <a href={ISSUES_URL} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-accent link-underline">
                GitHub Issues
                <ExternalLink className="size-3" aria-hidden />
              </a>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-3">{tr("构建")}</dt>
            <dd className="font-mono text-[11px] text-ink-2">{buildStampLabel(BUILD_STAMP)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-3">{tr("许可证")}</dt>
            <dd className="text-ink-2">{tr("PolyForm Noncommercial 1.0.0 · 可自己用、修改与分享，不可商用")}</dd>
          </div>
        </dl>
      </Card>

      {desktopInfo ? (
        <Card className="p-4">
          <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <RefreshCw className="size-3.5 text-ink-3" aria-hidden />
            {tr("离线与更新")}
          </h3>
          <div className="mt-3 space-y-3">
            <Switch
              checked={desktopInfo.autoCheckUpdates}
              disabled={updateBusy}
              label={tr("启动时自动检查更新")}
              hint={tr("默认关闭以保持纯本地离线；开启后仅在启动时检查，离线自动跳过。")}
              onChange={(checked) => void setAutoCheckUpdates(checked)}
            />
            <Button variant="secondary" size="sm" icon={<RefreshCw className="size-3.5" />} loading={updateBusy} onClick={() => void checkForUpdates()}>
              {tr("检查更新")}
            </Button>
            {updateMessage ? <p role="status" className="text-[11.5px] leading-6 text-ink-2">{updateMessage}</p> : null}
          </div>
        </Card>
      ) : null}

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          <ShieldCheck className="size-3.5 text-ink-3" aria-hidden />
          {tr("你的数据属于你")}
        </h3>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("书稿与设定只保存在本机 SQLite；API Key 不进入书稿数据库，没有账号、没有云端同步、没有遥测。")}{" "}
          {tr("停服后可以整库备份或迁移到另一台电脑；迁移后请在目标环境重新配置 API Key，并勿将数据库或凭据库提交到公开仓库。")}
        </p>
      </Card>

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          <Info className="size-3.5 text-ink-3" aria-hidden />
          {tr("技术栈")}
        </h3>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {STACK.map((item) => (
            <span key={item} className="rounded-sm border border-line bg-surface-2 px-2 py-0.5 font-mono text-[10.5px] text-ink-3">
              {item}
            </span>
          ))}
        </div>
      </Card>

      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          <Sparkles className="size-3.5 text-ink-3" aria-hidden />
          {tr("致谢")}
        </h3>
        <ul className="mt-2.5 grid gap-1.5 @min-[640px]/settings:grid-cols-2">
          {CREDITS.map((credit) => (
            <li key={credit.name} className="text-[11.5px] text-ink-3">
              <span className="text-ink-2">{tr(credit.name)}</span>
              <span className="text-ink-3"> — {tr(credit.note)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 border-t border-line pt-2.5 text-[11px] text-ink-3">
          {tr("若易书帮你把一本书写完，欢迎回仓库点一颗星，或提交你改好的提示词。")}
        </p>
      </Card>
    </div>
  );
}
