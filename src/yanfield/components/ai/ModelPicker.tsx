"use client";

/**
 * 默认模型选择器（输入区底栏与面板标题栏共用）：
 * - 打开后重新拉取 /api/providers 与多平台档位，避免设置里刚改动的列表过期；
 * - 按 Provider / 多平台档位分组列出可选模型，附当前思考程度设置；
 * - 当前默认模型不在已启用列表时显式给出「未找到」提示，不静默吞掉；
 * - 底部固定入口派发 yanfield:open-settings 打开设置悬浮窗。
 *
 * 弹层经自建 portal 渲染（需要分组标题、选中态与底部固定入口）。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { yanfieldPortal } from "@/lib/ui/portal";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { Check, ChevronDown, CircleAlert, RefreshCw, Settings2 } from "lucide-react";
import { THINKING_OPTIONS, modelThinking, supportsThinking, thinkingKey, thinkingProfile, type ThinkingLevel } from "@/lib/ai/thinking";
import { Spinner, useToast } from "@/components/ui/kit";
import { apiGet, apiPatch, notifyDataChanged, useDataChanged } from "@/lib/client/api";
import type { AiProfilesStatePublic, ModelOverrideSelection, ModelProfile } from "@/lib/ai/providers/types";
import type { AppSettings, ModelOption, ProviderConfig } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks";
import { formatTokens } from "./utils";
import type { ModelTargetInfo } from "./model-info";
import { humanizeAiError } from "./errors";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useT } from "@/lib/i18n";

const MENU_WIDTH = 320;
const OPEN_SETTINGS_EVENT = "yanfield:open-settings";
const VIEWPORT_MARGIN = 8;

/** Provider 类型徽标：harness 只用于识别旧数据，文案保持中性。 */
const KIND_LABEL: Record<ProviderConfig["kind"], string> = {
  deepseek: "DeepSeek",
  demo: "离线演示",
  harness: "宿主托管路由",
};

type MenuPlacement = { top: number; left: number; below: boolean };

export interface ModelPickerProps {
  settings: AppSettings | null;
  providers: ProviderConfig[] | undefined;
  target: ModelTargetInfo | null;
  onChanged: (settings: AppSettings) => void;
  sessionOverride?: ModelOverrideSelection | null;
  onSessionOverrideClear?: () => void;
  variant?: "footer" | "header";
  disabled?: boolean;
  className?: string;
}

/* ------------------------------ 弹层定位 ------------------------------ */

function computeMenuPlacement(anchor: HTMLElement, menuHeight: number): MenuPlacement {
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - MENU_WIDTH - VIEWPORT_MARGIN);
  const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left), maxLeft);
  const belowSpace = vh - rect.bottom;
  const aboveSpace = rect.top;
  const below = belowSpace >= menuHeight + 16 || belowSpace >= aboveSpace;
  const rawTop = below ? rect.bottom + 8 : rect.top - menuHeight - 8;
  const maxTop = Math.max(VIEWPORT_MARGIN, vh - menuHeight - VIEWPORT_MARGIN);
  const top = Math.min(Math.max(VIEWPORT_MARGIN, rawTop), maxTop);
  return { top, left, below };
}

function useMenuPlacement(
  open: boolean,
  anchorRef: React.RefObject<HTMLSpanElement | null>,
  menuRef: React.RefObject<HTMLDivElement | null>,
  onDismiss: () => void,
): MenuPlacement | null {
  const [pos, setPos] = React.useState<MenuPlacement | null>(null);
  const dismissRef = React.useRef(onDismiss);
  dismissRef.current = onDismiss;

  React.useLayoutEffect(() => {
    if (!open) return;
    const sync = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      setPos(computeMenuPlacement(anchor, menuRef.current?.offsetHeight ?? 0));
    };
    sync();
    const frame = window.requestAnimationFrame(sync);
    const onPointer = (event: PointerEvent) => {
      if (isInsideComposedPath(event, [menuRef.current, anchorRef.current])) return;
      dismissRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      dismissRef.current();
    };
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, anchorRef, menuRef]);

  return pos;
}

/* ------------------------------ 行与小节 ------------------------------ */

interface ChoiceRowProps {
  selected: boolean;
  disabled: boolean;
  pending: boolean;
  title: string;
  subtitle?: string;
  onPick: () => void;
}

