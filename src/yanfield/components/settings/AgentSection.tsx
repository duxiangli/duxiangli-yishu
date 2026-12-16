"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import { Badge, Button, Card, Input, Textarea, useToast } from "@/components/ui/kit";
import {
  AGENTS, CUSTOM_AGENT, DEFAULT_APP_SETTINGS, applyAgentOverride,
  type AgentDef, type AgentId, type AgentPersonaOverride, type AppSettings,
} from "@/lib/types";
import { AGENT_TINT_CLASS, agentInitial } from "@/components/ai/utils";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";

export interface AgentSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

type FieldKey = keyof AgentPersonaOverride;

const FORM_ROWS: { key: FieldKey; title: string; area?: boolean; lines?: number; note?: string }[] = [
  { key: "name", title: "名称" },
  { key: "role", title: "职责（一句话）" },
  { key: "description", title: "人设说明", area: true, lines: 3, note: "写给模型看的人设定位，会拼进 system prompt。" },
  { key: "greeting", title: "问候语", area: true, lines: 2, note: "AI 面板没有对话时显示的开场白。" },
  { key: "instructions", title: "额外要求", area: true, lines: 3, note: "附加在提示词最后，适合约束语气、句式与禁忌。" },
];

const LIMIT = 500;
const EXTRA_SAMPLE = "例如：多用短句和具体动作，少用成语；每段不超过三行。";
const BLANK_OVERRIDE: AgentPersonaOverride = { name: "", role: "", description: "", greeting: "", instructions: "" };
const CUSTOM_KEYS = { name: "name", role: "role", description: "persona", greeting: "greeting" } as const;

interface AgentRow {
  slot: string;
  id: AgentId;
  own: boolean;
  shown: AgentDef;
  values: Record<FieldKey, string>;
  tips: Record<FieldKey, string>;
  customized: boolean;
}

function hasText(override?: AgentPersonaOverride | null): boolean {
  if (!override) return false;
  const keys: FieldKey[] = ["name", "role", "description", "greeting", "instructions"];
  return keys.some((key) => Boolean(override[key]?.trim()));
}

function makeRows(settings: AppSettings, customAgent: AppSettings["customAgent"]): AgentRow[] {
  const overrides = settings.agentOverrides ?? {};
  const rows: AgentRow[] = AGENTS.map((agent) => {
    const patch = overrides[agent.id];
    return {
      slot: agent.id, id: agent.id, own: false, shown: applyAgentOverride(agent, patch),
      values: { name: patch?.name ?? "", role: patch?.role ?? "", description: patch?.description ?? "", greeting: patch?.greeting ?? "", instructions: patch?.instructions ?? "" },
      tips: { name: agent.name, role: agent.role, description: agent.description, greeting: agent.greeting, instructions: EXTRA_SAMPLE },
      customized: hasText(patch),
    };
  });
  const customExtra = overrides.custom;
  const instruction = customExtra?.instructions?.trim();
  const customPersona: AgentDef = {
    ...CUSTOM_AGENT,
    name: customAgent.name.trim() || CUSTOM_AGENT.name,
    role: customAgent.role.trim() || CUSTOM_AGENT.role,
    greeting: customAgent.greeting.trim() || CUSTOM_AGENT.greeting,
    description: customAgent.persona.trim() || CUSTOM_AGENT.description,
    ...(instruction ? { instructions: instruction } : {}),
  };
  rows.push({
    slot: "custom", id: "custom", own: true, shown: customPersona,
    values: { name: customAgent.name, role: customAgent.role, description: customAgent.persona, greeting: customAgent.greeting, instructions: customExtra?.instructions ?? "" },
    tips: {
      name: DEFAULT_APP_SETTINGS.customAgent.name, role: DEFAULT_APP_SETTINGS.customAgent.role,
      description: DEFAULT_APP_SETTINGS.customAgent.persona, greeting: DEFAULT_APP_SETTINGS.customAgent.greeting,
      instructions: EXTRA_SAMPLE,
    },
    customized: hasText(customExtra),
  });
  return rows;
}

