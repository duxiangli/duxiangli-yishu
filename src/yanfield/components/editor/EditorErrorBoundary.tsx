"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/kit";
import { t } from "@/lib/i18n";

interface EditorErrorBoundaryProps {
  readonly children: ReactNode;
  readonly resetKey?: string;
  readonly title?: string;
}

interface BoundarySnapshot {
  crashed: boolean;
  fault: string;
}

const INTACT: BoundarySnapshot = { crashed: false, fault: "" };

function readableError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function BoundaryFallback({ area, fault, onRetry }: { area: string; fault: string; onRetry: () => void }) {
  const hasDetail = fault.length > 0;
  return (
    <div className="px-6 text-center flex-col flex h-full items-center justify-center gap-3">
      <span className="font-medium text-ink text-[13px]">
        {t("{name}渲染出错", { name: area })}
      </span>
      <p className="leading-relaxed text-ink-3 max-w-[240px] text-[12px]">
        {t("已隔离故障，正文写作与保存不受影响。")}
      </p>
      {hasDetail ? (
        <p className="rounded-sm break-words px-2 py-1 text-ink-4 max-w-[240px] bg-surface-2 text-[11px]">
          {fault}
        </p>
      ) : null}
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {t("重新加载{name}", { name: area })}
      </Button>
    </div>
  );
}

/**
 * 局部错误边界：把可插拔面板的渲染异常限制在局部，正文写作与保存不受影响。
 */
export class EditorErrorBoundary extends Component<EditorErrorBoundaryProps, BoundarySnapshot> {
  state: BoundarySnapshot = INTACT;

  static getDerivedStateFromError(cause: unknown): BoundarySnapshot {
    return { crashed: true, fault: readableError(cause) };
  }

  componentDidCatch(cause: unknown, info: ErrorInfo): void {
    console.error("[editor] 可插拔面板异常：", cause, info.componentStack);
  }

  componentDidUpdate(previous: EditorErrorBoundaryProps): void {
    const changed = previous.resetKey !== this.props.resetKey;
    if (this.state.crashed && changed) {
      this.setState(INTACT);
    }
  }

  private resetBoundary = (): void => {
    this.setState(INTACT);
  };

  render(): ReactNode {
    if (!this.state.crashed) {
      return this.props.children;
    }
    const area = this.props.title ?? t("AI 面板");
    return <BoundaryFallback area={area} fault={this.state.fault} onRetry={this.resetBoundary} />;
  }
}
