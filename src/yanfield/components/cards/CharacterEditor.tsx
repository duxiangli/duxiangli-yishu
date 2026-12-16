"use client";

/**
 * 角色编辑 Sheet
 * 编辑：GET/PATCH /api/characters/[id]；新建：POST /api/characters；删除：DELETE /api/characters/[id]
 * AI 助手：引用当前资料进入写作台 Agent，弹窗不直接生成或保存。
 */
import * as React from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Input, Select, Sheet, Switch, useToast } from "@/components/ui/kit";
import { CardEditorDocument, CardEditorHero, CardEditorSection } from "./CardEditorDocument";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { AiTextField, TagsInput, stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { CHARACTER_ROLE_LABEL, type Character, type CharacterRelation } from "@/lib/types";
import { RelationsEditor } from "./RelationsEditor";
import { useT } from "@/lib/i18n";

interface CharacterDraft {
  name: string; aliases: string[]; role: Character["role"]; gender: string; age: string; identity: string;
  appearance: string; personality: string; goals: string; secrets: string; arc: string; speechStyle: string;
  currentState: string; relations: CharacterRelation[]; aiVisible: boolean; revealAtChapter: number | null;
  tags: string[]; pinned: boolean;
}

const BLANK_DRAFT: CharacterDraft = {
  name: "", aliases: [], role: "supporting", gender: "", age: "", identity: "", appearance: "", personality: "",
  goals: "", secrets: "", arc: "", speechStyle: "", currentState: "", relations: [], aiVisible: true,
  revealAtChapter: null, tags: [], pinned: false,
};

const blankDraft = (): CharacterDraft => ({ ...BLANK_DRAFT, aliases: [], relations: [], tags: [] });

const draftFrom = (character: Character): CharacterDraft => ({
  name: character.name, aliases: [...character.aliases], role: character.role, gender: character.gender, age: character.age,
  identity: character.identity, appearance: character.appearance, personality: character.personality, goals: character.goals,
  secrets: character.secrets, arc: character.arc, speechStyle: character.speechStyle, currentState: character.currentState,
  relations: character.relations.map((relation) => ({ ...relation })), aiVisible: character.aiVisible,
  revealAtChapter: character.revealAtChapter, tags: [...character.tags], pinned: character.pinned,
});

type EditorProps = {
  open: boolean; novelId: string; character: Character | null; characters: Character[];
  chapters: { id: string; orderIndex: number; title: string }[];
  onClose: () => void; onSaved: (saved: Character) => void; onDeleted: () => void;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
};

const ACTIONS_BAR = "card-editor-actions flex items-center gap-2 [&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60";
const AI_BTN = "font-semibold text-[#315b80] hover:bg-[#315b80]/[0.07] hover:text-[#20496e] dark:text-[#9dc4e7] dark:hover:bg-[#9dc4e7]/10 dark:hover:text-[#c1dbee]";
const PRIMARY_SAVE = "min-w-20 bg-accent text-accent-ink hover:bg-accent-hover";

function chapterSelectOptions(chapters: EditorProps["chapters"], tr: ReturnType<typeof useT>) {
  return [
    { value: "", label: tr("不标注（AI 始终可见）") },
    ...chapters.map((chapter) => ({
      value: String(chapter.orderIndex + 1),
      label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }),
    })),
  ];
}

