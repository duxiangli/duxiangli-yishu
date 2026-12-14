"use client";

/**
 * 面板级 UI hooks。
 *
 * 设计取向：把「浏览器订阅」与「React 状态」彻底分开——
 *  - 订阅逻辑下沉为可独立调用的工厂（`subscribeMediaQuery` / `subscribeElementBox` / 面板盒控制器），
 *    React 侧只用 `useSyncExternalStore` 接管快照，避免首帧抖动与漏注销；
 *  - 持久化读写成 `JsonStorageChannel` 适配器：存储被禁用时优雅退化为纯内存；
 *  - 快捷键改为 `HotkeyMatcher`：键位串在构造时预编译成「修饰键集合 + 主键」，运行期只做集合比较。
 *
 * 所有 hook 首次渲染都返回默认值，真实读数发生在订阅阶段；无浏览器环境静态渲染不抛错。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isInsideComposedPath } from "./composed";
import { panelSize, type PanelSize } from "./panel-layout";
import { yanfieldPanelBounds, yanfieldPanelElement, type PanelBounds } from "./portal";

const noop = () => undefined;
const hasDom = () => typeof window !== "undefined";

/** 面板被折叠/隐藏时用来占位的零矩形；引用稳定，避免订阅回调空转。 */
const ZERO_BOX: PanelBounds = { left: 0, top: 0, width: 0, height: 0 };

function sameBounds(a: PanelBounds | null, b: PanelBounds): boolean {
  return Boolean(a) && a!.left === b.left && a!.top === b.top && a!.width === b.width && a!.height === b.height;
}

/* ================================================================== *
 * 一、订阅器工厂
 * ================================================================== */

/** 订阅媒体查询变化；非浏览器环境返回空注销函数。 */
export function subscribeMediaQuery(query: string, onChange: () => void): () => void {
  if (!hasDom() || typeof window.matchMedia !== "function") return noop;
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** 读取媒体查询当前结果（作为 `useSyncExternalStore` 的客户端快照）。 */
export function readMediaQuery(query: string): boolean {
  if (!hasDom() || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(query).matches;
}

export interface ElementBox {
  width: number;
  height: number;
}

/**
 * 订阅元素盒模型（`contentRect`：内容区，不含内边距与边框）。
 * 没有 `ResizeObserver` 时退回窗口 resize 轮询读取，老内核也能拿到尺寸。
 */
export function subscribeElementBox(element: HTMLElement, onChange: (box: ElementBox) => void): () => void {
  if (typeof ResizeObserver !== "function") {
    if (!hasDom()) return noop;
    const report = () => onChange({ width: element.clientWidth, height: element.clientHeight });
    window.addEventListener("resize", report);
    report();
    return () => window.removeEventListener("resize", report);
  }
  const observer = new ResizeObserver((records) => {
    const record = records[0];
    if (record) onChange({ width: record.contentRect.width, height: record.contentRect.height });
  });
  observer.observe(element);
  return () => observer.disconnect();
}

/**
 * 面板矩形控制器：全局只有一块面板，快照与订阅因此集中在模块级单例。
 * 首个订阅者到来时挂观察器并立即量一次；最后一个订阅者退出时全部卸载。
 */
class PanelBoxController {
  private current: PanelBounds | null = null;
  private lastMeasured: PanelBounds | null = null;
  private readonly listeners = new Set<() => void>();
  private detachObservers: (() => void) | null = null;

  snapshot(): PanelBounds | null {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.attach();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.detachObservers?.();
    };
  }

  private attach(): void {
    if (!hasDom()) return;
    const panel = yanfieldPanelElement();
    const teardown: Array<() => void> = [];
    if (panel && typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => this.measure());
      observer.observe(panel);
      teardown.push(() => observer.disconnect());
    }
    const onViewportResize = () => this.measure();
    window.addEventListener("resize", onViewportResize);
    teardown.push(() => window.removeEventListener("resize", onViewportResize));
    this.detachObservers = () => {
      for (const dispose of teardown) dispose();
      this.detachObservers = null;
    };
    this.measure();
  }

  /**
   * 面板存在但被折叠（<80×80）时沿用上次已知尺寸：
   * 绝不能回落成窗口尺寸，否则窄面板会被结构断点误判成桌面。
   */
  private measure(): void {
    if (!hasDom()) return;
    const measured = yanfieldPanelBounds();
    if (measured) this.lastMeasured = measured;
    const mounted = yanfieldPanelElement();
    const next: PanelBounds =
      measured ??
      (mounted
        ? (this.lastMeasured ?? ZERO_BOX)
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });
    if (sameBounds(this.current, next)) return;
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}

const panelBox = new PanelBoxController();

/* ================================================================== *
 * 二、持久化通道
 * ================================================================== */

/**
 * localStorage 上的一个 JSON 槽位。
 * 读：缺失或内容损坏都回落到调用方当前值；写：失败（隐私模式、配额满）静默放弃，
 * 本页状态照常更新——持久化只是增强，不该成为功能的单点故障。
 */
export class JsonStorageChannel<T> {
  constructor(private readonly slot: string) {}

