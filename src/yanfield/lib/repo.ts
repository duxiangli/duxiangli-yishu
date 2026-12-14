/**
 * 易书 Yishu — 服务端数据访问层统一出口（基于 node:sqlite，同步 API）
 * 所有 Route Handler 通过本文件读写数据库；客户端不要 import 本文件。
 */
export type { KeptIdentity } from "./repo/shared";
export { recordWordDelta, recordAiTokens } from "./repo/metrics";
export * from "./repo/manuscript";
export * from "./repo/codex";
export * from "./repo/ai";
export * from "./repo/workspace";
