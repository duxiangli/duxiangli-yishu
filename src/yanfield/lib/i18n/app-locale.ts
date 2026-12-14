/**
 * App-owned locale bridge for the standalone build.
 *
 * The language lives in localStorage and is changed from
 * Settings → Appearance. Author content is never translated.
 */
import { installLocaleBridge, normalizeLocale, type YanfieldLocale } from "./core";

export const APP_LOCALE_KEY = "yanfield:locale";
const LOCALE_EVENT = "yanfield:locale-changed";

/** Stored choice wins; first run follows the browser language. */
export function getStoredAppLocale(): YanfieldLocale {
  if (typeof window === "undefined") return "zh";
  try {
    const stored = window.localStorage.getItem(APP_LOCALE_KEY);
    if (stored) return normalizeLocale(stored);
  } catch {
    /* Storage can be disabled by the browser. */
  }
  return normalizeLocale(window.navigator?.language);
}

export function setAppLocale(locale: YanfieldLocale): void {
  try {
    window.localStorage.setItem(APP_LOCALE_KEY, locale);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent(LOCALE_EVENT));
}

/** Connect the workbench i18n core to the app-owned locale. */
export function installAppLocaleBridge(): () => void {
  return installLocaleBridge({
    getLocale: getStoredAppLocale,
    subscribe: (listener) => {
      const onStorage = (event: StorageEvent) => {
        if (event.key === APP_LOCALE_KEY) listener();
      };
      window.addEventListener(LOCALE_EVENT, listener);
      window.addEventListener("storage", onStorage);
      return () => {
        window.removeEventListener(LOCALE_EVENT, listener);
        window.removeEventListener("storage", onStorage);
      };
    },
  });
}
