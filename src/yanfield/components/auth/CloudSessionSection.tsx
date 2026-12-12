"use client";

/**
 * 设置页 / 用户菜单里的云端会话条目：仅在确实启用了云端鉴权且已登录时渲染。
 * 本机回环与桌面壳永远不显示，避免给免登模式凭空加一个「退出登录」。
 */
import * as React from "react";
import { LogOut } from "lucide-react";
import { Button, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { useCloudSessionActive, useOptionalCloudSession } from "./CloudUnlockGate";
import { isMobileShell } from "@/lib/mobile/hub-connection";

export function CloudSessionSection({ className }: { className?: string }) {
  const tr = useT();
  const { toast } = useToast();
  const active = useCloudSessionActive();
  const session = useOptionalCloudSession();
  const [busy, setBusy] = React.useState(false);

  // 移动壳用 Bearer 连接，退出登录由 MobileHubSection 负责（清本地令牌回配对页）。
  if (!active || !session || isMobileShell()) return null;

  const signOut = async () => {
    setBusy(true);
    try {
      await session.logout();
      toast({ title: tr("已退出登录"), tone: "success" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
        <div className="min-w-0">
          <p className="text-[12.5px] font-medium text-ink">{tr("云端会话")}</p>
          <p className="mt-0.5 text-[11px] leading-5 text-ink-3">{tr("退出登录后需要重新输入访问令牌。")}</p>
        </div>
        <Button
          variant="danger"
          size="sm"
          className="ml-auto"
          loading={busy}
          icon={<LogOut className="size-3.5" />}
          onClick={() => void signOut()}
        >
          {tr("退出登录")}
        </Button>
      </div>
    </div>
  );
}
