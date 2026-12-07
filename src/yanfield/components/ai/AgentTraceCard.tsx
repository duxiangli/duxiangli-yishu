"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { Badge, Button } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { AgentTraceItem, CriticReport } from "@/lib/ai/agent/v2/types";
import { cn } from "@/lib/ui/cn";

interface AgentTraceCardProps {
  traces: AgentTraceItem[];
  criticReport?: CriticReport | null;
  onAutoRepair?: (report: CriticReport) => void;
  onDismissCritic?: () => void;
  repairing?: boolean;
}

const TOOL_LABEL: Record<string, string> = {
  search_manuscript: "检索前文",
  get_entity_state: "实体状态",
  get_character_knowledge: "角色认知",
  query_foreshadowing: "伏笔查询",
  query_conflicts: "冲突队列",
  read_chapter_slice: "补读远章",
  read_outline: "读取大纲",
  propose_outline_beat: "场次节拍",
  propose_text_patch: "正文补丁",
};

export function AgentTraceCard({
  traces,
  criticReport,
  onAutoRepair,
  onDismissCritic,
  repairing,
}: AgentTraceCardProps) {
  const tr = useT();
  const [expanded, setExpanded] = React.useState(false);

  if (traces.length === 0 && !criticReport) return null;

  const uniqueTools = [...new Set(traces.map((t) => tr(TOOL_LABEL[t.toolName] ?? t.toolName)))].slice(0, 3);
  const hasHighIssue = Boolean(criticReport && !criticReport.passed);

  return (
    <div className="min-w-0 space-y-1.5">
      {/* 默认折叠一行紧凑摘要 */}
      {traces.length > 0 ? (
        <div className="rounded-lg border border-line bg-surface-2/60 text-[11px]">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full min-w-0 items-center justify-between gap-1.5 px-2.5 py-1.5 text-left text-ink-2 hover:text-ink"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {expanded ? (
                <ChevronDown className="size-3 shrink-0 text-ink-3" />
              ) : (
                <ChevronRight className="size-3 shrink-0 text-ink-3" />
              )}
              <Wrench className="size-3 shrink-0 text-ink-3" />
              <span className="truncate font-medium">
                {tr("已查证 {count} 步", { count: traces.length })}
                {uniqueTools.length > 0 ? ` · ${uniqueTools.join("/")}` : ""}
              </span>
            </div>
            {criticReport ? (
              <Badge tone={criticReport.passed ? "accent" : "danger"} className="shrink-0">
                {criticReport.passed ? tr("自检通过") : tr("自检告警")}
              </Badge>
            ) : null}
          </button>

          {expanded ? (
            <div className="space-y-1 border-t border-line px-2.5 py-2">
              {traces.map((t) => (
                <div
                  key={t.id}
                  className="flex min-w-0 items-start justify-between gap-2 rounded border border-line/70 bg-surface px-2 py-1 text-[10.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-ink">
                        {tr(TOOL_LABEL[t.toolName] ?? t.toolName)}
                      </span>
                      <span className="truncate text-[10px] text-ink-3">{t.argsSummary}</span>
                    </div>
                    {t.resultSummary ? (
                      <p className={cn("mt-0.5 truncate text-[10px]", t.ok === false ? "text-danger" : "text-ink-2")}>
                        {t.resultSummary}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1 text-[10px] text-ink-3">
                    {typeof t.durationMs === "number" ? (
                      <span className="inline-flex items-center gap-0.5">
                        <Clock className="size-2.5" />
                        {t.durationMs}ms
                      </span>
                    ) : null}
                    {t.ok === true ? (
                      <CheckCircle2 className="size-3 text-emerald-500" />
                    ) : t.ok === false ? (
                      <AlertTriangle className="size-3 text-danger" />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 高危一致性终审警报条 */}
      {hasHighIssue && criticReport ? (
        <div
          data-agent-critic-alert="true"
          className="space-y-2 rounded-lg border border-danger/45 bg-danger/10 p-2.5 text-[11px]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-danger">
              <ShieldAlert className="size-3.5 shrink-0" />
              <span>{tr("写后一致性自检发现 {count} 处高危冲突", { count: criticReport.issues.length })}</span>
            </div>
            <Badge tone="danger">{criticReport.score}/100</Badge>
          </div>
          <div className="space-y-1">
            {criticReport.issues.slice(0, 4).map((iss, idx) => (
              <div key={idx} className="rounded border border-danger/25 bg-surface/90 p-1.5 text-[10.5px]">
                <div className="break-words font-medium text-ink">{iss.reason}</div>
                {iss.quote ? (
                  <div className="mt-0.5 truncate text-[10px] text-danger">
                    {tr("触发片段：")}{iss.quote}
                  </div>
                ) : null}
                <div className="mt-0.5 text-[10px] text-ink-3">{iss.fixHint}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {onDismissCritic ? (
              <Button size="sm" variant="ghost" onClick={onDismissCritic}>
                {tr("忽略并进入审阅")}
              </Button>
            ) : null}
            {onAutoRepair ? (
              <Button
                size="sm"
                variant="primary"
                disabled={repairing}
                onClick={() => onAutoRepair(criticReport)}
              >
                {repairing ? tr("自修中…") : tr("一键定向自修")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
