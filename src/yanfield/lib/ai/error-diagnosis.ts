/**
 * AI 上游报错的统一中文诊断层（纯函数，前后端共享）。
 *
 * 目标：前端所有 AI 错误展示都给出清晰、可操作的中文说明；
 * 原始英文 JSON、request id 等技术细节保留在 `raw` 里，由 UI 收进默认折叠区。
 *
 * 兼容：OpenAI Chat / Responses、Anthropic、Gemini 的错误结构，
 * 以及带 `data: {...}` 前缀的 SSE 报错与 `上游返回 <status>:` 包装文案。
 */
export interface AiErrorDiagnosis {
  /** 中文标题（主红框一行） */
  title: string;
  /** 中文说明：发生了什么 */
  detail: string;
  /** 可操作建议：用户该怎么做 */
  action: string;
  /** 原始技术详情（英文 JSON / request id），供折叠区展示 */
  raw: string;
  status?: number;
  /** 冲突参数名（如 reasoning_effort） */
  param?: string;
  /** 上游声明的合法取值 */
  allowedValues?: string[];
  requestId?: string;
}

function stripSsePrefix(raw: string): string {
  const trimmed = raw.trim();
  const dataLine = trimmed.split(/\r?\n/).map((line) => line.trim()).find((line) => line.startsWith("data:"));
  if (dataLine) return dataLine.slice(5).trim();
  return trimmed;
}

