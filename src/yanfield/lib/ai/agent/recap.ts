import type { AgentChange } from "./types";

const ACK_ONLY = /^(?:已完成|完成|done|completed)[。.!！\s]*$/i;

function isBareAcknowledgement(reply: string): boolean {
  const trimmed = reply.trim();
  return trimmed.length === 0 || ACK_ONLY.test(trimmed);
}

export function proposalsNeedRecap(items: AgentChange[], answer: string): boolean {
  const hasPending = items.some((entry) => entry.state === "pending");
  return hasPending && isBareAcknowledgement(answer);
}
