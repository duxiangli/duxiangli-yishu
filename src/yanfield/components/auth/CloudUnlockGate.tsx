"use client";

/**
 * 云端会话解锁门禁（阶段 3）。
 *
 * - 启动请求 /api/auth/status：authRequired === false 时完全透明直通，不渲染门禁、不弹任何窗；
 * - authRequired && !authenticated 时渲染响应式「解锁云端易书」页（390px 手机竖屏与桌面宽屏通用）；
 * - 监听全局 401 事件（见 lib/auth/unauthorized.ts）平滑退回本页，不白屏、不静默卡死；
 * - 解锁成功后换 key 重建子树，让原路由与所有数据重新加载。
 */
import * as React from "react";
import { Eye, EyeOff, LockKeyhole, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import {
  authSessionReducer,
  cooldownParts,
  fetchAuthStatus,
  initialAuthSessionState,
  loginWithToken,
  logoutSession,
  remainingCooldownMs,
  shouldRenderGate,
  type AuthSessionState,
} from "@/lib/auth/session";
import { AUTH_REQUIRED_EVENT } from "@/lib/auth/unauthorized";
import { isMobileShell } from "@/lib/mobile/hub-connection";

export interface CloudSessionValue {
  state: AuthSessionState;
  unlock: (token: string) => Promise<boolean>;
  logout: () => Promise<void>;
  recheck: () => Promise<void>;
}

const CloudSessionContext = React.createContext<CloudSessionValue | null>(null);

/** 读取云端会话状态；必须在 <CloudSessionProvider> 内使用。 */
export function useCloudSession(): CloudSessionValue {
  const value = React.useContext(CloudSessionContext);
  if (!value) throw new Error("useCloudSession 必须在 <CloudSessionProvider> 内使用");
  return value;
}

/** 没有 Provider 时返回 null：让独立渲染的组件（编辑器顶栏等）不必被强制包裹。 */
export function useOptionalCloudSession(): CloudSessionValue | null {
  return React.useContext(CloudSessionContext);
}

/** 仅在确实启用了云端鉴权时为 true：本机回环 / 桌面壳永远为 false，不显示任何登录入口。 */
export function useCloudSessionActive(): boolean {
  const value = useOptionalCloudSession();
  return Boolean(value && value.state.authRequired && value.state.authenticated);
}

export function CloudSessionProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = React.useReducer(authSessionReducer, initialAuthSessionState);
  const [gateVersion, setGateVersion] = React.useState(0);

  const recheck = React.useCallback(async () => {
    dispatch({ type: "check-start" });
    try {
      const status = await fetchAuthStatus();
      dispatch({ type: "status", status });
    } catch (error) {
      dispatch({ type: "check-failed", message: error instanceof Error ? error.message : "" });
    }
  }, []);

  React.useEffect(() => {
    void recheck();
  }, [recheck]);

  React.useEffect(() => {
    const onUnauthorized = () => dispatch({ type: "unauthorized" });
    window.addEventListener(AUTH_REQUIRED_EVENT, onUnauthorized);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onUnauthorized);
  }, []);

  const unlock = React.useCallback(async (token: string) => {
    dispatch({ type: "login-start" });
    const result = await loginWithToken(token);
    if (result.ok) {
      dispatch({ type: "login-ok", status: result.status });
      setGateVersion((version) => version + 1);
      return true;
    }
    dispatch({ type: "login-failed", failure: result.failure, now: Date.now() });
    return false;
  }, []);

  const logout = React.useCallback(async () => {
    await logoutSession();
    dispatch({ type: "logout" });
    setGateVersion((version) => version + 1);
  }, []);

  const value = React.useMemo<CloudSessionValue>(
    () => ({ state, unlock, logout, recheck }),
    [state, unlock, logout, recheck],
  );

  return (
    <CloudSessionContext.Provider value={value}>
      {shouldRenderGate(state) && !isMobileShell() ? (
        <CloudUnlockGate />
      ) : (
        // 解锁 / 登出后换 key 重建：所有 useApi 重新拉取，原路由（URL 驱动）自动恢复。
        <React.Fragment key={gateVersion}>{children}</React.Fragment>
      )}
    </CloudSessionContext.Provider>
  );
}

