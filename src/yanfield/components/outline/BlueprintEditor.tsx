"use client";

import { useEffect, useReducer, useState } from "react";
import * as icons from "lucide-react";
import Link from "next/link";
import * as kit from "@/components/ui/kit";
import { notifyDataChanged, apiPatch, useDataChanged, useApi } from "@/lib/client/api";
import { type Translate, useLocale, useT } from "@/lib/i18n";
import { type BlueprintTension, type Chapter, type ChapterBlueprint, type Foreshadow, type ScenePlan, BLUEPRINT_TENSIONS, BLUEPRINT_TENSION_LABEL } from "@/lib/types";
import { formatWords, uid } from "@/lib/ui/cn";
import * as assist from "./ai-assist";
import * as fk from "./form-kit";

interface BlueprintDraft {
  scenes: ScenePlan[];
  notes: string;
  hooks: string[];
  plotPoints: string[];
  targetWords: number;
  twist: BlueprintTension;
  suspense: BlueprintTension;
  emotionalArc: string;
  conflict: string;
  pov: string;
  goal: string;
}

type DraftStore = { baseline: BlueprintDraft | null; draft: BlueprintDraft | null; touched: boolean };
type DraftEvent =
  | { type: "sync"; baseline: BlueprintDraft }
  | { type: "edit"; key: keyof BlueprintDraft; value: BlueprintDraft[keyof BlueprintDraft] }
  | { type: "reset"; draft: BlueprintDraft };

const INITIAL_STORE: DraftStore = { baseline: null, draft: null, touched: false };

function draftReducer(store: DraftStore, event: DraftEvent): DraftStore {
  if (event.type === "sync") {
    const keepDraft = store.touched && store.draft;
    return { baseline: event.baseline, draft: keepDraft ? store.draft : event.baseline, touched: store.touched && Boolean(store.draft) };
  }
  if (event.type === "edit") {
    if (!store.draft) return store;
    const nextDraft = { ...store.draft, [event.key]: event.value } as BlueprintDraft;
    return { ...store, touched: true, draft: nextDraft };
  }
  return { baseline: event.draft, draft: event.draft, touched: false };
}

const STATUS_PRESENTATION: Record<Chapter["status"], { title: string; tone: "default" | "gold" | "jade" }> = {
  draft: { title: "草稿", tone: "default" },
  revising: { title: "修改中", tone: "gold" },
  done: { title: "已完成", tone: "jade" },
};

const TENSION_CHOICES = BLUEPRINT_TENSIONS.map((value) => ({ value, label: BLUEPRINT_TENSION_LABEL[value] }));

type TextFieldKey = "goal" | "conflict" | "emotionalArc" | "notes";
type TextFieldSpec = { key: TextFieldKey; label: string; field: string };

const TEXT_FIELD_SPECS: ReadonlyArray<TextFieldSpec> = [
  { key: "goal", label: "本章目标", field: "本章目标" },
  { key: "conflict", label: "核心冲突", field: "核心冲突" },
  { key: "emotionalArc", label: "情绪曲线", field: "情绪曲线" },
  { key: "notes", label: "备注", field: "本章备注" },
];

const TENSION_ROW_KEYS = ["suspense", "twist"] as const;

const LIST_SECTION_SPECS: ReadonlyArray<{ key: "plotPoints" | "hooks"; title: string; aiField: string }> = [
  { key: "plotPoints", title: "情节要点", aiField: "本章情节要点" },
  { key: "hooks", title: "结尾钩子", aiField: "本章结尾钩子" },
];

function textPlaceholder(key: TextFieldKey, tr: Translate): string {
  switch (key) {
    case "goal":
      return tr("这一章结束时，读者必须知道 / 感觉到什么。");
    case "conflict":
      return tr("谁和谁 / 什么和什么冲突，代价是什么。");
    case "emotionalArc":
      return tr("从…到…：紧张 → 松弛 → 更紧。");
    default:
      return tr("给写作时的自己留提示（可不填）");
  }
}

function tensionCaption(key: (typeof TENSION_ROW_KEYS)[number], tr: Translate): string {
  return key === "suspense" ? tr("悬念强度") : tr("转折强度");
}

