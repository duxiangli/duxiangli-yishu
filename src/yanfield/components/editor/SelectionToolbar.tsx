"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Bold, BookmarkPlus, Copy, Highlighter, Italic, LockKeyhole, MoreHorizontal, Sparkles, UserCheck } from "lucide-react";
import { apiGet, apiPost, notifyDataChanged } from "@/lib/client/api";
import { handToAssistant } from "@/lib/editor/hand-off";
import { useToast } from "@/components/ui/kit";
import type { EntityHoverEntry } from "@/lib/types";
import type { Editor } from "@tiptap/react";
import { cn } from "@/lib/ui/cn";
import type { SelectionInfo } from "@/lib/editor/types";
import { mutateGoldenSnippets } from "@/components/settings/golden-snippets-client";
import { useT } from "@/lib/i18n";
import { useMediaQuery, useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { yanfieldPortal } from "@/lib/ui/portal";
import { visualViewportRect } from "@/lib/ui/visual-viewport";
import { selectionToolbarPlacement, type ToolbarPlacement, type ToolbarSize } from "@/lib/editor/selection-toolbar-position";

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

const ACTION_BASE = "inline-flex size-7 items-center justify-center rounded-sm text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40";
const TOUCH_TARGET = "min-h-10 min-w-10";
const SEPARATOR = "mx-0.5 h-4 w-px bg-line";

type CommandButton = {
  key: string;
  title: string;
  icon: React.ReactNode;
  run: () => void;
  active?: boolean;
  accent?: boolean;
  onlyWhenRoom?: boolean;
};

/**
 * 选区浮动工具条：位置来自 ProseMirror coordsAtPos（Shadow DOM 安全），
 * 夹取在插件面板 ∩ 可视视口内；more 菜单外部点击用 composedPath 判断。
 */
export function SelectionToolbar({ editor, selection, chapterId, novelId, onAskAi, hidden = false, entityHoverMap }: SelectionToolbarProps) {
  const tr = useT();
  const { toast } = useToast();
  const panel = useYanfieldPanelBounds();
  const finePointer = !useMediaQuery("(pointer: coarse)") && (panel?.width ?? 0) >= 480;
  const barNode = React.useRef<HTMLDivElement>(null);
  const moreAnchor = React.useRef<HTMLSpanElement>(null);
  const morePanel = React.useRef<HTMLDivElement>(null);
  const pickerPanel = React.useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const bookmarkDraftRef = React.useRef<{ key: string; id: string; createdAt: string } | null>(null);
  const bookmarkBusyRef = React.useRef(false);
  const [dims, setDims] = React.useState<ToolbarSize>({ width: 0, height: 0 });
  const [coords, setCoords] = React.useState<ToolbarPlacement | null>(null);
  const [layoutTick, setLayoutTick] = React.useState(0);

  const currentText = React.useCallback((): string => {
    if (!editor) return "";
    const range = editor.state.selection;
    if (range.from === range.to) return "";
    return editor.state.doc.textBetween(Math.min(range.from, range.to), Math.max(range.from, range.to), "\n");
  }, [editor]);

  const characterCandidates = React.useMemo(() => {
    const all = Object.values(entityHoverMap ?? {}).filter((entry) => entry.type === "character");
    if (all.length === 0) return [];
    const chosen = selection.text ?? "";
    const mentioned: EntityHoverEntry[] = [];
    const others: EntityHoverEntry[] = [];
    for (const candidate of all) {
      const hit = chosen.includes(candidate.name) || candidate.aliases.some((alias) => alias && chosen.includes(alias));
      if (hit) mentioned.push(candidate); else others.push(candidate);
    }
    return [...mentioned, ...others];
  }, [entityHoverMap, selection.text]);

  React.useEffect(() => { setPickerOpen(false); }, [selection.from, selection.to, selection.empty, hidden]);
  React.useEffect(() => { setMenuOpen(false); }, [selection.from, selection.to, hidden]);

  const rewriteAsCharacter = React.useCallback((character: EntityHoverEntry) => {
    const excerpt = currentText().trim();
    if (!excerpt || !editor) return;
    const selectionRange = editor.state.selection;
    const profile = character.epistemic;
    const unknowing = (profile?.misinformedFacts ?? []).map((fact) => fact.evidenceExcerpt || fact.summary);
    const blind = (profile?.blindSpots ?? []).map((spot) => spot.summary);
    const known = (profile?.knownFacts ?? []).map((fact) => fact.summary);
    const lines = [
      `请严格以角色「${character.name}」此刻的认知边界重写选中片段（禁止直接覆写原文，请生成章节修订建议供审阅）：`,
      character.location ? `- 当前位置：${character.location}` : "",
      character.condition ? `- 体况/状态：${character.condition}` : "",
      character.inventory.length > 0 ? `- 随身物品：${character.inventory.join("、")}` : "",
      known.length > 0 ? `- 角色已知事实：${known.join("；")}` : "",
      unknowing.length > 0 ? `- 【被误导认知（角色信以为真，严禁看穿真相）】：${unknowing.join("；")}` : "",
      blind.length > 0 ? `- 【绝对认知盲区（严禁提及、暗示或凭空推理）】：${blind.join("；")}` : "",
      "请剥离任何超出该角色认知范围的全知视角泄密，保持原有文风与叙事衔接。",
    ].filter(Boolean);
    setPickerOpen(false); setMenuOpen(false);
    handToAssistant({
      mode: "character_epistemic_rewrite", autoSend: true, characterId: character.id, characterName: character.name,
      castEntityIds: [character.id], selection: excerpt,
      range: { from: Math.min(selectionRange.from, selectionRange.to), to: Math.max(selectionRange.from, selectionRange.to) },
      reference: { type: "character", id: character.id, label: character.name },
      taskId: "character_epistemic_rewrite", taskLabel: tr("按角色认知重写 · {name}", { name: character.name }),
      prompt: lines.join("\n"),
    });
    onAskAi();
  }, [editor, onAskAi, tr, currentText]);

  // Recompute after selection, panel, viewport, or explicit pointer/selection events.
  React.useLayoutEffect(() => {
    if (!editor || selection.empty || dims.width <= 0 || dims.height <= 0) { setCoords(null); return; }
    const range = editor.state.selection;
    if (range.empty) { setCoords(null); return; }
    const startPos = Math.min(range.from, range.to);
    const endPos = Math.max(range.from, range.to);
    let startRect: { left: number; right: number; top: number; bottom: number };
    let endRect: { left: number; right: number; top: number; bottom: number };
    try { startRect = editor.view.coordsAtPos(startPos); endRect = editor.view.coordsAtPos(endPos); } catch { setCoords(null); return; }
    const anchor = {
      left: Math.min(startRect.left, endRect.left), top: Math.min(startRect.top, endRect.top),
      width: Math.max(1, Math.max(startRect.right, endRect.right) - Math.min(startRect.left, endRect.left)),
      height: Math.max(1, Math.max(startRect.bottom, endRect.bottom) - Math.min(startRect.top, endRect.top)),
    };
    const panelRect = panel ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const viewport = window.visualViewport ? visualViewportRect({ width: window.visualViewport.width, height: window.visualViewport.height, offsetLeft: window.visualViewport.offsetLeft, offsetTop: window.visualViewport.offsetTop }) : undefined;
    setCoords(selectionToolbarPlacement({ anchor, panel: panelRect, viewport, toolbar: dims }));
  }, [editor, selection.empty, selection.from, selection.to, panel?.left, panel?.top, panel?.width, panel?.height, dims.width, dims.height, layoutTick]);

  // Measure after the first hidden render, then the geometry effect can place it.
  React.useLayoutEffect(() => {
    const node = barNode.current;
    if (!node) return;
    const width = node.offsetWidth; const height = node.offsetHeight;
    setDims((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
  }, [selection.from, selection.to, finePointer, layoutTick]);

  React.useEffect(() => {
    if (!editor || selection.empty) return;
    const dom = editor.view.dom;
    const bump = () => setLayoutTick((value) => value + 1);
    const hide = () => setCoords(null);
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
    if (!menuOpen) return;
    const onOutside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(moreAnchor.current as EventTarget) || path.includes(morePanel.current as EventTarget)) return;
      setMenuOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [menuOpen]);

  if (!editor || selection.empty || hidden || typeof document === "undefined") return null;

  const bind = (action: () => void) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => { event.preventDefault(); action(); },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => { if (event.detail === 0) { event.preventDefault(); action(); } },
  });

  const copySelection = () => {
    const text = currentText();
    if (!text) return;
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setMenuOpen(false);
  };

  const bookmarkSelection = () => {
    const text = currentText().trim();
    if (!text) return;
    const key = `${chapterId}\n${text}`;
    // 同一选区失败重试复用稳定 ID（服务端按 ID 幂等）；成功后才清理草稿并提示。
    if (!bookmarkDraftRef.current || bookmarkDraftRef.current.key !== key) {
      bookmarkDraftRef.current = { key, id: `gs-sel-${Date.now()}`, createdAt: new Date().toISOString() };
    }
    const draft = bookmarkDraftRef.current;
    setMenuOpen(false);
    if (bookmarkBusyRef.current) return;
    bookmarkBusyRef.current = true;
    void mutateGoldenSnippets({ op: "add", snippet: { id: draft.id, tag: "选区", text, createdAt: draft.createdAt } })
      .then(() => {
        if (bookmarkDraftRef.current && bookmarkDraftRef.current.id === draft.id) bookmarkDraftRef.current = null;
        notifyDataChanged("settings");
        toast({ title: tr("已存入金句库"), tone: "success" });
      })
      .catch((error: unknown) => {
        toast({ title: tr("保存失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" });
      })
      .finally(() => { bookmarkBusyRef.current = false; });
  };

  /** 存为本书土著梗：scope=book、source_kind=argot、发酵阶段直接记为已埋设，并顺手写入首条出场轨迹。 */
  const collectAsMeme = () => {
    const text = currentText().trim();
    if (!text || !chapterId || !novelId) return;
    void apiPost("/api/memes", {
      novelId, chapterId, phrase: text, category: "本书土著梗", source: "正文划词",
      taxonomy: { sourceKind: "argot", fermentationStage: "seeded" },
    }).then(async (meme) => {
      const created = meme as { id?: string; phrase?: string };
      if (created.id) {
        await apiPost(`/api/memes/${created.id}/occurrences`, { novelId, chapterId, sceneSummary: text.slice(0, 120), anchorDetail: text.slice(0, 60) }).catch(() => undefined);
      }
      toast({ title: tr("已存为本书土著梗"), description: created.phrase, tone: "success" });
    }).catch((error: unknown) => {
      toast({ title: tr("存为本书土著梗失败"), description: error instanceof Error ? error.message : tr("请稍后重试"), tone: "error" });
    });
    setMenuOpen(false);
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
        await apiPost(`/api/memes/${target.id}/occurrences`, { novelId, chapterId, sceneSummary: text.slice(0, 120), anchorDetail: text.slice(0, 60) });
        toast({ title: tr("已记为「{phrase}」的回调", { phrase: target.phrase }), tone: "success" });
      })
      .catch((error: unknown) => {
        toast({ title: tr("记录回调失败"), description: error instanceof Error ? error.message : tr("请稍后重试"), tone: "error" });
      });
    setMenuOpen(false);
  };

  const lockQuote = () => {
    const quote = currentText().trim();
    if (!quote || !chapterId) return;
    void apiPost(`/api/chapters/${chapterId}/locks`, { quote })
      .then(() => {
        toast({ title: tr("已锁定金句"), tone: "success" });
        window.dispatchEvent(new CustomEvent("yanfield:chapter-locks-changed"));
      })
      .catch((error: unknown) => {
        toast({ title: tr("锁定失败"), description: error instanceof Error ? error.message : tr("请稍后重试"), tone: "error" });
      });
  };

  const inlineButtons: CommandButton[] = [
    { key: "bold", title: tr("加粗 (Ctrl/Cmd+B)"), icon: <Bold className="size-3.5" aria-hidden />, active: editor.isActive("bold"), run: () => { editor.chain().focus().toggleBold().run(); } },
    { key: "italic", title: tr("斜体 (Ctrl/Cmd+I)"), icon: <Italic className="size-3.5" aria-hidden />, active: editor.isActive("italic"), run: () => { editor.chain().focus().toggleItalic().run(); } },
    { key: "highlight", title: tr("高亮"), icon: <Highlighter className="size-3.5" aria-hidden />, active: editor.isActive("highlight"), run: () => { editor.chain().focus().toggleHighlight().run(); } },
  ];
  const desktopButtons: CommandButton[] = finePointer ? [
    { key: "copy", title: tr("复制选中文本"), icon: <Copy className="size-3.5" aria-hidden />, run: copySelection },
    { key: "bookmark", title: tr("收藏为金句"), icon: <BookmarkPlus className="size-3.5" aria-hidden />, accent: true, run: bookmarkSelection },
    { key: "meme", title: tr("存为本书土著梗"), icon: <Sparkles className="size-3.5" aria-hidden />, accent: true, run: collectAsMeme },
  ] : [];

  const style: React.CSSProperties = coords
    ? { left: coords.left, top: coords.top, transform: coords.below ? "translateX(-50%)" : "translate(-50%, -100%)", touchAction: "manipulation" }
    : { left: 0, top: 0, visibility: "hidden", touchAction: "manipulation" };

  const pickerOverlay = pickerOpen && characterCandidates.length > 0 ? (() => {
    const barRect = barNode.current?.getBoundingClientRect();
    const viewW = typeof window !== "undefined" ? window.innerWidth : 1280;
    const viewH = typeof window !== "undefined" ? window.innerHeight : 800;
    const width = Math.min(230, viewW - 16);
    const left = Math.max(8, Math.min(barRect?.left ?? 16, viewW - width - 8));
    const top = barRect ? Math.min(viewH - 180, barRect.bottom + 6) : 64;
    return createPortal(
      <div ref={pickerPanel} role="menu" data-yf-epistemic-picker onPointerDown={(event) => event.preventDefault()}
        style={{ position: "fixed", left, top, width, zIndex: 70 }}
        className="max-h-56 overflow-y-auto rounded-md border border-line bg-surface p-1.5 text-[12px] text-ink shadow-float">
        <div className="px-2 py-1 text-[10.5px] font-medium text-ink-3">{tr("选择视角角色（严格按其认知重写）")}</div>
        {characterCandidates.map((character) => (
          <button key={character.id} type="button" role="menuitem" onClick={() => rewriteAsCharacter(character)}
            className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-surface-2">
            <span className="truncate font-medium text-ink">{character.name}</span>
            {character.epistemic?.misinformedFacts.length
              ? <span className="shrink-0 rounded bg-danger/15 px-1 py-0.5 text-[9.5px] text-danger">{tr("被误导")}</span>
              : character.epistemic?.blindSpots.length
                ? <span className="shrink-0 rounded bg-surface-2 px-1 py-0.5 text-[9.5px] text-ink-3">{tr("盲区 {count}", { count: character.epistemic.blindSpots.length })}</span>
                : null}
          </button>
        ))}
      </div>,
      yanfieldPortal(),
    );
  })() : null;

  return createPortal(
    <div ref={barNode} data-yf-selection-toolbar style={style} role="toolbar" aria-label={tr("选区工具条")}
      className="fixed z-50 flex items-center gap-0.5 rounded-md border border-line bg-surface px-1 py-1 shadow-float fade-in">
      <span className="px-1 text-[10.5px] tabular-nums text-ink-4">{selection.text.length}</span>
      {inlineButtons.map((button) => (
        <button key={button.key} type="button" title={button.title} aria-label={button.title} {...bind(button.run)}
          className={cn(ACTION_BASE, "touch-manipulation", !finePointer && TOUCH_TARGET, button.active && "bg-accent-soft text-accent")}>
          {button.icon}
        </button>
      ))}
      <span className={SEPARATOR} aria-hidden />
      <button type="button" title={tr("锁定金句")} aria-label={tr("锁定金句")} {...bind(lockQuote)}
        className={cn(ACTION_BASE, "touch-manipulation text-accent", !finePointer && TOUCH_TARGET)}>
        <LockKeyhole className="size-3.5" aria-hidden />
      </button>
      <span className={SEPARATOR} aria-hidden />
      {finePointer ? (<>
        {desktopButtons.map((button) => (
          <button key={button.key} type="button" title={button.title} aria-label={button.title} {...bind(button.run)}
            className={cn(ACTION_BASE, "touch-manipulation", button.accent && "text-accent")}>
            {button.icon}
          </button>
        ))}
        {characterCandidates.length > 0 && (
          <button type="button" title={tr("按角色认知重写")} aria-label={tr("按角色认知重写")} aria-haspopup="menu" aria-expanded={pickerOpen}
            onPointerDown={(event) => event.preventDefault()} onClick={() => setPickerOpen((value) => !value)}
            className={cn(ACTION_BASE, "touch-manipulation text-accent", pickerOpen && "bg-accent-soft")}>
            <UserCheck className="size-3.5" aria-hidden />
          </button>
        )}
      </>) : (
        <span ref={moreAnchor} className="relative inline-flex">
          <button type="button" title={tr("更多")} aria-label={tr("更多")} aria-haspopup="menu" aria-expanded={menuOpen}
            onPointerDown={(event) => event.preventDefault()} onClick={() => setMenuOpen((value) => !value)}
            className={cn(ACTION_BASE, TOUCH_TARGET, "touch-manipulation")}>
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
          {menuOpen && (
            <div ref={morePanel} role="menu" className="absolute right-0 top-full z-10 mt-1 w-44 rounded-md border border-line bg-surface p-1 shadow-float">
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-ink-2 hover:bg-surface-2" onClick={copySelection}><Copy className="size-3.5" aria-hidden />{tr("复制选中文本")}</button>
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-ink-2 hover:bg-surface-2" onClick={bookmarkSelection}><BookmarkPlus className="size-3.5" aria-hidden />{tr("收藏为金句")}</button>
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-accent hover:bg-surface-2" onClick={collectAsMeme}><Sparkles className="size-3.5" aria-hidden />{tr("存为本书土著梗")}</button>
              <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-accent hover:bg-surface-2" onClick={recordAsCallback}><Sparkles className="size-3.5" aria-hidden />{tr("记为已有梗回调")}</button>
              {characterCandidates.length > 0 && (
                <button type="button" role="menuitem" className="flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[12px] text-accent hover:bg-surface-2" onClick={() => { setMenuOpen(false); setPickerOpen(true); }}>
                  <UserCheck className="size-3.5" aria-hidden />{tr("按角色认知重写")}
                </button>
              )}
            </div>
          )}
        </span>
      )}
      <button type="button" title={tr("把选中文本交给 AI")} aria-label={tr("把选中文本交给 AI")} {...bind(onAskAi)}
        className={cn(ACTION_BASE, "touch-manipulation text-accent", !finePointer && TOUCH_TARGET)}>
        <Sparkles className="size-3.5" aria-hidden />
      </button>
      {pickerOverlay}
    </div>,
    yanfieldPortal(),
  );
}
