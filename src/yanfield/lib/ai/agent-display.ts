import type { AgentDef } from "@/lib/types";
import { getYanfieldLocale } from "@/lib/i18n/core";

const isEnglishUi = (): boolean => getYanfieldLocale() === "en";

/** Display name for built-in agents: English UI uses the English persona name. */
export function localizedAgentName(agent: Pick<AgentDef, "name" | "englishName">): string {
  const english = agent.englishName;
  return isEnglishUi() && english ? english : agent.name;
}
