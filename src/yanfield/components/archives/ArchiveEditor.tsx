"use client";

/**
 * 手动编辑本章档案：按章节 upsert（POST /api/archives），保存后标记为 manual。
 * 状态、来源字数与模型沿用原档案；正文不受影响。
 */
import { useEffect, useReducer, useState } from "react";
import { Trash2, Plus } from "lucide-react";
import { notifyDataChanged, apiPost } from "@/lib/client/api";
import { Textarea, Input, Sheet, Button, useToast } from "@/components/ui/kit";
import type { ArchiveConflict, CharacterState, LedgerEntry, StoryArchive, TimelineEntry } from "@/lib/types";
import { useT } from "@/lib/i18n";

type ArchiveDraft = {
  ledger: LedgerEntry[];
  timeline: TimelineEntry[];
  chapterSummary: string;
  characterStates: CharacterState[];
  settingStates: { title: string; state: string }[];
  foreshadows: { title: string; status: string; note: string }[];
  conflicts: ArchiveConflict[];
};

type SectionId = Exclude<keyof ArchiveDraft, "chapterSummary">;

type DraftAction =
  | { kind: "load"; next: ArchiveDraft | null }
  | { kind: "merge"; part: Partial<ArchiveDraft> };

function reduceDraft(state: ArchiveDraft | null, action: DraftAction): ArchiveDraft | null {
  if (action.kind === "load") return action.next;
  return state ? { ...state, ...action.part } : state;
}

function draftFrom(archive: StoryArchive): ArchiveDraft {
  return {
    ledger: archive.ledger.map((row) => ({ ...row })),
    timeline: archive.timeline.map((row) => ({ ...row })),
    chapterSummary: archive.chapterSummary,
    characterStates: archive.characterStates.map((row) => ({ ...row })),
    settingStates: archive.settingStates.map((row) => ({ ...row })),
    foreshadows: archive.foreshadows.map((row) => ({ ...row })),
    conflicts: archive.conflicts.map((row) => ({ ...row })),
  };
}

type Column = { field: string; caption: string; example?: string };

type RowSection = {
  id: SectionId;
  title: string;
  hint: string;
  add: string;
  empty: string;
  columns: ReadonlyArray<Column>;
  blank: Readonly<Record<string, string>>;
};

/** 六组行记录：键名、文案、列定义与空行模板。 */
const ROW_SECTIONS: ReadonlyArray<RowSection> = [
  {
    id: "characterStates",
    title: "角色档案",
    hint: "角色 · 此刻状态 · 本章变化",
    add: "添加角色状态",
    empty: "本章没有角色状态记录。",
    columns: [
      { field: "name", caption: "角色名" },
      { field: "state", caption: "状态", example: "位置/伤势/心态" },
      { field: "changes", caption: "变化", example: "本章发生了什么" },
    ],
    blank: { name: "", state: "", changes: "" },
  },
  {
    id: "settingStates",
    title: "设定档案",
    hint: "设定 · 被推进或改变之处",
    add: "添加设定状态",
    empty: "本章没有设定变动记录。",
    columns: [
      { field: "title", caption: "设定名" },
      { field: "state", caption: "本章状态" },
    ],
    blank: { title: "", state: "" },
  },
  {
    id: "ledger",
    title: "人物总账",
    hint: "项目 · 变化 · 结余 · 备注（如渡钱、人情债）",
    add: "添加账目",
    empty: "本章没有账目变化。",
    columns: [
      { field: "name", caption: "项目" },
      { field: "delta", caption: "变化", example: "+2" },
      { field: "balance", caption: "结余", example: "7" },
      { field: "note", caption: "备注" },
    ],
    blank: { name: "", delta: "", balance: "", note: "" },
  },
  {
    id: "timeline",
    title: "时间线",
    hint: "故事内时间 · 发生的事",
    add: "添加时间线",
    empty: "本章没有时间线记录。",
    columns: [
      { field: "storyTime", caption: "时间点", example: "如：入夜后两刻" },
      { field: "event", caption: "事件" },
    ],
    blank: { storyTime: "", event: "" },
  },
  {
    id: "foreshadows",
    title: "伏笔状态",
    hint: "伏笔 · 状态 · 说明",
    add: "添加伏笔记录",
    empty: "本章没有伏笔记录。",
    columns: [
      { field: "title", caption: "伏笔" },
      { field: "status", caption: "状态" },
      { field: "note", caption: "说明" },
    ],
    blank: { title: "", status: "", note: "" },
  },
  {
    id: "conflicts",
    title: "待确认冲突",
    hint: "主题 · 说明；保存后仍以接口为准。",
    add: "添加冲突项",
    empty: "本章没有待确认冲突。",
    columns: [
      { field: "topic", caption: "冲突主题" },
      { field: "detail", caption: "说明" },
    ],
    blank: { topic: "", detail: "", status: "pending" },
  },
];

type Row = Record<string, string>;

type RowListProps = {
  rows: Row[];
  columns: ReadonlyArray<Column>;
  blank: Readonly<Row>;
  emptyHint: string;
  addText: string;
  onRows: (next: Row[]) => void;
};

