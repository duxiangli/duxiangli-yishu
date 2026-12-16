"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Feather, Undo2 } from "lucide-react";
import { Button, EmptyState, Skeleton } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

const LINK_ACTION_CLASS = "transition-colors duration-150 rounded-sm h-9 px-3.5 text-[13px] font-medium bg-accent text-accent-ink hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent inline-flex items-center justify-center gap-1.5";

type SkeletonColumnSpec = {
  slot: "left" | "right";
  rows: number;
  widths: string[];
  frameClass: string;
};

const SIDEBAR_SKELETONS: SkeletonColumnSpec[] = [
  {
    slot: "left",
    rows: 11,
    widths: ["w-2/3", "w-full", "w-full", "w-full"],
    frameClass: "md:block hidden w-[288px] shrink-0 space-y-2.5 border-r border-line p-3",
  },
  {
    slot: "right",
    rows: 7,
    widths: ["w-1/2", "w-full", "w-full"],
    frameClass: "lg:block hidden w-[384px] shrink-0 space-y-2.5 border-l border-line p-3",
  },
];

const HEADER_SKELETONS: Array<{ className: string }> = [
  { className: "size-8 rounded-md" },
  { className: "h-3.5 w-44" },
  { className: "ml-auto h-3.5 w-28" },
];

const DOCUMENT_SKELETONS: string[] = [
  "h-8 w-1/2",
  "mt-8 h-3.5 w-full",
  "h-3.5 w-11/12",
  "h-3.5 w-full",
  "h-3.5 w-4/5",
];

function SidebarSkeleton({ spec }: { spec: SkeletonColumnSpec }) {
  return (
    <div className={spec.frameClass}>
      {Array.from({ length: spec.rows }, (_, row) => (
        <Skeleton
          key={`${spec.slot}-${row}`}
          className={cn("h-3.5", spec.widths[row % spec.widths.length])}
        />
      ))}
    </div>
  );
}

function StateSurface({ children }: { children: ReactNode }) {
  return (
    <div className="px-6 bg-paper flex items-center justify-center h-full min-h-0">
      {children}
    </div>
  );
}

interface StateCardSpec {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action: ReactNode;
}

function StateCard({ icon, title, description, action }: StateCardSpec) {
  const emptyProps = { icon, title, description, action };
  return (
    <StateSurface>
      <EmptyState {...emptyProps} />
    </StateSurface>
  );
}

/** 加载骨架：还原三栏布局，避免首屏跳动 */
export function EditorLoading() {
  const translate = useT();
  const leftSpec = SIDEBAR_SKELETONS[0];
  const rightSpec = SIDEBAR_SKELETONS[1];
  return (
    <div
      aria-busy="true"
      aria-label={translate("正在加载写作台")}
      className="bg-paper flex-col relative h-full min-h-0 flex"
    >
      <div className="px-3 h-12 shrink-0 border-b border-line flex items-center gap-3">
        {HEADER_SKELETONS.map((item, index) => (
          <Skeleton key={`header-${index}`} className={item.className} />
        ))}
      </div>
      <div className="min-h-0 flex flex-1">
        <SidebarSkeleton spec={leftSpec} />
        <div className="px-6 pt-12 mx-auto w-full max-w-[720px] space-y-3">
          {DOCUMENT_SKELETONS.map((dimension, index) => (
            <Skeleton key={`doc-${index}`} className={dimension} />
          ))}
        </div>
        <SidebarSkeleton spec={rightSpec} />
      </div>
      <div className="inset-0 absolute pointer-events-none flex items-center justify-center">
        <div
          role="status"
          className="backdrop-blur bg-surface/90 shadow-card fade-in flex flex-col items-center gap-3 rounded-lg border border-line px-7 py-5"
        >
          <div className="ink-write h-7 w-28 relative" aria-hidden>
            <span className="bg-accent/70 ink-write-line bottom-1 left-0 h-[2px] w-full rounded-full absolute" />
            <Feather className="text-accent ink-write-pen bottom-1 left-0 size-5 absolute" />
          </div>
          <p className="text-ink-3 text-[12.5px]">{translate("正在铺开稿纸…")}</p>
        </div>
      </div>
    </div>
  );
}

/** 作品不存在（404） */
export function EditorNotFound() {
  const translate = useT();
  const linkAction = (
    <Link href="/library" className={LINK_ACTION_CLASS}>
      <ArrowLeft className="size-3.5" />
      {translate("返回书架")}
    </Link>
  );
  const card: StateCardSpec = {
    icon: <Feather className="size-5" />,
    title: translate("没有找到这部作品"),
    description: translate("它可能已被删除，或者链接里的作品 ID 不正确。回到书架看看还有哪些作品。"),
    action: linkAction,
  };
  return <StateCard {...card} />;
}

interface FailureNoticeProps {
  readonly message: string;
  readonly onRetry: () => void;
}

/** 加载失败（网络 / 接口异常），提供重试 */
export function EditorError({ message, onRetry }: FailureNoticeProps) {
  const translate = useT();
  const retryAction = (
    <Button variant="primary" size="sm" icon={<Undo2 className="size-3.5" />} onClick={onRetry}>
      {translate("重新加载")}
    </Button>
  );
  const card: StateCardSpec = {
    icon: <Undo2 className="size-5" />,
    title: translate("写作台没能加载出来"),
    description: message,
    action: retryAction,
  };
  return <StateCard {...card} />;
}
