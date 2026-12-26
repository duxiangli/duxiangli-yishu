"use client";

/**
 * M3 同步冲突面板：列出数据目录 conflicts/ 工件，查看三方版本与合并预览，
 * 四种解决动作（保留本地/保留远端/采用合并/远端存为副本）；语义见 engine.resolveSyncConflict。
 */
import * as React from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, Dialog, IconButton, Spinner, useToast } from "@/components/ui/kit";
import { apiGet, apiPost } from "@/lib/client/api";
import { useT } from "@/lib/i18n";

interface ConflictSummary { file: string; kind: "novel" | "volume" | "chapter"; id: string; novelId: string; decision: string; at: string; hasMergePreview: boolean }
interface ConflictVersion { updatedAt: string; hash: string; struct: string; content?: string }
interface MergeConflictItem { type: string; field?: string; index?: number; base?: string; local?: string; remote?: string }
interface ConflictDetail { key: string; kind: "novel" | "volume" | "chapter"; id: string; novelId: string; decision: string; at: string; base?: ConflictVersion; local?: ConflictVersion; remote?: ConflictVersion; mergePreview?: string; mergeConflicts?: MergeConflictItem[] }
type Action = "keep-local" | "keep-remote" | "use-merged" | "copy-remote";

function conflictItemKey(item: { file: string; kind: string; id: string; novelId: string; decision: string }): string {
  return [item.file, item.kind, item.id, item.novelId, item.decision].join("\u0000");
}

function selectedItemKey(selected: { file: string; detail: ConflictDetail }): string {
  return conflictItemKey({
    file: selected.file,
    kind: selected.detail.kind,
    id: selected.detail.id,
    novelId: selected.detail.novelId,
    decision: selected.detail.decision,
  });
}

function parseConflictList(payload: unknown): ConflictSummary[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const items = (payload as { items?: unknown }).items;
  if (!Array.isArray(items)) return null;
  const valid = items.every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    return typeof item.file === "string" && item.file.trim().length > 0 &&
      (item.kind === "novel" || item.kind === "volume" || item.kind === "chapter") &&
      typeof item.id === "string" && typeof item.novelId === "string" &&
      typeof item.decision === "string" && typeof item.at === "string" &&
      typeof item.hasMergePreview === "boolean";
  });
  return valid ? (items as ConflictSummary[]) : null;
}

function isValidConflictVersion(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const version = value as Record<string, unknown>;
  if (typeof version.updatedAt !== "string" || typeof version.hash !== "string" || typeof version.struct !== "string") return false;
  if (version.content !== undefined && typeof version.content !== "string") return false;
  return true;
}

function isValidMergeConflictItem(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (typeof entry.base !== "string" || typeof entry.local !== "string" || typeof entry.remote !== "string") return false;
  if (entry.type === "field") return typeof entry.field === "string" && entry.field.length > 0;
  if (entry.type === "paragraph" || entry.type === "delete-edit") {
    return typeof entry.index === "number" && Number.isInteger(entry.index) && entry.index >= 0;
  }
  return false;
}

function parseConflictDetail(payload: unknown): ConflictDetail | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const detail = payload as Record<string, unknown>;
  if (typeof detail.key !== "string" || detail.key.length === 0) return null;
  if (detail.kind !== "novel" && detail.kind !== "volume" && detail.kind !== "chapter") return null;
  if (typeof detail.id !== "string" || detail.id.length === 0) return null;
  if (typeof detail.novelId !== "string" || detail.novelId.length === 0) return null;
  if (detail.decision !== "conflict" && detail.decision !== "conflict-delete") return null;
  if (typeof detail.at !== "string") return null;
  for (const key of ["base", "local", "remote"] as const) {
    if (detail[key] !== undefined && !isValidConflictVersion(detail[key])) return null;
  }
  if (detail.mergePreview !== undefined && typeof detail.mergePreview !== "string") return null;
  if (detail.mergeConflicts !== undefined) {
    if (!Array.isArray(detail.mergeConflicts) || !detail.mergeConflicts.every(isValidMergeConflictItem)) return null;
  }
  return payload as ConflictDetail;
}

