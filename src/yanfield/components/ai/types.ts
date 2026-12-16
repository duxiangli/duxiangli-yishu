"use client";

/**
 * AI 面板内部类型（仅组件层使用，不进入 lib/types.ts 的领域模型）。
 * 领域类型一律复用 lib/types.ts，保证与后端接口同源。
 */
import type { AgentDef, AgentId, AiAction, AiUsage, AssembledMemoryContext, ChatMessage, ContextConfig, MemeInjection } from "@/lib/types";
import type { CodexItem } from "@/lib/ai/codex";

export interface MentionRef {
  label: string; id: string;
  type: "chapter" | "character" | "location" | "world" | "foreshadow" | "archive";
}

export interface MentionOption extends MentionRef { description?: string; }

/** 面板输入模式：对话 / 起草 / 技能 */
export type PanelMode = "draft" | "chat" | "skill";

export interface AgentRequestContext {
  mentions: MentionRef[]; chapterId: string | null; agentId: AgentId; context: ContextConfig;
  patchOnly?: boolean; selection?: string; skipReadTools?: boolean;
  memes?: MemeInjection; scenePackText?: string;
  snapshot?: { id: string | null; kind: "character" | "world" | "location" | "foreshadow"; fields: Record<string, unknown>; };
}

/** 面板内消息模型：ChatMessage 的 UI 扩展（增加 reasoning / 本地流式态） */
export interface UIMessage {
  role: "user" | "assistant"; id: string; status: ChatMessage["status"]; content: string;
  model: string; provider: string; actions: AiAction[]; usage: AiUsage | null; createdAt: string;
  error: string; errorAction?: "settings-models"; errorHint?: string; errorTitle?: string;
  reasoning?: string; agentReply?: string;
  agentRun?: import("@/lib/ai/agent/types").AgentRun; agentThought?: import("@/lib/ai/agent/types").AgentThought;
  codexApplied?: boolean; codexItems?: CodexItem[]; codexSuperseded?: boolean;
}

/** 上下文预览分节（字段已归一化，id 保证非空且稳定） */
export interface ContextSection {
  included: boolean; id: string; label: string; tokens: number;
  mode?: string; priority?: number; text?: string; truncated?: boolean;
}

export interface ContextPreview {
  budget: number; sections: ContextSection[]; totalTokens: number;
  dropped?: string[]; memoryContext?: AssembledMemoryContext | null;
}

/** 顶部会话标签页；sessionId 为空表示尚未落库的本地草稿会话 */
export interface ChatTab {
  agentId: AgentId; key: string; messages: UIMessage[]; sessionId: string | null; title: string; createdAt: string;
  hasOlderMessages?: boolean; loadingOlderMessages?: boolean; olderMessagesCursor?: string | null;
}

/** 发送聊天时的完整入参（由面板组装） */
export interface SendChatInput {
  mentions: MentionRef[]; mode: PanelMode; text: string; context: Partial<ContextConfig>;
  presetId?: string | null; selection?: string;
}

/** 重试等复用同一套「请求附加信息」 */
export type ChatExtras = Omit<SendChatInput, "text">;

/** 待作者确认的正文类 action */
export interface PendingAction { text: string; action: AiAction; }

/** 智能体展示信息 = AgentDef（custom 会被 settings.customAgent 覆盖） */
export type AgentView = AgentDef;