function listPlaceholder(key: "plotPoints" | "hooks", tr: Translate): string {
  return key === "plotPoints" ? tr("这一章推进了哪几件事") : tr("读者为什么会翻下一章");
}

function listEmptyHint(key: "plotPoints" | "hooks", tr: Translate): string {
  return key === "plotPoints" ? tr("按顺序列出本章推进的情节。") : tr("至少准备一个结尾钩子。");
}

function aiTargetList(tr: Translate): Array<{ value: string; label: string }> {
  return [
    { value: "goal", label: tr(TEXT_FIELD_SPECS[0].label) },
    { value: "conflict", label: tr(TEXT_FIELD_SPECS[1].label) },
    { value: "emotionalArc", label: tr(TEXT_FIELD_SPECS[2].label) },
    { value: "plotPoints", label: tr(LIST_SECTION_SPECS[0].title) },
    { value: "hooks", label: tr(LIST_SECTION_SPECS[1].title) },
  ];
}

function makeScene(): ScenePlan {
  const blank: ScenePlan = { title: "", summary: "", purpose: "", characters: [], location: "", emotion: "", id: "" };
  return { ...blank, id: uid("scene_") };
}

function draftFrom(source: ChapterBlueprint): BlueprintDraft {
  return {
    goal: source.goal,
    pov: source.pov,
    conflict: source.conflict,
    emotionalArc: source.emotionalArc,
    suspense: source.suspense,
    twist: source.twist,
    targetWords: source.targetWords,
    plotPoints: [...source.plotPoints],
    hooks: [...source.hooks],
    notes: source.notes,
    scenes: source.scenes.map((item) => ({ ...item, characters: item.characters.slice() })),
  };
}

function SceneCard({ scene, position, total, tr, locale, onPatch, onShift, onErase }: {
  scene: ScenePlan;
  position: number;
  total: number;
  tr: Translate;
  locale: string;
  onPatch: (patch: Partial<ScenePlan>) => void;
  onShift: (step: -1 | 1) => void;
  onErase: () => void;
}) {
  const castText = scene.characters.join(locale === "en" ? ", " : "、");
  return (
    <div className="bg-surface-2 border-line border rounded-xl space-y-1.5 yf-document-section p-3">
      <div className="items-center flex gap-1">
        <span className="tabular-nums text-[11px] shrink-0 text-ink-3">{tr("场景 {index}", { index: position + 1 })}</span>
        <kit.Input className="flex-1 h-8 text-[13px]" value={scene.title} placeholder={tr("场景标题：地点 + 事件")} onChange={(event) => onPatch({ title: event.target.value })} />
        <kit.IconButton label={tr("上移")} size="sm" disabled={position === 0} onClick={() => onShift(-1)}><icons.ArrowUp className="size-3.5" /></kit.IconButton>
        <kit.IconButton label={tr("下移")} size="sm" disabled={position === total - 1} onClick={() => onShift(1)}><icons.ArrowDown className="size-3.5" /></kit.IconButton>
        <kit.IconButton label={tr("删除场景")} size="sm" onClick={onErase}><icons.Trash2 className="size-3.5" /></kit.IconButton>
      </div>
      <div className="grid-cols-2 grid gap-1.5">
        <kit.Input className="text-[13px] h-8" value={scene.location} placeholder={tr("地点")} onChange={(event) => onPatch({ location: event.target.value })} />
        <kit.Input className="text-[13px] h-8" value={scene.emotion} placeholder={tr("情绪")} onChange={(event) => onPatch({ emotion: event.target.value })} />
      </div>
      <kit.Textarea className="text-[13px] min-h-0" value={scene.purpose} placeholder={tr("场景目的：为什么保留这一场")} rows={1} onChange={(event) => onPatch({ purpose: event.target.value })} />
      <kit.Textarea className="text-[13px] min-h-0" value={scene.summary} placeholder={tr("场景里发生了什么")} rows={2} onChange={(event) => onPatch({ summary: event.target.value })} />
      <kit.Input className="text-[13px] h-8" value={castText} placeholder={tr("出场角色（逗号分隔）")} onChange={(event) => onPatch({ characters: fk.parseTags(event.target.value) })} />
    </div>
  );
}

