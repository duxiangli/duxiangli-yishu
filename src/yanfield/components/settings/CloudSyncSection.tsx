"use client";

import * as React from "react";
import { Cloud, Copy, Eye, EyeOff, FolderOpen, HardDriveDownload, QrCode, RefreshCw, Smartphone, TriangleAlert } from "lucide-react";
import { Badge, Button, Card, Input, Spinner, Switch, useMounted, useToast } from "@/components/ui/kit";
import { getDesktopCloudBridge, type DesktopCloudBridge, type DesktopCloudSaveInput, type DesktopCloudState } from "@/lib/app-mode";
import { useLocale, useT } from "@/lib/i18n";
import { decodePairing } from "@/lib/pairing";
import { encodeQrSvg } from "@/lib/qr";
import { SyncConflictPanel } from "./SyncConflictPanel";

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

function describeTokenStorage(storage: DesktopCloudState["tokenStorage"], tr: (key: string) => string): string {
  if (storage === "os-keychain") return tr("访问令牌由系统凭据库加密保存");
  if (storage === "plaintext-fallback") return tr("当前系统不支持系统凭据库，访问令牌以明文保存在本机偏好文件");
  return tr("尚未保存访问令牌");
}

/**
 * 「云端同步与手机端」分区（桌面端专属）。
 * 纯浏览器环境没有桌面云端桥接时整块温和隐藏，不报错。
 */
