import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { BRAND_LOGO_DARK, BRAND_LOGO_LIGHT } from "./brand-assets";

export interface InkstoneMarkProps {
  className?: string;
}

const FRAME = "inline-flex shrink-0 items-center justify-center";
const LIGHT_LAYER = "size-full rounded-[inherit] object-contain dark:hidden";
const DARK_LAYER = "hidden size-full rounded-[inherit] object-contain dark:block";

/**
 * 易书品牌标：深浅两套内联图形，跟随界面 data-theme 自动切换。
 * 图形以 data URI 内嵌，避免在宿主环境中请求 /logo.svg 之类的静态路径。
 */
export function InkstoneMark({ className }: InkstoneMarkProps) {
  const translate = useT();
  const accessibleName = translate("易书");
  const frameClass = cn(FRAME, className);
  return (
    <span role="img" aria-label={accessibleName} className={frameClass}>
      <img src={BRAND_LOGO_LIGHT} alt="" draggable={false} className={LIGHT_LAYER} />
      <img src={BRAND_LOGO_DARK} alt="" aria-hidden="true" draggable={false} className={DARK_LAYER} />
    </span>
  );
}
