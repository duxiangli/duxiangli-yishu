"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import { textToInsertHtml, type EditorBridge } from "./bridge";
import type { SelectionReference } from "./selection-reference";

type SelectionRange = Pick<SelectionReference, "from" | "to" | "startLine" | "endLine">;

function sliceDoc(editor: Editor, from: number, to: number): string {
  return editor.state.doc.textBetween(from, to, "\n", (node) =>
    node.type.name === "hardBreak" ? "\n" : "",
  );
}

function selectedRawText(editor: Editor): string {
  const selection = editor.state.selection;
  if (selection.from === selection.to) return "";
  return sliceDoc(editor, selection.from, selection.to);
}

function rangeOfSelection(editor: Editor): SelectionRange | undefined {
  const selection = editor.state.selection;
  if (selection.empty) return undefined;
  const beforeCaret = sliceDoc(editor, 0, selection.from);
  const raw = selectedRawText(editor);
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const leftPad = raw.length - raw.trimStart().length;
  const from = beforeCaret.length + leftPad;
  const startLine = (beforeCaret + raw.substring(0, leftPad)).split("\n").length;
  return {
    startLine,
    endLine: startLine + trimmed.split("\n").length - 1,
    from,
    to: from + trimmed.length,
  };
}

function assembleBridge(editor: Editor): EditorBridge {
  const insertHtmlAtCaret = (html: string): void => {
    if (html === "") return;
    const chain = editor.chain().focus();
    chain.insertContent(html).run();
  };
  return {
    getHtml() {
      return editor.getHTML();
    },
    getSelectionText() {
      return selectedRawText(editor);
    },
    getSelectionRange() {
      return rangeOfSelection(editor);
    },
    insertText(text: string) {
      insertHtmlAtCaret(textToInsertHtml(text));
    },
    insertInlineText(text: string) {
      const content = (text ?? "").replace(/\r\n/g, "\n").trim();
      if (content === "" || editor.isDestroyed || !editor.isEditable) return false;
      // 折叠到当前选区末尾再插入，避免覆盖作者已选中的正文
      const caret = editor.state.selection.to;
      return editor.chain().focus().setTextSelection(caret).insertContent(content).run();
    },
    replaceSelection(text: string) {
      const html = textToInsertHtml(text);
      if (html === "") return;
      const selection = editor.state.selection;
      const target = { from: selection.from, to: selection.to };
      editor.chain().focus().insertContentAt(target, html).run();
    },
    appendText(text: string) {
      const html = textToInsertHtml(text);
      if (html === "") return;
      const tail = editor.state.doc.content.size;
      editor.chain().focus().insertContentAt(tail, html).run();
    },
    focus() {
      editor.commands.focus();
    },
    insertHtml(html: string) {
      insertHtmlAtCaret(html);
    },
    setHtml(html: string) {
      const body = html === "" ? "<p></p>" : html;
      editor.commands.setContent(body, { emitUpdate: true });
    },
  };
}

/**
 * 把 Tiptap 实例封装为 EditorBridge，作为 AI 面板操作正文的唯一入口。
 */
export function useEditorBridgeValue(editor: Editor | null): EditorBridge | null {
  return React.useMemo<EditorBridge | null>(
    () => (editor === null ? null : assembleBridge(editor)),
    [editor],
  );
}
