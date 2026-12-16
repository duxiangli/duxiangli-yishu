"use client";
import * as React from "react";
import { BookOpen, Bookmark, Check, ChevronDown, CircleAlert, FolderOpen, Loader2, MapPin, MapPinned, RotateCcw, SplitSquareVertical, User, Wand2 } from "lucide-react";
import { DiffReview } from "@/components/diff/DiffReview";
import { MaterialPreview } from "@/components/cards/MaterialPreview";
import { Button, ConfirmDialog, Markdown, Sheet, useToast } from "@/components/ui/kit";
import { apiGet, apiPatch, notifyDataChanged, useDataChanged } from "@/lib/client/api";
import { copyText } from "@/lib/ui/clipboard";
import { countWords, stripHtml } from "@/lib/ui/cn";
import { entityTone } from "@/lib/ui/entity-tone";
import { textToInsertHtml, useEditorBridge } from "@/lib/editor/bridge";
import { handToAssistant } from "@/lib/editor/hand-off";
import { diffBlocks, diffInline, splitBlocks } from "@/lib/diff/blocks";
import { chapterReviewSections } from "@/lib/editor/agent-review";
import { AGENT_COMMIT_CHANGED, AGENT_UPDATED, broadcastRun, commitAgent, isAgentCommitting, openAgentReview } from "@/lib/ai/agent/client";
import { displayAgentReply } from "@/lib/ai/agent/reply";
import { buildAuditPatchOnlyScenePack, parseAuditAttribution } from "@/lib/ai/agent/audit-attribution";
import { shouldOfferSkipReadPatchCommit } from "@/lib/ai/agent/patch-only-request";
import { diagnoseAiError } from "@/lib/ai/error-diagnosis";
import { agentLinkField, agentLinkKey } from "@/lib/ai/agent/links";
import { ENTITY_LABEL, FIELD_LABEL, isChapterOperation, type AgentChange, type AgentReference, type AgentRun, type AgentThought } from "@/lib/ai/agent/types";
import { t, useT } from "@/lib/i18n";
import { BLUEPRINT_TENSION_LABEL } from "@/lib/types";
import { AgentProgress } from "./AgentProgress";
import { AgentReply } from "./AgentReply";
import { ThinkingPreview } from "./ThinkingPreview";

/** 诊断改稿交接纪律：随 scenePackText 一并交给续跑轮次，禁止复述前章与补丁腔。 */
const AUDIT_PATCH_ONLY_DISCIPLINE = `【改稿纪律】
1) 每条建议都只通过 propose_text_patch 提交补丁；不要在回复里直接输出修订后的正文（那会被当成续写追加到章节末尾）。
2) anchorQuote 必填：填该段原文中要替换的精确片段，纯正文原文，不要带 [P1] 编号；replacementText 只放修改后的纯小说正文，不要夹杂 Markdown 或修改说明；reason 填一句简短理由。
3) 尽量同时填写 paragraphIndex（对应正文 [P1]、[P2] 编号，从 1 开始），并保证 anchorQuote 确实出自该段。
4) 不要整章重写，不要改动报告未提到的事实与锁金句；确实无法定位的条目直接跳过并在回复中说明，不要硬改。
5) 【因果反推自检】每次调用 propose_text_patch 修改人物对白、反应或推论前，必须反推：仅凭该角色当下目击与已知信息（不开上帝视角），正常人能否自然得出该结论？若推不出，禁止提交该补丁。
6) 【禁止套壳硬拗，允许主动跳过】严禁为了迁就局部数字或硬保原句骨架，编造违背生活常识的强行圆场；若某条诊断的局部改写必然导致因果断裂，或存在互斥多方案且作者未指定取舍，必须跳过该条，并在最终总结中简要列出未改条目与需作者拍板的前提。
7) 【紧邻前章禁复述 / 禁补丁腔】严禁在当前章用长段旁白复述紧邻上一章（N-1 章）已经正面演出的情节；严禁出现「早在……之时就」「众人/满船亲眼瞧见」「其实先前早已……」这类替读者背不在场证明的解释性补丁腔，也禁止用破折号硬塞注脚。若确需承接前章人物或场景，只允许用极短定语或自然动作一笔带过（如「王疤脸留下的那两个表亲」），且必须严格沿用前章已用器物、称谓与术语（前章用「搭板」则严禁擅改为「跳板」）。拿不准前章是否已演出时，先读上一章最新正文确认，不得凭旧摘要或旧记忆档案下判断。
8) 【行文减法与去 AI 强调】减法优先，把事写平：只改错漏的事实、数字或因果，不得借机润色加戏或凭空拉长句子，改完先做减法删冗余修饰。禁加重副词与全称叠词（约束旁白与动作描写）：动词、数量词和转折前避免替读者使劲的加重词（生生/硬生生/活生生/死死/狠狠/重重/硬是/彻底/足足/整整/竟然/居然/竟/堪堪/早已/立刻）与全称叠词（句句/字字/寸寸/一寸寸/步步/声声）；自检标准是遮掉该词后动作、数字或事实没有缺损就删，人物对白里合乎身份的自然口语不强删。禁凹造型微动作与假狠话：禁用「缩了半寸/顿了半拍/指节发白/喉结滚动/扯了扯嘴角」类镜头微表情充数，禁造工整对仗的警句狠话、禁句中解释性破折号插播背景、禁段尾点题升华句。`;

const ENTITY_ICON = { character: User, location: MapPinned, world: MapPin, foreshadow: Bookmark };

type RunContinueOptions = {
  patchOnly?: boolean;
  skipReadTools?: boolean;
  autoSend?: boolean;
  scenePackText?: string;
  chapterId?: string | null;
  originalPrompt?: string;
};

type RunContinueHandler = (text: string, runId: string, options?: RunContinueOptions) => void;

/* ------------------------------ 字段格式化 ------------------------------ */

