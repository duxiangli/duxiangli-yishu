/**
 * 易书 Yishu — 服务端数据访问层统一出口（node:sqlite，同步 API）。
 *
 * 只有 Route Handler 与领域服务该 import 这里；客户端与 UI 组件绝不引用
 * （`check-arch.mjs` 会把 `lib/db` 判定为浏览器不可达模块）。
 *
 * 组织方式：按「领域 → 子模块」自底向上排——
 *   manuscript（书稿主干） / codex（设定库） / ai（模型与对话） / workspace（整库级操作）
 * 整份再导出；metrics 与 shared 属于内部计量与紧凑助手，只放行明确的公开项，
 * 避免 `s`/`n`/`b` 这类单字母助手污染服务端公共 API。
 */
export type { KeptIdentity } from "./repo/shared";

/* 整份再导出的领域模块（顺序即依赖顺序，便于阅读调用链） */
export * from "./repo/manuscript";
export * from "./repo/codex";
export * from "./repo/ai";
export * from "./repo/workspace";

/* 计量：只放行写入入口，日区间与令牌桶属于内部实现 */
export { recordAiTokens, recordWordDelta } from "./repo/metrics";
