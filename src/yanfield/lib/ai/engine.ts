/**
 * AI 引擎对外门面（服务端）。
 *
 * 具体实现按职责拆到同目录的子模块：
 * - `./engine-core`：模型解析、上下文合并、用量结算、事件构造与错误归类；
 * - `./engine-streams`：对话 / 资料助手 / 定点任务 / 档案抽取四个流式编排器。
 *
 * 事件协议见 lib/types.ts 的 AiStreamEvent。
 */
export {
  mergeContextConfig,
  resolveTarget,
  type ResolvedTarget,
} from "./engine-core";

export {
  runArchiveExtract,
  runChatStream,
  runCodexStream,
  runTaskStream,
  type ArchiveExtractParams,
  type ChatRunParams,
  type CodexRunParams,
  type TaskRunParams,
} from "./engine-streams";
