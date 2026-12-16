"use client";

import { t } from "@/lib/i18n";

const tr = t;

/**
 * AI 错误可读化：把 Provider / 网络 / 配额等原始错误翻译成作者能看懂、能操作的中文提示。
 */
export interface AiErrorInfo {
  hint: string;
  title: string;
  action?: "settings-models";
}

const SETTINGS_LABEL = "设置 → 模型服务";
const SETTINGS_BRIDGE: Pick<AiErrorInfo, "action"> = { action: "settings-models" };

const PATTERNS = {
  noProvider: /还没有可用的\s*ai\s*模型|没有可用.*provider|provider\s*配置异常|还没有配置模型|未配置.*模型|no\s+available\s+model|no\s+provider/i,
  auth: /401|unauthorized|invalid\s*api\s*key|incorrect\s*api\s*key|api\s*key.*(无效|错误|失效)|invalid_api_key|authentication\s*error|认证失败|密钥.*(无效|错误|过期)/i,
  forbidden: /403|forbidden|permission\s*denied|insufficient\s*permission|无权|没有权限|访问被拒/i,
  notFound: /404|not\s*found|model.*(不存在|未找到|not\s*found)|no\s*such\s*model|unknown\s*model|模型不存在/i,
  rate: /429|rate\s*limit|too\s*many\s*requests|insufficient_quota|quota\s*exceeded|余额不足|配额不足|限流|请求过于频繁/i,
  timeout: /timeout|timed\s*out|etimedout|deadline\s*exceeded|请求超时|连接超时/i,
  connect: /enotfound|econnrefused|econnreset|epipe|fetch\s*failed|failed\s*to\s*fetch|network\s*error|getaddrinfo|socket\s*hang\s*up|连接失败|无法连接|连接被拒绝|base\s*url.*(错误|无效|不正确)/i,
  context: /context\s*length|context_length|maximum\s*context|too\s*many\s*tokens|token\s*limit|上下文.*(超|过长|长度)|超过.*上下文/i,
};

const CHINESE_CHAR = /[\u4e00-\u9fa5]/;

function statusNumber(message: string): number | undefined {
  const hit = /(?:^|[^0-9])([45][0-9]{2})(?:[^0-9]|$)/.exec(message);
  if (!hit) return undefined;
  const parsed = Number(hit[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function messageOf(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (raw instanceof Error) return raw.message.trim();
  if (raw == null) return "";
  return String(raw).trim();
}

function plainAnswer(title: string, hint: string): AiErrorInfo {
  return { hint, title };
}

function settingsAnswer(title: string, hint: string): AiErrorInfo {
  return { title, hint, ...SETTINGS_BRIDGE };
}

export function humanizeAiError(raw: unknown, options?: { status?: number; code?: string }): AiErrorInfo {
  const text = messageOf(raw);
  if (text.includes("模型输出因长度限制被截断")) {
    return plainAnswer(
      tr("输出达到长度限制，内容未完成"),
      tr("已收到的内容仍保留。请在聊天上下文或设置中提高单次输出上限，并检查模型容量；也可分章生成。"),
    );
  }
  const status = options?.status ?? statusNumber(text);
  const label = tr(SETTINGS_LABEL);

  if (PATTERNS.noProvider.test(text)) {
    return settingsAnswer(
      tr("还没有可用的 AI 模型"),
      tr("请到「{settings}」添加一个 Provider（或启用离线演示模式），保存后即可对话。", { settings: label }),
    );
  }
  if (status === 401 || PATTERNS.auth.test(text)) {
    return settingsAnswer(
      tr("API Key 无效或已过期"),
      tr("请到「{settings}」检查该 Provider 的 API Key 是否填写正确、是否需要重新生成。", { settings: label }),
    );
  }
  if (status === 403 || PATTERNS.forbidden.test(text)) {
    return settingsAnswer(
      tr("该 API Key 没有访问权限（403）"),
      tr("当前 Key 无权使用所选模型，请在「{settings}」更换 Key 或模型后重试。", { settings: label }),
    );
  }
  if (status === 404 || PATTERNS.notFound.test(text)) {
    return settingsAnswer(
      tr("接口或模型不存在（404）"),
      tr("请检查「{settings}」里的 Base URL（官方地址为 https://api.deepseek.com）与模型名；也可以先拉取账户可用的模型列表。", { settings: label }),
    );
  }
  if (status === 429 || PATTERNS.rate.test(text)) {
    return settingsAnswer(
      tr("请求过于频繁或配额不足（429）"),
      tr("已触发服务商限流或额度限制：请稍后重试，或到「{settings}」更换模型 / Key。", { settings: label }),
    );
  }
  if (PATTERNS.context.test(text)) {
    return plainAnswer(
      tr("请求超出模型上下文长度"),
      tr("请打开上下文抽屉调低「上下文预算」、关掉暂时用不到的分节后重试。"),
    );
  }
  if (PATTERNS.timeout.test(text)) {
    return settingsAnswer(
      tr("请求超时"),
      tr("网络或代理不稳定，请稍后重试；若持续超时，请检查「{settings}」的 Base URL 是否可访问。", { settings: label }),
    );
  }
  if (PATTERNS.connect.test(text)) {
    return settingsAnswer(
      tr("无法连接到模型服务"),
      tr("请检查网络 / 代理与「{settings}」的 Base URL（官方地址为 https://api.deepseek.com）及 API Key 是否有效。", { settings: label }),
    );
  }
  if (typeof status === "number" && status >= 500) {
    return plainAnswer(
      tr("模型服务暂时不可用（{status}）", { status }),
      tr("服务商可能正在维护，请稍后重试；若持续失败请检查 Provider 配置。"),
    );
  }
  if (!text) {
    return settingsAnswer(
      tr("AI 请求失败"),
      tr("请稍后重试；若持续失败，请到「{settings}」检查 Provider、API Key 与模型名。", { settings: label }),
    );
  }
  if (CHINESE_CHAR.test(text)) {
    return settingsAnswer(
      text,
      tr("可稍后重试；若持续失败，请到「{settings}」检查 Provider、API Key 与模型名。", { settings: label }),
    );
  }
  return settingsAnswer(
    tr("模型服务返回错误"),
    tr("请稍后重试；若持续失败，请到「{settings}」检查 Provider、API Key、Base URL 与模型名。", { settings: label }),
  );
}
