import type { ProviderChunk } from "@/lib/ai/provider";
import type { AiStreamEvent } from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import type { AgentRun, AgentThought } from "./types";

type ThinkingEvent = Extract<AiStreamEvent, { type: "agent-thinking" }>;

export async function* streamThoughts(
  run: AgentRun,
  chunks: AsyncIterable<ProviderChunk>,
  withinStep = false,
): AsyncGenerator<ProviderChunk | ThinkingEvent> {
  const stepIndex = run.steps.length - Number(withinStep);
  const freshThought = (): AgentThought => ({ id: uid("thought"), stepIndex, withinStep, text: "" });
  const remember = (entry: AgentThought): void => {
    if (!entry.text.trim()) return;
    run.thoughts = run.thoughts ? [...run.thoughts, entry] : [entry];
  };

  let active: AgentThought | undefined = freshThought();
  const closing = (entry: AgentThought): ThinkingEvent => ({ type: "agent-thinking", phase: "end", thought: entry });

  try {
    yield { type: "agent-thinking", phase: "start", thought: { ...active } };
    for await (const chunk of chunks) {
      if (chunk.type === "reasoning") {
        active = active ?? freshThought();
        active.text += chunk.text;
        yield { type: "agent-thinking", phase: "delta", thought: { ...active, text: chunk.text } };
      } else if (active && (chunk.type === "tool-calls" || (chunk.type === "delta" && chunk.text.trim() !== ""))) {
        const finished = active;
        active = undefined;
        remember(finished);
        yield closing(finished);
      }
      yield chunk;
    }
  } finally {
    if (active) remember(active);
  }
  if (active) yield closing(active);
}
