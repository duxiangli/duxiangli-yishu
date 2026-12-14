"use client";

/**
 * 移动壳首次启动 / 切换中枢的连接引导页。
 *
 * 三种接入方式：扫桌面端配对二维码（getUserMedia + 纯本地解码，无 GMS 依赖）、
 * 粘贴配对口令、手动输入地址 + 令牌；接入前先做健康检查与 Bearer 鉴权预检。
 */
import * as React from "react";
import { Eye, EyeOff, Link2, QrCode, ClipboardPaste } from "lucide-react";
import { Button } from "@/components/ui/kit";
import { InkstoneMark } from "@/components/brand/InkstoneMark";
import { useT } from "@/lib/i18n";
import { decodePairing } from "@/lib/pairing";
import { cooldownParts } from "@/lib/auth/session";
import { isCleartextHubAllowed, isStrongHubToken, normalizeHubUrl, type HubConnection } from "@/lib/mobile/hub-connection";
import { preflightHub, type PreflightFailure } from "@/lib/mobile/hub-preflight";
import { scanPairingCode } from "@/lib/mobile/qr-scan";

type Mode = "scan" | "paste" | "manual";

export interface HubOnboardingProps {
  /** 顶部提示（例如令牌失效后的重连说明）。 */
  notice?: string;
  onConnected: (connection: HubConnection) => void;
  /** M1：零输入进入本地离线模式；不传则保持强制配对旧行为。 */
  onChooseLocal?: () => void;
}

