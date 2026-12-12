/**
 * Browser side of the desktop backup handoff.
 *
 * The shell loads the app with #import-backup=<stageId>; this module fetches
 * the staged bytes, parks the File for BackupSection, and opens Settings →
 * Data. The usual preview-and-confirm import flow is unchanged.
 *
 * Electron may apply the initial fragment around DOMContentLoaded, so the
 * consumer is idempotent and also listens for hashchange. The settings open
 * helper queues the request if SettingsDialogHost has not mounted yet.
 */
import { hubFetch } from "@/lib/mobile/hub-connection";
import { BACKUP_EXTENSION } from "@/lib/backup-format";
import { openSettingsDialog } from "@/components/settings/open";

let pending: File | null = null;
let installed = false;
let inFlight: string | null = null;
const consumed = new Set<string>();

/** BackupSection picks this up when the Data section mounts. */
export function takePendingImport(): File | null {
  const file = pending;
  pending = null;
  return file;
}

async function consume(id: string): Promise<void> {
  if (consumed.has(id) || inFlight === id) return;
  inFlight = id;
  consumed.add(id);
  try {
    const response = await hubFetch(`/api/backup/staged/${id}`, { cache: "no-store" });
    if (!response.ok) return;
    const blob = await response.blob();
    const rawName = response.headers.get("x-backup-name");
    const name = rawName ? decodeURIComponent(rawName) : `backup${BACKUP_EXTENSION}`;
    pending = new File([blob], name, { type: "application/octet-stream" });
    openSettingsDialog("data");
  } catch {
    /* The staged file is gone; allow a later retry of the same hash. */
    consumed.delete(id);
  } finally {
    inFlight = null;
  }
}

export function handleBackupHash(): void {
  if (typeof window === "undefined") return;
  const consumeHash = () => {
    const match = window.location.hash.match(/^#import-backup=([A-Za-z0-9-]+)$/);
    if (!match) return;
    const id = match[1];
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch {
      /* ignore */
    }
    void consume(id);
  };
  if (installed) {
    consumeHash();
    return;
  }
  installed = true;
  consumeHash();
  window.addEventListener("hashchange", consumeHash);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", consumeHash, { once: true });
  }
}
