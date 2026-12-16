"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { applySurfaceDataset } from "@/lib/ui/theme";
import { yanfieldPortal } from "@/lib/ui/portal";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { useMounted, useOverlayEscape } from "@/components/ui/kit";
import { useVisibleSettingsSections, type SettingsSectionKey } from "./sections";
import { DialogBody, DialogTopBar } from "./settings-dialog-parts";
import { DialogSectionSelect, DialogSectionSidebar } from "./settings-dialog-nav";
import { useSettingsEditor } from "./useSettingsEditor";
import type { OpenSettingsContext } from "./open";

export interface SettingsDialogProps { open: boolean; onClose: () => void; section?: SettingsSectionKey; context?: OpenSettingsContext }

export function SettingsDialog({ open, onClose, section, context }: SettingsDialogProps) {
  const tr = useT();
  const mounted = useMounted();
  const api = useApi<AppSettings>("/api/settings");
  const editor = useSettingsEditor(api.data, (value) => api.setData(value));
  const [active, setActive] = useState<SettingsSectionKey>("providers");
  const sections = useVisibleSettingsSections();
  const bounds = useYanfieldPanelBounds(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(open && mounted, panelRef);

  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [active]);

  useEffect(() => {
    if (open && section) setActive(section);
  }, [open, section]);

  const proseFont = editor.settings?.proseFont;
  useEffect(() => {
    if (proseFont) applySurfaceDataset("proseFont", proseFont);
  }, [proseFont]);

  useOverlayEscape(panelRef, open && mounted, onClose);
  if (!present) return null;

  const frameStyle = bounds
    ? { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, right: "auto" as const, bottom: "auto" as const }
    : { inset: 0 };

  return createPortal(
    <div
      ref={panelRef} {...motion} data-yf-overlay
      className="fixed z-[70] bg-black/35 backdrop-blur-[2px] yf-overlay-motion @container/settings"
      style={frameStyle}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="yf-dialog-motion pointer-events-none flex h-full justify-center @min-[720px]/settings:items-center @min-[720px]/settings:p-6">
        <div
          role="dialog" aria-modal="true" aria-label={tr("设置")}
          className="pointer-events-auto flex h-full w-full flex-col overflow-hidden border-line bg-surface shadow-float @min-[720px]/settings:rounded-xl @min-[720px]/settings:border @min-[720px]/settings:h-[82%] @min-[720px]/settings:max-w-5xl"
        >
          <DialogTopBar editor={editor} onClose={onClose} />
          <div className="flex min-h-0 flex-1 flex-col @min-[720px]/settings:flex-row">
            <DialogSectionSidebar sections={sections} active={active} onSelect={setActive} />
            <DialogSectionSelect sections={sections} active={active} onSelect={setActive} />
            <div
              ref={bodyRef} data-yf-layout="settings"
              className="scroll-thin @container/settings min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 @min-[720px]/settings:px-6 @min-[720px]/settings:py-5"
            >
              <DialogBody
                loading={Boolean(api.loading && !editor.settings)}
                error={api.error ?? null}
                retry={() => void api.refresh()}
                active={active}
                settings={editor.settings}
                update={editor.update}
                saveSettings={editor.saveForBackup}
                novelId={context?.novelId ?? null}
                chapterId={context?.chapterId ?? null}
                onCloseDialog={onClose}
              />
            </div>
          </div>
        </div>
      </div>
    </div>,
    yanfieldPortal(),
  );
}
