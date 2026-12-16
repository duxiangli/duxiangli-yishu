"use client";

import Link from "next/link";
import { CircleAlert, ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import type { AgentDef } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { openSettingsDialog } from "@/components/settings/open";
import type { ModelTargetInfo } from "./model-info";
import { agentInitial, AGENT_TINT_CLASS } from "./utils";

const ASK_ROWS: ReadonlyArray<readonly [string, string]> = [
  ["检查节奏", "看看第一章，说说节奏上的问题"],
  ["校对错别字", "把最新一章的错别字改掉"],
  ["起草章纲", "为下一章写一个章纲"],
];

export interface WelcomePanelProps {
  agent: AgentDef; model: ModelTargetInfo | null;
  onPickSkill: (prompt: string, label: string) => void;
  disabled?: boolean; className?: string;
}

function ProviderSettingsLink({ tone, children }: { tone: "first" | "below"; children: ReactNode }) {
  return (
    <Link
      href="/settings"
      onClick={(event) => {
        event.preventDefault();
        openSettingsDialog("providers");
      }}
      className={cn(
        'text-accent inline-flex items-center gap-0.5 font-medium underline-offset-2 hover:underline',
        tone === "first" ? "mt-1" : "mt-0.5",
      )}
    >
      {children}
      <ArrowRight className='size-3' />
    </Link>
  );
}

interface NoticeBoxInput {
  tone: "demo" | "missing";
  title: string;
  body?: string;
  linkLabel: string;
}

function NoticeBox({ tone, title, body, linkLabel }: NoticeBoxInput) {
  const layout = cn(
    'bg-gold-soft/60 text-ink-2 dark:bg-gold-soft/30 rounded-md border border-gold/25 px-3 py-2 text-[11px] leading-relaxed',
    tone === "missing" && 'hidden md:block',
  );
  return (
    <div className={layout}>
      <p className='text-ink flex items-center gap-1 font-medium'>
        <CircleAlert className='size-3.5 shrink-0 text-gold' />
        {title}
      </p>
      {body ? <p className='text-ink-3 mt-0.5'>{body}</p> : null}
      <ProviderSettingsLink tone={tone === "demo" ? "first" : "below"}>{linkLabel}</ProviderSettingsLink>
    </div>
  );
}

interface SkillAskInput {
  title: string;
  prompt: string;
  disabled: boolean;
  onPick: (prompt: string, label: string) => void;
}

function SkillAskButton({ title, prompt, disabled, onPick }: SkillAskInput) {
  const tr = useT();
  return (
    <button
      type="button"
      disabled={disabled}
      title={tr(prompt)}
      onClick={() => onPick(tr(prompt), title)}
      className='bg-surface-2 text-ink-2 hover:bg-accent-soft hover:text-accent focus-visible:outline-accent rounded-full px-2.5 py-1 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-60'
    >
      {tr(title)}
    </button>
  );
}

export function WelcomePanel({ agent: persona, model, onPickSkill, disabled = false, className }: WelcomePanelProps) {
  const tr = useT();
  const tint = AGENT_TINT_CLASS[persona.tint];
  const isDemo = model?.providerKind === "demo";
  const noModel = model === null || !model.ready;

  return (
    <div className={cn('fade-in flex flex-col gap-3.5 px-1 py-3', className)}>
      {isDemo ? (
        <NoticeBox tone="demo" title={tr("离线演示模式（无需 Key）")}
          body={tr("当前不会调用外部服务。多步任务需要真实模型，请在设置 → 模型服务中配置。")}
          linkLabel={tr("去设置模型与 API Key")} />
      ) : noModel ? (
        <NoticeBox tone="missing" title={tr("还没有可用的模型，发送会失败")}
          linkLabel={tr("去设置添加 Provider")} />
      ) : null}

      <div className='flex flex-col items-center text-center'>
        <span aria-hidden className={cn('flex size-11 items-center justify-center rounded-lg font-serif text-[20px]', tint.avatar)}>
          {agentInitial(persona)}
        </span>
        <h3 className='text-ink mt-2.5 font-serif text-[17px]'>{localizedAgentName(persona)}</h3>
        <p className='text-ink-3 mt-2 max-w-[340px] whitespace-pre-wrap text-[12px] leading-relaxed'>
          {tr(persona.greeting)}
        </p>
      </div>

      <div role="group" aria-label={tr("示例提问")} className='flex flex-wrap items-center justify-center gap-1.5'>
        {ASK_ROWS.map(([label, instruction]) => (
          <SkillAskButton key={label} title={label} prompt={instruction} disabled={disabled} onPick={onPickSkill} />
        ))}
      </div>
    </div>
  );
}

export default WelcomePanel;
