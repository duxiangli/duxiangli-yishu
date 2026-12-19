"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as icons from "lucide-react";
import * as kit from "@/components/ui/kit";
import { diagnoseAiError } from "@/lib/ai/error-diagnosis";
import { notifyDataChanged, apiPatch, useApi } from "@/lib/client/api";
import { type Translate, useT } from "@/lib/i18n";
import { mergeCharacterArcs, parseCharacterArcs } from "@/lib/outline/character-arcs";
import { buildReverseOutlineContext, hasExistingOutlineContent, hasReverseSource, mergeReverseOutline, parseReverseOutline, type ReverseOutlineSource } from "@/lib/outline/reverse-outline";
import { type NovelOutline } from "@/lib/types";
import * as assist from "./ai-assist";
import * as fk from "./form-kit";

interface OutlineDraft {
  characterArcs: { character: string; arc: string }[];
  worldRules: string[];
  subplots: string[];
  hooks: string[];
  ending: string;
  mainPlot: string;
  tone: string;
  theme: string;
  premise: string;
}

type TextKey = "premise" | "theme" | "tone" | "mainPlot" | "ending";

const TEXT_KEYS: TextKey[] = ["ending", "mainPlot", "tone", "theme", "premise"];
const SLOT_OPTIONS = [
  ["premise", "一句话故事"],
  ["theme", "主题"],
  ["tone", "基调"],
  ["mainPlot", "主线"],
  ["ending", "结局方向"],
].map(([value, label]) => ({ value, label }));

type TextSpec = { key: TextKey; label: string; rows: number };
const TEXT_SPECS: TextSpec[] = [
  { key: "premise", label: "一句话故事", rows: 3 },
  { key: "theme", label: "主题", rows: 2 },
  { key: "tone", label: "基调", rows: 2 },
  { key: "mainPlot", label: "主线", rows: 5 },
  { key: "ending", label: "结局方向", rows: 3 },
];

type ListKey = "hooks" | "subplots" | "worldRules";
type ListSpec = { key: ListKey; title: string; aiField: string };
const LIST_SPECS: ListSpec[] = [
  { key: "hooks", title: "卖点 / 核心冲突", aiField: "卖点与核心冲突" },
  { key: "subplots", title: "支线", aiField: "支线" },
  { key: "worldRules", title: "世界硬规则", aiField: "世界硬规则" },
];

function textPlaceholder(key: TextKey, tr: Translate): string {
  switch (key) {
    case "premise":
      return tr("谁，在什么处境下，想要什么，被什么挡住。");
    case "theme":
      return tr("例如：记忆与代价");
    case "tone":
      return tr("例如：冷峻、克制的东方奇幻");
    case "mainPlot":
      return tr("按阶段写主线：起点、转折、终局。");
    default:
      return tr("结局落点与代价，不必写死细节。");
  }
}

function textHint(key: TextKey, tr: Translate): string | undefined {
  return key === "premise" ? tr("用一句话讲清全书的核心张力。") : undefined;
}

function listPlaceholder(key: ListKey, tr: Translate): string {
  if (key === "hooks") return tr("例如：更漏为什么会在子时自己敲响");
  if (key === "subplots") return tr("例如：守夜人旧案的真相");
  return tr("例如：更漏必须在子时前校准");
}

function listEmptyHint(key: ListKey, tr: Translate): string {
  if (key === "hooks") return tr("列几条让读者愿意追下去的钩子。");
  if (key === "subplots") return tr("支线可与主线交叉，支撑主题。");
  return tr("写下 AI 写正文时必须遵守的硬规则。");
}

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
    <div role="alert" className="leading-relaxed text-[12px] py-2 px-3 bg-danger/10 border-danger/30 border rounded-xl mb-3 text-danger">
      <p className="font-medium break-all whitespace-pre-wrap">{tr(diagnosis.title)}</p>
      <p className="whitespace-pre-wrap break-all mt-1 text-ink-2">{tr(diagnosis.detail)}</p>
      <p className="whitespace-pre-wrap break-all mt-1 text-ink-3">{tr(diagnosis.action)}</p>
      <details className="mt-1.5">
        <summary className="text-[11px] cursor-pointer text-ink-4">{tr("查看原始技术详情")}</summary>
        <pre className="whitespace-pre-wrap text-[11px] p-2 bg-surface-2 rounded break-all overflow-auto max-h-40 mt-1 text-ink-3">{diagnosis.raw}</pre>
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
  const moveArc = (index: number, step: -1 | 1) => {
    const target = index + step;
    if (target < 0 || target >= arcs.length) return;
    const next = arcs.slice();
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return (
    <div className="space-y-1.5">
      {arcs.length === 0 ? <p className="text-[12px] py-2.5 px-3 border-line border-dashed border rounded-xl text-ink-3">{tr("还没有人物弧光，添加「角色 + 变化」。")}</p> : null}
      {arcs.map((entry, index) => (
        <div key={index} className="items-start flex gap-1">
          <kit.Input
            className="shrink-0 w-24 h-8 text-[13px]" value={entry.character} placeholder={tr("角色")}
            onChange={(event) => onChange(arcs.map((row, cursor) => (cursor === index ? { ...row, character: event.target.value } : row)))}
          />
          <kit.Input
            className="text-[13px] h-8" value={entry.arc} placeholder={tr("从…变成…")}
            onChange={(event) => onChange(arcs.map((row, cursor) => (cursor === index ? { ...row, arc: event.target.value } : row)))}
          />
          <kit.IconButton label={tr("上移")} size="sm" disabled={index === 0} onClick={() => moveArc(index, -1)}><icons.ArrowUp className="size-3.5" /></kit.IconButton>
          <kit.IconButton label={tr("下移")} size="sm" disabled={index === arcs.length - 1} onClick={() => moveArc(index, 1)}><icons.ArrowDown className="size-3.5" /></kit.IconButton>
          <kit.IconButton label={tr("删除")} size="sm" onClick={() => onChange(arcs.filter((_, cursor) => cursor !== index))}><icons.Trash2 className="size-3.5" /></kit.IconButton>
        </div>
      ))}
      <kit.Button variant="subtle" size="sm" icon={<icons.Plus className="size-3.5" />} onClick={() => onChange([...arcs, { character: "", arc: "" }])}>{tr("添加人物弧光")}</kit.Button>
      <kit.Button variant="ghost" size="sm" className="hover:bg-accent-soft text-accent" icon={<icons.Sparkles className="size-3.5" />} onClick={onAskAi}>{tr("AI 补充")}</kit.Button>
    </div>
  );
}

