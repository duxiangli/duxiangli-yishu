"use client";

import * as React from "react";
import { isSettingsSectionKey, type SettingsSectionKey } from "./sections";
import { SettingsDialog } from "./SettingsDialog";
import {
  OPEN_SETTINGS_EVENT,
  markSettingsHostReady,
  markSettingsHostUnready,
  takeQueuedSettingsSection,
  type OpenSettingsContext,
  type OpenSettingsDetail,
} from "./open";

export { OPEN_SETTINGS_EVENT, openSettingsDialog } from "./open";
export type { OpenSettingsContext, OpenSettingsDetail } from "./open";

interface HostDialogState {
  open: boolean;
  section?: SettingsSectionKey;
  context?: OpenSettingsContext;
}

function resolveSection(value: unknown): SettingsSectionKey | undefined {
  return typeof value === "string" && isSettingsSectionKey(value) ? value : undefined;
}

export function SettingsDialogHost() {
  const [dialog, setDialog] = React.useState<HostDialogState>({ open: false });

  React.useEffect(() => {
    markSettingsHostReady();
    const reveal = (detail: OpenSettingsDetail | undefined) => {
      setDialog({
        open: true,
        section: resolveSection(detail?.section),
        context: detail?.context,
      });
    };
    const staged = takeQueuedSettingsSection();
    if (staged) reveal(staged);
    const listener = (event: Event) => {
      reveal((event as CustomEvent<OpenSettingsDetail | undefined>).detail);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, listener);
    return () => {
      markSettingsHostUnready();
      window.removeEventListener(OPEN_SETTINGS_EVENT, listener);
    };
  }, []);

  return (
    <SettingsDialog
      open={dialog.open}
      section={dialog.section}
      context={dialog.context}
      onClose={() => setDialog((previous) => ({ ...previous, open: false }))}
    />
  );
}

export default SettingsDialogHost;
