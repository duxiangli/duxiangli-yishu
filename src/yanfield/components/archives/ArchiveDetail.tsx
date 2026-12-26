"use client";

/**
 * 档案详情：顶部概览条 + 五块结构化档案 + 冲突区。
 * 正文改动会让旧档案标黄，可重新提取；冲突项只做登记与讨论，不自动改稿。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Clock3,
  Coins,
  FileWarning,
  Link2,
  MessageSquare,
  Pencil,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import { Badge, Button, ConfirmDialog, Sheet, useToast } from "@/components/ui/kit";
import { apiDelete, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { buildGroupedModelOptions, decodeModelSelection, type AiProfilesStatePublic } from "@/lib/ai/providers/types";
import { buildConflictDiscussionHandOff } from "@/lib/archives/conflict-handoff";
import { handToAssistant } from "@/lib/editor/hand-off";
import { ARCHIVE_STATUS_LABEL, type ArchiveConflict, type Chapter, type StoryArchive } from "@/lib/types";
import { formatRelativeTime, formatWords } from "@/lib/ui/cn";
import { stripChapterNumber } from "@/components/outline/form-kit";
import { extractChapterArchive } from "./extract";
import { ArchiveEditor } from "./ArchiveEditor";

type Translate = ReturnType<typeof useT>;

/* ------------------------------------------------------------------ *
 * 局部外观原语
 * ------------------------------------------------------------------ */

/** 一块阅读分区：标题条 + 右侧说明 + 内容。 */
function Block({ title, note, icon, children }: {
  title: string;
  note?: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-line bg-surface shadow-xs">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line/70 px-4 py-2.5">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          {icon}
          {title}
        </h3>
        {note ? <span className="text-[11px] text-ink-3">{note}</span> : null}
      </header>
      {children}
    </section>
  );
}

function BlankLine({ text }: { text: string }) {
  return <p className="px-4 py-5 text-[12px] text-ink-4">{text}</p>;
}

/** 两列信息行：左侧短标签，右侧正文。 */
function InfoRow({ caption, children }: { caption: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-2.5 border-t border-line/70 px-4 py-2.5 first:border-t-0">
      <div className="text-[11.5px] text-ink-3">{caption}</div>
      <div className="min-w-0 text-[12.5px] leading-6 text-ink-2">{children}</div>
    </div>
  );
}