function extractJson(raw: string): Record<string, unknown> | null {
  const text = stripSsePrefix(raw);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function pickString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** 兼容各协议错误结构，抽出 message / param / code / request id。 */
function readErrorFields(raw: string): {
  message?: string;
  param?: string;
  code?: string;
  type?: string;
  requestId?: string;
} {
  const json = extractJson(raw);
  if (!json) return {};
  const errorObj = (json.error && typeof json.error === "object" ? json.error : json) as Record<string, unknown>;
  return {
    message: pickString(errorObj.message) ?? pickString(json.message),
    param: pickString(errorObj.param) ?? pickString(json.param),
    code: pickString(errorObj.code) ?? pickString(json.code),
    type: pickString(errorObj.type) ?? pickString(json.type),
    requestId:
      pickString(json.request_id) ??
      pickString(json.requestId) ??
      pickString(errorObj.request_id) ??
      pickString((json.error as Record<string, unknown> | undefined)?.request_id),
  };
}

function extractStatus(raw: string, explicit?: number): number | undefined {
  if (typeof explicit === "number" && Number.isFinite(explicit)) return explicit;
  const wrapped = raw.match(/上游返回\s*(\d{3})/);
  if (wrapped) return Number(wrapped[1]);
  const http = raw.match(/\b(4\d{2}|5\d{2})\b/);
  return http ? Number(http[1]) : undefined;
}

function extractAllowedValues(text: string): string[] | undefined {
  const match = text.match(/must be one of\s*:?\s*((?:['"`][a-z0-9_.-]+['"`]\s*,?\s*)+)/i);
  if (!match) return undefined;
  const values = [...match[1].matchAll(/['"`]([a-z0-9_.-]+)['"`]/gi)].map((m) => m[1]);
  const unique = [...new Set(values)];
  return unique.length ? unique : undefined;
}

/** 统一中文诊断入口。`raw` 可以是任意上游报错文本（含 SSE 前缀与包装文案）。 */
export function diagnoseAiError(raw: string, explicitStatus?: number): AiErrorDiagnosis {
  const text = (raw ?? "").trim();
  const fields = readErrorFields(text);
  const status = extractStatus(text, explicitStatus);
  const message = fields.message ?? text;
  const lower = message.toLowerCase();
  const allowedValues = extractAllowedValues(text);
  const param = fields.param ?? (/(reasoning_effort|reasoningEffort)/.test(text) ? "reasoning_effort" : undefined);
  const requestId = fields.requestId ?? text.match(/request[ _-]?id[:=]\s*([a-z0-9_-]+)/i)?.[1];

  const base = { raw: text, status, param, allowedValues, requestId };

  // 0) 本地前置校验失败（尚未请求上游）：绝不冠以「上游返回」，也不需要展示原始技术详情
  const looksLocal =
    !status &&
    !/上游返回|upstream|invalid_parameter_error|must be one of/i.test(text) &&
    /还没有可用的 AI 模型|未配置|未启用|不存在|没有配置模型|档位|密钥|api key|模型服务/i.test(text);
  if (looksLocal) {
    if (/协议|暂不支持该协议/.test(text)) {
      return {
        ...base,
        raw: "",
        title: "当前任务通道不支持该模型协议",
        detail: "该档位使用的是旧版定点任务通道（大纲 / 续写 / 润色等）不支持的协议，本次请求在本地就被拦下，尚未发出网络请求。",
        action: "请为这些任务改用 OpenAI 兼容接口的档位，或在写作助手中使用该档位。",
      };
    }
    if (/没有可用的 API Key|无法解密已保存凭据|未配置.*密钥/i.test(text)) {
      return {
        ...base,
        raw: "",
        title: "模型档位缺少可用密钥",
        detail: "档位已启用，但没有可用的 API Key（或当前无法解密已保存凭据），本次请求在本地就被拦下，尚未发出网络请求。",
        action: "请到「设置 → 模型服务」为该档位重新填入 API Key 并保存。",
      };
    }
    if (/还没有可用的 AI 模型|没有配置模型|未找到可用的模型档位/i.test(text)) {
      return {
        ...base,
        raw: "",
        title: "未找到可用模型档位",
        detail: "本次请求在本地前置校验阶段就被拦下，还没有向模型服务发出请求。",
        action: "请到「设置 → 模型服务」确认：① 已添加并启用模型档位；② 已填入有效 API Key；③ 「按任务分流路由」里对应任务已绑定到启用的档位与模型。",
      };
    }
    return {
      ...base,
      raw: "",
      title: "本地配置未就绪",
      detail: "本次请求在本地前置校验阶段就被拦下，还没有向模型服务发出请求。",
      action: "请到「设置 → 模型服务」检查对应档位的启用状态、密钥与「按任务分流路由」绑定。",
    };
  }

  // 1) 参数不兼容（枚举/取值非法）
  if (param || /invalid_parameter_error|must be one of|unsupported (value|parameter)/i.test(text)) {
    const paramName = param ?? "请求参数";
    const allowed = allowedValues?.length ? `合法取值为：${allowedValues.join(" / ")}。` : "";
    return {
      ...base,
      title: `参数不兼容：${paramName}`,
      detail: `上游拒绝了参数「${paramName}」的取值。${allowed}`,
      action: "到「设置 → 模型服务」把该档位的对应配置改成上游支持的值，或改用其它模型档位后重试。",
    };
  }

  // 2) 上下文超限
  if (/context length|maximum context|too many tokens|context_length_exceeded|reduce the length/i.test(text)) {
    return {
      ...base,
      title: "上下文超出模型上限",
      detail: "本次请求的正文、资料或历史消息总量超过了该模型的上下文窗口。",
      action: "缩减引用范围、关闭不必要的资料，或在「设置 → 模型服务」换用上下文更大的模型后重试。",
    };
  }

  // 3) 鉴权
  if (status === 401 || status === 403 || /invalid api key|unauthorized|forbidden|permission/i.test(lower)) {
    return {
      ...base,
      title: status === 403 ? "上游拒绝访问（权限不足）" : "API Key 无效或已过期",
      detail: status === 403 ? "该密钥没有访问此模型或接口的权限。" : "上游未能通过身份校验。",
      action: "到「设置 → 模型服务」重新填入有效的 API Key 并保存；若刚换过密钥请确认已保存成功。",
    };
  }

  // 4) 地址或模型不存在
  if (status === 404 || /model not found|no such model|does not exist|404/i.test(text)) {
    return {
      ...base,
      title: "接口地址或模型名不存在",
      detail: "上游找不到该接口路径或模型名称。",
      action: "核对「设置 → 模型服务」里的接口地址与模型名（注意大小写与前缀），或点「获取模型列表」重新选择。",
    };
  }

  // 5) 限流 / 余额
  if (status === 429 || /rate limit|too many requests|quota|insufficient (balance|credit)|余额/i.test(lower)) {
    return {
      ...base,
      title: "上游限流或额度不足",
      detail: "请求频率超限，或账户余额/额度已用尽。",
      action: "稍等几十秒后重试；若持续出现，请检查账户余额或降低并发与请求频率。",
    };
  }

  // 6) 上游波动 / 网络
  if ((status && status >= 500) || /timeout|timed out|econnrefused|network|fetch failed|502|503|504/i.test(text)) {
    return {
      ...base,
      title: "上游服务暂时不可用",
      detail: "上游返回 5xx、超时或网络中断，属于服务端波动或网络问题。",
      action: "稍后重试；若长时间不恢复，可在「设置 → 模型服务」点「测试连接」确认接口可达。",
    };
  }

  return {
    ...base,
    title: "AI 请求失败",
    detail: message ? `上游返回：${message.slice(0, 200)}` : "未获取到可解析的错误信息。",
    action: "展开下方「查看原始技术详情」核对上游原始返回；如反复出现，请复制调试信息反馈。",
  };
}