function BlueprintHeader({ chapter, targetWords, saving, canGenerate, onWrite, onOpenAi, tr }: {
  chapter: Chapter;
  targetWords: number;
  saving: boolean;
  canGenerate: boolean;
  onWrite: () => void;
  onOpenAi: () => void;
  tr: Translate;
}) {
  const status = STATUS_PRESENTATION[chapter.status];
  return (
    <header className="border-line border-b gap-2 justify-between items-center flex-wrap flex pb-2.5">
      <div className="space-y-0.5 min-w-0">
        <div className="items-center flex-wrap flex gap-1.5">
          <small className="tabular-nums text-[11px] text-ink-3">{tr("第 {order} 章", { order: chapter.orderIndex + 1 })}</small>
          <h3 className="font-semibold text-[14px] truncate text-ink">{fk.stripChapterNumber(chapter.title, tr)}</h3>
          <kit.Badge tone={status.tone}>{tr(status.title)}</kit.Badge>
        </div>
        <div className="text-[11px] gap-2 items-center flex text-ink-3">
          <small>{tr("正文 {words}", { words: formatWords(chapter.wordCount) })}</small>
          <small>{tr("目标 {words}", { words: formatWords(targetWords) })}</small>
          <button type="button" className="text-accent gap-0.5 items-center inline-flex hover:underline" onClick={onWrite} disabled={saving}>
            {tr("去写作")}
            <icons.ExternalLink className="size-3" />
          </button>
        </div>
      </div>
      <kit.Button onClick={onOpenAi} disabled={!canGenerate} icon={<icons.Sparkles className="size-3.5" />} className="text-accent text-[12px] px-2 h-7 hover:bg-accent-soft" size="sm" variant="ghost">
        {tr("AI 生成章纲")}
      </kit.Button>
    </header>
  );
}

