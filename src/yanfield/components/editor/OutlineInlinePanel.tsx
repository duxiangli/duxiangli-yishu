"use client";

/**
 * 写作台左栏「章纲」面板（左栏只有 240–320px 宽）。
 *
 * 结构：本章章纲摘要卡 / 总纲摘要 / 按卷分组的章节列表（章纲覆盖圆点）。
 * 所有编辑都放进 FloatWindow，复用大纲工作台的三个编辑器：
 *   总纲 → NovelOutlinePanel；卷纲 → VolumePanel；本章章纲 → BlueprintEditor。
 * 同一时间只开一个浮窗；卷纲 / 章纲有未保存修改时，关闭或切换前先确认。
 */
import * as React from "react";
import { ArrowUpDown, ChevronDown, ChevronRight, FileText, Layers, PenLine } from "lucide-react";
import { Button, Card, ConfirmDialog, EmptyState, IconButton, Skeleton } from "@/components/ui/kit";
import { useApi, useDataChanged } from "@/lib/client/api";
import { toItems, toOne } from "@/lib/editor/normalize";
import { cn } from "@/lib/ui/cn";
import { useLocalStorageState } from "@/lib/ui/hooks";
import {
  BLUEPRINT_TENSION_LABEL,
  type BlueprintTension,
  type Chapter,
  type ChapterBlueprint,
  type Foreshadow,
  type NovelOutline,
  type Volume,
} from "@/lib/types";
import { useBlueprintIndex } from "@/components/outline/use-blueprint-index";
import {
  reindexChaptersByVolume,
  stripChapterNumber,
  useErrorToast,
} from "@/components/outline/form-kit";
import { BlueprintEditor } from "@/components/outline/BlueprintEditor";
import { NovelOutlinePanel } from "@/components/outline/NovelOutlinePanel";
import { VolumePanel } from "@/components/outline/VolumePanel";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { useT, type Translate } from "@/lib/i18n";
import { openReferenceWindow } from "./ReferenceWindows";

export interface OutlineInlinePanelProps {
  novelId: string;
  chapterId: string | null;
  onSelectChapter: (chapterId: string) => Promise<boolean>;
}

type PaneKind = "novel" | "tome" | "plan";

function refPhrase(episode: Pick<Chapter, "orderIndex" | "title">, t: Translate): string {
  return t("第 {n} 章 · {title}", {
    n: episode.orderIndex + 1,
    title: stripChapterNumber(episode.title),
  });
}

/** 章纲的一句话摘要：优先本章目标，其次冲突、情节节点、钩子。 */
function firstBlueprintLine(plan: ChapterBlueprint | undefined): string {
  if (!plan) return "";
  const raw = plan.goal || plan.conflict || plan.plotPoints[0] || plan.hooks[0] || "";
  return raw.trim();
}

function outlineDigest(synopsis: NovelOutline | null): string {
  if (!synopsis) return "";
  const ordered = [synopsis.premise, synopsis.theme, synopsis.mainPlot, synopsis.tone, synopsis.ending];
  for (const entry of ordered) {
    const text = entry?.trim();
    if (text) return text;
  }
  return "";
}

function partitionChapters(chapterRows: Chapter[], volumeRows: Volume[]) {
  const validIds = new Set(volumeRows.map((tome) => tome.id));
  const byVolume = new Map<string, Chapter[]>();
  const loose: Chapter[] = [];
  chapterRows.forEach((episode) => {
    if (episode.volumeId && validIds.has(episode.volumeId)) {
      const bucket = byVolume.get(episode.volumeId);
      if (bucket) bucket.push(episode);
      else byVolume.set(episode.volumeId, [episode]);
    } else {
      loose.push(episode);
    }
  });
  return { byVolume, loose };
}

