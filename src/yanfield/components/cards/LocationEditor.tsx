"use client";

/**
 * 地点卡。
 * 编辑：GET/PATCH /api/locations/[id]；新建：POST /api/locations；删除：DELETE /api/locations/[id]
 * 写的是「人站在这里时怎样」，规则、势力、历史仍放世界观。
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
import { LOCATION_KIND_LABEL, WORLD_IMPORTANCE_LABEL, type Location, type LocationKind, type WorldImportance } from "@/lib/types";
import { useT } from "@/lib/i18n";

interface LocationDraft {
  name: string; aliases: string[]; kind: LocationKind; importance: WorldImportance; parentId: string | null;
  summary: string; sensory: string; layout: string; occupants: string; rules: string; storyRole: string;
  currentState: string; tags: string[]; aiVisible: boolean; revealAtChapter: number | null; pinned: boolean;
}
const freshPlace = (): LocationDraft => ({
  name: "", aliases: [], kind: "other", importance: "medium", parentId: null, summary: "", sensory: "", layout: "",
  occupants: "", rules: "", storyRole: "", currentState: "", tags: [], aiVisible: true, revealAtChapter: null, pinned: false,
});
const copyPlace = (place: Location): LocationDraft => ({
  name: place.name, aliases: [...place.aliases], kind: place.kind, importance: place.importance ?? "medium", parentId: place.parentId,
  summary: place.summary, sensory: place.sensory, layout: place.layout, occupants: place.occupants, rules: place.rules,
  storyRole: place.storyRole, currentState: place.currentState, tags: [...place.tags], aiVisible: place.aiVisible,
  revealAtChapter: place.revealAtChapter, pinned: place.pinned,
});

const FOOT = "card-editor-actions flex items-center gap-2 [&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60";
const AI_LINK = "font-semibold text-[#315b80] hover:bg-[#315b80]/[0.07] hover:text-[#20496e] dark:text-[#9dc4e7] dark:hover:bg-[#9dc4e7]/10 dark:hover:text-[#c1dbee]";

// 上级下拉按层级缩进，并挡掉自己和自己的后代，避免在界面上就能选出环
function treeRows(places: Location[]): Array<{ item: Location; depth: number }> {
  const byParent = new Map<string | null, Location[]>();
  for (const place of places) byParent.set(place.parentId ?? null, [...(byParent.get(place.parentId ?? null) ?? []), place]);
  const rows: Array<{ item: Location; depth: number }> = [];
  const seen = new Set<string>();
  const dive = (parentId: string | null, depth: number) => {
    for (const child of byParent.get(parentId) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id); rows.push({ item: child, depth }); dive(child.id, depth + 1);
    }
  };
  dive(null, 0);
  for (const place of places) if (!seen.has(place.id)) rows.push({ item: place, depth: 0 });
  return rows;
}

function descendantBlock(places: Location[], placeId?: string): Set<string> {
  const blocked = new Set<string>();
  if (!placeId) return blocked;
  blocked.add(placeId);
  for (let changed = true; changed;) {
    changed = false;
    for (const place of places) {
      if (blocked.has(place.id) || !place.parentId || !blocked.has(place.parentId)) continue;
      blocked.add(place.id); changed = true;
    }
  }
  return blocked;
}

export function LocationEditor({
  open, novelId, place, places, chapters, onClose, onSaved, onDeleted, presentation = "sheet",
}: {
  open: boolean; novelId: string; place: Location | null; places: Location[];
  chapters: { id: string; orderIndex: number; title: string }[];
  onClose: () => void; onSaved: (saved: Location) => void; onDeleted: () => void;
  presentation?: "sheet" | "float";
}) {
  const tr = useT(); const { toast } = useToast();
  const isEdit = Boolean(place);
  const detailApi = useApi<Location>(open && place ? `/api/locations/${place.id}` : null);
  const [values, setValues] = React.useState<LocationDraft>(() => (place ? copyPlace(place) : freshPlace()));
  const [busy, setBusy] = React.useState(false); const dirtyRef = React.useRef(false); const stampRef = React.useRef(place?.updatedAt);
  const [removing, setRemoving] = React.useState(false); const [askDelete, setAskDelete] = React.useState(false);
  const [folded, setFolded] = React.useState(false); const [recordId, setRecordId] = React.useState<string | null>(place?.id ?? null);
  const mountKey = open ? (place?.id ?? "new") : "closed";
  const [lastMount, setLastMount] = React.useState(mountKey);
  if (lastMount !== mountKey) {
    setLastMount(mountKey); dirtyRef.current = false; stampRef.current = place?.updatedAt;
    if (open) { setRecordId(place?.id ?? null); setValues(place ? copyPlace(place) : freshPlace()); setFolded(false); }
  }
  const loadedStamp = detailApi.data && place && detailApi.data.id === place.id ? detailApi.data.updatedAt : "";
  useErrorToast(detailApi.error, "地点详情加载失败");
  React.useEffect(() => {
    if (!open || !loadedStamp || !place || !detailApi.data || detailApi.data.id !== place.id) return;
    if (dirtyRef.current) return;
    stampRef.current = detailApi.data.updatedAt; setRecordId(place.id); setValues(copyPlace(detailApi.data));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedStamp]);

  const setField = <K extends keyof LocationDraft>(key: K, value: LocationDraft[K]) => { dirtyRef.current = true; setValues((prev) => ({ ...prev, [key]: value })); };

  const persist = async () => {
    const name = values.name.trim();
    if (!name) { toast({ title: tr("请先填写地点名称"), tone: "error" }); return; }
    setBusy(true);
    try {
      const payload = { ...values, name };
      const saved = recordId ? await apiPatch<Location>(`/api/locations/${recordId}`, { ...payload, expectedUpdatedAt: stampRef.current }) : await apiPost<Location>("/api/locations", { novelId, ...payload });
      const entity = unwrapEntity(saved);
      setRecordId(entity.id); onSaved(entity); notifyDataChanged("location");
      toast({ title: isEdit ? tr("地点已保存") : tr("已新建地点"), description: name, tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("保存地点失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setBusy(false); }
  };

  const erase = async () => {
    if (!place) return;
    setRemoving(true);
    try {
      await apiDelete(`/api/locations/${place.id}`);
      setAskDelete(false); onDeleted(); notifyDataChanged("location");
      toast({ title: tr("地点已删除"), description: place.name, tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("删除地点失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setRemoving(false); }
  };

  const rows = React.useMemo(() => treeRows(places), [places]);
  const blocked = React.useMemo(() => descendantBlock(places, place?.id), [places, place?.id]);
  const parentChoices = [{ value: "", label: tr("无（顶层地点）") }, ...rows.filter(({ item }) => !blocked.has(item.id)).map(({ item, depth }) => ({ value: item.id, label: `${"— ".repeat(depth)}${item.name || tr("未命名地点")}` }))];
  const parentName = places.find((item) => item.id === values.parentId)?.name;
  const chapterChoices = [{ value: "", label: tr("不标注（AI 始终可见）") }, ...chapters.map((chapter) => ({ value: String(chapter.orderIndex + 1), label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }) }))];
  const sub = [tr(LOCATION_KIND_LABEL[values.kind]), parentName ? tr("属于「{title}」", { title: parentName }) : tr("顶层地点")].filter(Boolean).join(" · ");
  const launchAssistant = () => { referenceCardInAssistant("location", recordId, values.name.trim() || tr("新地点"), { ...values }); if (presentation === "float") setFolded(true); };

  const textField = (label: string, field: string, key: "summary" | "sensory" | "layout" | "occupants" | "rules" | "storyRole" | "currentState", lines: number, placeholder: string) => (
    <AiTextField ai={false} label={label} field={field} feature="world-card" novelId={novelId} value={values[key]} onChange={(value) => setField(key, value)} rows={lines} placeholder={placeholder} />
  );

  const actionBar = (
    <div className={FOOT}>
      {isEdit ? <Button variant="ghost" className="text-ink-4 hover:text-danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => setAskDelete(true)}>{tr("删除")}</Button> : null}
      <div className="ml-auto flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>{tr("取消")}</Button>
        <Button variant="primary" className="min-w-20 bg-accent text-accent-ink hover:bg-accent-hover" size="sm" loading={busy} onClick={persist}>{isEdit ? tr("保存") : tr("创建地点")}</Button>
      </div>
    </div>
  );

  const panel = (
    <>
      <CardEditorDocument key={`${open}:${recordId ?? "new"}`}>
        <CardEditorHero kind="地点" value={values.name} onChange={(value) => setField("name", value)} subtitle={sub} actions={<Button variant="ghost" size="sm" className={AI_LINK} icon={<Sparkles className="size-3.5" />} onClick={launchAssistant}>{tr("AI 助手")}</Button>} />
        <ModelKeyHint />
        <CardEditorSection title="这是哪里" hint={tr("先定层级和归属。大洲、国家、城市、屋子、路都可以。重要的地点会优先进入 AI 上下文。")}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Select label={tr("地点层级")} value={values.kind} onChange={(event) => setField("kind", event.target.value as LocationKind)} options={Object.entries(LOCATION_KIND_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />
            <Select label={tr("重要程度")} value={values.importance} onChange={(event) => setField("importance", event.target.value as WorldImportance)} options={Object.entries(WORLD_IMPORTANCE_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />
            <Select label={tr("上级地点")} value={values.parentId ?? ""} onChange={(event) => setField("parentId", event.target.value || null)} options={parentChoices} />
          </div>
        </CardEditorSection>
        <CardEditorSection title="别称" hint={tr("旧名、俗称、角色嘴里的叫法。搜索和 AI 对上这些名字时会认成同一个地方。")}>
          <TagsInput label="别称" value={values.aliases} onChange={(aliases) => setField("aliases", aliases)} placeholder={tr("如：旧码头、南栈")} />
        </CardEditorSection>
        <CardEditorSection title="一眼印象" hint={tr("一两句，让人进门就看见。AI 压缩上下文时优先留这一句。这是地方本身，不是眼下被毁没被毁。")}>
          {textField("印象", "地点印象", "summary", 2, tr("潮退之后露出的一排石阶，第三级总是湿的。"))}
        </CardEditorSection>
        <CardEditorSection title="人在这里" hint={tr("光、声音、气味、冷热、脚下。写到这个地方时靠这些，不靠形容词堆砌。")}>
          {textField("感官", "地点感官", "sensory", 3, tr("咸风、木板响、灯是黄的、手心潮。"))}
        </CardEditorSection>
        <CardEditorSection title="怎么走" hint={tr("入口、分区、哪条路通到哪、哪里能躲。")}>
          {textField("空间", "地点空间", "layout", 3, tr("正门对街，后院有一口井，井边的门夜里锁着。"))}
        </CardEditorSection>
        <CardEditorSection title="谁在这里" hint={tr("平时谁在、谁说了算。没有角色卡也可以先写名字。")}>
          {textField("常驻", "地点常驻", "occupants", 2, tr("账房陆知白常年守在石阶上。掌柜只在午后来。"))}
        </CardEditorSection>
        <CardEditorSection title="规矩与危险" hint={tr("进得去吗，什么不能做，哪里会出事。")}>
          {textField("此地规矩", "地点规矩", "rules", 3, tr("未登记的信不能带过跳板。夜里不点第二盏灯。"))}
        </CardEditorSection>
        <CardEditorSection title="在故事里" hint={tr("这个地方通常用来发生什么：交易、分手、逃亡、揭开秘密。")}>
          {textField("叙事作用", "地点叙事", "storyRole", 2, tr("信在这里交接。异常的那封也是在这里被看见的。"))}
        </CardEditorSection>
        <CardEditorSection title="此刻" hint={tr("现在的样子：完好、被毁、被占、封了、换了季。和一眼印象分开记。")}>
          {textField("当前状态", "地点现状", "currentState", 2, tr("跳板还在。第三级石阶上多了一只纸船。"))}
        </CardEditorSection>
        <CardEditorSection title="标签" hint={tr("用于筛选与速查，不进入正文。")}>
          <TagsInput label="标签" value={values.tags} onChange={(tags) => setField("tags", tags)} placeholder={tr("如：渡口、夜间、禁地")} />
        </CardEditorSection>
        <CardEditorSection title="AI 可见性与揭示章节" hint={tr("AI 默认只收到当前章节已揭示的可见资料；作者本轮明确 @ 引用时可例外提供。")}>
          <Switch checked={values.aiVisible} onChange={(checked) => setField("aiVisible", checked)} label={tr("对 AI 可见")} hint={tr("关闭后，任何 AI 上下文都不会包含这条地点。")} />
          <Select label={tr("揭示章节")} value={values.revealAtChapter === null ? "" : String(values.revealAtChapter)} onChange={(event) => setField("revealAtChapter", event.target.value === "" ? null : Number(event.target.value))} options={chapterChoices} hint={tr("留空 = 不按章节隐藏；填章节号后，当前章节到达该章前 AI 不会收到这条地点。无当前章节时默认隐藏，除非作者明确 @ 引用。")} />
          <Switch checked={values.pinned} onChange={(checked) => setField("pinned", checked)} label={tr("置顶")} hint={tr("置顶地点排在设定列表最前。")} />
        </CardEditorSection>
        {detailApi.loading ? <p className="text-[11px] text-ink-3">{tr("正在获取地点最新详情…")}</p> : null}
      </CardEditorDocument>
      <ConfirmDialog open={askDelete} title={tr("删除这条地点？")} description={tr("「{title}」会被删除。挂在它下面的地点会变成顶层，不会一起删掉。", { title: place?.name ?? "" })} confirmText={tr("删除")} danger loading={removing} onConfirm={() => void erase()} onClose={() => setAskDelete(false)} />
    </>
  );

  if (presentation === "float") {
    return <FloatWindow open={open} title={isEdit ? tr("编辑地点") : tr("新地点")} minimized={folded} onMinimizedChange={setFolded} onClose={onClose} className="card-editor-window" footer={actionBar}>{panel}</FloatWindow>;
  }
  return <Sheet open={open} onClose={onClose} title={isEdit ? tr("编辑地点") : tr("新建地点")} width={700} footer={actionBar}>{panel}</Sheet>;
}
