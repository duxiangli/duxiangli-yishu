"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, GitBranch, Plus, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, IconButton, Input, useToast } from "@/components/ui/kit";
import { apiPatch, notifyDataChanged, useApi } from "@/lib/client/api";
import type { NovelOutline } from "@/lib/types";
import { diagnoseAiError } from "@/lib/ai/error-diagnosis";
import { mergeCharacterArcs, parseCharacterArcs } from "@/lib/outline/character-arcs";
import {
  buildReverseOutlineContext, hasExistingOutlineContent, hasReverseSource, mergeReverseOutline, parseReverseOutline,
  type ReverseOutlineSource,
} from "@/lib/outline/reverse-outline";
import { useT, type Translate } from "@/lib/i18n";
import { AiAssistSheet } from "./ai-assist";
import { AiTextField, InlineError, PanelCard, PanelSkeleton, SaveBar, StringListEditor } from "./form-kit";

interface OutlineDraft {
  premise: string;
  theme: string;
  tone: string;
  mainPlot: string;
  ending: string;
  hooks: string[];
  subplots: string[];
  worldRules: string[];
  characterArcs: { character: string; arc: string }[];
}

type TextKey = "premise" | "theme" | "tone" | "mainPlot" | "ending";

const TEXT_KEYS: TextKey[] = ["premise", "theme", "tone", "mainPlot", "ending"];
const SLOT_OPTIONS = [
  { value: "premise", label: "一句话故事" },
  { value: "theme", label: "主题" },
  { value: "tone", label: "基调" },
  { value: "mainPlot", label: "主线" },
  { value: "ending", label: "结局方向" },
];

function toDraft(outline: NovelOutline): OutlineDraft {
  return {
    premise: outline.premise, theme: outline.theme, tone: outline.tone, mainPlot: outline.mainPlot, ending: outline.ending,
    hooks: outline.hooks.slice(), subplots: outline.subplots.slice(), worldRules: outline.worldRules.slice(),
    characterArcs: outline.characterArcs.map((entry) => ({ character: entry.character, arc: entry.arc })),
  };
}

function existingFromDraft(draft: OutlineDraft) {
  return {
    premise: draft.premise, theme: draft.theme, tone: draft.tone, mainPlot: draft.mainPlot, ending: draft.ending,
    subplots: draft.subplots, characterArcs: draft.characterArcs, worldRules: draft.worldRules,
  };
}

function DiagnosisAlert({ raw, tr }: { raw: string; tr: Translate }) {
  const diagnosis = diagnoseAiError(raw);
  return (
    <div role="alert" className="overflow-x-hidden rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger mb-3">
      <p className="whitespace-pre-wrap font-medium break-all">{tr(diagnosis.title)}</p>
      <p className="break-all whitespace-pre-wrap text-ink-2 mt-1">{tr(diagnosis.detail)}</p>
      <p className="break-all whitespace-pre-wrap text-ink-3 mt-1">{tr(diagnosis.action)}</p>
      <details className="mt-1.5">
        <summary className="text-[11px] text-ink-4 cursor-pointer">{tr("查看原始技术详情")}</summary>
        <pre className="max-h-40 overflow-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-surface-2 p-2 text-[11px] text-ink-3 mt-1">{diagnosis.raw}</pre>
      </details>
    </div>
  );
}

