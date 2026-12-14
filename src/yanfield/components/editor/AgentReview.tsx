"use client";
import * as React from "react";
import { ArrowDown, ArrowUp, Check, FilePenLine, LocateFixed, LockKeyhole, Pencil, Plus, RotateCcw, Strikethrough, Trash2, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { diffInline, splitBlocks } from "@/lib/diff/blocks";
import { chapterReviewSections, reviewUnits, type AgentReviewFocus } from "@/lib/editor/agent-review";
import {
  acceptWholeUnit,
  applyUnitCustomText,
  getUnitInlineHunks,
  isHunkAccepted,
  resetUnitToAiSuggestion,
  resolveUnitReview,
  revertWholeUnit,
  toggleUnitHunk,
  type UnitReviewDraft,
} from "@/lib/editor/review-hunks";
import {
  addMarkupOp,
  buildUnifiedReviewCommit,
  createEmptyManualReviewState,
  removeMarkupOp,
  renderMarkupSegments,
  resolveManualBlock,
  stripBlockEdgeNewlines,
  summarizeManualEdits,
  type ManualBlockDraft,
  type ManualReviewState,
  type MarkupOp,
} from "@/lib/editor/review-markup";
import { useEditorBridge } from "@/lib/editor/bridge";
import { ApiError, apiGet, apiPatch, notifyDataChanged, useApi } from "@/lib/client/api";
import { AGENT_UPDATED, broadcastRun, commitAgent } from "@/lib/ai/agent/client";
import type { AgentRun } from "@/lib/ai/agent/types";
import type { ChapterLockView } from "@/lib/types";
import { findLockViolations } from "@/lib/locks/guard";
import { describeLockViolations } from "@/lib/locks/violation-message";
import { useT } from "@/lib/i18n";
import { useMediaQuery, usePanelBreakpoints } from "@/lib/ui/hooks";
import { applyTouchIntent, type TouchIntent } from "@/lib/editor/touch-markup";
import { MarkupUndoBubble, TouchMarkupSheet } from "./AgentReviewTouchSheet";

export function AgentReview({initial,changeId,focus,onClose}:{initial:AgentRun;changeId:string;focus?:AgentReviewFocus;onClose:()=>void}) {
  const tr=useT();
  const [run,setRun]=React.useState(initial);
  const [drafts,setDrafts]=React.useState<Record<string,UnitReviewDraft>>({});
  const [manualByScope,setManualByScope]=React.useState<Record<string,ManualReviewState>>({});
  const [editingKey,setEditingKey]=React.useState<string|null>(null);
  const [editValue,setEditValue]=React.useState("");
  const [manualEditingBlock,setManualEditingBlock]=React.useState<number|null>(null);
  const [manualEditValue,setManualEditValue]=React.useState("");
  const [addingAfterBlock,setAddingAfterBlock]=React.useState<number|null>(null);
  const [addAfterValue,setAddAfterValue]=React.useState("");
  const [selectionPopup,setSelectionPopup]=React.useState<{
    blockIndex: number;
    start: number;
    end: number;
    selectedText: string;
    top: number;
    left: number;
    mode: "menu" | "replace" | "insert";
    insertSide: "before" | "after";
    inputValue: string;
  } | null>(null);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const [touchSheetBlock,setTouchSheetBlock]=React.useState<number|null>(null);
  const [undoConfirm,setUndoConfirm]=React.useState<{blockIndex:number;opId:string}|null>(null);
  // 触屏 / 窄屏判定：粗指针设备或面板宽度 < 768px。桌面鼠标悬停与划词浮动条完全不受影响。
  const coarsePointer=useMediaQuery("(pointer: coarse)");
  const {compact:panelCompact}=usePanelBreakpoints();
  const touchMode=coarsePointer||panelCompact;
  const [position,setPosition]=React.useState<{ key: string; index: number }>();
  const animateJump = React.useRef(false);
  const busyRef=React.useRef(false);
  const opSeqRef = React.useRef(0);
  const bridge=useEditorBridge(),root=React.useRef<HTMLDivElement>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  const editTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  const manualTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  const addAfterTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  const popupInputRef = React.useRef<HTMLInputElement>(null);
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
  React.useEffect(() => {
    if (manualEditingBlock === null) return;
    const el = manualTextareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [manualEditingBlock]);
  React.useEffect(() => {
    if (addingAfterBlock === null) return;
    const el = addAfterTextareaRef.current;
    if (el) el.focus();
  }, [addingAfterBlock]);
  React.useEffect(() => {
    if (!selectionPopup || selectionPopup.mode === "menu") return;
    popupInputRef.current?.focus();
  }, [selectionPopup?.mode, selectionPopup?.blockIndex]);
  React.useEffect(() => {
    if (!selectionPopup) return;
    const onPointerDown = (e: MouseEvent) => {
      // 整个界面挂在 shadow root 里：document 上的监听收到的是跨 shadow 边界后的重定向事件，
      // e.target 会变成 shadow host，于是「在 target 上 closest 工具栏」恒为 null，
      // 点工具栏里的按钮反而被当成「点了外部」。composedPath() 保留真实路径，必须用它判断。
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      const insideToolbar = path.length > 0
        ? path.some((node) => node instanceof Element && node.matches?.("[data-markup-toolbar]"))
        : Boolean((e.target as HTMLElement | null)?.closest?.("[data-markup-toolbar]"));
      if (insideToolbar) return;
      setSelectionPopup(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectionPopup(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [selectionPopup]);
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
  const originsFor = React.useCallback(
    (unit: (typeof units)[number]) => [
      ...new Set(
        patches
          .filter((patch) => patchHitsUnit(patch, unit))
          .map((patch) => patch.origin)
          .filter((o): o is NonNullable<typeof o> => Boolean(o)),
      ),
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
  const pending = change?.state === "pending";
  const wholeBatch = Boolean(change?.chapterBatch);
  const scopeKey = scope?.key ?? "";
  const canManualMarkup = pending && !wholeBatch;
  const blocks = React.useMemo(() => splitBlocks(before), [before]);
  const byId = React.useMemo(() => new Map(units.filter(c => c.type !== "added").map(c => [c.id, c])), [units]);
  const aiBlockIds = React.useMemo(() => new Set(byId.keys()), [byId]);
  const manualState = manualByScope[scopeKey] ?? createEmptyManualReviewState();
  const updateManualState = (updater: (prev: ManualReviewState) => ManualReviewState) => {
    setManualByScope((current) => ({
      ...current,
      [scopeKey]: updater(current[scopeKey] ?? createEmptyManualReviewState()),
    }));
  };
  const updateManualBlock = (blockIndex: number, next: ManualBlockDraft | undefined) => {
    updateManualState((prev) => {
      const nextBlocks = { ...prev.blocks };
      const empty = !next || (!next.deleteBlock && next.customText === undefined && !(next.ops && next.ops.length > 0));
      if (empty) delete nextBlocks[blockIndex];
      else nextBlocks[blockIndex] = next;
      return { ...prev, blocks: nextBlocks };
    });
  };
  const effectiveManualState = React.useMemo((): ManualReviewState => {
    let nextBlocks = manualState.blocks;
    let nextInsert = manualState.insertBlocksAfter;
    if (manualEditingBlock !== null) {
      nextBlocks = {
        ...nextBlocks,
        [manualEditingBlock]: { ...(nextBlocks[manualEditingBlock] ?? {}), customText: manualEditValue, deleteBlock: false },
      };
    }
    if (addingAfterBlock !== null && addAfterValue.trim().length > 0) {
      const existing = nextInsert[addingAfterBlock] ?? [];
      nextInsert = {
        ...nextInsert,
        [addingAfterBlock]: [...existing, addAfterValue],
      };
    }
    return { blocks: nextBlocks, insertBlocksAfter: nextInsert };
  }, [manualState, manualEditingBlock, manualEditValue, addingAfterBlock, addAfterValue]);
  const manualStats = React.useMemo(
    () => summarizeManualEdits(blocks, effectiveManualState, aiBlockIds),
    [blocks, effectiveManualState, aiBlockIds],
  );
  const hasManualEdits = manualStats.totalMarks > 0;
  // 按正文自然顺序组合 AI 修订单元与手动批改段，供顶部「上一处 / 下一处」统一跳转
  const navStops = React.useMemo(() => {
    const stops: Array<{ kind: "unit"; unitIndex: number; key: string } | { kind: "manual"; blockIndex: number; key: string }> = [];
    const touchedSet = new Set(manualStats.touchedBlockIndices);
    const pushAdded = (anchor: string | null) => {
      for (let i = 0; i < units.length; i += 1) {
        if (units[i].type === "added" && units[i].anchorId === anchor) {
          stops.push({ kind: "unit", unitIndex: i, key: `u:${i}` });
        }
      }
    };
    pushAdded(null);
    for (let bi = 0; bi < blocks.length; bi += 1) {
      const b = blocks[bi];
      const u = byId.get(b.id);
      if (u) {
        const ui = units.indexOf(u);
        if (ui >= 0) stops.push({ kind: "unit", unitIndex: ui, key: `u:${ui}` });
      } else if (touchedSet.has(bi)) {
        stops.push({ kind: "manual", blockIndex: bi, key: `m:${bi}` });
      }
      pushAdded(b.id);
    }
    return stops;
  }, [blocks, byId, units, manualStats.touchedBlockIndices]);
  const unitStopIndexMap = React.useMemo(() => {
    const map = new Map<number, number>();
    navStops.forEach((s, idx) => {
      if (s.kind === "unit") map.set(s.unitIndex, idx);
    });
    return map;
  }, [navStops]);
  const manualStopIndexMap = React.useMemo(() => {
    const map = new Map<number, number>();
    navStops.forEach((s, idx) => {
      if (s.kind === "manual") map.set(s.blockIndex, idx);
    });
    return map;
  }, [navStops]);
  const active = scope?.key === position?.key ? Math.min(position?.index ?? 0, Math.max(0, navStops.length - 1)) : 0;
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
  const scopeStopCount = (sectionKey: string, unitCount: number) =>
    sectionKey === scopeKey ? navStops.length : unitCount;
  const total = scopes.reduce((count, section) => count + scopeStopCount(section.key, section.units.length), 0);
  const offset = (scope ? scopes.slice(0, scopes.indexOf(scope)) : []).reduce(
    (count, section) => count + scopeStopCount(section.key, section.units.length),
    0,
  );
  const firstUnitId = units[0]?.id;
  const scrollToChange = React.useCallback((index: number, animate: boolean) => {
    const review = root.current;
    const section =
      review?.querySelector<HTMLElement>(`[data-review-stop="${index}"]`)
      ?? review?.querySelector<HTMLElement>(`[data-change-index="${index}"]`);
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
      const len = scopeStopCount(section.key, section.units.length);
      if (next < len) {
        animateJump.current = section.key === scopeKey;
        setPosition({ key: section.key, index: next });
        return;
      }
      next -= len;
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
  const nextOpId = () => `m_${++opSeqRef.current}`;
  const applyOpToBlock = (blockIndex: number, newOp: MarkupOp) => {
    const raw = blocks[blockIndex]?.text ?? "";
    const original = stripBlockEdgeNewlines(raw);
    const currentDraft = manualState.blocks[blockIndex];
    const res = addMarkupOp(currentDraft?.ops ?? [], newOp, original.length);
    if (!res.ok) {
      setError(tr(res.reason ?? "选区与已有批改重叠，请先撤销重叠批改或改用整段微调"));
      return false;
    }
    setError("");
    updateManualBlock(blockIndex, { ops: res.ops });
    return true;
  };
  const removeOpFromBlock = (blockIndex: number, opId: string) => {
    const currentDraft = manualState.blocks[blockIndex];
    if (!currentDraft?.ops?.length) return;
    const nextOps = removeMarkupOp(currentDraft.ops, opId);
    updateManualBlock(blockIndex, nextOps.length ? { ops: nextOps } : undefined);
  };
  /** 触屏意图 → review-markup 协议的唯一入口；返回 null 表示成功，否则是中文拒绝原因。 */
  const applyTouch = (intent: TouchIntent): string | null => {
    const res = applyTouchIntent(manualState, intent, blocks, nextOpId);
    if (!res.ok) return res.reason ?? "批改失败";
    setError("");
    setManualByScope((current) => ({ ...current, [scopeKey]: res.state }));
    return null;
  };
  /** 窄屏下放大段内改动点的点击热区；桌面端保持原有行内排版。 */
  const touchHunkClass = touchMode ? "mx-0.5 min-h-9 rounded-md px-1.5 py-1.5 leading-relaxed" : "";
  const touchActionClass = touchMode ? "min-h-10 px-3 py-2 text-[12px]" : "";
  const startManualBlockEdit = (blockIndex: number) => {
    if (!canManualMarkup || busy) return;
    setSelectionPopup(null);
    const resolved = resolveManualBlock(blocks[blockIndex]?.text ?? "", manualState.blocks[blockIndex]);
    setManualEditingBlock(blockIndex);
    setManualEditValue(resolved.deleteBlock ? stripBlockEdgeNewlines(blocks[blockIndex]?.text ?? "") : resolved.effectiveText);
  };
  const cancelManualBlockEdit = () => {
    setManualEditingBlock(null);
    setManualEditValue("");
  };
  const commitManualBlockEdit = (blockIndex: number) => {
    const original = stripBlockEdgeNewlines(blocks[blockIndex]?.text ?? "");
    if (manualEditValue === original) {
      updateManualBlock(blockIndex, undefined);
    } else {
      updateManualBlock(blockIndex, { customText: manualEditValue });
    }
    setManualEditingBlock(null);
    setManualEditValue("");
  };
  const toggleDeleteManualBlock = (blockIndex: number) => {
    if (!canManualMarkup || busy) return;
    setSelectionPopup(null);
    if (manualEditingBlock === blockIndex) cancelManualBlockEdit();
    const cur = manualState.blocks[blockIndex];
    if (cur?.deleteBlock) {
      updateManualBlock(blockIndex, undefined);
    } else {
      updateManualBlock(blockIndex, { deleteBlock: true });
    }
  };
  const startAddAfter = (blockIndex: number) => {
    if (!canManualMarkup || busy) return;
    setSelectionPopup(null);
    setAddingAfterBlock(blockIndex);
    setAddAfterValue("");
  };
  const cancelAddAfter = () => {
    setAddingAfterBlock(null);
    setAddAfterValue("");
  };
  const commitAddAfter = (blockIndex: number) => {
    const text = stripBlockEdgeNewlines(addAfterValue);
    if (text.trim()) {
      updateManualState((prev) => ({
        ...prev,
        insertBlocksAfter: {
          ...prev.insertBlocksAfter,
          [blockIndex]: [...(prev.insertBlocksAfter[blockIndex] ?? []), text],
        },
      }));
    }
    setAddingAfterBlock(null);
    setAddAfterValue("");
  };
  const removeInsertedParagraph = (blockIndex: number, idx: number) => {
    updateManualState((prev) => {
      const list = [...(prev.insertBlocksAfter[blockIndex] ?? [])];
      list.splice(idx, 1);
      const nextInsert = { ...prev.insertBlocksAfter };
      if (list.length === 0) delete nextInsert[blockIndex];
      else nextInsert[blockIndex] = list;
      return { ...prev, insertBlocksAfter: nextInsert };
    });
  };
  const handleContextSelection = (blockIndex: number, containerEl: HTMLElement) => {
    if (!canManualMarkup || busy) return;
    const draft = manualState.blocks[blockIndex];
    if (draft?.deleteBlock || draft?.customText !== undefined || manualEditingBlock === blockIndex) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopup((cur) => (cur?.blockIndex === blockIndex && cur.mode === "menu" ? null : cur));
      return;
    }
    const range = sel.getRangeAt(0);
    if (!containerEl.contains(range.startContainer) || !containerEl.contains(range.endContainer)) return;
    const findPlainSpan = (node: Node): HTMLElement | null => {
      const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
      return el?.closest<HTMLElement>('[data-seg-type="plain"][data-seg-start]') ?? null;
    };
    const startSpan = findPlainSpan(range.startContainer);
    const endSpan = findPlainSpan(range.endContainer);
    if (!startSpan || !endSpan) {
      setError(tr("选区与已有批改重叠，请先撤销重叠批改或改用整段微调"));
      return;
    }
    const startBase = Number(startSpan.dataset.segStart);
    const endBase = Number(endSpan.dataset.segStart);
    if (!Number.isFinite(startBase) || !Number.isFinite(endBase)) return;
    const start = startBase + range.startOffset;
    const end = endBase + range.endOffset;
    if (end <= start) return;
    const original = stripBlockEdgeNewlines(blocks[blockIndex]?.text ?? "");
    const selectedText = original.slice(start, end);
    if (!selectedText) return;
    const rootRect = root.current?.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    if (!rootRect) return;
    const top = Math.max(8, rangeRect.top - rootRect.top - 44);
    const rawLeft = rangeRect.left - rootRect.left + rangeRect.width / 2;
    const left = Math.max(120, Math.min(rootRect.width - 120, rawLeft));
    setError("");
    setSelectionPopup({
      blockIndex,
      start,
      end,
      selectedText,
      top,
      left,
      mode: "menu",
      insertSide: "after",
      inputValue: "",
    });
  };
  const submitSelectionPopup = () => {
    if (!selectionPopup) return;
    if (selectionPopup.mode === "replace") {
      const ok = applyOpToBlock(selectionPopup.blockIndex, {
        id: nextOpId(),
        type: "replace",
        start: selectionPopup.start,
        end: selectionPopup.end,
        text: selectionPopup.inputValue,
      });
      if (ok) {
        window.getSelection()?.removeAllRanges();
        setSelectionPopup(null);
      }
      return;
    }
    if (selectionPopup.mode === "insert") {
      if (!selectionPopup.inputValue) return;
      const offset = selectionPopup.insertSide === "before" ? selectionPopup.start : selectionPopup.end;
      const ok = applyOpToBlock(selectionPopup.blockIndex, {
        id: nextOpId(),
        type: "insert",
        offset,
        text: selectionPopup.inputValue,
      });
      if (ok) {
        window.getSelection()?.removeAllRanges();
        setSelectionPopup(null);
      }
    }
  };
  const finish=async(mode:"reviewed"|"all"|"none")=>{
    if(!change||busyRef.current||!pending)return;
    if (mode === "none") {
      setManualByScope((current) => {
        const copy = { ...current };
        delete copy[scopeKey];
        return copy;
      });
      setSelectionPopup(null);
      cancelManualBlockEdit();
      cancelAddAfter();
      cancelInlineEdit();
    }
    // 若作者正在微调/新增输入框内未点「完成」就直接点顶部「确认审阅结果」，自动折入当前输入内容避免丢字
    const draftsByUnitId: Record<string, UnitReviewDraft | undefined> = {};
    for (const unit of units) {
      const key = choiceKey(unit.id);
      if (mode !== "none" && editingKey === key) {
        draftsByUnitId[unit.id] = applyUnitCustomText(drafts[key], editValue);
      } else {
        draftsByUnitId[unit.id] = drafts[key];
      }
    }
    const unified = mode === "none"
      ? {
          blocks: [] as string[],
          blockOverrides: {} as Record<string, string>,
          manualBlockOverrides: {} as Record<string, string | null>,
          manualInsertAfter: {} as Record<string, string[]>,
          hasAnyChanges: false,
        }
      : buildUnifiedReviewCommit({
          beforeBlocks: blocks,
          units,
          unitDrafts: draftsByUnitId,
          manualState: effectiveManualState,
          mode,
        });
    if (mode !== "none") {
      const acceptedBlockSet = new Set(unified.blocks);
      const aiBlocked = units.some((unit) => {
        if (!unit.ids.some((id) => acceptedBlockSet.has(id))) return false;
        const outcome = resolveUnitReview(unit, draftsByUnitId[unit.id]);
        const locks = chapterLocks.filter(lock => lock.status === "active" && (unit.beforeText ?? "").includes(lock.quote));
        return findLockViolations(unit.beforeText ?? "", outcome.effectiveText, locks).length > 0;
      });
      const manualBlocked = blocks.some((b) => {
        if (!Object.hasOwn(unified.manualBlockOverrides, b.id)) return false;
        const afterVal = unified.manualBlockOverrides[b.id] ?? "";
        const locks = chapterLocks.filter(lock => lock.status === "active" && b.text.includes(lock.quote));
        return findLockViolations(b.text, afterVal, locks).length > 0;
      });
      if (aiBlocked || manualBlocked) {
        setError(tr("存在会修改锁定金句的段落，请先还原或解锁"));
        return;
      }
    }
    busyRef.current=true;setBusy(true);setError("");
    const hasOverrides = Object.keys(unified.blockOverrides).length > 0;
    const hasManualOverrides = Object.keys(unified.manualBlockOverrides).length > 0;
    const hasManualInserts = Object.keys(unified.manualInsertAfter).length > 0;
    try {
      if (mode !== "none" && (wholeBatch || unified.hasAnyChanges)) {
        const selection = wholeBatch
          ? { id: change.id }
          : {
              id: change.id,
              blocks: unified.blocks,
              ...(hasOverrides ? { blockOverrides: unified.blockOverrides } : {}),
              ...(hasManualOverrides ? { manualBlockOverrides: unified.manualBlockOverrides } : {}),
              ...(hasManualInserts ? { manualInsertAfter: unified.manualInsertAfter } : {}),
            };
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
    if (prev.decision === true && (prev.customText !== undefined || prev.hunkChoices)) {
      updateDraft(id, {
        ...(prev.hunkChoices ? { hunkChoices: { ...prev.hunkChoices } } : {}),
        ...(prev.customText !== undefined ? { customText: prev.customText } : {}),
      });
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

    const stopIdx = unitStopIndexMap.get(index);
    if(pending && draft?.decision!==undefined && !isEditing)return <section key={item.id} data-change-index={index} data-review-stop={stopIdx} className={cn("my-5 border-l-2 pl-4", draft.decision?"border-jade/50":"border-danger/40")}>
      <button type="button" disabled={busy} className={cn("mb-1 font-sans text-[10px]", draft.decision?"text-jade":"text-danger/80")} onClick={()=>reopenCollapsed(item.id)}>
        {draft.decision
          ? (outcome.isCustomized
              ? tr("已微调保留 · 重新审阅")
              : outcome.isPartial
                ? tr("已部分保留 {accepted}/{total} · 重新审阅", { accepted: outcome.acceptedHunks, total: outcome.totalHunks })
                : tr("已保留 · 重新审阅"))
          : tr("已还原 · 重新审阅")}
      </button>
      {renderReasons(item)}
      <p className={cn("whitespace-pre-wrap", draft.decision?"":"text-ink-3")}>{draft.decision?outcome.effectiveText:item.beforeText}</p>
    </section>;

    return <section key={item.id} data-change-index={index} data-review-stop={stopIdx} className="my-7 border-t border-line/70 pt-3">
      <div className="mb-4 flex flex-wrap items-center gap-2 font-sans text-[11px]">
        <span className="mr-1 font-mono text-accent">{String(index+1).padStart(2,"0")}</span>
        <span className="text-ink-4">{item.beforeText?(item.afterText?tr("文字修订"):tr("删去段落")):tr("新增正文")}</span>
        {originsFor(item).map((origin) => {
          const badge =
            origin === "logic_fix"
              ? { label: tr("逻辑修复"), cls: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300" }
              : origin === "rewrite"
                ? { label: tr("改写"), cls: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300" }
                : { label: tr("文风润色"), cls: "border-jade/30 bg-jade-soft text-jade" };
          return (
            <span
              key={origin}
              className={cn("inline-flex shrink-0 whitespace-nowrap items-center rounded-full border px-2 py-0.5 text-[10px]", badge.cls)}
            >
              {badge.label}
            </span>
          );
        })}
        {outcome.isCustomized?<span className="inline-flex items-center rounded-full border border-accent/25 bg-accent/10 px-2 py-0.5 text-[10px] text-accent">{tr("已微调")}</span>:null}
        {!outcome.isCustomized && outcome.isPartial?<span className="inline-flex items-center rounded-full border border-gold/25 bg-gold-soft px-2 py-0.5 text-[10px] tabular-nums text-gold">{tr("部分保留 {accepted}/{total}",{accepted:outcome.acceptedHunks,total:outcome.totalHunks})}</span>:null}
        {!outcome.isCustomized && Boolean(draft?.hunkChoices) && outcome.acceptedHunks===0 && outcome.totalHunks>0?<span className="inline-flex items-center rounded-full border border-line-strong bg-surface-2 px-2 py-0.5 text-[10px] tabular-nums text-ink-3">{tr("已全退回 0/{total}",{total:outcome.totalHunks})}</span>:null}
        {locked?<span className="inline-flex items-center gap-1 rounded-full border border-gold/25 bg-gold-soft px-2 py-0.5 text-[10px] text-gold" title={itemLocks.map(lock=>`「${lock.quote}」${lock.ambiguous?`（${tr("第 {count} 处",{count:lock.occurrenceIndex+1})}）`:""}`).join("\n")}><LockKeyhole className="size-3"/>{tr("锁定金句")}</span>:null}
        {violated?<span className="inline-flex items-center gap-1 rounded-full border border-danger/25 bg-danger/10 px-2 py-0.5 text-[10px] text-danger"><TriangleAlert className="size-3"/>{tr("违反锁金句")}</span>:null}
        {pending && !wholeBatch?<div className={cn("ml-auto flex flex-wrap items-center",touchMode?"w-full gap-2 pt-1":"gap-1")}>
          {canEdit && !isEditing?<button type="button" disabled={busy} className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-40",touchActionClass)} onClick={()=>startInlineEdit(item)}><Pencil className="size-3"/>{tr("微调")}</button>:null}
          {hasFineTuning && !isEditing?<button type="button" disabled={busy} className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40",touchActionClass)} onClick={()=>resetToAi(item.id)}>{tr("重置为 AI 建议")}</button>:null}
          <button type="button" disabled={busy||violated} title={violated?tr("此段会修改锁定金句，请先还原或解锁"):undefined} className={cn("inline-flex items-center gap-1 rounded-full bg-accent/10 px-3 py-1 text-accent transition-colors hover:bg-accent/20 disabled:opacity-40",touchActionClass)} onClick={()=>choose(item.id,true)}><Check className="size-3"/>{hasFineTuning?tr("确认当前"):tr("保留")}</button>
          <button type="button" disabled={busy} className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ink-3 transition-colors hover:bg-surface-2 disabled:opacity-40",touchActionClass)} onClick={()=>choose(item.id,false)}><RotateCcw className="size-3"/>{tr("还原")}</button>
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
                  className={cn("inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent", cls, accepted?"hover:bg-danger/20":"hover:bg-surface-3", touchHunkClass)}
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
                    className={cn("inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent", cls, accepted?"hover:bg-jade/20":"hover:bg-surface-3", touchHunkClass)}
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
                      touchHunkClass,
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
                  className={cn("inline cursor-pointer align-baseline transition-colors focus-visible:outline-2 focus-visible:outline-accent", cls, accepted?"hover:bg-jade/20":"hover:bg-surface-2", touchHunkClass)}
                  onDoubleClick={(e)=>e.stopPropagation()}
                  onClick={onToggle}
                >{hunk.afterText}</button>;
              })
            : <span className="rounded-[3px] bg-jade-soft px-0.5 text-jade">{item.afterText}</span>}
        </p>}
      </div>:null}
    </section>;
  };
  const renderContextBlock = (block: (typeof blocks)[number], blockIndex: number) => {
    const original = stripBlockEdgeNewlines(block.text);
    const draft = manualState.blocks[blockIndex];
    const isEditing = manualEditingBlock === blockIndex;
    const isAddingAfter = addingAfterBlock === blockIndex;
    const resolved = resolveManualBlock(block.text, isEditing ? { customText: manualEditValue } : draft);
    const insertedAfter = manualState.insertBlocksAfter[blockIndex] ?? [];
    const blockLocks = chapterLocks.filter(lock => lock.status === "active" && block.text.includes(lock.quote));
    const blockViolated = resolved.modified && findLockViolations(block.text, resolved.deleteBlock ? "" : resolved.effectiveText, blockLocks).length > 0;
    const stopIdx = manualStopIndexMap.get(blockIndex);
    const segments = renderMarkupSegments(original, draft?.ops ?? []);

    return (
      <div
        key={block.id}
        data-context-block-index={blockIndex}
        data-review-stop={stopIdx}
        className={cn(
          "group relative my-5 rounded-lg transition-colors",
          resolved.modified && "border-l-2 border-sky-500/50 bg-sky-500/[0.025] py-1.5 pl-3.5 pr-2",
          resolved.deleteBlock && "border-danger/50 bg-danger/[0.03]",
        )}
      >
        {canManualMarkup ? (
          <div
            className={cn(
              "mb-1 flex flex-wrap items-center gap-1.5 font-sans text-[10.5px] transition-opacity",
              resolved.modified || isEditing || isAddingAfter || touchMode
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
            )}
          >
            {resolved.deleteBlock ? (
              <span className="inline-flex items-center rounded-full border border-danger/25 bg-danger/10 px-2 py-0.5 text-[10px] text-danger">
                {tr("已标记删段")}
              </span>
            ) : resolved.mode === "customText" ? (
              <span className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
                {tr("手动微调")}
              </span>
            ) : resolved.mode === "markup" ? (
              <span className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] tabular-nums text-sky-700 dark:text-sky-300">
                {tr("手动批改 {count} 处", { count: resolved.opCount })}
              </span>
            ) : null}
            {blockViolated ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-danger/25 bg-danger/10 px-2 py-0.5 text-[10px] text-danger">
                <TriangleAlert className="size-3" />{tr("违反锁金句")}
              </span>
            ) : null}
            {touchMode ? (
              <button
                type="button"
                disabled={busy}
                data-touch-markup-entry={blockIndex}
                className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 transition-colors hover:bg-surface-2"
                onClick={() => { setUndoConfirm(null); setTouchSheetBlock(blockIndex); }}
              >
                <Pencil className="size-3.5" />{tr("批改")}
              </button>
            ) : null}
            <div className={cn("ml-auto flex flex-wrap items-center gap-1", touchMode && "hidden")}>
              {!isEditing ? (
                <button
                  type="button"
                  disabled={busy}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40"
                  onClick={() => startManualBlockEdit(blockIndex)}
                >
                  <Pencil className="size-3" />{tr("微调")}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40"
                onClick={() => startAddAfter(blockIndex)}
              >
                <Plus className="size-3" />{tr("段后加段")}
              </button>
              <button
                type="button"
                disabled={busy}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors disabled:opacity-40",
                  resolved.deleteBlock
                    ? "bg-surface-2 text-ink hover:bg-surface-3"
                    : "text-ink-3 hover:bg-danger/10 hover:text-danger",
                )}
                onClick={() => toggleDeleteManualBlock(blockIndex)}
              >
                {resolved.deleteBlock ? <><RotateCcw className="size-3" />{tr("还原")}</> : <><Trash2 className="size-3" />{tr("删此段")}</>}
              </button>
              {resolved.modified && !resolved.deleteBlock && !isEditing ? (
                <button
                  type="button"
                  disabled={busy}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40"
                  onClick={() => updateManualBlock(blockIndex, undefined)}
                >
                  <RotateCcw className="size-3" />{tr("还原")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {isEditing ? (
          <div className="space-y-2">
            <textarea
              ref={manualTextareaRef}
              value={manualEditValue}
              onChange={(e) => setManualEditValue(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  commitManualBlockEdit(blockIndex);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelManualBlockEdit();
                }
              }}
              rows={Math.max(3, Math.min(10, Math.ceil(manualEditValue.length / 34)))}
              aria-label={tr("微调上下文段落")}
              className="w-full resize-y rounded-lg border border-sky-500/40 bg-paper px-3 py-2 font-serif text-[16px] leading-[1.9] text-ink outline-none focus:border-sky-500"
            />
            <div className="flex flex-wrap items-center gap-2 font-sans text-[11px]">
              <span className="text-ink-4">{tr("Ctrl+Enter 完成 · Esc 取消")}</span>
              <div className="ml-auto flex items-center gap-1.5">
                <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[11px]" onClick={cancelManualBlockEdit}>{tr("取消")}</Button>
                <Button size="sm" variant="primary" className="h-7 px-3 text-[11px]" icon={<Check className="size-3" />} onClick={() => commitManualBlockEdit(blockIndex)}>{tr("完成")}</Button>
              </div>
            </div>
          </div>
        ) : resolved.deleteBlock ? (
          <p className="whitespace-pre-wrap text-danger/80 line-through decoration-danger/60 decoration-[1.5px]">
            {original}
          </p>
        ) : resolved.mode === "customText" ? (
          <p
            className={cn("whitespace-pre-wrap", canManualMarkup && "cursor-text")}
            title={canManualMarkup ? tr("双击继续微调") : undefined}
            onDoubleClick={() => canManualMarkup && startManualBlockEdit(blockIndex)}
          >
            {diffInline(original, resolved.effectiveText).map((seg, i) => {
              if (seg.type === "same") return <span key={i}>{seg.text}</span>;
              if (seg.type === "del") {
                return <del key={i} className="rounded-[3px] bg-danger/10 px-0.5 text-danger decoration-danger/60">{seg.text}</del>;
              }
              return <ins key={i} className="rounded-[3px] bg-sky-500/15 px-0.5 text-sky-700 no-underline underline decoration-sky-500/50 underline-offset-4 dark:text-sky-300">{seg.text}</ins>;
            })}
          </p>
        ) : (
          <p
            className={cn("whitespace-pre-wrap", touchMode && canManualMarkup && "cursor-pointer")}
            onMouseUp={touchMode ? undefined : (e) => handleContextSelection(blockIndex, e.currentTarget)}
            onKeyUp={touchMode ? undefined : (e) => handleContextSelection(blockIndex, e.currentTarget)}
            onDoubleClick={touchMode ? undefined : () => canManualMarkup && startManualBlockEdit(blockIndex)}
            onClick={touchMode && canManualMarkup ? () => setTouchSheetBlock(blockIndex) : undefined}
          >
            {segments.map((seg, i) => {
              if (seg.type === "plain") {
                return (
                  <span key={`p_${i}_${seg.start}`} data-seg-type="plain" data-seg-start={seg.start} data-seg-end={seg.end}>
                    {seg.text}
                  </span>
                );
              }
              if (seg.type === "deleted") {
                return (
                  <button
                    key={`d_${seg.opId}_${i}`}
                    type="button"
                    data-markup-op={seg.opId}
                    data-markup-kind="deleted"
                    title={tr("点击撤销此批改")}
                    className="inline cursor-pointer rounded-[3px] bg-danger/10 px-0.5 align-baseline text-danger line-through decoration-danger/60 decoration-[1.5px] transition-colors hover:bg-danger/20"
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      // 触屏先弹单步确认气泡防误触；桌面端保持一键撤销。
                      if (!touchMode) { removeOpFromBlock(blockIndex, seg.opId); return; }
                      e.stopPropagation();
                      setUndoConfirm({ blockIndex, opId: seg.opId });
                    }}
                  >
                    {seg.text}
                  </button>
                );
              }
              return (
                <button
                  key={`i_${seg.opId}_${i}`}
                  type="button"
                  data-markup-op={seg.opId}
                  data-markup-kind="inserted"
                  title={tr("点击撤销此批改")}
                  className="inline cursor-pointer rounded-[3px] bg-sky-500/15 px-0.5 align-baseline text-sky-700 underline decoration-sky-500/50 underline-offset-4 transition-colors hover:bg-sky-500/25 dark:text-sky-300"
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    if (!touchMode) { removeOpFromBlock(blockIndex, seg.opId); return; }
                    e.stopPropagation();
                    setUndoConfirm({ blockIndex, opId: seg.opId });
                  }}
                >
                  {seg.text}
                </button>
              );
            })}
          </p>
        )}

        {undoConfirm?.blockIndex === blockIndex ? (
          <MarkupUndoBubble
            open
            onCancel={() => setUndoConfirm(null)}
            onConfirm={() => {
              applyTouch({ kind: "undo-op", blockIndex, opId: undoConfirm.opId });
              setUndoConfirm(null);
            }}
          />
        ) : null}

        {insertedAfter.length > 0 ? (
          <div className="mt-2.5 space-y-2 border-l-2 border-sky-500/40 pl-3.5">
            {insertedAfter.map((para, idx) => (
              <div key={idx} className="rounded-md bg-sky-500/[0.06] px-2.5 py-1.5">
                <div className="mb-1 flex items-center gap-2 font-sans text-[10px]">
                  <span className="text-sky-700 dark:text-sky-300">{tr("新增段落")}</span>
                  {canManualMarkup ? (
                    <button
                      type="button"
                      disabled={busy}
                      className="ml-auto text-ink-3 transition-colors hover:text-danger"
                      onClick={() => removeInsertedParagraph(blockIndex, idx)}
                    >
                      {tr("撤销此批改")}
                    </button>
                  ) : null}
                </div>
                <p className="whitespace-pre-wrap text-ink">{para}</p>
              </div>
            ))}
          </div>
        ) : null}

        {isAddingAfter ? (
          <div className="mt-2.5 space-y-2 rounded-lg border border-sky-500/35 bg-paper p-2.5">
            <textarea
              ref={addAfterTextareaRef}
              value={addAfterValue}
              onChange={(e) => setAddAfterValue(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  commitAddAfter(blockIndex);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelAddAfter();
                }
              }}
              rows={3}
              placeholder={tr("输入要插入此段之后的新段落正文…")}
              aria-label={tr("段后新增段落")}
              className="w-full resize-y rounded border border-line/70 bg-surface px-2.5 py-1.5 font-serif text-[16px] leading-[1.9] text-ink outline-none focus:border-sky-500"
            />
            <div className="flex flex-wrap items-center gap-2 font-sans text-[11px]">
              <span className="text-ink-4">{tr("Ctrl+Enter 添加 · Esc 取消")}</span>
              <div className="ml-auto flex items-center gap-1.5">
                <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[11px]" onClick={cancelAddAfter}>{tr("取消")}</Button>
                <Button size="sm" variant="primary" className="h-7 px-3 text-[11px]" disabled={!addAfterValue.trim()} icon={<Plus className="size-3" />} onClick={() => commitAddAfter(blockIndex)}>{tr("添加段落")}</Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  };
  const additions=(anchor:string|null)=>units.filter(c=>c.type==="added"&&c.anchorId===anchor).map(renderChange);
  return <div ref={root} data-testid="agent-inline-review" data-touch-mode={touchMode?"true":"false"} className="ai-surface relative pb-8" style={{paddingBottom:"max(2rem, var(--yf-bottom-pad, 0px))"}}>
    <div ref={toolbar} style={{top:"max(0.5rem, var(--yf-top-pad, 0px))"}} className="sticky z-20 mb-7 overflow-hidden rounded-xl border border-line/80 bg-surface/95 shadow-sm backdrop-blur">
      <div className="flex items-start gap-3 px-4 pt-4">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"><FilePenLine className="size-4"/></span>
        <div className="min-w-0 flex-1 font-sans">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13px] font-medium text-ink">{pending?tr("审阅修订"):tr("修订存档")}</span>
            <span className="text-[10px] tabular-nums text-ink-4">
              {pending
                ? hasManualEdits
                  ? tr("AI 修订 {reviewed}/{total} · 手动批改 {manual} 处", { reviewed, total: units.length, manual: manualStats.totalMarks })
                  : tr("{reviewed} / {total} 已审阅", { reviewed, total: units.length })
                : tr("{n} 处改动", { n: units.length, count: units.length })}
            </span>
          </div>
          <p className="mt-1 truncate text-[11px] text-ink-3">{scope?.title}</p>
        </div>
        <button type="button" className="flex size-7 shrink-0 items-center justify-center rounded-full text-ink-4 transition-colors hover:bg-surface-2 hover:text-ink" aria-label={tr("返回正文编辑")} disabled={busy} onClick={onClose}><X className="size-3.5"/></button>
      </div>
      <div className="flex flex-wrap items-center gap-1 px-3 pb-3 pt-3">
        {total>1?<div className="mr-auto flex items-center gap-1"><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" icon={<ArrowUp className="size-3"/>} onClick={()=>jump(offset+active-1)}>{tr("上一处")}</Button><span className="px-1 font-mono text-[10px] tabular-nums text-ink-4">{offset+active+1}/{total}</span><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" icon={<ArrowDown className="size-3"/>} onClick={()=>jump(offset+active+1)}>{tr("下一处")}</Button></div>:null}
        {total===1?<Button size="sm" variant="ghost" className="mr-auto h-7 px-2 text-[11px]" icon={<LocateFixed className="size-3"/>} onClick={()=>jump(0)}>{tr("定位改动")}</Button>:null}
        {pending?<><Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" disabled={busy} onClick={()=>void finish("none")}>{tr("全部还原")}</Button><Button size="sm" variant="secondary" className="ml-auto h-7 border-accent/20 bg-accent/10 px-3 text-[11px] text-accent shadow-none hover:bg-accent/20" loading={busy} disabled={!units.length && !hasManualEdits} icon={<Check className="size-3"/>} onClick={()=>void finish(wholeBatch || (!reviewed && !hasManualEdits) ? "all" : "reviewed")}>{wholeBatch ? tr("应用此项") : (reviewed || hasManualEdits) ? tr("确认审阅结果") : tr("全部保留")}</Button></>:null}
      </div>
      <div className="border-t border-line/60 bg-paper/40 px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] leading-relaxed text-ink-4">
          {pending?<><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-jade-soft ring-1 ring-jade/40"/><span className="text-jade">{tr("新增")}</span></span><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-danger/15 ring-1 ring-danger/40"/><span className="text-danger/80">{tr("删除（划线）")}</span></span><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] bg-sky-500/20 ring-1 ring-sky-500/40"/><span className="text-sky-700 dark:text-sky-300">{tr("手动批改")}</span></span><span className="inline-flex items-center gap-1"><span aria-hidden className="size-2 rounded-[2px] border border-dashed border-ink-4/60 bg-surface-2"/><span className="text-ink-3">{tr("已退回原文")}</span></span></>:null}
          <span>{pending?wholeBatch?tr("此候选会整体应用，包含正文和其他章节改动。"):tr("「全部保留」会直接写入修订。可点击高亮片段逐处开关、划选未改动段落进行划线删除/替换/插入或双击微调，最后点「确认审阅结果」原子落盘。"):tr("本轮修改的历史快照，关闭即可返回当前正文。")}</span>
        </div>
        {error?<p role="alert" className="mt-2 text-[11px] text-danger">{error}</p>:null}
      </div>
    </div>
    {selectionPopup && canManualMarkup ? (
      <div
        data-markup-toolbar
        style={{ top: selectionPopup.top, left: selectionPopup.left }}
        className="absolute z-30 -translate-x-1/2 rounded-lg border border-line-strong bg-surface px-1.5 py-1 font-sans text-[11px] shadow-md"
      >
        {selectionPopup.mode === "menu" ? (
          <div className="flex items-center gap-1 whitespace-nowrap">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-danger transition-colors hover:bg-danger/10"
              onClick={() => {
                const ok = applyOpToBlock(selectionPopup.blockIndex, {
                  id: nextOpId(),
                  type: "delete",
                  start: selectionPopup.start,
                  end: selectionPopup.end,
                });
                if (ok) {
                  window.getSelection()?.removeAllRanges();
                  setSelectionPopup(null);
                }
              }}
            >
              <Strikethrough className="size-3" />{tr("划线删除")}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-ink transition-colors hover:bg-surface-2"
              onClick={() => setSelectionPopup({ ...selectionPopup, mode: "replace", inputValue: selectionPopup.selectedText })}
            >
              {tr("替换")}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-sky-700 transition-colors hover:bg-sky-500/10 dark:text-sky-300"
              onClick={() => setSelectionPopup({ ...selectionPopup, mode: "insert", inputValue: "" })}
            >
              {tr("前/后插入")}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
              onClick={() => startManualBlockEdit(selectionPopup.blockIndex)}
            >
              <Pencil className="size-3" />{tr("整段微调")}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            {selectionPopup.mode === "insert" ? (
              <div className="inline-flex rounded border border-line bg-surface-2 p-0.5 text-[10px]">
                <button
                  type="button"
                  className={cn("rounded px-1.5 py-0.5", selectionPopup.insertSide === "before" ? "bg-surface text-ink shadow-xs" : "text-ink-3")}
                  onClick={() => setSelectionPopup({ ...selectionPopup, insertSide: "before" })}
                >
                  {tr("前插")}
                </button>
                <button
                  type="button"
                  className={cn("rounded px-1.5 py-0.5", selectionPopup.insertSide === "after" ? "bg-surface text-ink shadow-xs" : "text-ink-3")}
                  onClick={() => setSelectionPopup({ ...selectionPopup, insertSide: "after" })}
                >
                  {tr("后插")}
                </button>
              </div>
            ) : null}
            <input
              ref={popupInputRef}
              type="text"
              value={selectionPopup.inputValue}
              onChange={(e) => setSelectionPopup({ ...selectionPopup, inputValue: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitSelectionPopup();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setSelectionPopup(null);
                }
              }}
              placeholder={selectionPopup.mode === "replace" ? tr("输入替换文本…") : tr("输入插入文本…")}
              className="h-7 w-44 rounded border border-line-strong bg-paper px-2 text-[12px] text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={selectionPopup.mode === "insert" && !selectionPopup.inputValue}
              className="inline-flex h-7 items-center rounded bg-accent px-2 text-[11px] text-white disabled:opacity-40"
              onClick={submitSelectionPopup}
            >
              {tr("确定")}
            </button>
            <button
              type="button"
              className="inline-flex h-7 items-center rounded px-1.5 text-ink-3 hover:bg-surface-2"
              onClick={() => setSelectionPopup(null)}
            >
              <X className="size-3" />
            </button>
          </div>
        )}
      </div>
    ) : null}
    <div className="font-serif text-[17px] leading-[2.1] text-ink-2">{additions(null)}{blocks.map((b,bi)=><React.Fragment key={b.id}>{byId.has(b.id)?renderChange(byId.get(b.id)!):renderContextBlock(b,bi)}{additions(b.id)}</React.Fragment>)}{!units.length?<p>{tr("内容没有变化。")}</p>:null}</div>
    {touchMode && pending ? (
      <div
        data-testid="agent-touch-confirm-bar"
        className="sticky z-20 mt-6 flex flex-wrap items-center gap-2 rounded-xl border border-line/80 bg-surface/95 px-3 py-2.5 shadow-sm backdrop-blur"
        style={{bottom:"var(--yf-bottom-pad, 0px)"}}
      >
        <Button size="sm" variant="ghost" className="min-h-10" disabled={busy} onClick={()=>void finish("none")}>{tr("全部还原")}</Button>
        <Button size="sm" variant="primary" className="ml-auto min-h-10 px-4" loading={busy} disabled={!units.length && !hasManualEdits} icon={<Check className="size-3"/>} onClick={()=>void finish(wholeBatch || (!reviewed && !hasManualEdits) ? "all" : "reviewed")}>{wholeBatch ? tr("应用此项") : (reviewed || hasManualEdits) ? tr("确认审阅结果") : tr("全部保留")}</Button>
      </div>
    ) : null}
    {touchMode && touchSheetBlock !== null && canManualMarkup && blocks[touchSheetBlock] ? (
      <TouchMarkupSheet
        open
        onClose={() => setTouchSheetBlock(null)}
        blockIndex={touchSheetBlock}
        originalText={stripBlockEdgeNewlines(blocks[touchSheetBlock].text)}
        effectiveText={resolveManualBlock(blocks[touchSheetBlock].text, manualState.blocks[touchSheetBlock]).effectiveText}
        draft={manualState.blocks[touchSheetBlock]}
        insertedAfter={manualState.insertBlocksAfter[touchSheetBlock] ?? []}
        onIntent={applyTouch}
      />
    ) : null}
  </div>;
}