function VersionBlock({ label, version }: { label: string; version?: ConflictVersion }) {
  const tr = useT();
  if (!version) return <p className="text-[11px] text-ink-3">{label}：{tr("缺席（已删除）")}</p>;
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-medium text-ink-2">{label} · {version.updatedAt}</p>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-surface-2 px-2 py-1.5 text-[10.5px] leading-5 text-ink">{version.content ?? version.struct}</pre>
    </div>
  );
}

export function SyncConflictPanel() {
  const tr = useT();
  const { toast } = useToast();
  const [items, setItems] = React.useState<ConflictSummary[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [detailError, setDetailError] = React.useState<{ item: ConflictSummary; message: string } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [selected, setSelected] = React.useState<{ file: string; detail: ConflictDetail } | null>(null);
  const [pending, setPending] = React.useState<Action | null>(null);
  const [busy, setBusy] = React.useState(false);
  const refreshSeqRef = React.useRef(0);
  const detailSeqRef = React.useRef(0);
  const busyRef = React.useRef(false);
  const itemsRef = React.useRef<ConflictSummary[] | null>(null);
  const selectedRef = React.useRef<{ file: string; detail: ConflictDetail } | null>(null);
  const pendingRef = React.useRef<Action | null>(null);
  const trRef = React.useRef(tr);
  trRef.current = tr;
  const toastRef = React.useRef(toast);
  toastRef.current = toast;

  const applyItems = React.useCallback((next: ConflictSummary[] | null) => {
    itemsRef.current = next;
    setItems(next);
  }, []);
  const applySelected = React.useCallback((next: { file: string; detail: ConflictDetail } | null) => {
    selectedRef.current = next;
    setSelected(next);
  }, []);
  const applyPending = React.useCallback((next: Action | null) => {
    pendingRef.current = next;
    setPending(next);
  }, []);
  const clearDetail = React.useCallback(() => {
    detailSeqRef.current += 1;
    applySelected(null);
    applyPending(null);
  }, [applySelected, applyPending]);

  const refresh = React.useCallback(async () => {
    const seq = (refreshSeqRef.current += 1);
    setLoading(true);
    try {
      const payload = await apiGet<unknown>("/yanfield/api/sync/conflicts");
      if (refreshSeqRef.current !== seq) return;
      const next = parseConflictList(payload);
      if (!next) {
        setLoadError(trRef.current("同步冲突响应格式无效"));
        return;
      }
      applyItems(next);
      setLoadError(null);
      setDetailError((current) => {
        if (!current) return null;
        const item = current.item;
        return next.some((entry) => conflictItemKey(entry) === conflictItemKey(item)) ? current : null;
      });
      const currentSelected = selectedRef.current;
      if (currentSelected && !next.some((item) => conflictItemKey(item) === selectedItemKey(currentSelected))) {
        clearDetail();
      }
    } catch (cause) {
      if (refreshSeqRef.current !== seq) return;
      setLoadError(cause instanceof Error ? cause.message : trRef.current("未知错误"));
    } finally {
      if (refreshSeqRef.current === seq) setLoading(false);
    }
  }, [applyItems, clearDetail]);
  React.useEffect(() => {
    void refresh();
    return () => { refreshSeqRef.current += 1; detailSeqRef.current += 1; };
  }, [refresh]);

  const kindLabel = (kind: string) => (kind === "novel" ? tr("作品") : kind === "volume" ? tr("卷") : tr("章节"));
  const decisionLabel = (d: string) => (d === "conflict-delete" ? tr("删除冲突") : tr("内容冲突"));
  const actionLabel: Record<Action, string> = {
    "keep-local": tr("保留本地"),
    "keep-remote": tr("保留远端"),
    "use-merged": tr("采用合并结果"),
    "copy-remote": tr("远端存为副本"),
  };
  const actionDescription: Record<Action, string> = {
    "keep-local": tr("将以本地版本为准，下次同步覆盖远端，确认执行？"),
    "keep-remote": tr("将以远端版本覆盖本地当前内容，确认执行？"),
    "use-merged": tr("将把合并预览写入本地正文，下次同步覆盖远端，确认执行？"),
    "copy-remote": tr("将把远端正文另存为新副本章，原件保留本地版本，确认执行？"),
  };

  const openDetail = async (item: ConflictSummary) => {
    const expectedKey = conflictItemKey(item);
    const seq = (detailSeqRef.current += 1);
    setDetailError(null);
    try {
      const payload = await apiGet<unknown>(`/yanfield/api/sync/conflicts/${encodeURIComponent(item.file)}`);
      if (detailSeqRef.current !== seq) return;
      const latest = itemsRef.current;
      if (!latest || !latest.some((entry) => conflictItemKey(entry) === expectedKey)) return;
      const detail = parseConflictDetail(payload);
      const detailKey = detail ? conflictItemKey({ file: item.file, kind: detail.kind, id: detail.id, novelId: detail.novelId, decision: detail.decision }) : null;
      if (!detail || detailKey !== expectedKey) {
        clearDetail();
        setDetailError({ item, message: trRef.current("同步冲突详情格式无效") });
        toastRef.current({ title: trRef.current("加载冲突详情失败"), tone: "error" });
        return;
      }
      setDetailError(null);
      applySelected({ file: item.file, detail });
      applyPending(null);
    } catch {
      if (detailSeqRef.current !== seq) return;
      clearDetail();
      setDetailError({ item, message: trRef.current("加载冲突详情失败") });
      toastRef.current({ title: trRef.current("加载冲突详情失败"), tone: "error" });
    }
  };

  const closeDetail = () => {
    clearDetail();
  };

  const doResolve = async () => {
    const currentSelected = selectedRef.current;
    const action = pendingRef.current;
    if (!currentSelected || !action || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const expectedKey = selectedItemKey(currentSelected);
    const file = currentSelected.file;
    const refreshSeqAtStart = refreshSeqRef.current;
    try {
      // 解决前实时校验归属：重新拉取列表，过期项零 POST。
      const payload = await apiGet<unknown>("/yanfield/api/sync/conflicts");
      if (refreshSeqRef.current !== refreshSeqAtStart) {
        clearDetail();
        toastRef.current({ title: trRef.current("冲突状态已变更，未执行解决"), tone: "error" });
        return;
      }
      const latest = parseConflictList(payload);
      if (!latest) throw new Error(trRef.current("同步冲突响应格式无效"));
      applyItems(latest);
      setLoadError(null);
      const stillThere = latest.some((item) => conflictItemKey(item) === expectedKey);
      const stillCurrent = selectedRef.current === currentSelected && pendingRef.current === action;
      if (!stillThere || !stillCurrent) {
        clearDetail();
        toastRef.current({ title: trRef.current("冲突状态已变更，未执行解决"), tone: "error" });
        return;
      }
      await apiPost(`/yanfield/api/sync/conflicts/${encodeURIComponent(file)}/resolve`, { action });
      toastRef.current({ title: trRef.current("冲突已解决，将在下次同步时传导到对端"), tone: "success" });
      clearDetail();
      await refresh();
    } catch (cause) {
      toastRef.current({ title: trRef.current("解决冲突失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const errorText = loadError ? tr("同步冲突加载失败：{error}", { error: loadError }) : null;
  const count = items?.length ?? 0;
  return (
    <Card className="space-y-2.5 p-3.5 text-[12px] text-ink" data-testid="sync-conflict-panel">
      <div className="flex items-center gap-1.5 font-medium text-ink">
        <TriangleAlert className="size-4 text-accent" />
        <span>{tr("同步冲突")}</span>
        <Badge tone={count ? "danger" : "default"}>{count}</Badge>
        <span className="ml-auto">
          <IconButton label={tr("刷新同步冲突")} size="sm" onClick={() => void refresh()}>
            <RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          </IconButton>
        </span>
      </div>
      {errorText ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/25 bg-danger/5 px-2.5 py-2 text-[11.5px] leading-5 text-danger">
          <span className="min-w-0 flex-1">{errorText}</span>
          <Button size="sm" variant="secondary" loading={loading} onClick={() => void refresh()}>{tr("重试")}</Button>
        </div>
      ) : null}
      {items === null ? (
        !errorText ? <div className="py-2"><Spinner size="sm" /></div> : null
      ) : items.length === 0 ? (
        !errorText ? <p className="text-[11px] text-ink-3">{tr("暂无同步冲突")}</p> : null
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.file} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2/50 px-2.5 py-2">
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-medium text-ink">{kindLabel(item.kind)} · {item.id}</p>
                <p className="text-[10.5px] text-ink-3">{decisionLabel(item.decision)} · {item.at}{item.hasMergePreview ? ` · ${tr("含合并预览")}` : ""}</p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => void openDetail(item)}>{tr("查看与解决")}</Button>
            </li>
          ))}
        </ul>
      )}
      {detailError ? (
        <div role="alert" data-testid="detail-load-error" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/25 bg-danger/5 px-2.5 py-2 text-[11.5px] leading-5 text-danger">
          <span className="min-w-0 flex-1">{tr("加载冲突详情失败：{error}", { error: detailError.message })}</span>
          <Button size="sm" variant="secondary" onClick={() => void openDetail(detailError.item)}>{tr("重试")}</Button>
        </div>
      ) : null}
      <Dialog open={selected !== null} onClose={closeDetail} title={tr("同步冲突详情")} width={640}>
        {selected ? (
          <div className="space-y-3">
            <p className="text-[11px] text-ink-3">{kindLabel(selected.detail.kind)} · {selected.detail.id} · {decisionLabel(selected.detail.decision)}</p>
            <VersionBlock label={tr("基线版本")} version={selected.detail.base} />
            <VersionBlock label={tr("本地版本")} version={selected.detail.local} />
            <VersionBlock label={tr("远端版本")} version={selected.detail.remote} />
            {selected.detail.mergePreview !== undefined ? (
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-ink-2">{tr("合并预览")}</p>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-accent-soft px-2 py-1.5 text-[10.5px] leading-5 text-ink">{selected.detail.mergePreview}</pre>
              </div>
            ) : null}
            {selected.detail.mergeConflicts?.length ? (
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-ink-2">{tr("冲突明细")}</p>
                <ul className="space-y-1 text-[10.5px] text-ink-2">
                  {selected.detail.mergeConflicts.map((c, i) => (
                    <li key={i} className="rounded-sm bg-surface-2 px-2 py-1">
                      {c.type === "field" ? `${tr("字段冲突")}：${c.field}` : c.type === "delete-edit" ? tr("删除-编辑冲突") : `${tr("段落冲突")} #${(c.index ?? 0) + 1}`}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => applyPending("keep-local")}>{actionLabel["keep-local"]}</Button>
              <Button size="sm" variant="secondary" onClick={() => applyPending("keep-remote")}>{actionLabel["keep-remote"]}</Button>
              {selected.detail.mergePreview !== undefined ? <Button size="sm" variant="secondary" onClick={() => applyPending("use-merged")}>{actionLabel["use-merged"]}</Button> : null}
              {selected.detail.kind === "chapter" && selected.detail.remote?.content !== undefined ? <Button size="sm" variant="secondary" onClick={() => applyPending("copy-remote")}>{actionLabel["copy-remote"]}</Button> : null}
            </div>
          </div>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={pending !== null}
        title={pending ? actionLabel[pending] : ""}
        description={pending ? actionDescription[pending] : ""}
        danger={pending === "keep-remote"}
        loading={busy}
        onConfirm={() => void doResolve()}
        onClose={() => { if (!busyRef.current) applyPending(null); }}
      />
    </Card>
  );
}
