"use client";

/**
 * 顶部离线草稿状态胶囊：断网时告诉作者「字没丢，已保本地」。
 */
import * as React from "react";
import { CloudOff } from "lucide-react";
import { useT } from "@/lib/i18n";
import { getDraftStatus, subscribeDraftStatus, type DraftStatus } from "@/lib/mobile/draft-status";

export function OfflineDraftCapsule() {
  const tr = useT();
  const [status, setStatus] = React.useState<DraftStatus>(() => getDraftStatus());

  React.useEffect(() => subscribeDraftStatus(setStatus), []);

  if (!status.offline && status.pending === 0) return null;

  return (
    <div
      data-testid="offline-draft-capsule"
      role="status"
      className="pointer-events-none fixed inset-x-0 top-0 z-[90] flex justify-center"
      style={{ paddingTop: "max(0.5rem, var(--yf-top-pad, env(safe-area-inset-top, 0px)))" }}
    >
      <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] text-ink shadow-float">
        <CloudOff className="size-3.5 text-ink-3" />
        {tr("离线暂存中（已保本地）")}
        {status.pending > 0 ? (
          <span className="text-ink-3">{tr("本地草稿 {count} 章待同步", { count: status.pending })}</span>
        ) : null}
      </span>
    </div>
  );
}