export function HubOnboarding({ notice, onConnected, onChooseLocal }: HubOnboardingProps) {
  const tr = useT();
  const [mode, setMode] = React.useState<Mode>("scan");
  const [hubUrl, setHubUrl] = React.useState("");
  const [token, setToken] = React.useState("");
  const [pairingText, setPairingText] = React.useState("");
  const [revealed, setRevealed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [scanning, setScanning] = React.useState(false);
  const [error, setError] = React.useState("");
  /** 取景框：摄像头画面挂在这里，用户才能对准二维码。 */
  const previewRef = React.useRef<HTMLDivElement>(null);

  const describe = React.useCallback(
    (failure: PreflightFailure): string => {
      if (failure.code === "unreachable") return tr("无法连接云端易书，请检查网络后重试");
      if (failure.code === "not-yanfield") return tr("这个地址不是易书中枢，请核对后重试");
      if (failure.code === "invalid-token") return tr("访问令牌不正确，请核对后重试");
      if (failure.code === "locked") {
        const cooldown = cooldownParts(failure.retryAfterMs);
        if (cooldown?.unit === "minute") {
          return tr("连续输错次数过多，请在 {minutes} 分钟后再试", { minutes: cooldown.value });
        }
        if (cooldown) {
          return tr("连续输错次数过多，请在 {seconds} 秒后再试", { seconds: cooldown.value });
        }
        return tr("解锁失败，请稍后重试");
      }
      return tr("解锁失败，请稍后重试");
    },
    [tr],
  );

  const connect = React.useCallback(
    async (input: { hubUrl: string; token: string }) => {
      const normalized = normalizeHubUrl(input.hubUrl);
      const trimmedToken = input.token.trim();
      if (!normalized) {
        setError(tr("中枢地址必须以 http:// 或 https:// 开头"));
        return;
      }
      if (!isCleartextHubAllowed(normalized)) {
        setError(tr("公网地址必须使用 HTTPS；明文 HTTP 只允许本机与内网/Tailscale 地址。"));
        return;
      }
      if (!trimmedToken) {
        setError(tr("请先填写中枢地址与访问令牌"));
        return;
      }
      if (!isStrongHubToken(trimmedToken)) {
        setError(tr("访问令牌至少需要 16 位"));
        return;
      }
      setError("");
      setBusy(true);
      const result = await preflightHub({ hubUrl: normalized, token: trimmedToken });
      setBusy(false);
      if (!result.ok) {
        // 附带脱敏后的底层原因，混合内容被 WebView 拦截时只会有 "Failed to fetch"，有它才能定位。
        setError(result.detail ? `${describe(result)} · ${result.detail}` : describe(result));
        return;
      }
      onConnected({ hubUrl: normalized, token: trimmedToken });
    },
    [describe, onConnected, tr],
  );

  const connectFromPairing = React.useCallback(
    async (text: string) => {
      const payload = decodePairing(text.trim());
      if (!payload) {
        setError(tr("配对串格式不正确，请重新扫描或复制"));
        return;
      }
      setHubUrl(payload.url);
      setToken(payload.token);
      await connect({ hubUrl: payload.url, token: payload.token });
    },
    [connect, tr],
  );

  const startScan = React.useCallback(async () => {
    setError("");
    setScanning(true);
    try {
      const text = await scanPairingCode({ container: previewRef.current });
      await connectFromPairing(text);
    } catch (scanError) {
      setError(tr(scanError instanceof Error ? scanError.message : String(scanError)));
    } finally {
      setScanning(false);
    }
  }, [connectFromPairing, tr]);

  const pasteFromClipboard = React.useCallback(async () => {
    setError("");
    try {
      const text = await navigator.clipboard.readText();
      setPairingText(text);
      await connectFromPairing(text);
    } catch {
      setError(tr("读取剪贴板失败，请手动粘贴配对串"));
    }
  }, [connectFromPairing, tr]);

  const tabs: Array<{ id: Mode; label: string; icon: React.ReactNode }> = [
    // 三个标签在 320px 宽也要排得下：用最短能懂的词，别让「粘贴配对…」被截断。
    { id: "scan", label: tr("扫码"), icon: <QrCode className="size-4" /> },
    { id: "paste", label: tr("粘贴"), icon: <ClipboardPaste className="size-4" /> },
    { id: "manual", label: tr("手动"), icon: <Link2 className="size-4" /> },
  ];

  return (
    <div
      data-testid="hub-onboarding"
      className="flex min-h-[100dvh] w-full items-center justify-center bg-paper px-4 py-10"
      style={{
        paddingTop: "max(2.5rem, var(--yf-top-pad, env(safe-area-inset-top, 0px)))",
        paddingBottom: "max(2.5rem, var(--yf-bottom-pad, env(safe-area-inset-bottom, 0px)))",
      }}
    >
      <div className="w-full max-w-sm">
        <div className="rounded-2xl border border-line bg-surface p-6 shadow-float">
          <div className="flex items-center gap-2">
            <InkstoneMark className="size-8 shrink-0" />
            <h1 className="font-serif text-[20px] leading-tight text-ink">{tr("连接云端中枢")}</h1>
          </div>
          <p className="mt-1 text-[12px] leading-5 text-ink-3">
            {tr("接入云端中枢可多端同步；也可以先在本机离线写作。")}
          </p>

          {onChooseLocal ? (
            <div className="mt-5">
              <Button variant="secondary" size="md" fullWidth onClick={onChooseLocal}>
                {tr("先在手机离线写作")}
              </Button>
              <p className="mt-1.5 text-[11px] leading-4 text-ink-3">
                {tr("不填中枢也能写：书稿保存在本机，稍后可在设置里绑定云端中枢同步。")}
              </p>
            </div>
          ) : null}

          {notice ? (
            <p role="status" className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-[12px] leading-5 text-ink-2">
              {notice}
            </p>
          ) : null}

          <div className="mt-4 grid grid-cols-3 gap-1 rounded-lg bg-surface-2 p-1">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={mode === tab.id}
                onClick={() => {
                  setMode(tab.id);
                  setError("");
                }}
                className={`flex min-h-9 items-center justify-center gap-1.5 rounded-md px-2 text-[12px] transition-colors ${
                  mode === tab.id ? "bg-surface text-ink shadow-xs" : "text-ink-3 hover:text-ink"
                }`}
              >
                {tab.icon}
                <span className="truncate">{tab.label}</span>
              </button>
            ))}
          </div>

          {mode === "scan" ? (
            <div className="mt-5">
              <p className="text-[12px] leading-5 text-ink-3">
                {tr("把桌面端「云端中枢」设置里的配对二维码放进取景框中央。")}
              </p>
              {/* 取景框只在真正扫码时出现，未点「开始扫码」前不留一块巨大的空白占位 */}
              {scanning ? (
                <div
                  ref={previewRef}
                  data-testid="scan-preview"
                  className="mt-3 aspect-square w-full overflow-hidden rounded-lg border border-line bg-black"
                />
              ) : (
                <div ref={previewRef} data-testid="scan-preview" className="hidden" />
              )}
              <Button
                variant="primary"
                size="lg"
                fullWidth
                className="mt-4"
                loading={scanning}
                disabled={busy}
                icon={<QrCode className="size-4" />}
                onClick={() => void startScan()}
              >
                {scanning ? tr("扫码中…") : tr("开始扫码")}
              </Button>
            </div>
          ) : null}

          {mode === "paste" ? (
            <div className="mt-5">
              <label htmlFor="yf-pairing-text" className="block text-[12px] text-ink-2">
                {tr("配对串")}
              </label>
              <textarea
                id="yf-pairing-text"
                value={pairingText}
                onChange={(event) => setPairingText(event.target.value)}
                rows={3}
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="yanfield-pair:v1:…"
                className="mt-1.5 w-full rounded-lg border border-line-strong bg-paper p-3 text-[13px] text-ink outline-none focus:border-accent"
              />
              <div className="mt-3 flex gap-2">
                <Button variant="secondary" size="md" className="flex-1" onClick={() => void pasteFromClipboard()}>
                  {tr("一键粘贴")}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  className="flex-1"
                  loading={busy}
                  disabled={!pairingText.trim()}
                  onClick={() => void connectFromPairing(pairingText)}
                >
                  {tr("解析并连接")}
                </Button>
              </div>
            </div>
          ) : null}

          {mode === "manual" ? (
            <div className="mt-5">
              <label htmlFor="yf-hub-url" className="block text-[12px] text-ink-2">
                {tr("中枢地址")}
              </label>
              <input
                id="yf-hub-url"
                type="url"
                inputMode="url"
                value={hubUrl}
                onChange={(event) => setHubUrl(event.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="https://yanfield.example.com"
                className="mt-1.5 h-11 w-full rounded-lg border border-line-strong bg-paper px-3 text-[15px] text-ink outline-none focus:border-accent"
              />
              <label htmlFor="yf-hub-token" className="mt-3 block text-[12px] text-ink-2">
                {tr("访问令牌")}
              </label>
              <div className="relative mt-1.5">
                <input
                  id="yf-hub-token"
                  type={revealed ? "text" : "password"}
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={tr("请输入访问令牌")}
                  className="h-11 w-full rounded-lg border border-line-strong bg-paper pl-3 pr-11 text-[15px] text-ink outline-none focus:border-accent"
                />
                <button
                  type="button"
                  aria-label={revealed ? tr("隐藏令牌") : tr("显示令牌")}
                  onClick={() => setRevealed((value) => !value)}
                  className="absolute right-1 top-1 flex size-9 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <Button
                variant="primary"
                size="lg"
                fullWidth
                className="mt-4"
                loading={busy}
                disabled={!hubUrl.trim() || !token.trim()}
                onClick={() => void connect({ hubUrl, token })}
              >
                {busy ? tr("连接中…") : tr("连接")}
              </Button>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="mt-3 text-[12px] leading-5 text-danger">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