function ForeshadowSection({ related, chapterId, novelId, titleOf, tr }: {
  related: Foreshadow[];
  chapterId: string;
  novelId: string;
  titleOf: (chapterId: string | null) => string;
  tr: Translate;
}) {
  return (
    <section className="px-3 bg-surface-2 border-line border rounded-xl space-y-1.5 yf-document-section py-2.5">
      <header className="justify-between items-center flex gap-2">
        <span className="font-medium text-[12px] text-ink-2">{tr("本章伏笔")}</span>
        <Link href={`/editor/${novelId}?tab=codex`} className="text-accent text-[11.5px] gap-0.5 items-center inline-flex hover:underline">
          {tr("在写作台「设定」里管理")}
          <icons.ExternalLink className="size-3" />
        </Link>
      </header>
      {related.length > 0 ? (
        <ul className="space-y-1">
          {related.map((item) => {
            const isPlanted = item.plantedChapterId === chapterId;
            const counterpart = isPlanted ? item.payoffChapterId : item.plantedChapterId;
            return (
              <li key={item.id} className="gap-1.5 items-center flex text-[12.5px]">
                {isPlanted ? <kit.Badge tone="gold">{tr("埋")}</kit.Badge> : <kit.Badge tone="jade">{tr("收")}</kit.Badge>}
                <span className="truncate flex-1 min-w-0 text-ink-2">{item.title}</span>
                <span className="text-[11px] shrink-0 text-ink-3">
                  {isPlanted ? tr("回收于 {ref}", { ref: titleOf(counterpart) }) : tr("埋设于 {ref}", { ref: titleOf(counterpart) })}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-ink-3 text-[12px]">{tr("本章没有关联伏笔。")}</p>
      )}
    </section>
  );
}

interface BlueprintEditorProps {
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: () => void;
  onWrite: () => void;
  foreshadows: Foreshadow[];
  chapters: Chapter[];
  chapter: Chapter;
  novelId: string;
}

export function BlueprintEditor(props: BlueprintEditorProps) {
  const { novelId, chapter, chapters, foreshadows, onWrite, onSaved, onDirtyChange } = props;
  const { data, loading, error, refresh, setData } = useApi<ChapterBlueprint>(`/api/chapters/${chapter.id}/blueprint`);
  const notify = kit.useToast();
  const locale = useLocale();
  const tr = useT();
  const [store, dispatch] = useReducer(draftReducer, INITIAL_STORE);
  const [saving, setSaving] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const draft = store.draft;
  useDataChanged(refresh, ["agent"]);

  useEffect(() => {
    if (data) dispatch({ type: "sync", baseline: draftFrom(data) });
  }, [data]);

  const dirty = Boolean(draft && store.baseline && JSON.stringify(draft) !== JSON.stringify(store.baseline));

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => { onDirtyChange?.(false); }, [onDirtyChange]);

  const setField = <K extends keyof BlueprintDraft>(key: K, value: BlueprintDraft[K]) => {
    dispatch({ type: "edit", key, value });
  };

  const saveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const endpoint = `/api/chapters/${chapter.id}/blueprint`;
      const saved = await apiPatch<ChapterBlueprint>(endpoint, draft);
      setData(saved);
      dispatch({ type: "reset", draft: draftFrom(saved) });
      onSaved?.();
      notifyDataChanged("blueprint");
      notify.toast({ tone: "success", title: tr("章纲已保存"), description: fk.stripChapterNumber(chapter.title, tr) });
    } catch (cause) {
      notify.toast({ tone: "error", title: tr("保存章纲失败"), description: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setSaving(false);
    }
  };

  const adoptResult = (text: string, target: string) => {
    if (target === "plotPoints") setField("plotPoints", [...(draft?.plotPoints ?? []), ...fk.splitAiLines(text)]);
    else if (target === "hooks") setField("hooks", [...(draft?.hooks ?? []), ...fk.splitAiLines(text)]);
    else if (target === "emotionalArc") setField("emotionalArc", text);
    else if (target === "conflict") setField("conflict", text);
    else if (target === "goal") setField("goal", text);
  };

  const patchScene = (sceneId: string, patch: Partial<ScenePlan>) => {
    if (!draft) return;
    setField("scenes", draft.scenes.map((scene) => (scene.id === sceneId ? { ...scene, ...patch } : scene)));
  };

  const shiftScene = (index: number, step: -1 | 1) => {
    if (!draft) return;
    const target = index + step;
    if (target < 0 || target >= draft.scenes.length) return;
    const next = draft.scenes.slice();
    [next[index], next[target]] = [next[target], next[index]];
    setField("scenes", next);
  };

  const related = foreshadows.filter((item) => item.plantedChapterId === chapter.id || item.payoffChapterId === chapter.id);
  const titleOf = (chapterId: string | null) => chapters.find((entry) => entry.id === chapterId)?.title ?? tr("未知章节");

  return (
    <div className="space-y-3.5">
      <BlueprintHeader
        chapter={chapter}
        targetWords={draft?.targetWords ?? 0}
        saving={saving}
        canGenerate={Boolean(draft)}
        onWrite={onWrite}
        onOpenAi={() => setAiOpen(true)}
        tr={tr}
      />

      {error && !data ? <fk.InlineError message={error} onRetry={() => void refresh()} /> : null}

      {!draft ? (
        loading ? <fk.PanelSkeleton rows={4} /> : <p className="text-ink-3 text-[12.5px]">{tr("章纲加载中…")}</p>
      ) : (
        <div className="space-y-4">
          {TEXT_FIELD_SPECS.slice(0, 1).map((spec) => (
            <fk.AiTextField
              key={spec.key}
              label={spec.label}
              field={spec.field}
              feature="outline-chapter"
              novelId={novelId}
              chapterId={chapter.id}
              value={draft[spec.key]}
              onChange={(value) => dispatch({ type: "edit", key: spec.key, value })}
              rows={2}
              placeholder={textPlaceholder(spec.key, tr)}
            />
          ))}

          <div className="gap-3 grid sm:grid-cols-2">
            <div>
              <div className="font-medium text-[13px] mb-1.5 text-ink-2">{tr("视角 POV")}</div>
              <kit.Input value={draft.pov} onChange={(event) => setField("pov", event.target.value)} placeholder={tr("例如：陆知白 / 第三人称限知")} />
            </div>
            <div>
              <div className="font-medium text-[13px] mb-1.5 text-ink-2">{tr("预估字数")}</div>
              <kit.Input type="number" min={0} step={100} value={String(draft.targetWords)} onChange={(event) => setField("targetWords", Math.max(0, Number(event.target.value) || 0))} />
            </div>
          </div>

          <div className="gap-3 grid sm:grid-cols-2">
            {TENSION_ROW_KEYS.map((key) => (
              <div key={key}>
                <div className="font-medium text-[13px] mb-1.5 text-ink-2">{tensionCaption(key, tr)}</div>
                <kit.Select
                  aria-label={tensionCaption(key, tr)}
                  value={draft[key]}
                  onChange={(event) => setField(key, event.target.value as BlueprintTension)}
                  options={TENSION_CHOICES.map((choice) => ({ value: choice.value, label: tr(choice.label) }))}
                />
              </div>
            ))}
          </div>

          {TEXT_FIELD_SPECS.slice(1, 3).map((spec) => (
            <fk.AiTextField
              key={spec.key}
              label={spec.label}
              field={spec.field}
              feature="outline-chapter"
              novelId={novelId}
              chapterId={chapter.id}
              value={draft[spec.key]}
              onChange={(value) => dispatch({ type: "edit", key: spec.key, value })}
              rows={2}
              placeholder={textPlaceholder(spec.key, tr)}
            />
          ))}

          <div>
            <div className="justify-between items-center flex mb-1.5 gap-2">
              <span className="font-medium text-[13px] gap-1.5 items-center flex text-ink-2"><icons.Clapperboard className="text-ink-3 size-3.5" />{tr("场景列表")}</span>
              <kit.Button variant="subtle" size="sm" icon={<icons.Plus className="size-3.5" />} onClick={() => setField("scenes", [...draft.scenes, makeScene()])}>{tr("添加场景")}</kit.Button>
            </div>
            {draft.scenes.length === 0 ? (
              <p className="text-[12px] py-2.5 px-3 border-line border-dashed border rounded-xl text-ink-3">{tr("还没有场景。建议把本章拆成 2–5 个场景：")}{tr("地点、人物、发生了什么，以及为什么保留这一场。")}</p>
            ) : (
              <div className="space-y-2">
                {draft.scenes.map((scene, index) => (
                  <SceneCard
                    key={scene.id} scene={scene} position={index} total={draft.scenes.length} tr={tr} locale={locale}
                    onPatch={(patch) => patchScene(scene.id, patch)}
                    onShift={(step) => shiftScene(index, step)}
                    onErase={() => setField("scenes", draft.scenes.filter((entry) => entry.id !== scene.id))}
                  />
                ))}
              </div>
            )}
          </div>

          {LIST_SECTION_SPECS.map((section) => (
            <div key={section.key}>
              <div className="font-medium text-[13px] mb-1.5 text-ink-2">{tr(section.title)}</div>
              <fk.StringListEditor
                items={draft[section.key]}
                onChange={(items) => dispatch({ type: "edit", key: section.key, value: items })}
                placeholder={listPlaceholder(section.key, tr)}
                emptyHint={listEmptyHint(section.key, tr)}
                ai={{ feature: "outline-chapter", novelId, chapterId: chapter.id, field: section.aiField }}
              />
            </div>
          ))}

          {TEXT_FIELD_SPECS.slice(3).map((spec) => (
            <fk.AiTextField
              key={spec.key}
              label={spec.label}
              field={spec.field}
              feature="outline-chapter"
              novelId={novelId}
              chapterId={chapter.id}
              value={draft[spec.key]}
              onChange={(value) => dispatch({ type: "edit", key: spec.key, value })}
              rows={2}
              placeholder={textPlaceholder(spec.key, tr)}
            />
          ))}

          <ForeshadowSection related={related} chapterId={chapter.id} novelId={novelId} titleOf={titleOf} tr={tr} />
        </div>
      )}

      <div className="border-line border-t pt-2.5">
        <fk.SaveBar dirty={dirty} saving={saving} onSave={saveDraft} hint={tr("章纲保存后会进入写作上下文")} />
      </div>

      <assist.AiAssistSheet
        onAdopt={adoptResult}
        targets={aiTargetList(tr)}
        instruction={"请根据本书总纲、卷纲与本章已有正文，为下面选中的章纲字段" + "写一段可直接使用的成稿；具体到事件、人物与场景，避免空话。"}
        chapterId={chapter.id}
        novelId={novelId}
        feature="outline-chapter"
        title={tr("AI 生成 · 章纲")}
        onClose={() => setAiOpen(false)}
        open={aiOpen}
      />
    </div>
  );
}
