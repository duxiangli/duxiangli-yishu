/**
 * Provider 适配层错误类型（浏览器安全：零 Node 依赖）。
 *
 * 独立成文件的原因：`lib/ai/provider.ts` 是服务端专用模块（要引入 DNS 解析级 SSRF 护栏），
 * 而设置页的余额组件只需要这个错误类。拆开后浏览器 bundle 不再拉进整个 provider.ts。
 */
export class ProviderError extends Error {
  status: number;
  code?: string;
  childCode?: string;
  constructor(message: string, status = 500, details?: { code?: string; childCode?: string }) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.code = details?.code;
    this.childCode = details?.childCode;
  }
}
