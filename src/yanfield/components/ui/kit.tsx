"use client";

/**
 * 易书 UI Kit · 统一门面。
 * 设计约束：只用设计 token 类名（bg-paper / bg-surface / text-ink / border-line / text-accent ...），
 * 不写死颜色；圆角 rounded-md(10px) / rounded-lg(14px)；动效 150–250ms。
 * 实现按职责拆分：controls（操作与表单）、display（展示与 Markdown）、
 * overlays（弹窗/抽屉/菜单）、toast（全局提示）。
 */
export * from "./kit-controls";
export * from "./kit-display";
export * from "./kit-overlays";
export * from "./kit-toast";
