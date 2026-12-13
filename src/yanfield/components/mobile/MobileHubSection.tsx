"use client";

/**
 * 设置页里的移动壳专属条目：展示当前中枢、一键测速、切换中枢与退出登录。
 * 桌面端与网页端不渲染（isMobileShell 为 false）。
 */
import * as React from "react";
import { Gauge, Link2, LogOut, RefreshCw } from "lucide-react";
import { Button, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import {
  browserStorage,
  disconnectHub,
  getActiveHubConnection,
  isMobileShell,
} from "@/lib/mobile/hub-connection";
import { preflightHub } from "@/lib/mobile/hub-preflight";
import { MOBILE_MODE_CHANGED_EVENT, getMobileMode, requestPairing } from "@/lib/mobile/local-mode";

export function MobileHubSection({ className }: { className?: string }) {
  const tr = useT();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [, setModeTick] = React.useState(0);
  const connection = getActiveHubConnection();

  React.useEffect(() => {
    const onMode = () => setModeTick((t) => t + 1);
    window.addEventListener(MOBILE_MODE_CHANGED_EVENT, onMode);
    return () => window.removeEventListener(MOBILE_MODE_CHANGED_EVENT, onMode);
  }, []);

  if (!isMobileShell()) return null;
  if (!connection) {
    if (getMobileMode() !== "local") return null;
    return (
      <div className={className}>
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-ink">{tr("本地离线模式")}</p>
            <p className="mt-0.5 text-[11px] leading-5 text-ink-3">{tr("书稿保存在本机 IndexedDB，未连接云端中枢。")}</p>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="primary" size="sm" icon={<Link2 className="size-3.5" />} onClick={() => requestPairing()}>
              {tr("绑定云端中枢")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const testSpeed = async () => {
    setBusy(true);
    try {
      const result = await preflightHub(connection);
      if (result.ok) {
        toast({ title: tr("连接正常（{ms} 毫秒）", { ms: Math.round(result.latencyMs) }), tone: "success" });
      } else {
        toast({ title: tr("解锁失败，请稍后重试"), tone: "error" });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
        <div className="min-w-0">
          <p className="text-[12.5px] font-medium text-ink">{tr("云端中枢")}</p>
          <p className="mt-0.5 break-all text-[11px] leading-5 text-ink-3">{connection.hubUrl}</p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" loading={busy} icon={<Gauge className="size-3.5" />} onClick={() => void testSpeed()}>
            {tr("测速")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className="size-3.5" />}
            onClick={() => disconnectHub(browserStorage(), "switch")}
          >
            {tr("切换云端中枢")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            icon={<LogOut className="size-3.5" />}
            onClick={() => disconnectHub(browserStorage(), "logout")}
          >
            {tr("退出登录")}
          </Button>
        </div>
      </div>
    </div>
  );
}
