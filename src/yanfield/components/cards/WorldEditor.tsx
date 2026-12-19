"use client";

/**
 * 世界观设定编辑：默认 Sheet 形态，写作台里改用可拖动的 FloatWindow。
 * 读写：GET/PATCH /api/world/[id]，新建 POST /api/world，删除 DELETE /api/world/[id]。
 * AI 助手只把当前草稿带进写作台 Agent，本弹窗自身不生成也不保存。
 */
import { useState, useRef, useReducer, useEffect } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { WORLD_CATEGORY_LABEL, WORLD_IMPORTANCE_LABEL, type WorldCategory, type WorldImportance, type WorldSetting } from "@/lib/types";
import { apiPost, apiPatch, apiDelete, useApi, notifyDataChanged } from "@/lib/client/api";
import { unwrapEntity, TagsInput, AiTextField, useErrorToast, stripChapterNumber } from "@/components/outline/form-kit";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { CardEditorSection, CardEditorHero, CardEditorDocument } from "./CardEditorDocument";
import { Switch, Sheet, Select, ConfirmDialog, Button, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";

type Translate = ReturnType<typeof useT>;
type Choice = { value: string; label: string };

type WorldDraft = {
  content: string;
  summary: string;
  title: string;
  tags: string[];
  category: WorldCategory;
  importance: WorldImportance;
  parentId: string | null;
  revealAtChapter: number | null;
  aiVisible: boolean;
  pinned: boolean;
};

type DraftAction =
  | { type: "patch"; patch: Partial<WorldDraft> }
  | { type: "replace"; draft: WorldDraft };

type TextSpec = {
  key: "summary" | "content";
  field: string;
  rows: number;
  label: string;
  hint: string;
  placeholder: string;
};

/** 两条长文本分节：摘要与正文。 */
const TEXT_SPECS: ReadonlyArray<TextSpec> = [
  { key: "summary", field: "设定摘要", rows: 2, label: "摘要", hint: "一两句核心，压缩上下文时优先保留。", placeholder: "一句话说清它的核心。" },
  { key: "content", field: "设定正文", rows: 8, label: "正文", hint: "规则、限制与代价，越具体越稳。", placeholder: "越具体，AI 下笔越稳。" },
];

/** 三个下拉的静态描述；选项与取值在组件内按当前草稿拼装。 */
const SELECT_COPY: ReadonlyArray<{ id: "category" | "importance" | "parentId"; label: string }> = [
  { id: "category", label: "分类" },
  { id: "importance", label: "重要程度" },
  { id: "parentId", label: "归属" },
];

const ACTION_BAR =
  "card-editor-actions flex items-center gap-2 [&_*:focus-visible]:outline-none [&_*:focus-visible]:ring-2 [&_*:focus-visible]:ring-accent/50";

function reduceDraft(state: WorldDraft, action: DraftAction): WorldDraft {
  if (action.type === "replace") return action.draft;
  return { ...state, ...action.patch };
}

function draftFrom(setting: WorldSetting): WorldDraft {
  return {
    content: setting.content,
    summary: setting.summary,
    title: setting.title,
    tags: [...setting.tags],
    category: setting.category,
    importance: setting.importance ?? "medium",
    parentId: setting.parentId,
    revealAtChapter: setting.revealAtChapter,
    aiVisible: setting.aiVisible,
    pinned: setting.pinned,
  };
}

function blankDraft(parentId: string | null, category: WorldCategory): WorldDraft {
  return {
    content: "",
    summary: "",
    title: "",
    tags: [],
    category,
    importance: "medium",
    parentId,
    revealAtChapter: null,
    aiVisible: true,
    pinned: false,
  };
}

/** 分类下拉：枚举值 → 本地化标签。 */
function labelOptions(table: Record<string, string>, tr: Translate): Choice[] {
  return Object.keys(table).map((value) => ({ value, label: tr(table[value]) }));
}

/** 上级设定下拉：排除自己，空值代表顶层。 */
function parentChoices(peers: WorldSetting[], selfId: string | undefined, tr: Translate): Choice[] {
  const list: Choice[] = [{ value: "", label: tr("无（顶层设定）") }];
  for (const item of peers) {
    if (item.id === selfId) continue;
    list.push({ value: item.id, label: item.title || tr("未命名设定") });
  }
  return list;
}

/** 揭示章节下拉：按写作顺序列出章节，序号从 1 起。 */
function chapterChoices(chapters: { id: string; orderIndex: number; title: string }[], tr: Translate): Choice[] {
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

type WorldEditorProps = {
  novelId: string;
  chapters: { id: string; orderIndex: number; title: string }[];
  settings: WorldSetting[];
  setting: WorldSetting | null;
  onDeleted: () => void;
  onSaved: (saved: WorldSetting) => void;
  onClose: () => void;
  open: boolean;
  /** 新建时的分类预设（例如从分类分组里新建）。 */
  defaultCategory?: WorldCategory;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
};

export function WorldEditor(props: WorldEditorProps) {
  const {
    open, novelId, setting: record, settings: peers, chapters, onClose, onSaved, onDeleted,
    presentation = "sheet", defaultCategory = "rule",
  } = props;
  const tr = useT();
  const { toast } = useToast();
  const creating = record === null;
  const detailApi = useApi<WorldSetting>(open && record ? `/api/world/${record.id}` : null);

  const [draft, dispatch] = useReducer(reduceDraft, record, (seed) =>
    seed ? draftFrom(seed) : blankDraft(null, defaultCategory),
  );
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [folded, setFolded] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(record?.id ?? null);
  const touched = useRef(false);
  const baseStamp = useRef(record?.updatedAt);

  const session = `${open ? 1 : 0}:${record?.id ?? "new"}`;
  const lastSession = useRef(session);

  useEffect(() => {
    if (lastSession.current === session) return;
    lastSession.current = session;
    touched.current = false;
    if (!open) return;
    baseStamp.current = record?.updatedAt;
    setSavedId(record?.id ?? null);
    setFolded(false);
    dispatch({ type: "replace", draft: record ? draftFrom(record) : blankDraft(null, defaultCategory) });
  }, [session, open, record, defaultCategory]);

  const remoteStamp = detailApi.data && record && detailApi.data.id === record.id ? detailApi.data.updatedAt : "";
  useErrorToast(detailApi.error, "读取设定详情失败");

  useEffect(() => {
    if (!open || !record || !remoteStamp || !detailApi.data) return;
    if (detailApi.data.id !== record.id || touched.current) return;
    baseStamp.current = detailApi.data.updatedAt;
    setSavedId(record.id);
    dispatch({ type: "replace", draft: draftFrom(detailApi.data) });
  }, [remoteStamp, open, record, detailApi.data]);

  const patch = (part: Partial<WorldDraft>) => {
    touched.current = true;
    dispatch({ type: "patch", patch: part });
  };

  const commit = async () => {
    const nextTitle = draft.title.trim();
    if (nextTitle.length === 0) {
      toast({ title: tr("设定标题不能为空"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const body = { ...draft, title: nextTitle };
      const reply = savedId
        ? await apiPatch<WorldSetting>(`/api/world/${savedId}`, { ...body, expectedUpdatedAt: baseStamp.current })
        : await apiPost<WorldSetting>("/api/world", { novelId, ...body });
      const entity = unwrapEntity(reply);
      notifyDataChanged("world");
      setSavedId(entity.id);
      onSaved(entity);
      toast({ title: creating ? tr("新设定已创建") : tr("设定已保存"), description: nextTitle, tone: "success" });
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
      await apiDelete(`/api/world/${record.id}`);
      setAsking(false);
      notifyDataChanged("world");
      onDeleted();
      toast({ title: tr("设定已删除"), description: record.title, tone: "success" });
      onClose();
    } catch (cause) {
      toast({ title: tr("删除失败，请重试"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setRemoving(false);
    }
  };

  const askAssistant = () => {
    const seed = draft.title.trim() || tr("新设定");
    referenceCardInAssistant("world", savedId, seed, { ...draft });
    if (presentation === "float") setFolded(true);
  };

  const selectRows = SELECT_COPY.map((item) => {
    if (item.id === "category") {
      return {
        ...item,
        value: draft.category as string,
        options: labelOptions(WORLD_CATEGORY_LABEL, tr),
        caption: tr("分类"),
        onPick: (next: string) => patch({ category: next as WorldCategory }),
      };
    }
    if (item.id === "importance") {
      return {
        ...item,
        value: draft.importance as string,
        options: labelOptions(WORLD_IMPORTANCE_LABEL, tr),
        caption: tr("重要程度"),
        onPick: (next: string) => patch({ importance: next as WorldImportance }),
      };
    }
    return {
      ...item,
      value: draft.parentId ?? "",
      options: parentChoices(peers, record?.id, tr),
      caption: tr("归属"),
      onPick: (next: string) => patch({ parentId: next || null }),
    };
  });

  const parent = peers.find((item) => item.id === draft.parentId);
  const subtitle = [
    tr(WORLD_CATEGORY_LABEL[draft.category]),
    parent?.title ? tr("属于「{title}」", { title: parent.title }) : tr("顶层设定"),
  ].join(" · ");
  const heading = creating ? tr(presentation === "float" ? "新设定" : "新建设定") : tr("编辑设定");

  const assistantButton = (
    <Button
      variant="ghost"
      size="sm"
      className="font-semibold text-accent hover:bg-accent-soft"
      icon={<Sparkles className="size-3.5" />}
      onClick={askAssistant}
    >
      {tr("AI 助手")}
    </Button>
  );

  const body = (
    <>
      <CardEditorDocument key={`${savedId ?? "new"}@${open ? 1 : 0}`}>
        <CardEditorHero
          kind="设定"
          value={draft.title}
          onChange={(title) => patch({ title })}
          subtitle={subtitle}
          actions={assistantButton}
        />
        <ModelKeyHint />

        <CardEditorSection title="基本信息" hint={tr("先定名称、分类与归属。")}>
          <div className="grid gap-4 sm:grid-cols-3">
            {selectRows.map((row) => (
              <Select
                key={row.id}
                label={row.caption}
                value={row.value}
                options={row.options}
                onChange={(event) => row.onPick(event.target.value)}
              />
            ))}
          </div>
        </CardEditorSection>

        {TEXT_SPECS.map((spec) => (
          <CardEditorSection key={spec.key} title={spec.label} hint={tr(spec.hint)}>
            <AiTextField
              ai={false}
              field={spec.field}
              feature="world-card"
              novelId={novelId}
              rows={spec.rows}
              value={draft[spec.key]}
              placeholder={spec.placeholder}
              label={spec.key === "summary" ? tr("摘要") : tr("正文")}
              onChange={(next) => patch(spec.key === "summary" ? { summary: next } : { content: next })}
            />
          </CardEditorSection>
        ))}

        <CardEditorSection title="标签" hint={tr("只用于筛选与速查。")}>
          <TagsInput
            label={tr("标签")}
            value={draft.tags}
            placeholder={tr("规则 / 势力 / 代价")}
            onChange={(tags) => patch({ tags })}
          />
        </CardEditorSection>

        <CardEditorSection title="AI 可见性与揭示章节" hint={tr("默认只向 AI 提供当前章节已揭示的可见资料。")}>
          <Switch
            checked={draft.aiVisible}
            onChange={(next) => patch({ aiVisible: next })}
            label={tr("对 AI 可见")}
            hint={tr("关闭后 AI 上下文不再包含它。")}
          />
          <Select
            value={draft.revealAtChapter === null ? "" : String(draft.revealAtChapter)}
            options={chapterChoices(chapters, tr)}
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

        {detailApi.loading && <p className="text-[11px] text-ink-4">{tr("正在同步设定详情…")}</p>}
      </CardEditorDocument>

      {record ? (
        <ConfirmDialog
          danger
          open={asking}
          loading={removing}
          confirmText={tr("删除")}
          description={tr("「{title}」的登记会一并移除；子设定不会自动迁移，也无法撤销。", { title: record.title })}
          title={tr("删除这条设定？")}
          onClose={() => setAsking(false)}
          onConfirm={() => void erase()}
        />
      ) : null}
    </>
  );

  const removeButton = record ? (
    <Button
      variant="ghost"
      size="sm"
      className="text-ink-4 hover:text-danger"
      icon={<Trash2 className="size-3.5" />}
      onClick={() => setAsking(true)}
    >
      {tr("删除")}
    </Button>
  ) : null;

  const footer = (
    <div className={ACTION_BAR}>
      {removeButton}
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {tr("取消")}
        </Button>
        <Button variant="primary" size="sm" className="min-w-24" loading={saving} onClick={() => void commit()}>
          {creating ? tr("创建设定") : tr("保存")}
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