  read(fallback: T): T {
    if (!hasDom()) return fallback;
    try {
      const raw = window.localStorage.getItem(this.slot);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  }

  write(value: T): void {
    if (!hasDom()) return;
    try {
      window.localStorage.setItem(this.slot, JSON.stringify(value));
    } catch {
      /* 存不下就只保留内存态 */
    }
  }
}

/* ================================================================== *
 * 三、快捷键
 * ================================================================== */

type HotkeyHandler = (event: KeyboardEvent) => void;
export type HotkeyMap = Record<string, HotkeyHandler>;

const MODIFIER_TOKENS = new Set(["mod", "shift", "alt"]);
const FORM_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const SAVE_COMBO = "mod+s";
const ESCAPE_LABELS = new Set(["esc", "escape"]);
const CHORD_PREFIXES = ["mod+", "alt+"];
const IME_PLACEHOLDER = "Process";

interface CompiledBinding {
  readonly modifiers: readonly string[];
  readonly handler: HotkeyHandler;
}

/** 拆 `"mod+shift+k"` → 修饰键集合 + 主键；无法识别的片段直接忽略。 */
function compileCombo(combo: string): { key: string; modifiers: string[] } {
  const segments = combo.toLowerCase().split("+").filter(Boolean);
  const key = segments.length > 0 ? segments[segments.length - 1] : "";
  return { key, modifiers: segments.slice(0, -1).filter((token) => MODIFIER_TOKENS.has(token)) };
}

/** 优先 `event.code`：修饰键会改写 `event.key`（Shift+1 → "!"、⌥J → "∆"），code 不会。 */
function primaryKeyOf(event: KeyboardEvent): string {
  const code = event.code ?? "";
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  return (event.key ?? "").toLowerCase();
}

function pressedModifiers(event: KeyboardEvent): string[] {
  const tokens: string[] = [];
  if (event.metaKey || event.ctrlKey) tokens.push("mod");
  if (event.shiftKey) tokens.push("shift");
  if (event.altKey) tokens.push("alt");
  return tokens;
}

function sameModifiers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((token) => b.includes(token));
}

/**
 * 焦点在输入控件里时只放行保存；正文可编辑区放行带 mod / alt 的组合与 Esc，
 * 其余裸键让位给输入法（中文输入时按字母不该触发翻章一类动作）。
 */
function focusBlocksHotkey(combo: string, target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (FORM_TAGS.has(target.tagName)) return combo !== SAVE_COMBO;
  if (!target.isContentEditable) return false;
  if (ESCAPE_LABELS.has(combo)) return false;
  return !CHORD_PREFIXES.some((prefix) => combo.startsWith(prefix));
}

/**
 * 声明式快捷键表：构造时把 `{ "mod+s": fn, "esc": fn }` 编译成
 * 「主键 → 绑定列表」索引，分发时只做修饰键集合比较。
 * 组合未命中时回退到同主键的无修饰绑定（与历史行为保持一致）。
 */
export class HotkeyMatcher {
  private readonly byKey = new Map<string, CompiledBinding[]>();
  private readonly bare = new Map<string, HotkeyHandler>();

  constructor(map: HotkeyMap) {
    for (const [combo, handler] of Object.entries(map)) {
      const { key, modifiers } = compileCombo(combo);
      if (!key) continue;
      const bucket = this.byKey.get(key) ?? [];
      bucket.push({ modifiers, handler });
      this.byKey.set(key, bucket);
      if (modifiers.length === 0) this.bare.set(key, handler);
    }
  }

  /** 命中的处理器：先按完整修饰键组合匹配，再回退到同主键裸绑定。 */
  resolve(event: KeyboardEvent): HotkeyHandler | null {
    const key = primaryKeyOf(event);
    const pressed = pressedModifiers(event);
    for (const binding of this.byKey.get(key) ?? []) {
      if (sameModifiers(binding.modifiers, pressed)) return binding.handler;
    }
    return this.bare.get(key) ?? null;
  }

  /** 处理一次按键；返回是否真的触发了业务处理器。 */
  dispatch(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing || event.key === IME_PLACEHOLDER) return false;
    const handler = this.resolve(event);
    if (!handler) return false;
    if (focusBlocksHotkey([...pressedModifiers(event), primaryKeyOf(event)].join("+"), event.target)) return false;
    handler(event);
    return true;
  }
}

/* ================================================================== *
 * 四、hooks
 * ================================================================== */

