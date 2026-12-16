"use client";
import * as React from "react";
import { useT } from "@/lib/i18n";
import { useMediaQuery, usePanelBreakpoints } from "@/lib/ui/hooks";
import { cn } from "@/lib/ui/cn";
import { Button } from "@/components/ui/kit";
import { useEditorBridge } from "@/lib/editor/bridge";
import { ApiError, apiGet, apiPatch, notifyDataChanged, useApi } from "@/lib/client/api";
import { AGENT_UPDATED, broadcastRun, commitAgent } from "@/lib/ai/agent/client";
import type { AgentRun } from "@/lib/ai/agent/types";
import type { ChapterLockView } from "@/lib/types";
import { findLockViolations } from "@/lib/locks/guard";
import { describeLockViolations } from "@/lib/locks/violation-message";
import { applyTouchIntent, type TouchIntent } from "@/lib/editor/touch-markup";
import { MarkupUndoBubble, TouchMarkupSheet } from "./AgentReviewTouchSheet";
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
import {
  ArrowDown,
  ArrowUp,
  Check,
  FilePenLine,
  LocateFixed,
  LockKeyhole,
  Pencil,
  Plus,
  RotateCcw,
  Strikethrough,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

export function AgentReview({initial,changeId,focus,onClose}:{initial:AgentRun;changeId:string;focus?:AgentReviewFocus;onClose:()=>void}) {
  const translator=useT();
  const [agentRun,setAgentRun]=React.useState(initial);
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
    const receive=(value:AgentRun)=>{if(live && value.id===initial.id)setAgentRun(current=>value.updatedAt>=current.updatedAt?value:current);};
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
  const initialChange = agentRun.changes.find(change => change.id === changeId);
  const initialPending = initialChange?.state === "pending";
  const reviewScopes = React.useMemo(() => agentRun.changes
    .filter(change => initialPending ? change.state === "pending" : change.state === "applied" || change.state === "reverted")
    .flatMap(change => chapterReviewSections(change).map(section => ({
      ...section, change, key: `${change.id}:${section.chapterId ?? ""}`, units: reviewUnits(section.before, section.after),
    }))).filter(section => section.units.length > 0), [agentRun, initialPending]);
  const scope = reviewScopes.find(section => section.key === position?.key)
    ?? reviewScopes.find(section => section.change.id === changeId) ?? reviewScopes[0];
  const change = scope?.change;
  const before = scope?.before ?? "";
  const units = scope?.units ?? [];
  // 本轮 propose_text_patch 提案：用于在对应改动块顶部透传 reason，并支持「在正文中定位」精确跳转
  const patches = agentRun.textPatches ?? [];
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
  const total = reviewScopes.reduce((count, section) => count + scopeStopCount(section.key, section.units.length), 0);
  const offset = (scope ? reviewScopes.slice(0, reviewScopes.indexOf(scope)) : []).reduce(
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
    for (const section of reviewScopes) {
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
      setError(translator(res.reason ?? "选区与已有批改重叠，请先撤销重叠批改或改用整段微调"));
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
  const touchHunkClass = touchMode ? "leading-relaxed py-1.5 px-1.5 rounded-md min-h-9 mx-0.5" : "";
  const touchActionClass = touchMode ? "text-[12px] py-2 px-3 min-h-10" : "";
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
      setError(translator("选区与已有批改重叠，请先撤销重叠批改或改用整段微调"));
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
        setError(translator("存在会修改锁定金句的段落，请先还原或解锁"));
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
        const result=await commitAgent(agentRun,{selections:[selection]},bridge);
        const saved=result.changes.find(c=>c.id===change.id);
        const id=scope?.chapterId || saved?.appliedId || saved?.targetId;
        if(id)window.dispatchEvent(new CustomEvent("yanfield:agent-navigate",{detail:{kind:"chapter",id}}));
      }else{
        const result=await apiPatch<AgentRun>(`/api/ai/agent/${agentRun.id}`,{op:"reject",changeId:change.id,novelId:agentRun.novelId});
        broadcastRun(result);notifyDataChanged("agent");
      }
      onClose();
    }catch(e){
      const detail=e instanceof ApiError?describeLockViolations(e.details,chapterLocks,translator):null;
      setError(detail?`${e instanceof Error?e.message:translator("应用失败")}：${detail}`:e instanceof Error?e.message:translator("应用失败"));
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
    return <p className='text-ink-2 leading-relaxed text-[11px] font-sans py-1.5 px-2.5 bg-surface-2/60 border-line/60 border rounded mb-3'><span className='text-ink-4 mr-1'>{translator("修改理由：")}</span>{reasons.join("；")}</p>;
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
    if(pending && draft?.decision!==undefined && !isEditing)return <section key={item.id} data-change-index={index} data-review-stop={stopIdx} className={cn("pl-4 border-l-2 my-5", draft.decision?"border-jade/50":"border-danger/40")}>
      <button type="button" disabled={busy} className={cn("text-[10px] font-sans mb-1", draft.decision?"text-jade":"text-danger/80")} onClick={()=>reopenCollapsed(item.id)}>
        {draft.decision
          ? (outcome.isCustomized
              ? translator("已微调保留 · 重新审阅")
              : outcome.isPartial
                ? translator("已部分保留 {accepted}/{total} · 重新审阅", { accepted: outcome.acceptedHunks, total: outcome.totalHunks })
                : translator("已保留 · 重新审阅"))
          : translator("已还原 · 重新审阅")}
      </button>
      {renderReasons(item)}
      <p className={cn("whitespace-pre-wrap", draft.decision?"":"text-ink-3")}>{draft.decision?outcome.effectiveText:item.beforeText}</p>
    </section>;

    return <section key={item.id} data-change-index={index} data-review-stop={stopIdx} className='pt-3 border-line/70 border-t my-7'>
      <div className='text-[11px] font-sans gap-2 items-center flex-wrap flex mb-4'>
        <span className='text-accent font-mono mr-1'>{String(index+1).padStart(2,"0")}</span>
        <span className='text-ink-4'>{item.beforeText?(item.afterText?translator("文字修订"):translator("删去段落")):translator("新增正文")}</span>
        {originsFor(item).map((origin) => {
          const badge =
            origin === "logic_fix"
              ? { label: translator("逻辑修复"), cls: "dark:text-amber-300 text-amber-700 bg-amber-500/10 border-amber-500/30" }
              : origin === "rewrite"
                ? { label: translator("改写"), cls: "dark:text-violet-300 text-violet-700 bg-violet-500/10 border-violet-500/30" }
                : { label: translator("文风润色"), cls: "text-jade bg-jade-soft border-jade/30" };
          return (
            <span
              key={origin}
              className={cn("text-[10px] py-0.5 px-2 border rounded-full items-center whitespace-nowrap shrink-0 inline-flex", badge.cls)}
            >
              {badge.label}
            </span>
          );
        })}
        {outcome.isCustomized?<span className='text-accent text-[10px] py-0.5 px-2 bg-accent/10 border-accent/25 border rounded-full items-center inline-flex'>{translator("已微调")}</span>:null}
        {!outcome.isCustomized && outcome.isPartial?<span className='text-gold tabular-nums text-[10px] py-0.5 px-2 bg-gold-soft border-gold/25 border rounded-full items-center inline-flex'>{translator("部分保留 {accepted}/{total}",{accepted:outcome.acceptedHunks,total:outcome.totalHunks})}</span>:null}
        {!outcome.isCustomized && Boolean(draft?.hunkChoices) && outcome.acceptedHunks===0 && outcome.totalHunks>0?<span className='text-ink-3 tabular-nums text-[10px] py-0.5 px-2 bg-surface-2 border-line-strong border rounded-full items-center inline-flex'>{translator("已全退回 0/{total}",{total:outcome.totalHunks})}</span>:null}
        {locked?<span className='text-gold text-[10px] py-0.5 px-2 bg-gold-soft border-gold/25 border rounded-full gap-1 items-center inline-flex' title={itemLocks.map(lock=>`「${lock.quote}」${lock.ambiguous?`（${translator("第 {count} 处",{count:lock.occurrenceIndex+1})}）`:""}`).join("\n")}><LockKeyhole className='size-3'/>{translator("锁定金句")}</span>:null}
        {violated?<span className='text-danger text-[10px] py-0.5 px-2 bg-danger/10 border-danger/25 border rounded-full gap-1 items-center inline-flex'><TriangleAlert className='size-3'/>{translator("违反锁金句")}</span>:null}
        {pending && !wholeBatch?<div className={cn("items-center flex-wrap flex ml-auto",touchMode?"pt-1 gap-2 w-full":"gap-1")}>
          {canEdit && !isEditing?<button type="button" disabled={busy} className={cn("disabled:opacity-40 hover:bg-surface-2 transition-colors text-ink-2 py-1 px-2.5 rounded-full gap-1 items-center inline-flex",touchActionClass)} onClick={()=>startInlineEdit(item)}><Pencil className='size-3'/>{translator("微调")}</button>:null}
          {hasFineTuning && !isEditing?<button type="button" disabled={busy} className={cn("disabled:opacity-40 hover:text-ink hover:bg-surface-2 transition-colors text-ink-3 py-1 px-2.5 rounded-full gap-1 items-center inline-flex",touchActionClass)} onClick={()=>resetToAi(item.id)}>{translator("重置为 AI 建议")}</button>:null}
          <button type="button" disabled={busy||violated} title={violated?translator("此段会修改锁定金句，请先还原或解锁"):undefined} className={cn("disabled:opacity-40 hover:bg-accent/20 transition-colors text-accent py-1 px-3 bg-accent/10 rounded-full gap-1 items-center inline-flex",touchActionClass)} onClick={()=>choose(item.id,true)}><Check className='size-3'/>{hasFineTuning?translator("确认当前"):translator("保留")}</button>
          <button type="button" disabled={busy} className={cn("disabled:opacity-40 hover:bg-surface-2 transition-colors text-ink-3 py-1 px-2.5 rounded-full gap-1 items-center inline-flex",touchActionClass)} onClick={()=>choose(item.id,false)}><RotateCcw className='size-3'/>{translator("还原")}</button>
        </div>:!pending?<span className='text-ink-4 ml-auto'>{translator("历史快照")}</span>:null}
      </div>
      {renderReasons(item)}
      {item.beforeText?<div className='pl-4 border-line-strong border-l mb-5'>
        <span className='text-ink-4 tracking-widest text-[10px] font-sans block mb-1'>{translator("原文")}</span>
        <p className='text-ink-3 whitespace-pre-wrap'>
          {item.type==="changed" && tokens.length>0
            ? tokens.map((token,i)=>{
                if (token.type==="same") return <span key={i}>{token.text}</span>;
                const hunk = token.hunk;
                if (!hunk.beforeText) return null;
                const accepted = isHunkAccepted(hunk.id, draft);
                const tip = accepted
                  ? (hunk.kind==="delete"
                      ? translator("点击保留原文「{before}」（取消删除）",{before:hunk.beforeText})
                      : translator("点击保留原文「{before}」（退回 AI 改为「{after}」）",{before:hunk.beforeText,after:hunk.afterText}))
                  : (hunk.kind==="delete"
                      ? translator("已保留原文 · 点击重新采纳删除「{before}」",{before:hunk.beforeText})
                      : translator("已保留原文 · 点击重新采纳 AI 改为「{after}」",{after:hunk.afterText}));
                const cls = accepted
                  ? "decoration-[1.5px] decoration-danger/60 line-through text-danger px-0.5 bg-danger/10 rounded-[3px]"
                  : "ring-line-strong ring-inset ring-1 text-ink px-0.5 bg-surface-2 rounded-[3px]";
                if (!canToggleHunks) return <span key={hunk.id} className={cls}>{hunk.beforeText}</span>;
                return <button
                  key={hunk.id}
                  type="button"
                  data-hunk-id={hunk.id}
                  data-hunk-accepted={accepted?"true":"false"}
                  title={tip}
                  className={cn("focus-visible:outline-accent focus-visible:outline-2 transition-colors align-baseline cursor-pointer inline", cls, accepted?"hover:bg-danger/20":"hover:bg-surface-3", touchHunkClass)}
                  onClick={()=>updateDraft(item.id, toggleUnitHunk(item, draft, hunk.id))}
                >{hunk.beforeText}</button>;
              })
            : <del className='decoration-danger/60 text-danger px-0.5 bg-danger/10 rounded-[3px]'>{item.beforeText}</del>}
        </p>
      </div>:null}
      {item.afterText || isEditing || outcome.isCustomized?<div className='pl-4 border-accent/30 border-l-2'>
        <div className='text-[10px] font-sans gap-2 items-center flex mb-1'>
          <span className='text-accent/80 tracking-widest'>{item.beforeText?translator("修订稿"):translator("新稿")}</span>
          {canEdit && !isEditing?<span className='text-ink-4'>{canToggleHunks?translator("点击高亮逐处切换 · 双击正文可微调"):translator("双击正文可微调")}</span>:null}
        </div>
        {isEditing?<div className='space-y-2'>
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
            aria-label={translator("原地微调修订稿")}
            className='focus:border-accent outline-none text-ink leading-[1.9] text-[16px] font-serif py-2 px-3 bg-paper border-accent/40 border rounded-lg resize-y w-full'
          />
          <div className='text-[11px] font-sans gap-2 items-center flex-wrap flex'>
            <span className='text-ink-4'>{translator("Ctrl+Enter 完成 · Esc 取消")}</span>
            <div className='gap-1.5 items-center flex ml-auto'>
              <Button size="sm" variant="ghost" className='text-[11px] px-2.5 h-7' onClick={cancelInlineEdit}>{translator("取消")}</Button>
              <Button size="sm" variant="primary" className='text-[11px] px-3 h-7' icon={<Check className='size-3'/>} onClick={()=>commitInlineEdit(item)}>{translator("完成")}</Button>
            </div>
          </div>
        </div>:outcome.isCustomized?<p
          className={cn("text-ink whitespace-pre-wrap", canEdit && "ring-accent/20 ring-1 py-1 px-2 bg-accent/[0.04] rounded-md cursor-text")}
          title={canEdit?translator("双击继续微调"):undefined}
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
                    ? translator("点击还原此改动（恢复为「{before}」）",{before:hunk.beforeText})
                    : translator("已保留原文 · 点击重新采纳 AI 改为「{after}」",{after:hunk.afterText});
                  const cls = accepted
                    ? "underline-offset-4 decoration-jade/40 underline text-jade px-0.5 bg-jade-soft rounded-[3px]"
                    : "text-ink-2 px-0.5 bg-surface-2 border-ink-4/60 border-dashed border rounded-[3px]";
                  if (!canToggleHunks) return <span key={hunk.id} className={cls}>{text}</span>;
                  return <button
                    key={hunk.id}
                    type="button"
                    data-hunk-id={hunk.id}
                    data-hunk-accepted={accepted?"true":"false"}
                    title={tip}
                    className={cn("focus-visible:outline-accent focus-visible:outline-2 transition-colors align-baseline cursor-pointer inline", cls, accepted?"hover:bg-jade/20":"hover:bg-surface-3", touchHunkClass)}
                    onDoubleClick={(e)=>e.stopPropagation()}
                    onClick={onToggle}
                  >{text}</button>;
                }
                if (hunk.kind==="delete") {
                  if (!canToggleHunks) {
                    return accepted ? null : <span key={hunk.id} className='text-ink-2 px-0.5 bg-surface-2 border-ink-4/60 border-dashed border rounded-[3px]'>{hunk.beforeText}</span>;
                  }
                  const tip = accepted
                    ? translator("已采纳删除「{before}」· 点击恢复原文",{before:hunk.beforeText})
                    : translator("已保留原文 · 点击重新采纳删除「{before}」",{before:hunk.beforeText});
                  return <button
                    key={hunk.id}
                    type="button"
                    data-hunk-id={hunk.id}
                    data-hunk-accepted={accepted?"true":"false"}
                    title={tip}
                    className={cn(
                      "focus-visible:outline-accent focus-visible:outline-2 transition-colors align-baseline cursor-pointer inline",
                      accepted
                        ? "hover:bg-danger/15 line-through text-danger/70 leading-snug text-[12px] font-sans px-1 bg-danger/5 border-danger/25 border rounded-[3px] mx-0.5"
                        : "hover:bg-surface-3 text-ink-2 px-0.5 bg-surface-2 border-ink-4/60 border-dashed border rounded-[3px]",
                      touchHunkClass,
                    )}
                    onDoubleClick={(e)=>e.stopPropagation()}
                    onClick={onToggle}
                  >{hunk.beforeText}</button>;
                }
                // insert
                const tip = accepted
                  ? translator("点击取消新增「{after}」",{after:hunk.afterText})
                  : translator("已跳过新增「{after}」· 点击重新采纳",{after:hunk.afterText});
                const cls = accepted
                  ? "underline-offset-4 decoration-jade/40 underline text-jade px-0.5 bg-jade-soft rounded-[3px]"
                  : "line-through text-ink-4 leading-snug text-[12px] font-sans px-1 bg-surface-2/60 border-ink-4/40 border-dashed border rounded-[3px] mx-0.5";
                if (!canToggleHunks) return accepted ? <span key={hunk.id} className={cls}>{hunk.afterText}</span> : null;
                return <button
                  key={hunk.id}
                  type="button"
                  data-hunk-id={hunk.id}
                  data-hunk-accepted={accepted?"true":"false"}
                  title={tip}
                  className={cn("focus-visible:outline-accent focus-visible:outline-2 transition-colors align-baseline cursor-pointer inline", cls, accepted?"hover:bg-jade/20":"hover:bg-surface-2", touchHunkClass)}
                  onDoubleClick={(e)=>e.stopPropagation()}
                  onClick={onToggle}
                >{hunk.afterText}</button>;
              })
            : <span className='text-jade px-0.5 bg-jade-soft rounded-[3px]'>{item.afterText}</span>}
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
          "transition-colors rounded-lg my-5 relative group",
          resolved.modified && "pr-2 pl-3.5 py-1.5 bg-sky-500/[0.025] border-sky-500/50 border-l-2",
          resolved.deleteBlock && "bg-danger/[0.03] border-danger/50",
        )}
      >
        {canManualMarkup ? (
          <div
            className={cn(
              "transition-opacity text-[10.5px] font-sans gap-1.5 items-center flex-wrap flex mb-1",
              resolved.modified || isEditing || isAddingAfter || touchMode
                ? "opacity-100"
                : "focus-within:opacity-100 group-hover:opacity-100 opacity-0",
            )}
          >
            {resolved.deleteBlock ? (
              <span className='text-danger text-[10px] py-0.5 px-2 bg-danger/10 border-danger/25 border rounded-full items-center inline-flex'>
                {translator("已标记删段")}
              </span>
            ) : resolved.mode === "customText" ? (
              <span className='dark:text-sky-300 text-sky-700 text-[10px] py-0.5 px-2 bg-sky-500/10 border-sky-500/30 border rounded-full items-center inline-flex'>
                {translator("手动微调")}
              </span>
            ) : resolved.mode === "markup" ? (
              <span className='dark:text-sky-300 text-sky-700 tabular-nums text-[10px] py-0.5 px-2 bg-sky-500/10 border-sky-500/30 border rounded-full items-center inline-flex'>
                {translator("手动批改 {count} 处", { count: resolved.opCount })}
              </span>
            ) : null}
            {blockViolated ? (
              <span className='text-danger text-[10px] py-0.5 px-2 bg-danger/10 border-danger/25 border rounded-full gap-1 items-center inline-flex'>
                <TriangleAlert className='size-3' />{translator("违反锁金句")}
              </span>
            ) : null}
            {touchMode ? (
              <button
                type="button"
                disabled={busy}
                data-touch-markup-entry={blockIndex}
                className='hover:bg-surface-2 transition-colors text-ink-2 text-[12px] py-1.5 px-3 border-line border rounded-full gap-1 items-center min-h-9 inline-flex ml-auto'
                onClick={() => { setUndoConfirm(null); setTouchSheetBlock(blockIndex); }}
              >
                <Pencil className='size-3.5' />{translator("批改")}
              </button>
            ) : null}
            <div className={cn("gap-1 items-center flex-wrap flex ml-auto", touchMode && "hidden")}>
              {!isEditing ? (
                <button
                  type="button"
                  disabled={busy}
                  className='disabled:opacity-40 hover:text-ink hover:bg-surface-2 transition-colors text-ink-3 py-0.5 px-2 rounded-full gap-1 items-center inline-flex'
                  onClick={() => startManualBlockEdit(blockIndex)}
                >
                  <Pencil className='size-3' />{translator("微调")}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                className='disabled:opacity-40 hover:text-ink hover:bg-surface-2 transition-colors text-ink-3 py-0.5 px-2 rounded-full gap-1 items-center inline-flex'
                onClick={() => startAddAfter(blockIndex)}
              >
                <Plus className='size-3' />{translator("段后加段")}
              </button>
              <button
                type="button"
                disabled={busy}
                className={cn(
                  "disabled:opacity-40 transition-colors py-0.5 px-2 rounded-full gap-1 items-center inline-flex",
                  resolved.deleteBlock
                    ? "hover:bg-surface-3 text-ink bg-surface-2"
                    : "hover:text-danger hover:bg-danger/10 text-ink-3",
                )}
                onClick={() => toggleDeleteManualBlock(blockIndex)}
              >
                {resolved.deleteBlock ? <><RotateCcw className='size-3' />{translator("还原")}</> : <><Trash2 className='size-3' />{translator("删此段")}</>}
              </button>
              {resolved.modified && !resolved.deleteBlock && !isEditing ? (
                <button
                  type="button"
                  disabled={busy}
                  className='disabled:opacity-40 hover:text-ink hover:bg-surface-2 transition-colors text-ink-3 py-0.5 px-2 rounded-full gap-1 items-center inline-flex'
                  onClick={() => updateManualBlock(blockIndex, undefined)}
                >
                  <RotateCcw className='size-3' />{translator("还原")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {isEditing ? (
          <div className='space-y-2'>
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
              aria-label={translator("微调上下文段落")}
              className='focus:border-sky-500 outline-none text-ink leading-[1.9] text-[16px] font-serif py-2 px-3 bg-paper border-sky-500/40 border rounded-lg resize-y w-full'
            />
            <div className='text-[11px] font-sans gap-2 items-center flex-wrap flex'>
              <span className='text-ink-4'>{translator("Ctrl+Enter 完成 · Esc 取消")}</span>
              <div className='gap-1.5 items-center flex ml-auto'>
                <Button size="sm" variant="ghost" className='text-[11px] px-2.5 h-7' onClick={cancelManualBlockEdit}>{translator("取消")}</Button>
                <Button size="sm" variant="primary" className='text-[11px] px-3 h-7' icon={<Check className='size-3' />} onClick={() => commitManualBlockEdit(blockIndex)}>{translator("完成")}</Button>
              </div>
            </div>
          </div>
        ) : resolved.deleteBlock ? (
          <p className='decoration-[1.5px] decoration-danger/60 line-through text-danger/80 whitespace-pre-wrap'>
            {original}
          </p>
        ) : resolved.mode === "customText" ? (
          <p
            className={cn("whitespace-pre-wrap", canManualMarkup && "cursor-text")}
            title={canManualMarkup ? translator("双击继续微调") : undefined}
            onDoubleClick={() => canManualMarkup && startManualBlockEdit(blockIndex)}
          >
            {diffInline(original, resolved.effectiveText).map((seg, i) => {
              if (seg.type === "same") return <span key={i}>{seg.text}</span>;
              if (seg.type === "del") {
                return <del key={i} className='decoration-danger/60 text-danger px-0.5 bg-danger/10 rounded-[3px]'>{seg.text}</del>;
              }
              return <ins key={i} className='dark:text-sky-300 underline-offset-4 decoration-sky-500/50 underline no-underline text-sky-700 px-0.5 bg-sky-500/15 rounded-[3px]'>{seg.text}</ins>;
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
                    title={translator("点击撤销此批改")}
                    className='hover:bg-danger/20 transition-colors decoration-[1.5px] decoration-danger/60 line-through text-danger align-baseline px-0.5 bg-danger/10 rounded-[3px] cursor-pointer inline'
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
                  title={translator("点击撤销此批改")}
                  className='dark:text-sky-300 hover:bg-sky-500/25 transition-colors underline-offset-4 decoration-sky-500/50 underline text-sky-700 align-baseline px-0.5 bg-sky-500/15 rounded-[3px] cursor-pointer inline'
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
          <div className='pl-3.5 border-sky-500/40 border-l-2 space-y-2 mt-2.5'>
            {insertedAfter.map((para, idx) => (
              <div key={idx} className='py-1.5 px-2.5 bg-sky-500/[0.06] rounded-md'>
                <div className='text-[10px] font-sans gap-2 items-center flex mb-1'>
                  <span className='dark:text-sky-300 text-sky-700'>{translator("新增段落")}</span>
                  {canManualMarkup ? (
                    <button
                      type="button"
                      disabled={busy}
                      className='hover:text-danger transition-colors text-ink-3 ml-auto'
                      onClick={() => removeInsertedParagraph(blockIndex, idx)}
                    >
                      {translator("撤销此批改")}
                    </button>
                  ) : null}
                </div>
                <p className='text-ink whitespace-pre-wrap'>{para}</p>
              </div>
            ))}
          </div>
        ) : null}

        {isAddingAfter ? (
          <div className='p-2.5 bg-paper border-sky-500/35 border rounded-lg space-y-2 mt-2.5'>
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
              placeholder={translator("输入要插入此段之后的新段落正文…")}
              aria-label={translator("段后新增段落")}
              className='focus:border-sky-500 outline-none text-ink leading-[1.9] text-[16px] font-serif py-1.5 px-2.5 bg-surface border-line/70 border rounded resize-y w-full'
            />
            <div className='text-[11px] font-sans gap-2 items-center flex-wrap flex'>
              <span className='text-ink-4'>{translator("Ctrl+Enter 添加 · Esc 取消")}</span>
              <div className='gap-1.5 items-center flex ml-auto'>
                <Button size="sm" variant="ghost" className='text-[11px] px-2.5 h-7' onClick={cancelAddAfter}>{translator("取消")}</Button>
                <Button size="sm" variant="primary" className='text-[11px] px-3 h-7' disabled={!addAfterValue.trim()} icon={<Plus className='size-3' />} onClick={() => commitAddAfter(blockIndex)}>{translator("添加段落")}</Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  };
  const additions=(anchor:string|null)=>units.filter(c=>c.type==="added"&&c.anchorId===anchor).map(renderChange);
  return <div ref={root} data-testid="agent-inline-review" data-touch-mode={touchMode?"true":"false"} className='pb-8 relative ai-surface' style={{paddingBottom:"max(2rem, var(--yf-bottom-pad, 0px))"}}>
    <div ref={toolbar} style={{top:"max(0.5rem, var(--yf-top-pad, 0px))"}} className='backdrop-blur shadow-sm bg-surface/95 border-line/80 border rounded-xl overflow-hidden mb-7 z-20 sticky'>
      <div className='pt-4 px-4 gap-3 items-start flex'>
        <span className='text-accent bg-accent/10 rounded-lg justify-center items-center shrink-0 size-8 flex mt-0.5'><FilePenLine className='size-4'/></span>
        <div className='font-sans flex-1 min-w-0'>
          <div className='gap-y-1 gap-x-2 items-center flex-wrap flex'>
            <span className='text-ink font-medium text-[13px]'>{pending?translator("审阅修订"):translator("修订存档")}</span>
            <span className='text-ink-4 tabular-nums text-[10px]'>
              {pending
                ? hasManualEdits
                  ? translator("AI 修订 {reviewed}/{total} · 手动批改 {manual} 处", { reviewed, total: units.length, manual: manualStats.totalMarks })
                  : translator("{reviewed} / {total} 已审阅", { reviewed, total: units.length })
                : translator("{n} 处改动", { n: units.length, count: units.length })}
            </span>
          </div>
          <p className='text-ink-3 text-[11px] truncate mt-1'>{scope?.title}</p>
        </div>
        <button type="button" className='hover:text-ink hover:bg-surface-2 transition-colors text-ink-4 rounded-full justify-center items-center shrink-0 size-7 flex' aria-label={translator("返回正文编辑")} disabled={busy} onClick={onClose}><X className='size-3.5'/></button>
      </div>
      <div className='pt-3 pb-3 px-3 gap-1 items-center flex-wrap flex'>
        {total>1?<div className='gap-1 items-center flex mr-auto'><Button size="sm" variant="ghost" className='text-[11px] px-2 h-7' icon={<ArrowUp className='size-3'/>} onClick={()=>jump(offset+active-1)}>{translator("上一处")}</Button><span className='text-ink-4 tabular-nums text-[10px] font-mono px-1'>{offset+active+1}/{total}</span><Button size="sm" variant="ghost" className='text-[11px] px-2 h-7' icon={<ArrowDown className='size-3'/>} onClick={()=>jump(offset+active+1)}>{translator("下一处")}</Button></div>:null}
        {total===1?<Button size="sm" variant="ghost" className='text-[11px] px-2 h-7 mr-auto' icon={<LocateFixed className='size-3'/>} onClick={()=>jump(0)}>{translator("定位改动")}</Button>:null}
        {pending?<><Button size="sm" variant="ghost" className='text-[11px] px-2 h-7' disabled={busy} onClick={()=>void finish("none")}>{translator("全部还原")}</Button><Button size="sm" variant="secondary" className='hover:bg-accent/20 shadow-none text-accent text-[11px] px-3 bg-accent/10 border-accent/20 h-7 ml-auto' loading={busy} disabled={!units.length && !hasManualEdits} icon={<Check className='size-3'/>} onClick={()=>void finish(wholeBatch || (!reviewed && !hasManualEdits) ? "all" : "reviewed")}>{wholeBatch ? translator("应用此项") : (reviewed || hasManualEdits) ? translator("确认审阅结果") : translator("全部保留")}</Button></>:null}
      </div>
      <div className='py-2 px-4 bg-paper/40 border-line/60 border-t'>
        <div className='text-ink-4 leading-relaxed text-[10px] gap-y-1 gap-x-3 items-center flex-wrap flex'>
          {pending?<><span className='gap-1 items-center inline-flex'><span aria-hidden className='ring-jade/40 ring-1 bg-jade-soft rounded-[2px] size-2'/><span className='text-jade'>{translator("新增")}</span></span><span className='gap-1 items-center inline-flex'><span aria-hidden className='ring-danger/40 ring-1 bg-danger/15 rounded-[2px] size-2'/><span className='text-danger/80'>{translator("删除（划线）")}</span></span><span className='gap-1 items-center inline-flex'><span aria-hidden className='ring-sky-500/40 ring-1 bg-sky-500/20 rounded-[2px] size-2'/><span className='dark:text-sky-300 text-sky-700'>{translator("手动批改")}</span></span><span className='gap-1 items-center inline-flex'><span aria-hidden className='bg-surface-2 border-ink-4/60 border-dashed border rounded-[2px] size-2'/><span className='text-ink-3'>{translator("已退回原文")}</span></span></>:null}
          <span>{pending?wholeBatch?translator("此候选会整体应用，包含正文和其他章节改动。"):translator("「全部保留」会直接写入修订。可点击高亮片段逐处开关、划选未改动段落进行划线删除/替换/插入或双击微调，最后点「确认审阅结果」原子落盘。"):translator("本轮修改的历史快照，关闭即可返回当前正文。")}</span>
        </div>
        {error?<p role="alert" className='text-danger text-[11px] mt-2'>{error}</p>:null}
      </div>
    </div>
    {selectionPopup && canManualMarkup ? (
      <div
        data-markup-toolbar
        style={{ top: selectionPopup.top, left: selectionPopup.left }}
        className='shadow-md text-[11px] font-sans py-1 px-1.5 bg-surface border-line-strong border rounded-lg -translate-x-1/2 z-30 absolute'
      >
        {selectionPopup.mode === "menu" ? (
          <div className='whitespace-nowrap gap-1 items-center flex'>
            <button
              type="button"
              className='hover:bg-danger/10 transition-colors text-danger py-1 px-2 rounded gap-1 items-center inline-flex'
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
              <Strikethrough className='size-3' />{translator("划线删除")}
            </button>
            <button
              type="button"
              className='hover:bg-surface-2 transition-colors text-ink py-1 px-2 rounded gap-1 items-center inline-flex'
              onClick={() => setSelectionPopup({ ...selectionPopup, mode: "replace", inputValue: selectionPopup.selectedText })}
            >
              {translator("替换")}
            </button>
            <button
              type="button"
              className='dark:text-sky-300 hover:bg-sky-500/10 transition-colors text-sky-700 py-1 px-2 rounded gap-1 items-center inline-flex'
              onClick={() => setSelectionPopup({ ...selectionPopup, mode: "insert", inputValue: "" })}
            >
              {translator("前/后插入")}
            </button>
            <button
              type="button"
              className='hover:text-ink hover:bg-surface-2 transition-colors text-ink-3 py-1 px-2 rounded gap-1 items-center inline-flex'
              onClick={() => startManualBlockEdit(selectionPopup.blockIndex)}
            >
              <Pencil className='size-3' />{translator("整段微调")}
            </button>
          </div>
        ) : (
          <div className='whitespace-nowrap gap-1.5 items-center flex'>
            {selectionPopup.mode === "insert" ? (
              <div className='text-[10px] p-0.5 bg-surface-2 border-line border rounded inline-flex'>
                <button
                  type="button"
                  className={cn("py-0.5 px-1.5 rounded", selectionPopup.insertSide === "before" ? "shadow-xs text-ink bg-surface" : "text-ink-3")}
                  onClick={() => setSelectionPopup({ ...selectionPopup, insertSide: "before" })}
                >
                  {translator("前插")}
                </button>
                <button
                  type="button"
                  className={cn("py-0.5 px-1.5 rounded", selectionPopup.insertSide === "after" ? "shadow-xs text-ink bg-surface" : "text-ink-3")}
                  onClick={() => setSelectionPopup({ ...selectionPopup, insertSide: "after" })}
                >
                  {translator("后插")}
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
              placeholder={selectionPopup.mode === "replace" ? translator("输入替换文本…") : translator("输入插入文本…")}
              className='focus:border-accent outline-none text-ink text-[12px] px-2 bg-paper border-line-strong border rounded w-44 h-7'
            />
            <button
              type="button"
              disabled={selectionPopup.mode === "insert" && !selectionPopup.inputValue}
              className='disabled:opacity-40 text-white text-[11px] px-2 bg-accent rounded items-center h-7 inline-flex'
              onClick={submitSelectionPopup}
            >
              {translator("确定")}
            </button>
            <button
              type="button"
              className='hover:bg-surface-2 text-ink-3 px-1.5 rounded items-center h-7 inline-flex'
              onClick={() => setSelectionPopup(null)}
            >
              <X className='size-3' />
            </button>
          </div>
        )}
      </div>
    ) : null}
    <div className='text-ink-2 leading-[2.1] text-[17px] font-serif'>{additions(null)}{blocks.map((b,bi)=><React.Fragment key={b.id}>{byId.has(b.id)?renderChange(byId.get(b.id)!):renderContextBlock(b,bi)}{additions(b.id)}</React.Fragment>)}{!units.length?<p>{translator("内容没有变化。")}</p>:null}</div>
    {touchMode && pending ? (
      <div
        data-testid="agent-touch-confirm-bar"
        className='backdrop-blur shadow-sm py-2.5 px-3 bg-surface/95 border-line/80 border rounded-xl gap-2 items-center flex-wrap flex mt-6 z-20 sticky'
        style={{bottom:"var(--yf-bottom-pad, 0px)"}}
      >
        <Button size="sm" variant="ghost" className='min-h-10' disabled={busy} onClick={()=>void finish("none")}>{translator("全部还原")}</Button>
        <Button size="sm" variant="primary" className='px-4 min-h-10 ml-auto' loading={busy} disabled={!units.length && !hasManualEdits} icon={<Check className='size-3'/>} onClick={()=>void finish(wholeBatch || (!reviewed && !hasManualEdits) ? "all" : "reviewed")}>{wholeBatch ? translator("应用此项") : (reviewed || hasManualEdits) ? translator("确认审阅结果") : translator("全部保留")}</Button>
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
