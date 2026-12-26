"use client";

import { RotateCcw } from "lucide-react";
import { AGENT_TINT_CLASS, agentInitial } from "@/components/ai/utils";
import { cn } from "@/lib/ui/cn";
import { useT, type Translate } from "@/lib/i18n";
import { useToast, Textarea, Input, Card, Button, Badge } from "@/components/ui/kit";
import {
  AGENTS,
  CUSTOM_AGENT,
  DEFAULT_APP_SETTINGS,
  applyAgentOverride,
  type AgentId,
  type AgentPersonaOverride,
  type AppSettings,
} from "@/lib/types";

export interface AgentSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

type PersonaField = keyof AgentPersonaOverride;

type FieldSpec = {
  key: PersonaField;
  caption: string;
  multiline?: boolean;
  rows?: number;
  note?: string;
};

/** 每张智能体卡片上的五个字段。 */
const PERSONA_FIELDS: ReadonlyArray<FieldSpec> = [
  { key: "name", caption: "名称" },
  { key: "role", caption: "职责（一句话）" },
  { key: "description", caption: "人设说明", multiline: true, rows: 3, note: "写给模型看的定位，会拼进系统提示词。" },
  { key: "greeting", caption: "问候语", multiline: true, rows: 2, note: "面板空对话时的开场白。" },
  { key: "instructions", caption: "额外要求", multiline: true, rows: 3, note: "附加在提示词末尾，约束语气与禁忌。" },
];

const EXTRA_SAMPLE = "例如：多用短句与具体动作，少用成语；每段不超过三行。";
const BLANK_OVERRIDE: AgentPersonaOverride = { name: "", role: "", description: "", greeting: "", instructions: "" };
const CUSTOM_FIELD_MAP = { name: "name", role: "role", description: "persona", greeting: "greeting" } as const;
const MAX_CHARS = 500;

/** 卡片里的一行模型：展示用的人设 + 每格已写的内容与提示。 */
interface RowModel {
  slot: string;
  id: AgentId;
  own: boolean;
  shown: typeof AGENTS[number];
  values: Record<PersonaField, string>;
  tips: Record<PersonaField, string>;
  customized: boolean;
}

function filledOverride(override?: AgentPersonaOverride | null): boolean {
  if (!override) return false;
  const keys: PersonaField[] = ["name", "role", "description", "greeting", "instructions"];
  return keys.some((key) => (override[key] ?? "").trim().length > 0);
}

function buildRows(settings: AppSettings, customAgent: AppSettings["customAgent"]): RowModel[] {
  const overrides = settings.agentOverrides ?? {};
  const rows: RowModel[] = AGENTS.map((agent) => {
    const patch = overrides[agent.id];
    return {
      slot: agent.id,
      id: agent.id,
      own: false,
      shown: applyAgentOverride(agent, patch),
      values: {
        name: patch?.name ?? "",
        role: patch?.role ?? "",
        description: patch?.description ?? "",
        greeting: patch?.greeting ?? "",
        instructions: patch?.instructions ?? "",
      },
      tips: {
        name: agent.name,
        role: agent.role,
        description: agent.description,
        greeting: agent.greeting,
        instructions: EXTRA_SAMPLE,
      },
      customized: filledOverride(patch),
    };
  });

  const defaultPersona = DEFAULT_APP_SETTINGS.customAgent;
  const customExtra = overrides.custom;
  const extraInstruction = customExtra?.instructions?.trim();
  const keepOr = (value: string, fallback: string) => value.trim() || fallback;
  const customPersona = {
    ...CUSTOM_AGENT,
    greeting: keepOr(customAgent.greeting, CUSTOM_AGENT.greeting),
    description: keepOr(customAgent.persona, CUSTOM_AGENT.description),
    role: keepOr(customAgent.role, CUSTOM_AGENT.role),
    name: keepOr(customAgent.name, CUSTOM_AGENT.name),
    ...(extraInstruction ? { instructions: extraInstruction } : {}),
  };
  rows.push({
    slot: "custom",
    id: "custom",
    own: true,
    shown: customPersona,
    values: {
      instructions: customExtra?.instructions ?? "",
      greeting: customAgent.greeting,
      description: customAgent.persona,
      role: customAgent.role,
      name: customAgent.name,
    },
    tips: {
      instructions: EXTRA_SAMPLE,
      greeting: defaultPersona.greeting,
      description: defaultPersona.persona,
      role: defaultPersona.role,
      name: defaultPersona.name,
    },
    customized: filledOverride(customExtra),
  });
  return rows;
}

function RowBadge({ row, tr }: { row: RowModel; tr: Translate }) {
  if (row.own) return <Badge>{tr("自定义")}</Badge>;
  if (row.customized) return <Badge tone="accent">{tr("已自定义")}</Badge>;
  return <Badge>{tr("默认")}</Badge>;
}

