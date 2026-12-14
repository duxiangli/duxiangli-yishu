"use client"

/**
 * 浮层出入场编排。
 *
 * 关闭时不能立刻摘节点：要等自身 CSS 过渡跑完，否则动画被腰斩；同时把焦点还给
 * 打开之前的那颗焦点元素，键盘操作才不会被丢回页面顶部。
 *
 * 实现由三块组成：
 *  - 显式有限状态机 `MotionPhase`（closed → entering → open → exiting → closed），
 *    用 reducer 表达合法迁移，渲染只读状态、不靠布尔位拼凑；
 *  - `MotionRunHandle`：一次出入场运行的全部动画等待与取消入口，卸载即整体停止；
 *  - `FocusReturnGuard`：只负责「记下该把焦点还给谁」与「此刻该不该还」。
 */
import { useLayoutEffect, useReducer, useRef, type RefObject } from "react"

export type MotionPhase = "closed" | "entering" | "open" | "exiting"

type MotionEvent = "opened" | "entered" | "closed" | "exited"

const PHASE_ATTR = "data-yf-motion-state"

/** 合法迁移之外的请求一律视为噪声，返回原状态（reducer 幂等）。 */
function nextPhase(phase: MotionPhase, event: MotionEvent): MotionPhase {
  switch (event) {
    case "opened":
      return phase === "entering" || phase === "open" ? phase : "entering"
    case "entered":
      return phase === "entering" ? "open" : phase
    case "closed":
      return phase === "closed" || phase === "exiting" ? phase : "exiting"
    case "exited":
      return phase === "exiting" ? "closed" : phase
  }
}

const initialPhase = (open: boolean): MotionPhase => (open ? "entering" : "closed")

/* ------------------------------------------------------------------ *
 * 运行时取消句柄
 * ------------------------------------------------------------------ */

/**
 * 一次出入场运行的取消句柄：动画等待与补帧都登记进来，
 * 卸载或下一次开关只需 `stop()` 一次，不留悬挂回调。
 */
class MotionRunHandle {
  private stopped = false
  private readonly disposers: Array<() => void> = []

  get alive(): boolean {
    return !this.stopped
  }

  track(dispose: () => void): void {
    if (this.stopped) {
      dispose()
      return
    }
    this.disposers.push(dispose)
  }

  /** 等全部动画跑完；返回 false 表示期间已被取消。 */
  async settle(animations: readonly Animation[]): Promise<boolean> {
    if (this.stopped) return false
    await Promise.allSettled(animations.map((animation) => animation.finished))
    return this.alive
  }

  /** 兼容旧内核：没有 rAF 时用定时器补一帧。 */
  frame(run: () => void): void {
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(run)
      this.track(() => cancelAnimationFrame(id))
      return
    }
    const id = setTimeout(run, 16)
    this.track(() => clearTimeout(id))
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const dispose of this.disposers.splice(0)) dispose()
  }
}

/* ------------------------------------------------------------------ *
 * 焦点归还
 * ------------------------------------------------------------------ */

interface FocusableElement extends HTMLElement {
  closest(selector: string): Element | null
}

/** 穿透 Shadow DOM 取真正持有焦点的元素。 */
function deepActiveElement(): FocusableElement | null {
  let element: Element | null = document.activeElement
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
  return element instanceof HTMLElement ? (element as FocusableElement) : null
}

/**
 * 只记住「打开前焦点在浮层之外」的那颗元素；关闭时还焦点的前提是：
 * 浮层已 inert、原目标仍在文档里、且它本身没被别的 inert 容器收走，
 * 同时焦点确实落在浮层内（或已丢失 / 落到 body）。
 */
class FocusReturnGuard {
  private target: FocusableElement | null = null

  capture(surface: HTMLElement | null): void {
    const active = deepActiveElement()
    if (!active) return
    if (surface?.contains(active)) return
    this.target = active
  }

  restore(surface: HTMLElement | null): void {
    const target = this.target
    this.target = null
    if (!this.shouldReturn(surface, target, deepActiveElement())) return
    target?.focus({ preventScroll: true })
  }

  private shouldReturn(
    surface: HTMLElement | null,
    target: FocusableElement | null,
    active: FocusableElement | null,
  ): boolean {
    if (!surface?.inert || !target?.isConnected || target.closest("[inert]")) return false
    return Boolean(surface.contains(active) || !active || active === document.body)
  }
}

/* ------------------------------------------------------------------ *
 * Hook
 * ------------------------------------------------------------------ */

export function useOverlayMotion(open: boolean, ref: RefObject<HTMLElement | null>) {
  const [phase, dispatch] = useReducer(nextPhase, open, initialPhase)
  const guardRef = useRef<FocusReturnGuard | null>(null)
  const guard = guardRef.current ?? (guardRef.current = new FocusReturnGuard())

  useLayoutEffect(() => {
    const surface = ref.current
    const run = new MotionRunHandle()

    if (open) {
      guard.capture(surface)
      dispatch("opened")
      const entering = surface?.getAnimations?.() ?? []
      if (entering.length === 0) {
        dispatch("entered")
      } else {
        void run.settle(entering).then((alive) => {
          if (alive) dispatch("entered")
        })
      }
      return () => run.stop()
    }

    guard.restore(surface)
    dispatch("closed")
    const exiting = surface?.getAnimations?.() ?? []
    if (exiting.length === 0) {
      dispatch("exited")
    } else {
      void run.settle(exiting).then((alive) => {
        if (alive) dispatch("exited")
      })
    }
    return () => run.stop()
  }, [open, ref, guard])

  const leaving = phase === "exiting" || phase === "closed"
  return {
    present: phase !== "closed",
    inert: !open,
    [PHASE_ATTR]: leaving ? "closed" : "open",
  } as const
}
