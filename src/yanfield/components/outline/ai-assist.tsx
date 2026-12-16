"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Check, PenLine, RefreshCw, Sparkles, Square, TriangleAlert, WandSparkles } from "lucide-react";
import { Button, Kbd, Markdown, Segmented, Select, Sheet, Skeleton, Textarea, useToast } from "@/components/ui/kit";
import { streamAiTask, useApi } from "@/lib/client/api";
import { buildFieldInstruction, composeAssistBrief, type AssistMode } from "@/lib/ai/assist-brief";
import { useT, type Translate } from "@/lib/i18n";
import { diagnoseAiError } from "@/lib/ai/error-diagnosis";
import { describeAiSpend } from "@/components/ai/AiSpendLine";
import { AI_FEATURE_LABEL, type AiFeature, type AiStreamEvent, type AiUsage, type AppSettings, type ID } from "@/lib/types";

export type AiAssistMode = AssistMode;

export interface AiTargetOption { value: string; label: string; }

export interface AiAssistSheetProps {
  open: boolean; onClose: () => void; title: string;
  feature: AiFeature; novelId: ID; chapterId?: ID | null;
  instruction?: string; selection?: string; field?: string;
  modes?: AiAssistMode[]; defaultMode?: AiAssistMode;
  targets: AiTargetOption[]; defaultTarget?: string;
  onAdopt: (text: string, target: string) => void;
  adoptHint?: string; onError?: (raw: string) => void;
}

interface ModelMeta { provider: string; model: string; }

const MODE_LABELS: Record<AiAssistMode, string> = { write: "完善", continue: "续写", polish: "优化" };
const FIELD_MODE_SET: AiAssistMode[] = ["write", "continue", "polish"];
const FOCUS_CLASS = "[&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60";

function modeBadge(mode: AiAssistMode): ReactNode {
  const icons: Record<AiAssistMode, ReactNode> = {
    write: <PenLine className="size-3.5" />,
    continue: <ArrowRight className="size-3.5" />,
    polish: <WandSparkles className="size-3.5" />,
  };
  return icons[mode];
}

function friendlyFailure(raw: string, translate: Translate): string {
  const detail = (raw || "").trim();
  if (detail.length === 0) return translate("生成失败，请稍后重试。");
  if (/aborterror|aborted/i.test(detail)) return translate("已停止本次生成。");
  const report = diagnoseAiError(detail);
  return [report.title, report.detail, report.action].map((part) => translate(part)).filter(Boolean).join("\n");
}

function placeholderFor(mode: AiAssistMode | null, hasDraft: boolean, translate: Translate): string {
  if (mode === "write") {
    return hasDraft
      ? translate("还想怎么完善？例如：补上代价和例外。留空就按已有内容来写。")
      : translate("先写你已经想到的。例如：渡口只在退潮时开启，进去的人要留下一段记忆。");
  }
  if (mode === "continue") {
    return hasDraft ? translate("接着往哪写？例如：补一条没人知道的例外。可留空。") : translate("从哪写起？可留空，按本书已有设定来补。");
  }
  if (mode === "polish") return translate("想改哪一点？例如：更具体，少一点空话。可留空。");
  return hasDraft ? translate("还想怎么完善？留空则按已有内容和本书设定来写。") : translate("先写你已经想到的。留空则按本书已有设定来补。");
}

export function buildAiInstruction(mode: AiAssistMode, field: string, current?: string): string {
  const hasDraft = Boolean(current && current.trim().length > 0);
  return buildFieldInstruction(mode, field, hasDraft);
}

