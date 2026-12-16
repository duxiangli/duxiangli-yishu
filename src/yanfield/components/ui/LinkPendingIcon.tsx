"use client";

import * as React from "react";
import { useLinkStatus } from "next/link";
import { LoaderCircle } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";

const SPIN = "animate-spin";

/** 放在 <Link> 内部使用：路由切换进行中时用转圈替代原图标。 */
export function LinkPendingIcon({ children, className }: { children: React.ReactNode; className?: string }) {
  const { pending } = useLinkStatus();
  const tr = useT();
  return pending ? <LoaderCircle aria-label={tr("正在打开")} className={cn(SPIN, className)} /> : <>{children}</>;
}
