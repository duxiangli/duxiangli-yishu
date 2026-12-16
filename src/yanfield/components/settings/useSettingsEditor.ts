"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import { useToast } from "@/components/ui/kit";
import { t } from "@/lib/i18n/core";
import type { AppSettings } from "@/lib/types";
import { mergePatches, mergeSettings } from "./settings-utils";

export interface SettingsEditor {
  settings: AppSettings | undefined; update: (patch: Partial<AppSettings>) => void;
  saveNow: () => Promise<void>; saveForBackup: () => Promise<void>;
  dirty: boolean; saving: boolean; saveError: string | null; lastSavedAt: number | null;
}

const QUIET_MS = 600;

interface SavePhase {
  busy: boolean;
  error: string | null;
  stamp: number | null;
}

export function useSettingsEditor(server: AppSettings | undefined, setServer: (value: AppSettings) => void): SettingsEditor {
  const [local, setLocal] = useState<AppSettings | undefined>(server);
  const [dirty, setDirty] = useState(false);
  const [phase, setPhase] = useState<SavePhase>({ busy: false, error: null, stamp: null });
  const queue = useRef<Partial<AppSettings>>({});
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lock = useRef<Promise<void> | null>(null);
  const live = useRef(true);
  const toastBag = useToast();
  const toast = toastBag.toast;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, []);

  useEffect(() => {
    setLocal((previous) => (previous === undefined ? server : previous));
  }, [server]);

  const pushNow = useCallback(async (): Promise<void> => {
    if (debounce.current) {
      clearTimeout(debounce.current);
      debounce.current = null;
    }
    if (lock.current) return lock.current;
    if (Object.keys(queue.current).length === 0) return;
    setPhase((current) => ({ ...current, busy: true, error: null }));
    const task = (async () => {
      let more = true;
      while (more) {
        const send = queue.current;
        queue.current = {};
        const outcome = await apiPatch<AppSettings>("/api/settings", send)
          .then((data) => ({ ok: true as const, data }))
          .catch((cause) => ({ ok: false as const, cause }));
        if (!outcome.ok) {
          queue.current = mergePatches(send, queue.current);
          if (!live.current) return;
          const reason = outcome.cause instanceof Error ? t(outcome.cause.message) : t("保存设置失败");
          setPhase((current) => ({ ...current, error: reason }));
          setDirty(true);
          toast({ title: t("设置保存失败"), description: reason, tone: "error" });
          return;
        }
        if (!live.current) return;
        const rest = queue.current;
        setLocal(mergeSettings(outcome.data, rest));
        setServer(outcome.data);
        setDirty(Object.keys(rest).length > 0);
        setPhase({ busy: true, error: null, stamp: Date.now() });
        notifyDataChanged("settings");
        more = !debounce.current && Object.keys(queue.current).length > 0;
      }
    })();
    lock.current = task;
    try {
      await task;
    } finally {
      lock.current = null;
      if (live.current) setPhase((current) => ({ ...current, busy: false }));
    }
  }, [setServer, toast]);

  const update = useCallback((patch: Partial<AppSettings>) => {
    setLocal((current) => (current ? mergeSettings(current, patch) : current));
    queue.current = mergePatches(queue.current, patch);
    setDirty(true);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      debounce.current = null;
      void pushNow();
    }, QUIET_MS);
  }, [pushNow]);

  const saveForBackup = useCallback(async () => {
    await pushNow();
    if (Object.keys(queue.current).length > 0) throw new Error(t("请先保存设置，再继续备份操作"));
  }, [pushNow]);

  return {
    settings: local, update, saveNow: pushNow, saveForBackup, dirty,
    saving: phase.busy, saveError: phase.error, lastSavedAt: phase.stamp,
  };
}
