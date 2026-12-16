"use client";

/**
 * React 绑定层：把多语言内核接到组件生命周期上。
 * 应用入口安装一次语言桥；组件用下方三个 Hook 订阅切换与取值。
 * 服务端代码请直接导入 `@/lib/i18n/core`，不要带入 React 运行时。
 */
import * as React from "react";
import * as core from "./core";

export * from "./core";

/** 订阅当前语言，语言变化时触发重渲染。 */
export const useLocale = (): core.YanfieldLocale =>
  React.useSyncExternalStore(core.subscribeLocale, core.getYanfieldLocale, core.getYanfieldLocale);

/** 返回随语言切换自动更新的翻译函数。 */
export const useT = (): core.Translate => {
  const locale = useLocale();
  return React.useCallback(
    (key: string, params?: core.TranslateParams) => core.translateFor(locale, key, params),
    [locale],
  );
};

/** 从一对中英文文案中按当前语言选取。 */
export const useLocalized = (pair: { zh: string; en: string }): string =>
  useLocale() === "en" ? pair.en : pair.zh;