/** 可重启定时器：delay 或依赖变化、组件卸载都会清掉上一轮。 */
function useRestartableTimer(delay: number, run: () => void, deps: readonly unknown[]): void {
  useEffect(() => {
    if (!hasDom()) return;
    const timer = window.setTimeout(run, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [delay, ...deps]);
}

/** 防抖值：value 停止变化 delay 毫秒后才更新。 */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [settled, setSettled] = useState(value);
  useRestartableTimer(delay, () => setSettled(value), [value]);
  return settled;
}

/** 落盘的 useState；读写交给 `JsonStorageChannel`，坏数据不动内存态。 */
export function useLocalStorageState<T>(key: string, initial: T): [T, (value: T | ((prev: T) => T)) => void] {
  const channel = useMemo(() => new JsonStorageChannel<T>(key), [key]);
  const [state, setState] = useState<T>(initial);

  useEffect(() => {
    setState((previous) => {
      const stored = channel.read(previous);
      return Object.is(stored, previous) ? previous : stored;
    });
  }, [channel]);

  const update = useCallback(
    (value: T | ((prev: T) => T)) => {
      setState((previous) => {
        const next = typeof value === "function" ? (value as (prev: T) => T)(previous) : value;
        channel.write(next);
        return next;
      });
    },
    [channel],
  );

  return [state, update];
}

/** 媒体查询：客户端读真实匹配，静态渲染固定 false。 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => subscribeMediaQuery(query, onChange), [query]);
  const snapshot = useCallback(() => readMediaQuery(query), [query]);
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

/** 面板矩形：订阅模块级控制器；禁用时不订阅、快照恒为 null。 */
export function useYanfieldPanelBounds(enabled = true): PanelBounds | null {
  const subscribe = useCallback((onChange: () => void) => (enabled ? panelBox.subscribe(onChange) : noop), [enabled]);
  const snapshot = useCallback(() => (enabled ? panelBox.snapshot() : null), [enabled]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export interface PanelBreakpoints {
  bounds: PanelBounds | null;
  width: number;
  size: PanelSize;
  compact: boolean;
  medium: boolean;
  wide: boolean;
  isDesktop: boolean;
  isWide: boolean;
}

/** 结构断点的唯一判定入口：各页面只读这里，不各自比宽度。 */
export function usePanelBreakpoints(enabled = true): PanelBreakpoints {
  const bounds = useYanfieldPanelBounds(enabled);
  const width = bounds?.width ?? 0;
  const size = panelSize(width);
  return {
    bounds,
    width,
    size,
    compact: size === "compact",
    medium: size === "medium",
    wide: size === "wide",
    isDesktop: size !== "compact",
    isWide: size === "wide",
  };
}

/** 文档级按压订阅（Shadow DOM 感知）：命中目标元素内部即忽略。 */
function subscribeOutsidePress(getElement: () => HTMLElement | null, onOutside: () => void): () => void {
  if (!hasDom()) return noop;
  const listener = (event: MouseEvent | TouchEvent) => {
    const element = getElement();
    if (!element || isInsideComposedPath(event, [element])) return;
    onOutside();
  };
  document.addEventListener("mousedown", listener);
  document.addEventListener("touchstart", listener);
  return () => {
    document.removeEventListener("mousedown", listener);
    document.removeEventListener("touchstart", listener);
  };
}

/** 点击外部关闭。 */
export function useOnClickOutside<T extends HTMLElement>(ref: React.RefObject<T | null>, handler: () => void): void {
  useEffect(() => subscribeOutsidePress(() => ref.current, handler), [ref, handler]);
}

/** 快捷键绑定；`deps` 变化时重建匹配表。 */
export function useHotkeys(map: HotkeyMap, deps: unknown[] = []): void {
  useEffect(() => {
    if (!hasDom()) return;
    const matcher = new HotkeyMatcher(map);
    const onKeyDown = (event: KeyboardEvent) => {
      matcher.dispatch(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

const PANEL_MIN_WIDTH = 200;
const PANEL_MAX_WIDTH = 640;

interface DragSession {
  startX: number;
  startWidth: number;
  min: number;
  max: number;
  /** `left` 侧栏向右拖变宽，`right` 侧栏方向相反。 */
  direction: 1 | -1;
}

function beginDragSession(event: React.PointerEvent, session: DragSession, onWidth: (next: number) => void): void {
  event.preventDefault();
  const move = (moveEvent: PointerEvent) => {
    const travelled = (moveEvent.clientX - session.startX) * session.direction;
    onWidth(Math.min(session.max, Math.max(session.min, session.startWidth + travelled)));
  };
  const finish = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
}

/** 可拖拽分栏宽度（三级页面左/右栏）；拖动期间的 window 监听在抬手时注销。 */
export function useResizePanel(initial: number, opts: { min?: number; max?: number; side?: "left" | "right" } = {}) {
  const { min = PANEL_MIN_WIDTH, max = PANEL_MAX_WIDTH, side = "left" } = opts;
  const [width, setWidth] = useState(initial);

  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      beginDragSession(
        event,
        { startX: event.clientX, startWidth: width, min, max, direction: side === "left" ? 1 : -1 },
        setWidth,
      );
    },
    [width, min, max, side],
  );

  return { width, setWidth, onPointerDown };
}

/** 元素尺寸监听（内容区）；元素未挂载时不订阅。 */
export function useElementSize<T extends HTMLElement>(): [
  React.RefObject<T | null>,
  { width: number; height: number },
] {
  const ref = useRef<T | null>(null);
  const [box, setBox] = useState<ElementBox>({ width: 0, height: 0 });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return subscribeElementBox(element, setBox);
  }, []);

  return [ref, box];
}
