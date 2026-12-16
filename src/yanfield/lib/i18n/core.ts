/**
 * 写作台多语言内核：不依赖 React，服务端、路由与构建脚本均可直接导入。
 *
 * 当前界面语言由外部的语言桥提供；本模块负责同步读取、订阅通知与同步翻译。
 * 词典键即调用处书写的中文原文，英文缺失时回退显示中文原文而不是裸键。
 * React 组件请使用 `./index` 的 `useLocale` / `useT` / `useLocalized`。
 */
import { en } from "./en";

export type YanfieldLocale = "zh" | "en";
export type TranslateParams = Record<string, string | number | null | undefined>;
export type Translate = (key: string, params?: TranslateParams) => string;

/** 一条词典译文：普通文本，或依赖 count 的单复数形式。 */
export type TranslateValue = string | { one: string; other: string };

/** 语言来源桥：由外层宿主实现当前语言与变更订阅。 */
export type LocaleBridge = {
  /** 当前宿主语言，已归一为写作台支持的语言。 */
  getLocale: () => YanfieldLocale;
  /** 订阅语言变化（词典修订也走同一通知）。 */
  subscribe: (listener: () => void) => () => void;
}

interface CompositeRule {
  pattern: RegExp;
  format: (locale: YanfieldLocale, groups: RegExpExecArray) => string;
}

/** 服务端文案常由片段拼接：先尝试这几条固定句型，再决定是否回退原文。 */
const COMPOSITE_RULES: readonly CompositeRule[] = [
  {
    pattern: /^(.+)不能为空$/,
    format: (locale, groups) => `${renderTranslation(locale, groups[1])} is required`,
  },
  {
    pattern: /^字段\s+(\S+)\s+(.+)$/,
    format: (locale, groups) => `Field ${groups[1]} ${renderTranslation(locale, groups[2])}`,
  },
];

let activeBridge: LocaleBridge | null = null;
const subscribers = new Set<() => void>();

function broadcast(): void {
  for (const notify of Array.from(subscribers)) {
    try {
      notify();
    } catch {
      /* 单个订阅者抛错不影响其余监听器与调用方 */
    }
  }
}

/** 把任意语言标识归一到写作台支持的中英两种语言。 */
export function normalizeLocale(
  id: string | undefined,
): YanfieldLocale {
  return typeof id === "string" && id.toLowerCase().startsWith("en") ? "en" : "zh";
}

/**
 * 接入外部语言桥。
 * @returns 卸载函数：仅在桥未被替换时断开并通知订阅者。
 */
export function installLocaleBridge(
  next: LocaleBridge,
): () => void {
  activeBridge = next;
  broadcast();
  return () => {
    if (activeBridge !== next) return;
    activeBridge = null;
    broadcast();
  };
}

/** 读取当前生效语言；React 之外的同步上下文安全。 */
export const getYanfieldLocale = (): YanfieldLocale => {
  return activeBridge === null ? "zh" : activeBridge.getLocale() ?? "zh";
};

/** 订阅语言变化；同时挂接当前存在的语言桥。 */
export function subscribeLocale(
  listener: () => void,
): () => void {
  subscribers.add(listener);
  const detachBridge = activeBridge === null ? undefined : activeBridge.subscribe(listener);
  return () => {
    subscribers.delete(listener);
    if (detachBridge !== undefined) detachBridge();
  };
}

function applyParams(template: string, params?: TranslateParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? whole : String(value);
  });
}

function renderComposite(locale: YanfieldLocale, key: string): string | null {
  if (locale !== "en") return null;
  for (const rule of COMPOSITE_RULES) {
    const groups = rule.pattern.exec(key);
    if (groups !== null) return rule.format(locale, groups);
  }
  return null;
}

function resolveTemplate(locale: YanfieldLocale, key: string, params?: TranslateParams): string {
  if (locale !== "en") return key;
  const own = Object.prototype.hasOwnProperty.call(en, key) ? en[key] : undefined;
  if (typeof own === "string") return own;
  if (own !== undefined && own !== null) {
    const quantity = params?.count ?? params?.n;
    return quantity === 1 ? own.one : own.other;
  }
  return renderComposite(locale, key) ?? key;
}

function renderTranslation(locale: YanfieldLocale, key: string, params?: TranslateParams): string {
  return applyParams(resolveTemplate(locale, key, params), params);
}

/** 用当前生效语言翻译。 */
export function t(
  key: string,
  params?: TranslateParams,
): string {
  return renderTranslation(getYanfieldLocale(), key, params);
}

/** 指定语言翻译（测试、邮件等明确语言场景）。 */
export function translateFor(
  locale: YanfieldLocale,
  key: string,
  params?: TranslateParams,
): string {
  return renderTranslation(locale, key, params);
}

/** 英文词典是否收录该中文源串。 */
export const hasTranslation = (key: string): boolean => {
  return Object.prototype.hasOwnProperty.call(en, key);
};

/** 从 { zh, en } 一对文案中按当前语言取值（数据表与预设用）。 */
export function localized(
  pair: { zh: string; en: string },
): string {
  return getYanfieldLocale() === "en" ? pair.en : pair.zh;
}
