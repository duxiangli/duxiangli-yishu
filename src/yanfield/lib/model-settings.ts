import type { AppSettings } from "@/lib/types";

export type ModelSettings = AppSettings["models"];

/** 未配置时的占位：没有厂商也没有模型名。 */
const EMPTY_SLOT: ModelSettings["chat"] = { providerId: null, model: "" };

type Slot = ModelSettings["chat"];

function normalize(slot: Slot | undefined): Slot {
  return { providerId: slot?.providerId ?? null, model: slot?.model ?? "" };
}

function isConfigured(slot: Slot): boolean {
  return Boolean(slot.providerId || slot.model);
}

/**
 * 对话和写作共用一个默认模型。
 * 旧数据里 chat / prose 可能不一致：有 chat 就以 chat 为准，否则沿用 prose。
 */
export function unifyModelSettings(models: Partial<ModelSettings> | undefined): ModelSettings {
  const chat = normalize(models?.chat ?? EMPTY_SLOT);
  const prose = normalize(models?.prose ?? EMPTY_SLOT);
  const chosen = isConfigured(chat) ? chat : prose;
  const unified = normalize(chosen);
  // 两个槽位必须是彼此独立的对象，否则页面改一处会连带另一处。
  return { chat: { ...unified }, prose: { ...unified } };
}
