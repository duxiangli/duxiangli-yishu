"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import {
  Bold, Highlighter, Italic, List, ListOrdered, Minus, Quote, Redo2, Strikethrough, Underline, Undo2,
} from "lucide-react";
import { IconButton, Tooltip } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

interface FormatToolbarProps {
  /** 编辑器实例；未就绪时工具栏不渲染 */
  editor: Editor | null;
  className?: string;
  children?: React.ReactNode;
}

const DISABLED_VISUAL = "disabled:pointer-events-none disabled:opacity-35";
const TEXT_BUTTON = "size-auto h-7 min-w-7 w-auto px-1.5 text-[11px] font-medium";

/** 订阅编辑器的 transaction：让工具栏的 active / disabled 随内容与选区即时刷新。 */
function useEditorTick(editor: Editor | null) {
  const [, forceUpdate] = React.useReducer((value: number) => value + 1, 0);
  React.useEffect(() => {
    if (!editor) return;
    const notify = () => forceUpdate();
    editor.on("transaction", notify);
    return () => { editor.off("transaction", notify); };
  }, [editor]);
}

interface ToolbarButtonProps {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}

/** 统一的工具栏按钮：IconButton + Tooltip + 中文 aria-label */
function ToolbarButton({ label, active, disabled, onClick, className, children }: ToolbarButtonProps) {
  const tr = useT();
  const caption = tr(label);
  return (
    <Tooltip label={caption}>
      <IconButton label={caption} size="sm" active={active} disabled={disabled} onClick={onClick} className={cn(DISABLED_VISUAL, "whitespace-nowrap shrink-0", className)}>
        {children}
      </IconButton>
    </Tooltip>
  );
}

type ToolSpec = {
  label: string;
  body: React.ReactNode;
  active?: (editor: Editor) => boolean;
  disabled?: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
  buttonClass?: string;
};

/** 文本格式工具栏（非沉浸模式显示）：纯展示 + 命令调用，不持有草稿状态。 */
export function FormatToolbar({ editor, className, children }: FormatToolbarProps) {
  const tr = useT();
  useEditorTick(editor);
  if (!editor) return null;

  const groups: ToolSpec[][] = [
    [
      { label: "撤销", body: <Undo2 className="size-3.5" />, disabled: (e) => !e.can().undo(), run: (e) => { e.chain().focus().undo().run(); } },
      { label: "重做", body: <Redo2 className="size-3.5" />, disabled: (e) => !e.can().redo(), run: (e) => { e.chain().focus().redo().run(); } },
    ],
    [
      { label: "正文", body: tr("正文"), buttonClass: TEXT_BUTTON, active: (e) => e.isActive("paragraph"), run: (e) => { e.chain().focus().setParagraph().run(); } },
      { label: "标题 2", body: "H2", buttonClass: TEXT_BUTTON, active: (e) => e.isActive("heading", { level: 2 }), run: (e) => { e.chain().focus().toggleHeading({ level: 2 }).run(); } },
      { label: "标题 3", body: "H3", buttonClass: TEXT_BUTTON, active: (e) => e.isActive("heading", { level: 3 }), run: (e) => { e.chain().focus().toggleHeading({ level: 3 }).run(); } },
    ],
    [
      { label: "加粗", body: <Bold className="size-3.5" />, active: (e) => e.isActive("bold"), run: (e) => { e.chain().focus().toggleBold().run(); } },
      { label: "斜体", body: <Italic className="size-3.5" />, active: (e) => e.isActive("italic"), run: (e) => { e.chain().focus().toggleItalic().run(); } },
      { label: "下划线", body: <Underline className="size-3.5" />, active: (e) => e.isActive("underline"), run: (e) => { e.chain().focus().toggleUnderline().run(); } },
      { label: "删除线", body: <Strikethrough className="size-3.5" />, active: (e) => e.isActive("strike"), run: (e) => { e.chain().focus().toggleStrike().run(); } },
      { label: "高亮", body: <Highlighter className="size-3.5" />, active: (e) => e.isActive("highlight"), run: (e) => { e.chain().focus().toggleHighlight().run(); } },
    ],
    [
      { label: "无序列表", body: <List className="size-3.5" />, active: (e) => e.isActive("bulletList"), run: (e) => { e.chain().focus().toggleBulletList().run(); } },
      { label: "有序列表", body: <ListOrdered className="size-3.5" />, active: (e) => e.isActive("orderedList"), run: (e) => { e.chain().focus().toggleOrderedList().run(); } },
      { label: "引用", body: <Quote className="size-3.5" />, active: (e) => e.isActive("blockquote"), run: (e) => { e.chain().focus().toggleBlockquote().run(); } },
      { label: "分隔线", body: <Minus className="size-3.5" />, run: (e) => { e.chain().focus().setHorizontalRule().run(); } },
    ],
  ];

  return (
    <div role="toolbar" aria-label={tr("格式工具栏")} className={cn("min-w-0 flex items-center gap-1", className)}>
      {/* 窄屏单行横向滚动（隐藏滚动条），AI 入口留在右侧固定槽位不随折行上下浮动 */}
      <div className="yf-scroll-x flex-1 flex-nowrap min-w-0 items-center gap-0.5 flex overflow-x-auto overflow-y-hidden">
        {groups.map((group, groupIndex) => (
          <React.Fragment key={groupIndex}>
            {groupIndex > 0 ? <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line" /> : null}
            {group.map((tool) => (
              <ToolbarButton
                key={tool.label}
                label={tool.label}
                active={tool.active?.(editor)}
                disabled={tool.disabled?.(editor)}
                className={tool.buttonClass}
                onClick={() => { tool.run(editor); }}
              >
                {tool.body}
              </ToolbarButton>
            ))}
          </React.Fragment>
        ))}
      </div>
      {children ? <div className="shrink-0">{children}</div> : null}
    </div>
  );
}
