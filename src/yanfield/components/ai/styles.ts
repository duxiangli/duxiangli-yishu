"use client";

/** 文风快捷选项：写入 ContextConfig.customInstruction，随每次对话请求发送。 */
export interface StyleOption { value: string; label: string; hint: string; }

const stylePairs: ReadonlyArray<readonly [string, string]> = [
  ["冷峻克制", "短句、留白、少形容词"],
  ["轻松诙谐", "口语、机锋、轻喜剧节奏"],
  ["古典白话", "明清小说语感，雅而不涩"],
  ["现代口语", "干净利落，贴近日常"],
  ["影视镜头感", "画面调度、景别切换"],
];

export const STYLE_OPTIONS: StyleOption[] = stylePairs.map(([value, hint]) => ({ value, label: value, hint }));
export const STYLE_PREFIX = "【文风偏好】";

function splitInstruction(instruction: string | null | undefined): string[] {
  return (instruction ?? "").split(/\r?\n/);
}

function carriesStylePrefix(row: string): boolean {
  return row.trim().startsWith(STYLE_PREFIX);
}

export function readStyleFromInstruction(instruction: string | null | undefined): string | null {
  if (!instruction) return null;
  const rows = splitInstruction(instruction).map((row) => row.trim());
  const tagged = rows.find((row) => row.startsWith(STYLE_PREFIX));
  if (!tagged) return null;
  const selected = tagged.slice(STYLE_PREFIX.length).trim();
  return selected.length === 0 ? null : selected;
}

export function applyStyleToInstruction(instruction: string | null | undefined, style: string | null): string {
  const plainRows = splitInstruction(instruction).filter((row) => !carriesStylePrefix(row));
  const rows = style ? [...plainRows, STYLE_PREFIX + style] : plainRows;
  return rows.join("\n").trim();
}