interface PanelProps {
  onDirtyChange?: (dirty: boolean) => void;
  onRetry?: () => void;
  onSaved: (outline: NovelOutline) => void;
  error: string | null;
  loading: boolean;
  outline: NovelOutline | undefined;
  novelId: string;
}

function OutlineFooterNote({ tr }: { tr: Translate }) {
  return (
    <p className="text-[11px] gap-1.5 items-center flex text-ink-3">
      <span className="items-center inline-flex gap-1.5">
        <icons.GitBranch aria-hidden className="size-3.5" />
        {tr("总纲决定方向，卷纲管节奏，章纲落到场景。")}
      </span>
      <kit.Badge tone="default">{tr("AI 读取")}</kit.Badge>
    </p>
  );
}

export function NovelOutlinePanel(props: PanelProps) {
  const { novelId, outline, loading, error, onSaved, onRetry, onDirtyChange } = props;
  const tr = useT();
  const toastBox = kit.useToast();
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
      const url = `/api/outlines/novel/${novelId}`;
      const saved = await apiPatch<NovelOutline>(url, draft);
      dirtyRef.current = false;
      setDraft(toDraft(saved));
      onSaved(saved);
      notifyDataChanged("outline");
      toastBox.toast({ tone: "success", title: tr("总纲已保存") });
    } catch (cause) {
      toastBox.toast({ tone: "error", title: tr("保存总纲失败"), description: cause instanceof Error ? cause.message : String(cause) });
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
    "请严格基于下方已写出的真实材料，归纳反推本书总纲，" + "严禁脱离已写内容白纸瞎编。",
    "必须完整输出以下 9 栏，每栏一行标题加内容，不要解释：",
    ...["一句话故事", "主题", "基调", "主线", "结局方向"].map((name) => `${name}：…`),
    "支线：每行一条",
    "人物弧光：每行一条，格式「角色：从…变成…」",
    "世界硬规则：每行一条",
    "",
    buildReverseOutlineContext(reverseSource),
  ].join("\n");

  const headerActions = (
    <div className="items-center flex gap-1">
      {canReverse ? (
        <kit.Button onClick={() => setReverseOpen(true)} disabled={!draft} icon={<icons.Sparkles className="size-3.5" />} className="text-accent text-[12px] px-2 h-7 hover:bg-accent-soft" size="sm" variant="ghost">
          {tr("从已有正文反推总纲")}
        </kit.Button>
      ) : null}
      <kit.Button onClick={() => setAiOpen(true)} disabled={!draft} icon={<icons.Sparkles className="size-3.5" />} className="text-accent text-[12px] px-2 h-7 hover:bg-accent-soft" size="sm" variant="ghost">
        {tr("AI 生成")}
      </kit.Button>
    </div>
  );

  const aiSheetInstruction = "请根据本书已有信息（标题、类型、简介、角色与设定），" + "为下面选中的总纲字段写一段可直接使用的成稿，约 120–200 字；具体、克制、避免空话套话。";
  const arcSheetInstruction = "请读取本书已有角色档案、章节摘要与总纲已有内容，为「人物弧光」补充若干条「角色：变化弧光」。" + "每行一条，格式为「角色名：从…变成…」，不要编号，不要解释，不要重复已有角色。";

  return (
    <fk.PanelCard
      title={tr("总纲")} icon={<icons.BookOpen className="size-4" />} description={tr("小说级：一句话、主线、主题与结局方向")}
      actions={headerActions}
      footer={draft ? <fk.SaveBar dirty={dirty} saving={saving} onSave={saveOutline} hint={tr("AI 写作、诊断与改稿均会读取总纲")} /> : null}
    >
      {error && !outline ? <fk.InlineError message={error} onRetry={onRetry} /> : null}
      {rawFailure ? <DiagnosisAlert raw={rawFailure} tr={tr} /> : null}
      {canReverse && hasExisting ? (
        <p className="text-[11.5px] py-1.5 px-3 bg-gold-soft/40 border-gold/30 border rounded-xl mb-3 text-ink-2">{tr("总纲已有内容：反推只会补空栏，不会覆盖你手写的设定。")}</p>
      ) : null}

      {!draft ? (
        loading ? <fk.PanelSkeleton rows={4} /> : <p className="leading-relaxed text-[12.5px] text-ink-3">{tr("总纲还没有加载出来，刷新页面或稍后重试。")}</p>
      ) : (
        <div className="space-y-4">
          {TEXT_SPECS.slice(0, 1).map((spec) => (
            <fk.AiTextField
              key={spec.key} label={spec.label} field={spec.label} feature="outline-novel" novelId={novelId}
              value={draft[spec.key]} onChange={(value) => assign(spec.key, value)} rows={spec.rows}
              placeholder={textPlaceholder(spec.key, tr)} hint={textHint(spec.key, tr)}
            />
          ))}
          <div className="space-y-3">
            {TEXT_SPECS.slice(1, 3).map((spec) => (
              <fk.AiTextField
                key={spec.key} label={spec.label} field={spec.label} feature="outline-novel" novelId={novelId}
                value={draft[spec.key]} onChange={(value) => assign(spec.key, value)} rows={spec.rows}
                placeholder={textPlaceholder(spec.key, tr)}
              />
            ))}
          </div>
          {TEXT_SPECS.slice(3).map((spec) => (
            <fk.AiTextField
              key={spec.key} label={spec.label} field={spec.label} feature="outline-novel" novelId={novelId}
              value={draft[spec.key]} onChange={(value) => assign(spec.key, value)} rows={spec.rows}
              placeholder={textPlaceholder(spec.key, tr)}
            />
          ))}

          {LIST_SPECS.slice(0, 2).map((spec) => (
            <div key={spec.key}>
              <div className="font-medium text-[14px] mb-1.5 text-ink-2">{tr(spec.title)}</div>
              <fk.StringListEditor
                items={draft[spec.key]} onChange={(items) => assign(spec.key, items)}
                placeholder={listPlaceholder(spec.key, tr)} emptyHint={listEmptyHint(spec.key, tr)}
                ai={{ feature: "outline-novel", novelId, field: spec.aiField }}
              />
            </div>
          ))}
          <div>
            <div className="font-medium text-[14px] mb-1.5 text-ink-2">{tr("人物弧光")}</div>
            <CharacterArcRows arcs={draft.characterArcs} tr={tr} onChange={(next) => assign("characterArcs", next)} onAskAi={() => setArcOpen(true)} />
          </div>
          {LIST_SPECS.slice(2).map((spec) => (
            <div key={spec.key}>
              <div className="font-medium text-[14px] mb-1.5 text-ink-2">{tr(spec.title)}</div>
              <fk.StringListEditor
                items={draft[spec.key]} onChange={(items) => assign(spec.key, items)}
                placeholder={listPlaceholder(spec.key, tr)} emptyHint={listEmptyHint(spec.key, tr)}
                ai={{ feature: "outline-novel", novelId, field: spec.aiField }}
              />
            </div>
          ))}
          <OutlineFooterNote tr={tr} />
        </div>
      )}

      <assist.AiAssistSheet
        onError={(raw) => setRawFailure(raw)}
        onAdopt={(text) => adoptReverse(text)}
        targets={[{ value: "all", label: tr("全部 9 栏（仅补空栏）") }]}
        instruction={reverseInstruction}
        novelId={novelId}
        feature="outline-novel"
        title={tr("从已有正文反推总纲")}
        onClose={() => setReverseOpen(false)}
        open={reverseOpen}
      />
      <assist.AiAssistSheet
        onError={(raw) => setRawFailure(raw)}
        onAdopt={(text) => adoptArcs(text)}
        targets={[{ value: "append", label: tr("人物弧光") }]}
        instruction={arcSheetInstruction}
        novelId={novelId}
        feature="outline-novel"
        title={tr("AI 补充 · {field}", { field: tr("人物弧光") })}
        onClose={() => setArcOpen(false)}
        open={arcOpen}
      />
      <assist.AiAssistSheet
        onError={(raw) => setRawFailure(raw)}
        onAdopt={adoptText}
        targets={SLOT_OPTIONS.map((item) => ({ ...item, label: tr(item.label) }))}
        instruction={aiSheetInstruction}
        novelId={novelId}
        feature="outline-novel"
        title={tr("AI 生成 · 总纲")}
        onClose={() => setAiOpen(false)}
        open={aiOpen}
      />
    </fk.PanelCard>
  );
}
