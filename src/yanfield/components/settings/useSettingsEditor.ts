"use client";

import { useReducer, useRef, useState, useCallback, useEffect } from "react";
import { useToast } from "@/components/ui/kit";
import { mergeSettings, mergePatches } from "./settings-utils";
import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import type { AppSettings } from "@/lib/types";
import { t } from "@/lib/i18n/core";

export type SettingsEditor = {
  lastSavedAt: number | null;
  saveError: string | null;
  saving: boolean;
  dirty: boolean;
  saveForBackup: () => Promise<void>;
  saveNow: () => Promise<void>;
  update: (delta: Partial<AppSettings>) => void;
  settings: AppSettings | undefined;
};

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

/** 与 React 无关的保存队列：合并增补、节流、串行发送。 */
class SaveQueue {
  private buffer: Partial<AppSettings> = {};
  private ticker: ReturnType<typeof setTimeout> | null = null;
  private current: Promise<void> | null = null;
  private live = true;

  constructor(
    private readonly emit: (action: SnapshotAction) => void,
    private readonly onSaved: (data: AppSettings, rest: Partial<AppSettings>) => void,
    private readonly onError: (message: string) => void,
  ) {}

  start() {
    this.live = true;
  }

  stop() {
    this.live = false;
    if (this.ticker !== null) clearTimeout(this.ticker);
  }

  get pending(): boolean {
    return Object.keys(this.buffer).length > 0;
  }

  push(patch: Partial<AppSettings>) {
    this.buffer = mergePatches(this.buffer, patch);
    this.emit({ type: "dirty" });
    if (this.ticker !== null) clearTimeout(this.ticker);
    this.ticker = setTimeout(() => {
      this.ticker = null;
      void this.run();
    }, SETTLE_DELAY_MS);
  }

  async run(): Promise<void> {
    if (this.ticker !== null) {
      clearTimeout(this.ticker);
      this.ticker = null;
    }
    if (this.current !== null) return this.current;
    if (!this.pending) return;

    this.emit({ type: "start" });
    const task = (async () => {
      let again = true;
      while (again) {
        const batch = this.buffer;
        this.buffer = {};
        let response: AppSettings;
        try {
          response = await apiPatch<AppSettings>("/api/settings", batch);
        } catch (cause) {
          this.buffer = mergePatches(batch, this.buffer);
          if (!this.live) return;
          const message = cause instanceof Error ? t(cause.message) : t("保存设置失败");
          this.emit({ type: "failed", error: message });
          this.onError(message);
          return;
        }
        if (!this.live) return;
        const rest = this.buffer;
        this.onSaved(response, rest);
        again = this.ticker === null && Object.keys(this.buffer).length > 0;
      }
    })();

    this.current = task;
    try {
      await task;
    } finally {
      this.current = null;
      if (this.live) this.emit({ type: "rest" });
    }
  }
}

export function useSettingsEditor(seed: AppSettings | undefined, publish: (next: AppSettings) => void): SettingsEditor {
  const [local, setLocal] = useState<AppSettings | undefined>(seed);
  const [snapshot, dispatch] = useReducer(snapshotReducer, EMPTY_SNAPSHOT);
  const { toast } = useToast();
  const latest = useRef({ publish, toast });
  latest.current.publish = publish;
  latest.current.toast = toast;

  const queueRef = useRef<SaveQueue | null>(null);
  if (queueRef.current === null) {
    queueRef.current = new SaveQueue(
      dispatch,
      (data, rest) => {
        setLocal(mergeSettings(data, rest));
        latest.current.publish(data);
        notifyDataChanged("settings");
        dispatch({ type: "saved", savedAt: Date.now(), dirty: Object.keys(rest).length > 0 });
      },
      (message) => {
        latest.current.toast({ tone: "error", description: message, title: t("设置保存失败") });
      },
    );
  }

  useEffect(() => {
    const queue = queueRef.current;
    queue?.start();
    return () => queue?.stop();
  }, []);

  useEffect(() => {
    setLocal((previous) => (previous === undefined ? seed : previous));
  }, [seed]);

  const update = useCallback(function applyDelta(delta: Partial<AppSettings>) {
    setLocal((current) => (current ? mergeSettings(current, delta) : current));
    queueRef.current?.push(delta);
  }, []);

  const saveNow = useCallback(async () => {
    await queueRef.current?.run();
  }, []);

  const saveForBackup = useCallback(async () => {
    await queueRef.current?.run();
    if (!queueRef.current?.pending) return;
    const notice = t("请先保存设置，再继续备份操作");
    throw new Error(notice);
  }, []);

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
