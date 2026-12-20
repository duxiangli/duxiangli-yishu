"use client";

import * as React from "react";
import { Cloud, Copy, Eye, EyeOff, FolderOpen, HardDriveDownload, QrCode, RefreshCw, Smartphone, TriangleAlert } from "lucide-react";
import { Badge, Button, Card, Input, Spinner, Switch, useMounted, useToast } from "@/components/ui/kit";
import { getDesktopCloudBridge, type DesktopCloudBridge, type DesktopCloudSaveInput, type DesktopCloudState } from "@/lib/app-mode";
import { useLocale, useT } from "@/lib/i18n";
import { normalizeHubUrl as normalizeHubUrlInput } from "@/lib/hub-url";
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
  const [optionSaving, setOptionSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [testMessage, setTestMessage] = React.useState<{ ok: boolean; message: string } | null>(null);
  const [switching, setSwitching] = React.useState(false);
  const [mirroring, setMirroring] = React.useState(false);
  const [pairingOpen, setPairingOpen] = React.useState(false);
  const [pairing, setPairing] = React.useState<string | null>(null);
  const [pairingError, setPairingError] = React.useState<string | null>(null);
  const [loadingPairing, setLoadingPairing] = React.useState(false);
  const [showPairing, setShowPairing] = React.useState(false);
  const [stateLoading, setStateLoading] = React.useState(false);
  const [stateError, setStateError] = React.useState<string | null>(null);

  const stateEpochRef = React.useRef(0);
  const stateLoadSeqRef = React.useRef(0);
  const hubRevisionRef = React.useRef(0);
  const tokenRevisionRef = React.useRef(0);
  const mutationLockRef = React.useRef(false);
  const testingLockRef = React.useRef(false);
  const pairingEpochRef = React.useRef(0);
  const pairingLoadingRef = React.useRef(false);
  const stateRef = React.useRef<DesktopCloudState | null>(null);
  stateRef.current = state;
  const trRef = React.useRef(tr);
  trRef.current = tr;
  const busy = saving || switching || optionSaving || testing || mirroring;
  const savedHubKey = normalizeHubUrlInput(state?.hubUrl);
  const draftHubKey = normalizeHubUrlInput(hubUrl);
  const hubDestinationChanged = state !== null
    ? draftHubKey !== savedHubKey
    : hubUrl.trim() !== "";
  const connectionDirty = token.trim() !== "" || hubDestinationChanged;
  const savedCloudReady = Boolean(state?.hubUrl?.trim()) && Boolean(state?.hasToken);
  const pairingReady = savedCloudReady && !connectionDirty;
  const cloudReady = savedCloudReady && !connectionDirty;
  // 与 desktop/main.ts 的 save-config 判定一致：
  // 已保存规范地址时，跨中枢变更无论是否存有令牌都必须显式提供新令牌；
  // 无已保存地址时，仅当已存在凭据存储/令牌才要求新令牌（首次配置可直接保存地址）。
  const savedHasCredential = state !== null && (state.tokenStorage !== "none" || Boolean(state.hasToken));
  const crossHubRequiresNewToken = (normalizedHub: string): boolean => state !== null
    && token.trim() === ""
    && (savedHubKey !== null ? normalizedHub !== savedHubKey : savedHasCredential);
  const crossHubTokenRequired = draftHubKey !== null && crossHubRequiresNewToken(draftHubKey);
  // 与 desktop/main.ts 的 save-config 一致：歧义历史配置须同时保存合法地址与非空新令牌才解除提示。
  const legacyRecoveryTokenRequired = Boolean(state?.legacyHubUrlAmbiguous) && token.trim() === "";

  const loadState = React.useCallback(async () => {
    if (!bridge) return;
    const epoch = stateEpochRef.current;
    const seq = (stateLoadSeqRef.current += 1);
    setStateLoading(true);
    setStateError(null);
    try {
      const next = await bridge.getState();
      if (stateLoadSeqRef.current !== seq || stateEpochRef.current !== epoch) return;
      if (!next) {
        setStateError(trRef.current("未返回已保存的连接状态"));
        return;
      }
      setState(next);
      if (hubRevisionRef.current === 0) setHubUrl(next.hubUrl);
      setStateError(null);
    } catch (cause) {
      if (stateLoadSeqRef.current !== seq || stateEpochRef.current !== epoch) return;
      setStateError(cause instanceof Error ? cause.message : trRef.current("未知错误"));
    } finally {
      if (stateLoadSeqRef.current === seq) setStateLoading(false);
    }
  }, [bridge]);

  React.useEffect(() => {
    if (!bridge) return;
    void loadState();
    return () => {
      stateLoadSeqRef.current += 1;
    };
  }, [bridge, loadState]);

  const pairingDecoded = React.useMemo(() => (pairing ? decodePairing(pairing) : null), [pairing]);
  const pairingValid = React.useMemo(() => {
    if (!pairingDecoded) return false;
    const decodedKey = normalizeHubUrlInput(pairingDecoded.url);
    return Boolean(decodedKey && savedHubKey && decodedKey === savedHubKey);
  }, [pairingDecoded, savedHubKey]);

  const qrSvg = React.useMemo(() => {
    if (!pairing || !pairingValid) return null;
    try {
      return encodeQrSvg(pairing, { margin: 3, dark: "#201d18", light: "#ffffff" });
    } catch {
      return null;
    }
  }, [pairing, pairingValid]);

  if (!bridge) return null;

  const resetPairing = () => {
    pairingEpochRef.current += 1;
    pairingLoadingRef.current = false;
    setPairingOpen(false);
    setPairing(null);
    setPairingError(null);
    setLoadingPairing(false);
    setShowPairing(false);
  };

  const acquireMutation = () => {
    if (mutationLockRef.current || testingLockRef.current) return false;
    mutationLockRef.current = true;
    return true;
  };

  const notifyDirtyBlocked = () => {
    toast({
      title: tr("请先保存连接配置"),
      description: tr("地址或令牌有未保存的修改，请先保存连接配置。"),
      tone: "error",
    });
  };

  const notifyCrossHubTokenRequired = () => {
    toast({
      title: tr("请先输入新的访问令牌"),
      description: tr("修改中枢地址后必须输入新的访问令牌，不能沿用旧地址的令牌。"),
      tone: "error",
    });
  };

  const notifyLegacyRecoveryTokenRequired = () => {
    toast({
      title: tr("请先输入新的访问令牌"),
      description: tr("解除歧义提示需同时保存中枢地址与新的访问令牌。"),
      tone: "error",
    });
  };

  const notifyStateUnavailable = () => {
    toast({
      title: tr("请先读取云端连接状态"),
      description: tr("尚未读取到已保存的连接配置，请先重试读取后再操作。"),
      tone: "error",
    });
  };

  const saveConfig = async (patch: DesktopCloudSaveInput) => {
    const touchesConnection = patch.hubUrl !== undefined || patch.token !== undefined;
    const hubRevision = hubRevisionRef.current;
    const tokenRevision = tokenRevisionRef.current;
    const result = await bridge.saveConfig(patch);
    if (!result.ok) throw new Error(result.error || tr("保存连接配置失败"));
    if (result.state) {
      stateEpochRef.current += 1;
      setState(result.state);
      if (patch.hubUrl !== undefined) {
        if (hubRevisionRef.current === hubRevision) setHubUrl(result.state.hubUrl);
      } else if (hubRevisionRef.current === 0) {
        setHubUrl(result.state.hubUrl);
      }
    }
    if (patch.token !== undefined && tokenRevisionRef.current === tokenRevision) setToken("");
    if (touchesConnection) {
      setTestMessage(null);
      resetPairing();
    }
    return result.state;
  };

  const onSave = async () => {
    if (state === null) {
      notifyStateUnavailable();
      return;
    }
    const normalizedHub = normalizeHubUrlInput(hubUrl);
    if (!normalizedHub) {
      toast({ title: tr("中枢地址不合法：仅支持 http:// 或 https:// 地址"), tone: "error" });
      return;
    }
    const secret = token.trim();
    if (crossHubRequiresNewToken(normalizedHub)) {
      notifyCrossHubTokenRequired();
      return;
    }
    if (state?.legacyHubUrlAmbiguous && !secret) {
      notifyLegacyRecoveryTokenRequired();
      return;
    }
    if (!acquireMutation()) return;
    setSaving(true);
    try {
      await saveConfig(secret ? { hubUrl: normalizedHub, token: secret } : { hubUrl: normalizedHub });
      toast({ title: tr("连接配置已保存"), tone: "success" });
    } catch (cause) {
      toast({
        title: tr("保存连接配置失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    } finally {
      mutationLockRef.current = false;
      setSaving(false);
    }
  };

  const saveOptions = async (patch: DesktopCloudSaveInput) => {
    if (state === null) {
      notifyStateUnavailable();
      return;
    }
    if (!acquireMutation()) return;
    setOptionSaving(true);
    try {
      await saveConfig(patch);
    } catch (cause) {
      toast({
        title: tr("保存连接配置失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    } finally {
      mutationLockRef.current = false;
      setOptionSaving(false);
    }
  };

  const onTest = async () => {
    if (state === null) {
      notifyStateUnavailable();
      return;
    }
    if (testingLockRef.current || mutationLockRef.current) return;
    testingLockRef.current = true;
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
      testingLockRef.current = false;
      setTesting(false);
    }
  };

  const onSwitchMode = async (next: "local" | "cloud") => {
    if (next === "cloud") {
      if (state === null) {
        notifyStateUnavailable();
        return;
      }
      if (connectionDirty) {
        notifyDirtyBlocked();
        return;
      }
      if (!savedCloudReady) return;
    }
    if (!acquireMutation()) return;
    setSwitching(true);
    try {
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
      mutationLockRef.current = false;
      setSwitching(false);
    }
  };

  const onMirrorNow = async () => {
    if (state === null) {
      notifyStateUnavailable();
      return;
    }
    if (connectionDirty) {
      notifyDirtyBlocked();
      return;
    }
    if (!savedCloudReady) return;
    if (testingLockRef.current || !acquireMutation()) return;
    setMirroring(true);
    try {
      const result = await bridge.mirrorNow();
      if (result.state) {
        stateEpochRef.current += 1;
        setState(result.state);
      }
      if (result.ok) toast({ title: tr("镜像已完成"), tone: "success" });
      else toast({ title: tr("镜像失败：{reason}", { reason: result.reason ?? tr("请稍后再试") }), tone: "error" });
    } catch (cause) {
      toast({
        title: tr("镜像失败：{reason}", { reason: cause instanceof Error ? cause.message : tr("请稍后再试") }),
        tone: "error",
      });
    } finally {
      mutationLockRef.current = false;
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
      resetPairing();
      return;
    }
    if (pairingLoadingRef.current) {
      resetPairing();
      return;
    }
    if (state === null) {
      notifyStateUnavailable();
      return;
    }
    if (connectionDirty) {
      notifyDirtyBlocked();
      return;
    }
    if (!pairingReady || mutationLockRef.current || testingLockRef.current) return;
    setPairingOpen(true);
    setShowPairing(false);
    setPairing(null);
    setPairingError(null);
    const epoch = pairingEpochRef.current + 1;
    pairingEpochRef.current = epoch;
    pairingLoadingRef.current = true;
    setLoadingPairing(true);
    try {
      const result = await bridge.getPairing();
      if (pairingEpochRef.current !== epoch) return;
      if (!result.ok) {
        setPairing(null);
        setShowPairing(false);
        setPairingError(result.error ?? tr("无法生成配对串"));
        return;
      }
      const pairingValue = typeof result.pairing === "string" ? result.pairing : null;
      const decoded = pairingValue ? decodePairing(pairingValue) : null;
      const savedKey = normalizeHubUrlInput(stateRef.current?.hubUrl ?? "");
      const decodedKey = decoded ? normalizeHubUrlInput(decoded.url) : null;
      if (!pairingValue || !decoded || !savedKey || decodedKey !== savedKey) {
        setPairing(null);
        setShowPairing(false);
        setPairingError(tr("配对串无效或与当前已保存的中枢不一致"));
        return;
      }
      setPairing(pairingValue);
      setShowPairing(false);
    } catch (cause) {
      if (pairingEpochRef.current !== epoch) return;
      setPairingError(cause instanceof Error ? cause.message : tr("无法生成配对串"));
    } finally {
      if (pairingEpochRef.current === epoch) {
        pairingLoadingRef.current = false;
        setLoadingPairing(false);
      }
    }
  };

  const onCopyPairing = async () => {
    if (!pairing) return;
    const decoded = decodePairing(pairing);
    const savedKey = normalizeHubUrlInput(stateRef.current?.hubUrl ?? "");
    const decodedKey = decoded ? normalizeHubUrlInput(decoded.url) : null;
    if (!decoded || !savedKey || decodedKey !== savedKey) {
      setPairing(null);
      setShowPairing(false);
      setPairingError(tr("配对串无效或与当前已保存的中枢不一致"));
      return;
    }
    try {
      await navigator.clipboard.writeText(pairing);
      toast({ title: tr("配对口令已复制"), tone: "success" });
    } catch {
      toast({ title: tr("复制失败"), tone: "error" });
    }
  };

  const onHubChange = (next: string) => {
    if (busy) return;
    hubRevisionRef.current += 1;
    setHubUrl(next);
    setTestMessage(null);
    if (pairingOpen || pairing || pairingError || loadingPairing || showPairing) resetPairing();
  };

  const onTokenChange = (next: string) => {
    if (busy) return;
    tokenRevisionRef.current += 1;
    setToken(next);
    setTestMessage(null);
    if (pairingOpen || pairing || pairingError || loadingPairing || showPairing) resetPairing();
  };

  const isCloud = state?.mode === "cloud";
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
            disabled={busy}
            onChange={(event) => onHubChange(event.target.value)}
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
                disabled={busy}
                onChange={(event) => onTokenChange(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Button
              variant="ghost"
              size="md"
              disabled={busy}
              icon={showToken ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              onClick={() => setShowToken((value) => !value)}
            >
              {showToken ? tr("隐藏令牌") : tr("显示令牌")}
            </Button>
          </div>
          <p className="text-[11px] leading-5 text-ink-3">
            {describeTokenStorage(state?.tokenStorage ?? "none", tr)}
          </p>
          {state?.legacyHubUrlAmbiguous ? (
            <p className="text-[11.5px] leading-5 text-danger" data-testid="legacy-ambiguous-hint" role="alert">
              {tr("中枢地址历史配置存在歧义，请重新保存地址与访问令牌。")}
            </p>
          ) : null}
          {state === null ? (
            <div
              className="space-y-1.5 rounded-md border border-line bg-surface-2/50 px-2.5 py-2"
              data-testid="state-load-status"
              role={stateError ? "alert" : "status"}
            >
              <p className={stateError ? "text-[11.5px] leading-5 text-danger" : "text-[11.5px] leading-5 text-ink-2"}>
                {stateError ? tr("读取连接状态失败：{error}", { error: stateError }) : tr("正在读取已保存的云端连接配置…")}
              </p>
              <Button size="sm" variant="secondary" onClick={() => void loadState()}>
                {tr("重试读取连接状态")}
              </Button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={saving}
              disabled={busy || state === null || crossHubTokenRequired || legacyRecoveryTokenRequired}
              onClick={() => void onSave()}
            >
              {tr("保存连接配置")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={testing ? <Spinner size="sm" /> : <RefreshCw className="size-3.5" />}
              loading={testing}
              disabled={busy}
              onClick={() => void onTest()}
            >
              {tr("测试连接")}
            </Button>
            <Button
              variant={isCloud ? "ghost" : "primary"}
              size="sm"
              loading={switching}
              disabled={busy || (!isCloud && !cloudReady)}
              onClick={() => void onSwitchMode(isCloud ? "local" : "cloud")}
            >
              {isCloud ? tr("切回本机离线模式") : tr("切换到云端中枢")}
            </Button>
          </div>
          {connectionDirty ? (
            <p className="text-[11.5px] leading-5 text-danger" data-testid="connection-dirty-hint" role="status">
              {tr("地址或令牌有未保存的修改，请先保存连接配置。")}
            </p>
          ) : null}
          {crossHubTokenRequired ? (
            <p className="text-[11.5px] leading-5 text-danger" data-testid="cross-hub-token-hint" role="status">
              {tr("修改中枢地址后必须输入新的访问令牌，不能沿用旧地址的令牌。")}
            </p>
          ) : null}
          {legacyRecoveryTokenRequired ? (
            <p className="text-[11.5px] leading-5 text-danger" data-testid="legacy-recovery-token-hint" role="status">
              {tr("解除歧义提示需同时保存中枢地址与新的访问令牌。")}
            </p>
          ) : null}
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
            disabled={busy || state === null}
            onChange={(checked) => void saveOptions({ autoMirrorOnStartup: checked })}
            label={tr("启动时自动镜像云端到本地")}
            hint={tr("云端连接成功后后台执行一次，不阻塞窗口首屏。")}
          />
          <label className="block text-[11.5px] text-ink-3">
            {tr("保留份数")}
            <select
              className="mt-1 h-9 w-full rounded-md border border-line bg-surface px-2 text-[12px] text-ink disabled:opacity-60"
              value={state?.mirrorKeepCount ?? 14}
              disabled={busy || state === null}
              onChange={(event) => void saveOptions({ mirrorKeepCount: Number(event.target.value) })}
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
              disabled={busy || !cloudReady}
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
            disabled={busy || !pairingReady}
            onClick={() => void onTogglePairing()}
          >
            {pairingOpen ? tr("收起配对二维码") : tr("显示配对二维码")}
          </Button>
        </div>
        <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
          {tr("二维码在本机生成，不请求任何外部图床或 CDN。配对串内含访问令牌，请只给信任的设备扫描。")}
        </p>
        {!savedCloudReady ? (
          <p className="mt-2 text-[11px] text-ink-3">{tr("请先保存中枢地址与访问令牌")}</p>
        ) : connectionDirty ? (
          <p className="mt-2 text-[11px] text-danger">{tr("地址或令牌有未保存的修改，请先保存连接配置。")}</p>
        ) : null}
        {pairingOpen ? (
          <div className="mt-3 space-y-3">
            {loadingPairing ? <Spinner size="sm" /> : null}
            {pairingError ? <p className="text-[11.5px] text-danger">{pairingError}</p> : null}
            {pairing && !pairingValid ? (
              <p className="text-[11.5px] text-danger">{tr("配对串无效或与当前已保存的中枢不一致")}</p>
            ) : null}
            {pairing && pairingValid ? (
              <>
                {qrSvg ? (
                  <div
                    className="mx-auto w-fit rounded-md border border-line bg-white p-2"
                    data-testid="pairing-qr"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : !loadingPairing ? (
                  <p className="text-[11.5px] text-danger">{tr("二维码生成失败")}</p>
                ) : null}
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 break-all rounded-sm bg-surface-2 px-2 py-1.5 font-mono text-[10.5px] text-ink" data-testid="pairing-string">
                    {showPairing ? pairing : "••••••••••••"}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    aria-expanded={showPairing}
                    onClick={() => setShowPairing((value) => !value)}
                  >
                    {showPairing ? tr("隐藏配对串") : tr("显示配对串")}
                  </Button>
                </div>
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
