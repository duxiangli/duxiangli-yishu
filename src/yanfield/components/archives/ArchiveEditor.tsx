"use client";

/**
 * 手动编辑本章档案
 * 契约没有 PATCH /api/archives/[id]，因此保存走 POST /api/archives（按 chapterId upsert）。
 * 手动编辑后 generatedBy 记为 manual，状态与来源章节字数沿用原档案。
 */
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Input, Sheet, Textarea, useToast } from "@/components/ui/kit";
import { apiPost, notifyDataChanged } from "@/lib/client/api";
import type { ArchiveConflict, CharacterState, LedgerEntry, StoryArchive, TimelineEntry } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";

interface ArchiveDraft {
  chapterSummary: string; characterStates: CharacterState[]; settingStates: { title: string; state: string }[];
  ledger: LedgerEntry[]; timeline: TimelineEntry[]; foreshadows: { title: string; status: string; note: string }[]; conflicts: ArchiveConflict[];
}
const fromArchive = (archive: StoryArchive): ArchiveDraft => ({
  chapterSummary: archive.chapterSummary,
  characterStates: archive.characterStates.map((item) => ({ ...item })), settingStates: archive.settingStates.map((item) => ({ ...item })),
  ledger: archive.ledger.map((item) => ({ ...item })), timeline: archive.timeline.map((item) => ({ ...item })),
  foreshadows: archive.foreshadows.map((item) => ({ ...item })), conflicts: archive.conflicts.map((item) => ({ ...item })),
});

const FOCUS = "[&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60";
const ROW_CARD = "yf-document-section space-y-1.5 rounded-md border border-line bg-surface-2 px-2.5 py-2";
const QUIET = "text-[11px] text-ink-3";

function GroupTitle({ title, hint }: { title: React.ReactNode; hint: React.ReactNode }) {
  return <div><h4 className="text-[14px] font-medium text-ink">{title}</h4><p className={QUIET}>{hint}</p></div>;
}

function GridRows<T>({ rows, onChange, fields, createRow, addLabel, emptyText }: {
  rows: T[]; onChange: (rows: T[]) => void;
  fields: { key: keyof T & string; label: string; placeholder?: string }[];
  createRow: () => T; addLabel: string; emptyText: string;
}) {
  const tr = useT();
  const cols = fields.length >= 4 ? "sm:grid-cols-4" : fields.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2";
  const editCell = (index: number, key: keyof T & string, value: string) => onChange(rows.map((row, rowIndex) => (rowIndex === index ? { ...row, [key]: value } : row)));
  return (
    <div className="space-y-2">
      {rows.length === 0 ? <p className="text-[11.5px] text-ink-3">{emptyText}</p> : null}
      {rows.map((row, index) => (
        <div key={index} className={ROW_CARD}>
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] tabular-nums text-ink-3">#{index + 1}</span>
            <button type="button" aria-label={tr("删除这一行")} className="flex size-5 items-center justify-center rounded-xs text-ink-3 transition-colors hover:bg-surface hover:text-danger" onClick={() => onChange(rows.filter((_, i) => i !== index))}><Trash2 className="size-3" /></button>
          </div>
          <div className={cn("grid gap-2", cols)}>
            {fields.map((field) => (
              <Input key={field.key} label={field.label} value={String(row[field.key] ?? "")} placeholder={field.placeholder} onChange={(event) => editCell(index, field.key, event.target.value)} />
            ))}
          </div>
        </div>
      ))}
      <Button variant="ghost" size="sm" icon={<Plus className="size-3.5" />} onClick={() => onChange([...rows, createRow()])}>{addLabel}</Button>
    </div>
  );
}

