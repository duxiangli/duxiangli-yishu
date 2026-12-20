"use client";

import { useReducer, useRef, useState, useCallback, useEffect } from "react";
import { useToast } from "@/components/ui/kit";
import { mergeSettings, mergePatches } from "./settings-utils";
import { apiGet, apiPatch, notifyDataChanged, DATA_CHANGED_EVENT } from "@/lib/client/api";
import type { AppSettings } from "@/lib/types";
import { t } from "@/lib/i18n/core";

export type SettingsEditor = {
  lastSavedAt: number | null;
  saveError: string | null;
  saving: boolean;
  dirty: boolean;
  saveForBackup: () => Promise<void>;
  saveNow: () => Promise<void>;
  update: (delta: Partial<AppSettings>) => Promise<boolean>;
  settings: AppSettings | undefined;
};

export interface SettingsEditorOptions {
  /** 设置弹窗打开时为 true：每次打开都拉取最新有效设置。 */
  active?: boolean;
}

type Snapshot = {
  savedAt: number | null;
  error: string | null;
  saving: boolean;
  dirty: boolean;
};

type SnapshotAction =
  | { type: "dirty" }
  | { type: "start" }
  | { type: "failed"; error: string }
  | { type: "saved"; savedAt: number; dirty: boolean }
  | { type: "rest" };

const SETTLE_DELAY_MS = 600;
const EMPTY_SNAPSHOT: Snapshot = { savedAt: null, error: null, saving: false, dirty: false };

function snapshotReducer(state: Snapshot, action: SnapshotAction): Snapshot {
  switch (action.type) {
    case "dirty":
      return { ...state, dirty: true };
    case "start":
      return { ...state, saving: true, error: null };
    case "failed":
      return { ...state, error: action.error, dirty: true };
    case "saved":
      return { savedAt: action.savedAt, error: null, saving: true, dirty: action.dirty };
    default:
      return { ...state, saving: false };
  }
}

type SaveWaiter = (ok: boolean) => void;

/** 与 React 生命周期分离的保存队列：合并增补、节流、串行发送，卸载后仍排空已排队批次。 */
class SaveQueue {
  private buffer: Partial<AppSettings> = {};
  private bufferWaiters: SaveWaiter[] = [];
  private inflight: Partial<AppSettings> | null = null;
  private ticker: ReturnType<typeof setTimeout> | null = null;
  private current: Promise<boolean> | null = null;
  private live = true;
  private leaveBatchPending = false;
  lastErrorMessage: string | null = null;

  constructor(
    private readonly emit: (action: SnapshotAction) => void,
    private readonly onSaved: (data: AppSettings, batch: Partial<AppSettings>, rest: Partial<AppSettings>) => void,
    private readonly onError: (message: string) => void,
    private readonly onBatchStart: () => void = () => {},
    private readonly onDrained: (ok: boolean) => void = () => {},
  ) {}

  start() {
    this.live = true;
  }

  stop() {
    // UI 生命周期与队列排空分离：卸载后停止 React 回写与提示，但已排队批次仍按序发送完。
    // 卸载时仅有缓冲的离开批次同样只标记该批 keepalive，后续重试/普通保存不会继承。
    this.live = false;
    if (this.ticker !== null) {
      clearTimeout(this.ticker);
      this.ticker = null;
    }
    if (this.pending) {
      this.leaveBatchPending = true;
      void this.run().catch(() => false);
    }
  }

  get pending(): boolean {
    return Object.keys(this.buffer).length > 0;
  }

  get hasPending(): boolean {
    return this.pending || this.inflight !== null;
  }

  /** 尚未被服务端确认的本地改动（在途批次 + 缓冲），用于合并外部刷新。 */
  pendingPatch(): Partial<AppSettings> {
    if (!this.inflight) return mergePatches({}, this.buffer);
    return mergePatches(this.inflight, this.buffer);
  }

  push(patch: Partial<AppSettings>): Promise<boolean> {
    this.buffer = mergePatches(this.buffer, patch);
    const result = new Promise<boolean>((resolve) => { this.bufferWaiters.push(resolve); });
    this.emit({ type: "dirty" });
    if (this.ticker !== null) clearTimeout(this.ticker);
    this.ticker = setTimeout(() => {
      this.ticker = null;
      void this.run().catch(() => false);
    }, SETTLE_DELAY_MS);
    return result;
  }

  /** 页面离开：尽力把缓冲以 keepalive 发出；不新建并行请求、不更新 UI，真实强制退出仍为 best effort。 */
  flushOnLeave(): boolean {
    if (!this.pending) return false;
    // 只标记当前待发的离开批次；该批发送后立即复位，后续普通保存仍为 keepalive=false。
    this.leaveBatchPending = true;
    if (this.ticker !== null) {
      clearTimeout(this.ticker);
      this.ticker = null;
    }
    void this.run().catch(() => false);
    return true;
  }

