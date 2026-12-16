"use client";

/**
 * 编辑器桥：把正文操作能力抽象为 EditorBridge，供 AI 面板与工具栏复用，
 * 无需直接持有 Tiptap 实例。编辑器组件通过 Provider 注入，其余面板用 useEditorBridge 获取。
 */
import * as React from "react";
import type { Chapter } from "@/lib/types";
import type { SelectionReference } from "./selection-reference";

type SelectionRange = Pick<SelectionReference, "from" | "to" | "startLine" | "endLine">;

export interface EditorBridge {
  /* ---- 读取 ---- */
  getHtml(): string; getSelectionText(): string;
  getSelectionRange?(): SelectionRange | undefined;
  /* ---- 写入 ---- */
  insertText(text: string): void; insertInlineText?(text: string): boolean;
  replaceSelection(text: string): void; appendText(text: string): void;
  insertHtml?(html: string): void; setHtml?(html: string): void;
  /* ---- 生命周期与状态同步 ---- */
  focus(): void;
  getChapterId?(): string | null;
  flush?(): Promise<void>;
  syncSaved?(chapter: Chapter): void;
  setReadOnly?(locked: boolean): void;
}

const BridgeContext = React.createContext<EditorBridge | null>(null);

interface EditorBridgeProviderProps {
  children: React.ReactNode;
  value: EditorBridge | null;
}

export function EditorBridgeProvider({ children, value }: EditorBridgeProviderProps) {
  return <BridgeContext.Provider value={value}>{children}</BridgeContext.Provider>;
}

export function useEditorBridge(): EditorBridge | null {
  return React.useContext<EditorBridge | null>(BridgeContext);
}

function encodeParagraph(raw: string): string {
  const escaped = raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const bolded = escaped.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return bolded.replace(/\n/g, "<br>");
}

/** 把纯文本或轻量 markdown 转为可插入编辑器的段落 HTML。 */
export function textToInsertHtml(text: string): string {
  const normalized = (text ?? "").replace(/\r\n/g, "\n").trim();
  if (normalized === "") return "";
  if (normalized.charAt(0) === "<") return normalized;
  return normalized.split(/\n{2,}/).reduce((html, paragraph) => {
    return html + "<p>" + encodeParagraph(paragraph) + "</p>";
  }, "");
}