function PersonaCard({ row, frozen, tr, onRestore, onWrite }: {
  row: RowModel;
  frozen: boolean;
  tr: Translate;
  onRestore: () => void;
  onWrite: (key: PersonaField, value: string) => void;
}) {
  const tint = AGENT_TINT_CLASS[row.shown.tint];

  return (
    <Card className="p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden
            className={cn("grid size-9 shrink-0 place-items-center rounded-xl font-serif text-sm", tint.avatar)}
          >
            {agentInitial(row.shown)}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[13px] font-semibold text-ink">{row.shown.name}</span>
              <RowBadge row={row} tr={tr} />
            </div>
            <p className="mt-1 truncate text-[11.5px] text-ink-4">{row.shown.role}</p>
          </div>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="shrink-0"
          icon={<RotateCcw className="size-3.5" aria-hidden />}
          disabled={frozen}
          onClick={onRestore}
        >
          {tr("恢复默认")}
        </Button>
      </div>

      <div className="mt-3.5 grid gap-3 @min-[640px]/settings:grid-cols-2">
        {PERSONA_FIELDS.map((field) => {
          const current = row.values[field.key];
          const intro = field.note ? tr(field.note) : "";
          const counter = tr("{count}/{limit} 字", { count: current.length, limit: MAX_CHARS });
          const hint = field.key === "instructions" ? `${intro} ${counter}`.trim() : intro;
          const common = {
            label: tr(field.caption),
            hint,
            value: current,
            maxLength: MAX_CHARS,
            placeholder: field.key === "instructions" ? tr(EXTRA_SAMPLE) : row.tips[field.key] || undefined,
          };
          const wide = field.multiline && field.rows ? "@min-[640px]/settings:col-span-2" : undefined;
          const commit = (raw: string) => onWrite(field.key, raw);
          return (
            <div key={field.key} className={cn(wide)}>
              {field.multiline && field.rows ? (
                <Textarea {...common} rows={field.rows} onChange={(event) => commit(event.target.value)} />
              ) : (
                <Input {...common} onChange={(event) => commit(event.target.value)} />
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function AgentSection(props: AgentSectionProps) {
  const { settings, update } = props;
  const tr = useT();
  const { toast } = useToast();
  if (settings === undefined) return null;

  const overrides = settings.agentOverrides ?? {};
  const customAgent = settings.customAgent ?? DEFAULT_APP_SETTINGS.customAgent;
  const rows = buildRows(settings, customAgent);
  const customChanged = JSON.stringify(customAgent) !== JSON.stringify(DEFAULT_APP_SETTINGS.customAgent);
  const dirty = Object.keys(overrides).length > 0 || customChanged;

  const patchOverride = (id: AgentId, key: PersonaField, value: string) => {
    update({ agentOverrides: { ...overrides, [id]: { ...(overrides[id] ?? {}), [key]: value } } });
  };

  const writeField = (row: RowModel, key: PersonaField, value: string) => {
    if (!row.own) {
      patchOverride(row.id, key, value);
      return;
    }
    if (key === "instructions") {
      patchOverride("custom", "instructions", value);
      return;
    }
    update({ customAgent: { ...customAgent, [CUSTOM_FIELD_MAP[key]]: value } });
  };

  const restoreOne = (row: RowModel) => {
    if (row.own) {
      update({ customAgent: DEFAULT_APP_SETTINGS.customAgent, agentOverrides: { ...overrides, custom: BLANK_OVERRIDE } });
    } else {
      update({ agentOverrides: { ...overrides, [row.id]: BLANK_OVERRIDE } });
    }
    toast({
      tone: "success",
      description: tr("设置会自动保存。"),
      title: tr("已还原「{name}」的默认人设", { name: row.shown.name }),
    });
  };

  const restoreAll = () => {
    const blank: NonNullable<AppSettings["agentOverrides"]> = { custom: BLANK_OVERRIDE };
    AGENTS.forEach((agent) => {
      blank[agent.id] = BLANK_OVERRIDE;
    });
    update({ customAgent: DEFAULT_APP_SETTINGS.customAgent, agentOverrides: blank });
    toast({ tone: "success", description: tr("设置会自动保存。"), title: tr("全部智能体已还原默认人设") });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="font-serif text-ink text-[19px]">{tr("智能体")}</h2>
          <p className="mt-1.5 max-w-[60ch] text-[12px] leading-6 text-ink-3">
            {tr("改的是右侧面板里各智能体的名字、职责、人设与额外要求；留空则沿用内置默认。")}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="shrink-0"
          icon={<RotateCcw className="size-3.5" />}
          disabled={!dirty}
          onClick={restoreAll}
        >
          {tr("恢复默认")}
        </Button>
      </div>

      {rows.map((model) => (
        <PersonaCard
          key={model.slot}
          row={model}
          tr={tr}
          frozen={model.own ? !customChanged && !filledOverride(overrides.custom) : !model.customized}
          onRestore={() => restoreOne(model)}
          onWrite={(key, value) => writeField(model, key, value)}
        />
      ))}
    </div>
  );
}