function CharacterArcRows({ arcs, tr, onChange, onAskAi }: {
  arcs: { character: string; arc: string }[];
  tr: Translate;
  onChange: (next: { character: string; arc: string }[]) => void;
  onAskAi: () => void;
}) {
  const shift = (index: number, step: -1 | 1) => {
    const target = index + step;
    if (target < 0 || target >= arcs.length) return;
    const next = arcs.slice();
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return (
    <div className="space-y-1.5">
      {arcs.length === 0 ? <p className="border border-dashed border-line px-3 py-2.5 text-[12px] text-ink-3 rounded-md">{tr("还没有人物弧光，添加「角色 + 变化」。")}</p> : null}
      {arcs.map((entry, index) => (
        <div key={index} className="items-start gap-1 flex">
          <Input
            value={entry.character} placeholder={tr("角色")} className="w-24 shrink-0 text-[13px] h-8"
            onChange={(event) => onChange(arcs.map((row, cursor) => (cursor === index ? { ...row, character: event.target.value } : row)))}
          />
          <Input
            value={entry.arc} placeholder={tr("从…变成…")} className="text-[13px] h-8"
            onChange={(event) => onChange(arcs.map((row, cursor) => (cursor === index ? { ...row, arc: event.target.value } : row)))}
          />
          <IconButton label={tr("上移")} size="sm" disabled={index === 0} onClick={() => shift(index, -1)}><ArrowUp className="size-3.5" /></IconButton>
          <IconButton label={tr("下移")} size="sm" disabled={index === arcs.length - 1} onClick={() => shift(index, 1)}><ArrowDown className="size-3.5" /></IconButton>
          <IconButton label={tr("删除")} size="sm" onClick={() => onChange(arcs.filter((_, cursor) => cursor !== index))}><Trash2 className="size-3.5" /></IconButton>
        </div>
      ))}
      <Button variant="subtle" size="sm" icon={<Plus className="size-3.5" />} onClick={() => onChange([...arcs, { character: "", arc: "" }])}>{tr("添加人物弧光")}</Button>
      <Button variant="ghost" size="sm" className="hover:bg-accent-soft text-accent" icon={<Sparkles className="size-3.5" />} onClick={onAskAi}>{tr("AI 补充")}</Button>
    </div>
  );
}

export function NovelOutlinePanel({
  novelId, outline, loading, error, onSaved, onRetry, onDirtyChange,
}: {
  novelId: string;
  outline: NovelOutline | undefined;
  loading: boolean;
  error: string | null;
  onSaved: (outline: NovelOutline) => void;
  onRetry?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const tr = useT();
  const toastBox = useToast();
  const [draft, setDraft] = useState<OutlineDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [arcOpen, setArcOpen] = useState(false);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [rawFailure, setRawFailure] = useState("");
  const dirtyRef = useRef(false);

  const reverseApi = useApi<ReverseOutlineSource & { hasSource?: boolean }>(`/api/outlines/novel/${novelId}/reverse-source`);
  const reverseSource = reverseApi.data ?? null;
  const canReverse = Boolean(reverseSource && (reverseSource.hasSource ?? hasReverseSource(reverseSource)));
  const hasExisting = hasExistingOutlineContent({ existingOutline: draft ? existingFromDraft(draft) : null });

  const baseline = useMemo(() => (outline ? toDraft(outline) : null), [outline]);

  useEffect(() => {
    if (!baseline) return;
    setDraft((previous) => (dirtyRef.current && previous ? previous : baseline));
  }, [baseline]);

  const dirty = useMemo(() => Boolean(draft && baseline && JSON.stringify(draft) !== JSON.stringify(baseline)), [draft, baseline]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => { onDirtyChange?.(false); }, [onDirtyChange]);

  const assign = <K extends keyof OutlineDraft>(key: K, value: OutlineDraft[K]) => {
    dirtyRef.current = true;
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));
  };

  const saveOutline = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await apiPatch<NovelOutline>(`/api/outlines/novel/${novelId}`, draft);
      dirtyRef.current = false;
      setDraft(toDraft(saved));
      onSaved(saved);
      notifyDataChanged("outline");
      toastBox.toast({ title: tr("总纲已保存"), tone: "success" });
    } catch (cause) {
      toastBox.toast({ title: tr("保存总纲失败"), description: cause instanceof Error ? cause.message : String(cause), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const adoptText = (text: string, target: string) => {
    if (TEXT_KEYS.includes(target as TextKey)) assign(target as TextKey, text);
  };

  const adoptArcs = (text: string) => {
    if (!draft) return;
    const incoming = parseCharacterArcs(text);
    if (incoming.length === 0) {
      toastBox.toast({ title: tr("未解析出「角色 + 变化弧光」条目"), description: tr("请让模型按「角色：变化」每行一条输出。"), tone: "error" });
      return;
    }
    const merged = mergeCharacterArcs(draft.characterArcs, incoming);
    assign("characterArcs", merged.arcs);
    toastBox.toast({
      title: tr("已补充人物弧光"),
      description: tr("新增 {added} 条，补全 {filled} 条，已保留手写 {skipped} 条", { added: merged.added, filled: merged.filled, skipped: merged.skipped }),
      tone: "success",
    });
  };

  const adoptReverse = (text: string) => {
    if (!draft) return;
    const parsed = parseReverseOutline(text);
    const merged = mergeReverseOutline({
      premise: draft.premise, theme: draft.theme, tone: draft.tone, mainPlot: draft.mainPlot, ending: draft.ending,
      subplots: draft.subplots, characterArcs: draft.characterArcs, worldRules: draft.worldRules,
    }, parsed);
    const next = merged.draft;
    assign("premise", next.premise ?? draft.premise);
    assign("theme", next.theme ?? draft.theme);
    assign("tone", next.tone ?? draft.tone);
    assign("mainPlot", next.mainPlot ?? draft.mainPlot);
    assign("ending", next.ending ?? draft.ending);
    assign("subplots", next.subplots ?? draft.subplots);
    assign("characterArcs", next.characterArcs ?? draft.characterArcs);
    assign("worldRules", next.worldRules ?? draft.worldRules);
    toastBox.toast({
      title: tr("已按已有正文反推总纲"),
      description: merged.filled.length > 0
        ? tr("已补 {count} 栏；已保留手写 {kept} 栏", { count: merged.filled.length, kept: merged.skipped.length })
        : tr("模型未返回可补的空栏内容"),
      tone: merged.filled.length > 0 ? "success" : "error",
    });
  };

  const reverseInstruction = [
    "请严格基于下方已写出的真实材料，归纳反推本书总纲，严禁脱离已写内容白纸瞎编。",
    "必须完整输出以下 9 栏，每栏一行标题加内容，不要解释：",
    ...["一句话故事", "主题", "基调", "主线", "结局方向"].map((name) => `${name}：…`),
    "支线：每行一条",
    "人物弧光：每行一条，格式「角色：从…变成…」",
    "世界硬规则：每行一条",
    "",
    buildReverseOutlineContext(reverseSource),
  ].join("\n");

  const headerActions = (
    <div className="items-center gap-1 flex">
      {canReverse ? (
        <Button variant="ghost" size="sm" className="px-2 text-[12px] text-accent hover:bg-accent-soft h-7" icon={<Sparkles className="size-3.5" />} disabled={!draft} onClick={() => setReverseOpen(true)}>
          {tr("从已有正文反推总纲")}
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" className="px-2 text-[12px] text-accent hover:bg-accent-soft h-7" icon={<Sparkles className="size-3.5" />} disabled={!draft} onClick={() => setAiOpen(true)}>
        {tr("AI 生成")}
      </Button>
    </div>
  );

  return (
    <PanelCard
      title={tr("总纲")} icon={<BookOpen className="size-4" />} description={tr("小说级：一句话、主线、主题与结局方向")}
      actions={headerActions}
      footer={draft ? <SaveBar dirty={dirty} saving={saving} onSave={saveOutline} hint={tr("AI 写作、诊断与改稿均会读取总纲")} /> : null}
    >
      {error && !outline ? <InlineError message={error} onRetry={onRetry} /> : null}
      {rawFailure ? <DiagnosisAlert raw={rawFailure} tr={tr} /> : null}
      {canReverse && hasExisting ? (
        <p className="rounded-md border border-gold/30 bg-gold-soft/40 px-3 py-1.5 text-[11.5px] text-ink-2 mb-3">{tr("总纲已有内容：反推只会补空栏，不会覆盖你手写的设定。")}</p>
      ) : null}

      {!draft ? (
        loading ? <PanelSkeleton rows={4} /> : <p className="leading-relaxed text-ink-3 text-[12.5px]">{tr("总纲还没有加载出来，刷新页面或稍后重试。")}</p>
      ) : (
        <div className="space-y-4">
          <AiTextField label="一句话故事" field="一句话故事" feature="outline-novel" novelId={novelId} value={draft.premise} onChange={(value) => assign("premise", value)} rows={3} placeholder={tr("谁，在什么处境下，想要什么，被什么挡住。")} hint={tr("用一句话讲清全书的核心张力。")} />
          <div className="space-y-3">
            <AiTextField label="主题" field="主题" feature="outline-novel" novelId={novelId} value={draft.theme} onChange={(value) => assign("theme", value)} rows={2} placeholder={tr("例如：记忆与代价")} />
            <AiTextField label="基调" field="基调" feature="outline-novel" novelId={novelId} value={draft.tone} onChange={(value) => assign("tone", value)} rows={2} placeholder={tr("例如：冷峻、克制的东方奇幻")} />
          </div>
          <AiTextField label="主线" field="主线" feature="outline-novel" novelId={novelId} value={draft.mainPlot} onChange={(value) => assign("mainPlot", value)} rows={5} placeholder={tr("按阶段写主线：起点、转折、终局。")} />
          <AiTextField label="结局方向" field="结局方向" feature="outline-novel" novelId={novelId} value={draft.ending} onChange={(value) => assign("ending", value)} rows={3} placeholder={tr("结局落点与代价，不必写死细节。")} />

          <div>
            <div className="text-[14px] font-medium text-ink-2 mb-1.5">{tr("卖点 / 核心冲突")}</div>
            <StringListEditor items={draft.hooks} onChange={(items) => assign("hooks", items)} placeholder={tr("例如：更漏为什么会在子时自己敲响")} emptyHint={tr("列几条让读者愿意追下去的钩子。")} ai={{ feature: "outline-novel", novelId, field: "卖点与核心冲突" }} />
          </div>
          <div>
            <div className="text-[14px] font-medium text-ink-2 mb-1.5">{tr("支线")}</div>
            <StringListEditor items={draft.subplots} onChange={(items) => assign("subplots", items)} placeholder={tr("例如：守夜人旧案的真相")} emptyHint={tr("支线可与主线交叉，支撑主题。")} ai={{ feature: "outline-novel", novelId, field: "支线" }} />
          </div>
          <div>
            <div className="text-[14px] font-medium text-ink-2 mb-1.5">{tr("人物弧光")}</div>
            <CharacterArcRows arcs={draft.characterArcs} tr={tr} onChange={(next) => assign("characterArcs", next)} onAskAi={() => setArcOpen(true)} />
          </div>
          <div>
            <div className="text-[14px] font-medium text-ink-2 mb-1.5">{tr("世界硬规则")}</div>
            <StringListEditor items={draft.worldRules} onChange={(items) => assign("worldRules", items)} placeholder={tr("例如：更漏必须在子时前校准")} emptyHint={tr("写下 AI 写正文时必须遵守的硬规则。")} ai={{ feature: "outline-novel", novelId, field: "世界硬规则" }} />
          </div>
          <p className="items-center gap-1.5 text-[11px] text-ink-3 flex">
            <GitBranch className="size-3.5" /><span>{tr("总纲决定方向，卷纲管节奏，章纲落到场景。")}</span><Badge tone="default">{tr("AI 读取")}</Badge>
          </p>
        </div>
      )}

      <AiAssistSheet
        open={aiOpen} onClose={() => setAiOpen(false)} title={tr("AI 生成 · 总纲")} feature="outline-novel" novelId={novelId}
        instruction="请根据本书已有信息（标题、类型、简介、角色与设定），为下面选中的总纲字段写一段可直接使用的成稿，约 120–200 字；具体、克制、避免空话套话。"
        targets={SLOT_OPTIONS.map((item) => ({ ...item, label: tr(item.label) }))}
        onAdopt={adoptText} onError={(raw) => setRawFailure(raw)}
      />
      <AiAssistSheet
        open={arcOpen} onClose={() => setArcOpen(false)} title={tr("AI 补充 · {field}", { field: tr("人物弧光") })} feature="outline-novel" novelId={novelId}
        instruction="请读取本书已有角色档案、章节摘要与总纲已有内容，为「人物弧光」补充若干条「角色：变化弧光」。每行一条，格式为「角色名：从…变成…」，不要编号，不要解释，不要重复已有角色。"
        targets={[{ value: "append", label: tr("人物弧光") }]}
        onAdopt={(text) => adoptArcs(text)} onError={(raw) => setRawFailure(raw)}
      />
      <AiAssistSheet
        open={reverseOpen} onClose={() => setReverseOpen(false)} title={tr("从已有正文反推总纲")} feature="outline-novel" novelId={novelId}
        instruction={reverseInstruction} targets={[{ value: "all", label: tr("全部 9 栏（仅补空栏）") }]}
        onAdopt={(text) => adoptReverse(text)} onError={(raw) => setRawFailure(raw)}
      />
    </PanelCard>
  );
}