function plainText(value: unknown): string {
  if (value === null || value === undefined || value === "") return t("未填写");
  if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\n");
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

function tensionText(value: unknown): string {
  if (value === "low" || value === "medium" || value === "high") return t(BLUEPRINT_TENSION_LABEL[value]);
  return plainText(value);
}

function sceneText(value: unknown): string {
  if (!Array.isArray(value) || !value.length) return t("未填写");
  return value
    .map((item, index) => {
      const plan = item as Partial<import("@/lib/types").ScenePlan> | null;
      const head = plan?.title || t("场景 {index}", { index: index + 1 });
      const extras = [
        plan?.summary,
        plan?.purpose && `${t("场景目的")} · ${plan.purpose}`,
        Array.isArray(plan?.characters) && plan.characters.length && `${t("角色")} · ${plan.characters.join(t("、"))}`,
        plan?.location && `${t("地点")} · ${plan.location}`,
        plan?.emotion && `${t("情绪")} · ${plan.emotion}`,
      ];
      return [head, ...extras.filter(Boolean)].join("\n");
    })
    .join("\n\n");
}

function evidenceOrigin(run: AgentRun, item: NonNullable<AgentChange["evidence"]>[number]): string {
  if (!item.candidate) return t("已有正文");
  const source = run.changes.find((delta) => delta.id === item.sourceId);
  if (source?.state === "applied") {
    const savedText = stripHtml(String(source.saved?.content ?? source.after.content ?? ""));
    return savedText.includes(item.quote) ? t("本轮正文") : t("未采用的候选正文");
  }
  if (stripHtml(String(source?.before?.content ?? "")).includes(item.quote)) return t("已有正文");
  if (source?.state === "reverted") return t("已撤回正文");
  if (source?.state === "rejected") return t("已丢弃正文");
  return t("待确认正文");
}

/* ------------------------------ 主组件 ------------------------------ */

export function AgentRunCard({
  runId,
  novelId,
  initial,
  thought,
  liveReply,
  streaming,
  disabled = false,
  onContinue,
}: {
  runId: string;
  novelId: string;
  initial?: AgentRun;
  thought?: AgentThought;
  liveReply?: string;
  streaming?: boolean;
  disabled?: boolean;
  onContinue?: RunContinueHandler;
}) {
  const tr = useT();
  const { toast } = useToast();
  const bridge = useEditorBridge();
  const materialDetailsId = React.useId();
  const materialButtons = React.useRef<Record<string, HTMLButtonElement | null>>({});
  const chapterActionButtons = React.useRef<Record<string, HTMLButtonElement | null>>({});

  const [run, setRun] = React.useState<AgentRun | undefined>(initial);
  const [error, setError] = React.useState("");
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [openMaterial, setOpenMaterial] = React.useState<string | null>(null);
  const [confirmBox, setConfirmBox] = React.useState<{ op: "delete" | "discard"; changes: AgentChange[] } | null>(null);
  const [picked, setPicked] = React.useState<Record<string, boolean>>({});
  const [fields, setFields] = React.useState<Record<string, string[]>>({});
  const [localBusy, setLocalBusy] = React.useState(false);
  const [saving, setSaving] = React.useState(() => isAgentCommitting(runId));
  const [logOpen, setLogOpen] = React.useState(false);
  const [logTab, setLogTab] = React.useState<"steps" | "sources">("steps");
  const [compareReview, setCompareReview] = React.useState<{ scope: "selection" | "chapter"; beforeHtml: string; afterHtml: string } | null>(null);
  const busy = localBusy || saving;

  const running = run?.status === "running";
  const validationStopped = run?.stoppedOnValidation || Boolean(run?.summary.startsWith("同一条改动连续两次没有通过校验"));
  const summary = displayAgentReply(validationStopped ? "" : run?.summary ?? "").split("\n").map((line) => tr(line)).join("\n");
  const liveText = liveReply?.trimStart() ?? "";
  const reply = liveText || (!running || run?.answering ? summary : "");
  const completedThoughts = React.useMemo(
    () => run?.thoughts?.map((entry) => entry.text.trim()).filter(Boolean).join("\n\n") ?? "",
    [run?.thoughts],
  );
  const thinking = Boolean(streaming && running && (thought || (!run!.steps.length && !completedThoughts && !reply)));
  const settled = !running;

  const receive = React.useCallback(
    (value: AgentRun) => setRun((current) => (!current || current.id !== value.id || value.updatedAt >= current.updatedAt ? { ...value } : current)),
    [],
  );
  const refresh = React.useCallback(() => {
    void apiGet<AgentRun>(`/api/ai/agent/${runId}?novelId=${encodeURIComponent(novelId)}`).then(receive).catch((cause) => setError(cause.message));
  }, [runId, novelId, receive]);

  React.useLayoutEffect(() => {
    if (initial) receive(initial);
  }, [initial, receive]);
  React.useEffect(() => {
    if (!initial) refresh();
  }, [initial, refresh]);
  React.useEffect(() => {
    const onUpdated = (event: Event) => {
      const value = (event as CustomEvent<AgentRun>).detail;
      if (value.id === runId) receive(value);
    };
    window.addEventListener(AGENT_UPDATED, onUpdated);
    return () => window.removeEventListener(AGENT_UPDATED, onUpdated);
  }, [runId, receive]);
  React.useEffect(() => {
    const onCommit = () => setSaving(isAgentCommitting(runId));
    onCommit();
    window.addEventListener(AGENT_COMMIT_CHANGED, onCommit);
    return () => window.removeEventListener(AGENT_COMMIT_CHANGED, onCommit);
  }, [runId]);
  useDataChanged(refresh, ["agent"]);
  React.useEffect(() => {
    if (run?.status !== "running" || disabled) return;
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [run?.status, disabled, refresh]);

  const mutate = async (action: () => Promise<AgentRun>) => {
    if (busy) return;
    setLocalBusy(true);
    setError("");
    try {
      const result = await action();
      setRun(result);
      broadcastRun(result);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tr("操作失败");
      setError(message);
      toast({ title: tr("改动未应用"), description: message, tone: "error" });
    } finally {
      setLocalBusy(false);
    }
  };

  if (!run) {
    return (
      <div className='text-ink-3 text-[12px] mt-3'>
        {error || tr("正在读取任务…")}
        {error ? <Button size="sm" onClick={refresh}>{tr("重试")}</Button> : null}
      </div>
    );
  }

  const pending = run.changes.filter((delta) => delta.state === "pending");
  const ordinaryPending = pending.some((delta) => !isChapterOperation(delta));
  const showBatchApply = ordinaryPending || pending.length > 1;
  const applied = run.changes.filter((delta) => delta.state === "applied");
  const live = run.changes.filter((delta) => delta.state !== "rejected" && delta.state !== "reverted");
  const materials = live.filter((delta) => delta.kind !== "chapter");
  const chapters = live.filter((delta) => delta.kind === "chapter");
  const discussion = run.status === "complete" && !run.changes.length && !run.error;
  const reviewMaterial = materials.find((delta) => delta.id === openMaterial);

  const blocked = (delta: AgentChange) =>
    Boolean(
      (delta.chapterDirectory?.kind === "delete" && delta.chapterDirectory.blockers.length) ||
      (delta.chapterPair?.kind === "merge" && delta.chapterPair.blockers.length),
    );
  const isPicked = (delta: AgentChange) => !blocked(delta) && (picked[delta.id] ?? !delta.evidence?.length);
  const selected = pending.filter(isPicked);

  const commitEdits = (changes: AgentChange[]) =>
    mutate(async () => {
      const result = await commitAgent(run, { selections: changes.map((delta) => ({ id: delta.id, fields: fields[delta.id] })) }, bridge);
      const target = result.changes.find(
        (delta) => changes.some((item) => item.id === delta.id) && delta.kind === "chapter" && delta.op !== "delete" && delta.state === "applied",
      );
      const targetId = target?.appliedId || target?.targetId;
      if (targetId) window.dispatchEvent(new CustomEvent("yanfield:agent-navigate", { detail: { kind: "chapter", id: targetId } }));
      return result;
    });

  const commitSelection = (changes: AgentChange[]) => {
    if (changes.some((delta) => delta.op === "delete" || delta.chapterPair?.kind === "merge")) {
      setConfirmBox({ op: "delete", changes });
    } else {
      void commitEdits(changes);
    }
  };

  const jumpTo = (kind: AgentReference["kind"], id: string) => {
    window.dispatchEvent(new CustomEvent("yanfield:agent-navigate", { detail: { kind, id, novelId: run.novelId } }));
  };

  const openTarget = (target: AgentReference & { changeId?: string }) => {
    const candidate = run.changes.find((delta) => delta.id === (target.changeId || target.id));
    if (candidate && isChapterOperation(candidate)) {
      setLogOpen(false);
      window.requestAnimationFrame(() => chapterActionButtons.current[candidate.id]?.focus());
      return;
    }
    if (candidate && (!candidate.appliedId || candidate.op === "delete")) {
      if (candidate.kind === "chapter") {
        openAgentReview(run, candidate.id);
        return;
      }
      if (!materials.includes(candidate)) return;
      setLogOpen(false);
      setOpenMaterial(candidate.id);
      window.requestAnimationFrame(() => materialButtons.current[candidate.id]?.focus());
      return;
    }
    jumpTo(target.kind, candidate?.appliedId || target.id);
  };

  const refChip = (target: AgentReference & { changeId?: string }) => {
    const Icon = ENTITY_ICON[target.kind as keyof typeof ENTITY_ICON] ?? BookOpen;
    return (
      <button
        key={target.kind + target.id}
        type="button"
        title={tr("{kind} · {title}", { kind: tr(ENTITY_LABEL[target.kind]), title: target.title })}
        onClick={() => openTarget(target)}
        className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors hover:brightness-95 focus-visible:outline-accent ${entityTone(target.kind)}`}
      >
        <Icon aria-hidden className='shrink-0 size-3' />
        <span className='truncate'>{target.title}</span>
        <span className='opacity-70 text-[9px] shrink-0'>{tr(ENTITY_LABEL[target.kind])}</span>
      </button>
    );
  };

  const changeStateLabel = (delta: AgentChange) =>
    delta.state === "applied" ? tr("已应用") : delta.state === "reverted" ? tr("已撤回") : delta.state === "rejected" ? tr("已丢弃") : delta.before ? tr("修改") : tr("新建");

  const chapterProseCard = (delta: AgentChange) => {
    const isPending = delta.state === "pending";
    const afterWords = countWords(String(delta.after.content || ""));
    const beforeWords = delta.before ? countWords(String(delta.before.content || "")) : 0;
    const diffCount = beforeWords ? afterWords - beforeWords : afterWords;
    const open = expanded === delta.id;
    return (
      <div key={delta.id} className='py-4 px-4 border-line/70 border-t'>
        <div className='gap-2 items-center flex'>
          {isPending
            ? <input aria-label={tr("选择{title}", { title: delta.title })} type="checkbox" checked={isPicked(delta)} disabled={busy || running || disabled} onChange={(event) => setPicked((prev) => ({ ...prev, [delta.id]: event.target.checked }))} />
            : <Check className='text-jade size-3' />}
          <button type="button" className='text-ink tracking-[0.035em] text-[16px] font-serif text-left truncate flex-1 min-w-0' onClick={() => setExpanded(open ? null : delta.id)}>
            {delta.title || tr("章节正文")}
          </button>
          <span className='text-ink-3 text-[10px] shrink-0'>{changeStateLabel(delta)}</span>
        </div>
        <div className='text-ink-4 text-[10px] justify-between items-center flex my-2'>
          <span>{run.model}</span>
          <span className='tabular-nums'>
            {beforeWords ? tr("{before} → {after} 字", { before: beforeWords, after: afterWords }) : tr("{count} 字", { count: afterWords })}
            {beforeWords ? tr("（{delta}）", { delta: `${diffCount > 0 ? "+" : ""}${diffCount}` }) : ""}
          </span>
        </div>
        <p className={`whitespace-pre-wrap font-serif text-[14px] leading-[2] text-ink-2 ${open ? "" : "line-clamp-5"}`}>{stripHtml(String(delta.after.content || ""))}</p>
        <button type="button" className='text-ink-3 text-[11px] gap-1 justify-center items-center w-full flex my-2' onClick={() => setExpanded(open ? null : delta.id)}>
          <ChevronDown className='size-3' />{open ? tr("收起") : tr("展开全文")}
        </button>
        {delta.state === "applied" && (
          <Button className='hover:bg-accent/10 text-accent py-2 bg-accent/5 border-accent/20 justify-center w-full' size="sm" variant="secondary" icon={<BookOpen className='size-3' />} disabled={running || busy || disabled}
            onClick={() => openTarget({ kind: "chapter", id: delta.appliedId || delta.targetId || delta.id, title: delta.title, changeId: delta.id })}>
            {tr("打开正文 · 继续编辑")}
          </Button>
        )}
        <Button className='justify-center w-full mt-1' size="sm" variant={isPending ? "secondary" : "ghost"} disabled={running || busy || disabled} onClick={() => openAgentReview(run, delta.id)}>
          {isPending ? tr("在正文中审阅改动") : tr("查看历史改动")}
        </Button>
      </div>
    );
  };

  const chapterOpsCard = (delta: AgentChange) => {
    const split = delta.chapterSplit;
    const action = delta.chapterDirectory;
    const pair = delta.chapterPair;
    const batch = delta.chapterBatch;
    const isPending = delta.state === "pending";
    const isBlocked = blocked(delta);
    const nextTitle = typeof delta.after.title === "string" ? delta.after.title : null;
    const heading = split ? tr("拆章 · {title}", { title: delta.title })
      : batch ? tr("批量整理章节")
        : pair?.kind === "merge" ? tr("合并章节")
          : pair?.kind === "transfer" ? tr("跨章移动段落")
            : action?.kind === "delete" ? tr("准备删除章节「{title}」", { title: delta.title })
              : action?.kind === "move" ? tr("移动章节「{title}」", { title: delta.title })
                : tr("重命名章节「{title}」", { title: delta.title });
    const applyLabel = split ? tr("应用拆章")
      : pair?.kind === "merge" ? tr("应用合并")
        : pair?.kind === "transfer" ? tr("应用段落移动")
          : tr("应用此项");
    const stateText = delta.state === "applied" ? tr("已应用") : delta.state === "reverted" ? tr("已撤回") : tr("已丢弃");
    return (
      <div key={delta.id} className='text-[12px] py-4 px-4 border-line/70 border-t space-y-2'>
        <div className='gap-2 items-center flex'>
          {isPending && showBatchApply && (
            <input type="checkbox" aria-label={tr("选择{title}", { title: delta.title })} checked={isPicked(delta)} disabled={busy || running || disabled || isBlocked}
              onChange={(event) => setPicked((value) => ({ ...value, [delta.id]: event.target.checked }))} />
          )}
          <span className='font-medium break-words flex-1 min-w-0'>{heading}</span>
          {!isPending && <span className='text-ink-3 shrink-0'>{stateText}</span>}
        </div>

        {split && (
          <>
            <p className='text-ink-3 break-words'>
              {tr(split.existing ? "截短原章，保留已有章节「{title}」并放在原章之后。" : "截短原章，并在其后插入新章「{title}」。", { title: split.title })}
            </p>
            <details className='space-y-2'>
              <summary className='text-accent cursor-pointer'>{tr("查看拆章正文")}</summary>
              <p className='text-ink-3'>{tr("原章保留的正文")}</p>
              <div className='font-serif p-2 bg-surface-2 rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-56 scroll-thin'>{stripHtml(String(delta.after.content))}</div>
              <p className='text-ink-3'>{split.existing ? tr("已有后半章的正文") : tr("移到下一章的正文")}</p>
              <div className='font-serif p-2 bg-surface-2 rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-56 scroll-thin'>{stripHtml(split.existing?.content ?? split.content)}</div>
            </details>
          </>
        )}

        {batch && (
          <>
            {batch.orderBefore.some((entry, index) => entry.id !== batch.orderAfter[index].id) && (
              <details className='space-y-2'>
                <summary className='text-accent cursor-pointer'>{tr("查看目录顺序")}</summary>
                <p className='text-ink-3'>{tr("原顺序")}</p>
                <ol className='pl-5 space-y-1 list-decimal'>{batch.orderBefore.map((entry) => <li key={entry.id} className='break-words'>{batch.titles[entry.id]}</li>)}</ol>
                <p className='text-ink-3'>{tr("新顺序")}</p>
                <ol className='pl-5 space-y-1 list-decimal'>
                  {batch.orderAfter.map((entry) => (
                    <li key={entry.id} className='break-words'>{batch.entries.find((edit) => edit.before.id === entry.id)?.after.title ?? batch.titles[entry.id]}</li>
                  ))}
                </ol>
              </details>
            )}
            {batch.entries.map((entry) => (
              <details key={entry.before.id} className='space-y-1'>
                <summary className='text-accent break-words cursor-pointer'>{entry.before.title}</summary>
                {entry.after.title !== undefined && <p className='break-words'>{tr("新标题为「{title}」。", { title: entry.after.title })}</p>}
                {entry.after.summary !== undefined && <FieldChange before={entry.before.summary} after={entry.after.summary} wholeValue />}
                {entry.proseBase !== undefined && (
                  <div className='overflow-y-auto space-y-2 max-h-44 scroll-thin'>
                    {diffBlocks(entry.before.content, entry.proseBase).items.map((block) => (
                      <FieldChange key={block.id} before={block.beforeText} after={block.afterText} />
                    ))}
                  </div>
                )}
                {entry.duplicateIn && (
                  <>
                    <p className='text-ink-3'>{tr("截去 {count} 段重复章尾，原文已保留在「{title}」。", { count: entry.removedBlocks, title: entry.duplicateIn?.title })}</p>
                    <div className='font-serif p-2 bg-surface-2 rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-44 scroll-thin'>
                      {stripHtml(entry.removedText ?? entry.before.content.slice(entry.after.content?.length))}
                    </div>
                  </>
                )}
                {entry.transitions?.start && <p className='break-words'>{tr("章首过渡：{text}", { text: entry.transitions.start })}</p>}
                {entry.transitions?.end && <p className='break-words'>{tr("章尾过渡：{text}", { text: entry.transitions.end })}</p>}
              </details>
            ))}
          </>
        )}

        {pair && (
          <>
            <p className='text-ink-3 break-words'>
              {tr(pair.kind === "merge"
                ? "把「{second}」接到「{first}」末尾，合并后移除「{second}」。"
                : "从「{first}」移出段落，并插入「{second}」。", { first: delta.title, second: pair.second.title })}
            </p>
            {pair.kind === "merge" && pair.firstLinks.length > 0 && (
              <p className='text-ink-3'>{tr("前章保留这些关联，档案会标记为待更新。{items}", { items: pair.firstLinks.map((item) => tr(item)).join(tr("、")) })}</p>
            )}
            {pair.kind === "merge" && isBlocked && (
              <p className='text-danger'>{tr("后章的这些关联需要先处理。{items}", { items: pair.blockers.map((item) => tr(item)).join(tr("、")) })}</p>
            )}
            <details className='space-y-2'>
              <summary className='text-accent cursor-pointer'>{tr(pair.kind === "merge" ? "查看拼接位置" : "查看两章改动")}</summary>
              <p className='text-ink-3 break-words'>
                {pair.kind === "merge" ? tr("拼接前的正文 · {title}", { title: delta.title }) : tr("移动后的正文 · {title}", { title: delta.title })}
              </p>
              <div className='font-serif p-2 bg-surface-2 rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-44 scroll-thin'>
                {stripHtml(String(pair.kind === "merge" ? delta.before?.content ?? "" : delta.after.content)) || tr("正文为空")}
              </div>
              <p className='text-ink-3 break-words'>
                {pair.kind === "merge" ? tr("接在后面的正文 · {title}", { title: pair.second.title }) : tr("移动后的正文 · {title}", { title: pair.second.title })}
              </p>
              <div className='font-serif p-2 bg-surface-2 rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-44 scroll-thin'>
                {stripHtml(pair.kind === "merge" ? pair.moved : pair.nextContent) || tr("正文为空")}
              </div>
            </details>
          </>
        )}

        {action?.kind === "move" && (
          <p className='text-ink-3 break-words'>
            {tr(action.placement === "before" ? "移到「{title}」之前。" : "移到「{title}」之后。", { title: action.anchorTitle })}
          </p>
        )}
        {nextTitle && <p className='text-ink-3 break-words'>{tr("新标题为「{title}」。", { title: nextTitle })}</p>}
        {action?.kind === "delete" && isBlocked && (
          <p className='text-danger'>{tr("请先处理以下关联，再重新发起删除。{items}", { items: action.blockers.map((item) => tr(item)).join(tr("、")) })}</p>
        )}
        {batch && chapterReviewSections(delta).length > 0 && (
          <Button size="sm" variant="ghost" className='justify-center w-full' disabled={busy || disabled} onClick={() => openAgentReview(run, delta.id)}>
            {isPending ? tr("在正文中审阅改动") : tr("查看历史改动")}
          </Button>
        )}
        {isPending && (
          <div className='gap-2 items-center flex-wrap flex'>
            <button type="button" ref={(node) => { chapterActionButtons.current[delta.id] = node; }} className='hover:text-danger text-ink-3' disabled={busy || disabled}
              onClick={() => setConfirmBox({ op: "discard", changes: [delta] })}>
              {tr("丢弃此项")}
            </button>
            <Button size="sm" variant="primary" className='ml-auto' disabled={busy || disabled || isBlocked} onClick={() => commitSelection([delta])}>
              {applyLabel}
            </Button>
          </div>
        )}
      </div>
    );
  };

  const materialPill = (delta: AgentChange) => {
    const heading = delta.title || tr(ENTITY_LABEL[delta.kind]);
    const open = reviewMaterial?.id === delta.id;
    const Icon = ENTITY_ICON[delta.kind as keyof typeof ENTITY_ICON] ?? BookOpen;
    const status = delta.op === "delete"
      ? delta.state === "applied" ? tr("已删除") : tr("删除整条")
      : delta.state === "applied" ? tr("已应用") : delta.before ? tr("修改") : tr("新建");
    return (
      <div key={delta.id} className={`inline-flex max-w-full items-center rounded-md border ${entityTone(delta.kind)} ${open ? 'ring-current ring-1' : ""}`}>
        {delta.state === "pending" && (
          <input className='accent-current shrink-0 size-3 ml-2' aria-label={tr("选择{title}", { title: heading })} type="checkbox" checked={isPicked(delta)}
            disabled={busy || running || disabled} onChange={(event) => setPicked((prev) => ({ ...prev, [delta.id]: event.target.checked }))} />
        )}
        <button ref={(node) => { materialButtons.current[delta.id] = node; }} type="button" aria-expanded={open} aria-controls={materialDetailsId}
          className='focus-visible:outline-current focus-visible:-outline-offset-2 focus-visible:outline-2 hover:bg-current/5 font-medium text-[11px] text-left py-1 px-2 rounded-md gap-1.5 items-center min-w-0 min-h-7 inline-flex'
          title={tr("{kind} · {title}", { kind: `${status} · ${tr(ENTITY_LABEL[delta.kind])}`, title: heading })}
          onClick={() => setOpenMaterial(open ? null : delta.id)}>
          <Icon aria-hidden className='shrink-0 size-3' />
          <span className='truncate'>{heading}</span>
          {delta.state === "applied" && delta.op !== "delete" && <Check aria-hidden className='text-jade shrink-0 size-3' />}
          {delta.op === "delete" && <span className='text-danger text-[10px] shrink-0'>{status}</span>}
          <ChevronDown aria-hidden className={`size-3 shrink-0 opacity-65 ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
    );
  };

  const materialPane = (delta: AgentChange) => {
    const isPending = delta.state === "pending";
    const keys = Object.keys(delta.after);
    const chosen = fields[delta.id] ?? keys;
    const deleting = delta.op === "delete";
    const heading = delta.title || tr(ENTITY_LABEL[delta.kind]);
    const targetId = delta.appliedId || delta.targetId;
    const toggleField = (key: string) =>
      setFields((prev) => ({ ...prev, [delta.id]: chosen.includes(key) ? chosen.filter((item) => item !== key) : [...chosen, key] }));
    return (
      <div key={delta.id} className='py-3 px-3 border-line/60 border-t'>
        <div className='gap-2 items-center flex-wrap flex'>
          <span className='text-ink font-medium text-[13px] break-words min-w-0'>{heading}</span>
          <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] ${entityTone(delta.kind)}`}>{tr(ENTITY_LABEL[delta.kind])}</span>
          <span className='text-ink-4 text-[10px] shrink-0 ml-auto'>
            {delta.state === "applied" ? (deleting ? tr("已删除") : tr("已应用"))
              : delta.state === "reverted" ? tr("已撤回")
                : delta.state === "rejected" ? tr("已丢弃")
                  : deleting ? <span className='text-danger'>{tr("删除整条")}</span> : delta.before ? tr("修改") : tr("新建")}
          </span>
        </div>
        {delta.reason && !run.request.includes(delta.reason) && <p className='text-ink-3 leading-relaxed text-[11px] mt-1.5'>{delta.reason}</p>}
        {deleting ? (
          <div className='opacity-80 p-2.5 bg-danger/[0.03] border-danger/20 border rounded-lg mt-2'>
            <MaterialPreview kind={delta.kind as "character" | "world" | "location" | "foreshadow"} fields={delta.before ?? {}} showTitle={false} />
          </div>
        ) : (
          <div className='pr-1 overflow-y-auto space-y-2.5 max-h-80 mt-2.5 scroll-thin'>
            {keys.map((key) => {
              const relation = agentLinkField(delta.kind, key);
              const label = relation?.label ?? FIELD_LABEL[key];
              const format = relation
                ? (value: unknown) => {
                    if (typeof value !== "string" || !value) return tr("未填写");
                    return run.linkTitles?.[agentLinkKey(relation.kind, value)] ?? tr("未找到此资料");
                  }
                : key === "scenes" ? sceneText
                  : key === "suspense" || key === "twist" ? tensionText : plainText;
              return (
                <div key={key}>
                  <label className='text-ink-3 text-[10.5px] gap-1.5 items-center flex mb-1'>
                    {isPending && <input type="checkbox" checked={chosen.includes(key)} disabled={busy || running || disabled} onChange={() => toggleField(key)} />}
                    {label ? tr(label) : key}
                  </label>
                  {delta.before
                    ? <FieldChange before={delta.before[key]} after={delta.after[key]} format={format} wholeValue={Boolean(relation)} />
                    : <p className='text-ink-2 leading-[1.85] text-[12px] py-2 px-2.5 bg-jade/[0.035] border-jade/25 border-l-2 rounded-md break-words whitespace-pre-wrap'>{format(delta.after[key])}</p>}
                </div>
              );
            })}
          </div>
        )}
        {delta.evidence?.length ? (
          <details className='text-ink-3 text-[11px] mt-2'>
            <summary className='cursor-pointer'>{tr("原文依据 · {count}", { count: delta.evidence.length })}</summary>
            <div className='space-y-2 mt-2'>
              {delta.evidence.map((item, index) => (
                <blockquote key={index} className='leading-relaxed pl-2.5 border-jade/25 border-l-2'>
                  <span className='text-jade text-[10px] block mb-1'>
                    {item.field && FIELD_LABEL[item.field] ? `${tr(FIELD_LABEL[item.field])} · ` : ""}{item.title}{` · ${evidenceOrigin(run, item)}`}
                  </span>
                  {item.quote}
                </blockquote>
              ))}
            </div>
          </details>
        ) : null}
        <div className='gap-2 items-center flex-wrap flex mt-2'>
          {isPending && (
            <button type="button" className='hover:text-danger text-ink-4 text-[10px]' disabled={running || busy || disabled}
              onClick={() => setConfirmBox({ op: "discard", changes: [delta] })}>
              {tr("丢弃此项")}
            </button>
          )}
          {targetId && !deleting && (
            <button type="button" className='text-accent text-[11px] gap-1 items-center inline-flex' onClick={() => jumpTo(delta.kind, targetId)}>
              <FolderOpen className='size-3' />{isPending ? tr("打开原资料") : tr("打开资料")}
            </button>
          )}
          {isPending && (
            <Button className={`ml-auto ${deleting ? "text-danger" : ""}`} size="sm" disabled={running || busy || disabled || (!deleting && !chosen.length)} onClick={() => commitSelection([delta])}>
              {deleting ? tr("确认删除") : tr("应用此项")}
            </Button>
          )}
        </div>
      </div>
    );
  };

  const renderDiagnosis = () => {
    const raw = error || run.error || "";
    const diagnosis = diagnoseAiError(raw);
    return (
      <div role="alert" className='text-danger leading-relaxed text-[11px] p-2 bg-danger/5 rounded overflow-x-hidden mb-3 mx-3'>
        <p className='whitespace-pre-wrap break-all'><CircleAlert className='size-3 inline mr-1' />{tr(diagnosis.title)}</p>
        <p className='text-ink-2 whitespace-pre-wrap break-all mt-1'>{tr(diagnosis.detail)}</p>
        <p className='text-ink-3 whitespace-pre-wrap break-all mt-1'>{tr(diagnosis.action)}</p>
        <details className='mt-1.5'>
          <summary className='text-ink-4 cursor-pointer'>{tr("查看原始技术详情")}</summary>
          <pre className='text-ink-3 p-2 bg-surface-2 rounded break-all whitespace-pre-wrap overflow-x-hidden overflow-auto max-h-48 mt-1'>{diagnosis.raw}</pre>
        </details>
      </div>
    );
  };

  const renderDebugPanel = () => (
    <details className='text-ink-3 text-[11px] p-2 border-line border rounded-md mb-3 mx-3'>
      <summary className='cursor-pointer'>
        {tr("调试详情 · {detail}", { detail: run.errorCode || (run.diagnostics?.length ? tr("已自动修复的协议错误") : tr("旧任务未记录错误码")) })}
      </summary>
      <p className='break-all mt-2'>{tr("任务 ID：{id}", { id: run.id })}</p>
      <p className='mt-1'>{tr("模型：{provider} / {model}", { provider: run.provider, model: run.model })}</p>
      {run.error && !run.errorCode && !run.diagnostics?.length && (
        <p className='mt-2'>{tr("此任务由旧版执行器生成，没有保存原始返回或具体校验错误，无法补回历史调试详情。更新后的新任务会记录这些信息。")}</p>
      )}
      {run.diagnostics?.length ? <p className='mt-1'>{tr("以下仅包含模型返回的脱敏片段和校验结果，不包含请求密钥。预览可能含作品内容。")}</p> : null}
      {run.diagnostics?.map((diagnostic, index) => (
        <details key={index} className='pt-2 border-line border-t mt-2'>
          <summary className='cursor-pointer'>
            {tr("第 {round} 轮 · 第 {attempt} 次 · {code} · {chars} 字符", { round: diagnostic.round, attempt: diagnostic.attempt, code: diagnostic.code, chars: diagnostic.responseChars })}
          </summary>
          <ul className='space-y-1 my-2'>
            {diagnostic.issues.map((issue, idx) => <li key={idx} className='break-words'>{issue.path} · {issue.code}：{issue.message}</li>)}
          </ul>
          <pre className='p-2 bg-surface-2 rounded break-all whitespace-pre-wrap overflow-auto max-h-64'>
            {diagnostic.responsePreview}{diagnostic.responseTail ? "\n" + tr("…[中间省略]…") + "\n" + diagnostic.responseTail : ""}
          </pre>
        </details>
      ))}
      <button type="button" className='underline text-accent mt-2' onClick={async () => {
        const dump = JSON.stringify({ runId: run.id, errorCode: run.errorCode, model: run.model, provider: run.provider, diagnostics: run.diagnostics }, null, 2);
        try {
          await copyText(dump);
          toast({ title: tr("已复制调试信息"), tone: "success" });
        } catch {
          toast({ title: tr("复制失败，请手动选中调试详情"), tone: "error" });
        }
      }}>
        {tr("复制调试信息")}
      </button>
    </details>
  );

  const renderDiscussionFooter = () => {
    const nonProseSkill = Boolean(run.readOnlySkill) || run.skillId === "chief_editor" || run.skillId === "continuity_auditor" || run.skillId === "plot_architect";
    if (nonProseSkill) {
      const audit = run.skillId === "continuity_auditor" ? parseAuditAttribution(reply) : null;
      const cleanProse = Boolean(audit?.hasStructuredTags && audit.counts.proseDefect === 0);
      const counts = audit?.counts;
      return (
        <div className='pt-2 border-line/60 border-t gap-2 flex-col flex mt-2.5'>
          {audit?.hasStructuredTags && counts && (
            <div className='text-[11px] gap-1.5 items-center flex-wrap flex'>
              <span className={counts.proseDefect > 0 ? 'dark:text-amber-300 text-amber-700 font-medium py-0.5 px-2 bg-amber-500/15 rounded-full whitespace-nowrap shrink-0' : 'text-ink-3 py-0.5 px-2 bg-surface-2 rounded-full whitespace-nowrap shrink-0'}>
                {tr("正文硬伤 {count}", { count: counts.proseDefect })}
              </span>
              {counts.archiveIssue > 0 && (
                <span className='dark:text-sky-300 text-sky-700 py-0.5 px-2 bg-sky-500/12 rounded-full whitespace-nowrap shrink-0'>{tr("档案问题 {count}", { count: counts.archiveIssue })}</span>
              )}
              {counts.priorChapterConflict > 0 && (
                <span className='dark:text-violet-300 text-violet-700 py-0.5 px-2 bg-violet-500/12 rounded-full whitespace-nowrap shrink-0'>{tr("前章矛盾 {count}", { count: counts.priorChapterConflict })}</span>
              )}
              {counts.openQuestion > 0 && (
                <span className='text-ink-3 py-0.5 px-2 bg-surface-2 rounded-full whitespace-nowrap shrink-0'>{tr("待拍板 {count}", { count: counts.openQuestion })}</span>
              )}
            </div>
          )}
          <div className='gap-2 items-center flex-wrap flex'>
            <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={async () => {
              try {
                await copyText(reply);
                toast({ title: tr("已复制报告内容"), tone: "success" });
              } catch {
                toast({ title: tr("复制失败"), tone: "error" });
              }
            }}>
              {tr("复制报告")}
            </Button>
            {run.skillId === "continuity_auditor" && (
              <Button
                size="sm"
                variant={cleanProse || run.truncated ? "ghost" : "secondary"}
                icon={<Wand2 className='size-3.5' />}
                title={
                  cleanProse
                    ? tr("本次诊断未检出正文硬伤，仅含档案问题、前章矛盾或待拍板项；如需拍板后局部修改，仍可点击填入并在输入框补充指令。")
                    : run.truncated
                      ? tr("报告已被截断，建议先点「继续补全」再修改；现在只会按已输出的条目修改。")
                      : audit?.hasStructuredTags
                        ? tr("仅带入 {count} 条 [正文硬伤] 修改正文，自动隔离档案问题与待拍板项。", { count: audit.counts.proseDefect })
                        : undefined
                }
                disabled={disabled || busy}
                onClick={() => {
                  const report = displayAgentReply(run.summary ?? "").trim();
                  if (!report) return;
                  const rawTitle = run.chapterId ? run.linkTitles?.[`chapter:${run.chapterId}`] : undefined;
                  const chapterTag = rawTitle?.match(/^第[^章]{1,8}章/)?.[0] ?? rawTitle ?? tr("当前章节");
                  const routed = buildAuditPatchOnlyScenePack(report, AUDIT_PATCH_ONLY_DISCIPLINE);
                  handToAssistant({
                    reference: run.chapterId ? { type: "chapter", id: run.chapterId, label: tr("诊断章节") } : null,
                    taskId: `audit-commitEdits:${run.id}`,
                    taskLabel: `${routed.noProseDefects ? tr("无正文硬伤") : run.truncated ? tr("按已输出修改") : tr("按诊断修改")} · ${chapterTag}`,
                    hint: tr("附带诊断报告与改稿模式，发送时一并带上；点 × 可移除"),
                    skillId: "scene_writer",
                    patchOnly: true,
                    // 归因分流后的诊断报告与改稿纪律放进附带任务上下文，不铺满输入框；作者可在输入框里补充取舍后再发送
                    scenePackText: routed.scenePackText,
                    prompt: routed.noProseDefects ? tr("本次诊断无正文硬伤，请仅按以下拍板处理：") : tr("按附带的诊断报告修改正文："),
                    autoSend: false,
                  });
                  toast({ title: tr("已填入修改指令，确认后发送"), tone: "success" });
                }}
              >
                {cleanProse ? tr("无正文硬伤（仅档案/待拍板项）") : run.truncated ? tr("按已输出修改") : tr("按诊断修改正文")}
              </Button>
            )}
            <span className='text-ink-4 text-[11px]'>{tr("当前为只读诊断 / 规划报告，不会覆盖正文")}</span>
          </div>
        </div>
      );
    }
    return (
      <div className='pt-2 border-line/60 border-t gap-1.5 items-center flex-wrap flex mt-2.5'>
        {bridge ? (
          <>
            <Button size="sm" variant="primary" icon={<SplitSquareVertical className='size-3.5' />} disabled={disabled || busy} onClick={() => {
              const selection = bridge.getSelectionText().trim();
              if (selection) {
                setCompareReview({ scope: "selection", beforeHtml: textToInsertHtml(selection), afterHtml: textToInsertHtml(reply) });
                return;
              }
              const chapterHtml = bridge.getHtml();
              const chapterWords = countWords(stripHtml(chapterHtml));
              const replyWords = countWords(reply);
              if (chapterWords >= 200 && replyWords < chapterWords * 0.55) {
                toast({
                  title: tr("请先在正文中选中要替换的段落"),
                  description: tr("当前回复仅 {replyWords} 字，远少于整章正文（{chapterWords} 字）；直接整章对照会把未改段落标为删除。请先选中目标段落再对照，或点「插入光标处」。", { replyWords, chapterWords }),
                  tone: "default",
                });
                return;
              }
              setCompareReview({ scope: "chapter", beforeHtml: chapterHtml, afterHtml: textToInsertHtml(reply) });
            }}>
              {tr("上下对照审阅")}
            </Button>
            <Button size="sm" variant="secondary" disabled={disabled || busy} onClick={() => {
              const html = textToInsertHtml(reply);
              if (bridge.insertHtml) bridge.insertHtml(html);
              else bridge.insertText(reply);
              bridge.focus();
              toast({ title: tr("已插入光标处"), tone: "success" });
            }}>
              {tr("插入光标处")}
            </Button>
            <Button size="sm" variant="secondary" disabled={disabled || busy} onClick={() => {
              const selection = bridge.getSelectionText().trim();
              if (!selection) {
                toast({ title: tr("请先在正文中选中要替换的段落"), tone: "default" });
                return;
              }
              bridge.replaceSelection(reply);
              bridge.focus();
              toast({ title: tr("已替换选中正文"), tone: "success" });
            }}>
              {tr("替换选中")}
            </Button>
            <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => {
              bridge.appendText(reply);
              bridge.focus();
              toast({ title: tr("已追加到章末"), tone: "success" });
            }}>
              {tr("追加到章末")}
            </Button>
          </>
        ) : (
          <span className='text-ink-3 text-[11px]'>{tr("打开章节编辑器后可直接一键应用到正文")}</span>
        )}
      </div>
    );
  };

  const skipReadOffer = shouldOfferSkipReadPatchCommit({
    settled,
    hasChapterChange: run.changes.some((delta) => delta.kind === "chapter"),
    patchOnly: run.patchOnly,
    readOnlySkill: run.readOnlySkill,
    skillId: run.skillId,
    reply,
  });
  const showPatchNotice = settled && !run.changes.some((delta) => delta.kind === "chapter") && (Boolean(run.patchOnly) || skipReadOffer);
  const showRecordBar = settled && (run.steps.length > 0 || run.references.length > 0 || applied.length > 0);

  return (
    <div className='min-w-0' data-testid="agent-run-card">
      {(thinking || completedThoughts) && (
        <div className='py-1 px-1'>
          <ThinkingPreview text={thinking ? thought?.text ?? "" : ""} completed={completedThoughts} active={thinking} live={Boolean(streaming && running)} />
        </div>
      )}

      {run.ragStatus === "degraded" && run.ragWarning && (
        <div role="status" className='text-ink-2 leading-relaxed text-[11px] py-1.5 px-2.5 bg-danger/5 border-danger/20 border rounded-md gap-1.5 items-start flex mb-1 mx-1'>
          <CircleAlert className='text-danger shrink-0 size-3 mt-0.5' aria-hidden />
          <span className='break-words'>{tr(run.ragWarning.message)}</span>
        </div>
      )}

      <AgentProgress
        run={run}
        compact={!running || Boolean(run.answering)}
        renderTargets={(step) => (step.targets?.length ? <div className='gap-1.5 flex-wrap flex mt-1.5'>{step.targets.map(refChip)}</div> : null)}
      />

      <ChiefEditorPipeline run={run} settled={settled} />

      {running && run.references.length > 0 && (
        <details className='text-ink-3 text-[11px] py-1 px-1'>
          <summary className='cursor-pointer'>{tr("已读取资料 · {count}", { count: run.references.length })}</summary>
          <div className='gap-1.5 flex-wrap flex my-2'>{run.references.map(refChip)}</div>
        </details>
      )}

      {reply.trim() ? <AgentReply text={reply} streaming={Boolean(streaming && liveText)} /> : null}

      {settled && Boolean(run.incomplete) && (
        <p className='text-danger text-[12px] py-1 px-1' role="status">{tr("有 {count} 项操作未完成，详情见执行记录。", { count: run.incomplete! })}</p>
      )}

      {settled && validationStopped && (
        <p className='text-ink-2 leading-relaxed text-[13px] py-1 px-1' role="status">
          {applied.length ? tr("已应用 {count} 项改动。", { count: applied.length })
            : pending.length ? tr("已准备 {count} 项候选，等待你确认。", { count: pending.length })
              : tr("本轮未生成可审阅的改动。可在执行记录里查看原因。")}
        </p>
      )}

      {settled && run.recap && pending.length > 0 && !validationStopped && !materials.length && (
        <div className='text-ink-2 leading-relaxed text-[13px] py-3 px-4 space-y-2'>
          <p>{tr("已准备 {count} 项候选，等待你确认。", { count: pending.length })}</p>
          <ul className='pl-4 space-y-1 list-disc'>
            {pending.slice(0, 4).map((delta) => {
              const labels = Object.keys(delta.after)
                .map((key) => agentLinkField(delta.kind, key)?.label ?? FIELD_LABEL[key])
                .filter(Boolean)
                .map((key) => tr(key));
              return (
                <li key={delta.id}>
                  {tr(delta.op === "delete" ? "删除" : delta.before ? "修改" : "新建")} · {tr(ENTITY_LABEL[delta.kind])}
                  {delta.title ? ` · ${delta.title}` : ""}
                  {labels.length ? `（${labels.join("、")}）` : ""}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {settled && chapters.length > 0 && (
        <div className='fade-in bg-surface border-line/80 border rounded-lg overflow-hidden mt-3'>
          {chapters.map((delta) => (isChapterOperation(delta) ? chapterOpsCard(delta) : chapterProseCard(delta)))}
        </div>
      )}

      {settled && materials.length > 0 && (
        <section aria-label={tr("资料改动")} className='fade-in bg-surface border-line/80 border rounded-lg mt-3'>
          <div className='py-2.5 px-3'>
            <div className='text-ink-3 text-[11px] mb-1.5'>
              {materials.some((delta) => delta.state === "pending") ? tr("资料待确认") : tr("资料改动")}
              <span className='text-ink-4'> · {tr("{count} 项", { count: materials.length })}</span>
            </div>
            <div className='gap-1.5 flex-wrap flex'>{materials.map(materialPill)}</div>
          </div>
          <div id={materialDetailsId} hidden={!reviewMaterial}>{reviewMaterial && materialPane(reviewMaterial)}</div>
        </section>
      )}

      {showRecordBar && (
        <div className='gap-y-1 gap-x-1 items-center flex-wrap flex mt-2'>
          {(run.steps.length > 0 || run.references.length > 0) && (
            <Button size="sm" variant="ghost" className='text-[11px] px-2 gap-1 h-7' onClick={() => { setLogTab(run.steps.length ? "steps" : "sources"); setLogOpen(true); }}>
              {tr("执行记录")}
              <span className='text-ink-4 tabular-nums'>{run.steps.length || run.references.length}</span>
              {!run.error && run.steps.some((step) => step.tool === "read" && step.status === "error") && (
                <span className='text-danger'>{tr("有资料读取失败")}</span>
              )}
            </Button>
          )}
          {applied.length > 0 && (
            <Button size="sm" variant="ghost" className='text-[11px] px-2 h-7' disabled={disabled || busy} icon={<RotateCcw className='size-3' />}
              onClick={() => void mutate(() => commitAgent(run, { op: "undo" }, bridge))}>
              {tr("撤回本轮")}
            </Button>
          )}
        </div>
      )}

      {logOpen && (
        <Sheet open onClose={() => setLogOpen(false)} title={tr("执行记录")} width={440}>
          <div className='py-3 px-4'>
            <div role="group" aria-label={tr("执行记录")} className='border-line border-b gap-2 flex mb-4'>
              <Button variant="ghost" size="sm" aria-pressed={logTab === "steps"} onClick={() => setLogTab("steps")}>
                {tr("工具状态")} · {run.steps.length}
              </Button>
              <Button variant="ghost" size="sm" aria-pressed={logTab === "sources"} onClick={() => setLogTab("sources")}>
                {tr("已读取资料 · {count}", { count: run.references.length })}
              </Button>
            </div>
            {logTab === "steps" ? (
              <ol className='pl-3 border-line border-l space-y-3 my-2'>
                {run.steps.map((step, index) => {
                  const bad = step.status === "error" || step.status === "partial";
                  const lastDetail = run.steps[index - 1]?.detail;
                  const showDetail = step.detail && (step.detailValues || step.status === "error" || step.detail !== lastDetail);
                  const values = step.detailValues
                    ? {
                        ...step.detailValues,
                        ...(typeof step.detailValues.kind === "string" ? { kind: tr(step.detailValues.kind) } : {}),
                      }
                    : undefined;
                  return (
                    <li key={step.id}>
                      <div className={`flex items-center gap-1.5 text-[12px] ${bad ? "text-danger" : "text-ink-3"}`}>
                        {step.status === "running" ? <Loader2 className='animate-spin size-3' /> : bad ? <CircleAlert className='size-3' /> : <Check className='size-3' />}
                        <span>{tr(step.label)}</span>
                      </div>
                      {step.issues?.length ? (
                        <ul className='text-danger space-y-1 mt-1'>
                          {step.issues.map((issue, idx) => (
                            <li key={idx} className='break-words'>
                              {issue.title ? `${issue.title} · ` : ""}{tr(issue.message)}
                              {issue.fields?.map((field, fieldIndex) => (
                                <span key={fieldIndex} className='text-ink-3 block'>{field.path} · {field.message}</span>
                              ))}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {step.targets?.length ? <div className='gap-1.5 flex-wrap flex mt-1.5'>{step.targets.map(refChip)}</div> : null}
                      {showDetail ? <p className='text-ink-4 leading-relaxed whitespace-pre-line mt-1'>{tr(step.detail, values)}</p> : null}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <div className='gap-1.5 flex-wrap flex'>{run.references.map(refChip)}</div>
            )}
          </div>
        </Sheet>
      )}

      {(error || run.error) && renderDiagnosis()}
      {run.errorCode && renderDebugPanel()}

      {settled && run.truncated && (
        <div role="status" className='text-ink-2 leading-relaxed text-[11.5px] py-2 px-2.5 bg-gold-soft/45 border-gold/30 border rounded-md gap-2 items-center flex-wrap flex mt-2'>
          <CircleAlert className='text-gold shrink-0 size-3.5' aria-hidden />
          <span className='flex-1 min-w-0'>{tr("报告输出已达长度上限并提前截断，可点击「继续补全」接续未完成条目，或重试本轮。")}</span>
          {onContinue && (
            <Button size="sm" variant="secondary" disabled={busy || disabled}
              onClick={() => onContinue(tr("上一轮输出在末尾被截断，请紧接上文中断处继续完整补全剩余条目（不要重复前文），确保每条建议都包含完整的【定位】与【改法】。"), runId)}>
              {tr("继续补全")}
            </Button>
          )}
        </div>
      )}

      {showPatchNotice && (
        <div role="status" className='text-ink-2 leading-relaxed text-[11.5px] py-2 px-2.5 bg-surface-2/60 border-line/60 border rounded-md gap-2 items-center flex-wrap flex mt-2'>
          <CircleAlert className='text-ink-3 shrink-0 size-3.5' aria-hidden />
          <span className='flex-1 min-w-0'>
            {skipReadOffer ? tr("本轮未提交可审阅的正文补丁，可一键跳过查证并直接开放补丁工具提交。") : tr("未生成可应用的正文补丁，可点击重试。")}
          </span>
          {onContinue && skipReadOffer && (
            <Button size="sm" variant="secondary" disabled={busy || disabled}
              onClick={() => onContinue(
                tr("跳过只读查证，直接基于上一轮已查证的修改方案，立即一次性并行调用 propose_text_patch 提交全部正文补丁（填写 paragraphIndex、anchorQuote、replacementText 与 reason），严禁以纯文本输出补丁清单。"),
                runId,
                { patchOnly: true, skipReadTools: true, autoSend: true, scenePackText: run.requestContext?.scenePackText, chapterId: run.chapterId, originalPrompt: run.request },
              )}>
              {tr("跳过查证，立即提交补丁")}
            </Button>
          )}
          {onContinue && run.patchOnly && (
            <Button size="sm" variant={skipReadOffer ? "ghost" : "secondary"} disabled={busy || disabled}
              onClick={() => onContinue(
                tr("上一轮没有提交任何 propose_text_patch 补丁。请重新按诊断报告逐条调用 propose_text_patch 提交补丁（填写 paragraphIndex、anchorQuote、replacementText 与 reason），不要输出文字清单或整段修订正文。"),
                runId,
                { patchOnly: true, scenePackText: run.requestContext?.scenePackText, chapterId: run.chapterId, originalPrompt: run.request },
              )}>
              {tr("重试")}
            </Button>
          )}
        </div>
      )}

      {settled && discussion && reply.trim().length > 0 && renderDiscussionFooter()}

      {settled && !discussion && showBatchApply && (
        <div className='gap-2 items-center flex-wrap flex mt-2'>
          {pending.length > 0 && (
            <Button variant="primary" size="sm" className='shadow-none justify-center flex-1 min-h-9' loading={busy}
              disabled={disabled || !selected.length || selected.some((delta) => fields[delta.id]?.length === 0)}
              onClick={() => commitSelection(selected)}>
              {tr("应用选中的 {count} 项", { count: selected.length })}
              {selected.some((delta) => delta.op === "delete") ? tr("（含删除 {count}）", { count: selected.filter((delta) => delta.op === "delete").length }) : ""}
            </Button>
          )}
          {onContinue && ordinaryPending && (
            <button type="button" className='hover:text-accent text-ink-3 text-[11px]' disabled={busy || disabled} onClick={() => onContinue(tr("请基于这份候选继续修改："), runId)}>
              {tr("继续修改")}
            </button>
          )}
        </div>
      )}

      {compareReview && (
        <DiffReview
          open
          beforeHtml={compareReview.beforeHtml}
          afterHtml={compareReview.afterHtml}
          title={compareReview.scope === "selection" ? tr("选区上下对照审阅") : tr("章节上下对照审阅")}
          description={compareReview.scope === "selection"
            ? tr("正在将当前选中正文与 AI 修订稿做上下对照，可逐段勾选或切换全文上下分栏后一键替换。")
            : tr("正在将当前章节正文与 AI 修订稿做上下对照，可逐段勾选或切换全文上下分栏后一键写回。")}
          canApply={Boolean(bridge && (compareReview.scope === "selection" ? true : bridge.setHtml))}
          onClose={() => setCompareReview(null)}
          onApply={(nextHtml) => {
            if (!bridge) return;
            if (compareReview.scope === "selection") {
              const plain = splitBlocks(nextHtml).map((block) => block.text).join("\n\n");
              bridge.replaceSelection(plain);
              bridge.focus();
              toast({ title: tr("已应用上下对照修订到选区"), tone: "success" });
            } else if (bridge.setHtml) {
              bridge.setHtml(nextHtml);
              bridge.focus();
              toast({ title: tr("已应用上下对照修订到正文"), tone: "success" });
            }
            setCompareReview(null);
          }}
        />
      )}

      {confirmBox && (
        <ConfirmDialog
          open
          danger
          title={tr(confirmBox.op === "delete" ? (confirmBox.changes.some((delta) => delta.chapterPair?.kind === "merge") ? "确认合并章节" : "确认删除") : "丢弃此项")}
          description={confirmBox.op === "delete"
            ? confirmBox.changes.some((delta) => delta.chapterPair?.kind === "merge")
              ? tr("合并将保留前章并移除后章。确认后会一起保存所选改动，可以撤回本轮。")
              : confirmBox.changes.some((delta) => delta.chapterDirectory?.kind === "delete")
                ? tr("应用后将删除选中的章节及其他待删除项。可以撤回本轮。")
                : tr("应用这些改动将删除 {count} 条资料。应用后可以撤回本轮。", { count: confirmBox.changes.filter((delta) => delta.op === "delete").length })
            : tr("丢弃「{title}」的候选改动？", { title: confirmBox.changes[0].title || tr(ENTITY_LABEL[confirmBox.changes[0].kind]) })}
          confirmText={confirmBox.op === "delete" ? (confirmBox.changes.some((delta) => delta.chapterPair?.kind === "merge") ? "确认合并章节" : "确认删除") : "丢弃此项"}
          onClose={() => setConfirmBox(null)}
          onConfirm={() => {
            setConfirmBox(null);
            if (confirmBox.op === "delete") {
              void commitEdits(confirmBox.changes);
              return;
            }
            setOpenMaterial(null);
            const delta = confirmBox.changes[0];
            void mutate(async () => {
              const result = await apiPatch<AgentRun>(`/api/ai/agent/${run.id}`, { op: "reject", changeId: delta.id, novelId: run.novelId });
              if (delta.kind === "blueprint") notifyDataChanged("blueprint-review");
              return result;
            });
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------ 子面板：主编流水线 ------------------------------ */

const CHIEF_STAGE_LABEL: Record<string, string> = {
  plan: "意图规划",
  audit: "深度审计",
  critic: "证伪复核",
  logic_fix: "逻辑修复",
  rewrite: "定向改写",
  polish: "减法润色",
  memory_sync: "档案同步",
  self_verify: "改后回检",
};

function ChiefEditorPipeline({ run, settled }: { run: AgentRun; settled: boolean }) {
  const tr = useT();
  const stages = run.chiefEditorStages;
  if (!stages || stages.length === 0) return null;
  const waiting = stages.some((stage) => stage.status === "paused");
  const filtered = stages.reduce((sum, stage) => sum + (stage.filteredFalsePositives ?? 0), 0);
  const retries = stages.reduce((sum, stage) => sum + (stage.retryCount ?? 0), 0);
  return (
    <details open={!settled || waiting} className='text-[11px] py-2 px-2.5 bg-surface-2/40 border-line/70 border rounded-lg my-2 mx-1'>
      <summary className='text-ink-2 font-medium gap-1.5 items-center flex-wrap cursor-pointer flex'>
        <span>{tr("主编执行流水线")}</span>
        <span className='text-ink-4 tabular-nums font-normal text-[10px]'>{tr("{count} 阶段", { count: stages.length })}</span>
        {filtered > 0 && (
          <span className='dark:text-sky-300 text-sky-700 font-normal text-[10px] py-0.5 px-1.5 bg-sky-500/12 rounded-full whitespace-nowrap shrink-0'>
            {tr("过滤误报 {count}", { count: filtered })}
          </span>
        )}
        {retries > 0 && (
          <span className='text-gold font-normal text-[10px] py-0.5 px-1.5 bg-gold-soft rounded-full whitespace-nowrap shrink-0'>
            {tr("回炉修正 {count} 次", { count: retries })}
          </span>
        )}
        {waiting && (
          <span className='dark:text-amber-300 text-amber-700 font-normal text-[10px] py-0.5 px-1.5 bg-amber-500/15 rounded-full whitespace-nowrap shrink-0'>
            {tr("等待拍板")}
          </span>
        )}
      </summary>
      <ol className='pl-2.5 border-line border-l space-y-1.5 mt-2'>
        {stages.map((stage) => (
          <li key={stage.stage} className='leading-snug text-[11px] gap-1.5 items-start flex-wrap flex'>
            <span className='shrink-0 mt-0.5'>
              {stage.status === "running" ? <Loader2 className='text-accent animate-spin size-3' />
                : stage.status === "paused" ? <CircleAlert className='dark:text-amber-300 text-amber-600 size-3' />
                  : stage.status === "failed" ? <CircleAlert className='text-danger size-3' />
                    : <Check className={`size-3 ${stage.status === "skipped" ? "text-ink-4" : "text-jade"}`} />}
            </span>
            <div className='flex-1 min-w-0'>
              <div className='gap-1.5 items-center flex-wrap flex'>
                <span className='text-ink font-medium'>{tr(CHIEF_STAGE_LABEL[stage.stage] ?? stage.stage)}</span>
                {stage.modelLabel && (
                  <span className='text-ink-3 text-[9.5px] font-mono py-0.5 px-1.5 bg-surface rounded shrink-0'>{stage.modelLabel}</span>
                )}
              </div>
              {stage.summary && <p className='text-ink-3 text-[10.5px] break-words mt-0.5'>{stage.summary}</p>}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function FieldChange({ before, after, format = plainText, wholeValue = false }: { before: unknown; after: unknown; format?: (value: unknown) => string; wholeValue?: boolean }) {
  const tr = useT();
  const left = format(before);
  const right = format(after);
  const parts = wholeValue ? [{ type: "del", text: left }, { type: "add", text: right }] : diffInline(left, right);
  const removed = parts.filter((piece) => piece.type !== "add");
  const added = parts.filter((piece) => piece.type !== "del");
  return (
    <div className='leading-[1.85] text-[12px] space-y-1.5'>
      <div className='text-ink-3 py-2 px-2.5 bg-danger/[0.035] border-danger/25 border-l-2 rounded-md break-words whitespace-pre-wrap'>
        <span className='text-danger text-[10px] mr-2'>{tr("原")}</span>
        {removed.map((piece, index) => (
          <span key={index} className={piece.type === "del" ? 'line-through text-danger bg-danger/10' : ""}>{piece.text}</span>
        ))}
      </div>
      <div className='text-ink-2 py-2 px-2.5 bg-jade/[0.035] border-jade/35 border-l-2 rounded-md break-words whitespace-pre-wrap'>
        <span className='text-jade text-[10px] mr-2'>{tr("改")}</span>
        {added.map((piece, index) => (
          <span key={index} className={piece.type === "add" ? 'text-jade bg-jade/15' : ""}>{piece.text}</span>
        ))}
      </div>
    </div>
  );
}
