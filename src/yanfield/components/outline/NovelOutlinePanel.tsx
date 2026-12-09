"use client";

/**
 * 总纲（小说级）
 * GET / PATCH /api/outlines/novel/[novelId]
 */
import * as React from "react";
import { ArrowDown, ArrowUp, BookOpen, GitBranch, Plus, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, IconButton, Input, useToast } from "@/components/ui/kit";
import { apiPatch, notifyDataChanged, useApi } from "@/lib/client/api";
import type { NovelOutline } from "@/lib/types";
import { diagnoseAiError } from "@/lib/ai/error-diagnosis";
import { mergeCharacterArcs, parseCharacterArcs } from "@/lib/outline/character-arcs";
import {
  buildReverseOutlineContext,
  hasExistingOutlineContent,
  hasReverseSource,
  mergeReverseOutline,
  parseReverseOutline,
  type ReverseOutlineSource,
} from "@/lib/outline/reverse-outline";
import { AiAssistSheet } from "./ai-assist";
import {
  AiTextField,
  InlineError,
  PanelCard,
  PanelSkeleton,
  SaveBar,
  StringListEditor,
} from "./form-kit";
import { useT } from "@/lib/i18n";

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

type OutlineTextKey = "premise" | "theme" | "tone" | "mainPlot" | "ending";

const TEXT_KEYS: OutlineTextKey[] = ["premise", "theme", "tone", "mainPlot", "ending"];

function toDraft(outline: NovelOutline): OutlineDraft {
  return {
    premise: outline.premise,
    theme: outline.theme,
    tone: outline.tone,
    mainPlot: outline.mainPlot,
    ending: outline.ending,
    hooks: [...outline.hooks],
    subplots: [...outline.subplots],
    worldRules: [...outline.worldRules],
    characterArcs: outline.characterArcs.map((item) => ({ character: item.character, arc: item.arc })),
  };
}

const AI_TARGETS = [
  { value: "premise", label: "一句话故事" },
  { value: "theme", label: "主题" },
  { value: "tone", label: "基调" },
  { value: "mainPlot", label: "主线" },
  { value: "ending", label: "结局方向" },
];