export function CloudSyncSection() {
  const tr = useT();
  const locale = useLocale();
  const { toast } = useToast();
  const mounted = useMounted();
  const bridge = React.useMemo<DesktopCloudBridge | null>(
    () => (mounted ? getDesktopCloudBridge() : null),
    [mounted],
  );

  const [state, setState] = React.useState<DesktopCloudState | null>(null);
  const [hubUrl, setHubUrl] = React.useState("");
  const [token, setToken] = React.useState("");
  const [showToken, setShowToken] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [testMessage, setTestMessage] = React.useState<{ ok: boolean; message: string } | null>(null);
  const [switching, setSwitching] = React.useState(false);
  const [mirroring, setMirroring] = React.useState(false);
  const [pairingOpen, setPairingOpen] = React.useState(false);
  const [pairing, setPairing] = React.useState<string | null>(null);
  const [pairingError, setPairingError] = React.useState<string | null>(null);
  const [loadingPairing, setLoadingPairing] = React.useState(false);

  React.useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void bridge
      .getState()
      .then((next) => {
        if (cancelled || !next) return;
        setState(next);
        setHubUrl(next.hubUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const qrSvg = React.useMemo(() => {
    if (!pairing) return null;
    try {
      return encodeQrSvg(pairing, { margin: 3, dark: "#201d18", light: "#ffffff" });
    } catch {
      return null;
    }
  }, [pairing]);

  const pairingValid = React.useMemo(() => (pairing ? decodePairing(pairing) !== null : false), [pairing]);

  if (!bridge) return null;

  const saveConfig = async (patch: DesktopCloudSaveInput) => {
    const result = await bridge.saveConfig(patch);
    if (!result.ok) throw new Error(result.error || tr("保存连接配置失败"));
    if (result.state) {
      setState(result.state);
      setHubUrl(result.state.hubUrl);
    }
    return result.state;
  };

  const onSave = async () => {
    setSaving(true);
    try {
      await saveConfig(token.trim() ? { hubUrl, token } : { hubUrl });
      setToken("");
      setTestMessage(null);
      toast({ title: tr("连接配置已保存"), tone: "success" });
    } catch (cause) {
      toast({
        title: tr("保存连接配置失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const onTest = async () => {
    setTesting(true);
    setTestMessage(null);
    try {
      const result = await bridge.testConnection({ hubUrl, token: token.trim() || undefined });
      setTestMessage({ ok: result.ok, message: result.message });
    } catch (cause) {
      setTestMessage({
        ok: false,
        message: cause instanceof Error ? cause.message : tr("请稍后再试"),
      });
    } finally {
      setTesting(false);
    }
  };

  const onSwitchMode = async (next: "local" | "cloud") => {
    setSwitching(true);
    try {
      if (token.trim()) await saveConfig({ hubUrl, token });
      const result = await bridge.setMode(next);
      if (!result.ok) throw new Error(result.error || tr("切换模式失败"));
      toast({ title: tr("模式切换已发起，窗口正在重载"), tone: "success" });
    } catch (cause) {
      toast({
        title: tr("切换模式失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    } finally {
      setSwitching(false);
    }
  };

  const onMirrorNow = async () => {
    setMirroring(true);
    try {
      const result = await bridge.mirrorNow();
      if (result.state) setState(result.state);
      if (result.ok) toast({ title: tr("镜像已完成"), tone: "success" });
      else toast({ title: tr("镜像失败：{reason}", { reason: result.reason ?? tr("请稍后再试") }), tone: "error" });
    } catch (cause) {
      toast({
        title: tr("镜像失败：{reason}", { reason: cause instanceof Error ? cause.message : tr("请稍后再试") }),
        tone: "error",
      });
    } finally {
      setMirroring(false);
    }
  };

  const onOpenMirrorDirectory = async () => {
    try {
      const result = await bridge.openMirrorDirectory();
      if (!result.ok) throw new Error(result.error || tr("无法打开镜像文件夹"));
    } catch (cause) {
      toast({
        title: tr("无法打开镜像文件夹"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    }
  };

  const onTogglePairing = async () => {
    if (pairingOpen) {
      setPairingOpen(false);
      return;
    }
    setPairingOpen(true);
    if (pairing) return;
    setLoadingPairing(true);
    setPairingError(null);
    try {
      const result = await bridge.getPairing();
      if (result.ok && result.pairing) setPairing(result.pairing);
      else setPairingError(result.error ?? tr("无法生成配对串"));
    } catch (cause) {
      setPairingError(cause instanceof Error ? cause.message : tr("无法生成配对串"));
    } finally {
      setLoadingPairing(false);
    }
  };

  const onCopyPairing = async () => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing);
      toast({ title: tr("配对口令已复制"), tone: "success" });
    } catch {
      toast({ title: tr("复制失败"), tone: "error" });
    }
  };

  const isCloud = state?.mode === "cloud";
  const canUseCloud = Boolean(state?.hubUrl) && Boolean(state?.hasToken || token.trim());
  const lastMirrorAt = state?.lastMirrorAt
    ? new Date(state.lastMirrorAt).toLocaleString(locale === "en" ? "en-US" : "zh-CN")
    : null;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-ink">{tr("云端同步与手机端")}</h2>
        <p className="mt-1 text-[12px] leading-6 text-ink-3">
          {tr("桌面端专属：连接云端中枢、自动镜像冷备与手机扫码配对。")}
        </p>
      </div>

      {/* 模式切换卡片 */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <Cloud className="size-3.5 text-ink-3" aria-hidden />
            {tr("运行模式")}
          </h3>
          <Badge tone={isCloud ? "accent" : "default"}>{isCloud ? tr("已连云端中枢") : tr("本机离线模式")}</Badge>
        </div>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("默认保持本机离线模式；切到云端中枢后，桌面端只对配置的中枢地址附加访问令牌。")}
        </p>
        {state?.lastConnectionMessage ? (
          <p className="mt-1 text-[11px] text-ink-3">{tr("云端中枢状态：{message}", { message: state.lastConnectionMessage })}</p>
        ) : null}

        <div className="mt-3 space-y-3">
          <Input
            label={tr("中枢地址")}
            hint={tr("仅支持 http:// 或 https:// 地址")}
            value={hubUrl}
            placeholder="https://yanfield.example.com"
            onChange={(event) => setHubUrl(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label={tr("访问令牌")}
                hint={tr("留空表示保留已保存的令牌")}
                type={showToken ? "text" : "password"}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Button
              variant="ghost"
              size="md"
              icon={showToken ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              onClick={() => setShowToken((value) => !value)}
            >
              {showToken ? tr("隐藏令牌") : tr("显示令牌")}
            </Button>
          </div>
          <p className="text-[11px] leading-5 text-ink-3">
            {describeTokenStorage(state?.tokenStorage ?? "none", tr)}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" loading={saving} onClick={() => void onSave()}>
              {tr("保存连接配置")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={testing ? <Spinner size="sm" /> : <RefreshCw className="size-3.5" />}
              loading={testing}
              onClick={() => void onTest()}
            >
              {tr("测试连接")}
            </Button>
            <Button
              variant={isCloud ? "ghost" : "primary"}
              size="sm"
              loading={switching}
              disabled={!isCloud && !canUseCloud}
              onClick={() => void onSwitchMode(isCloud ? "local" : "cloud")}
            >
              {isCloud ? tr("切回本机离线模式") : tr("切换到云端中枢")}
            </Button>
          </div>
          {testMessage ? (
            <p className={testMessage.ok ? "text-[11.5px] text-success" : "text-[11.5px] text-danger"}>{testMessage.message}</p>
          ) : null}
        </div>
      </Card>

      {/* 本地镜像冷备卡片 */}
      <Card className="p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          <HardDriveDownload className="size-3.5 text-ink-3" aria-hidden />
          {tr("本地镜像冷备")}
        </h3>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("把云端快照拉到本机 cloud-mirrors 目录做冷备；校验通过才落盘，绝不覆盖本机原有离线数据库。")}
        </p>
        <div className="mt-3 space-y-3">
          <Switch
            checked={state?.autoMirrorOnStartup ?? true}
            onChange={(checked) => {
              void saveConfig({ autoMirrorOnStartup: checked }).catch((cause) => {
                toast({
                  title: tr("保存连接配置失败"),
                  description: cause instanceof Error ? cause.message : tr("请稍后再试"),
                  tone: "error",
                });
              });
            }}
            label={tr("启动时自动镜像云端到本地")}
            hint={tr("云端连接成功后后台执行一次，不阻塞窗口首屏。")}
          />
          <label className="block text-[11.5px] text-ink-3">
            {tr("保留份数")}
            <select
              className="mt-1 h-9 w-full rounded-md border border-line bg-surface px-2 text-[12px] text-ink"
              value={state?.mirrorKeepCount ?? 14}
              onChange={(event) => {
                void saveConfig({ mirrorKeepCount: Number(event.target.value) }).catch((cause) => {
                  toast({
                    title: tr("保存连接配置失败"),
                    description: cause instanceof Error ? cause.message : tr("请稍后再试"),
                    tone: "error",
                  });
                });
              }}
            >
              {[3, 7, 14, 30].map((count) => (
                <option key={count} value={count}>
                  {tr("最近 {count} 份", { count })}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={mirroring ? <Spinner size="sm" /> : <HardDriveDownload className="size-3.5" />}
              loading={mirroring}
              disabled={!canUseCloud}
              onClick={() => void onMirrorNow()}
            >
              {tr("立即备份云端到本地")}
            </Button>
            <Button variant="ghost" size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void onOpenMirrorDirectory()}>
              {tr("打开镜像文件夹")}
            </Button>
          </div>
          <div className="space-y-1 text-[11px] leading-5 text-ink-3">
            <p>
              {lastMirrorAt ? tr("最近镜像：{time}", { time: lastMirrorAt }) : tr("尚未生成任何本地镜像。")}
            </p>
            <p>
              {tr("镜像份数：{count}", { count: state?.mirrorCount ?? 0 })}
              {" · "}
              {tr("镜像大小：{size}", { size: formatBytes(state?.lastMirrorBytes ?? null) })}
            </p>
            {state?.lastMirrorStatus && state.lastMirrorStatus !== "ok" && state.lastMirrorReason ? (
              <p className="flex items-start gap-1 text-danger">
                <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
                {tr("镜像失败：{reason}", { reason: state.lastMirrorReason })}
              </p>
            ) : null}
          </div>
        </div>
      </Card>

      {/* 手机扫码配对卡片 */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <Smartphone className="size-3.5 text-ink-3" aria-hidden />
            {tr("手机扫码配对")}
          </h3>
          <Button
            variant="ghost"
            size="sm"
            icon={<QrCode className="size-3.5" />}
            disabled={!canUseCloud}
            onClick={() => void onTogglePairing()}
          >
            {pairingOpen ? tr("收起配对二维码") : tr("显示配对二维码")}
          </Button>
        </div>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("二维码在本机生成，不请求任何外部图床或 CDN。配对串内含访问令牌，请只给信任的设备扫描。")}
        </p>
        {!canUseCloud ? (
          <p className="mt-2 text-[11px] text-ink-3">{tr("请先保存中枢地址与访问令牌")}</p>
        ) : null}
        {pairingOpen ? (
          <div className="mt-3 space-y-3">
            {loadingPairing ? <Spinner size="sm" /> : null}
            {pairingError ? <p className="text-[11.5px] text-danger">{pairingError}</p> : null}
            {qrSvg ? (
              <div
                className="mx-auto w-fit rounded-md border border-line bg-white p-2"
                data-testid="pairing-qr"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            ) : pairing && !loadingPairing ? (
              <p className="text-[11.5px] text-danger">{tr("二维码生成失败")}</p>
            ) : null}
            {pairing ? (
              <>
                <p className="break-all rounded-sm bg-surface-2 px-2 py-1.5 font-mono text-[10.5px] text-ink" data-testid="pairing-string">
                  {pairing}
                </p>
                {!pairingValid ? (
                  <p className="text-[11px] text-danger">{tr("配对串校验未通过，请重新生成")}</p>
                ) : null}
                <Button variant="secondary" size="sm" icon={<Copy className="size-3.5" />} onClick={() => void onCopyPairing()}>
                  {tr("复制配对口令")}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </Card>
      <SyncConflictPanel />
    </div>
  );
}
