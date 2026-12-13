"use client";

import * as React from "react";
import { ClipboardCheck, Fingerprint, MessageSquareText, type LucideIcon } from "lucide-react";
import { Button, Sheet, Tabs } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import type { SelectionInfo } from "@/lib/editor/types";
import type { Chapter } from "@/lib/types";
import { AuditPanel } from "./AuditPanel";
import { ProvenancePanel } from "./ProvenancePanel";
import { isLocalModeActive } from "@/lib/mobile/hub-connection";
import { ReaderPanel } from "./ReaderPanel";
import {
  listenReviewWorkbench,
  takePendingReviewWorkbench,
  type ReviewTab,
  type ReviewWorkbenchDetail,
} from "./open";

export interface ReviewLocateTarget {
  chapterId: string;
  quote: string;
}

export interface ReviewWorkbenchProps {
  novelId: string;
  currentChapterId: string | null;
  chapters: Chapter[];
  flush: () => Promise<void>;
  selection: SelectionInfo;
  locateComment: (target: ReviewLocateTarget) => Promise<boolean>;
}

const REVIEW_TABS: { value: ReviewTab; label: string; icon: LucideIcon }[] = [
  { value: "audit", label: "吃书体检", icon: ClipboardCheck },
  { value: "provenance", label: "本地存证", icon: Fingerprint },
  { value: "reader", label: "试读批注", icon: MessageSquareText },
];

export function ReviewWorkbenchHost({
  novelId,
  currentChapterId,
  chapters,
  flush,
  selection,
  locateComment,
}: ReviewWorkbenchProps) {
  const tr = useT();
  const [active, setActive] = React.useState<ReviewWorkbenchDetail | null>(null);
  const bounds = useYanfieldPanelBounds(Boolean(active));
  const wide = (bounds?.width ?? 0) >= 1200;

  React.useEffect(() => {
    setActive(null);
  }, [novelId]);

  React.useEffect(() => {
    const queued = takePendingReviewWorkbench();
    if (queued?.novelId === novelId) setActive(queued);
    return listenReviewWorkbench((detail) => {
      if (detail.novelId === novelId) setActive(detail);
    });
  }, [novelId]);

  const close = React.useCallback(() => setActive(null), []);
  const locate = React.useCallback(async (target: ReviewLocateTarget) => {
    const located = await locateComment(target);
    if (located) close();
    return located;
  }, [close, locateComment]);

  return (
    <Sheet
      open={Boolean(active)}
      onClose={close}
      title={tr("审阅与试读")}
      width={wide ? 1120 : "100%"}
      footer={<div className="flex justify-end"><Button variant="secondary" size="sm" onClick={close}>{tr("关闭")}</Button></div>}
    >
      {active ? (
        <div className="flex h-full min-h-0 min-w-0 flex-col">
          <Tabs
            className="scroll-thin shrink-0 overflow-x-auto px-2 pt-1"
            value={active.tab}
            onChange={(tab) => setActive((current) => current ? { ...current, tab: tab as ReviewTab } : current)}
            tabs={REVIEW_TABS.filter((t) => !isLocalModeActive() || !["provenance", "audit", "reader"].includes(t.value)).map(({ value, label, icon: Icon }) => ({
              value,
              label: <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap"><Icon className="size-3.5 shrink-0" aria-hidden />{tr(label)}</span>,
            }))}
          />
          <div data-yf-layout="review" className="min-h-0 min-w-0 flex-1">
            {active.tab === "audit" ? (
              <AuditPanel
                novelId={novelId}
                currentChapterId={currentChapterId}
                chapters={chapters}
                flush={flush}
                onHandoff={close}
              />
            ) : null}
            {active.tab === "provenance" ? (
              <ProvenancePanel
                novelId={novelId}
                currentChapterId={currentChapterId}
                chapters={chapters}
                flush={flush}
              />
            ) : null}
            {active.tab === "reader" ? (
              <ReaderPanel
                novelId={novelId}
                currentChapterId={currentChapterId}
                chapters={chapters}
                flush={flush}
                selection={selection}
                onLocateComment={locate}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