export function NovelOutlinePanel({
  novelId,
  outline,
  loading,
  error,
  onSaved,
  onRetry,
  onDirtyChange,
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
  const { toast } = useToast();
  const [draft, setDraft] = React.useState<OutlineDraft | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [aiOpen, setAiOpen] = React.useState(false);
  const [arcAiOpen, setArcAiOpen] = React.useState(false);
  const [reverseAiOpen, setReverseAiOpen] = React.useState(false);
  const [aiErrorRaw, setAiErrorRaw] = React.useState("");
  const dirtyRef = React.useRef(false);

  // 反推材料：只在面板打开时拉取，用于判断是否展示「从已有正文反推总纲」入口
  const reverseApi = useApi<ReverseOutlineSource & { hasSource?: boolean }>(
    `/api/outlines/novel/${novelId}/reverse-source`,
  );
  const reverseSource = reverseApi.data ?? null;
  const canReverse = Boolean(reverseSource && (reverseSource.hasSource ?? hasReverseSource(reverseSource)));
  const hasExisting = hasExistingOutlineContent({
    existingOutline: draft
      ? {
          premise: draft.premise,
          theme: draft.theme,
          tone: draft.tone,
          mainPlot: draft.mainPlot,
          ending: draft.ending,
          subplots: draft.subplots,
          characterArcs: draft.characterArcs,
          worldRules: draft.worldRules,
        }
      : null,
  });
  const aiDiagnosis = aiErrorRaw ? diagnoseAiError(aiErrorRaw) : null;

  const baseline = React.useMemo(() => (outline ? toDraft(outline) : null), [outline]);

  React.useEffect(() => {
    if (!baseline) return;
    setDraft((prev) => (dirtyRef.current && prev ? prev : baseline));
  }, [baseline]);

  const dirty = React.useMemo(() => {
    if (!draft || !baseline) return false;
    return JSON.stringify(draft) !== JSON.stringify(baseline);
  }, [draft, baseline]);

  // 把未保存状态暴露给外层（例如写作台的浮窗关闭确认）。
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const update = <K extends keyof OutlineDraft>(key: K, value: OutlineDraft[K]) => {
    dirtyRef.current = true;
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await apiPatch<NovelOutline>(`/api/outlines/novel/${novelId}`, draft);
      dirtyRef.current = false;
      setDraft(toDraft(saved));
      onSaved(saved);
      notifyDataChanged("outline");
      toast({ title: tr("总纲已保存"), tone: "success" });
    } catch (err) {
      toast({ title: tr("保存总纲失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleAiAdopt = (text: string, target: string) => {
    if (TEXT_KEYS.includes(target as OutlineTextKey)) update(target as OutlineTextKey, text);
  };

  /** 人物弧光 AI 补充：结构化解析 + 按角色名去重合并，绝不覆盖作者已写的非空弧光。 */
  const handleArcAdopt = (text: string) => {
    if (!draft) return;
    const incoming = parseCharacterArcs(text);
    if (!incoming.length) {
      toast({ title: tr("未解析出「角色 + 变化弧光」条目"), description: tr("请让模型按「角色：变化」每行一条输出。"), tone: "error" });
      return;
    }
    const merged = mergeCharacterArcs(draft.characterArcs, incoming);
    update("characterArcs", merged.arcs);
    toast({
      title: tr("已补充人物弧光"),
      description: tr("新增 {added} 条，补全 {filled} 条，已保留手写 {skipped} 条", {
        added: merged.added,
        filled: merged.filled,
        skipped: merged.skipped,
      }),
      tone: "success",
    });
  };

  /** 从已有正文反推总纲：仅补空栏，已有手写设定一律保留。 */
  const handleReverseAdopt = (text: string) => {
    if (!draft) return;
    const parsed = parseReverseOutline(text);
    const merged = mergeReverseOutline(
      {
        premise: draft.premise,
        theme: draft.theme,
        tone: draft.tone,
        mainPlot: draft.mainPlot,
        ending: draft.ending,
        subplots: draft.subplots,
        characterArcs: draft.characterArcs,
        worldRules: draft.worldRules,
      },
      parsed,
    );
    const next = merged.draft;
    update("premise", next.premise ?? draft.premise);
    update("theme", next.theme ?? draft.theme);
    update("tone", next.tone ?? draft.tone);
    update("mainPlot", next.mainPlot ?? draft.mainPlot);
    update("ending", next.ending ?? draft.ending);
    update("subplots", next.subplots ?? draft.subplots);
    update("characterArcs", next.characterArcs ?? draft.characterArcs);
    update("worldRules", next.worldRules ?? draft.worldRules);
    toast({
      title: tr("已按已有正文反推总纲"),
      description: merged.filled.length
        ? tr("已补 {count} 栏；已保留手写 {kept} 栏", { count: merged.filled.length, kept: merged.skipped.length })
        : tr("模型未返回可补的空栏内容"),
      tone: merged.filled.length ? "success" : "error",
    });
  };

  return (
    <PanelCard
      title={tr("总纲")}
      icon={<BookOpen className="size-4" />}
      description={tr("小说级：一句话、主线、主题与结局方向")}
      actions={
        <div className="flex items-center gap-1">
          {canReverse ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[12px] text-accent hover:bg-accent-soft"
              icon={<Sparkles className="size-3.5" />}
              disabled={!draft}
              onClick={() => setReverseAiOpen(true)}
            >
              {tr("从已有正文反推总纲")}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[12px] text-accent hover:bg-accent-soft"
            icon={<Sparkles className="size-3.5" />}
            disabled={!draft}
            onClick={() => setAiOpen(true)}
          >
            {tr("AI 生成")}
          </Button>
        </div>
      }
      footer={draft ? <SaveBar dirty={dirty} saving={saving} onSave={save} hint={tr("AI 写作、诊断与改稿均会读取总纲")} /> : null}
    >
      {error && !outline ? <InlineError message={error} onRetry={onRetry} /> : null}

      {aiDiagnosis ? (
        <div role="alert" className="mb-3 overflow-x-hidden rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger">
          <p className="break-all whitespace-pre-wrap font-medium">{tr(aiDiagnosis.title)}</p>
          <p className="mt-1 break-all whitespace-pre-wrap text-ink-2">{tr(aiDiagnosis.detail)}</p>
          <p className="mt-1 break-all whitespace-pre-wrap text-ink-3">{tr(aiDiagnosis.action)}</p>
          <details className="mt-1.5">
            <summary className="cursor-pointer text-[11px] text-ink-4">{tr("查看原始技术详情")}</summary>
            <pre className="mt-1 max-h-40 overflow-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-surface-2 p-2 text-[11px] text-ink-3">{aiDiagnosis.raw}</pre>
          </details>
        </div>
      ) : null}

      {canReverse && hasExisting ? (
        <p className="mb-3 rounded-md border border-gold/30 bg-gold-soft/40 px-3 py-1.5 text-[11.5px] text-ink-2">
          {tr("总纲已有内容：反推只会补空栏，不会覆盖你手写的设定。")}
        </p>
      ) : null}

      {!draft ? (
        loading ? (
          <PanelSkeleton rows={4} />
        ) : (
          <p className="text-[12.5px] leading-relaxed text-ink-3">{tr("总纲还没有加载出来，刷新页面或稍后重试。")}</p>
        )
      ) : (
        <div className="space-y-4">
          <AiTextField
            label="一句话故事"
            field="一句话故事"
            feature="outline-novel"
            novelId={novelId}
            value={draft.premise}
            onChange={(value) => update("premise", value)}
            rows={3}
            placeholder={tr("谁，在什么处境下，想要什么，被什么挡住。")}
            hint={tr("用一句话讲清全书的核心张力。")}
          />

          <div className="space-y-3">
            <AiTextField
              label="主题"
              field="主题"
              feature="outline-novel"
              novelId={novelId}
              value={draft.theme}
              onChange={(value) => update("theme", value)}
              rows={2}
              placeholder={tr("例如：记忆与代价")}
            />
            <AiTextField
              label="基调"
              field="基调"
              feature="outline-novel"
              novelId={novelId}
              value={draft.tone}
              onChange={(value) => update("tone", value)}
              rows={2}
              placeholder={tr("例如：冷峻、克制的东方奇幻")}
            />
          </div>

          <AiTextField
            label="主线"
            field="主线"
            feature="outline-novel"
            novelId={novelId}
            value={draft.mainPlot}
            onChange={(value) => update("mainPlot", value)}
            rows={5}
            placeholder={tr("按阶段写主线：起点、转折、终局。")}
          />

          <AiTextField
            label="结局方向"
            field="结局方向"
            feature="outline-novel"
            novelId={novelId}
            value={draft.ending}
            onChange={(value) => update("ending", value)}
            rows={3}
            placeholder={tr("结局落点与代价，不必写死细节。")}
          />

          <div>
            <div className="mb-1.5 text-[14px] font-medium text-ink-2">{tr("卖点 / 核心冲突")}</div>
            <StringListEditor
              items={draft.hooks}
              onChange={(items) => update("hooks", items)}
              placeholder={tr("例如：潮信为什么会写回收件人自己")}
              emptyHint={tr("列几条让读者愿意追下去的钩子。")}
              ai={{ feature: "outline-novel", novelId, field: "卖点与核心冲突" }}
            />
          </div>

          <div>
            <div className="mb-1.5 text-[14px] font-medium text-ink-2">{tr("支线")}</div>
            <StringListEditor
              items={draft.subplots}
              onChange={(items) => update("subplots", items)}
              placeholder={tr("例如：守夜人旧案的真相")}
              emptyHint={tr("支线可与主线交叉，支撑主题。")}
              ai={{ feature: "outline-novel", novelId, field: "支线" }}
            />
          </div>

          <div>
            <div className="mb-1.5 text-[14px] font-medium text-ink-2">{tr("人物弧光")}</div>
            <div className="space-y-1.5">
              {draft.characterArcs.length === 0 ? (
                <p className="rounded-md border border-dashed border-line px-3 py-2.5 text-[12px] text-ink-3">
                  {tr("还没有人物弧光，添加「角色 + 变化」。")}
                </p>
              ) : null}
              {draft.characterArcs.map((item, index) => (
                <div key={index} className="flex items-start gap-1">
                  <Input
                    value={item.character}
                    placeholder={tr("角色")}
                    className="h-8 w-24 shrink-0 text-[13px]"
                    onChange={(event) =>
                      update(
                        "characterArcs",
                        draft.characterArcs.map((arc, i) => (i === index ? { ...arc, character: event.target.value } : arc)),
                      )
                    }
                  />
                  <Input
                    value={item.arc}
                    placeholder={tr("从…变成…")}
                    className="h-8 text-[13px]"
                    onChange={(event) =>
                      update(
                        "characterArcs",
                        draft.characterArcs.map((arc, i) => (i === index ? { ...arc, arc: event.target.value } : arc)),
                      )
                    }
                  />
                  <IconButton
                    label={tr("上移")}
                    size="sm"
                    disabled={index === 0}
                    onClick={() => {
                      const next = [...draft.characterArcs];
                      [next[index - 1], next[index]] = [next[index], next[index - 1]];
                      update("characterArcs", next);
                    }}
                  >
                    <ArrowUp className="size-3.5" />
                  </IconButton>
                  <IconButton
                    label={tr("下移")}
                    size="sm"
                    disabled={index === draft.characterArcs.length - 1}
                    onClick={() => {
                      const next = [...draft.characterArcs];
                      [next[index + 1], next[index]] = [next[index], next[index + 1]];
                      update("characterArcs", next);
                    }}
                  >
                    <ArrowDown className="size-3.5" />
                  </IconButton>
                  <IconButton
                    label={tr("删除")}
                    size="sm"
                    onClick={() => update("characterArcs", draft.characterArcs.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="size-3.5" />
                  </IconButton>
                </div>
              ))}
              <Button
                variant="subtle"
                size="sm"
                icon={<Plus className="size-3.5" />}
                onClick={() => update("characterArcs", [...draft.characterArcs, { character: "", arc: "" }])}
              >
                {tr("添加人物弧光")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-accent hover:bg-accent-soft"
                icon={<Sparkles className="size-3.5" />}
                onClick={() => setArcAiOpen(true)}
              >
                {tr("AI 补充")}
              </Button>
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-[14px] font-medium text-ink-2">{tr("世界硬规则")}</div>
            <StringListEditor
              items={draft.worldRules}
              onChange={(items) => update("worldRules", items)}
              placeholder={tr("例如：潮信必须在涨潮前送达")}
              emptyHint={tr("写下 AI 写正文时必须遵守的硬规则。")}
              ai={{ feature: "outline-novel", novelId, field: "世界硬规则" }}
            />
          </div>

          <p className="flex items-center gap-1.5 text-[11px] text-ink-3">
            <GitBranch className="size-3.5" />
            <span>{tr("总纲决定方向，卷纲管节奏，章纲落到场景。")}</span>
            <Badge tone="default">{tr("AI 读取")}</Badge>
          </p>
        </div>
      )}

      <AiAssistSheet
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title={tr("AI 生成 · 总纲")}
        feature="outline-novel"
        novelId={novelId}
        instruction="请根据本书已有信息（标题、类型、简介、角色与设定），为下面选中的总纲字段写一段可直接使用的成稿，约 120–200 字；具体、克制、避免空话套话。"
        targets={AI_TARGETS.map((item) => ({ ...item, label: tr(item.label) }))}
        onAdopt={handleAiAdopt}
        onError={(raw) => setAiErrorRaw(raw)}
      />

      <AiAssistSheet
        open={arcAiOpen}
        onClose={() => setArcAiOpen(false)}
        title={tr("AI 补充 · {field}", { field: tr("人物弧光") })}
        feature="outline-novel"
        novelId={novelId}
        instruction="请读取本书已有角色档案、章节摘要与总纲已有内容，为「人物弧光」补充若干条「角色：变化弧光」。每行一条，格式为「角色名：从…变成…」，不要编号，不要解释，不要重复已有角色。"
        targets={[{ value: "append", label: tr("人物弧光") }]}
        onAdopt={(text) => handleArcAdopt(text)}
        onError={(raw) => setAiErrorRaw(raw)}
      />

      <AiAssistSheet
        open={reverseAiOpen}
        onClose={() => setReverseAiOpen(false)}
        title={tr("从已有正文反推总纲")}
        feature="outline-novel"
        novelId={novelId}
        instruction={[
          "请严格基于下方已写出的真实材料，归纳反推本书总纲，严禁脱离已写内容白纸瞎编。",
          "必须完整输出以下 9 栏，每栏一行标题加内容，不要解释：",
          "一句话故事：…",
          "主题：…",
          "基调：…",
          "主线：…",
          "结局方向：…",
          "支线：每行一条",
          "人物弧光：每行一条，格式「角色：从…变成…」",
          "世界硬规则：每行一条",
          "",
          buildReverseOutlineContext(reverseSource),
        ].join("\n")}
        targets={[{ value: "all", label: tr("全部 9 栏（仅补空栏）") }]}
        onAdopt={(text) => handleReverseAdopt(text)}
        onError={(raw) => setAiErrorRaw(raw)}
      />
    </PanelCard>
  );
}
