"use client";

import * as React from "react";
import { t } from "@/lib/i18n/core";

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor }).SpeechRecognition
    ?? (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionCtor }).webkitSpeechRecognition
    ?? null;
}

const STOP_SETTLE_TIMEOUT_MS = 3000;

export function useSpeechRecognition(lang: string) {
  const [supported] = React.useState(() => Boolean(recognitionCtor()))
  const [listening, setListening] = React.useState(false)
  const [transcript, setTranscript] = React.useState("")
  const [transcriptInstance, setTranscriptInstance] = React.useState(0)
  const [stopping, setStopping] = React.useState(false)
  const [error, setError] = React.useState("")
  const recognition = React.useRef<SpeechRecognitionLike | null>(null)
  const instanceSeq = React.useRef(0)
  const activeInstance = React.useRef(0)
  const stoppingInstance = React.useRef(0)
  const stopTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearStopTimer = React.useCallback(() => {
    if (stopTimer.current !== null) {
      clearTimeout(stopTimer.current)
      stopTimer.current = null
    }
  }, [])

  const detach = React.useCallback((instance: SpeechRecognitionLike | null) => {
    if (!instance) return
    instance.onresult = null
    instance.onerror = null
    instance.onend = null
  }, [])

  /** 强制取消：切换/取消/关闭/手动输入/重新开始时立即失效旧实例并 abort，不再接收任何回调。 */
  const cancel = React.useCallback(() => {
    const current = recognition.current
    recognition.current = null
    activeInstance.current = 0
    stoppingInstance.current = 0
    clearStopTimer()
    detach(current)
    if (current) {
      try { current.abort() } catch { /* 旧实例已解绑，中止异常不影响新会话 */ }
    }
    setListening(false)
    setStopping(false)
  }, [clearStopTimer, detach])

  /** 正常停止：保留当前实例回调等待最终转写与 onend，结束后再清理；重复停止忽略，超时兜底避免永久等待。 */
  const stop = React.useCallback(() => {
    const current = recognition.current
    const id = activeInstance.current
    if (!current || id === 0) { setListening(false); return }
    if (stoppingInstance.current === id) return
    stoppingInstance.current = id
    setListening(false)
    setStopping(true)
    clearStopTimer()
    const finalize = () => {
      if (recognition.current !== current || activeInstance.current !== id) return
      recognition.current = null
      activeInstance.current = 0
      stoppingInstance.current = 0
      clearStopTimer()
      detach(current)
      setListening(false)
      setStopping(false)
    }
    stopTimer.current = setTimeout(() => {
      stopTimer.current = null
      if (recognition.current !== current || activeInstance.current !== id) return
      finalize()
      try { current.abort() } catch { /* 兜底清理忽略中止异常 */ }
    }, STOP_SETTLE_TIMEOUT_MS)
    try {
      current.stop()
    } catch {
      finalize()
    }
  }, [clearStopTimer, detach])

  const start = React.useCallback((): number => {
    const Ctor = recognitionCtor()
    if (!Ctor) { setError(t("当前浏览器不支持口述识别")); return 0 }
    const previous = recognition.current
    recognition.current = null
    activeInstance.current = 0
    stoppingInstance.current = 0
    setStopping(false)
    clearStopTimer()
    detach(previous)
    if (previous) {
      try { previous.abort() } catch { /* 旧实例已解绑，中止异常不影响新会话 */ }
    }
    const id = (instanceSeq.current += 1)
    const next = new Ctor()
    next.lang = lang
    next.continuous = false
    next.interimResults = true
    const isCurrent = () => recognition.current === next && activeInstance.current === id
    const finish = () => {
      if (!isCurrent()) return
      recognition.current = null
      activeInstance.current = 0
      stoppingInstance.current = 0
      clearStopTimer()
      detach(next)
      setListening(false)
      setStopping(false)
    }
    next.onresult = (event) => {
      if (!isCurrent()) return
      let text = ""
      let finalResult = false
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index]
        if (result?.isFinal) finalResult = true
        text += result?.[0]?.transcript ?? ""
      }
      // 停止后收到最终结果：结束等待状态，保存能力随草稿写入恢复；实例在 onend/超时后再清理。
      if (finalResult && stoppingInstance.current === id) {
        stoppingInstance.current = 0
        setStopping(false)
      }
      setTranscriptInstance(id)
      setTranscript(text)
    }
    next.onerror = (event) => {
      if (!isCurrent()) return
      finish()
      setError(event.error === "not-allowed" ? t("口述权限未开启") : t("口述识别失败，请重试"))
    }
    next.onend = () => {
      if (!isCurrent()) return
      finish()
    }
    recognition.current = next
    activeInstance.current = id
    setError("")
    setTranscriptInstance(0)
    setTranscript("")
    try {
      next.start()
      setListening(true)
    } catch {
      if (isCurrent()) {
        recognition.current = null
        activeInstance.current = 0
        stoppingInstance.current = 0
        clearStopTimer()
        detach(next)
        setError(t("无法启动口述识别"))
        setListening(false)
        setStopping(false)
        return 0
      }
    }
    return id
  }, [lang, clearStopTimer, detach])

  React.useEffect(() => () => {
    const current = recognition.current
    recognition.current = null
    activeInstance.current = 0
    stoppingInstance.current = 0
    clearStopTimer()
    detach(current)
    try { current?.abort() } catch { /* ignore */ }
  }, [clearStopTimer, detach])

  const reset = React.useCallback(() => { setTranscriptInstance(0); setTranscript("") }, [])
  const isStopping = React.useCallback(() => stoppingInstance.current !== 0, [])
  return { supported, listening, stopping, transcript, transcriptInstance, error, start, stop, cancel, reset, isStopping }
}