/** 一组可增删的行记录：每行一张小卡，字段按列排开。 */
function RowList({ rows, columns, blank, emptyHint, addText, onRows }: RowListProps) {
  const tr = useT();
  const width = ["sm:grid-cols-2", "sm:grid-cols-2", "sm:grid-cols-3", "sm:grid-cols-4"][
    Math.max(2, Math.min(columns.length, 4)) - 1
  ];

  const stamp = (rowIndex: number, field: string, value: string) => {
    onRows(rows.map((row, i) => (i === rowIndex ? { ...row, [field]: value } : row)));
  };

  const renderRow = (row: Row, index: number) => (
    <div key={index} className="board-row rounded-xl border border-line bg-surface-2/50 p-3">
      <div className={`grid items-end gap-2 ${width}`}>
        {columns.map((column) => (
          <Input
            key={column.field}
            label={tr(column.caption)}
            placeholder={column.example ? tr(column.example) : undefined}
            value={row[column.field] ?? ""}
            onChange={(event) => stamp(index, column.field, event.target.value)}
          />
        ))}
      </div>
      <div className="mt-2 flex justify-end">
        <button
          type="button"
          aria-label={tr("删除这一行")}
          className="grid size-6 place-items-center rounded-lg bg-surface text-ink-3 transition-colors hover:text-danger"
          onClick={() => onRows(rows.filter((_, k) => k !== index))}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-2.5">
      {rows.length === 0 && <p className="text-[11.5px] text-ink-4">{emptyHint}</p>}
      {rows.map(renderRow)}
      <Button variant="subtle" size="sm" icon={<Plus className="size-4" />} onClick={() => onRows([...rows, { ...blank }])}>
        {addText}
      </Button>
    </div>
  );
}

function SectionHead({ title, hint }: { title: string; hint: string }) {
  return (
    <header>
      <h4 className="text-[13.5px] font-medium text-ink">{title}</h4>
      <p className="text-[11px] text-ink-3">{hint}</p>
    </header>
  );
}

const FOCUS_RING = "[&_*:focus-visible]:outline-none [&_*:focus-visible]:ring-2 [&_*:focus-visible]:ring-accent/60";

type ArchiveEditorProps = {
  novelId: string;
  archive: StoryArchive | null;
  onSaved: (saved: StoryArchive) => void;
  onClose: () => void;
  open: boolean;
  inline?: boolean;
};

export function ArchiveEditor({ open, novelId, archive, onClose, onSaved, inline = false }: ArchiveEditorProps) {
  const tr = useT();
  const { toast } = useToast();
  const [draft, dispatch] = useReducer(reduceDraft, archive, (seed) => (seed ? draftFrom(seed) : null));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    dispatch({ kind: "load", next: !open ? draft : archive ? draftFrom(archive) : null });
    // 仅在开关或档案版本变化时重载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, archive?.id, archive?.updatedAt]);

  const merge = (part: Partial<ArchiveDraft>) => dispatch({ kind: "merge", part });

  const saveArchive = async () => {
    if (draft === null || archive === null) return;
    setSaving(true);
    try {
      const saved = await apiPost<StoryArchive>("/api/archives", {
        ...draft,
        novelId,
        orderIndex: archive.orderIndex,
        chapterId: archive.chapterId,
        chapterTitle: archive.chapterTitle,
        generatedBy: "manual",
        status: archive.status,
        model: archive.model,
        sourceWordCount: archive.sourceWordCount,
      });
      notifyDataChanged("archives");
      onSaved(saved);
      toast({ title: tr("档案已保存"), description: tr("重新提取会保留这些修改；若改的是事实，记得同步正文。"), tone: "success" });
      onClose();
    } catch (cause) {
      toast({ title: tr("保存失败，请重试"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const footerRow = (
    <div className="flex items-center gap-2">
      <span aria-hidden className="flex-1" />
      <Button size="sm" variant="ghost" onClick={onClose}>
        {tr("取消")}
      </Button>
      <Button size="sm" variant="primary" loading={saving} disabled={draft === null} onClick={() => void saveArchive()}>
        {tr("保存档案")}
      </Button>
    </div>
  );

  const editorBody = draft === null ? (
    <p className="py-12 text-center text-[12.5px] text-ink-4">{tr("没有可编辑的档案。")}</p>
  ) : (
    <div className={`space-y-5 ${FOCUS_RING}`}>
      <div className="rounded-xl border border-dashed border-line bg-surface-2 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-ink-3">
        {tr("只改档案本身，不动正文；保存后该章不再算过期。")}
      </div>

      <Textarea
        rows={4}
        value={draft.chapterSummary}
        hint={tr("只记正文写过的事实，不外推。")}
        label={tr("本章档案（事实摘要）")}
        onChange={(event) => merge({ chapterSummary: event.target.value })}
      />

      {ROW_SECTIONS.map((section) => (
        <section key={section.id} className="space-y-2">
          <SectionHead title={tr(section.title)} hint={tr(section.hint)} />
          <RowList
            rows={draft[section.id] as unknown as Row[]}
            columns={section.columns}
            blank={section.blank}
            addText={tr(section.add)}
            emptyHint={tr(section.empty)}
            onRows={(next) => merge({ [section.id]: next } as Partial<ArchiveDraft>)}
          />
        </section>
      ))}
    </div>
  );

  if (inline) {
    if (!open) return null;
    return (
      <div className="space-y-3">
        <h3 className="text-[13px] font-semibold text-ink-2">{tr("手动编辑本章档案")}</h3>
        {editorBody}
        {footerRow}
      </div>
    );
  }
  return (
    <Sheet width={760} title={tr("手动编辑本章档案")} footer={footerRow} onClose={onClose} open={open}>
      {editorBody}
    </Sheet>
  );
}