  async run(): Promise<boolean> {
    if (this.ticker !== null) {
      clearTimeout(this.ticker);
      this.ticker = null;
    }
    if (this.current !== null) return this.current;
    if (!this.pending) return true;

    if (this.live) this.emit({ type: "start" });
    const task = (async (): Promise<boolean> => {
      while (this.pending) {
        const batch = this.buffer;
        const batchWaiters = this.bufferWaiters;
        this.buffer = {};
        this.bufferWaiters = [];
        this.inflight = batch;
        const useKeepalive = this.leaveBatchPending;
        this.leaveBatchPending = false;
        let response: AppSettings;
        try {
          this.onBatchStart();
          response = await apiPatch<AppSettings>("/api/settings", batch, useKeepalive ? { keepalive: true } : undefined);
        } catch (cause) {
          this.inflight = null;
          // 离开标记只属于本次尝试；失败后恢复的批次将在页面恢复时作为普通保存重试，不得继承 keepalive。
          this.leaveBatchPending = false;
          // 失败时保留原批次与期间新追加的改动（后者覆盖前者），等待者保留到后续重试成功。
          this.buffer = mergePatches(batch, this.buffer);
          this.bufferWaiters = [...batchWaiters, ...this.bufferWaiters];
          const message = cause instanceof Error ? t(cause.message) : t("保存设置失败");
          this.lastErrorMessage = message;
          if (this.live) {
            this.emit({ type: "failed", error: message });
            this.onError(message);
          }
          return false;
        }
        this.inflight = null;
        this.lastErrorMessage = null;
        const rest = this.buffer;
        if (this.live) this.onSaved(response, batch, rest);
        for (const resolve of batchWaiters) resolve(true);
        // 无论是否卸载，都继续串行发送在途期间追加的批次，直到排空或失败。
      }
      return true;
    })();

    this.current = task;
    let ok = false;
    try {
      ok = await task;
      return ok;
    } finally {
      this.current = null;
      // 本轮运行结束（排空或失败）后离开标记不得残留到之后的普通保存。
      this.leaveBatchPending = false;
      if (this.live) this.emit({ type: "rest" });
      this.onDrained(ok);
    }
  }
}

function pickPatch(batch: Partial<AppSettings>, response: AppSettings): Partial<AppSettings> {
  const owned: Record<string, unknown> = {};
  for (const key of Object.keys(batch)) owned[key] = (response as unknown as Record<string, unknown>)[key];
  return owned as Partial<AppSettings>;
}

