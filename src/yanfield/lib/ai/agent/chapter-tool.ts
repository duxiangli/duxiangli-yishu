const TOOL_PREFIXES: Readonly<Record<string, string>> = {
  "拆章": "split_chapter",
  "split chapter": "split_chapter",
  "移动章节": "move_chapter",
  "move chapter": "move_chapter",
  "重命名章节": "rename_chapter",
  "rename chapter": "rename_chapter",
  "删除章节": "delete_chapter",
  "delete chapter": "delete_chapter",
  "合并章节": "merge_chapters",
  "merge chapters": "merge_chapters",
  "跨章移动段落": "move_chapter_blocks",
  "move paragraphs between chapters": "move_chapter_blocks",
  "批量整理章节": "organize_chapters",
  "organize chapters": "organize_chapters",
};

function leadingDirective(message: string): string | undefined {
  const trimmed = message.trimStart();
  const delimiter = trimmed.search(/[:：]/);
  if (delimiter < 0) return undefined;
  const head = trimmed.slice(0, delimiter);
  if (head.includes("\n")) return undefined;
  return head.trim().toLowerCase();
}

export function requestedChapterTool(message: string): string | undefined {
  const directive = leadingDirective(message);
  if (!directive) return undefined;
  return Object.hasOwn(TOOL_PREFIXES, directive) ? TOOL_PREFIXES[directive] : undefined;
}
