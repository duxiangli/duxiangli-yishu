"use client";

/**
 * 世界观设定编辑 Sheet
 * 编辑：GET/PATCH /api/world/[id]；新建：POST /api/world；删除：DELETE /api/world/[id]
 * AI 助手：引用当前资料进入写作台 Agent，弹窗不直接生成或保存。
 */
import * as React from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Select, Sheet, Switch, useToast } from "@/components/ui/kit";
import { CardEditorDocument, CardEditorHero, CardEditorSection } from "./CardEditorDocument";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { AiTextField, TagsInput, stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { WORLD_CATEGORY_LABEL, WORLD_IMPORTANCE_LABEL, type WorldCategory, type WorldImportance, type WorldSetting } from "@/lib/types";
import { useT } from "@/lib/i18n";

interface WorldDraft {
  title: string; category: WorldCategory; importance: WorldImportance; parentId: string | null; summary: string; content: string;
  tags: string[]; aiVisible: boolean; revealAtChapter: number | null; pinned: boolean;
}
const freshWorld = (parentId: string | null, category: WorldCategory = "rule"): WorldDraft => ({
  title: "", category, importance: "medium", parentId, summary: "", content: "", tags: [], aiVisible: true, revealAtChapter: null, pinned: false,
});
const copyWorld = (setting: WorldSetting): WorldDraft => ({
  title: setting.title, category: setting.category, importance: setting.importance ?? "medium", parentId: setting.parentId,
  summary: setting.summary, content: setting.content, tags: [...setting.tags], aiVisible: setting.aiVisible,
  revealAtChapter: setting.revealAtChapter, pinned: setting.pinned,
});

const BAR = "card-editor-actions flex items-center gap-2 [&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60";
const GLOW = "font-semibold text-[#315b80] hover:bg-[#315b80]/[0.07] hover:text-[#20496e] dark:text-[#9dc4e7] dark:hover:bg-[#9dc4e7]/10 dark:hover:text-[#c1dbee]";

export function WorldEditor({
  open, novelId, setting, settings, chapters, onClose, onSaved, onDeleted, presentation = "sheet", defaultCategory = "rule",
}: {
  open: boolean; novelId: string; setting: WorldSetting | null; settings: WorldSetting[];
  chapters: { id: string; orderIndex: number; title: string }[];
  onClose: () => void; onSaved: (saved: WorldSetting) => void; onDeleted: () => void;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
  /** Category preset for new settings, e.g. creating from the item group. */
  defaultCategory?: WorldCategory;
}) {
  const tr = useT(); const { toast } = useToast();
  const isEdit = Boolean(setting);
  const detailApi = useApi<WorldSetting>(open && setting ? `/api/world/${setting.id}` : null);
  const [values, setValues] = React.useState<WorldDraft>(() => (setting ? copyWorld(setting) : freshWorld(null, defaultCategory)));
  const [busy, setBusy] = React.useState(false); const dirtyRef = React.useRef(false); const stampRef = React.useRef(setting?.updatedAt);
  const [removing, setRemoving] = React.useState(false); const [askDelete, setAskDelete] = React.useState(false);
  const [folded, setFolded] = React.useState(false); const [recordId, setRecordId] = React.useState<string | null>(setting?.id ?? null);
  const mountKey = open ? (setting?.id ?? "new") : "closed";
  const [lastMount, setLastMount] = React.useState(mountKey);
  if (lastMount !== mountKey) {
    setLastMount(mountKey); dirtyRef.current = false; stampRef.current = setting?.updatedAt;
    if (open) { setRecordId(setting?.id ?? null); setValues(setting ? copyWorld(setting) : freshWorld(null, defaultCategory)); setFolded(false); }
  }
  const loadedStamp = detailApi.data && setting && detailApi.data.id === setting.id ? detailApi.data.updatedAt : "";
  useErrorToast(detailApi.error, "设定详情加载失败");
  React.useEffect(() => {
    if (!open || !loadedStamp || !setting || !detailApi.data || detailApi.data.id !== setting.id) return;
    if (dirtyRef.current) return;
    stampRef.current = detailApi.data.updatedAt; setRecordId(setting.id); setValues(copyWorld(detailApi.data));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedStamp]);

  const setField = <K extends keyof WorldDraft>(key: K, value: WorldDraft[K]) => { dirtyRef.current = true; setValues((prev) => ({ ...prev, [key]: value })); };

  const persist = async () => {
    const title = values.title.trim();
    if (!title) { toast({ title: tr("请先填写设定标题"), tone: "error" }); return; }
    setBusy(true);
    try {
      const payload = { ...values, title };
      const saved = recordId ? await apiPatch<WorldSetting>(`/api/world/${recordId}`, { ...payload, expectedUpdatedAt: stampRef.current }) : await apiPost<WorldSetting>("/api/world", { novelId, ...payload });
      const entity = unwrapEntity(saved);
      setRecordId(entity.id); onSaved(entity); notifyDataChanged("world");
      toast({ title: isEdit ? tr("设定已保存") : tr("已新建设定"), description: title, tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("保存设定失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setBusy(false); }
  };

  const erase = async () => {
    if (!setting) return;
    setRemoving(true);
    try {
      await apiDelete(`/api/world/${setting.id}`);
      setAskDelete(false); onDeleted(); notifyDataChanged("world");
      toast({ title: tr("设定已删除"), description: setting.title, tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("删除设定失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setRemoving(false); }
  };

  const parentChoices = [{ value: "", label: tr("无（顶层设定）") }, ...settings.filter((item) => item.id !== setting?.id).map((item) => ({ value: item.id, label: item.title || tr("未命名设定") }))];
  const parentTitle = settings.find((item) => item.id === values.parentId)?.title;
  const sub = [tr(WORLD_CATEGORY_LABEL[values.category]), parentTitle ? tr("属于「{title}」", { title: parentTitle }) : tr("顶层设定")].filter(Boolean).join(" · ");
  const chapterChoices = [{ value: "", label: tr("不标注（AI 始终可见）") }, ...chapters.map((chapter) => ({ value: String(chapter.orderIndex + 1), label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }) }))];
  const launchAssistant = () => { referenceCardInAssistant("world", recordId, values.title.trim() || tr("新设定"), { ...values }); if (presentation === "float") setFolded(true); };

  const actionBar = (
    <div className={BAR}>
      {isEdit ? <Button variant="ghost" className="text-ink-4 hover:text-danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => setAskDelete(true)}>{tr("删除")}</Button> : null}
      <div className="ml-auto flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>{tr("取消")}</Button>
        <Button variant="primary" className="min-w-20 bg-accent text-accent-ink hover:bg-accent-hover" size="sm" loading={busy} onClick={persist}>{isEdit ? tr("保存") : tr("创建设定")}</Button>
      </div>
    </div>
  );

  const panel = (
    <>
      <CardEditorDocument key={`${open}:${recordId ?? "new"}`}>
        <CardEditorHero kind="设定" value={values.title} onChange={(value) => setField("title", value)} subtitle={sub} actions={<Button variant="ghost" size="sm" className={GLOW} icon={<Sparkles className="size-3.5" />} onClick={launchAssistant}>{tr("AI 助手")}</Button>} />
        <ModelKeyHint />
        <CardEditorSection title="基本信息" hint={tr("先给这条设定一个能搜到的名字与归属，AI 会按分类理解它的约束力；重要程度高的设定会优先进入 AI 上下文。")}>
          <div className="grid grid-cols-2 gap-4 @min-[440px]:grid-cols-3">
            <Select label={tr("分类")} value={values.category} onChange={(event) => setField("category", event.target.value as WorldCategory)} options={Object.entries(WORLD_CATEGORY_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />
            <Select label={tr("重要程度")} value={values.importance} onChange={(event) => setField("importance", event.target.value as WorldImportance)} options={Object.entries(WORLD_IMPORTANCE_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />
            <div className="col-span-2 @min-[440px]:col-span-1">
              <Select label={tr("归属")} value={values.parentId ?? ""} onChange={(event) => setField("parentId", event.target.value || null)} options={parentChoices} />
            </div>
          </div>
        </CardEditorSection>
        <CardEditorSection title="摘要" hint={tr("一两句话说清核心，AI 在压缩上下文时会优先保留这一段。")}>
          <AiTextField ai={false} label="摘要" field="设定摘要" feature="world-card" novelId={novelId} value={values.summary} onChange={(value) => setField("summary", value)} rows={2} placeholder="一两句话说清这条设定的核心。" />
        </CardEditorSection>
        <CardEditorSection title="正文" hint={tr("规则、限制、代价、已发生的事件——越具体，AI 写得越稳。")}>
          <AiTextField ai={false} label="正文" field="设定正文" feature="world-card" novelId={novelId} value={values.content} onChange={(value) => setField("content", value)} rows={8} placeholder="规则、限制、代价、已发生的事件…越具体，AI 写得越稳。" />
        </CardEditorSection>
        <CardEditorSection title="标签" hint={tr("用于筛选与速查，不进入正文。")}>
          <TagsInput label="标签" value={values.tags} onChange={(tags) => setField("tags", tags)} placeholder={tr("如：规则、势力、代价")} />
        </CardEditorSection>
        <CardEditorSection title="AI 可见性与揭示章节" hint={tr("AI 默认只收到当前章节已揭示的可见资料；作者本轮明确 @ 引用时可例外提供。")}>
          <Switch checked={values.aiVisible} onChange={(checked) => setField("aiVisible", checked)} label={tr("对 AI 可见")} hint={tr("关闭后，任何 AI 上下文都不会包含这条设定。")} />
          <Select label={tr("揭示章节")} value={values.revealAtChapter === null ? "" : String(values.revealAtChapter)} onChange={(event) => setField("revealAtChapter", event.target.value === "" ? null : Number(event.target.value))} options={chapterChoices} hint={tr("留空 = 不按章节隐藏；填章节号后，当前章节到达该章前 AI 不会收到这条设定。无当前章节时默认隐藏，除非作者明确 @ 引用。")} />
          <Switch checked={values.pinned} onChange={(checked) => setField("pinned", checked)} label={tr("置顶")} hint={tr("置顶设定排在列表最前。")} />
        </CardEditorSection>
        {detailApi.loading ? <p className="text-[11px] text-ink-3">{tr("正在获取设定最新详情…")}</p> : null}
      </CardEditorDocument>
      <ConfirmDialog open={askDelete} title={tr("删除这条设定？")} description={tr("「{title}」会被删除，其子设定不会自动迁移。此操作不可撤销。", { title: setting?.title ?? "" })} confirmText={tr("删除")} danger loading={removing} onConfirm={() => void erase()} onClose={() => setAskDelete(false)} />
    </>
  );

  if (presentation === "float") {
    return <FloatWindow open={open} title={isEdit ? tr("编辑设定") : tr("新设定")} minimized={folded} onMinimizedChange={setFolded} onClose={onClose} className="card-editor-window" footer={actionBar}>{panel}</FloatWindow>;
  }
  return <Sheet open={open} onClose={onClose} title={isEdit ? tr("编辑设定") : tr("新建设定")} width={700} footer={actionBar}>{panel}</Sheet>;
}
