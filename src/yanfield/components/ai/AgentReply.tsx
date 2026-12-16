"use client";

import { Markdown } from "@/components/ui/kit";

/** 未闭合的代码围栏（``` / ~~~）：截到最后一段完整 Markdown 之后，剩余内容按纯文本流式显示。 */
function settledPrefixLength(source: string): number {
  const rows = source.split("\n");
  const tail = rows.slice(0, Math.max(rows.length - 1, 0));
  let openChar = "";
  let openLen = 0;
  let consumed = 0;
  let boundary = 0;

  for (const row of tail) {
    consumed += row.length + 1;
    const hit = /^\s*(`{3,}|~{3,})/.exec(row);
    if (hit) {
      const marks = hit[1];
      if (!openChar) {
        openChar = marks[0];
        openLen = marks.length;
      } else if (marks[0] === openChar && marks.length >= openLen) {
        openChar = "";
        openLen = 0;
      }
      continue;
    }
    if (!openChar && row.trim().length === 0) boundary = consumed;
  }
  return boundary;
}

export function AgentReply({ text, streaming }: { text: string; streaming?: boolean }) {
  const settledLength = streaming ? settledPrefixLength(text) : text.length;
  const settled = settledLength > 0 ? text.slice(0, settledLength) : "";
  const pendingTail = streaming ? text.slice(settledLength) : "";
  return (
    <div className="text-ink-2 px-1 py-1 text-[13px] leading-[1.9] break-words" data-testid="agent-reply">
      {settled ? <Markdown text={settled} /> : null}
      {streaming && pendingTail ? <p className="ai-caret whitespace-pre-wrap">{pendingTail}</p> : null}
    </div>
  );
}
