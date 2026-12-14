/**
 * 易书 Yishu — 领域类型门面（前后端共享唯一入口）。
 *
 * 只做「聚合再导出」，不定义任何类型、不引入运行时副作用：
 * 具体形状散落在 types/ 下按依赖方向分层的子模块里，外部一律 `@/lib/types`。
 *
 * 分层（下层不得反向引用上层）：constants → novel / story / workspace → settings → ai → memory
 */
export * from "./types/constants";
export * from "./types/novel";
export * from "./types/story";
export * from "./types/workspace";
export * from "./types/settings";
export * from "./types/ai";
export * from "./types/memory";
