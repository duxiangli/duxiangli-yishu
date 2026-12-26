"use client";

/**
 * 地点卡编辑：默认 Sheet 形态，写作台里换成可拖动的 FloatWindow。
 * 读写：GET/PATCH /api/locations/[id]，新建 POST /api/locations，删除 DELETE /api/locations/[id]。
 * 点内只写「人站在这里怎样」；规则、势力与历史仍归世界观。
 */
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { LOCATION_KIND_LABEL, WORLD_IMPORTANCE_LABEL, type Location, type LocationKind, type WorldImportance } from "@/lib/types";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { AiTextField, TagsInput, stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { CardEditorDocument, CardEditorHero, CardEditorSection } from "./CardEditorDocument";
import { Select, ConfirmDialog, Button, Sheet, Switch, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";

type Translate = ReturnType<typeof useT>;
type Choice = { value: string; label: string };
type PlaceRef = { id: string; orderIndex: number; title: string };
type TextKey = "summary" | "sensory" | "layout" | "occupants" | "rules" | "storyRole" | "currentState";

type LocationDraft = {
  kind: LocationKind;
  importance: WorldImportance;
  parentId: string | null;
  name: string;
  aliases: string[];
  summary: string;
  layout: string;
  sensory: string;
  occupants: string;
  currentState: string;
  rules: string;
  storyRole: string;
  tags: string[];
  aiVisible: boolean;
  revealAtChapter: number | null;
  pinned: boolean;
};

type DraftAction =
  | { kind: "set"; part: Partial<LocationDraft> }
  | { kind: "load"; next: LocationDraft };

function reduceDraft(state: LocationDraft, action: DraftAction): LocationDraft {
  return action.kind === "load" ? action.next : { ...state, ...action.part };
}

function blankDraft(): LocationDraft {
  return {
    kind: "other",
    importance: "medium",
    parentId: null,
    name: "",
    aliases: [],
    summary: "",
    layout: "",
    sensory: "",
    occupants: "",
    currentState: "",
    rules: "",
    storyRole: "",
    tags: [],
    aiVisible: true,
    revealAtChapter: null,
    pinned: false,
  };
}

function draftOf(place: Location): LocationDraft {
  return {
    kind: place.kind,
    importance: place.importance ?? "medium",
    parentId: place.parentId,
    name: place.name,
    aliases: [...place.aliases],
    summary: place.summary,
    layout: place.layout,
    sensory: place.sensory,
    occupants: place.occupants,
    currentState: place.currentState,
    rules: place.rules,
    storyRole: place.storyRole,
    tags: [...place.tags],
    aiVisible: place.aiVisible,
    revealAtChapter: place.revealAtChapter,
    pinned: place.pinned,
  };
}

type TextSpec = {
  key: TextKey;
  section: string;
  hint: string;
  field: string;
  label: string;
  rows: number;
  placeholder: string;
};

/** 七个正文分节：分节标题、提示、字段名与占位示例。 */
const TEXT_SPECS: ReadonlyArray<TextSpec> = [
  { key: "summary", section: "一眼印象", hint: "一两句，让人进门就看见；压缩上下文时优先保留。", field: "地点印象", label: "印象", rows: 2, placeholder: "潮退后露出的石阶，第三级总是湿的。" },
  { key: "sensory", section: "人在这里", hint: "光、声、气味、冷热与脚下，写到这儿时靠它们。", field: "地点感官", label: "感官", rows: 3, placeholder: "咸风、木板吱呀、黄灯、掌心发潮。" },
  { key: "layout", section: "怎么走", hint: "入口、分区、哪条路通到哪、哪里能躲。", field: "地点空间", label: "空间", rows: 3, placeholder: "正门临街，后院有井，井边的小门夜里上锁。" },
  { key: "occupants", section: "谁在这里", hint: "平时谁在、谁说了算；没建卡也可以先写名字。", field: "地点常驻", label: "常驻", rows: 2, placeholder: "账房陆知白守在石阶；掌柜只在午后来。" },
  { key: "rules", section: "规矩与危险", hint: "进得去吗、什么不能做、哪里会出事。", field: "地点规矩", label: "此地规矩", rows: 3, placeholder: "未登记的信不得过跳板；入夜只留一盏灯。" },
  { key: "storyRole", section: "在故事里", hint: "这里通常发生什么：交易、分手、逃亡、揭底。", field: "地点叙事", label: "叙事作用", rows: 2, placeholder: "信在此处交接，那封异常的也在这里被看见。" },
  { key: "currentState", section: "此刻", hint: "眼下是完好、被毁、被占还是封了；与印象分开记。", field: "地点现状", label: "当前状态", rows: 2, placeholder: "跳板仍在；第三级石阶多了一只纸船。" },
];

const ACTION_BAR =
  "card-editor-actions flex items-center gap-2 [&_*:focus-visible]:outline-none [&_*:focus-visible]:ring-2 [&_*:focus-visible]:ring-accent/50";

type PlaceNode = { place: Location; depth: number };

/** 按父子关系把地点排成带缩进的树；找不到父节点的按顶层处理。 */
function flattenHierarchy(places: Location[]): PlaceNode[] {
  const childrenOf = new Map<string | null, Location[]>();
  for (const place of places) {
    const parentId = place.parentId ?? null;
    const bucket = childrenOf.get(parentId);
    if (bucket) bucket.push(place);
    else childrenOf.set(parentId, [place]);
  }
  const ordered: PlaceNode[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const child of childrenOf.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      ordered.push({ place: child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const place of places) {
    if (!visited.has(place.id)) ordered.push({ place, depth: 0 });
  }
  return ordered;
}

/** 自身与全部后代：上级下拉里必须禁选，否则会形成环。 */
function selfAndDescendants(places: Location[], rootId?: string): Set<string> {
  const blocked = new Set<string>();
  if (!rootId) return blocked;
  blocked.add(rootId);
  let grown = true;
  while (grown) {
    grown = false;
    for (const place of places) {
      if (blocked.has(place.id) || !place.parentId) continue;
      if (!blocked.has(place.parentId)) continue;
      blocked.add(place.id);
      grown = true;
    }
  }
  return blocked;
}

function kindChoices(tr: Translate): Choice[] {
  return Object.keys(LOCATION_KIND_LABEL).map((value) => ({
    value,
    label: tr(LOCATION_KIND_LABEL[value as LocationKind]),
  }));
}

function importanceChoices(tr: Translate): Choice[] {
  return Object.keys(WORLD_IMPORTANCE_LABEL).map((value) => ({
    value,
    label: tr(WORLD_IMPORTANCE_LABEL[value as WorldImportance]),
  }));
}

/** 七个正文分节的字段名；用字面量文案便于 i18n 扫描。 */
function textLabel(key: TextKey, tr: Translate): string {
  switch (key) {
    case "summary":
      return tr("印象");
    case "sensory":
      return tr("感官");
    case "layout":
      return tr("空间");
    case "occupants":
      return tr("常驻");
    case "rules":
      return tr("此地规矩");
    case "storyRole":
      return tr("叙事作用");
    default:
      return tr("当前状态");
  }
}

function chapterChoices(chapters: PlaceRef[], tr: Translate): Choice[] {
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

type LocationEditorProps = {
  novelId: string;
  places: Location[];
  chapters: PlaceRef[];
  place: Location | null;
  onDeleted: () => void;
  onSaved: (saved: Location) => void;
  onClose: () => void;
  open: boolean;
  presentation?: "sheet" | "float";
};

export function LocationEditor(props: LocationEditorProps) {
  const { open, novelId, place: record, places, chapters, onClose, onSaved, onDeleted, presentation = "sheet" } = props;
  const tr = useT();
  const { toast } = useToast();
  const creating = record === null;
  const detailApi = useApi<Location>(open && record ? `/api/locations/${record.id}` : null);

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
  useErrorToast(detailApi.error, "读取地点详情失败");

  useEffect(() => {
    if (!open || !record || !remoteStamp || !detailApi.data) return;
    if (detailApi.data.id !== record.id || touched.current) return;
    baseStamp.current = detailApi.data.updatedAt;
    setSavedId(record.id);
    dispatch({ kind: "load", next: draftOf(detailApi.data) });
  }, [remoteStamp, open, record, detailApi.data]);

  const patch = (part: Partial<LocationDraft>) => {
    touched.current = true;
    dispatch({ kind: "set", part });
  };

  const commit = async () => {
    const nextName = draft.name.trim();
    if (nextName.length === 0) {
      toast({ title: tr("地点名称不能为空"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const body = { ...draft, name: nextName };
      const reply = savedId
        ? await apiPatch<Location>(`/api/locations/${savedId}`, { ...body, expectedUpdatedAt: baseStamp.current })
        : await apiPost<Location>("/api/locations", { novelId, ...body });
      const entity = unwrapEntity(reply);
      notifyDataChanged("location");
      setSavedId(entity.id);
      onSaved(entity);
      toast({ title: creating ? tr("新地点已创建") : tr("地点已保存"), description: nextName, tone: "success" });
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
      await apiDelete(`/api/locations/${record.id}`);
      setAsking(false);
      notifyDataChanged("location");
      onDeleted();
      toast({ title: tr("地点已删除"), description: record.name, tone: "success" });
      onClose();
    } catch (cause) {
      toast({ title: tr("删除失败，请重试"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setRemoving(false);
    }
  };

  const askAssistant = () => {
    const seed = draft.name.trim() || tr("新地点");
    referenceCardInAssistant("location", savedId, seed, { ...draft });
    if (presentation === "float") setFolded(true);
  };

  const hierarchy = useMemo(() => flattenHierarchy(places), [places]);
  const blocked = useMemo(() => selfAndDescendants(places, record?.id), [places, record?.id]);
  const parentChoices: Choice[] = [{ value: "", label: tr("无（顶层地点）") }];
  for (const node of hierarchy) {
    if (blocked.has(node.place.id)) continue;
    parentChoices.push({
      value: node.place.id,
      label: `${"— ".repeat(node.depth)}${node.place.name || tr("未命名地点")}`,
    });
  }

  const parentName = places.find((item) => item.id === draft.parentId)?.name;
  const label = tr(LOCATION_KIND_LABEL[draft.kind]);
  const belongs = parentName ? tr("属于「{title}」", { title: parentName }) : tr("顶层地点");
  const subtitle = `${label} · ${belongs}`;
  const heading = creating ? tr(presentation === "float" ? "新地点" : "新建地点") : tr("编辑地点");

  const body = (
    <>
      <CardEditorDocument key={`${savedId ?? "fresh"}@${open ? 1 : 0}`}>
        <CardEditorHero
          kind="地点"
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

        <CardEditorSection title="这是哪里" hint={tr("先定层级与归属；重要的地点更早进入 AI 上下文。")}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              value={draft.kind}
              options={kindChoices(tr)}
              onChange={(event) => patch({ kind: event.target.value as LocationKind })}
              label={tr("地点层级")}
            />
            <Select
              value={draft.importance}
              options={importanceChoices(tr)}
              onChange={(event) => patch({ importance: event.target.value as WorldImportance })}
              label={tr("重要程度")}
            />
            <Select
              value={draft.parentId ?? ""}
              options={parentChoices}
              onChange={(event) => patch({ parentId: event.target.value || null })}
              label={tr("上级地点")}
            />
          </div>
        </CardEditorSection>

        <CardEditorSection title="别称" hint={tr("旧名、俗称、角色嘴里的叫法；搜到就认成同一处。")}>
          <TagsInput
            label="别称"
            value={draft.aliases}
            placeholder={tr("旧码头 / 南栈")}
            onChange={(aliases) => patch({ aliases })}
          />
        </CardEditorSection>

        {TEXT_SPECS.map((spec) => (
          <CardEditorSection key={spec.key} title={spec.section} hint={tr(spec.hint)}>
            <AiTextField
              ai={false}
              label={textLabel(spec.key, tr)}
              field={spec.field}
              feature="world-card"
              novelId={novelId}
              rows={spec.rows}
              value={draft[spec.key]}
              placeholder={spec.placeholder}
              onChange={(next) => patch({ [spec.key]: next } as Partial<LocationDraft>)}
            />
          </CardEditorSection>
        ))}

        <CardEditorSection title="标签" hint={tr("只用于筛选与速查。")}>
          <TagsInput
            label="标签"
            value={draft.tags}
            placeholder={tr("渡口 / 夜间 / 禁地")}
            onChange={(tags) => patch({ tags })}
          />
        </CardEditorSection>

        <CardEditorSection title="AI 可见性与揭示章节" hint={tr("默认只向 AI 提供当前章节已揭示的可见资料。")}>
          <Switch
            checked={draft.aiVisible}
            onChange={(next) => patch({ aiVisible: next })}
            label={tr("对 AI 可见")}
            hint={tr("关闭后 AI 上下文不再包含这条地点。")}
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

        {detailApi.loading && <p className="text-[11px] text-ink-4">{tr("正在同步地点详情…")}</p>}
      </CardEditorDocument>

      {record ? (
        <ConfirmDialog
          danger
          open={asking}
          loading={removing}
          confirmText={tr("删除")}
          description={tr("「{title}」会被移除；挂在它下面的地点转为顶层，不会一起删。", { title: record.name })}
          title={tr("删除这条地点？")}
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
          {creating ? tr("创建地点") : tr("保存")}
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
