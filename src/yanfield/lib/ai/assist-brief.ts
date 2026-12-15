/**
 * 设定卡、大纲等「AI 帮我写」场景的指令拼装。
 * 打开面板不发请求；作者写下想法并确认后，才把想法、已有草稿与字段指令合成一条作者任务。
 */

export type AssistMode = "write" | "continue" | "polish";

interface ModeWording {
  readonly withDraft: (fieldLabel: string) => string;
  readonly withoutDraft: (fieldLabel: string) => string;
}

const FIELD_ONLY_CLOSER = "只输出这个字段的成稿，不要标题，不要解释。";

const MODE_WORDINGS: Record<AssistMode, ModeWording> = {
  write: {
    withDraft: (fieldLabel) =>
      `请在我已有的「${fieldLabel}」草稿上继续完善：保住草稿里的关键念头，再补上能落地的规则、限制或代价，别写空话套话。${FIELD_ONLY_CLOSER}`,
    withoutDraft: (fieldLabel) =>
      `请替我起草「${fieldLabel}」。如果我补充了想法，就严格顺着想法展开，不要换成别的内容；没有补充时，就围绕本书已有的资料来写。${FIELD_ONLY_CLOSER}`,
  },
  continue: {
    withDraft: (fieldLabel) => `请接着我提供的「${fieldLabel}」往下写，信息和语气要和前文接得上，已经写过的不要重复。${FIELD_ONLY_CLOSER}`,
    withoutDraft: (fieldLabel) => `请补写「${fieldLabel}」，把它当成后文展开的起点，写得具体而克制。${FIELD_ONLY_CLOSER}`,
  },
  polish: {
    withDraft: (fieldLabel) => `请打磨我提供的「${fieldLabel}」：原意和关键信息不能丢，表达要更准、更具体。${FIELD_ONLY_CLOSER}`,
    withoutDraft: (fieldLabel) => `请改进「${fieldLabel}」的写法：往具体处写，别落进空泛的套话。${FIELD_ONLY_CLOSER}`,
  },
};

/** 按字段生成的基础指令。已有草稿通过 composeAssistBrief 另附，避免在指令里复制长文本。 */
export function buildFieldInstruction(mode: AssistMode, fieldLabel: string, hasDraft: boolean): string {
  const wording = MODE_WORDINGS[mode];
  return hasDraft ? wording.withDraft(fieldLabel) : wording.withoutDraft(fieldLabel);
}

/** 兼容旧调用：current 非空即视为已有草稿。 */
export function buildAiInstruction(mode: AssistMode, fieldLabel: string, current?: string): string {
  const hasDraft = Boolean(current && current.trim());
  return buildFieldInstruction(mode, fieldLabel, hasDraft);
}

interface DraftPart { label: string; value: string; }
interface CleanPart { label: string; value: string; }

export function labeledDraft(entries: DraftPart[]): string {
  const cleaned: CleanPart[] = entries.map((entry) => ({ label: entry.label, value: entry.value.trim() }));
  return cleaned
    .filter((entry) => entry.value.length > 0)
    .map((entry) => `${entry.label}：\n${entry.value}`)
    .join("\n\n");
}

export interface AssistBriefInput { instruction: string; idea?: string; draft?: string; }
export interface AssistBriefResult { message: string; instruction: string; selection?: string; }

/**
 * 把字段指令、已有草稿和用户刚写下的想法合成一条作者任务。
 * message 与 instruction 使用同一段文本：设定卡 / 大纲预设读 {{message}}，改写类预设读 {{instruction}}。
 */
export function composeAssistBrief(payload: AssistBriefInput): AssistBriefResult {
  const instruction = payload.instruction.trim();
  const idea = payload.idea?.trim() ?? "";
  const draft = payload.draft?.trim() ?? "";
  const blocks: string[] = [];
  if (instruction) blocks.push(instruction);
  if (draft) blocks.push(`我先写了一段草稿，请沿着它继续完善：保留其中的关键信息，不要另起炉灶。\n${draft}`);
  if (idea) blocks.push(`以下是我的想法（以它为准）：\n${idea}`);
  const merged = blocks.join("\n\n");
  const result: AssistBriefResult = { message: merged, instruction: merged };
  if (draft) result.selection = draft;
  return result;
}

export interface AuthorText { message: string; instruction: string; }

/** 只传了 instruction 的旧调用，也要能进读 {{message}} 的预设。 */
export function resolveTaskAuthorText(rawMessage?: string, rawInstruction?: string): AuthorText {
  const trimmedInstruction = (rawInstruction ?? "").trim();
  const trimmedMessage = (rawMessage ?? "").trim();
  return { message: trimmedMessage || trimmedInstruction, instruction: trimmedInstruction };
}

const TASK_CONSTRAINT = "\n\n【输出约束】\n一切以作者任务为准：交可以直接保存的成稿，不要解释你动了什么。任务若只点名某个字段，就不要扩写成整份大纲或整张卡片。";

/** 模板末尾常有「请输出整张卡 / 整份大纲」，把作者任务再强调一次，避免盖过字段级要求。 */
export function appendTaskConstraint(userContent: string, taskInstruction: string): string {
  return taskInstruction.trim() ? `${userContent}${TASK_CONSTRAINT}` : userContent;
}