export function ArchiveEditor({ open, novelId, archive, onClose, onSaved, inline = false }: {
  open: boolean; novelId: string; archive: StoryArchive | null; onClose: () => void; onSaved: (saved: StoryArchive) => void; inline?: boolean;
}) {
  const { toast } = useToast(); const tr = useT();
  const [values, setValues] = React.useState<ArchiveDraft | null>(archive ? fromArchive(archive) : null);
  const [busy, setBusy] = React.useState(false);
  const initKey = `${open ? 1 : 0}:${archive?.id ?? "none"}:${archive?.updatedAt ?? ""}`;
  const seenKey = React.useRef("");
  React.useEffect(() => { if (seenKey.current === initKey) return; seenKey.current = initKey; if (open) setValues(archive ? fromArchive(archive) : null); }, [archive, initKey, open]);

  const persist = async () => {
    if (!values || !archive) return;
    setBusy(true);
    try {
      const saved = await apiPost<StoryArchive>("/api/archives", {
        novelId, chapterId: archive.chapterId, chapterTitle: archive.chapterTitle, orderIndex: archive.orderIndex, ...values,
        status: archive.status, sourceWordCount: archive.sourceWordCount, generatedBy: "manual", model: archive.model,
      });
      onSaved(saved); notifyDataChanged("archives");
      toast({ title: tr("档案已更新"), description: tr("重新提取时会保留你的修改。如果改的是事实，记得同步修改正文，让两边保持一致。"), tone: "success" }); onClose();
    } catch (err) { toast({ title: tr("保存档案失败"), description: err instanceof Error ? err.message : String(err), tone: "error" }); } finally { setBusy(false); }
  };

  const merge = (part: Partial<ArchiveDraft>) => setValues((prev) => (prev ? { ...prev, ...part } : prev));
  const actionBar = (
    <div className="flex items-center justify-end gap-2">
      <Button variant="ghost" size="sm" onClick={onClose}>{tr("取消")}</Button>
      <Button variant="primary" size="sm" loading={busy} disabled={!values} onClick={persist}>{tr("保存档案")}</Button>
    </div>
  );
  const body = !values ? (
    <p className="py-10 text-center text-[12.5px] text-ink-3">{tr("没有可编辑的档案。")}</p>
  ) : (
    <div className={cn("space-y-5", FOCUS)}>
      <div className="yf-document-section rounded-md border border-line bg-surface-2 px-3 py-2 text-[11.5px] leading-relaxed text-ink-3">{tr("手动修正只改档案本身，不会改动正文；保存后该章档案不再标记为过期。")}</div>
      <Textarea label={tr("本章档案（事实摘要）")} rows={4} value={values.chapterSummary} onChange={(event) => merge({ chapterSummary: event.target.value })} hint={tr("只记录正文里写过的事实，不要补充推断。")} />
      <section className="space-y-2">
        <GroupTitle title={tr("角色档案")} hint={tr("角色名 · 本章结束时的状态 · 本章发生的变化")} />
        <GridRows<CharacterState> rows={values.characterStates} onChange={(characterStates) => merge({ characterStates })}
          fields={[{ key: "name", label: tr("角色名") }, { key: "state", label: tr("状态"), placeholder: tr("位置/伤势/心态") }, { key: "changes", label: tr("变化"), placeholder: tr("本章发生了什么") }]}
          createRow={() => ({ name: "", state: "", changes: "" })} addLabel={tr("添加角色状态")} emptyText={tr("本章没有角色状态记录。")} />
      </section>
      <section className="space-y-2">
        <GroupTitle title={tr("设定档案")} hint={tr("设定名 · 本章被推进或改变的部分")} />
        <GridRows<{ title: string; state: string }> rows={values.settingStates} onChange={(settingStates) => merge({ settingStates })}
          fields={[{ key: "title", label: tr("设定名") }, { key: "state", label: tr("本章状态") }]}
          createRow={() => ({ title: "", state: "" })} addLabel={tr("添加设定状态")} emptyText={tr("本章没有设定变动记录。")} />
      </section>
      <section className="space-y-2">
        <GroupTitle title={tr("人物总账")} hint={tr("项目 · 本章变化 · 结余 · 备注（如渡钱、人情债）")} />
        <GridRows<LedgerEntry> rows={values.ledger} onChange={(ledger) => merge({ ledger })}
          fields={[{ key: "name", label: tr("项目") }, { key: "delta", label: tr("变化"), placeholder: "+2" }, { key: "balance", label: tr("结余"), placeholder: "7" }, { key: "note", label: tr("备注") }]}
          createRow={() => ({ name: "", delta: "", balance: "", note: "" })} addLabel={tr("添加账目")} emptyText={tr("本章没有账目变化。")} />
      </section>
      <section className="space-y-2">
        <GroupTitle title={tr("时间线")} hint={tr("故事内时间 · 发生的事")} />
        <GridRows<TimelineEntry> rows={values.timeline} onChange={(timeline) => merge({ timeline })}
          fields={[{ key: "storyTime", label: tr("时间点"), placeholder: tr("如：入夜后两刻") }, { key: "event", label: tr("事件") }]}
          createRow={() => ({ storyTime: "", event: "" })} addLabel={tr("添加时间线")} emptyText={tr("本章没有时间线记录。")} />
      </section>
      <section className="space-y-2">
        <GroupTitle title={tr("伏笔状态")} hint={tr("伏笔 · 本章状态 · 说明")} />
        <GridRows<{ title: string; status: string; note: string }> rows={values.foreshadows} onChange={(foreshadows) => merge({ foreshadows })}
          fields={[{ key: "title", label: tr("伏笔") }, { key: "status", label: tr("状态") }, { key: "note", label: tr("说明") }]}
          createRow={() => ({ title: "", status: "", note: "" })} addLabel={tr("添加伏笔记录")} emptyText={tr("本章没有伏笔记录。")} />
      </section>
      <section className="space-y-2">
        <GroupTitle title={tr("待确认冲突")} hint={tr("主题 · 冲突说明；保存后仍以 API 数据为准。")} />
        <GridRows<ArchiveConflict> rows={values.conflicts} onChange={(conflicts) => merge({ conflicts })}
          fields={[{ key: "topic", label: tr("冲突主题") }, { key: "detail", label: tr("说明") }]}
          createRow={() => ({ topic: "", detail: "", status: "pending" })} addLabel={tr("添加冲突项")} emptyText={tr("本章没有待确认冲突。")} />
      </section>
    </div>
  );

  if (inline) return open ? <div className="space-y-4"><h3 className="text-sm font-medium text-ink">{tr("手动编辑本章档案")}</h3>{body}{actionBar}</div> : null;
  return <Sheet open={open} onClose={onClose} title={tr("手动编辑本章档案")} width={760} footer={actionBar}>{body}</Sheet>;
}
