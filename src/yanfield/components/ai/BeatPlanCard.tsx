"use client";

import * as React from "react";
import { ListChecks, Plus, Shield, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, IconButton, Input } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { BeatPlanItem, BeatPlanPayload, BeatProgressState } from "@/lib/ai/agent/v2/types";

interface BeatPlanCardProps {
  plan: BeatPlanPayload;
  busy?: boolean;
  composeMode?: "whole_chapter" | "beat_by_beat";
  onComposeModeChange?: (mode: "whole_chapter" | "beat_by_beat") => void;
  beatProgress?: BeatProgressState | null;
  onApprove: (beats: BeatPlanItem[]) => void;
  onCancel?: () => void;
}

export function BeatPlanCard({
  plan,
  busy,
  composeMode = "whole_chapter",
  onComposeModeChange,
  beatProgress,
  onApprove,
  onCancel,
}: BeatPlanCardProps) {
  const tr = useT();
  const [beats, setBeats] = React.useState<BeatPlanItem[]>(() => plan.beats);

  React.useEffect(() => {
    setBeats(plan.beats);
  }, [plan]);

  const updateBeat = (idx: number, patch: Partial<BeatPlanItem>) => {
    setBeats((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const removeBeat = (idx: number) => {
    setBeats((prev) => prev.filter((_, i) => i !== idx).map((b, i) => ({ ...b, order: i + 1 })));
  };

  const addBeat = () => {
    setBeats((prev) => [
      ...prev,
      {
        order: prev.length + 1,
        goal: "",
        participants: [],
        conflict: "",
        epistemicGuardrails: [],
      },
    ]);
  };

  const allGuardrails = [...new Set(beats.flatMap((b) => b.epistemicGuardrails).filter(Boolean))];

  return (
    <div
      data-agent-beat-plan="true"
      className="min-w-0 space-y-2 rounded-lg border border-accent/40 bg-surface p-2.5 text-[11.5px]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-ink">
          <ListChecks className="size-3.5 text-accent" />
          <span>{tr("写前场次节拍确认（可编辑）")}</span>
        </div>
        <Button size="sm" variant="ghost" icon={<Plus className="size-3" />} onClick={addBeat}>
          {tr("加一拍")}
        </Button>
      </div>

      {allGuardrails.length > 0 ? (
        <div className="rounded-md border border-gold/35 bg-gold/10 px-2 py-1.5 text-[10.5px] text-gold">
          <div className="flex items-center gap-1 font-medium">
            <Shield className="size-3 shrink-0" />
            <span>{tr("本场禁泄密提醒")}</span>
          </div>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {allGuardrails.slice(0, 4).map((g, i) => (
              <li key={i} className="break-words">{g}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-1.5">
        {beats.map((beat, idx) => (
          <div key={idx} className="space-y-1 rounded-md border border-line bg-surface-2/50 p-2">
            <div className="flex items-center gap-1.5">
              <Badge tone="accent">#{idx + 1}</Badge>
              <Input
                value={beat.goal}
                onChange={(e) => updateBeat(idx, { goal: e.target.value })}
                placeholder={tr("本拍目标")}
                className="h-6 min-w-0 flex-1 text-[11px]"
              />
              {beats.length > 1 ? (
                <IconButton size="sm" label={tr("删除节拍")} onClick={() => removeBeat(idx)}>
                  <Trash2 className="size-3" />
                </IconButton>
              ) : null}
            </div>
            <Input
              value={beat.conflict}
              onChange={(e) => updateBeat(idx, { conflict: e.target.value })}
              placeholder={tr("核心冲突 / 推进动作")}
              className="h-6 text-[10.5px]"
            />
          </div>
        ))}
      </div>

      {plan.openHooksToTouch.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-[10px] text-ink-3">
          <span>{tr("关联伏笔：")}</span>
          {plan.openHooksToTouch.slice(0, 4).map((h, i) => (
            <Badge key={i}>{h}</Badge>
          ))}
        </div>
      ) : null}

      {beatProgress ? (
        <div className="space-y-1 rounded-md border border-accent/30 bg-accent-soft/40 px-2 py-1.5 text-[10.5px]">
          <div className="flex items-center justify-between gap-2 text-accent">
            <span>
              {tr("逐拍精写进度：第 {current}/{total} 拍", {
                current: beatProgress.beatIndex,
                total: beatProgress.totalBeats,
              })}
            </span>
            <span>
              {beatProgress.status === "done" && beatProgress.tier1IssuesCount > 0
                ? tr("快检 {count} 处待留意", { count: beatProgress.tier1IssuesCount })
                : beatProgress.status === "aborted"
                  ? tr("已中止")
                  : tr("进行中")}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
            <div
              className="h-full bg-accent transition-all"
              style={{
                width: `${Math.min(100, Math.round((beatProgress.beatIndex / Math.max(1, beatProgress.totalBeats)) * 100))}%`,
              }}
            />
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-line pt-2">
        {onComposeModeChange ? (
          <div className="inline-flex rounded border border-line bg-surface-2/60 p-0.5 text-[10.5px]">
            <button
              type="button"
              disabled={busy}
              onClick={() => onComposeModeChange("beat_by_beat")}
              className={`rounded px-1.5 py-0.5 transition-colors ${
                composeMode === "beat_by_beat"
                  ? "bg-accent text-white"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              {tr("逐拍精写（更稳）")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onComposeModeChange("whole_chapter")}
              className={`rounded px-1.5 py-0.5 transition-colors ${
                composeMode === "whole_chapter"
                  ? "bg-accent text-white"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              {tr("整章直出（更快）")}
            </button>
          </div>
        ) : <span />}
        <div className="flex items-center gap-1.5">
          {onCancel ? (
            <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
              {tr("取消")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="primary"
            disabled={busy || beats.every((b) => !b.goal.trim())}
            icon={<Sparkles className="size-3" />}
            onClick={() => onApprove(beats.filter((b) => b.goal.trim()))}
          >
            {tr("按此节拍生成正文")}
          </Button>
        </div>
      </div>
    </div>
  );
}
