"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Clapperboard, ExternalLink, Plus, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, IconButton, Input, Select, Textarea, useToast } from "@/components/ui/kit";
import { apiPatch, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import {
  BLUEPRINT_TENSIONS, BLUEPRINT_TENSION_LABEL,
  type BlueprintTension, type Chapter, type ChapterBlueprint, type Foreshadow, type ScenePlan,
} from "@/lib/types";
import { formatWords, uid } from "@/lib/ui/cn";
import { useLocale, useT, type Translate } from "@/lib/i18n";
import { AiAssistSheet } from "./ai-assist";
import {
  AiTextField, InlineError, PanelSkeleton, SaveBar, StringListEditor, parseTags, splitAiLines, stripChapterNumber,
} from "./form-kit";

interface BlueprintDraft {
  goal: string;
  pov: string;
  conflict: string;
  emotionalArc: string;
  suspense: BlueprintTension;
  twist: BlueprintTension;
  targetWords: number;
  plotPoints: string[];
  hooks: string[];
  notes: string;
  scenes: ScenePlan[];
}

const STATUS_PRESENTATION: Record<Chapter["status"], { title: string; tone: "default" | "gold" | "jade" }> = {
  draft: { title: "草稿", tone: "default" },
  revising: { title: "修改中", tone: "gold" },
  done: { title: "已完成", tone: "jade" },
};

const TENSION_CHOICES = BLUEPRINT_TENSIONS.map((value) => ({ value, label: BLUEPRINT_TENSION_LABEL[value] }));
const AI_FIELDS = [
  { value: "goal", label: "本章目标" },
  { value: "conflict", label: "核心冲突" },
  { value: "emotionalArc", label: "情绪曲线" },
  { value: "plotPoints", label: "情节要点" },
  { value: "hooks", label: "结尾钩子" },
];

function makeScene(): ScenePlan {
  return { id: uid("scene_"), title: "", summary: "", purpose: "", characters: [], location: "", emotion: "" };
}

function draftFrom(blueprint: ChapterBlueprint): BlueprintDraft {
  return {
    goal: blueprint.goal, pov: blueprint.pov, conflict: blueprint.conflict, emotionalArc: blueprint.emotionalArc,
    suspense: blueprint.suspense, twist: blueprint.twist, targetWords: blueprint.targetWords,
    plotPoints: blueprint.plotPoints.slice(), hooks: blueprint.hooks.slice(), notes: blueprint.notes,
    scenes: blueprint.scenes.map((scene) => ({ ...scene, characters: scene.characters.slice() })),
  };
}

interface SceneCardProps {
  scene: ScenePlan;
  position: number;
  total: number;
  translate: Translate;
  locale: string;
  onPatch: (patch: Partial<ScenePlan>) => void;
  onShift: (step: -1 | 1) => void;
  onErase: () => void;
}

function SceneCard({ scene, position, total, translate, locale, onPatch, onShift, onErase }: SceneCardProps) {
  const castText = scene.characters.join(locale === "en" ? ", " : "、");
  return (
    <div className="rounded-md border border-line bg-surface-2 py-3 yf-document-section">
      <div className="items-center gap-1 flex">
        <span className="text-[11px] tabular-nums text-ink-3 shrink-0">{translate("场景 {index}", { index: position + 1 })}</span>
        <Input value={scene.title} placeholder={translate("场景标题：地点 + 事件")} className="flex-1 text-[13px] h-8" onChange={(event) => onPatch({ title: event.target.value })} />
        <IconButton label={translate("上移")} size="sm" disabled={position === 0} onClick={() => onShift(-1)}><ArrowUp className="size-3.5" /></IconButton>
        <IconButton label={translate("下移")} size="sm" disabled={position === total - 1} onClick={() => onShift(1)}><ArrowDown className="size-3.5" /></IconButton>
        <IconButton label={translate("删除场景")} size="sm" onClick={onErase}><Trash2 className="size-3.5" /></IconButton>
      </div>
      <div className="grid grid-cols-2 gap-1.5 mt-1.5">
        <Input value={scene.location} placeholder={translate("地点")} className="text-[13px] h-8" onChange={(event) => onPatch({ location: event.target.value })} />
        <Input value={scene.emotion} placeholder={translate("情绪")} className="text-[13px] h-8" onChange={(event) => onPatch({ emotion: event.target.value })} />
      </div>
      <Textarea value={scene.purpose} placeholder={translate("场景目的：为什么保留这一场")} rows={1} className="min-h-0 text-[13px] mt-1.5" onChange={(event) => onPatch({ purpose: event.target.value })} />
      <Textarea value={scene.summary} placeholder={translate("场景里发生了什么")} rows={2} className="min-h-0 text-[13px] mt-1.5" onChange={(event) => onPatch({ summary: event.target.value })} />
      <Input value={castText} placeholder={translate("出场角色（逗号分隔）")} className="h-8 text-[13px] mt-1.5" onChange={(event) => onPatch({ characters: parseTags(event.target.value) })} />
    </div>
  );
}

export function BlueprintEditor({
  novelId, chapter, chapters, foreshadows, onWrite, onSaved, onDirtyChange,
}: {
  novelId: string;
  chapter: Chapter;
  chapters: Chapter[];
  foreshadows: Foreshadow[];
  onWrite: () => void;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const translate = useT();
  const locale = useLocale();
  const toastBox = useToast();
  const { data, loading, error, refresh, setData } = useApi<ChapterBlueprint>(`/api/chapters/${chapter.id}/blueprint`);
  useDataChanged(refresh, ["agent"]);
  const [draft, setDraft] = useState<BlueprintDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const dirtyRef = useRef(false);

  const baseline = useMemo(() => (data ? draftFrom(data) : null), [data]);

  useEffect(() => {
    if (!baseline) return;
    setDraft((previous) => (dirtyRef.current && previous ? previous : baseline));
  }, [baseline]);

  const dirty = useMemo(() => Boolean(draft && baseline && JSON.stringify(draft) !== JSON.stringify(baseline)), [draft, baseline]);

  useEffect(() => {
    dirtyRef.current = dirty;
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const setField = <K extends keyof BlueprintDraft>(key: K, value: BlueprintDraft[K]) => {
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));
  };

  const saveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await apiPatch<ChapterBlueprint>(`/api/chapters/${chapter.id}/blueprint`, draft);
      setData(saved);
      setDraft(draftFrom(saved));
      onSaved?.();
      notifyDataChanged("blueprint");
      toastBox.toast({ title: translate("章纲已保存"), description: stripChapterNumber(chapter.title, translate), tone: "success" });
    } catch (cause) {
      toastBox.toast({ title: translate("保存章纲失败"), description: cause instanceof Error ? cause.message : String(cause), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const adoptResult = (text: string, target: string) => {
    if (target === "plotPoints") setField("plotPoints", [...(draft?.plotPoints ?? []), ...splitAiLines(text)]);
    else if (target === "hooks") setField("hooks", [...(draft?.hooks ?? []), ...splitAiLines(text)]);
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
  const titleOf = (chapterId: string | null) => chapters.find((entry) => entry.id === chapterId)?.title ?? translate("未知章节");
  const status = STATUS_PRESENTATION[chapter.status];

  return (
    <div className="space-y-3.5">
      <div className="flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5 flex">
        <div className="min-w-0">
          <div className="flex-wrap items-center gap-1.5 flex">
            <span className="tabular-nums text-ink-3 text-[11px]">{translate("第 {order} 章", { order: chapter.orderIndex + 1 })}</span>
            <h3 className="text-[14px] font-semibold text-ink truncate">{stripChapterNumber(chapter.title, translate)}</h3>
            <Badge tone={status.tone}>{translate(status.title)}</Badge>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-ink-3 mt-0.5">
            <span>{translate("正文 {words}", { words: formatWords(chapter.wordCount) })}</span>
            <span aria-hidden>·</span>
            <span>{translate("目标 {words}", { words: formatWords(draft?.targetWords ?? 0) })}</span>
            <button type="button" className="items-center gap-0.5 text-accent hover:underline inline-flex" onClick={onWrite} disabled={saving}>
              {translate("去写作")}<ExternalLink className="size-3" />
            </button>
          </div>
        </div>
        <Button variant="ghost" size="sm" className="px-2 text-[12px] text-accent hover:bg-accent-soft h-7" icon={<Sparkles className="size-3.5" />} disabled={!draft} onClick={() => setAiOpen(true)}>
          {translate("AI 生成章纲")}
        </Button>
      </div>

      {error && !data ? <InlineError message={error} onRetry={() => void refresh()} /> : null}

      {!draft ? (
        loading ? <PanelSkeleton rows={4} /> : <p className="text-ink-3 text-[12.5px]">{translate("章纲加载中…")}</p>
      ) : (
        <div className="space-y-4">
          <AiTextField label="本章目标" field="本章目标" feature="outline-chapter" novelId={novelId} chapterId={chapter.id} value={draft.goal} onChange={(value) => setField("goal", value)} rows={2} placeholder={translate("这一章结束时，读者必须知道 / 感觉到什么。")} />

          <div className="gap-3 sm:grid-cols-2 grid">
            <div>
              <div className="text-[13px] font-medium text-ink-2 mb-1.5">{translate("视角 POV")}</div>
              <Input value={draft.pov} onChange={(event) => setField("pov", event.target.value)} placeholder={translate("例如：陆知白 / 第三人称限知")} />
            </div>
            <div>
              <div className="text-[13px] font-medium text-ink-2 mb-1.5">{translate("预估字数")}</div>
              <Input type="number" min={0} step={100} value={String(draft.targetWords)} onChange={(event) => setField("targetWords", Math.max(0, Number(event.target.value) || 0))} />
            </div>
          </div>

          <div className="gap-3 sm:grid-cols-2 grid">
            <div>
              <div className="text-[13px] font-medium text-ink-2 mb-1.5">{translate("悬念强度")}</div>
              <Select aria-label={translate("悬念强度")} value={draft.suspense} onChange={(event) => setField("suspense", event.target.value as BlueprintTension)} options={TENSION_CHOICES.map((choice) => ({ value: choice.value, label: translate(choice.label) }))} />
            </div>
            <div>
              <div className="text-[13px] font-medium text-ink-2 mb-1.5">{translate("转折强度")}</div>
              <Select aria-label={translate("转折强度")} value={draft.twist} onChange={(event) => setField("twist", event.target.value as BlueprintTension)} options={TENSION_CHOICES.map((choice) => ({ value: choice.value, label: translate(choice.label) }))} />
            </div>
          </div>

          <AiTextField label="核心冲突" field="核心冲突" feature="outline-chapter" novelId={novelId} chapterId={chapter.id} value={draft.conflict} onChange={(value) => setField("conflict", value)} rows={2} placeholder={translate("谁和谁 / 什么和什么冲突，代价是什么。")} />
          <AiTextField label="情绪曲线" field="情绪曲线" feature="outline-chapter" novelId={novelId} chapterId={chapter.id} value={draft.emotionalArc} onChange={(value) => setField("emotionalArc", value)} rows={2} placeholder={translate("从…到…：紧张 → 松弛 → 更紧。")} />

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="items-center gap-1.5 text-[13px] font-medium text-ink-2 flex"><Clapperboard className="text-ink-3 size-3.5" />{translate("场景列表")}</span>
              <Button variant="subtle" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setField("scenes", [...draft.scenes, makeScene()])}>{translate("添加场景")}</Button>
            </div>
            {draft.scenes.length === 0 ? (
              <p className="border border-dashed border-line px-3 py-2.5 text-[12px] leading-relaxed text-ink-3 rounded-md">{translate("还没有场景。建议把本章拆成 2–5 个场景：地点、人物、发生了什么、为什么留这一场。")}</p>
            ) : (
              <div className="space-y-2">
                {draft.scenes.map((scene, index) => (
                  <SceneCard
                    key={scene.id} scene={scene} position={index} total={draft.scenes.length} translate={translate} locale={locale}
                    onPatch={(patch) => patchScene(scene.id, patch)}
                    onShift={(step) => shiftScene(index, step)}
                    onErase={() => setField("scenes", draft.scenes.filter((entry) => entry.id !== scene.id))}
                  />
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="text-[13px] font-medium text-ink-2 mb-1.5">{translate("情节要点")}</div>
            <StringListEditor items={draft.plotPoints} onChange={(items) => setField("plotPoints", items)} placeholder={translate("这一章推进了哪几件事")} emptyHint={translate("按顺序列出本章推进的情节。")} ai={{ feature: "outline-chapter", novelId, chapterId: chapter.id, field: "本章情节要点" }} />
          </div>

          <div>
            <div className="text-[13px] font-medium text-ink-2 mb-1.5">{translate("结尾钩子")}</div>
            <StringListEditor items={draft.hooks} onChange={(items) => setField("hooks", items)} placeholder={translate("读者为什么会翻下一章")} emptyHint={translate("至少准备一个结尾钩子。")} ai={{ feature: "outline-chapter", novelId, chapterId: chapter.id, field: "本章结尾钩子" }} />
          </div>

          <AiTextField label="备注" field="本章备注" feature="outline-chapter" novelId={novelId} chapterId={chapter.id} value={draft.notes} onChange={(value) => setField("notes", value)} rows={2} placeholder={translate("给写作时的自己留提示（可不填）")} />

          <div className="rounded-md border border-line bg-surface-2 px-3 py-2.5 yf-document-section">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="font-medium text-ink-2 text-[12px]">{translate("本章伏笔")}</span>
              <Link className="items-center gap-0.5 text-[11.5px] text-accent hover:underline inline-flex" href={`/editor/${novelId}?tab=codex`}>
                {translate("在写作台「设定」里管理")}<ExternalLink className="size-3" />
              </Link>
            </div>
            {related.length === 0
              ? <p className="text-ink-3 text-[12px]">{translate("本章没有关联伏笔。")}</p>
              : (
                <ul className="space-y-1">
                  {related.map((item) => {
                    const planted = item.plantedChapterId === chapter.id;
                    return (
                      <li key={item.id} className="items-center gap-1.5 text-[12.5px] flex">
                        {planted ? <Badge tone="gold">{translate("埋")}</Badge> : <Badge tone="jade">{translate("收")}</Badge>}
                        <span className="flex-1 truncate text-ink-2 min-w-0">{item.title}</span>
                        <span className="text-[11px] text-ink-3 shrink-0">
                          {planted ? translate("回收于 {ref}", { ref: titleOf(item.payoffChapterId) }) : translate("埋设于 {ref}", { ref: titleOf(item.plantedChapterId) })}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
          </div>
        </div>
      )}

      <div className="border-line pt-2.5 border-t">
        <SaveBar dirty={dirty} saving={saving} onSave={saveDraft} hint={translate("章纲保存后会进入写作上下文")} />
      </div>

      <AiAssistSheet
        open={aiOpen} onClose={() => setAiOpen(false)} title={translate("AI 生成 · 章纲")} feature="outline-chapter"
        novelId={novelId} chapterId={chapter.id}
        instruction="请根据本书总纲、卷纲与本章已有正文，为下面选中的章纲字段写一段可直接使用的成稿；具体到事件、人物与场景，避免空话。"
        targets={AI_FIELDS.map((item) => ({ ...item, label: translate(item.label) }))}
        onAdopt={adoptResult}
      />
    </div>
  );
}
