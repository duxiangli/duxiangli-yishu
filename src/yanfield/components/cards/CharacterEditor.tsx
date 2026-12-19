"use client";

/**
 * 角色卡编辑：默认 Sheet 形态，写作台里换成可拖动的 FloatWindow。
 * 读写：GET/PATCH /api/characters/[id]，新建 POST /api/characters，删除 DELETE /api/characters/[id]。
 * AI 助手只把当前草稿带进写作台 Agent，本弹窗自身不生成也不保存。
 */
import { useEffect, useReducer, useRef, useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { stripChapterNumber, AiTextField, useErrorToast, unwrapEntity, TagsInput } from "@/components/outline/form-kit";
import { apiPatch, apiPost, apiDelete, notifyDataChanged, useApi } from "@/lib/client/api";
import { CHARACTER_ROLE_LABEL, type Character, type CharacterRelation } from "@/lib/types";
import { CardEditorHero, CardEditorDocument, CardEditorSection } from "./CardEditorDocument";
import { RelationsEditor } from "./RelationsEditor";
import { Input, ConfirmDialog, Switch, Button, Select, Sheet, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";

type Translate = ReturnType<typeof useT>;
type Choice = { value: string; label: string };
type ChapterRef = { id: string; orderIndex: number; title: string };

type CharacterDraft = {
  role: Character["role"];
  gender: string;
  age: string;
  identity: string;
  name: string;
  aliases: string[];
  appearance: string;
  speechStyle: string;
  personality: string;
  goals: string;
  secrets: string;
  arc: string;
  currentState: string;
  relations: CharacterRelation[];
  tags: string[];
  aiVisible: boolean;
  revealAtChapter: number | null;
  pinned: boolean;
};

type DraftAction =
  | { kind: "set"; part: Partial<CharacterDraft> }
  | { kind: "load"; next: CharacterDraft };

type LongKey = "appearance" | "speechStyle" | "personality" | "goals" | "secrets" | "arc" | "currentState";
type LongSpec = {
  key: LongKey;
  section: string;
  hint: string;
  field: string;
  label: string;
  rows: number;
  placeholder: string;
};

/** 外在 / 内在 / 当前状态三个分节下的长文本字段。 */
const LONG_SPECS: ReadonlyArray<LongSpec> = [
  { key: "appearance", section: "外在", hint: "外貌与说话风格，是写对白与动作的第一依据。", field: "角色外貌", label: "外貌", rows: 2, placeholder: "体貌、衣着与标志性的细节" },
  { key: "speechStyle", section: "外在", hint: "外貌与说话风格，是写对白与动作的第一依据。", field: "角色说话风格", label: "说话风格", rows: 2, placeholder: "句长、口癖、称呼习惯，最好带例句" },
  { key: "personality", section: "内在", hint: "动机、秘密与成长弧决定他在压力下怎么选。", field: "角色性格与行事逻辑", label: "性格与行事逻辑", rows: 3, placeholder: "遇压时的第一反应" },
  { key: "goals", section: "内在", hint: "动机、秘密与成长弧决定他在压力下怎么选。", field: "角色目标", label: "目标", rows: 2, placeholder: "想要什么，肯付出什么代价" },
  { key: "secrets", section: "内在", hint: "动机、秘密与成长弧决定他在压力下怎么选。", field: "角色秘密", label: "秘密", rows: 2, placeholder: "读者还不知道、却会左右行为的事" },
  { key: "arc", section: "内在", hint: "动机、秘密与成长弧决定他在压力下怎么选。", field: "角色成长弧", label: "成长弧", rows: 2, placeholder: "从…变成…，转折点在哪" },
  { key: "currentState", section: "当前状态", hint: "最近一章结束时的处境，档案会自动更新这里。", field: "角色当前状态", label: "当前状态", rows: 2, placeholder: "位置、伤势、心态与手上之物" },
];

const ACTION_BAR =
  "card-editor-actions flex items-center gap-2 [&_*:focus-visible]:outline-none [&_*:focus-visible]:ring-2 [&_*:focus-visible]:ring-accent/50";

function reduceDraft(state: CharacterDraft, action: DraftAction): CharacterDraft {
  return action.kind === "load" ? action.next : { ...state, ...action.part };
}

function blankDraft(): CharacterDraft {
  return {
    role: "supporting",
    gender: "",
    age: "",
    identity: "",
    name: "",
    aliases: [],
    appearance: "",
    speechStyle: "",
    personality: "",
    goals: "",
    secrets: "",
    arc: "",
    currentState: "",
    relations: [],
    tags: [],
    aiVisible: true,
    revealAtChapter: null,
    pinned: false,
  };
}

function draftOf(character: Character): CharacterDraft {
  return {
    role: character.role,
    gender: character.gender,
    age: character.age,
    identity: character.identity,
    name: character.name,
    aliases: [...character.aliases],
    appearance: character.appearance,
    speechStyle: character.speechStyle,
    personality: character.personality,
    goals: character.goals,
    secrets: character.secrets,
    arc: character.arc,
    currentState: character.currentState,
    relations: character.relations.map((item) => ({ ...item })),
    tags: [...character.tags],
    aiVisible: character.aiVisible,
    revealAtChapter: character.revealAtChapter,
    pinned: character.pinned,
  };
}

function roleChoices(tr: Translate): Choice[] {
  return Object.keys(CHARACTER_ROLE_LABEL).map((value) => ({
    value,
    label: tr(CHARACTER_ROLE_LABEL[value as Character["role"]]),
  }));
}

function revealChoices(chapters: ChapterRef[], tr: Translate): Choice[] {
  const list: Choice[] = [{ value: "", label: tr("不标注（AI 始终可见）") }];
  for (const chapter of chapters) {
    const order = chapter.orderIndex + 1;
    list.push({
      value: String(order),
      label: tr("第 {order} 章 · {title}", { order, title: stripChapterNumber(chapter.title, tr) }),
    });
  }
  return list;
}

/** 长文本字段的界面标签；用字面量文案便于 i18n 扫描。 */
function longLabel(key: LongKey, tr: Translate): string {
  switch (key) {
    case "appearance":
      return tr("外貌");
    case "speechStyle":
      return tr("说话风格");
    case "personality":
      return tr("性格与行事逻辑");
    case "goals":
      return tr("目标");
    case "secrets":
      return tr("秘密");
    case "arc":
      return tr("成长弧");
    default:
      return tr("当前状态");
  }
}

/** 按分节给长文本分组，保持文本规格的书写顺序。 */
function specsFor(section: string): LongSpec[] {
  return LONG_SPECS.filter((spec) => spec.section === section);
}

type CharacterEditorProps = {
  novelId: string;
  characters: Character[];
  chapters: ChapterRef[];
  character: Character | null;
  onDeleted: () => void;
  onSaved: (saved: Character) => void;
  onClose: () => void;
  open: boolean;
  presentation?: "sheet" | "float";
};

export function CharacterEditor(props: CharacterEditorProps) {
  const { open, novelId, character: record, characters, chapters, onClose, onSaved, onDeleted, presentation = "sheet" } = props;
  const tr = useT();
  const { toast } = useToast();
  const creating = record === null;
  const detailApi = useApi<Character>(open && record ? `/api/characters/${record.id}` : null);

  const [draft, dispatch] = useReducer(reduceDraft, record, (seed) => (seed ? draftOf(seed) : blankDraft()));
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [folded, setFolded] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(record?.id ?? null);
  const touched = useRef(false);
  const baseStamp = useRef(record?.updatedAt);

  const session = `${open ? 1 : 0}/${record?.id ?? "fresh"}`;
  const lastSession = useRef(session);

  useEffect(() => {
    if (lastSession.current === session) return;
    lastSession.current = session;
    touched.current = false;
    if (!open) return;
    baseStamp.current = record?.updatedAt;
    setSavedId(record?.id ?? null);
    setFolded(false);
    dispatch({ kind: "load", next: record ? draftOf(record) : blankDraft() });
  }, [session, open, record]);

  const remoteStamp = detailApi.data && record && detailApi.data.id === record.id ? detailApi.data.updatedAt : "";
  useErrorToast(detailApi.error, "读取角色详情失败");

  useEffect(() => {
    if (!open || !record || !remoteStamp || !detailApi.data) return;
    if (detailApi.data.id !== record.id || touched.current) return;
    baseStamp.current = detailApi.data.updatedAt;
    setSavedId(record.id);
    dispatch({ kind: "load", next: draftOf(detailApi.data) });
  }, [remoteStamp, open, record, detailApi.data]);

  const patch = (part: Partial<CharacterDraft>) => {
    touched.current = true;
    dispatch({ kind: "set", part });
  };

  const commit = async () => {
    const nextName = draft.name.trim();
    if (nextName.length === 0) {
      toast({ title: tr("角色名不能为空"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const body = { ...draft, name: nextName };
      const reply = savedId
        ? await apiPatch<Character>(`/api/characters/${savedId}`, { ...body, expectedUpdatedAt: baseStamp.current })
        : await apiPost<Character>("/api/characters", { novelId, ...body });
      const entity = unwrapEntity(reply);
      notifyDataChanged("characters");
      setSavedId(entity.id);
      onSaved(entity);
      toast({ title: creating ? tr("新角色已创建") : tr("角色已保存"), description: nextName, tone: "success" });
      onClose();
    } catch (cause) {
      toast({ title: tr("保存失败，请重试"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const erase = async () => {
    if (!record) return;
    setRemoving(true);
    try {
      await apiDelete(`/api/characters/${record.id}`);
      setAsking(false);
      notifyDataChanged("characters");
      onDeleted();
      toast({ title: tr("已删除这个角色"), description: record.name, tone: "success" });
      onClose();
    } catch (cause) {
      toast({ title: tr("删除失败，请重试"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setRemoving(false);
    }
  };

  const askAssistant = () => {
    const seed = draft.name.trim() || tr("新角色");
    referenceCardInAssistant("character", savedId, seed, { ...draft });
    if (presentation === "float") setFolded(true);
  };

  const roleText = tr(CHARACTER_ROLE_LABEL[draft.role] ?? draft.role);
  const subtitle = [roleText, draft.identity].filter(Boolean).join(" · ") || tr("人物的身份与故事，由你定义。");
  const heading = creating ? tr(presentation === "float" ? "新角色" : "新建角色") : tr("编辑角色");

  const body = (
    <>
      <CardEditorDocument key={`${savedId ?? "fresh"}@${open ? 1 : 0}`}>
        <CardEditorHero
          kind="角色"
          value={draft.name}
          onChange={(name) => patch({ name })}
          subtitle={subtitle}
          actions={
            <Button
              variant="ghost"
              size="sm"
              className="font-semibold text-accent hover:bg-accent-soft"
              icon={<Sparkles className="size-3.5" />}
              onClick={askAssistant}
            >
              {tr("AI 助手")}
            </Button>
          }
        />
        <ModelKeyHint />

        <CardEditorSection title="基本信息" hint={tr("先定称呼与身份，AI 会按这个口径称呼角色。")}>
          <div className="grid grid-cols-3 gap-4">
            <Select
              value={draft.role}
              options={roleChoices(tr)}
              onChange={(event) => patch({ role: event.target.value as Character["role"] })}
              label={tr("定位")}
            />
            <Input
              value={draft.gender}
              placeholder={tr("未填写")}
              onChange={(event) => patch({ gender: event.target.value })}
              label={tr("性别")}
            />
            <Input
              value={draft.age}
              placeholder={tr("未填写")}
              onChange={(event) => patch({ age: event.target.value })}
              label={tr("年龄")}
            />
          </div>
          <Input
            value={draft.identity}
            placeholder={tr("身份、职业与所属势力")}
            onChange={(event) => patch({ identity: event.target.value })}
            label={tr("身份")}
          />
          <TagsInput
            value={draft.aliases}
            placeholder="称号 / 化名 / 外号"
            onChange={(aliases) => patch({ aliases })}
            label="别名"
          />
        </CardEditorSection>

        {(["外在", "内在", "当前状态"] as const).map((section) => {
          const specs = specsFor(section);
          return (
            <CardEditorSection key={section} title={section} hint={tr(specs[0].hint)}>
              {specs.map((spec) => (
                <AiTextField
                  key={spec.key}
                  ai={false}
                  feature="character-card"
                  novelId={novelId}
                  rows={spec.rows}
                  value={draft[spec.key]}
                  field={spec.field}
                  label={longLabel(spec.key, tr)}
                  placeholder={spec.placeholder}
                  onChange={(next) => patch({ [spec.key]: next } as Partial<CharacterDraft>)}
                />
              ))}
            </CardEditorSection>
          );
        })}

        <CardEditorSection title="关系" hint={tr("关系影响称呼、态度与站队。")}>
          <RelationsEditor
            relations={draft.relations}
            characters={characters}
            selfId={record?.id}
            title={null}
            onChange={(relations) => patch({ relations })}
          />
        </CardEditorSection>

        <CardEditorSection title="标签" hint={tr("只用于筛选与速查。")}>
          <TagsInput
            value={draft.tags}
            placeholder={tr("守夜人 / 剑客 / 关键人物")}
            onChange={(tags) => patch({ tags })}
          />
        </CardEditorSection>

        <CardEditorSection title="AI 可见性与揭示章节" hint={tr("默认只向 AI 提供当前章节已揭示的可见资料。")}>
          <Switch
            checked={draft.aiVisible}
            onChange={(next) => patch({ aiVisible: next })}
            label={tr("对 AI 可见")}
            hint={tr("关闭后 AI 上下文不再包含这个角色。")}
          />
          <Select
            value={draft.revealAtChapter === null ? "" : String(draft.revealAtChapter)}
            options={revealChoices(chapters, tr)}
            hint={tr("留空表示不隐藏；填章节号后，该章之前不提供。")}
            onChange={(event) => {
              const raw = event.target.value;
              patch({ revealAtChapter: raw.length === 0 ? null : Number(raw) });
            }}
            label={tr("揭示章节")}
          />
          <Switch
            checked={draft.pinned}
            onChange={(next) => patch({ pinned: next })}
            label={tr("置顶")}
            hint={tr("置顶后排在列表最前。")}
          />
        </CardEditorSection>

        {detailApi.loading && <p className="text-[11px] text-ink-4">{tr("正在同步角色详情…")}</p>}
      </CardEditorDocument>

      {record ? (
        <ConfirmDialog
          danger
          open={asking}
          loading={removing}
          confirmText={tr("删除")}
          description={tr("「{name}」的角色卡将被移除，相关章节不会回滚，也无法撤销。", { name: record.name })}
          title={tr("删除这个角色？")}
          onClose={() => setAsking(false)}
          onConfirm={() => void erase()}
        />
      ) : null}
    </>
  );

  const footer = (
    <div className={ACTION_BAR}>
      {record ? (
        <Button
          variant="ghost"
          size="sm"
          className="text-ink-4 hover:text-danger"
          icon={<Trash2 className="size-3.5" />}
          onClick={() => setAsking(true)}
        >
          {tr("删除")}
        </Button>
      ) : null}
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {tr("取消")}
        </Button>
        <Button variant="primary" size="sm" className="min-w-24" loading={saving} onClick={() => void commit()}>
          {savedId ? tr("保存") : tr("创建角色")}
        </Button>
      </div>
    </div>
  );

  if (presentation === "float") {
    return (
      <FloatWindow
        className="card-editor-window"
        footer={footer}
        onClose={onClose}
        minimized={folded}
        onMinimizedChange={setFolded}
        open={open}
        title={heading}
      >
        {body}
      </FloatWindow>
    );
  }
  return <Sheet title={heading} width={700} footer={footer} onClose={onClose} open={open}>{body}</Sheet>;
}