function ErrorNotice({ text, raw, translate, onRetry }: { text: string; raw: string; translate: Translate; onRetry: () => void }) {
  return (
    <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12.5px] leading-relaxed text-danger overflow-x-hidden">
      <div className="items-start gap-2 flex">
        <TriangleAlert className="size-4 shrink-0 mt-0.5" />
        <span className="flex-1 break-all whitespace-pre-wrap min-w-0">{text}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-2">
        <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={onRetry}>{translate("重试")}</Button>
        {raw ? (
          <details className="flex-1 min-w-0">
            <summary className="text-[11px] text-ink-4 cursor-pointer">{translate("查看原始技术详情")}</summary>
            <pre className="max-h-40 overflow-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-surface-2 p-2 text-[11px] text-ink-3 mt-1">{raw}</pre>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function ResultBox({ hasRun, inFlight, text, translate }: { hasRun: boolean; inFlight: boolean; text: string; translate: Translate }) {
  if (!hasRun) return null;
  return (
    <div className="rounded-md border border-line bg-surface p-3 min-h-[240px]">
      {text
        ? <Markdown text={text} className={inFlight ? "ai-caret" : undefined} />
        : inFlight
          ? (
            <div className="space-y-2.5">
              <Skeleton className="w-4/5 h-3.5" /><Skeleton className="w-full h-3.5" /><Skeleton className="w-3/5 h-3.5" />
              <Skeleton className="w-11/12 h-3.5" /><Skeleton className="w-2/5 h-3.5" />
            </div>
          )
          : <p className="text-ink-3 text-[13px]">{translate("这次没有生成出内容。可以改一下想法，再点「重新生成」。")}</p>}
    </div>
  );
}

export function AiAssistSheet(props: AiAssistSheetProps) {
  const {
    open, onClose, title, feature, novelId, chapterId, instruction = "", selection, field,
    modes, defaultMode = "write", targets, defaultTarget, onAdopt, adoptHint, onError,
  } = props;
  const translate = useT();
  const toastBox = useToast();
  const settingsApi = useApi<AppSettings>(open ? "/api/settings" : null);

  const [text, setText] = useState("");
  const [meta, setMeta] = useState<ModelMeta | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const [hasRun, setHasRun] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawError, setRawError] = useState("");
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [idea, setIdea] = useState("");
  const [mode, setMode] = useState<AiAssistMode>(defaultMode);
  const [target, setTarget] = useState(defaultTarget ?? targets[0]?.value ?? "");

  const controllerRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);
  const activeRef = useRef(false);
  const ideaRef = useRef(idea);
  const modeRef = useRef(mode);
  const textareaWrapRef = useRef<HTMLDivElement>(null);
  ideaRef.current = idea;
  modeRef.current = mode;

  const availableModes = modes && modes.length > 0 ? modes : null;
  const draft = selection?.trim() ?? "";
  const hasDraft = draft.length > 0;

  const stopRun = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    activeRef.current = false;
    setInFlight(false);
  }, []);

  const startRun = useCallback(() => {
    if (activeRef.current) return;
    const baseInstruction = field && availableModes
      ? buildFieldInstruction(modeRef.current, field, draft.length > 0)
      : instruction;
    const brief = composeAssistBrief({ instruction: baseInstruction, idea: ideaRef.current, draft: selection });
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const runId = ++runIdRef.current;
    activeRef.current = true;
    setText(""); setMeta(null); setError(null); setUsage(null); setHasRun(true); setInFlight(true);

    const reportError = (raw: string) => {
      setError(friendlyFailure(raw, translate));
      setRawError(raw);
      onError?.(raw);
      activeRef.current = false;
      setInFlight(false);
    };

    streamAiTask(
      {
        novelId,
        chapterId: chapterId ?? null,
        feature,
        message: brief.message,
        instruction: brief.instruction,
        ...(brief.selection ? { selection: brief.selection } : {}),
      },
      {
        signal: controller.signal,
        onEvent: (event: AiStreamEvent) => {
          if (runId !== runIdRef.current) return;
          if (event.type === "meta") {
            setMeta({ provider: event.provider, model: event.model });
          } else if (event.type === "delta") {
            setText((previous) => previous + event.text);
          } else if (event.type === "error") {
            reportError(event.message ?? "");
          } else if (event.type === "done") {
            setUsage(event.usage);
            activeRef.current = false;
            setInFlight(false);
          }
        },
      },
    ).catch((cause: unknown) => {
      if (runId !== runIdRef.current || controller.signal.aborted) return;
      reportError(cause instanceof Error ? cause.message : "");
    }).finally(() => {
      if (runId !== runIdRef.current) return;
      activeRef.current = false;
      setInFlight(false);
    });
  }, [availableModes, chapterId, draft, feature, field, instruction, novelId, onError, selection, translate]);

  useEffect(() => {
    if (!open) {
      stopRun();
      return;
    }
    controllerRef.current?.abort();
    controllerRef.current = null;
    runIdRef.current += 1;
    activeRef.current = false;
    setText(""); setMeta(null); setError(null); setInFlight(false); setHasRun(false); setUsage(null);
    setIdea("");
    setMode(defaultMode);
    setTarget(defaultTarget ?? targets[0]?.value ?? "");
    const focusTimer = window.setTimeout(() => {
      textareaWrapRef.current?.querySelector("textarea")?.focus();
    }, 40);
    return () => window.clearTimeout(focusTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => { controllerRef.current?.abort(); }, []);

  const adoptResult = () => {
    const value = text.trim();
    if (!value) return;
    const chosen = targets.find((item) => item.value === target) ?? targets[0];
    onAdopt(value, chosen?.value ?? "");
    toastBox.toast({ title: translate("已采纳 AI 结果"), description: translate(adoptHint ?? "内容已回填到编辑区，记得点击保存。"), tone: "success" });
    onClose();
  };

  const handleIdeaKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || (!event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    startRun();
  };

  const modelCaption = meta ? `${meta.provider} · ${meta.model}` : inFlight ? translate("等待模型响应…") : translate("尚未请求模型");
  const effectiveMode = availableModes ? mode : null;

  const footer = (
    <div className={`flex items-center gap-2 ${FOCUS_CLASS}`}>
      {targets.length > 1 ? (
        <div className="flex-1 min-w-0">
          <Select aria-label={translate("采纳到")} value={target} onChange={(event) => setTarget(event.target.value)} options={targets} />
        </div>
      ) : (
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-3 sm:inline hidden">{translate("采纳后写入当前编辑区，保存后生效")}</span>
      )}
      <div className="shrink-0 items-center gap-2 flex">
        {inFlight ? (
          <Button variant="secondary" size="sm" icon={<Square className="size-3.5" />} onClick={stopRun}>{translate("停止")}</Button>
        ) : (
          <Button variant={hasRun ? "secondary" : "primary"} size="sm" icon={hasRun ? <RefreshCw className="size-3.5" /> : <Sparkles className="size-3.5" />} onClick={startRun}>
            {hasRun ? translate("重新生成") : translate("开始生成")}
          </Button>
        )}
        <Button variant="primary" size="sm" icon={<Check className="size-3.5" />} disabled={inFlight || !text.trim()} onClick={adoptResult}>{translate("采纳")}</Button>
      </div>
    </div>
  );

  return (
    <Sheet
      open={open} onClose={onClose} width={560}
      title={<span className="min-w-0 items-center gap-2 inline-flex"><Sparkles className="shrink-0 text-accent size-4" /><span className="truncate">{title}</span></span>}
      footer={footer}
    >
      <div className={`space-y-3 px-4 py-4 ${FOCUS_CLASS}`}>
        <div className="items-center justify-between gap-3 text-[11px] text-ink-3 flex">
          <span className="items-center gap-1.5 inline-flex"><WandSparkles className="text-jade size-3.5" />{translate(AI_FEATURE_LABEL[feature])}</span>
          <span className="truncate text-ink-3 min-w-0" title={modelCaption}>{modelCaption}</span>
        </div>
        {usage ? (
          <p className="tabular-nums text-ink-2 text-[12px]">
            {translate("本次 {spend}", { spend: describeAiSpend(usage.promptTokens, usage.completionTokens, settingsApi.data?.aiPricing ?? { inputPerMillion: 0, outputPerMillion: 0 }) })}
          </p>
        ) : null}

        {availableModes ? (
          <Segmented
            size="sm" value={mode}
            onChange={(value) => { if (value === "write" || value === "continue" || value === "polish") setMode(value); }}
            options={availableModes.map((item) => ({ value: item, label: translate(MODE_LABELS[item]), icon: modeBadge(item) }))}
          />
        ) : null}

        <div ref={textareaWrapRef}>
          <Textarea
            label={translate("你的想法")} rows={4} value={idea} placeholder={placeholderFor(effectiveMode, hasDraft, translate)}
            hint={<span className="items-center gap-1 inline-flex"><Kbd>Ctrl</Kbd><span>+</span><Kbd>Enter</Kbd></span>}
            onChange={(event) => setIdea(event.target.value)} onKeyDown={handleIdeaKey}
          />
        </div>
        <p className="leading-relaxed text-ink-3 text-[11.5px]">
          {hasDraft
            ? translate("会在已有内容上完善，并保留你写下的关键信息。点「开始生成」才会请求模型。")
            : translate("先把想到的写在这里，再让它写成能直接用的成稿。点「开始生成」才会请求模型。")}
        </p>

        {hasDraft ? (
          <div className="border border-line bg-surface-2 px-3 py-2 rounded-md">
            <p className="text-ink-3 text-[11px]">{translate("已有内容")}</p>
            <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-2 mt-1">{draft}</p>
          </div>
        ) : null}

        {error ? <ErrorNotice text={error} raw={rawError} translate={translate} onRetry={startRun} /> : null}
        <ResultBox hasRun={hasRun} inFlight={inFlight} text={text} translate={translate} />

        <p className="leading-relaxed text-ink-3 text-[11px]">
          {translate("AI 只提供草稿。面板不会自动改写作品数据，采纳并保存后才会写回；如与设定冲突，以你确认后的版本为准。")}
        </p>
      </div>
    </Sheet>
  );
}

export interface AiAssistButtonProps {
  feature: AiFeature; novelId: ID; chapterId?: ID | null;
  field: string; value?: string; onAdopt: (text: string) => void;
  label?: string; size?: "sm" | "md"; className?: string;
}

export function AiAssistButton(props: AiAssistButtonProps) {
  const { feature, novelId, chapterId, field, value, onAdopt, label, size = "sm", className } = props;
  const translate = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost" size={size} icon={<Sparkles className="size-3.5" />} onClick={() => setOpen(true)}
        className={className ?? "h-7 px-2 text-[12px] text-accent hover:bg-accent-soft"}
      >
        {label ?? translate("AI 帮我写")}
      </Button>
      <AiAssistSheet
        open={open} onClose={() => setOpen(false)} title={translate("AI 帮我写 · {field}", { field })}
        feature={feature} novelId={novelId} chapterId={chapterId} field={field}
        modes={FIELD_MODE_SET} selection={value} targets={[{ value: "field", label: field }]}
        onAdopt={(result) => onAdopt(result)}
      />
    </>
  );
}
