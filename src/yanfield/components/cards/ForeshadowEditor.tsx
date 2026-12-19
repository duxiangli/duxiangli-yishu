"use client";

/**
 * 伏笔编辑：默认 Sheet 形态，写作台里换成可拖动的 FloatWindow。
 * 读写：GET/PATCH /api/foreshadows/[id]，新建 POST /api/foreshadows，删除 DELETE /api/foreshadows/[id]。
 */
import { useState, useRef, useReducer, useEffect } from "react";
import { Trash2, Sparkles } from "lucide-react";
import { CardEditorDocument, CardEditorSection, CardEditorHero } from "./CardEditorDocument";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { apiDelete, apiPost, apiPatch, notifyDataChanged, useApi } from "@/lib/client/api";
import { stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { FORESHADOW_STATUS_LABEL, type Foreshadow, type ForeshadowStatus } from "@/lib/types";
import { Textarea, Select, ConfirmDialog, Button, Sheet, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";

type Translate = ReturnType<typeof useT>;
type Choice = { value: string; label: string };
type ChapterRef = { id: string; orderIndex: number; title: string };

type ForeshadowDraft = {
  title: string;
  description: string;
  notes: string;
  status: ForeshadowStatus;
  payoffChapterId: string | null;
  plantedChapterId: string | null;
};

type DraftAction =
  | { kind: "set"; part: Partial<ForeshadowDraft> }
  | { kind: "load"; next: ForeshadowDraft };

function reduceDraft(state: ForeshadowDraft, action: DraftAction): ForeshadowDraft {
  return action.kind === "load" ? action.next : { ...state, ...action.part };
}

function blankDraft(): ForeshadowDraft {
  return { title: "", description: "", notes: "", status: "planted", payoffChapterId: null, plantedChapterId: null };
}

function draftOf(item: Foreshadow): ForeshadowDraft {
  return {
    title: item.title,
    description: item.description,
    notes: item.notes,
    status: item.status,
    payoffChapterId: item.payoffChapterId,
    plantedChapterId: item.plantedChapterId,
  };
}

/** 状态下拉：写作进度枚举 → 本地化标签。 */
function statusChoices(tr: Translate): Choice[] {
  return Object.keys(FORESHADOW_STATUS_LABEL).map((value) => ({
    value,
    label: tr(FORESHADOW_STATUS_LABEL[value as ForeshadowStatus]),
  }));
}

function chapterLabel(chapter: ChapterRef, tr: Translate): string {
  const order = chapter.orderIndex + 1;
  return tr("第 {order} 章 · {title}", { order, title: stripChapterNumber(chapter.title, tr) });
}

/** 章节下拉：第一项留空表示未关联。 */
function chapterChoices(chapters: ChapterRef[], tr: Translate): Choice[] {
  const list: Choice[] = [{ value: "", label: tr("未关联") }];
  for (const chapter of chapters) list.push({ value: chapter.id, label: chapterLabel(chapter, tr) });
  return list;
}

const ACTION_BAR =
  "card-editor-actions flex items-center gap-2 [&_*:focus-visible]:outline-none [&_*:focus-visible]:ring-2 [&_*:focus-visible]:ring-accent/50";

type ForeshadowEditorProps = {
  novelId: string;
  chapters: ChapterRef[];
  foreshadow: Foreshadow | null;
  onDeleted: () => void;
  onSaved: (saved: Foreshadow) => void;
  onClose: () => void;
  open: boolean;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
};

export function ForeshadowEditor(props: ForeshadowEditorProps) {
  const { open, novelId, foreshadow: record, chapters, onClose, onSaved, onDeleted, presentation = "sheet" } = props;
  const tr = useT();
  const { toast } = useToast();
  const creating = record === null;
  const detailApi = useApi<Foreshadow>(open && record ? `/api/foreshadows/${record.id}` : null);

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
  useErrorToast(detailApi.error, "读取伏笔详情失败");

  useEffect(() => {
    if (!open || !record || !remoteStamp || !detailApi.data) return;
    if (detailApi.data.id !== record.id || touched.current) return;
    baseStamp.current = detailApi.data.updatedAt;
    setSavedId(record.id);
    dispatch({ kind: "load", next: draftOf(detailApi.data) });
  }, [remoteStamp, open, record, detailApi.data]);

  const patch = (part: Partial<ForeshadowDraft>) => {
    touched.current = true;
    dispatch({ kind: "set", part });
  };

  const commit = async () => {
    const nextTitle = draft.title.trim();
    if (nextTitle.length === 0) {
      toast({ title: tr("伏笔标题不能为空"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const body = { ...draft, title: nextTitle };
      const reply = savedId
        ? await apiPatch<Foreshadow>(`/api/foreshadows/${savedId}`, { ...body, expectedUpdatedAt: baseStamp.current })
        : await apiPost<Foreshadow>("/api/foreshadows", { novelId, ...body });
      const entity = unwrapEntity(reply);
      notifyDataChanged("foreshadows");
      setSavedId(entity.id);
      onSaved(entity);
      toast({ title: creating ? tr("新伏笔已创建") : tr("伏笔已保存"), description: nextTitle, tone: "success" });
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
      await apiDelete(`/api/foreshadows/${record.id}`);
      setAsking(false);
      notifyDataChanged("foreshadows");
      onDeleted();
      toast({ title: tr("已删除这条伏笔"), description: record.title, tone: "success" });
      onClose();
    } catch (cause) {
      toast({ title: tr("删除失败，请重试"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setRemoving(false);
    }
  };

  const askAssistant = () => {
    const seed = draft.title.trim() || tr("新伏笔");
    referenceCardInAssistant("foreshadow", savedId, seed, { ...draft });
    if (presentation === "float") setFolded(true);
  };

  const chapterText = (id: string | null): string | null => {
    const hit = chapters.find((chapter) => chapter.id === id);
    return hit ? chapterLabel(hit, tr) : null;
  };

  const plantedText = chapterText(draft.plantedChapterId);
  const payoffText = chapterText(draft.payoffChapterId);
  const subtitle = [
    tr(FORESHADOW_STATUS_LABEL[draft.status]),
    plantedText ? tr("埋于{ref}", { ref: plantedText }) : tr("未关联埋设章"),
  ].join(" · ");
  const heading = creating ? tr(presentation === "float" ? "新伏笔" : "新建伏笔") : tr("编辑伏笔");

  const body = (
    <>
      <CardEditorDocument key={`${savedId ?? "fresh"}@${open ? 1 : 0}`}>
        <CardEditorHero
          kind="伏笔"
          value={draft.title}
          onChange={(title) => patch({ title })}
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

        <CardEditorSection title="基本信息" hint={tr("一句话让读者记住它；状态决定统计口径。")}>
          <Select
            value={draft.status}
            options={statusChoices(tr)}
            onChange={(event) => patch({ status: event.target.value as ForeshadowStatus })}
            label={tr("状态")}
          />
        </CardEditorSection>

        <CardEditorSection title="说明" hint={tr("埋点、记忆点与回收方式。")}>
          <Textarea
            rows={4}
            placeholder={tr("写清埋点与回收方式。")}
            hint={tr("把埋点与回收写清，续写时才不会提前泄底。")}
            value={draft.description}
            onChange={(event) => patch({ description: event.target.value })}
          />
        </CardEditorSection>

        <CardEditorSection title="章节" hint={tr("标出埋设与回收章节，档案与大纲会据此对齐。")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              value={draft.plantedChapterId ?? ""}
              options={chapterChoices(chapters, tr)}
              onChange={(event) => patch({ plantedChapterId: event.target.value || null })}
              label={tr("埋设章节")}
            />
            <Select
              value={draft.payoffChapterId ?? ""}
              options={chapterChoices(chapters, tr)}
              onChange={(event) => patch({ payoffChapterId: event.target.value || null })}
              hint={payoffText ? tr("计划回收：{ref}", { ref: payoffText }) : tr("还没想好可以留空。")}
              label={tr("回收章节")}
            />
          </div>
        </CardEditorSection>

        <CardEditorSection title="备注" hint={tr("补充线索与提醒，供助手参考。")}>
          <Textarea
            rows={3}
            placeholder={tr("写作提醒（可选）。")}
            value={draft.notes}
            onChange={(event) => patch({ notes: event.target.value })}
          />
        </CardEditorSection>

        {detailApi.loading && <p className="text-[11px] text-ink-4">{tr("正在同步伏笔详情…")}</p>}
      </CardEditorDocument>

      {record ? (
        <ConfirmDialog
          danger
          open={asking}
          loading={removing}
          confirmText={tr("删除")}
          description={tr("「{title}」的伏笔登记会被删除，且无法恢复。", { title: record.title })}
          title={tr("删除这条伏笔？")}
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
          {savedId ? tr("保存") : tr("创建伏笔")}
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
  return <Sheet title={heading} width={640} footer={footer} onClose={onClose} open={open}>{body}</Sheet>;
}
