"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Bold, BookmarkPlus, Copy, Highlighter, Italic, LockKeyhole, MoreHorizontal, Sparkles, UserCheck } from "lucide-react";
import { apiGet, apiPatch, apiPost } from "@/lib/client/api";
import { handToAssistant } from "@/lib/editor/hand-off";
import { useToast } from "@/components/ui/kit";
import type { AppSettings, EntityHoverEntry } from "@/lib/types";
import type { Editor } from "@tiptap/react";
import { cn } from "@/lib/ui/cn";
import type { SelectionInfo } from "@/lib/editor/types";
import { useT } from "@/lib/i18n";
import { useMediaQuery, useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { yanfieldPortal } from "@/lib/ui/portal";
import { visualViewportRect } from "@/lib/ui/visual-viewport";
import {
  selectionToolbarPlacement,
  type ToolbarPlacement,
  type ToolbarSize,
} from "@/lib/editor/selection-toolbar-position";

interface SelectionToolbarProps {
  editor: Editor | null;
  selection: SelectionInfo;
  chapterId: string;
  novelId: string;
  onAskAi: () => void;
  /** 窄屏抽屉或弹层打开时隐藏，避免浮在被覆盖的正文上 */
  hidden?: boolean;
  /** 记忆引擎实体字典（用于「按角色认知重写」选择目标角色） */
  entityHoverMap?: Record<string, EntityHoverEntry>;
}

const ACTION_CLASS =
  "inline-flex size-7 items-center justify-center rounded-sm text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40";
const TOUCH_ACTION_CLASS = "min-h-10 min-w-10";

/**
 * Floating selection toolbar. Geometry comes from ProseMirror's coordsAtPos
 * (Shadow DOM safe) and is clamped to the plugin panel ∩ visual viewport.
 */
export function SelectionToolbar({
  editor,
  selection,
  chapterId,
  novelId,
  onAskAi,
  hidden = false,
  entityHoverMap,
}: SelectionToolbarProps) {
  const tr = useT();
  const { toast } = useToast();
  const panel = useYanfieldPanelBounds();
  const coarsePointer = useMediaQuery("(pointer: coarse)");
  const touchTarget = coarsePointer || (panel?.width ?? 0) < 480;
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const moreRef = React.useRef<HTMLSpanElement>(null);
  const moreMenuRef = React.useRef<HTMLDivElement>(null);
  const epistemicMenuRef = React.useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [epistemicOpen, setEpistemicOpen] = React.useState(false);
  const [size, setSize] = React.useState<ToolbarSize>({ width: 0, height: 0 });
  const [placement, setPlacement] = React.useState<ToolbarPlacement | null>(null);
  const [geometryTick, setGeometryTick] = React.useState(0);

  const characterCandidates = React.useMemo(() => {
    const all = Object.values(entityHoverMap ?? {}).filter((e) => e.type === "character");
    if (all.length === 0) return [];
    const selText = selection.text ?? "";
    const mentioned: EntityHoverEntry[] = [];
    const others: EntityHoverEntry[] = [];
    for (const c of all) {
      const hit = selText.includes(c.name) || c.aliases.some((a) => a && selText.includes(a));
      if (hit) mentioned.push(c);
      else others.push(c);
    }
    return [...mentioned, ...others];
  }, [entityHoverMap, selection.text]);

  React.useEffect(() => {
    setEpistemicOpen(false);
  }, [selection.from, selection.to, selection.empty, hidden]);

  const handleEpistemicRewrite = React.useCallback(
    (char: EntityHoverEntry) => {
      const text = currentText().trim();
      if (!text || !editor) return;
      const { from, to } = editor.state.selection;
      const ep = char.epistemic;
      const misinformedLines = (ep?.misinformedFacts ?? []).map((f) => f.evidenceExcerpt || f.summary);
      const blindLines = (ep?.blindSpots ?? []).map((b) => b.summary);
      const knownLines = (ep?.knownFacts ?? []).map((k) => k.summary);

      const promptParts = [
        `请严格以角色「${char.name}」此刻的认知边界重写选中片段（禁止直接覆写原文，请生成章节修订建议供审阅）：`,
        char.location ? `- 当前位置：${char.location}` : "",
        char.condition ? `- 体况/状态：${char.condition}` : "",
        char.inventory.length > 0 ? `- 随身物品：${char.inventory.join("、")}` : "",
        knownLines.length > 0 ? `- 角色已知事实：${knownLines.join("；")}` : "",
        misinformedLines.length > 0
          ? `- 【被误导认知（角色信以为真，严禁看穿真相）】：${misinformedLines.join("；")}`
          : "",
        blindLines.length > 0
          ? `- 【绝对认知盲区（严禁提及、暗示或凭空推理）】：${blindLines.join("；")}`
          : "",
        "请剥离任何超出该角色认知范围的全知视角泄密，保持原有文风与叙事衔接。",
      ].filter(Boolean);

      setEpistemicOpen(false);
      setMoreOpen(false);
      handToAssistant({
        mode: "character_epistemic_rewrite",
        autoSend: true,
        characterId: char.id,
        characterName: char.name,
        castEntityIds: [char.id],
        selection: text,
        range: { from: Math.min(from, to), to: Math.max(from, to) },
        reference: { type: "character", id: char.id, label: char.name },
        taskId: "character_epistemic_rewrite",
        taskLabel: tr("按角色认知重写 · {name}", { name: char.name }),
        prompt: promptParts.join("\n"),
      });
      onAskAi();
    },
    [editor, onAskAi, tr],
  );

  const currentText = React.useCallback((): string => {
    if (!editor) return "";
    const { from, to } = editor.state.selection;
    if (from === to) return "";
    return editor.state.doc.textBetween(Math.min(from, to), Math.max(from, to), "\n");
  }, [editor]);

  // Recompute after selection, panel, viewport, or explicit pointer/selection events.
  React.useLayoutEffect(() => {
    if (!editor || selection.empty || size.width <= 0 || size.height <= 0) {
      setPlacement(null);
      return;
    }
    const current = editor.state.selection;
    if (current.empty) {
      setPlacement(null);
      return;
    }
    const from = Math.min(current.from, current.to);
    const to = Math.max(current.from, current.to);
    let start: { left: number; right: number; top: number; bottom: number };
    let end: { left: number; right: number; top: number; bottom: number };
    try {
      start = editor.view.coordsAtPos(from);
      end = editor.view.coordsAtPos(to);
    } catch {
      setPlacement(null);
      return;
    }
    const anchorLeft = Math.min(start.left, end.left);
    const anchorTop = Math.min(start.top, end.top);
    const anchorRight = Math.max(start.right, end.right);
    const anchorBottom = Math.max(start.bottom, end.bottom);
    const panelRect = panel ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const viewport = window.visualViewport
      ? visualViewportRect({
          width: window.visualViewport.width,
          height: window.visualViewport.height,
          offsetLeft: window.visualViewport.offsetLeft,
          offsetTop: window.visualViewport.offsetTop,
        })
      : undefined;
    setPlacement(selectionToolbarPlacement({
      anchor: {
        left: anchorLeft,
        top: anchorTop,
        width: Math.max(1, anchorRight - anchorLeft),
        height: Math.max(1, anchorBottom - anchorTop),
      },
      panel: panelRect,
      viewport,
      toolbar: size,
    }));
  }, [editor, selection.empty, selection.from, selection.to, panel?.left, panel?.top, panel?.width, panel?.height, size.width, size.height, geometryTick]);

  // Measure after the first hidden render, then the geometry effect can place it.
  React.useLayoutEffect(() => {
    const node = toolbarRef.current;
    if (!node) return;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    setSize((prev) => prev.width === width && prev.height === height ? prev : { width, height });
  }, [selection.from, selection.to, touchTarget, geometryTick]);

  React.useEffect(() => {
    if (!editor || selection.empty) return;
    const dom = editor.view.dom;
    const bump = () => setGeometryTick((value) => value + 1);
    const hide = () => setPlacement(null);
    const viewport = window.visualViewport;
    dom.addEventListener("pointerup", bump);
    dom.addEventListener("selectionchange", bump);
    dom.ownerDocument.addEventListener("selectionchange", bump);
    editor.on("selectionUpdate", bump);
    window.addEventListener("resize", bump);
    window.addEventListener("scroll", hide, true);
    viewport?.addEventListener("resize", bump);
    viewport?.addEventListener("scroll", bump);
    return () => {
      dom.removeEventListener("pointerup", bump);
      dom.removeEventListener("selectionchange", bump);
      dom.ownerDocument.removeEventListener("selectionchange", bump);
      editor.off("selectionUpdate", bump);
      window.removeEventListener("resize", bump);
      window.removeEventListener("scroll", hide, true);
      viewport?.removeEventListener("resize", bump);
      viewport?.removeEventListener("scroll", bump);
    };
  }, [editor, selection.empty]);

  React.useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(moreRef.current as EventTarget) || path.includes(moreMenuRef.current as EventTarget)) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [moreOpen]);

  React.useEffect(() => {
    setMoreOpen(false);
  }, [selection.from, selection.to, hidden]);

  if (!editor || selection.empty || hidden || typeof document === "undefined") return null;

  const bind = (action: () => void) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      action();
    },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      // Keyboard activation (Enter/Space) has detail === 0; mouse/touch already ran on pointerdown.
      if (event.detail === 0) {
        event.preventDefault();
        action();
      }
    },
  });

  /** 存为本书土著梗：scope=book、source_kind=argot、发酵阶段直接记为已埋设，并顺手写入首条出场轨迹。 */
  const collectAsMeme = () => {
    const text = currentText().trim();
    if (!text || !chapterId || !novelId) return;
    void apiPost("/api/memes", {
      novelId,
      chapterId,
      phrase: text,
      category: "本书土著梗",
      source: "正文划词",
      taxonomy: { sourceKind: "argot", fermentationStage: "seeded" },
    }).then(async (meme) => {
      const created = meme as { id?: string; phrase?: string };
      // 顺手记入首条出场轨迹：把当前章节与摘录作为场景摘要，形成可回调的发酵锚点
      if (created.id) {
        await apiPost(`/api/memes/${created.id}/occurrences`, {
          novelId,
          chapterId,
          sceneSummary: text.slice(0, 120),
          anchorDetail: text.slice(0, 60),
        }).catch(() => undefined);
      }
      toast({ title: tr("已存为本书土著梗"), description: created.phrase, tone: "success" });
    }).catch((error: unknown) => {
      toast({ title: tr("存为本书土著梗失败"), description: error instanceof Error ? error.message : tr("请稍后重试"), tone: "error" });
    });
    setMoreOpen(false);
  };

  /** 记为已有梗回调：选择本书已有词条后写入一条出场轨迹（自动带当前章节与摘录）。 */
  const recordAsCallback = () => {
    const text = currentText().trim();
    if (!text || !chapterId || !novelId) return;
    void apiGet<{ items: Array<{ id: string; phrase: string }> }>(`/api/memes?novelId=${encodeURIComponent(novelId)}`)
      .then(async (list) => {
        const candidates = (list.items ?? []).filter((item) => text.includes(item.phrase) || item.phrase.includes(text));
        const target = candidates[0];
        if (!target) {
          toast({ title: tr("没有匹配的已有梗"), description: tr("先在梗库新建该词条，或改用「存为本书土著梗」。"), tone: "error" });
          return;
        }
        await apiPost(`/api/memes/${target.id}/occurrences`, {
          novelId,
          chapterId,
          sceneSummary: text.slice(0, 120),
          anchorDetail: text.slice(0, 60),
        });
        toast({ title: tr("已记为「{phrase}」的回调", { phrase: target.phrase }), tone: "success" });
      })
      .catch((error: unknown) => {
        toast({ title: tr("记录回调失败"), description: error instanceof Error ? error.message : tr("请稍后重试"), tone: "error" });
      });
    setMoreOpen(false);
  };

  const copySelection = () => {
    const text = currentText();
    if (!text) return;
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setMoreOpen(false);
  };

  const bookmarkSelection = () => {
    const text = currentText().trim();
    if (!text) return;
    void apiGet<AppSettings>("/api/settings").then((settings) => {
      const snippet = { id: `gs-sel-${Date.now()}`, tag: "选区", text, createdAt: new Date().toISOString() };
      return apiPatch("/api/settings", { goldenSnippets: [snippet, ...(settings.goldenSnippets ?? [])].slice(0, 200) });
    }).then(() => toast({ title: tr("已存入金句库"), tone: "success" })).catch(() => toast({ title: tr("保存失败"), tone: "error" }));
    setMoreOpen(false);
  };

  const style: React.CSSProperties = placement
    ? {
        left: placement.left,
        top: placement.top,
        transform: placement.below ? "translateX(-50%)" : "translate(-50%, -100%)",
        touchAction: "manipulation",
      }
    : { left: 0, top: 0, visibility: "hidden", touchAction: "manipulation" };

  return createPortal(
    <div
      ref={toolbarRef}
      data-yf-selection-toolbar
      className="fixed z-50 flex items-center gap-0.5 rounded-md border border-line bg-surface px-1 py-1 shadow-float fade-in"
      style={style}
      role="toolbar"
      aria-label={tr("选区工具条")}
    >
      <span className="px-1 text-[10.5px] tabular-nums text-ink-4">{selection.text.length}</span>
      <button
        type="button"
        className={cn(ACTION_CLASS, touchTarget && TOUCH_ACTION_CLASS, "touch-manipulation", editor.isActive("bold") && "bg-accent-soft text-accent")}
        title={tr("加粗 (Ctrl/Cmd+B)")}
        aria-label={tr("加粗 (Ctrl/Cmd+B)")}
        {...bind(() => editor.chain().focus().toggleBold().run())}
      >
        <Bold className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        className={cn(ACTION_CLASS, touchTarget && TOUCH_ACTION_CLASS, "touch-manipulation", editor.isActive("italic") && "bg-accent-soft text-accent")}
        title={tr("斜体 (Ctrl/Cmd+I)")}
        aria-label={tr("斜体 (Ctrl/Cmd+I)")}
        {...bind(() => editor.chain().focus().toggleItalic().run())}
      >
        <Italic className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        className={cn(ACTION_CLASS, touchTarget && TOUCH_ACTION_CLASS, "touch-manipulation", editor.isActive("highlight") && "bg-accent-soft text-accent")}
        title={tr("高亮")}
        aria-label={tr("高亮")}
        {...bind(() => editor.chain().focus().toggleHighlight().run())}
      >
        <Highlighter className="size-3.5" aria-hidden />
      </button>
      <span className="mx-0.5 h-4 w-px bg-line" aria-hidden />
      <button
        type="button"
        className={cn(ACTION_CLASS, touchTarget && TOUCH_ACTION_CLASS, "touch-manipulation text-accent")}
        title={tr("锁定金句")}
        aria-label={tr("锁定金句")}
        {...bind(() => {
          const quote = currentText().trim();
          if (!quote || !chapterId) return;
          void apiPost(`/api/chapters/${chapterId}/locks`, { quote })
            .then(() => {
              toast({ title: tr("已锁定金句"), tone: "success" });
              window.dispatchEvent(new CustomEvent("yanfield:chapter-locks-changed"));
            })
            .catch((error: unknown) => {
              toast({
                title: tr("锁定失败"),
                description: error instanceof Error ? error.message : tr("请稍后重试"),
                tone: "error",
              });
            });
        })}
      >
        <LockKeyhole className="size-3.5" aria-hidden />
      </button>
      <span className="mx-0.5 h-4 w-px bg-line" aria-hidden />
      {!touchTarget ? (
        <>
          <button
            type="button"
            className={cn(ACTION_CLASS, "touch-manipulation")}
            title={tr("复制选中文本")}
            aria-label={tr("复制选中文本")}
            {...bind(copySelection)}
          >
            <Copy className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            className={cn(ACTION_CLASS, "touch-manipulation text-accent")}
            title={tr("收藏为金句")}
            aria-label={tr("收藏为金句")}
            {...bind(bookmarkSelection)}
          >
            <BookmarkPlus className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            className={cn(ACTION_CLASS, "touch-manipulation text-accent")}
            title={tr("存为本书土著梗")}
            aria-label={tr("存为本书土著梗")}
            {...bind(collectAsMeme)}
          >
            <Sparkles className="size-3.5" aria-hidden />
          </button>
          {characterCandidates.length > 0 ? (
            <button
              type="button"
              className={cn(
                ACTION_CLASS,
                "touch-manipulation text-accent",
                epistemicOpen && "bg-accent-soft",
              )}
              title={tr("按角色认知重写")}
              aria-label={tr("按角色认知重写")}
              aria-haspopup="menu"
              aria-expanded={epistemicOpen}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => setEpistemicOpen((v) => !v)}
            >
              <UserCheck className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </>
      ) : (
        <span ref={moreRef} className="relative inline-flex">
          <button
            type="button"
            className={cn(ACTION_CLASS, TOUCH_ACTION_CLASS, "touch-manipulation")}
            title={tr("更多")}
            aria-label={tr("更多")}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setMoreOpen((value) => !value)}
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
          {moreOpen ? (
            <div
              ref={moreMenuRef}
              role="menu"
              className="absolute right-0 top-full z-10 mt-1 w-44 rounded-md border border-line bg-surface p-1 shadow-float"
            >
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-ink-2 hover:bg-surface-2" onClick={copySelection}>
                <Copy className="size-3.5" aria-hidden />{tr("复制选中文本")}
              </button>
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-ink-2 hover:bg-surface-2" onClick={bookmarkSelection}>
                <BookmarkPlus className="size-3.5" aria-hidden />{tr("收藏为金句")}
              </button>
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-accent hover:bg-surface-2" onClick={collectAsMeme}>
                <Sparkles className="size-3.5" aria-hidden />{tr("存为本书土著梗")}
              </button>
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-accent hover:bg-surface-2" onClick={recordAsCallback}>
                <Sparkles className="size-3.5" aria-hidden />{tr("记为已有梗回调")}
              </button>
              {characterCandidates.length > 0 ? (
                <button
                  type="button"
                  role="menuitem"
                  className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-accent hover:bg-surface-2"
                  onClick={() => {
                    setMoreOpen(false);
                    setEpistemicOpen(true);
                  }}
                >
                  <UserCheck className="size-3.5" aria-hidden />{tr("按角色认知重写")}
                </button>
              ) : null}
            </div>
          ) : null}
        </span>
      )}
      <button
        type="button"
        className={cn(ACTION_CLASS, touchTarget && TOUCH_ACTION_CLASS, "touch-manipulation text-accent")}
        title={tr("把选中文本交给 AI")}
        aria-label={tr("把选中文本交给 AI")}
        {...bind(onAskAi)}
      >
        <Sparkles className="size-3.5" aria-hidden />
      </button>

      {epistemicOpen && characterCandidates.length > 0 ? (() => {
        const tbRect = toolbarRef.current?.getBoundingClientRect();
        const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
        const vh = typeof window !== "undefined" ? window.innerHeight : 800;
        const popW = Math.min(230, vw - 16);
        const left = Math.max(8, Math.min((tbRect?.left ?? 16), vw - popW - 8));
        const top = tbRect ? Math.min(vh - 180, tbRect.bottom + 6) : 64;
        return createPortal(
          <div
            ref={epistemicMenuRef}
            role="menu"
            data-yf-epistemic-picker
            onPointerDown={(e) => e.preventDefault()}
            style={{ position: "fixed", left, top, width: popW, zIndex: 70 }}
            className="max-h-56 overflow-y-auto rounded-md border border-line bg-surface p-1.5 text-[12px] text-ink shadow-float"
          >
            <div className="px-2 py-1 text-[10.5px] font-medium text-ink-3">
              {tr("选择视角角色（严格按其认知重写）")}
            </div>
            {characterCandidates.map((char) => (
              <button
                key={char.id}
                type="button"
                role="menuitem"
                onClick={() => handleEpistemicRewrite(char)}
                className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-surface-2"
              >
                <span className="truncate font-medium text-ink">{char.name}</span>
                {char.epistemic?.misinformedFacts.length ? (
                  <span className="shrink-0 rounded bg-danger/15 px-1 py-0.5 text-[9.5px] text-danger">
                    {tr("被误导")}
                  </span>
                ) : char.epistemic?.blindSpots.length ? (
                  <span className="shrink-0 rounded bg-surface-2 px-1 py-0.5 text-[9.5px] text-ink-3">
                    {tr("盲区 {count}", { count: char.epistemic.blindSpots.length })}
                  </span>
                ) : null}
              </button>
            ))}
          </div>,
          yanfieldPortal(),
        );
      })() : null}
    </div>,
    yanfieldPortal(),
  );
}