function ChoiceRow({ selected, disabled, pending, title, subtitle, onPick }: ChoiceRowProps) {
  const tr = useT();
  return (
    <button type="button" role="menuitemradio" aria-checked={selected} disabled={disabled} onClick={onPick}
      className={cn('disabled:cursor-not-allowed duration-150 transition-colors text-left py-1.5 px-2 rounded-sm gap-2 items-center w-full flex',
        selected ? 'text-accent bg-accent-soft' : 'hover:text-ink hover:bg-surface-2 text-ink-2')}>
      <span className='justify-center items-center shrink-0 size-4 flex'>{selected ? <Check className='size-3.5' /> : null}</span>
      <span className='flex-1 min-w-0'>
        <span className='text-[12.5px] truncate block'>{title}</span>
        {subtitle && <span className='text-ink-4 text-[10.5px] truncate block'>{subtitle}</span>}
      </span>
      {pending && <Spinner size="sm" />}
    </button>
  );
}

interface GatewayBlockProps {
  profiles: ModelProfile[];
  activeId: string | null;
  activeModel: string | undefined;
  busy: string | null;
  onChoose: (profile: ModelProfile, modelId: string) => void;
}

function GatewayBlock({ profiles, activeId, activeModel, busy, onChoose }: GatewayBlockProps) {
  const tr = useT();
  if (profiles.length === 0) return null;
  return (
    <div className='pb-1.5 border-line border-b mb-1.5'>
      {profiles.map((prof) => {
        const ids = prof.models && prof.models.length > 0 ? prof.models : [prof.model];
        const activeProfile = activeId === prof.id;
        return (
          <div key={prof.id} className='last:mb-0 mb-1'>
            <div className='py-1 px-2 gap-1.5 items-center flex'>
              <span className='text-ink-4 tracking-wide font-medium text-[10.5px] truncate'>{prof.name}</span>
              <span className='text-ink-4 text-[9.5px] font-mono px-1.5 border-line border rounded-full shrink-0'>{prof.protocol}</span>
              {prof.capabilities.reasoning && <span className='text-accent text-[9px] px-1 bg-accent-soft/60 border-accent/30 border rounded shrink-0'>{tr("推理")}</span>}
              {prof.capabilities.promptCaching !== "none" && <span className='text-jade text-[9px] px-1 bg-jade/10 border-jade/30 border rounded shrink-0'>{tr("缓存")}</span>}
            </div>
            {ids.map((mid) => (
              <ChoiceRow key={`gw:${prof.id}:${mid}`} selected={activeProfile && activeModel === mid} disabled={busy !== null}
                pending={busy === `gw:${prof.id}:${mid}`} title={mid}
                subtitle={tr("上下文 {size}", { size: formatTokens(prof.contextWindow) })} onPick={() => onChoose(prof, mid)} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

interface ProviderBlockProps {
  providers: ProviderConfig[];
  currentProviderId: string | null;
  currentModel: string;
  busy: string | null;
  onChoose: (provider: ProviderConfig, model: ModelOption) => void;
}

function ProviderBlock({ providers, currentProviderId, currentModel, busy, onChoose }: ProviderBlockProps) {
  const tr = useT();
  return (
    <>
      {providers.map((provider) => {
        const providerActive = currentProviderId === provider.id;
        return (
          <div key={provider.id} className='last:mb-0 mb-1'>
            <div className='py-1 px-2 gap-1.5 items-center flex'>
              <span className='text-ink-4 tracking-wide uppercase font-medium text-[10.5px] truncate'>{tr(provider.name)}</span>
              <span className='text-ink-4 text-[9.5px] px-1.5 border-line border rounded-full shrink-0'>{tr(KIND_LABEL[provider.kind])}</span>
              {provider.kind === "demo" && <span className='text-ink-4 text-[9.5px] shrink-0'>{tr("无需 Key")}</span>}
            </div>
            {provider.models.length === 0 ? (
              <p className='md:block text-ink-4 text-[10.5px] pb-1 px-2 hidden'>{tr("该 Provider 还没有配置模型。")}</p>
            ) : provider.models.map((model) => {
              const context = typeof model.contextWindow === "number" && model.contextWindow > 0
                ? tr(" · 上下文 {size}", { size: formatTokens(model.contextWindow) }) : "";
              return (
                <ChoiceRow key={`${provider.id}:${model.id}`} selected={providerActive && currentModel === model.id}
                  disabled={busy !== null} pending={busy === `${provider.id}:${model.id}`} title={tr(model.label) || model.id}
                  subtitle={`${model.id}${context}`} onPick={() => onChoose(provider, model)} />
              );
            })}
          </div>
        );
      })}
    </>
  );
}

interface ThinkingBlockProps {
  provider: ProviderConfig;
  targetModel: string;
  settings: AppSettings | null;
  busy: string | null;
  onChoose: (level: ThinkingLevel) => void;
}

function ThinkingBlock({ provider, targetModel, settings, busy, onChoose }: ThinkingBlockProps) {
  const tr = useT();
  const profile = thinkingProfile(provider, targetModel);
  const supported = supportsThinking(provider, targetModel);
  const active = settings ? modelThinking(settings, provider, targetModel) : undefined;
  if (!supported) {
    return (
      <p className='text-ink-4 leading-relaxed text-[10px] py-2 px-3 border-line border-b'>
        {profile?.capability?.supported === false
          ? tr("接口声明此模型不支持思考。")
          : profile?.capability?.supported
            ? tr("模型支持思考，但接口未声明可用档位或当前参数协议尚未适配，使用服务商默认。")
            : tr("思考能力未知；可在模型设置中重新拉取。未确认能力时使用服务商默认。")}
      </p>
    );
  }
  const current = active || "default";
  return (
    <div className='py-3 px-3 border-line border-b'>
      <div className='text-[11px] justify-between items-center flex mb-2'>
        <span className='text-ink-3'>{tr("当前模型 · 思考程度")}</span>
        <span className='text-ink-4'>{tr("按模型记忆")}</span>
      </div>
      <div className='gap-1 grid-cols-3 grid' role="group" aria-label={tr("思考程度")}>
        {(profile?.options ?? []).map((option) => (
          <button key={option.value} type="button" aria-pressed={current === option.value} disabled={busy !== null}
            onClick={() => onChoose(option.value)}
            className={cn('text-[11px] py-1.5 px-2 rounded-md flex-1',
              current === option.value ? 'text-accent bg-accent/10' : 'hover:text-ink text-ink-3 bg-surface-2')}>
            {tr(option.label)}
          </button>
        ))}
      </div>
      <p className='text-ink-4 leading-relaxed text-[10px] mt-2'>
        {tr("仅显示当前接口已适配的档位。默认不额外指定参数；提高强度可能增加等待与 token 消耗。")}
      </p>
    </div>
  );
}

/* ------------------------------ 主组件 ------------------------------ */

export function ModelPicker(props: ModelPickerProps) {
  const {
    settings,
    providers,
    target,
    onChanged,
    sessionOverride = null,
    onSessionOverrideClear,
    variant = "footer",
    disabled = false,
    className,
  } = props;
  const tr = useT();
  const { toast } = useToast();
  const isHeader = variant === "header";
  const narrow = useMediaQuery("(max-width: 767px)");

  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [liveProviders, setLiveProviders] = React.useState<ProviderConfig[] | null>(null);
  const [gatewayState, setGatewayState] = React.useState<AiProfilesStatePublic | null>(null);
  const [fetched, setFetched] = React.useState(false);
  const anchorRef = React.useRef<HTMLSpanElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const { present, ...motion } = useOverlayMotion(open, menuRef);
  const pos = useMenuPlacement(open, anchorRef, menuRef, () => setOpen(false));

  const loadGatewayState = React.useCallback(() => {
    void apiGet<AiProfilesStatePublic>("/api/ai/providers")
      .then((data) => {
        if (data && Array.isArray(data.profiles)) setGatewayState(data);
      })
      .catch(() => {
        /* 未配置网关时忽略 */
      });
  }, []);

  React.useEffect(loadGatewayState, [loadGatewayState]);
  useDataChanged(loadGatewayState);

  const groups = React.useMemo(
    () => (liveProviders ?? providers ?? []).filter((provider) => provider.enabled && provider.available !== false),
    [liveProviders, providers],
  );
  const realProviders = React.useMemo(() => groups.filter((provider) => provider.kind !== "demo"), [groups]);
  const gatewayProfiles = React.useMemo(
    () => (gatewayState?.profiles ?? []).filter((profile) => profile.enabled),
    [gatewayState?.profiles],
  );
  const activeGatewayProfile = React.useMemo(() => {
    if (sessionOverride) {
      const pinned = gatewayProfiles.find((profile) => profile.id === sessionOverride.profileId);
      if (pinned) return sessionOverride.model ? { ...pinned, model: sessionOverride.model } : pinned;
    }
    return gatewayProfiles.find((profile) => profile.id === gatewayState?.defaultProfileId) ?? gatewayProfiles[0] ?? null;
  }, [gatewayProfiles, gatewayState?.defaultProfileId, sessionOverride]);

  const currentProviderId = settings?.models.chat.providerId ?? null;
  const currentModel = settings?.models.chat.model ?? target?.model ?? "";
  const proseProviderId = settings?.models.prose.providerId ?? null;
  const proseModel = settings?.models.prose.model ?? "";

  const currentInList = React.useMemo(() => {
    if (!currentProviderId || !currentModel) return false;
    const provider = groups.find((item) => item.id === currentProviderId);
    return Boolean(provider && provider.models.some((model) => model.id === currentModel));
  }, [groups, currentProviderId, currentModel]);

  const hasReadyModel = Boolean(activeGatewayProfile) || Boolean(target?.ready);
  const activeContextWindow = activeGatewayProfile?.contextWindow ?? target?.contextWindow;
  const staleCurrent = !activeGatewayProfile && fetched && Boolean(currentProviderId) && Boolean(currentModel) && !currentInList;
  const staleText = `${target?.providerName ?? currentProviderId ?? tr("未知 Provider")} / ${currentModel}`;

  const shortModel = (value: string) => value.replace(/^deepseek[-_\s]*/i, "");
  const fullLabel = activeGatewayProfile
    ? `${activeGatewayProfile.name} / ${activeGatewayProfile.model}`
    : !target || !target.ready
      ? tr("未配置模型")
      : target.providerKind === "demo"
        ? tr("离线演示模式 · {model}", { model: target.model })
        : `${target.providerName} / ${target.model}`;
  const label = activeGatewayProfile
    ? activeGatewayProfile.model
    : !target || !target.ready
      ? tr(narrow ? "选模型" : "未配置模型")
      : target.providerKind === "demo"
        ? tr("离线演示 · {model}", { model: target.model })
        : target.model.startsWith("deepseek-")
          ? tr("DeepSeek · {model}", { model: shortModel(target.model) })
          : tr(target.modelLabel);

  const thinkingProvider = groups.find((provider) => provider.id === target?.providerId);
  const thinkingModel = target?.model || "";
  const thinkingOn = Boolean(thinkingProvider && supportsThinking(thinkingProvider, thinkingModel));
  const activeThinking = thinkingProvider && settings ? modelThinking(settings, thinkingProvider, thinkingModel) : undefined;

  const openSettings = React.useCallback(() => {
    setOpen(false);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { section: "providers" } }));
    }
  }, []);

  React.useEffect(() => {
    if (!open) { return; }
    let alive = true;
    setFetched(false);
    setError(null);
    apiGet<{ items: ProviderConfig[] }>("/api/providers")
      .then((data) => {
        if (alive) setLiveProviders(Array.isArray(data?.items) ? data.items : []);
      })
      .catch(() => {
        /* 拉取失败时退回父级列表 */
      })
      .finally(() => {
        if (alive) setFetched(true);
      });
    loadGatewayState();
    return () => {
      alive = false;
    };
  }, [open, loadGatewayState]);

  const reportFailure = React.useCallback(
    (cause: unknown) => {
      const info = humanizeAiError(cause);
      setError(info.hint ? tr("{title}：{hint}", { title: info.title, hint: info.hint }) : info.title);
    },
    [tr],
  );

  const chooseThinking = async (value: ThinkingLevel) => {
    if (busy || !target) return;
    setBusy("thinking"); setError(null);
    try {
      const updated = await apiPatch<AppSettings>("/api/settings", {
        modelThinking: { [thinkingKey(target.providerId, target.model)]: value },
      });
      onChanged(updated); notifyDataChanged("settings");
    } catch (cause) {
      reportFailure(cause);
    } finally {
      setBusy(null);
    }
  };

  const chooseGatewayModel = async (prof: ModelProfile, modelId: string) => {
    if (busy) return;
    setBusy(`gw:${prof.id}:${modelId}`); setError(null);
    try {
      const next = await apiPatch<AiProfilesStatePublic>("/api/ai/providers", {
        defaultProfileId: prof.id,
        profile: { id: prof.id, model: modelId },
      });
      setGatewayState(next); onSessionOverrideClear?.(); notifyDataChanged("providers");
      toast({ title: tr("默认模型已切换"), description: `${prof.name} / ${modelId}`, tone: "success" });
      setOpen(false);
    } catch (cause) {
      reportFailure(cause);
    } finally {
      setBusy(null);
    }
  };

  const chooseProviderModel = async (provider: ProviderConfig, model: ModelOption) => {
    if (busy) return;
    const alreadyBoth =
      currentProviderId === provider.id && currentModel === model.id && proseProviderId === provider.id && proseModel === model.id;
    if (alreadyBoth) {
      setOpen(false);
      return;
    }
    setBusy(`${provider.id}:${model.id}`); setError(null); onSessionOverrideClear?.();
    try {
      const updated = await apiPatch<AppSettings>("/api/settings", {
        models: {
          chat: { providerId: provider.id, model: model.id },
          prose: { providerId: provider.id, model: model.id },
        },
      });
      onChanged(updated); notifyDataChanged("settings"); notifyDataChanged("providers");
      toast({ title: tr("默认模型已切换"), description: `${tr(provider.name)} / ${tr(model.label) || model.id}`, tone: "success" });
      setOpen(false);
    } catch (cause) {
      reportFailure(cause);
    } finally {
      setBusy(null);
    }
  };

  const footerActionClass =
    'hover:text-ink hover:bg-surface-2 duration-150 transition-colors text-ink-2 text-[12px] text-left py-1.5 px-2 rounded-sm gap-2 items-center w-full flex';
  const thinkingLabel = THINKING_OPTIONS.find((option) => option.value === (activeThinking || "default"))?.label ?? "";

  const titleText = hasReadyModel
    ? tr("默认模型：{label}{context}（点击切换）", {
        label,
        context: activeContextWindow ? tr(" · 上下文 {size}", { size: formatTokens(activeContextWindow) }) : "",
      })
    : tr("还没有可用的模型，点击选择或去设置");
  const volumeText = gatewayProfiles.length > 0
    ? tr("{count} 个多平台档位", { count: gatewayProfiles.length })
    : realProviders.length > 0
      ? tr("{count} 个模型服务", { count: realProviders.length })
      : tr("仅离线演示");
  const showDemoHint = !activeGatewayProfile && gatewayProfiles.length === 0 && realProviders.length === 0;

  return (
    <span ref={anchorRef} className='max-w-full min-w-0 inline-flex'>
      <button type="button" aria-label={tr("选择默认模型")} aria-haspopup="dialog" aria-expanded={open} title={titleText}
        disabled={disabled} onClick={() => { setError(null); setOpen((value) => !value); }}
        className={cn('disabled:opacity-60 disabled:cursor-not-allowed duration-150 transition-colors gap-1 items-center min-w-0 inline-flex',
          isHeader
            ? 'dark:text-ink-3 hover:text-ink-2 hover:border-accent/40 text-ink-3 text-[10.5px] py-0.5 px-2 bg-surface-2 border-line border rounded-full shrink-0 max-w-[140px]'
            : 'dark:text-ink-3 hover:text-ink-2 hover:bg-surface-2 text-ink-3 text-[11px] py-1 px-1.5 rounded-sm max-w-full',
          className)}>
        <span className={cn('rounded-full shrink-0 size-1.5', hasReadyModel ? "bg-success" : "bg-gold")} aria-hidden />
        <span className='truncate' title={fullLabel}>{label}</span>
        {thinkingOn && <span className='text-ink-4 text-[9px] shrink-0'>{tr("思考·{level}", { level: tr(thinkingLabel) })}</span>}
        <ChevronDown className='opacity-70 shrink-0 size-2.5' />
      </button>

      {present && createPortal(
        <div ref={menuRef} {...motion} data-yf-menu-side={pos?.below === false ? "above" : undefined} role="dialog"
          aria-label={tr("选择默认模型")}
          className='yf-menu-motion fixed z-[90] max-h-[calc(100dvh-16px)] overflow-y-auto rounded-md border border-line bg-surface text-ink shadow-float'
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: MENU_WIDTH }}>
          <div className='py-2 px-3 border-line border-b gap-2 justify-between items-baseline flex'>
            <span className='text-ink font-medium text-[12.5px]'>{tr("选择默认模型")}</span>
            <span className='text-ink-4 text-[10.5px]'>{volumeText}</span>
          </div>

          {thinkingProvider && (
            <ThinkingBlock provider={thinkingProvider} targetModel={thinkingModel} settings={settings} busy={busy} onChoose={(level) => void chooseThinking(level)} />
          )}

          <div className='scroll-thin max-h-[min(380px,55vh)] overflow-y-auto p-1.5'>
            {showDemoHint && (
              <div className='dark:bg-gold-soft/30 text-ink-2 leading-relaxed text-[11px] py-2 px-2.5 bg-gold-soft/70 border-gold/25 border rounded-sm mb-1.5 mx-1'>
                <p className='text-ink font-medium'>{tr("正在使用离线演示模式（无需 Key）")}</p>
                <p className='text-ink-3 mt-0.5'>
                  {tr("演示模式不会调用外部服务，适合先体验流程；在设置中配置多平台模型档位并填入 API Key 即可接入真实模型。")}
                </p>
              </div>
            )}

            {staleCurrent && (
              <div className='text-ink-3 leading-relaxed text-[11px] py-2 px-2.5 bg-surface-2 border-line border rounded-sm mb-1.5 mx-1'>
                <p className='text-ink-2 font-medium gap-1 items-center flex'>
                  <CircleAlert className='shrink-0 size-3' />
                  {tr("当前默认模型 未找到（去设置检查）")}
                </p>
                <p className='text-ink-4 break-all mt-0.5'>{tr("{model} 可能已被删除、停用或改名。", { model: staleText })}</p>
                <button type="button" onClick={openSettings} className='hover:opacity-80 duration-150 transition-opacity underline-offset-2 underline text-accent text-[11px] mt-1'>
                  {tr("打开模型服务设置")}
                </button>
              </div>
            )}

            {error && <div className='text-danger leading-relaxed text-[11px] py-2 px-2.5 bg-danger/10 border-danger/25 border rounded-sm mb-1.5 mx-1'>{error}</div>}

            <GatewayBlock profiles={gatewayProfiles} activeId={activeGatewayProfile?.id ?? null} activeModel={activeGatewayProfile?.model}
              busy={busy} onChoose={(prof, id) => void chooseGatewayModel(prof, id)} />

            {groups.length === 0 && gatewayProfiles.length === 0 && (
              <p className='text-ink-4 text-[11.5px] text-center py-4 px-2.5'>{tr("还没有已启用的 Provider，去设置里添加一个吧。")}</p>
            )}

            <ProviderBlock providers={groups} currentProviderId={currentProviderId} currentModel={currentModel}
              busy={busy} onChoose={(provider, model) => void chooseProviderModel(provider, model)} />
          </div>

          <div className='p-1.5 border-line border-t'>
            <button type="button" onClick={openSettings} className={footerActionClass}>
              <Settings2 className='text-ink-3 shrink-0 size-3.5' />
              <span className='flex-1 min-w-0'>
                <span className='block'>{tr("管理模型服务")}</span>
                <span className='text-ink-4 text-[10.5px] block'>{tr("添加 / 启用多平台模型档位，配置默认模型")}</span>
              </span>
            </button>
            <button type="button" onClick={openSettings} className={footerActionClass}>
              <RefreshCw className='text-ink-3 shrink-0 size-3.5' />
              <span className='flex-1 min-w-0'>
                <span className='block'>{tr("拉取模型列表")}</span>
                <span className='text-ink-4 text-[10.5px] block'>{tr("打开「设置 → 模型服务」，重新拉取或手动添加模型")}</span>
              </span>
            </button>
          </div>
        </div>,
        yanfieldPortal(),
      )}
    </span>
  );
}

export default ModelPicker;