function InlineBlock({
  heading,
  hint,
  action,
  children,
}: {
  heading: React.ReactNode;
  hint?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className='py-4 px-3.5 border-line border-b shrink-0'>
      <div className='gap-2 justify-between items-center flex mb-2'>
        <div className='gap-1.5 items-baseline min-w-0 flex'>
          <h3 className='text-ink-3 tracking-wide font-semibold text-[11.5px] shrink-0'>{heading}</h3>
          {hint ? <span className='text-ink-4 text-[10.5px] truncate min-w-0'>{hint}</span> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function QuietText({ children }: { children: React.ReactNode }) {
  return <p className='text-ink-4 leading-relaxed text-[11.5px]'>{children}</p>;
}

function EditAction({
  onClick,
  disabled = false,
  caption,
}: {
  onClick: () => void;
  disabled?: boolean;
  caption?: string;
}) {
  const translate = useT();
  const text = translate(caption ?? "编辑");
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={disabled}
      onClick={onClick}
      aria-label={text}
      className='hover:bg-accent-soft text-accent text-[11.5px] px-1.5 shrink-0 h-6'
    >
      {text}
    </Button>
  );
}

function TensionPill({ label, value }: { label: string; value: BlueprintTension }) {
  const translate = useT();
  const level = translate(BLUEPRINT_TENSION_LABEL[value]);
  const caption = translate(label);
  return (
    <span
      title={translate("{label}：{level}", { label: caption, level })}
      className='ring-line ring-1 text-ink-3 leading-4 text-[10px] px-1 rounded-[3px] shrink-0'
    >
      {caption} {level}
    </span>
  );
}

function OutlineChapterRow({ episode, current, plan, status, onSelect, onEdit, rowRef }: {
  episode: Chapter;
  current: boolean;
  plan: ChapterBlueprint | undefined;
  status?: "未保存" | "待审阅";
  onSelect: () => void;
  onEdit: () => void;
  rowRef?: React.Ref<HTMLDivElement>;
}) {
  const translate = useT();
  const gist = firstBlueprintLine(plan);
  const idTone = current ? "text-accent" : "text-ink-4";
  const nameTone = current ? "text-ink font-medium" : "text-ink-2";
  const dotTone = plan ? "bg-jade" : "bg-ink-4/50";
  const editTone = current
    ? "hover:text-accent text-accent"
    : "group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 hover:text-accent opacity-0 text-ink-4";
  return (
    <div ref={rowRef} className={cn('transition-colors rounded-md gap-0.5 items-start flex group', current ? "bg-accent-soft" : "hover:bg-surface-2")}>
      <button type="button" onClick={onSelect} aria-current={current ? "true" : undefined}
        title={translate("切换到 {ref}", { ref: refPhrase(episode, translate) })}
        className='focus-visible:ring-accent/40 focus-visible:ring-2 outline-none text-left py-2 px-2 rounded-md flex-1 min-w-0'>
        <span className='gap-1.5 items-center flex'>
          <span className={cn('tabular-nums text-[10.5px] text-right shrink-0 w-4', idTone)}>{episode.orderIndex + 1}</span>
          <span aria-hidden title={plan ? translate("已有章纲") : translate("还没有章纲")} className={cn('rounded-full shrink-0 size-1.5', dotTone)} />
          <span className={cn('text-[12.5px] truncate flex-1 min-w-0', nameTone)}>{stripChapterNumber(episode.title)}</span>
          {status ? <span className='text-ink-3 text-[10.5px] shrink-0'>{translate(status)}</span> : null}
        </span>
        {plan ? (
          <span className='pl-[22px] gap-1 items-center flex-wrap min-w-0 flex mt-1'>
            <TensionPill label="悬念" value={plan.suspense} />
            <TensionPill label="转折" value={plan.twist} />
            {gist ? <span title={gist} className='text-ink-4 text-[10.5px] truncate flex-1 min-w-[6em]'>{gist}</span> : null}
          </span>
        ) : null}
      </button>
      <IconButton label={translate("编辑本章章纲")} size="sm" onClick={onEdit} className={cn('transition-opacity shrink-0 size-6 mt-1 mr-1', editTone)}>
        <PenLine className='size-3' />
      </IconButton>
    </div>
  );
}

export function OutlineInlinePanel({ novelId: bookId, chapterId: selectedId, onSelectChapter: pickChapter }: OutlineInlinePanelProps) {
  const translate = useT();
  const bookKey = encodeURIComponent(bookId);
  const synopsisFeed = useApi<unknown>(`/api/outlines/novel/${bookKey}`);
  const volumeFeed = useApi<unknown>(`/api/volumes?novelId=${bookKey}`);
  const chapterFeed = useApi<unknown>(`/api/chapters?view=summary&novelId=${bookKey}`);
  const omenFeed = useApi<unknown>(`/api/foreshadows?novelId=${bookKey}`);

  const synopsis = toOne<NovelOutline>(synopsisFeed.data);
  const volumeList = React.useMemo(() => toItems<Volume>(volumeFeed.data), [volumeFeed.data]);
  const chapterList = React.useMemo(
    () => reindexChaptersByVolume(toItems<Chapter>(chapterFeed.data), volumeList),
    [chapterFeed.data, volumeList],
  );
  const foreshadowList = React.useMemo(
    () => toItems<Foreshadow>(omenFeed.data),
    [omenFeed.data],
  );

  const [reversed, setReversed] = useLocalStorageState<boolean>(`yanfield:editor:outline-desc:${bookId}`, false);
  const planIndex = useBlueprintIndex(bookId, chapterList);

  const [pane, setPane] = React.useState<PaneKind | null>(null);
  const [foldedPane, setFoldedPane] = React.useState(false);
  const [volumeDraftId, setVolumeDraftId] = React.useState<string | null>(null);
  const [chapterDraftId, setChapterDraftId] = React.useState<string | null>(null);
  const [unsavedPlanId, setUnsavedPlanId] = React.useState<string | null>(null);
  const [shutVolumes, setShutVolumes] = React.useState<Set<string>>(() => new Set<string>());

  const hasPendingRef = React.useRef(false);
  const queuedActionRef = React.useRef<(() => void) | null>(null);
  const [leavePrompt, setLeavePrompt] = React.useState(false);
  const currentRowRef = React.useRef<HTMLDivElement | null>(null);

  const reloadAll = React.useCallback(() => {
    void synopsisFeed.refresh();
    void volumeFeed.refresh();
    void chapterFeed.refresh();
    void omenFeed.refresh();
  }, [synopsisFeed.refresh, volumeFeed.refresh, chapterFeed.refresh, omenFeed.refresh]);

  useDataChanged(reloadAll);
  useErrorToast(synopsisFeed.error ?? volumeFeed.error ?? chapterFeed.error ?? omenFeed.error);

  const openedChapter = selectedId
    ? chapterList.find((episode) => episode.id === selectedId) ?? null
    : null;
  const draftChapter = chapterDraftId
    ? chapterList.find((episode) => episode.id === chapterDraftId) ?? null
    : null;
  const draftVolume = volumeDraftId
    ? volumeList.find((tome) => tome.id === volumeDraftId) ?? null
    : null;
  const openedBlueprint = selectedId ? planIndex.byChapter.get(selectedId) : undefined;
  const digest = React.useMemo(() => outlineDigest(synopsis), [synopsis]);
  const grouped = React.useMemo(
    () => partitionChapters(chapterList, volumeList),
    [chapterList, volumeList],
  );
  const looseCompleted = grouped.loose.reduce(
    (total, episode) => total + (planIndex.filled.has(episode.id) ? 1 : 0),
    0,
  );
  const awaitingFirstLoad =
    (chapterFeed.loading && chapterList.length === 0) || (volumeFeed.loading && volumeList.length === 0);

  let coverage: string | undefined;
  if (planIndex.total > 0) {
    coverage = planIndex.loading
      ? translate("统计中…")
      : translate("{filled}/{total} 章纲", {
          filled: planIndex.filled.size,
          total: planIndex.total,
        });
  }

  React.useEffect(() => {
    const volumeId = openedChapter?.volumeId;
    if (!volumeId) return;
    setShutVolumes((prev) => {
      if (!prev.has(volumeId)) return prev;
      const next = new Set(prev);
      next.delete(volumeId);
      return next;
    });
  }, [openedChapter]);

  React.useEffect(() => {
    currentRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedId, chapterList.length]);

  React.useEffect(() => {
    if (pane !== "tome" || volumeFeed.loading) return;
    if (volumeDraftId && volumeList.some((tome) => tome.id === volumeDraftId)) return;
    setVolumeDraftId(volumeList[0]?.id ?? null);
  }, [pane, volumeDraftId, volumeList, volumeFeed.loading]);

  const guardDirty = React.useCallback((next: () => void) => {
    if (hasPendingRef.current) {
      queuedActionRef.current = next;
      setLeavePrompt(true);
      return;
    }
    next();
  }, []);

  const onDirtyFlag = React.useCallback((dirty: boolean) => {
    hasPendingRef.current = dirty;
  }, []);

  const onPlanDirtyFlag = React.useCallback(
    (dirty: boolean) => {
      onDirtyFlag(dirty);
      setUnsavedPlanId(dirty ? chapterDraftId : null);
    },
    [chapterDraftId, onDirtyFlag],
  );

  const statusFor = (id: string): "未保存" | "待审阅" | undefined => {
    if (pane === "plan" && chapterDraftId === id && unsavedPlanId === id) return "未保存";
    if (planIndex.pending.has(id)) return "待审阅";
    return undefined;
  };

  const openedStatus = openedChapter
    ? statusFor(openedChapter.id) ?? (openedBlueprint ? undefined : "待写")
    : undefined;

  const dismissPane = React.useCallback(() => {
    guardDirty(() => {
      hasPendingRef.current = false;
      setFoldedPane(false);
      setPane(null);
    });
  }, [guardDirty]);

  const showNovelPane = () => {
    if (pane === "novel") {
      setFoldedPane(false);
      return;
    }
    guardDirty(() => {
      hasPendingRef.current = false;
      setFoldedPane(false);
      setPane("novel");
    });
  };

  const showVolumePane = (targetId: string | null) => {
    if (pane === "tome" && volumeDraftId === targetId) {
      setFoldedPane(false);
      return;
    }
    guardDirty(() => {
      hasPendingRef.current = false;
      setFoldedPane(false);
      setVolumeDraftId(targetId ?? volumeList[0]?.id ?? null);
      setPane("tome");
    });
  };

  const showBlueprintPane = (targetId: string) => {
    if (pane === "plan" && chapterDraftId === targetId) {
      setFoldedPane(false);
      return;
    }
    guardDirty(() => {
      hasPendingRef.current = false;
      setFoldedPane(false);
      setChapterDraftId(targetId);
      setPane("plan");
    });
  };

  const pickVolume = React.useCallback(
    (nextVolumeId: string) => {
      guardDirty(() => {
        hasPendingRef.current = false;
        setVolumeDraftId(nextVolumeId);
      });
    },
    [guardDirty],
  );

  const acceptLeave = () => {
    const queued = queuedActionRef.current;
    queuedActionRef.current = null;
    setLeavePrompt(false);
    queued?.();
  };

  const stayEditing = () => {
    queuedActionRef.current = null;
    setLeavePrompt(false);
  };

  const flipVolume = (volumeId: string) => {
    setShutVolumes((prev) => {
      const next = new Set(prev);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  };

  const paneOpen = pane !== null && (pane !== "plan" || draftChapter !== null);
  const paneTitle =
    pane === "novel"
      ? translate("总纲")
      : pane === "tome"
        ? draftVolume
          ? translate("卷纲 · {title}", { title: draftVolume.title })
          : translate("卷纲")
        : draftChapter
          ? translate("章纲 · {ref}", { ref: refPhrase(draftChapter, translate) })
          : translate("章纲");

  const volumeRefs = React.useMemo(
    () => chapterList.map((episode) => ({ id: episode.id, volumeId: episode.volumeId })),
    [chapterList],
  );

  const visibleVolumes = reversed ? [...volumeList].reverse() : volumeList;

  return (
    <div className='flex-col min-w-0 w-full min-h-0 h-full flex'>
      <Card padded={false} className='py-3 px-3.5 shrink-0 mt-3 mx-3'>
        <div className='gap-2 justify-between items-center flex'>
          <h3 className='text-ink-3 tracking-wide uppercase font-semibold text-[11px]'>{translate("本章章纲")}</h3>
          <div className='gap-1 items-center flex'>
            <button type="button" disabled={!openedChapter}
              className='disabled:opacity-40 hover:text-accent text-ink-3 text-[10.5px]'
              onClick={() => {
                if (!openedChapter) return;
                openReferenceWindow({ id: `outline:${openedChapter.id}`, kind: "outline", novelId: bookId, targetId: openedChapter.id, title: translate("章纲参考 · {title}", { title: openedChapter.title }) });
              }}>
              {translate("撕离")}
            </button>
            <EditAction caption="编辑" disabled={!openedChapter} onClick={() => { if (openedChapter) showBlueprintPane(openedChapter.id); }} />
          </div>
        </div>
        <div className='min-w-0 mt-1'>
          {selectedId === null ? (
            <QuietText>{translate("先选一个章节，再写这一章的章纲。")}</QuietText>
          ) : !openedChapter ? (
            chapterFeed.loading ? <Skeleton className='w-3/4 h-4' /> : <QuietText>{translate("当前章节不在列表里，可能已被删除。")}</QuietText>
          ) : (
            <div>
              <div className='gap-1.5 items-center flex'>
                <span aria-hidden className={cn('rounded-full shrink-0 size-1.5', openedBlueprint ? "bg-jade" : "bg-ink-4/50")} />
                <span title={refPhrase(openedChapter, translate)} className='text-ink-2 font-medium text-[12.5px] truncate flex-1 min-w-0'>
                  {stripChapterNumber(openedChapter.title)}
                </span>
                {openedStatus ? <span className='text-ink-3 text-[10.5px] shrink-0'>{translate(openedStatus)}</span> : null}
              </div>
              {openedBlueprint ? (
                <span className='pl-3 gap-1 flex-wrap flex mt-1'>
                  <TensionPill label="悬念" value={openedBlueprint.suspense} />
                  <TensionPill label="转折" value={openedBlueprint.twist} />
                </span>
              ) : null}
            </div>
          )}
        </div>
      </Card>

      <InlineBlock heading={translate("总纲")} action={<EditAction onClick={showNovelPane} />}>
        {synopsisFeed.loading && !synopsis ? (
          <Skeleton className='w-full h-3.5' />
        ) : digest ? (
          <p className='text-ink-2 leading-relaxed text-[12px] truncate' title={digest}>{digest}</p>
        ) : (
          <QuietText>{translate("还没有总纲，先定下这本书的一句话故事。")}</QuietText>
        )}
      </InlineBlock>

      <div className='overflow-y-auto flex-1 min-h-0 scroll-thin'>
        <div className='py-4 px-3.5'>
          <div className='gap-y-1 gap-x-2 justify-between items-center flex-wrap flex'>
            <h3 className='text-ink-3 tracking-wide uppercase font-semibold text-[11px] shrink-0'>{translate("分卷与章节")}</h3>
            <Button variant="ghost" size="sm" icon={<ArrowUpDown className='size-3' />} title={translate("切换正序/倒序")}
              onClick={() => setReversed((value) => !value)}
              className={cn('text-[11px] px-1.5 shrink-0 h-6', reversed ? "text-accent" : "text-ink-3")}>
              {translate(reversed ? "正序" : "倒序")}
            </Button>
          </div>
          {coverage ? <p className='text-ink-4 tabular-nums text-[10.5px] mb-2'>{coverage}</p> : null}
          {awaitingFirstLoad ? (
            <div className='space-y-1.5'>
              {[0, 1, 2, 3, 4, 5, 6].map((slot) => (
                <Skeleton key={slot} className={slot % 3 === 0 ? "w-full h-8" : "w-[85%] h-7"} />
              ))}
            </div>
          ) : chapterList.length === 0 ? (
            <EmptyState icon={<FileText className='size-5' />} title={translate("这本书还没有章节")}
              description={translate("先在目录里新建章节，再来这里写章纲。")} className='py-8 px-2' />
          ) : (
            <div className='space-y-4'>
              {visibleVolumes.map((tome) => {
                const members = grouped.byVolume.get(tome.id) ?? [];
                const listed = reversed ? [...members].reverse() : members;
                const open = !shutVolumes.has(tome.id);
                const completed = members.reduce((total, episode) => total + (planIndex.filled.has(episode.id) ? 1 : 0), 0);
                const countLabel = translate("{n} 章", { n: members.length, count: members.length });
                return (
                  <section key={tome.id}>
                    <div className='hover:bg-surface-2 transition-colors pl-0.5 rounded-md gap-0.5 items-center flex'>
                      <button type="button" onClick={() => flipVolume(tome.id)} aria-expanded={open}
                        title={open ? translate("收起本卷章节") : translate("展开本卷章节")}
                        className='focus-visible:ring-accent/40 focus-visible:ring-2 outline-none text-left py-1 px-1 rounded-md gap-1 items-center flex-1 min-w-0 flex'>
                        {open ? <ChevronDown className='text-ink-4 shrink-0 size-3' /> : <ChevronRight className='text-ink-4 shrink-0 size-3' />}
                        <span className='text-ink-2 font-medium text-[12px] truncate flex-1 min-w-0'>{tome.title}</span>
                        <span title={translate("本卷 {n} 章，其中 {filled} 章已有章纲", { n: members.length, filled: completed })}
                          className='text-ink-4 tabular-nums text-[10.5px] shrink-0'>{countLabel}</span>
                      </button>
                      <Button variant="ghost" size="sm" className='hover:text-accent text-ink-3 text-[11px] px-1.5 shrink-0 h-6' onClick={() => showVolumePane(tome.id)}>
                        {translate("卷纲")}
                      </Button>
                    </div>
                    {tome.summary.trim() ? (
                      <p title={tome.summary} className='text-ink-4 leading-4 text-[10.5px] truncate mr-1 ml-[18px] mb-1'>{tome.summary}</p>
                    ) : null}
                    {!open ? null : members.length === 0 ? (
                      <p className='text-ink-4 text-[11px] py-1 px-3'>{translate("本卷还没有章节。")}</p>
                    ) : (
                      <div className='space-y-0.5 mt-1'>
                        {listed.map((episode) => (
                          <OutlineChapterRow key={episode.id} episode={episode} current={episode.id === selectedId}
                            plan={planIndex.byChapter.get(episode.id)} status={statusFor(episode.id)}
                            onSelect={() => pickChapter(episode.id)} onEdit={() => showBlueprintPane(episode.id)}
                            rowRef={episode.id === selectedId ? currentRowRef : undefined} />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}

              {grouped.loose.length > 0 ? (
                <section>
                  <div className='hover:bg-surface-2 transition-colors py-1 pr-0.5 pl-1 rounded-md gap-1.5 items-center flex'>
                    <Layers className='text-ink-4 shrink-0 size-3' />
                    <span className='text-ink-2 font-medium text-[12px] truncate flex-1 min-w-0'>{translate("未分卷")}</span>
                    <span title={translate("未分卷 {n} 章，其中 {filled} 章已有章纲", { n: grouped.loose.length, filled: looseCompleted })}
                      className='text-ink-4 tabular-nums text-[10.5px] shrink-0'>
                      {translate("{n} 章", { n: grouped.loose.length, count: grouped.loose.length })}
                    </span>
                    <Button variant="ghost" size="sm" className='hover:text-accent text-ink-3 text-[11px] px-1.5 shrink-0 h-6' onClick={() => showVolumePane(null)}>
                      {translate("分卷")}
                    </Button>
                  </div>
                  <div className='space-y-0.5 mt-1'>
                    {(reversed ? [...grouped.loose].reverse() : grouped.loose).map((episode) => (
                      <OutlineChapterRow key={episode.id} episode={episode} current={episode.id === selectedId}
                        plan={planIndex.byChapter.get(episode.id)} status={statusFor(episode.id)}
                        onSelect={() => pickChapter(episode.id)} onEdit={() => showBlueprintPane(episode.id)}
                        rowRef={episode.id === selectedId ? currentRowRef : undefined} />
                    ))}
                  </div>
                </section>
              ) : null}

              {volumeList.length === 0 && grouped.loose.length > 0 ? (
                <p className='text-ink-4 leading-relaxed text-[10.5px] px-1'>{translate("还没有分卷；可以在“分卷”里新建卷，把章节归到卷下。")}</p>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <FloatWindow open={paneOpen} title={paneTitle} minimized={foldedPane} onMinimizedChange={setFoldedPane} onClose={dismissPane}>
        {pane === "novel" ? (
          <div className='py-4 px-5'>
            <NovelOutlinePanel novelId={bookId} outline={synopsis ?? undefined} loading={synopsisFeed.loading} error={synopsisFeed.error}
              onSaved={(saved) => synopsisFeed.setData(saved)} onRetry={() => void synopsisFeed.refresh()} onDirtyChange={onDirtyFlag} />
          </div>
        ) : null}
        {pane === "tome" ? (
          <div className='py-4 px-5'>
            <VolumePanel novelId={bookId} volumes={volumeList} chapters={volumeRefs} selectedVolumeId={volumeDraftId}
              onSelectVolume={pickVolume} onVolumesChanged={() => { void volumeFeed.refresh(); void chapterFeed.refresh(); }}
              onDirtyChange={onDirtyFlag} loading={volumeFeed.loading} />
          </div>
        ) : null}
        {pane === "plan" && draftChapter ? (
          <div className='py-4 px-5'>
            <BlueprintEditor key={draftChapter.id} novelId={bookId} chapter={draftChapter} chapters={chapterList}
              foreshadows={foreshadowList} onWrite={() => { void pickChapter(draftChapter.id); }} onDirtyChange={onPlanDirtyFlag} />
          </div>
        ) : null}
      </FloatWindow>

      <ConfirmDialog open={leavePrompt} title={translate("放弃未保存的修改？")}
        description={translate("当前编辑器里还有没保存的内容，继续操作会丢失这些修改。")}
        confirmText={translate("放弃修改")} cancelText={translate("继续编辑")} danger onConfirm={acceptLeave} onClose={stayEditing} />
    </div>
  );
}
