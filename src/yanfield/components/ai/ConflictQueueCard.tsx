"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Lock, RefreshCw, ShieldAlert, X } from "lucide-react";
import { apiGet, apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type {
  MemoryConflictGateStatus,
  MemoryConflictRecord,
  MemoryConflictResolution,
  MemoryConflictType,
} from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useToast } from "@/components/ui/kit";

export interface ConflictQueueCardProps {
  novelId: string;
  onClose: () => void;
  onChanged?: (gate: MemoryConflictGateStatus) => void;
}

const TIMELINE_TYPES: ReadonlySet<MemoryConflictType> = new Set([
  "knowledge_time_inverted",
  "knowledge_state_overlap",
  "foreshadow_time_inverted",
]);

function formatPayloadPreview(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

/**
 * 单抽屉内联记忆冲突裁决卡：
 * - 置顶展示章节重排/时间线倒置冲突；
 * - 支持四态裁决（keep_new / keep_old / manual / ignored）与可选备注；
 * - 裁决后原子刷新冲突门禁与上下文快照。
 */
export function ConflictQueueCard({ novelId, onClose, onChanged }: ConflictQueueCardProps) {
  const tr = useT();
  const { toast } = useToast();
  const [items, setItems] = React.useState<MemoryConflictRecord[]>([]);
  const [gate, setGate] = React.useState<MemoryConflictGateStatus | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [scanning, setScanning] = React.useState(false);
  const [resolvingId, setResolvingId] = React.useState<string | null>(null);
  const [notes, setNotes] = React.useState<Record<string, string>>({});

  const loadConflicts = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<{
        items: MemoryConflictRecord[];
        gate: MemoryConflictGateStatus;
      }>(`/api/memory/conflicts?novelId=${encodeURIComponent(novelId)}&resolution=open`);
      setItems(res.items ?? []);
      setGate(res.gate ?? null);
      if (res.gate) onChanged?.(res.gate);
    } catch (error) {
      toast({
        title: tr("加载冲突队列失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setLoading(false);
    }
  }, [novelId, onChanged, toast, tr]);

  React.useEffect(() => {
    void loadConflicts();
  }, [loadConflicts]);

  const handleScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const res = await apiPost<{
        detectedCount: number;
        clearedCount: number;
        items: MemoryConflictRecord[];
        gate: MemoryConflictGateStatus;
      }>("/api/memory/conflicts", { novelId });
      setItems(res.items ?? []);
      setGate(res.gate ?? null);
      if (res.gate) onChanged?.(res.gate);
      notifyDataChanged("memory");
      toast({
        title: tr("时间线扫描完成"),
        tone: "success",
      });
    } catch (error) {
      toast({
        title: tr("时间线扫描失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setScanning(false);
    }
  };

  const handleResolve = async (
    conflictId: string,
    resolution: Exclude<MemoryConflictResolution, "open">,
  ) => {
    if (resolvingId) return;
    setResolvingId(conflictId);
    try {
      const res = await apiPatch<{
        conflict: MemoryConflictRecord;
        gate: MemoryConflictGateStatus;
      }>(`/api/memory/conflicts/${encodeURIComponent(conflictId)}`, {
        novelId,
        resolution,
        note: notes[conflictId]?.trim() || null,
      });
      setItems((prev) => prev.filter((item) => item.id !== conflictId));
      setGate(res.gate ?? null);
      if (res.gate) onChanged?.(res.gate);
      notifyDataChanged("memory");
      toast({ title: tr("冲突已裁决"), tone: "success" });
    } catch (error) {
      toast({
        title: tr("裁决冲突失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setResolvingId(null);
    }
  };

  const conflictTypeLabel = (type: MemoryConflictType): string => {
    switch (type) {
      case "knowledge_time_inverted":
        return tr("认知区间倒置");
      case "knowledge_state_overlap":
        return tr("认知状态冲突");
      case "foreshadow_time_inverted":
        return tr("伏笔时序倒置");
      case "replay_precondition":
        return tr("重放前置违例");
      case "manual_entry_conflict":
        return tr("手工条目冲突");
      case "reextraction_mismatch":
        return tr("重提对账差异");
    }
  };

  return (
    <div
      data-yf-conflict-queue-card
      className="flex max-h-[52%] shrink-0 flex-col border-b border-line bg-surface text-[11.5px] text-ink"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ShieldAlert className={cn("size-3.5 shrink-0", gate?.blocked ? "text-danger" : "text-gold")} />
          <span className="truncate font-medium">{tr("记忆冲突裁决队列")}</span>
          <span
            className={cn(
              "rounded-full border px-1.5 py-0.5 text-[10px] tabular-nums",
              gate?.blocked
                ? "border-danger/40 bg-danger/15 font-semibold text-danger"
                : "border-line bg-surface text-ink-2",
            )}
          >
            {items.length}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={scanning}
            onClick={() => void handleScan()}
            className="inline-flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-2 transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3", scanning && "animate-spin")} />
            <span>{tr("重扫时间线")}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("关闭冲突队列")}
            className="inline-flex size-5 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {gate?.blocked ? (
        <div
          role="alert"
          className="flex items-start gap-1.5 border-b border-danger/30 bg-danger/10 px-3 py-1.5 text-[10.5px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {tr("待裁决冲突超过 {threshold} 条，已暂停新章生成；请先裁决至阈值内。", {
              threshold: gate.threshold,
            })}
          </span>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
        {loading ? (
          <div className="py-4 text-center text-[11px] text-ink-3">{tr("正在加载冲突队列…")}</div>
        ) : items.length === 0 ? (
          <div className="flex items-center justify-center gap-1.5 py-4 text-[11px] text-jade">
            <CheckCircle2 className="size-3.5" />
            <span>{tr("当前无待裁决冲突")}</span>
          </div>
        ) : (
          items.map((item) => {
            const isTimeline = TIMELINE_TYPES.has(item.conflictType);
            const isManual = item.conflictType === "manual_entry_conflict";
            const busy = resolvingId === item.id;
            return (
              <div
                key={item.id}
                className={cn(
                  "rounded-md border p-2",
                  item.severity === "error"
                    ? "border-danger/35 bg-danger/5"
                    : "border-line bg-surface-2/40",
                )}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {isTimeline ? (
                    <span className="rounded border border-danger/35 bg-danger/15 px-1.5 py-0.5 text-[10px] font-semibold text-danger">
                      {tr("时间线置顶")}
                    </span>
                  ) : null}
                  {isManual ? (
                    <span className="inline-flex items-center gap-0.5 rounded border border-gold/35 bg-gold/15 px-1.5 py-0.5 text-[10px] font-medium text-gold">
                      <Lock className="size-2.5" />
                      {tr("手工保护")}
                    </span>
                  ) : null}
                  <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] text-ink-2">
                    {conflictTypeLabel(item.conflictType)}
                  </span>
                </div>

                <p className="mt-1.5 break-words text-[11.5px] leading-snug text-ink">{item.summary}</p>

                {item.existing || item.candidate ? (
                  <div className="mt-1.5 space-y-1 rounded border border-line/70 bg-surface px-2 py-1 text-[10.5px] text-ink-3">
                    {item.existing ? (
                      <div className="break-all">
                        <span className="font-medium text-ink-2">{tr("既有条目：")}</span>
                        <span>{formatPayloadPreview(item.existing).slice(0, 180)}</span>
                      </div>
                    ) : null}
                    {item.candidate ? (
                      <div className="break-all">
                        <span className="font-medium text-accent">{tr("候选条目：")}</span>
                        <span>{formatPayloadPreview(item.candidate).slice(0, 180)}</span>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <input
                  type="text"
                  value={notes[item.id] ?? ""}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder={tr("可选：记录裁决说明…")}
                  className="mt-1.5 w-full rounded border border-line bg-surface px-2 py-1 text-[10.5px] text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
                />

                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve(item.id, "keep_new")}
                    className="rounded border border-accent/35 bg-accent-soft px-2 py-0.5 text-[10.5px] font-medium text-accent transition-colors hover:bg-accent/20 disabled:opacity-50"
                  >
                    {tr("采用新条目")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve(item.id, "keep_old")}
                    className="rounded border border-line bg-surface px-2 py-0.5 text-[10.5px] text-ink-2 transition-colors hover:border-ink-3 disabled:opacity-50"
                  >
                    {tr("保留旧条目")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve(item.id, "manual")}
                    className="rounded border border-line bg-surface px-2 py-0.5 text-[10.5px] text-ink-2 transition-colors hover:border-ink-3 disabled:opacity-50"
                  >
                    {tr("已手工修正")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve(item.id, "ignored")}
                    className="rounded border border-line bg-surface px-2 py-0.5 text-[10.5px] text-ink-3 transition-colors hover:text-ink disabled:opacity-50"
                  >
                    {tr("忽略")}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