function CharacterFields({ draft, update, novelId, characters, chapters, selfId }: {
  draft: CharacterDraft; update: <K extends keyof CharacterDraft>(key: K, value: CharacterDraft[K]) => void;
  novelId: string; characters: Character[]; chapters: EditorProps["chapters"]; selfId?: string;
}) {
  const tr = useT();
  const longField = (field: string, label: string, key: "appearance" | "speechStyle" | "personality" | "goals" | "secrets" | "arc" | "currentState", rows: number, placeholder: string, feature: "character-card" = "character-card") => (
    <AiTextField ai={false} label={label} field={field} feature={feature} novelId={novelId} value={draft[key]} onChange={(value) => update(key, value)} rows={rows} placeholder={placeholder} />
  );
  return (
    <>
      <CardEditorSection title="基本信息" hint={tr("先定称呼与身份，AI 写作时会按这个口径称呼角色。")}>
        <div className="grid grid-cols-3 gap-4">
          <Select label={tr("定位")} value={draft.role} onChange={(event) => update("role", event.target.value as Character["role"])} options={Object.entries(CHARACTER_ROLE_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />
          <Input label={tr("性别")} value={draft.gender} placeholder={tr("未填写")} onChange={(event) => update("gender", event.target.value)} />
          <Input label={tr("年龄")} value={draft.age} placeholder={tr("未填写")} onChange={(event) => update("age", event.target.value)} />
        </div>
        <Input label={tr("身份")} value={draft.identity} placeholder={tr("身份、职业、所属势力")} onChange={(event) => update("identity", event.target.value)} />
        <TagsInput label="别名" value={draft.aliases} onChange={(aliases) => update("aliases", aliases)} placeholder="称号、化名或外号" />
      </CardEditorSection>
      <CardEditorSection title="外在" hint={tr("外貌与说话风格，是 AI 写对白与动作的第一依据。")}>
        {longField("角色外貌", "外貌", "appearance", 2, "体貌、衣着、标志性细节")}
        {longField("角色说话风格", "说话风格", "speechStyle", 2, "句长、口癖、称呼习惯，最好举例")}
      </CardEditorSection>
      <CardEditorSection title="内在" hint={tr("动机、秘密与成长弧决定这个人在压力下会怎么选。")}>
        {longField("角色性格与行事逻辑", "性格与行事逻辑", "personality", 3, "他遇到压力时的第一反应是什么")}
        {longField("角色目标", "目标", "goals", 2, "想要什么，愿意付出什么代价")}
        {longField("角色秘密", "秘密", "secrets", 2, "读者暂时不知道、但会影响行为的事")}
        {longField("角色成长弧", "成长弧", "arc", 2, "从…变成…，转折点是什么")}
      </CardEditorSection>
      <CardEditorSection title="当前状态" hint={tr("最近一章结束时的处境；故事档案会自动更新这里。")}>
        {longField("角色当前状态", "当前状态", "currentState", 2, "位置 / 伤势 / 心态 / 手上的东西")}
      </CardEditorSection>
      <CardEditorSection title="关系" hint={tr("关系会影响 AI 写人物互动时的称呼、态度与站队。")}>
        <RelationsEditor relations={draft.relations} characters={characters} selfId={selfId} title={null} onChange={(relations) => update("relations", relations)} />
      </CardEditorSection>
      <CardEditorSection title="标签" hint={tr("用于筛选与速查，不进入正文。")}>
        <TagsInput value={draft.tags} onChange={(tags) => update("tags", tags)} placeholder={tr("如：守夜人、剑客、关键人物")} />
      </CardEditorSection>
      <CardEditorSection title="AI 可见性与揭示章节" hint={tr("AI 默认只收到当前章节已揭示的可见资料；作者本轮明确 @ 引用时可例外提供。")}>
        <Switch checked={draft.aiVisible} onChange={(checked) => update("aiVisible", checked)} label={tr("对 AI 可见")} hint={tr("关闭后，任何 AI 上下文都不会包含这个角色。")} />
        <Select
          label={tr("揭示章节")} value={draft.revealAtChapter === null ? "" : String(draft.revealAtChapter)}
          onChange={(event) => update("revealAtChapter", event.target.value === "" ? null : Number(event.target.value))}
          options={chapterSelectOptions(chapters, tr)} hint={tr("留空 = 不按章节隐藏；填章节号后，当前章节到达该章前 AI 不会收到这张卡。无当前章节时默认隐藏，除非作者明确 @ 引用。")}
        />
        <Switch checked={draft.pinned} onChange={(checked) => update("pinned", checked)} label={tr("置顶")} hint={tr("置顶角色排在设定列表最前。")} />
      </CardEditorSection>
    </>
  );
}

export function CharacterEditor({
  open, novelId, character, characters, chapters, onClose, onSaved, onDeleted, presentation = "sheet",
}: EditorProps) {
  const tr = useT();
  const { toast } = useToast();
  const editing = Boolean(character);
  const detailApi = useApi<Character>(open && character ? `/api/characters/${character.id}` : null);
  const [draft, setDraft] = React.useState<CharacterDraft>(() => (character ? draftFrom(character) : blankDraft()));
  const [saving, setSaving] = React.useState(false);
  const dirtyRef = React.useRef(false);
  const baseStampRef = React.useRef(character?.updatedAt);
  const [deleting, setDeleting] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [savedId, setSavedId] = React.useState<string | null>(character?.id ?? null);
  const [minimized, setMinimized] = React.useState(false);
  const nextFloatKey = open ? (character?.id ?? "new") : "closed";
  const [floatKey, setFloatKey] = React.useState(nextFloatKey);
  if (floatKey !== nextFloatKey) {
    setFloatKey(nextFloatKey);
    dirtyRef.current = false;
    if (open) setMinimized(false);
  }
  const initKey = `${open ? 1 : 0}:${character?.id ?? "new"}:${detailApi.data?.updatedAt ?? ""}`;
  const lastInitKey = React.useRef("");

  useErrorToast(detailApi.error, "角色详情加载失败");

  const source = character ? (detailApi.data && detailApi.data.id === character.id ? detailApi.data : character) : null;

  React.useEffect(() => {
    if (lastInitKey.current === initKey) return;
    lastInitKey.current = initKey;
    if (!open || dirtyRef.current) return;
    baseStampRef.current = source?.updatedAt;
    setSavedId(source?.id ?? null);
    setDraft(source ? draftFrom(source) : blankDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initKey, open]);

  const update = <K extends keyof CharacterDraft>(key: K, value: CharacterDraft[K]) => {
    dirtyRef.current = true;
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    const name = draft.name.trim();
    if (!name) { toast({ title: tr("请先填写角色名"), tone: "error" }); return; }
    setSaving(true);
    try {
      const payload = { ...draft, name };
      const saved = savedId
        ? await apiPatch<Character>(`/api/characters/${savedId}`, { ...payload, expectedUpdatedAt: baseStampRef.current })
        : await apiPost<Character>("/api/characters", { novelId, ...payload });
      const entity = unwrapEntity(saved);
      setSavedId(entity.id);
      onSaved(entity);
      notifyDataChanged("characters");
      toast({ title: editing ? tr("角色已保存") : tr("已新建角色"), description: name, tone: "success" });
      onClose();
    } catch (err) {
      toast({ title: tr("保存角色失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!character) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/characters/${character.id}`);
      setConfirmDeleteOpen(false);
      onDeleted();
      notifyDataChanged("characters");
      toast({ title: tr("角色已删除"), description: character.name, tone: "success" });
      onClose();
    } catch (err) {
      toast({ title: tr("删除角色失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setDeleting(false);
    }
  };

  const openAssistant = () => {
    referenceCardInAssistant("character", savedId, draft.name.trim() || tr("新角色"), { ...draft });
    if (presentation === "float") setMinimized(true);
  };

  const role = draft.role as Character["role"];
  const subtitle = [tr(CHARACTER_ROLE_LABEL[role] ?? role), draft.identity].filter(Boolean).join(" · ");

  const footer = (
    <div className={ACTIONS_BAR}>
      {editing ? (
        <Button variant="ghost" className="text-ink-4 hover:text-danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmDeleteOpen(true)}>{tr("删除")}</Button>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>{tr("取消")}</Button>
        <Button variant="primary" className={PRIMARY_SAVE} size="sm" loading={saving} onClick={save}>{savedId ? tr("保存") : tr("创建角色")}</Button>
      </div>
    </div>
  );

  const body = (
    <>
      <CardEditorDocument key={`${open}:${savedId ?? "new"}`}>
        <CardEditorHero
          kind="角色" value={draft.name} onChange={(value) => update("name", value)}
          subtitle={subtitle || tr("人物的身份与故事，由你定义。")}
          actions={<Button variant="ghost" size="sm" className={AI_BTN} icon={<Sparkles className="size-3.5" />} onClick={openAssistant}>{tr("AI 助手")}</Button>}
        />
        <ModelKeyHint />
        <CharacterFields draft={draft} update={update} novelId={novelId} characters={characters} chapters={chapters} selfId={character?.id} />
        {detailApi.loading ? <p className="text-[11px] text-ink-3">{tr("正在获取角色最新详情…")}</p> : null}
      </CardEditorDocument>
      <ConfirmDialog
        open={confirmDeleteOpen} title={tr("删除这个角色？")}
        description={tr("「{name}」的角色卡会被删除，相关章节不会回滚，此操作不可撤销。", { name: character?.name ?? "" })}
        confirmText={tr("删除")} danger loading={deleting} onConfirm={() => void remove()} onClose={() => setConfirmDeleteOpen(false)}
      />
    </>
  );

  if (presentation === "float") {
    return (
      <FloatWindow open={open} title={editing ? tr("编辑角色") : tr("新角色")} minimized={minimized} onMinimizedChange={setMinimized} onClose={onClose} className="card-editor-window" footer={footer}>
        {body}
      </FloatWindow>
    );
  }
  return <Sheet open={open} onClose={onClose} title={editing ? tr("编辑角色") : tr("新建角色")} width={700} footer={footer}>{body}</Sheet>;
}