export function useSettingsEditor(seed: AppSettings | undefined, publish: (next: AppSettings) => void, options?: SettingsEditorOptions): SettingsEditor {
  const [local, setLocal] = useState<AppSettings | undefined>(seed);
  const localRef = useRef<AppSettings | undefined>(seed);
  const [snapshot, dispatch] = useReducer(snapshotReducer, EMPTY_SNAPSHOT);
  const { toast } = useToast();
  const latest = useRef({ publish, toast });
  latest.current.publish = publish;
  latest.current.toast = toast;
  const mountedRef = useRef(true);
  const refreshTicket = useRef(0);
  const mutationSeq = useRef(0);
  const selfBroadcastRef = useRef(false);
  const refreshInFlightRef = useRef(0);
  const refreshStartSeq = useRef(0);
  const refreshCompleteSeq = useRef(0);
  const batchStartRefreshStart = useRef(0);
  const batchStartRefreshComplete = useRef(0);
  const pendingOverlapRef = useRef(false);
  const latestAcceptedRefreshRef = useRef<{ settings: AppSettings; completeSeq: number } | null>(null);
  const refreshNowRef = useRef<((source?: "external" | "controlled") => Promise<void>) | null>(null);

  const applyLocal = useCallback((next: AppSettings | undefined) => {
    localRef.current = next;
    setLocal(next);
  }, []);

  const queueRef = useRef<SaveQueue | null>(null);
  if (queueRef.current === null) {
    queueRef.current = new SaveQueue(
      dispatch,
      (data, batch, rest) => {
        // 记录保存期间外部刷新代次：即使外部 GET 已在放行旧响应前完成，也属于重叠，需在队列排空后受控重取。
        const overlap =
          refreshStartSeq.current !== batchStartRefreshStart.current ||
          refreshCompleteSeq.current !== batchStartRefreshComplete.current ||
          refreshInFlightRef.current > 0;
        // 自身保存成功：作废更早发起的外部刷新响应，避免旧 GET 回写覆盖刚保存结果。
        mutationSeq.current += 1;
        refreshTicket.current += 1;
        const owned = pickPatch(batch, data);
        if (overlap) {
          pendingOverlapRef.current = true;
          const latest = latestAcceptedRefreshRef.current;
          // 保存期间已接受的外部刷新若与旧响应字段冲突，以较新的外部快照为准；后续本地草稿仍在 rest 中覆盖回来。
          if (latest && latest.completeSeq > batchStartRefreshComplete.current) {
            for (const key of Object.keys(batch) as Array<keyof AppSettings>) {
              const remoteValue = latest.settings[key];
              if (remoteValue !== undefined && JSON.stringify(remoteValue) !== JSON.stringify(data[key])) {
                (owned as Record<string, unknown>)[key] = remoteValue;
              }
            }
          }
        }
        // 只确认本次提交的字段：外部 GET 已带回的其它最新字段保持不变，避免冻结的旧响应回退。
        const base = localRef.current ?? data;
        const confirmed = mergeSettings(base, owned);
        const merged = Object.keys(rest).length > 0 ? mergeSettings(confirmed, rest) : confirmed;
        applyLocal(merged);
        latest.current.publish(merged);
        dispatch({ type: "saved", savedAt: Date.now(), dirty: Object.keys(rest).length > 0 });
        selfBroadcastRef.current = true;
        try {
          notifyDataChanged("settings");
        } finally {
          selfBroadcastRef.current = false;
        }
      },
      (message) => {
        if (!mountedRef.current) return;
        latest.current.toast({ tone: "error", description: message, title: t("设置保存失败") });
      },
      () => {
        batchStartRefreshStart.current = refreshStartSeq.current;
        batchStartRefreshComplete.current = refreshCompleteSeq.current;
      },
      (ok) => {
        if (!ok || !pendingOverlapRef.current) return;
        pendingOverlapRef.current = false;
        if (!mountedRef.current) return;
        // 队列排空后只受控重取一次，拿到外部最新状态；重取失败保留兼容回退值且不循环。
        void refreshNowRef.current?.("controlled");
      },
    );
  }

  const refreshFromServer = useCallback(async (source: "external" | "controlled" = "external") => {
    if (source === "external") refreshStartSeq.current += 1;
    const issued = (refreshTicket.current += 1);
    const startSeq = mutationSeq.current;
    refreshInFlightRef.current += 1;
    try {
      const remote = await apiGet<AppSettings>("/api/settings");
      if (!mountedRef.current) return;
      // 只接受最新一次刷新且未被自身保存打断的响应（旧请求晚到直接丢弃）。
      if (issued !== refreshTicket.current || startSeq !== mutationSeq.current) return;
      refreshCompleteSeq.current += 1;
      latestAcceptedRefreshRef.current = { settings: remote, completeSeq: refreshCompleteSeq.current };
      const pending = queueRef.current?.pendingPatch() ?? {};
      const merged = mergeSettings(remote, pending);
      applyLocal(merged);
      latest.current.publish(merged);
    } catch {
      /* 刷新失败保留现有本地状态与保存队列，不清空原稿 */
    } finally {
      refreshInFlightRef.current = Math.max(0, refreshInFlightRef.current - 1);
    }
  }, [applyLocal]);
  refreshNowRef.current = refreshFromServer;

  useEffect(() => {
    mountedRef.current = true;
    const queue = queueRef.current;
    queue?.start();
    return () => {
      mountedRef.current = false;
      queue?.stop();
    };
  }, []);

  // 外部设置变更通知：刷新最新值并与未保存字段合并；忽略自身保存触发的同步广播。
  useEffect(() => {
    const onDataChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ topic?: string } | undefined>).detail;
      if (detail?.topic && detail.topic !== "settings") return;
      if (selfBroadcastRef.current) return;
      void refreshFromServer();
    };
    window.addEventListener(DATA_CHANGED_EVENT, onDataChanged);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, onDataChanged);
  }, [refreshFromServer]);

  // 设置弹窗每次打开都拉取最新有效设置。
  useEffect(() => {
    if (options?.active === true) void refreshFromServer();
  }, [options?.active, refreshFromServer]);

  useEffect(() => {
    if (localRef.current === undefined && seed !== undefined) applyLocal(seed);
  }, [seed, applyLocal]);

  const dirtyOrSaving = snapshot.dirty || snapshot.saving;
  useEffect(() => {
    if (!dirtyOrSaving) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    const onPageHide = () => {
      queueRef.current?.flushOnLeave();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [dirtyOrSaving]);

  const update = useCallback((delta: Partial<AppSettings>): Promise<boolean> => {
    if (!delta || Object.keys(delta).length === 0) return Promise.resolve(true);
    const current = localRef.current;
    applyLocal(current ? mergeSettings(current, delta) : current);
    const queue = queueRef.current;
    return queue ? queue.push(delta) : Promise.resolve(false);
  }, [applyLocal]);

  const saveNow = useCallback(() => {
    const task = (async () => {
      const queue = queueRef.current;
      if (!queue) return;
      const ok = await queue.run();
      if (!ok) throw new Error(queue.lastErrorMessage ?? t("保存设置失败"));
    })();
    // UI 中部分调用点使用 `void saveNow()` 重试；保留 handle 防未处理拒绝，同时等待方仍能看到 reject。
    task.catch(() => undefined);
    return task;
  }, []);

  const saveForBackup = useCallback(async () => {
    await saveNow();
    if (queueRef.current?.hasPending) {
      throw new Error(t("请先保存设置，再继续备份操作"));
    }
  }, [saveNow]);

  return {
    lastSavedAt: snapshot.savedAt,
    saveError: snapshot.error,
    saving: snapshot.saving,
    dirty: snapshot.dirty,
    saveForBackup,
    saveNow,
    update,
    settings: local,
  };
}
