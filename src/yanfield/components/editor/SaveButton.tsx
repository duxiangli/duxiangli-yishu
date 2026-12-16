"use client";

import type { ComponentProps, ReactNode } from "react";
import { Save } from "lucide-react";
import { Button, Tooltip } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";

type SaveButtonProps = {
  disabled?: boolean;
  saving: boolean;
  onSave: () => void;
};

const SAVE_GLYPH: ReactNode = <Save className="size-3.5" aria-hidden />;
const BUTTON_LOOK: Pick<ComponentProps<typeof Button>, "size" | "variant" | "className"> = {
  size: "sm",
  variant: "secondary",
  className: "shrink-0 px-2 text-[12px]",
};

export function SaveButton(props: SaveButtonProps) {
  const translate = useT();
  const hint = translate("保存当前章节（Ctrl/⌘+S）");
  const caption = translate("保存当前章节");
  const trigger = (
    <Button
      {...BUTTON_LOOK}
      icon={SAVE_GLYPH}
      aria-label={caption}
      loading={props.saving}
      disabled={props.disabled ?? false}
      onClick={props.onSave}
    >
      {translate("保存")}
    </Button>
  );
  return <Tooltip label={hint}>{trigger}</Tooltip>;
}
