"use client";

/**
 * 伏笔编辑 Sheet
 * 编辑：GET/PATCH /api/foreshadows/[id]；新建：POST /api/foreshadows；删除：DELETE /api/foreshadows/[id]
 */
import * as React from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Select, Sheet, Textarea, useToast } from "@/components/ui/kit";
import { CardEditorDocument, CardEditorHero, CardEditorSection } from "./CardEditorDocument";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { FORESHADOW_STATUS_LABEL, type Foreshadow, type ForeshadowStatus } from "@/lib/types";
import { stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";

interface ForeshadowDraft { title: string; description: string; plantedChapterId: string | null; payoffChapterId: string | null; status: ForeshadowStatus; notes: string; }
const freshForeshadow = (): ForeshadowDraft => ({ title: "", description: "", plantedChapterId: null, payoffChapterId: null, status: "planted", notes: "" });
const copyForeshadow = (item: Foreshadow): ForeshadowDraft => ({ title: item.title, description: item.description, plantedChapterId: item.plantedChapterId, payoffChapterId: item.payoffChapterId, status: item.status, notes: item.notes });

const ACTIONS = "card-editor-actions flex items-center gap-2 [&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60";
const SPARK = "font-semibold text-[#315b80] hover:bg-[#315b80]/[0.07] hover:text-[#20496e] dark:text-[#9dc4e7] dark:hover:bg-[#9dc4e7]/10 dark:hover:text-[#c1dbee]";

export function ForeshadowEditor({ open, novelId, foreshadow, chapters, onClose, onSaved, onDeleted, presentation = "sheet" }: {
  open: boolean; novelId: string; foreshadow: Foreshadow | null;
  chapters: { id: string; orderIndex: number; title: string }[];
  onClose: () => void; onSaved: (saved: Foreshadow) => void; onDeleted: () => void;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
}) {
  const tr = useT(); const { toast } = useToast();
  const isEdit = Boolean(foreshadow);
  const detailApi = useApi<Foreshadow>(open && foreshadow ? `/api/foreshadows/${foreshadow.id}` : null);
  const [values, setValues] = React.useState<ForeshadowDraft>(() => (foreshadow ? copyForeshadow(foreshadow) : freshForeshadow()));
  const [busy, setBusy] = React.useState(false); const dirtyRef = React.useRef(false); const stampRef = React.useRef(foreshadow?.updatedAt);
  const [removing, setRemoving] = React.useState(false); const [askDelete, setAskDelete] = React.useState(false);
  const [recordId, setRecordId] = React.useState<string | null>(foreshadow?.id ?? null); const [folded, setFolded] = React.useState(false);
  const mountKey = open ? (foreshadow?.id ?? "new") : "closed"; const [lastMount, setLastMount] = React.useState(mountKey);
  if (lastMount !== mountKey) { setLastMount(mountKey); dirtyRef.current = false; if (open) setFolded(false); }
  const initKey = `${open ? 1 : 0}:${foreshadow?.id ?? "new"}:${detailApi.data?.updatedAt ?? foreshadow?.updatedAt ?? ""}`;
  const seenKey = React.useRef("");
  useErrorToast(detailApi.error, "伏笔详情加载失败");
  const source = foreshadow ? (detailApi.data && detailApi.data.id === foreshadow.id ? detailApi.data : foreshadow) : null;
  React.useEffect(() => {
    if (seenKey.current === initKey) return;
    seenKey.current = initKey;
    if (!open || dirtyRef.current) return;
    stampRef.current = source?.updatedAt; setRecordId(source?.id ?? null); setValues(source ? copyForeshadow(source) : freshForeshadow());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initKey, open]);

  const setField = <K extends keyof ForeshadowDraft>(key: K, value: ForeshadowDraft[K]) => { dirtyRef.current = true; setValues((prev) => ({ ...prev, [key]: value })); };
  const chapterLabel = (id: string | null): string | null => {
    const chapter = chapters.find((item) => item.id === id);
    return chapter ? tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }) : null;
  };
  const chapterChoices = [{ value: "", label: tr("未关联") }, ...chapters.map((chapter) => ({ value: chapter.id, label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }) }))];

  const persist = async () => {
    const title = values.title.trim();
    if (!title) { toast({ title: tr("请先填写伏笔标题"), tone: "error" }); return; }
    setBusy(true);
    try {
      const payload = { ...values, title };
      const saved = recordId ? await apiPatch<Foreshadow>(`/api/foreshadows/${recordId}`, { ...payload, expectedUpdatedAt: stampRef.current }) : await apiPost<Foreshadow>("/api/foreshadows", { novelId, ...payload });
      const entity = unwrapEntity(saved);
      setRecordId(entity.id); onSaved(entity); notifyDataChanged("foreshadows");
      toast({ title: isEdit ? tr("伏笔已保存") : tr("已新建伏笔"), description: title, tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("保存伏笔失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setBusy(false); }
  };

  const erase = async () => {
    if (!foreshadow) return;
    setRemoving(true);
    try {
      await apiDelete(`/api/foreshadows/${foreshadow.id}`);
      setAskDelete(false); onDeleted(); notifyDataChanged("foreshadows");
      toast({ title: tr("伏笔已删除"), description: foreshadow.title, tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("删除伏笔失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setRemoving(false); }
  };

  const launchAssistant = () => { referenceCardInAssistant("foreshadow", recordId, values.title.trim() || tr("新伏笔"), { ...values }); if (presentation === "float") setFolded(true); };
  const plantedTitle = chapterLabel(values.plantedChapterId);
  const payoffTitle = chapterLabel(values.payoffChapterId);
  const sub = [tr(FORESHADOW_STATUS_LABEL[values.status]), plantedTitle ? tr("埋于{ref}", { ref: plantedTitle }) : tr("未关联埋设章")].filter(Boolean).join(" · ");

  const actionBar = (
    <div className={ACTIONS}>
      {isEdit ? <Button variant="ghost" className="text-ink-4 hover:text-danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => setAskDelete(true)}>{tr("删除")}</Button> : null}
      <div className="ml-auto flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>{tr("取消")}</Button>
        <Button variant="primary" className="min-w-20 bg-accent text-accent-ink hover:bg-accent-hover" size="sm" loading={busy} onClick={persist}>{recordId ? tr("保存") : tr("创建伏笔")}</Button>
      </div>
    </div>
  );

  const panel = (
    <>
      <CardEditorDocument key={`${open}:${recordId ?? "new"}`}>
        <CardEditorHero kind="伏笔" value={values.title} onChange={(value) => setField("title", value)} subtitle={sub} actions={<Button variant="ghost" size="sm" className={SPARK} icon={<Sparkles className="size-3.5" />} onClick={launchAssistant}>{tr("AI 助手")}</Button>} />
        <ModelKeyHint />
        <CardEditorSection title="基本信息" hint={tr("一句话让读者记住它，状态决定统计里算不算「未收」。")}>
          <div className="grid gap-3">
            <Select label={tr("状态")} value={values.status} onChange={(event) => setField("status", event.target.value as ForeshadowStatus)} options={Object.entries(FORESHADOW_STATUS_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />
          </div>
        </CardEditorSection>
        <CardEditorSection title="说明" hint={tr("埋了什么、读者该记住什么、将来怎么回收。")}>
          <Textarea label="" rows={4} value={values.description} placeholder={tr("埋了什么、读者该记住什么、将来怎么回收。")} onChange={(event) => setField("description", event.target.value)} hint={tr("写清「埋什么、怎么收」，AI 续写时才不会提前泄底。")} />
        </CardEditorSection>
        <CardEditorSection title="章节" hint={tr("标出埋设与回收的章节，故事档案与大纲会按这里对齐。")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select label={tr("埋设章节")} value={values.plantedChapterId ?? ""} onChange={(event) => setField("plantedChapterId", event.target.value || null)} options={chapterChoices} />
            <Select label={tr("回收章节")} value={values.payoffChapterId ?? ""} onChange={(event) => setField("payoffChapterId", event.target.value || null)} options={chapterChoices} hint={payoffTitle ? tr("计划回收：{ref}", { ref: payoffTitle }) : tr("还没想好可以留空。")} />
          </div>
        </CardEditorSection>
        <CardEditorSection title="备注" hint={tr("补充线索、回收计划和写作提醒，可供助手参考。")}>
          <Textarea label="" rows={3} value={values.notes} placeholder={tr("写作提醒、注意事项（可选）。")} onChange={(event) => setField("notes", event.target.value)} />
        </CardEditorSection>
        {detailApi.loading ? <p className="text-[11px] text-ink-3">{tr("正在获取伏笔最新详情…")}</p> : null}
      </CardEditorDocument>
      <ConfirmDialog open={askDelete} title={tr("删除这条伏笔？")} description={tr("「{title}」的登记会被删除。此操作不可撤销。", { title: foreshadow?.title ?? "" })} confirmText={tr("删除")} danger loading={removing} onConfirm={() => void erase()} onClose={() => setAskDelete(false)} />
    </>
  );

  if (presentation === "float") {
    return <FloatWindow open={open} title={isEdit ? tr("编辑伏笔") : tr("新伏笔")} minimized={folded} onMinimizedChange={setFolded} onClose={onClose} className="card-editor-window" footer={actionBar}>{panel}</FloatWindow>;
  }
  return <Sheet open={open} onClose={onClose} title={isEdit ? tr("编辑伏笔") : tr("新建伏笔")} width={640} footer={actionBar}>{panel}</Sheet>;
}
