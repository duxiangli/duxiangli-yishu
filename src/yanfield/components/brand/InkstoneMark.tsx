import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { BRAND_LOGO_DARK, BRAND_LOGO_LIGHT } from "./brand-assets";

/**
 * 易书品牌标识。深浅两套纯图形，跟随界面 data-theme 自动切换。
 * 图形内联为 data URI：插件跑在 Harness 里，不能请求 /logo.svg 这类宿主路径，
 * 独立版与移动端也不会为此多发一次静态请求。
 */
export function InkstoneMark({ className }: { className?: string }) {
  const tr = useT();
  return (
    <span
      role="img"
      aria-label={tr("易书")}
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
    >
      <img
        src={BRAND_LOGO_LIGHT}
        alt=""
        draggable={false}
        className="size-full rounded-[inherit] object-contain dark:hidden"
      />
      <img
        src={BRAND_LOGO_DARK}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="hidden size-full rounded-[inherit] object-contain dark:block"
      />
    </span>
  );
}