function Banner({ tone, icon, children, action }: {
  tone: "plain" | "warn";
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  const frames = {
    plain: "flex flex-wrap items-start gap-2 rounded-2xl border border-line bg-surface-2 px-4 py-3",
    warn: "flex flex-wrap items-center gap-2 rounded-2xl border border-gold/40 bg-gold-soft px-4 py-3",
  };
  return (
    <div className={frames[tone]}>
      {icon}
      <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-ink-2">{children}</p>
      {action}
    </div>
  );
}

const CHOICE_CARD =
  "card-choice w-full rounded-2xl border border-line bg-surface px-4 py-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50";

/* ------------------------------------------------------------------ *
 * 冲突区
 * ------------------------------------------------------------------ */

function ConflictPanel({ conflicts, onBatch, onOne, onGuide, tr }: {
  conflicts: ArchiveConflict[];
  onBatch: () => void;
  onOne: (conflict: ArchiveConflict, index: number) => void;
  onGuide: () => void;
  tr: Translate;
}) {
  return (
    <div className="rounded-2xl border border-danger/30 bg-surface shadow-xs">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <AlertTriangle className="size-4 shrink-0 text-danger" />
          <strong className="shrink-0 whitespace-nowrap text-[12.5px] font-medium text-ink">
            {tr("待确认冲突 {count} 项", { count: conflicts.length })}
          </strong>
          <span className="min-w-0 text-[11px] leading-snug text-ink-3">
            {tr("档案与正文对不上时由人裁决，AI 不自行取舍。")}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button variant="secondary" size="sm" icon={<MessageSquare className="size-3.5" />} onClick={onBatch}>
            {tr("带入 AI 讨论全部待确认项")}
          </Button>
          <Button variant="ghost" size="sm" className="text-ink-3" onClick={onGuide}>
            {tr("查看处理方式")}
          </Button>
        </div>
      </header>

      <ul className="divide-y divide-line/70">
        {conflicts.map((conflict, index) => (
          <li key={index} className="px-4 py-3">
            <div className="flex flex-wrap items-start gap-2">
              <Badge tone="danger" className="shrink-0 whitespace-nowrap">{tr("待确认")}</Badge>
              <div className="min-w-0 flex-1 break-words">
                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                  <p className="min-w-0 flex-1 break-words text-[12.5px] font-medium leading-snug text-ink">
                    {conflict.topic || tr("未命名冲突")}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 px-2 text-[11px] text-ink-2 hover:text-ink"
                    icon={<MessageSquare className="size-3" />}
                    onClick={() => onOne(conflict, index)}
                  >
                    {tr("与 AI 讨论口径")}
                  </Button>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink-2">
                  {conflict.detail}
                </p>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 五块档案
 * ------------------------------------------------------------------ */

const LEDGER_TONES: Array<[RegExp, string]> = [
  [/^-/, "text-danger"],
  [/^\+/, "text-jade"],
];

function deltaTone(delta: string): string {
  const hit = LEDGER_TONES.find(([pattern]) => pattern.test(delta));
  return hit ? hit[1] : "text-ink-2";
}

function ArchiveBlocks({ archive, tr }: { archive: StoryArchive; tr: Translate }) {
  return (
    <>
      <Block title={tr("本章档案")} icon={<BookOpen className="size-3.5 text-ink-3" />} note={tr("只记正文写过的事实。")}>
        {archive.chapterSummary ? (
          <div className="whitespace-pre-wrap px-5 py-4 text-[12.5px] leading-6 text-ink-2">
            {archive.chapterSummary}
          </div>
        ) : (
          <BlankLine text={tr("本章还没有事实摘要。")} />
        )}
      </Block>

      <Block title={tr("角色档案")} icon={<Users className="size-3.5 text-ink-3" />} note={tr("角色 · 此刻状态 · 本章变化")}>
        {archive.characterStates.length === 0 ? (
          <BlankLine text={tr("本章没有角色状态记录。")} />
        ) : (
          <div>
            {archive.characterStates.map((row, index) => (
              <InfoRow key={index} caption={<span className="text-ink-2">{row.name || tr("未命名角色")}</span>}>
                <p>{row.state || tr("状态未记录")}</p>
                {row.changes ? <p className="mt-0.5 text-ink-3">{tr("变化：{changes}", { changes: row.changes })}</p> : null}
              </InfoRow>
            ))}
          </div>
        )}
      </Block>

      <Block title={tr("设定档案")} icon={<Link2 className="size-3.5 text-ink-3" />} note={tr("设定 · 被推进或改变之处")}>
        {archive.settingStates.length === 0 ? (
          <BlankLine text={tr("本章没有设定变动记录。")} />
        ) : (
          <div>
            {archive.settingStates.map((row, index) => (
              <InfoRow key={index} caption={<span className="text-ink-2">{row.title || tr("未命名设定")}</span>}>
                {row.state || tr("状态未记录")}
              </InfoRow>
            ))}
          </div>
        )}
      </Block>

      <Block title={tr("人物总账")} icon={<Coins className="size-3.5 text-ink-3" />} note={tr("人情、债务与代价的收支结余")}>
        {archive.ledger.length === 0 ? (
          <BlankLine text={tr("本章没有账目变化。")} />
        ) : (
          <div className="yf-archive-ledger divide-y divide-line/60 px-4">
            <div className="grid grid-cols-[minmax(0,1fr)_64px_64px_minmax(0,1.3fr)] gap-2 py-2 text-[11px] text-ink-3">
              <span>{tr("项目")}</span>
              <span>{tr("变化")}</span>
              <span>{tr("结余")}</span>
              <span>{tr("备注")}</span>
            </div>
            {archive.ledger.map((row, index) => (
              <div key={index} className="grid grid-cols-[minmax(0,1fr)_64px_64px_minmax(0,1.3fr)] items-baseline gap-2 py-2 text-[12px]">
                <span className="truncate text-ink-2">{row.name || "—"}</span>
                <span className={`tabular-nums ${deltaTone(row.delta)}`}>{row.delta || "—"}</span>
                <span className="tabular-nums text-ink-2">{row.balance || "—"}</span>
                <span className="truncate text-ink-3">{row.note || "—"}</span>
              </div>
            ))}
          </div>
        )}
      </Block>

      <Block title={tr("时间线")} icon={<Clock3 className="size-3.5 text-ink-3" />} note={tr("故事内时间与事件")}>
        {archive.timeline.length === 0 ? (
          <BlankLine text={tr("本章没有时间线记录。")} />
        ) : (
          <ol>
            {archive.timeline.map((row, index) => (
              <li key={index} className="flex gap-3 border-t border-line/70 px-4 py-2.5 first:border-t-0">
                <span className="w-20 shrink-0 text-[11.5px] tabular-nums text-ink-3">{row.storyTime || "—"}</span>
                <span className="min-w-0 text-[12px] leading-5 text-ink-2">{row.event || "—"}</span>
              </li>
            ))}
          </ol>
        )}
      </Block>

      {archive.foreshadows.length > 0 ? (
        <Block title={tr("伏笔状态")} icon={<Link2 className="size-3.5 text-ink-3" />} note={tr("本章涉及的伏笔与推进")}>
          <div className="flex flex-wrap gap-1.5 px-4 py-3.5">
            {archive.foreshadows.map((row, index) => (
              <span key={index} className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface-2 px-2 py-1 text-[11.5px] text-ink-2">
                {row.title}
                {row.status ? <span className="text-ink-3">· {row.status}</span> : null}
              </span>
            ))}
          </div>
          {archive.foreshadows.some((row) => row.note) ? (
            <div className="border-t border-line/70">
              {archive.foreshadows
                .filter((row) => row.note)
                .map((row, index) => (
                  <InfoRow key={index} caption={<span className="text-ink-2">{row.title}</span>}>
                    {row.note}
                  </InfoRow>
                ))}
            </div>
          ) : null}
        </Block>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ *
 * 主组件
 * ------------------------------------------------------------------ */

type ArchiveDetailProps = {
  novelId: string;
  archive: StoryArchive;
  onChanged: () => void;
  chapter?: Chapter;
  chapterNo?: number;
  inFloat?: boolean;
};

export function ArchiveDetail({ novelId, archive, chapter, chapterNo, onChanged, inFloat = false }: ArchiveDetailProps) {
  const tr = useT();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [model, setModel] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const presetsApi = useApi<AiProfilesStatePublic>("/api/ai/providers");
  useDataChanged(() => {
    void presetsApi.refresh();
  }, ["providers"]);

  const modelGroups = useMemo(() => buildGroupedModelOptions(presetsApi.data?.profiles ?? []), [presetsApi.data?.profiles]);
  const modelLabel = useMemo(() => {
    if (model.length === 0) return null;
    for (const group of modelGroups) {
      const hit = group.options.find((option) => option.value === model);
      if (hit) return hit.label;
    }
    return null;
  }, [modelGroups, model]);

  useEffect(() => {
    if (!model || !presetsApi.data) return;
    if (!modelLabel) setModel("");
  }, [presetsApi.data, modelLabel, model]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const outdated = archive.status === "stale";
  const origin = archive.generatedBy === "ai" ? tr("AI 提取") : tr("手动维护");
  const updated = tr("更新于 {time}", { time: formatRelativeTime(archive.updatedAt) });
  const chapterNumber = chapterNo ?? (archive.orderIndex || 1);
  const strippedTitle = stripChapterNumber(archive.chapterTitle || chapter?.title || "");

  const runExtract = async () => {
    if (!archive.chapterId) {
      toast({ title: tr("没有关联章节，不能重新提取"), tone: "error" });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setPulling(true);
    const picked = decodeModelSelection(model);
    try {
      const result = await extractChapterArchive({
        novelId,
        chapterId: archive.chapterId,
        signal: controller.signal,
        profileId: picked?.profileId,
        model: picked?.model,
      });
      if (!result.ok) {
        toast({ title: tr("重新提取失败"), description: result.error, tone: "error" });
        return;
      }
      const fresh = result.newConflicts ?? 0;
      if (result.preservedManual) {
        const tone = fresh > 0 ? "default" : "success";
        const note = fresh > 0
          ? tr("有 {count} 处与正文对不上，已进「待确认冲突」；校订对的话记得改正文。", { count: fresh })
          : tr("只补了正文新增的事实。");
        toast({ title: tr("已更新，手动修改都留下了"), description: note, tone });
      } else {
        toast({ title: tr("已重新提取档案"), description: archive.chapterTitle, tone: "success" });
      }
      notifyDataChanged("archives");
      onChanged();
    } catch (cause) {
      toast({
        title: tr("重新提取失败"),
        description: cause instanceof Error ? cause.message : tr("提取档案时发生错误"),
        tone: "error",
      });
    } finally {
      setPulling(false);
      abortRef.current = null;
    }
  };

  const dropArchive = async () => {
    setRemoving(true);
    try {
      await apiDelete(`/api/archives/${archive.id}`);
      setConfirmOpen(false);
      notifyDataChanged("archives");
      onChanged();
      toast({ title: tr("已删除本章档案"), description: archive.chapterTitle, tone: "success" });
    } catch (cause) {
      toast({ title: tr("删除档案失败"), description: String(cause instanceof Error ? cause.message : cause), tone: "error" });
    } finally {
      setRemoving(false);
    }
  };

  const settleConflict = (choice: "archive" | "chapter") => {
    setGuideOpen(false);
    toast({
      title: choice === "archive" ? tr("已标记：以档案为准") : tr("已标记：以正文为准"),
      description:
        choice === "archive"
          ? tr("档案保留这条记录；请同步改正文，让两边一致。")
          : tr("请点「编辑」改正档案这一条；只改正文不会自动纠正它。"),
      tone: "default",
    });
  };

  const startDiscussion = (mode: "single" | "batch", conflicts: ArchiveConflict[], conflictIndex?: number) => {
    if (conflicts.length === 0) return;
    const detail = buildConflictDiscussionHandOff({
      archive,
      mode,
      conflicts,
      conflictIndex,
      chapterNo: chapterNumber,
      selectedModelValue: model,
      chapterTitle: strippedTitle,
      selectedModelLabel: modelLabel,
    });
    handToAssistant(detail);
    toast({
      title: tr("已带入 AI 讨论口径"),
      description: modelLabel
        ? tr("仅预填冲突上下文与模型（{model}），确认后再发送，不会自动改稿。", { model: modelLabel })
        : tr("仅预填冲突上下文与讨论起手句，确认后再发送，不会自动改稿。"),
      tone: "success",
    });
  };

  const editor = (
    <ArchiveEditor
      open={editing}
      novelId={novelId}
      archive={archive}
      inline={inFloat}
      onClose={() => setEditing(false)}
      onSaved={onChanged}
    />
  );
  if (inFloat && editing) return editor;

  const badgeTone = outdated ? "gold" : archive.status === "pending" ? "danger" : "jade";
  const badgeText = archive.status === "fresh" ? tr("最新档案") : tr(ARCHIVE_STATUS_LABEL[archive.status]);

  return (
    <div className="space-y-3">
      <section className="rounded-2xl border border-line bg-surface shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-medium text-[14px] text-ink">
              <Archive aria-hidden className="size-3.5 shrink-0 text-ink-3" />
              {tr("第 {n} 章", { n: chapterNumber })} · {strippedTitle}
            </div>
            <p className="mt-1.5 text-[11.5px] text-ink-4">
              {tr("{words} 正文", { words: formatWords(archive.sourceWordCount) })} · {origin}
              {archive.model ? ` · ${archive.model}` : ""} · {updated}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={badgeTone} className="shrink-0 whitespace-nowrap">{badgeText}</Badge>

            {modelGroups.length > 0 ? (
              <select
                aria-label={tr("选择检查与讨论模型")}
                title={modelLabel ? tr("当前指定模型：{model}", { model: modelLabel }) : tr("跟随任务分流")}
                value={model}
                disabled={pulling}
                onChange={(event) => setModel(event.target.value)}
                className="h-7 max-w-[200px] min-w-0 rounded-lg border border-line bg-surface px-2 text-[11.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 disabled:opacity-50"
              >
                <option value="">{tr("跟随任务分流")}</option>
                {modelGroups.map((group) => (
                  <optgroup key={group.profileId} label={group.profileName}>
                    {group.options.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ) : null}

            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} loading={pulling} onClick={() => void runExtract()}>
              {tr("重新提取")}
            </Button>
            <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)}>
              {tr("编辑")}
            </Button>
            <Button size="sm" variant="ghost" className="text-danger hover:bg-surface-2/70" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmOpen(true)}>
              {tr("删除")}
            </Button>
          </div>
        </div>
      </section>

      {archive.generatedBy === "manual" ? (
        <Banner tone="plain" icon={<Pencil className="mt-0.5 size-3.5 shrink-0 text-ink-3" />}>
          {tr("你手动校订过这份档案。再提取时会留下你的改动，只补正文里新增的事实；若改的是事实，请顺手同步正文，免得被列为「待确认冲突」。")}
        </Banner>
      ) : null}

      {outdated ? (
        <Banner
          tone="warn"
          icon={<FileWarning className="size-4 shrink-0 text-gold" />}
          action={<Button size="sm" variant="secondary" loading={pulling} onClick={() => void runExtract()}>{tr("重新提取")}</Button>}
        >
          {tr("正文改过之后，这份档案可能已过期，建议重新提取。")}
        </Banner>
      ) : null}

      {archive.conflicts.length > 0 ? (
        <ConflictPanel
          conflicts={archive.conflicts}
          onBatch={() => startDiscussion("batch", archive.conflicts)}
          onOne={(conflict, index) => startDiscussion("single", [conflict], index)}
          onGuide={() => setGuideOpen(true)}
          tr={tr}
        />
      ) : null}

      <ArchiveBlocks archive={archive} tr={tr} />

      {inFloat ? null : editor}

      <ConfirmDialog
        danger
        open={confirmOpen}
        loading={removing}
        confirmText={tr("删除")}
        description={tr("「{title}」的档案会移除，正文不动；无法撤销。", { title: archive.chapterTitle })}
        title={tr("删除本章档案？")}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void dropArchive()}
      />

      <Sheet width={520} title={tr("冲突处理方式")} open={guideOpen} onClose={() => setGuideOpen(false)}>
        <div className="space-y-3.5 [&_*:focus-visible]:outline-none [&_*:focus-visible]:ring-2 [&_*:focus-visible]:ring-accent/50">
          <p className="text-[12px] leading-6 text-ink-2">
            {tr("两种处理都只做登记，不会自动改稿：")}
          </p>
          <button type="button" className={CHOICE_CARD} onClick={() => settleConflict("archive")}>
            <p className="text-[13px] font-medium text-ink">{tr("以档案为准")}</p>
            <p className="mt-1 text-[11.5px] leading-5 text-ink-3">
              {tr("后续按档案事实继续写，回头再改正文。")}
            </p>
          </button>
          <button type="button" className={CHOICE_CARD} onClick={() => settleConflict("chapter")}>
            <p className="text-[13px] font-medium text-ink">{tr("以正文为准")}</p>
            <p className="mt-1 text-[11.5px] leading-5 text-ink-3">
              {tr("请手动编辑档案，或改完正文后重新提取。")}
            </p>
          </button>
          <p className="text-[11px] leading-5 text-ink-3">
            {tr("冲突项只做标记与说明，数据以接口为准。")}
          </p>
        </div>
      </Sheet>
    </div>
  );
}
