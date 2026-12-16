import { useEffect, useState } from "react";

const STORAGE_KEY = "yanfield:dsh-path";
const FALLBACK_PATH = "/library";
const SEGMENTS = { editor: /^\/editor\/([^/]+)/, novel: /^\/novel\/([^/]+)/ };

type NavMode = "push" | "replace";
const subscribers = new Set<() => void>();

const restorePath = (): string => {
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved && saved.startsWith("/")) return saved;
  } catch {
    /* 隐私模式或禁用存储时退回书架 */
  }
  return FALLBACK_PATH;
};

let locationPath = restorePath();
const backStack: string[] = [locationPath];

const persistAndNotify = (): void => {
  try { sessionStorage.setItem(STORAGE_KEY, locationPath); } catch { /* 存储不可写时只保留内存路由 */ }
  subscribers.forEach((handler) => handler());
};

const splitLocation = (target: string): { pathname: string; query: string } => {
  const cut = target.indexOf("?");
  if (cut === -1) return { pathname: target || "/", query: "" };
  return { pathname: target.slice(0, cut) || "/", query: target.slice(cut + 1) };
};

const popStack = (): boolean => {
  if (backStack.length <= 1) return false;
  backStack.pop();
  locationPath = backStack[backStack.length - 1] || FALLBACK_PATH;
  persistAndNotify();
  return true;
};

export const getPath = (): string => locationPath;

export const navigate = (url: string, mode: NavMode = "push"): void => {
  const next = url.startsWith("/") ? url : `/${url}`;
  if (next === locationPath && mode === "push") return;
  locationPath = next;
  if (mode === "replace") backStack[backStack.length - 1] = next;
  else backStack.push(next);
  persistAndNotify();
};

const useLocationValue = (): string => {
  const [, forceRender] = useState(0);
  useEffect(() => {
    const listener = () => forceRender((value) => value + 1);
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
  }, []);
  return locationPath;
};

export const usePathname = (): string => splitLocation(useLocationValue()).pathname;

export const useSearchParams = (): URLSearchParams => new URLSearchParams(splitLocation(useLocationValue()).query);

export const useParams = <T extends Record<string, string> = Record<string, string>>(): T => {
  const path = usePathname();
  const matched = SEGMENTS.editor.exec(path) ?? SEGMENTS.novel.exec(path);
  const decoded = matched ? decodeURIComponent(matched[1]) : "";
  return (decoded ? { novelId: decoded, id: decoded } : {}) as T;
};

export const useRouter = () => ({
  push: (url: string) => navigate(url, "push"),
  replace: (url: string) => navigate(url, "replace"),
  back: () => { popStack(); },
  refresh: () => persistAndNotify(),
  prefetch: () => undefined,
});

export const redirect = (url: string): void => navigate(url, "replace");

/** 应用内路由是否还有可回退的历史记录。 */
export const canGoBack = (): boolean => backStack.length > 1;

/** 模块级后退；已经在栈底时返回 false。 */
export const goBack = (): boolean => popStack();
