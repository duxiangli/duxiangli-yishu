"use client";

/**
 * M3 同步冲突面板：列出数据目录 conflicts/ 工件，查看三方版本与合并预览，
 * 四种解决动作（保留本地/保留远端/采用合并/远端存为副本）；语义见 engine.resolveSyncConflict。
 */
import * as React from "react";
import { TriangleAlert } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, Dialog, Spinner, useToast } from "@/components/ui/kit";
import { apiGet, apiPost } from "@/lib/client/api";
import { useT } from "@/lib/i18n";

interface ConflictSummary { file: string; kind: "novel" | "volume" | "chapter"; id: string; novelId: string; decision: string; at: string; hasMergePreview: boolean }
interface ConflictVersion { updatedAt: string; hash: string; struct: string; content?: string }
interface MergeConflictItem { type: string; field?: string; index?: number; base?: string; local?: string; remote?: string }
interface ConflictDetail { key: string; kind: "novel" | "volume" | "chapter"; id: string; novelId: string; decision: string; at: string; base?: ConflictVersion; local?: ConflictVersion; remote?: ConflictVersion; mergePreview?: string; mergeConflicts?: MergeConflictItem[] }
type Action = "keep-local" | "keep-remote" | "use-merged" | "copy-remote";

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
  const [selected, setSelected] = React.useState<{ file: string; detail: ConflictDetail } | null>(null);
  const [pending, setPending] = React.useState<Action | null>(null);
  const [busy, setBusy] = React.useState(false);

  const refresh = React.useCallback(async () => {
    try {
      const r = await apiGet<{ items: ConflictSummary[] }>("/yanfield/api/sync/conflicts");
      setItems(r.items ?? []);
    } catch {
      setItems([]);
    }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);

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

  const openDetail = async (file: string) => {
    try {
      const detail = await apiGet<ConflictDetail>(`/yanfield/api/sync/conflicts/${encodeURIComponent(file)}`);
      setSelected({ file, detail });
    } catch {
      toast({ title: tr("加载冲突详情失败"), tone: "error" });
    }
  };

  const doResolve = async () => {
    if (!selected || !pending) return;
    setBusy(true);
    try {
      await apiPost(`/yanfield/api/sync/conflicts/${encodeURIComponent(selected.file)}/resolve`, { action: pending });
      toast({ title: tr("冲突已解决，将在下次同步时传导到对端"), tone: "success" });
      setSelected(null);
      setPending(null);
      await refresh();
    } catch (cause) {
      toast({ title: tr("解决冲突失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  if (items === null) return <Card className="p-3.5"><Spinner size="sm" /></Card>;
  return (
    <Card className="space-y-2.5 p-3.5 text-[12px] text-ink" data-testid="sync-conflict-panel">
      <div className="flex items-center gap-1.5 font-medium text-ink">
        <TriangleAlert className="size-4 text-accent" />
        <span>{tr("同步冲突")}</span>
        <Badge tone={items.length ? "danger" : "default"}>{items.length}</Badge>
      </div>
      {items.length === 0 ? (
        <p className="text-[11px] text-ink-3">{tr("暂无同步冲突")}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.file} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2/50 px-2.5 py-2">
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-medium text-ink">{kindLabel(item.kind)} · {item.id}</p>
                <p className="text-[10.5px] text-ink-3">{decisionLabel(item.decision)} · {item.at}{item.hasMergePreview ? ` · ${tr("含合并预览")}` : ""}</p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => void openDetail(item.file)}>{tr("查看与解决")}</Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={selected !== null} onClose={() => { setSelected(null); setPending(null); }} title={tr("同步冲突详情")} width={640}>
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
              <Button size="sm" variant="secondary" onClick={() => setPending("keep-local")}>{actionLabel["keep-local"]}</Button>
              <Button size="sm" variant="secondary" onClick={() => setPending("keep-remote")}>{actionLabel["keep-remote"]}</Button>
              {selected.detail.mergePreview !== undefined ? <Button size="sm" variant="secondary" onClick={() => setPending("use-merged")}>{actionLabel["use-merged"]}</Button> : null}
              {selected.detail.kind === "chapter" && selected.detail.remote?.content !== undefined ? <Button size="sm" variant="secondary" onClick={() => setPending("copy-remote")}>{actionLabel["copy-remote"]}</Button> : null}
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
        onClose={() => setPending(null)}
      />
    </Card>
  );
}