function AgentCard({
  row, frozen, tr, onRestore, onWrite,
}: {
  row: AgentRow; frozen: boolean; tr: Translate; onRestore: () => void; onWrite: (key: FieldKey, value: string) => void;
}) {
  const tint = AGENT_TINT_CLASS[row.shown.tint];
  const badge = row.own ? <Badge>{tr("自定义")}</Badge> : row.customized ? <Badge tone="accent">{tr("已自定义")}</Badge> : <Badge>{tr("默认")}</Badge>;
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-sm font-serif text-sm", tint.avatar)} aria-hidden>{agentInitial(row.shown)}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5"><span className="truncate text-[13.5px] font-medium text-ink">{row.shown.name}</span>{badge}</div>
            <p className="mt-0.5 truncate text-[11.5px] text-ink-3">{row.shown.role}</p>
          </div>
        </div>
        <Button variant="secondary" size="sm" className="shrink-0" icon={<RotateCcw className="size-3.5" aria-hidden />} onClick={onRestore} disabled={frozen}>{tr("恢复默认")}</Button>
      </div>
      <div className="mt-4 grid gap-3 @min-[640px]/settings:grid-cols-2">
        {FORM_ROWS.map((field) => {
          const text = row.values[field.key];
          const intro = field.note ? tr(field.note) : "";
          const hint = field.key === "instructions" ? `${intro} ${tr("{count}/{limit} 字", { count: text.length, limit: LIMIT })}`.trim() : intro;
          const shared = {
            label: tr(field.title), value: text, maxLength: LIMIT, hint,
            placeholder: field.key === "instructions" ? tr(EXTRA_SAMPLE) : row.tips[field.key] || undefined,
          };
          const span = field.area && field.lines ? "@min-[640px]/settings:col-span-2" : undefined;
          return (
            <div key={field.key} className={cn(span)}>
              {field.area && field.lines
                ? <Textarea {...shared} rows={field.lines} onChange={(event) => onWrite(field.key, event.target.value)} />
                : <Input {...shared} onChange={(event) => onWrite(field.key, event.target.value)} />}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function AgentSection({ settings, update }: AgentSectionProps) {
  const tr = useT();
  const { toast } = useToast();
  if (!settings) return null;
  const overrides = settings.agentOverrides ?? {};
  const customAgent = settings.customAgent ?? DEFAULT_APP_SETTINGS.customAgent;
  const rows = makeRows(settings, customAgent);
  const customChanged = JSON.stringify(customAgent) !== JSON.stringify(DEFAULT_APP_SETTINGS.customAgent);
  const dirty = Object.keys(overrides).length > 0 || customChanged;

  const patchOverride = (id: AgentId, key: FieldKey, value: string) => {
    update({ agentOverrides: { ...overrides, [id]: { ...(overrides[id] ?? {}), [key]: value } } });
  };

  const writeField = (row: AgentRow, key: FieldKey, value: string) => {
    if (!row.own) { patchOverride(row.id, key, value); return; }
    if (key === "instructions") { patchOverride("custom", "instructions", value); return; }
    update({ customAgent: { ...customAgent, [CUSTOM_KEYS[key]]: value } });
  };

  const restoreOne = (row: AgentRow) => {
    if (row.own) update({ customAgent: DEFAULT_APP_SETTINGS.customAgent, agentOverrides: { ...overrides, custom: BLANK_OVERRIDE } });
    else update({ agentOverrides: { ...overrides, [row.id]: BLANK_OVERRIDE } });
    toast({ title: tr("已恢复「{name}」的默认人设", { name: row.shown.name }), description: tr("改动会自动保存。"), tone: "success" });
  };

  const restoreAll = () => {
    const blank: AppSettings["agentOverrides"] = { custom: BLANK_OVERRIDE };
    AGENTS.forEach((agent) => { blank[agent.id] = BLANK_OVERRIDE; });
    update({ agentOverrides: blank, customAgent: DEFAULT_APP_SETTINGS.customAgent });
    toast({ title: tr("已恢复全部智能体的默认人设"), description: tr("改动会自动保存。"), tone: "success" });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-serif text-lg text-ink">{tr("智能体")}</h2>
          <p className="mt-1 max-w-[62ch] text-[12px] leading-6 text-ink-3">{tr("这里改的是右侧 AI 面板里智能体的名字、职责、人设与额外要求，改动会同时用于对话提示词，并自动保存。留空表示沿用内置默认。")}</p>
        </div>
        <Button variant="secondary" size="sm" className="shrink-0" icon={<RotateCcw className="size-3.5" />} onClick={restoreAll} disabled={!dirty}>{tr("恢复默认")}</Button>
      </div>
      {rows.map((row) => (
        <AgentCard
          key={row.slot} row={row} tr={tr}
          frozen={row.own ? !customChanged && !hasText(overrides.custom) : !row.customized}
          onRestore={() => restoreOne(row)}
          onWrite={(key, value) => writeField(row, key, value)}
        />
      ))}
    </div>
  );
}