function CloudUnlockGate() {
  const tr = useT();
  const { state, unlock, recheck } = useCloudSession();
  const [token, setToken] = React.useState("");
  const [revealed, setRevealed] = React.useState(false);
  const [now, setNow] = React.useState(() => Date.now());
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 限频锁定倒计时：每秒刷新，解除后 remainingCooldownMs 自然归零。
  React.useEffect(() => {
    if (state.cooldownUntil <= 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state.cooldownUntil]);

  const remaining = remainingCooldownMs(state, now);
  const cooldown = cooldownParts(remaining);
  const unreachable = state.phase === "unreachable";
  const canSubmit = !unreachable && !state.submitting && remaining <= 0;

  const statusText = unreachable
    ? tr("无法连接云端易书，请检查网络后重试")
    : state.failure === "locked" && cooldown
      ? cooldown.unit === "minute"
        ? tr("连续输错次数过多，请在 {minutes} 分钟后再试", { minutes: cooldown.value })
        : tr("连续输错次数过多，请在 {seconds} 秒后再试", { seconds: cooldown.value })
      : state.failure === "invalid"
        ? tr("访问令牌不正确，请核对后重试")
        : state.failure === "offline"
          ? tr("网络不可达，无法连接云端易书")
          : state.failure === "unknown"
            ? tr("解锁失败，请稍后重试")
            : "";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    const ok = await unlock(token);
    if (ok) setToken("");
  };

  return (
    <div
      data-testid="cloud-unlock-gate"
      className="@container/unlock flex min-h-[100dvh] w-full items-center justify-center bg-paper px-4 py-10"
      style={{
        paddingTop: "max(2.5rem, var(--yf-top-pad, env(safe-area-inset-top, 0px)))",
        paddingBottom: "max(2.5rem, var(--yf-bottom-pad, env(safe-area-inset-bottom, 0px)))",
      }}
    >
      <div className="w-full max-w-sm @min-[768px]/unlock:max-w-md">
        <form
          onSubmit={submit}
          className="rounded-2xl border border-line bg-surface p-6 shadow-float @min-[768px]/unlock:p-8"
        >
          <div className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
              <LockKeyhole className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="font-serif text-[20px] leading-tight text-ink">{tr("解锁云端易书")}</h1>
              <p className="mt-1 text-[12px] leading-5 text-ink-3">
                {tr("这台设备需要访问令牌才能打开云端易书。")}
              </p>
            </div>
          </div>

          {unreachable ? (
            <div className="mt-6">
              <p role="alert" className="text-[13px] leading-6 text-danger">
                {statusText}
              </p>
              <Button
                variant="secondary"
                size="md"
                fullWidth
                className="mt-4"
                icon={<RefreshCw className="size-4" />}
                onClick={() => void recheck()}
              >
                {tr("重试")}
              </Button>
            </div>
          ) : (
            <div className="mt-6">
              <label htmlFor="yf-unlock-token" className="block text-[12px] text-ink-2">
                {tr("访问令牌")}
              </label>
              <div className="relative mt-1.5">
                <input
                  id="yf-unlock-token"
                  ref={inputRef}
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

              {statusText ? (
                <p role="alert" className="mt-2 text-[12px] leading-5 text-danger">
                  {statusText}
                </p>
              ) : null}
              {state.failureMessage && state.failureMessage !== statusText ? (
                <p className="mt-1 text-[11px] leading-5 text-ink-4">{state.failureMessage}</p>
              ) : null}

              <Button
                type="submit"
                variant="primary"
                size="lg"
                fullWidth
                className="mt-4"
                loading={state.submitting}
                disabled={!canSubmit || !token.trim()}
              >
                {state.submitting ? tr("解锁中…") : tr("解锁")}
              </Button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
