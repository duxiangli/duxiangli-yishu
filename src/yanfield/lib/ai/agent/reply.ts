/** Recover replies saved by older builds when a terminal tool call leaked into the summary. */
export function displayAgentReply(text: string): string {
  const source = text.trimStart();
  const blocks = source.split(/\r?\n\r?\n/);
  const [head, ...rest] = blocks;
  if (head.charAt(0) !== "{") return text;
  let decoded: unknown;
  try {
    decoded = JSON.parse(head);
  } catch {
    return text;
  }
  const recovered = terminalReply(decoded);
  if (recovered === undefined) return text;
  return [recovered, ...rest].join("\n\n");
}

export function terminalReply(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("calls" in value)) return undefined;
  const calls = (value as { calls?: unknown }).calls;
  if (!Array.isArray(calls) || calls.length !== 1) return undefined;
  const [call] = calls as Array<{ name?: unknown; args?: { message?: unknown } }>;
  if (call?.name !== "respond") return undefined;
  const message = call.args?.message;
  if (typeof message !== "string") return undefined;
  const trimmed = message.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
