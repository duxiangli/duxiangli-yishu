"use client";
import * as React from "react";
import { ArrowDown, ArrowUp, Check, FilePenLine, LocateFixed, LockKeyhole, Pencil, RotateCcw, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { splitBlocks } from "@/lib/diff/blocks";
import { chapterReviewSections, reviewUnits, type AgentReviewFocus } from "@/lib/editor/agent-review";
import {
  acceptWholeUnit,
  applyUnitCustomText,
  buildReviewCommitPayload,
  getUnitInlineHunks,
  isHunkAccepted,
  resetUnitToAiSuggestion,
  resolveUnitReview,
  revertWholeUnit,
  toggleUnitHunk,
  type UnitReviewDraft,
} from "@/lib/editor/review-hunks";
import { useEditorBridge } from "@/lib/editor/bridge";
import { ApiError, apiGet, apiPatch, notifyDataChanged, useApi } from "@/lib/client/api";
import { AGENT_UPDATED, broadcastRun, commitAgent } from "@/lib/ai/agent/client";
import type { AgentRun } from "@/lib/ai/agent/types";
import type { ChapterLockView } from "@/lib/types";
import { findLockViolations } from "@/lib/locks/guard";
import { describeLockViolations } from "@/lib/locks/violation-message";
import { useT } from "@/lib/i18n";

export function AgentReview({initial,changeId,focus,onClose}:{initial:AgentRun;changeId:string;focus?:AgentReviewFocus;onClose:()=>void}) {
  const tr=useT();
  const [run,setRun]=React.useState(initial);
  const [drafts,setDrafts]=React.useState<Record<string,UnitReviewDraft>>({});
  const [editingKey,setEditingKey]=React.useState<string|null>(null);
  const [editValue,setEditValue]=React.useState("");
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const [position,setPosition]=React.useState<{ key: string; index: number }>();
  const animateJump = React.useRef(false);
  const busyRef=React.useRef(false);
  const bridge=useEditorBridge(),root=React.useRef<HTMLDivElement>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  const editTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(()=>{
    let live=true;
    const receive=(value:AgentRun)=>{if(live && value.id===initial.id)setRun(current=>value.updatedAt>=current.updatedAt?value:current);};
    const onUpdate=(event:Event)=>receive((event as CustomEvent<AgentRun>).detail);
    window.addEventListener(AGENT_UPDATED,onUpdate);
    void apiGet<AgentRun>(`/api/ai/agent/${initial.id}?novelId=${encodeURIComponent(initial.novelId)}`).then(receive).catch(e=>{if(live)setError(e.message);});
    return()=>{live=false;window.removeEventListener(AGENT_UPDATED,onUpdate);};
  },[initial.id,initial.novelId]);
  React.useEffect(() => {
    if (!editingKey) return;
    const el = editTextareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editingKey]);
  const initialChange = run.changes.find(change => change.id === changeId);
  const initialPending = initialChange?.state === "pending";
  const scopes = React.useMemo(() => run.changes
    .filter(change => initialPending ? change.state === "pending" : change.state === "applied" || change.state === "reverted")
    .flatMap(change => chapterReviewSections(change).map(section => ({
      ...section, change, key: `${change.id}:${section.chapterId ?? ""}`, units: reviewUnits(section.before, section.after),
    }))).filter(section => section.units.length > 0), [run, initialPending]);
  const scope = scopes.find(section => section.key === position?.key)
    ?? scopes.find(section => section.change.id === changeId) ?? scopes[0];
  const change = scope?.change;
  const before = scope?.before ?? "";
  const units = scope?.units ?? [];
  // 本轮 propose_text_patch 提案：用于在对应改动块顶部透传 reason，并支持「在正文中定位」精确跳转
  const patches = run.textPatches ?? [];
  const normForMatch = React.useCallback(
    (value: string) => value.replace(/[\s\u3000“”"‘’'`·—–\-…,.，。！？!?：:；;、（）()【】\[\]]+/g, ""),
    [],
  );
  const patchHitsUnit = React.useCallback(
    (patch: (typeof patches)[number], unit: (typeof units)[number]) => {
      const repl = normForMatch(patch.replacementText ?? "");
      const after = normForMatch(unit.afterText ?? "");
      if (repl && after && after.includes(repl)) return true;
      const anchor = normForMatch(patch.anchorQuote ?? "");
      const before = normForMatch(unit.beforeText ?? "");
      return Boolean(anchor && before && before.includes(anchor));
    },
    [normForMatch],
  );
  const reasonsFor = React.useCallback(
    (unit: (typeof units)[number]) => [
      ...new Set(patches.filter((patch) => patchHitsUnit(patch, unit)).map((patch) => patch.reason).filter(Boolean)),
    ],
    [patches, patchHitsUnit],
  );
  const appliedFocusRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    const patchIndex = focus?.patchIndex;
    if (patchIndex === undefined || !scope || !units.length || appliedFocusRef.current === patchIndex) return;
    const patch = patches[patchIndex];
    if (!patch) return;
    const index = units.findIndex((unit) => patchHitsUnit(patch, unit));
    if (index < 0) return;
    appliedFocusRef.current = patchIndex;
    animateJump.current = true;
    setPosition({ key: scope.key, index });
  }, [focus, scope, units, patches, patchHitsUnit]);
  const locksApi = useApi<{ items: ChapterLockView[] }>(
    scope?.chapterId ? `/api/chapters/${scope.chapterId}/locks` : null,
    [scope?.chapterId],
  );
  const chapterLocks = locksApi.data?.items ?? [];
  const active = scope?.key === position?.key ? Math.min(position?.index ?? 0, Math.max(0, units.length - 1)) : 0;
  const pending = change?.state === "pending";
  const wholeBatch = Boolean(change?.chapterBatch);
  const scopeKey = scope?.key ?? "";
  const choiceKey = (id: string) => scopeKey + ":" + id;
  const draftFor = (id: string) => drafts[choiceKey(id)];
  const updateDraft = (id: string, next: UnitReviewDraft | undefined) => {
    const key = choiceKey(id);
    setDrafts((current) => {
      const copy = { ...current };
      if (!next || (next.decision === undefined && next.customText === undefined && !next.hunkChoices)) {
        delete copy[key];
      } else {
        copy[key] = next;
      }
      return copy;
    });
  };
  const reviewed = units.filter((unit) => {
    const key = choiceKey(unit.id);
    if (editingKey === key) return true;
    return resolveUnitReview(unit, drafts[key]).reviewed;
  }).length;
  const total = scopes.reduce((count, section) => count + section.units.length, 0);
  const offset = (scope ? scopes.slice(0, scopes.indexOf(scope)) : []).reduce((count, section) => count + section.units.length, 0);
  const firstUnitId = units[0]?.id;
  const scrollToChange = React.useCallback((index: number, animate: boolean) => {
    const review = root.current;
    const section = review?.querySelector<HTMLElement>(`[data-change-index="${index}"]`);
    if (!section) return;
    const behavior = animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto";
    const viewport = review?.closest<HTMLElement>("[data-prose-scroll]");
    if (!viewport) {
      section.scrollIntoView({ behavior, block: "center" });
      return;
    }
    const headerOffset = (toolbar.current?.offsetHeight ?? 0) + 24;
    const top = viewport.scrollTop + section.getBoundingClientRect().top - viewport.getBoundingClientRect().top - headerOffset;
    viewport.scrollTo({ top, behavior });
  }, []);
  React.useLayoutEffect(() => {
    if ((!pending && !position) || !firstUnitId) return;
    const animate = animateJump.current;
    animateJump.current = false;
    const frame = window.requestAnimationFrame(() => scrollToChange(active, animate));
    return () => window.cancelAnimationFrame(frame);
  }, [pending, position, scopeKey, firstUnitId, active, scrollToChange]);
  const jump = (index: number) => {
    if (!total) return;
    let next = (index + total) % total;
    for (const section of scopes) {
      if (next < section.units.length) {
        animateJump.current = section.key === scopeKey;
        setPosition({ key: section.key, index: next });
        return;
      }
      next -= section.units.length;
    }
  };
  const startInlineEdit = (item: (typeof units)[number]) => {
    if (!pending || wholeBatch || busy || item.type === "removed") return;
    const outcome = resolveUnitReview(item, draftFor(item.id));
    setEditingKey(choiceKey(item.id));
    setEditValue(outcome.effectiveText);
  };
  const cancelInlineEdit = () => {
    setEditingKey(null);
    setEditValue("");
  };
  const commitInlineEdit = (item: (typeof units)[number]) => {
    updateDraft(item.id, applyUnitCustomText(draftFor(item.id), editValue));
    setEditingKey(null);
    setEditValue("");
  };
  const finish=async(mode:"reviewed"|"all"|"none")=>{
    if(!change||busyRef.current||!pending)return;
    // 若作者正在微调输入框内未点「完成」就直接点顶部「确认审阅结果」，自动折入当前输入内容避免丢字
    const draftsByUnitId: Record<string, UnitReviewDraft | undefined> = {};
    for (const unit of units) {
      const key = choiceKey(unit.id);
      if (mode !== "none" && editingKey === key) {
        draftsByUnitId[unit.id] = applyUnitCustomText(drafts[key], editValue);
      } else {
        draftsByUnitId[unit.id] = drafts[key];
      }
    }
    const { blocks, blockOverrides } = mode === "none"
      ? { blocks: [] as string[], blockOverrides: {} as Record<string, string> }
      : buildReviewCommitPayload(units, draftsByUnitId, mode);
    if (mode !== "none") {
      const acceptedBlockSet = new Set(blocks);
      const blocked = units.some((unit) => {
        if (!unit.ids.some((id) => acceptedBlockSet.has(id))) return false;
        const outcome = resolveUnitReview(unit, draftsByUnitId[unit.id]);
        const locks = chapterLocks.filter(lock => lock.status === "active" && (unit.beforeText ?? "").includes(lock.quote));
        return findLockViolations(unit.beforeText ?? "", outcome.effectiveText, locks).length > 0;
      });
      if (blocked) {
        setError(tr("存在会修改锁定金句的段落，请先还原或解锁"));
        return;
      }
    }
    busyRef.current=true;setBusy(true);setError("");
    const hasOverrides = Object.keys(blockOverrides).length > 0;
    try {
      if (mode !== "none" && (wholeBatch || blocks.length)) {
        const selection = wholeBatch
          ? { id: change.id }
          : { id: change.id, blocks, ...(hasOverrides ? { blockOverrides } : {}) };
        const result=await commitAgent(run,{selections:[selection]},bridge);
        const saved=result.changes.find(c=>c.id===change.id);
        const id=scope?.chapterId || saved?.appliedId || saved?.targetId;
        if(id)window.dispatchEvent(new CustomEvent("yanfield:agent-navigate",{detail:{kind:"chapter",id}}));
      }else{
        const result=await apiPatch<AgentRun>(`/api/ai/agent/${run.id}`,{op:"reject",changeId:change.id,novelId:run.novelId});
        broadcastRun(result);notifyDataChanged("agent");
      }
      onClose();
    }catch(e){
      const detail=e instanceof ApiError?describeLockViolations(e.details,chapterLocks,tr):null;
      setError(detail?`${e instanceof Error?e.message:tr("应用失败")}：${detail}`:e instanceof Error?e.message:tr("应用失败"));
    }
    finally{busyRef.current=false;setBusy(false);}
  };
  // 只记录选择，不自动提交：作者需要能先把每段都看一遍，再决定提交哪些。
  const choose=(id:string,keep:boolean)=>{
    if (editingKey === choiceKey(id)) cancelInlineEdit();
    updateDraft(id, keep ? acceptWholeUnit(draftFor(id)) : revertWholeUnit());
  };
  const resetToAi=(id:string)=>{
    if (editingKey === choiceKey(id)) cancelInlineEdit();
    updateDraft(id, resetUnitToAiSuggestion());
  };
  const reopenCollapsed=(id:string)=>{
    const prev = draftFor(id);
    if (!prev) return;
    if (prev.decision === true && prev.customText !== undefined) {
      updateDraft(id, { customText: prev.customText });
    } else {
      updateDraft(id, undefined);
    }
  };
  const renderReasons=(item:(typeof units)[number])=>{
    const reasons=reasonsFor(item);
    if(!reasons.length)return null;
    return <p className="mb-3 rounded border border-line/60 bg-surface-2/60 px-2.5 py-1.5 font-sans text-[11px] leading-relaxed text-ink-2"><span className="mr-1 text-ink-4">{tr("修改理由：")}</span>{reasons.join("；")}</p>;
  };
  const renderChange=(item:(typeof units)[number])=>{
    const index=units.indexOf(item);
    const key = choiceKey(item.id);
    const draft = drafts[key];
    const isEditing = editingKey === key;
    const effectiveDraft = isEditing ? applyUnitCustomText(draft, editValue) : draft;
    const outcome = resolveUnitReview(item, effectiveDraft);
    const { tokens, hunks } = getUnitInlineHunks(item);
    const itemLocks=chapterLocks.filter(lock=>lock.status==="active"&&(item.beforeText??"").includes(lock.quote));
    const itemViolations=findLockViolations(item.beforeText??"",outcome.effectiveText,itemLocks);
    const locked=itemLocks.length>0,violated=itemViolations.length>0;
    const canToggleHunks = pending && !wholeBatch && !outcome.isCustomized && !isEditing && hunks.length > 0;
    const canEdit = pending && !wholeBatch && item.type !== "removed";
    const hasFineTuning = outcome.isCustomized || Boolean(draft?.hunkChoices);

    if(pending && draft?.decision!==undefined && !isEditing)return <section key={item.id} data-change-index={index} className={cn("my-5 border-l-2 pl-4", draft.decision?"border-jade/50":"border-danger/40")}>
      <button type="button" disabled={busy} className={cn("mb-1 font-sans text-[10px]", draft.decision?"text-jade":"text-danger/80")} onClick={()=>reopenCollapsed(item.id)}>
        {draft.decision?(outcome.isCustomized?tr("已微调保留 · 重新审阅"):tr("已保留 · 重新审阅")):tr("已还原 · 重新审阅")}
      </button>
      {renderReasons(item)}
      <p className={cn("whitespace-pre-wrap", draft.decision?"":"text-ink-3")}>{draft.decision?outcome.effectiveText:item.beforeText}</p>
    </section>;

    return <section key={item.id} data-change-index={index} className="my-7 border-t border-line/70 pt-3">
      <div className="mb-4 flex flex-wrap items-center gap-2 font-sans text-[11px]">
        <span className="mr-1 font-mono text-accent">{String(index+1).padStart(2,"0")}</span>
        <span className="text-ink-4">{item.beforeText?(item.afterText?tr("文字修订"):tr("删去段落")):tr("新增正文")}</span>
        {outcome.isCustomized?<span className="inline-flex items-center rounded-full border border-accent/25 bg-accent/10 px-2 py-0.5 text-[10px] text-accent">{tr("已微调")}</span>:null}
        {!outcome.isCustomized && outcome.isPartial?<span className="inline-flex items-center rounded-full border border-gold/25 bg-gold-soft px-2 py-0.5 text-[10px] tabular-nums text-gold">{tr("部分保留 {accepted}/{total}",{accepted:outcome.acceptedHunks,total:outcome.totalHunks})}</span>:null}
        {!outcome.isCustomized && Boolean(draft?.hunkChoices) && outcome.acceptedHunks===0 && outcome.totalHunks>0?<span className="inline-flex items-center rounded-full border border-line-strong bg-surface-2 px-2 py-0.5 text-[10px] tabular-nums text-ink-3">{tr("已全退回 0/{total}",{total:outcome.totalHunks})}</span>:null}
        {locked?<span className="inline-flex items-center gap-1 rounded-full border border-gold/25 bg-gold-soft px-2 py-0.5 text-[10px] text-gold" title={itemLocks.map(lock=>`「${lock.quote}」${lock.ambiguous?`（${tr("第 {count} 处",{count:lock.occurrenceIndex+1})}）`:""}`).join("\n")}><LockKeyhole className="size-3"/>{tr("锁定金句")}</span>:null}
        {violated?<span className="inline-flex items-center gap-1 rounded-full border border-danger/25 bg-danger/10 px-2 py-0.5 text-[10px] text-danger"><TriangleAlert className="size-3"/>{tr("违反锁金句")}</span>:null}
        {pending && !wholeBatch?<div className="ml-auto flex flex-wrap items-center gap-1">
          {canEdit && !isEditing?<button type="button" disabled={busy} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-40" onClick={()=>startInlineEdit(item)}><Pencil className="size-3"/>{tr("微调")}</button>:null}
          {hasFineTuning && !isEditing?<button type="button" disabled={busy} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40" onClick={()=>resetToAi(item.id)}>{tr("重置为 AI 建议")}</button>:null}
          <button type="button" disabled={busy||violated} title={violated?tr("此段会修改锁定金句，请先还原或解锁"):undefined} className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-3 py-1 text-accent transition-colors hover:bg-accent/20 disabled:opacity-40" onClick={()=>choose(item.id,true)}><Check className="size-3"/>{tr("保留")}</button>
          <button type="button" disabled={busy} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-3 transition-colors hover:bg-surface-2 disabled:opacity-40" onClick={()=>choose(item.id,false)}><RotateCcw className="size-3"/>{tr("还原")}</button>
        </div>:!pending?<span className="ml-auto text-ink-4">{tr("历史快照")}</span>:null}
      </div>
      {renderReasons(item)}
      {item.beforeText?<div className="mb-5 border-l border-line-strong pl-4">
        <span className="mb-1 block font-sans text-[10px] tracking-widest text-ink-4">{tr("原文")}</span>
        <p className="whitespace-pre-wrap text-ink-3">
          {item.type==="changed" && tokens.length>0
            ? tokens.map((token,i)=>{
                if (token.type==="same") return <span key={i}>{token.text}</span>;
                const hunk = token.hunk;
                if (!hunk.beforeText) return null;
                const accepted = isHunkAccepted(hunk.id, draft);
                const tip = accepted
                  ? (hunk.kind==="delete"
                      ? tr("点击保留原文「{before}」（取消删除）",{before:hunk.beforeText})
                      : tr("点击保留原文「{before}」（退回 AI 改为「{after}」）",{before:hunk.beforeText,after:hunk.afterText}))
                  : (hunk.kind==="delete"
                      ? tr("已保留原文 · 点击重新采纳删除「{before}」",{before:hunk.beforeText})
                      : tr("已保留原文 · 点击重新采纳 AI 改为「{after}」",{after:hunk.afterText}));
                const cls = accepted
                  ? "rounded-[3px] bg-danger/10 px-0.5 text-danger line-through decoration-danger/60 decoration-[1.5px]"
                  : "rounded-[3px] bg-surface-2 px-0.5 text-ink ring-1 ring-inset ring-line-strong";
                if (!canToggleHunks) return <span key={hunk.id} className={cls}>{hunk.beforeText}</span>;
                return <button
                  key={hunk.id}
                  type="button"
                  data-hunk-id={hunk.id}
                  data-hunk-accepted={accepted?"true":"false"}
                  title={tip}
                  className={cn("inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent", cls, accepted?"hover:bg-danger/20":"hover:bg-surface-3")}
                  onClick={()=>updateDraft(item.id, toggleUnitHunk(item, draft, hunk.id))}
                >{hunk.beforeText}</button>;
              })
            : <del className="rounded-[3px] bg-danger/10 px-0.5 text-danger decoration-danger/60">{item.beforeText}</del>}
        </p>
      </div>:null}
      {item.afterText || isEditing || outcome.isCustomized?<div className="border-l-2 border-accent/30 pl-4">
        <div className="mb-1 flex items-center gap-2 font-sans text-[10px]">
          <span className="tracking-widest text-accent/80">{item.beforeText?tr("修订稿"):tr("新稿")}</span>
          {canEdit && !isEditing?<span className="text-ink-4">{canToggleHunks?tr("点击高亮逐处切换 · 双击正文可微调"):tr("双击正文可微调")}</span>:null}
        </div>
        {isEditing?<div className="space-y-2">
          <textarea
            ref={editTextareaRef}
            value={editValue}
            onChange={(e)=>setEditValue(e.target.value)}
            onKeyDown={(e)=>{
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                commitInlineEdit(item);
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelInlineEdit();
              }
            }}
            rows={Math.max(3, Math.min(10, Math.ceil(editValue.length / 34)))}
            aria-label={tr("原地微调修订稿")}
            className="w-full resize-y rounded-lg border border-accent/40 bg-paper px-3 py-2 font-serif text-[16px] leading-[1.9] text-ink outline-none focus:border-accent"
          />
          <div className="flex flex-wrap items-center gap-2 font-sans text-[11px]">
            <span className="text-ink-4">{tr("Ctrl+Enter 完成 · Esc 取消")}</span>
            <div className="ml-auto flex items-center gap-1.5">
              <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[11px]" onClick={cancelInlineEdit}>{tr("取消")}</Button>
              <Button size="sm" variant="primary" className="h-7 px-3 text-[11px]" icon={<Check className="size-3"/>} onClick={()=>commitInlineEdit(item)}>{tr("完成")}</Button>
            </div>
          </div>
        </div>:outcome.isCustomized?<p
          className={cn("whitespace-pre-wrap text-ink", canEdit && "cursor-text rounded-md bg-accent/[0.04] px-2 py-1 ring-1 ring-accent/20")}
          title={canEdit?tr("双击继续微调"):undefined}
          onDoubleClick={()=>canEdit && startInlineEdit(item)}
        >{outcome.effectiveText}</p>:<p
          className={cn("whitespace-pre-wrap", canEdit && "cursor-text")}
          onDoubleClick={()=>canEdit && startInlineEdit(item)}
        >
          {item.type==="changed" && tokens.length>0
            ? tokens.map((token,i)=>{
                if (token.type==="same") return <span key={i}>{token.text}</span>;
                const hunk = token.hunk;
                const accepted = isHunkAccepted(hunk.id, draft);
                const onToggle = () => updateDraft(item.id, toggleUnitHunk(item, draft, hunk.id));
                if (hunk.kind==="replace") {
                  const text = accepted ? hunk.afterText : hunk.beforeText;
                  const tip = accepted
                    ? tr("点击还原此改动（恢复为「{before}」）",{before:hunk.beforeText})
                    : tr("已保留原文 · 点击重新采纳 AI 改为「{after}」",{after:hunk.afterText});
                  const cls = accepted
                    ? "rounded-[3px] bg-jade-soft px-0.5 text-jade underline decoration-jade/40 underline-offset-4"
                    : "rounded-[3px] border border-dashed border-ink-4/60 bg-surface-2 px-0.5 text-ink-2";
                  if (!canToggleHunks) return <span key={hunk.id} className={cls}>{text}</span>;
                  return <button
                    key={hunk.id}
                    type="button"
                    data-hunk-id={hunk.id}
                    data-hunk-accepted={accepted?"true":"false"}
                    title={tip}
                    className={cn("inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent", cls, accepted?"hover:bg-jade/20":"hover:bg-surface-3")}
                    onDoubleClick={(e)=>e.stopPropagation()}
                    onClick={onToggle}
                  >{text}</button>;
                }
                if (hunk.kind==="delete") {
                  if (!canToggleHunks) {
                    return accepted ? null : <span key={hunk.id} className="rounded-[3px] border border-dashed border-ink-4/60 bg-surface-2 px-0.5 text-ink-2">{hunk.beforeText}</span>;
                  }
                  const tip = accepted
                    ? tr("已采纳删除「{before}」· 点击恢复原文",{before:hunk.beforeText})
                    : tr("已保留原文 · 点击重新采纳删除「{before}」",{before:hunk.beforeText});
                  return <button
                    key={hunk.id}
                    type="button"
                    data-hunk-id={hunk.id}
                    data-hunk-accepted={accepted?"true":"false"}
                    title={tip}
                    className={cn(
                      "inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                      accepted
                        ? "mx-0.5 rounded-[3px] border border-danger/25 bg-danger/5 px-1 font-sans text-[12px] leading-snug text-danger/70 line-through hover:bg-danger/15"
                        : "rounded-[3px] border border-dashed border-ink-4/60 bg-surface-2 px-0.5 text-ink-2 hover:bg-surface-3",
                    )}
                    onDoubleClick={(e)=>e.stopPropagation()}
                    onClick={onToggle}
                  >{hunk.beforeText}</button>;
                }
                // insert
                const tip = accepted
                  ? tr("点击取消新增「{after}」",{after:hunk.afterText})
                  : tr("已跳过新增「{after}」· 点击重新采纳",{after:hunk.afterText});
                const cls = accepted
                  ? "rounded-[3px] bg-jade-soft px-0.5 text-jade underline decoration-jade/40 underline-offset-4"
                  : "mx-0.5 rounded-[3px] border border-dashed border-ink-4/40 bg-surface-2/60 px-1 font-sans text-[12px] leading-snug text-ink-4 line-through";
                if (!canToggleHunks) return accepted ? <span key={hunk.id} className={cls}>{hunk.afterText}</span> : null;
                return <button
                  key={hunk.id}
                  type="button"
                  data-hunk-id={hunk.id}
                  data-hunk-accepted={accepted?"true":"false"}
                  title={tip}
                  className={cn("inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent", cls, accepted?"hover:bg-jade/20":"hover:bg-surface-2")}
                  onDoubleClick={(e)=>e.stopPropagation()}
                  onClick={onToggle}
                >{hunk.afterText}</button>;
              })
            : <span className="rounded-[3px] bg-jade-soft px-0.5 text-jade">{item.afterText}</span>}
        </p>}
      </div>:null}
    </section>;
  };
  const blocks=splitBlocks(before),byId=new Map(units.filter(c=>c.type!=="added").map(c=>[c.id,c]));
  const additions=(anchor:string|null)=>units.filter(c=>c.type==="added"&&c.anchorId===anchor).map(renderChange);
  return <div ref={root} data-testid="agent-inline-review" className="ai-surface pb-8">
    <div ref={toolbar} className="sticky top-2 z-20 mb-7 overflow-hidden rounded-xl border border-line/80 bg-surface/95 shadow-sm backdrop-blur">
      <div className="flex items-start gap-3 px-4 pt-4">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"><FilePenLine className="size-4"/></span>
        <div className="min-w-0 flex-1 font-sans">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-[13px] font-medium text-ink">{pending?tr("审阅修订"):tr("修订存档")}</span><span className="text-[10px] tabular-nums text-ink-4">{pending?tr("{reviewed} / {total} 已审阅",{reviewed,total:units.length}):tr("{n} 处改动",{n:units.length,count:units.length})}</span></div>
          <p className="mt-1 truncate text-[11px] text-ink-3">{scope?.title}</p>
        </div>
        <button type="button" className="flex size-7 shrink-0 items-center justify-center rounded-full text-ink-4 transition-colors hover:bg-surface-2 hover:text-ink" aria-label={tr("返回正文编辑")} disabled={busy} onClick={onClose}><X className="size-3.5"/></button>
      </div>
      <div className="flex flex-wrap items-center gap-1 px-3 pb-3 pt-3">
        {total>1?<div className="mr-auto flex items-center gap-1"><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" icon={<ArrowUp className="size-3"/>} onClick={()=>jump(offset+active-1)}>{tr("上一处")}</Button><span className="px-1 font-mono text-[10px] tabular-nums text-ink-4">{offset+active+1}/{total}</span><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" icon={<ArrowDown className="size-3"/>} onClick={()=>jump(offset+active+1)}>{tr("下一处")}</Button></div>:null}
        {total===1?<Button size="sm" variant="ghost" className="mr-auto h-7 px-2 text-[11px]" icon={<LocateFixed className="size-3"/>} onClick={()=>jump(0)}>{tr("定位改动")}</Button>:null}
        {pending?<><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" disabled={busy} onClick={()=>void finish("none")}>{tr("全部还原")}</Button><Button size="sm" variant="secondary" className="ml-auto h-7 border-accent/20 bg-accent/10 px-3 text-[11px] text-accent shadow-none hover:bg-accent/20" loading={busy} disabled={!units.length} icon={<Check className="size-3"/>} onClick={()=>void finish(wholeBatch || !reviewed ? "all" : "reviewed")}>{wholeBatch ? tr("应用此项") : reviewed ? tr("确认审阅结果") : tr("全部保留")}</Button></>:null}
      </div>
      <div className="border-t border-line/60 bg-paper/40 px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] leading-relaxed text-ink-4">
          {pending?<><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-jade-soft ring-1 ring-jade/40"/><span className="text-jade">{tr("新增")}</span></span><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-danger/15 ring-1 ring-danger/40"/><span className="text-danger/80">{tr("删除（划线）")}</span></span><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] border border-dashed border-ink-4/60 bg-surface-2"/><span className="text-ink-3">{tr("已退回原文")}</span></span></>:null}
          <span>{pending?wholeBatch?tr("此候选会整体应用，包含正文和其他章节改动。"):tr("「全部保留」会直接写入修订。可点击高亮片段逐处开关、点「微调」或双击修订稿原地修改，最后点「确认审阅结果」落盘。"):tr("本轮修改的历史快照，关闭即可返回当前正文。")}</span>
        </div>
        {error?<p role="alert" className="mt-2 text-[11px] text-danger">{error}</p>:null}
      </div>
    </div>
    <div className="font-serif text-[17px] leading-[2.1] text-ink-2">{additions(null)}{blocks.map(b=><React.Fragment key={b.id}>{byId.has(b.id)?renderChange(byId.get(b.id)!):<p className="my-5 whitespace-pre-wrap">{b.text}</p>}{additions(b.id)}</React.Fragment>)}{!units.length?<p>{tr("内容没有变化。")}</p>:null}</div>
  </div>;
}
