"use client";

import * as React from "react";
import { FileArchive, FileText, TriangleAlert, Upload } from "lucide-react";
import {
  Button,
  Dialog,
  Input,
  Select,
  Spinner,
  useToast,
} from "@/components/ui/kit";
import { apiPost, notifyDataChanged, parseResponse, useApi } from "@/lib/client/api";
import { hubFetch } from "@/lib/mobile/hub-connection";
import { useT } from "@/lib/i18n";
import type { ImportPreviewChapter, ImportPreviewResult } from "@/lib/import/types";
import { MAX_IMPORT_APPLY_TEXT, MAX_IMPORT_FILE } from "@/lib/import/limits";
import type { Novel, Volume } from "@/lib/types";
import { countWords, formatWords } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks";
import { useEditorSaveGuard } from "@/lib/editor/navigation";
import { ZipProjectImportPanel } from "./ZipProjectImportPanel";

interface ImportApplyResponse {
  novel: { id: string; title: string };
  volume?: Volume;
  volumes?: Volume[];
  chapters: { id: string; title: string }[];
  created?: { novels: number; volumes: number; chapters: number };
}

export interface ImportDialogResult {
  novelId: string;
  chapterIds: string[];
  volumeId?: string;
}

interface ImportDialogProps {
  open: boolean;
  onClose: () => void;
  /** 打开时默认导入到新书还是已有作品。 */
  defaultTargetMode?: "new" | "existing";
  /** 编辑器等场景锁定当前作品，只允许向本书追加。 */
  lockedNovelId?: string;
  onImported?: (result: ImportDialogResult) => void;
}

type TargetMode = "new" | "existing";
type VolumeMode = "new" | "existing";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SelectAllBox({
  checked,
  indeterminate,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = React.useRef<HTMLInputElement | null>(null);
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      aria-label={label}
      onChange={onChange}
      className="size-3.5 shrink-0 accent-accent"
    />
  );
}

export function ImportDialog({
  open,
  onClose,
  defaultTargetMode = "existing",
  lockedNovelId,
  onImported,
}: ImportDialogProps) {
  const tr = useT();
  const { toast } = useToast();
  const saveGuard = useEditorSaveGuard();
  const novelsApi = useApi<{ items: Novel[] }>(open ? "/api/novels" : null, [open]);
  const novels = novelsApi.data?.items ?? [];

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = React.useState("");
  const [preview, setPreview] = React.useState<ImportPreviewResult | null>(null);
  const [selected, setSelected] = React.useState<Set<number>>(new Set());
  const [expanded, setExpanded] = React.useState<Set<number>>(new Set());
  const [parsing, setParsing] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [importTab, setImportTab] = React.useState<"manuscript" | "zip_ai">("manuscript");
  const narrow = useMediaQuery("(max-width: 767px)");
  const [pendingZipFile, setPendingZipFile] = React.useState<File | null>(null);
  const [targetMode, setTargetMode] = React.useState<TargetMode>(defaultTargetMode);
  const [selectedNovelId, setSelectedNovelId] = React.useState("");
  const [newTitle, setNewTitle] = React.useState("");
  const [volumeMode, setVolumeMode] = React.useState<VolumeMode>("new");
  const [targetVolumeId, setTargetVolumeId] = React.useState("");
  const [defaultVolumeTitle, setDefaultVolumeTitle] = React.useState("");

  const effectiveTargetMode: TargetMode = lockedNovelId ? "existing" : targetMode;
  const targetNovelId = lockedNovelId || selectedNovelId;
  const volumesApi = useApi<{ items: Volume[] }>(
    open && effectiveTargetMode === "existing" && targetNovelId
      ? `/api/volumes?novelId=${encodeURIComponent(targetNovelId)}`
      : null,
    [open, effectiveTargetMode, targetNovelId],
  );
  const volumes = volumesApi.data?.items ?? [];

  React.useEffect(() => {
    if (!open) return;
    setImportTab("manuscript");
    setPendingZipFile(null);
    setFileName("");
    setPreview(null);
    setSelected(new Set());
    setExpanded(new Set());
    setError(null);
    setTargetMode(lockedNovelId ? "existing" : defaultTargetMode);
    setSelectedNovelId(lockedNovelId ?? "");
    setNewTitle("");
    setVolumeMode("new");
    setTargetVolumeId("");
    setDefaultVolumeTitle("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [open, lockedNovelId, defaultTargetMode]);

  React.useEffect(() => {
    if (!open || lockedNovelId || effectiveTargetMode !== "existing" || selectedNovelId) return;
    if (novels.length > 0) setSelectedNovelId(novels[0].id);
  }, [open, lockedNovelId, effectiveTargetMode, selectedNovelId, novels]);

  React.useEffect(() => {
    setTargetVolumeId("");
    setVolumeMode("new");
  }, [targetNovelId]);

  const selectedItems = React.useMemo(() => {
    if (!preview) return [] as Array<{ chapter: ImportPreviewChapter; index: number }>;
    return preview.chapters
      .map((chapter, index) => ({ chapter, index }))
      .filter((item) => selected.has(item.index));
  }, [preview, selected]);

  const selectedBytes = React.useMemo(() => {
    const encoder = new TextEncoder();
    return selectedItems.reduce((sum, item) => sum + encoder.encode(item.chapter.content).length, 0);
  }, [selectedItems]);

  const groups = React.useMemo(() => {
    if (!preview) return [] as Array<{ title: string; items: Array<{ chapter: ImportPreviewChapter; index: number }> }>;
    const map = new Map<string, Array<{ chapter: ImportPreviewChapter; index: number }>>();
    preview.chapters.forEach((chapter, index) => {
      const title = chapter.volumeTitle || defaultVolumeTitle.trim() || tr("第一卷");
      const list = map.get(title);
      if (list) list.push({ chapter, index });
      else map.set(title, [{ chapter, index }]);
    });
    return [...map.entries()].map(([title, items]) => ({ title, items }));
  }, [preview, defaultVolumeTitle, tr]);

  const overLimit = selectedBytes > MAX_IMPORT_APPLY_TEXT;
  const targetReady = effectiveTargetMode === "new"
    ? Boolean(newTitle.trim())
    : Boolean(targetNovelId) && (volumeMode === "new" || Boolean(targetVolumeId));
  const canImport = Boolean(preview) && selectedItems.length > 0 && !overLimit && targetReady && !parsing;

  const parseFile = async (file: File) => {
    if (file.name.toLowerCase().endsWith(".zip")) {
      setPendingZipFile(file);
      setImportTab("zip_ai");
      return;
    }
    setFileName(file.name);
    setPreview(null);
    setSelected(new Set());
    setExpanded(new Set());
    setError(null);
    if (file.size > MAX_IMPORT_FILE) {
      setError(tr("文件过大，最大支持 31MB"));
      return;
    }
    setParsing(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await hubFetch("/api/import/preview", { method: "POST", body: form });
      const data = await parseResponse<ImportPreviewResult>(response);
      setPreview(data);
      setSelected(new Set(data.chapters.map((_, index) => index)));
      toast({
        title: tr("解析完成"),
        description: tr("识别到 {count} 章", { count: data.total }),
        tone: "success",
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("解析失败，请稍后再试。"));
    } finally {
      setParsing(false);
    }
  };

  const toggleSelected = (index: number) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleGroup = (items: Array<{ index: number }>) => {
    const all = items.every((item) => selected.has(item.index));
    setSelected((previous) => {
      const next = new Set(previous);
      for (const item of items) {
        if (all) next.delete(item.index);
        else next.add(item.index);
      }
      return next;
    });
  };

  const selectAll = () => {
    if (!preview) return;
    setSelected(new Set(preview.chapters.map((_, index) => index)));
  };

  const invertSelection = () => {
    if (!preview) return;
    setSelected((previous) => {
      const next = new Set<number>();
      preview.chapters.forEach((_, index) => {
        if (!previous.has(index)) next.add(index);
      });
      return next;
    });
  };

  const toggleExpanded = (index: number) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const applyImport = async () => {
    if (!canImport || !preview) return;
    setImporting(true);
    setError(null);
    try {
      await saveGuard.flush();
      const chapters = selectedItems.map(({ chapter }) => ({
        title: chapter.title,
        content: chapter.content,
        ...(volumeMode === "new" && chapter.volumeTitle ? { volumeTitle: chapter.volumeTitle } : {}),
      }));
      const applied = effectiveTargetMode === "new"
        ? await apiPost<ImportApplyResponse>("/api/import/apply", {
            newNovel: {
              title: newTitle.trim(),
              genre: "玄幻",
              synopsis: tr("由《{name}》导入", { name: fileName || "TXT" }),
            },
            chapters,
            ...(defaultVolumeTitle.trim() ? { volumeTitle: defaultVolumeTitle.trim() } : {}),
          })
        : await apiPost<ImportApplyResponse>("/api/import/apply", {
            novelId: targetNovelId,
            chapters,
            ...(volumeMode === "existing"
              ? { targetVolumeId }
              : defaultVolumeTitle.trim()
                ? { volumeTitle: defaultVolumeTitle.trim() }
                : {}),
          });

      notifyDataChanged("novels");
      notifyDataChanged("chapters");
      void novelsApi.refresh();
      toast({
        title: tr("导入完成"),
        description: tr("{count} 章已写入《{title}》", { count: applied.chapters.length, title: applied.novel.title }),
        tone: "success",
      });
      onImported?.({
        novelId: applied.novel.id,
        chapterIds: applied.chapters.map((chapter) => chapter.id),
        volumeId: applied.volume?.id,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("导入失败，请稍后再试。"));
    } finally {
      setImporting(false);
    }
  };

  const allSelected = Boolean(preview) && selectedItems.length === (preview?.chapters.length ?? 0);
  const someSelected = selectedItems.length > 0 && !allSelected;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr("导入书稿")}
      description={tr("支持 TXT、Markdown、ZIP、GZ、EPUB、DOCX；先预览并勾选章节，再新建作品或追加到已有卷。")}
      width={760}
      footer={
        importTab === "zip_ai" ? undefined : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={importing}>
              {tr("取消")}
            </Button>
            <Button
              variant="primary"
              loading={importing}
              disabled={!canImport}
              icon={<Upload className="size-3.5" />}
              onClick={() => void applyImport()}
            >
              {tr("导入 {count} 章", { count: selectedItems.length })}
            </Button>
          </>
        )
      }
    >
      <div className="mb-3 flex flex-wrap gap-1.5 border-b border-line pb-2">
        <button
          type="button"
          onClick={() => setImportTab("manuscript")}
          className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            importTab === "manuscript"
              ? "bg-accent/15 text-accent"
              : "text-ink-3 hover:bg-surface-2 hover:text-ink"
          }`}
        >
          {tr("文稿章节导入")}
        </button>
        <button
          type="button"
          onClick={() => setImportTab("zip_ai")}
          className={`hidden items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors md:inline-flex ${
            importTab === "zip_ai"
              ? "bg-accent/15 text-accent"
              : "text-ink-3 hover:bg-surface-2 hover:text-ink"
          }`}
        >
          <FileArchive className="size-3.5" />
          <span>{tr("导入 ZIP 工程包（AI 智能分拣）")}</span>
        </button>
      </div>
      {importTab === "zip_ai" ? (
        <ZipProjectImportPanel
          novels={novels}
          lockedNovelId={lockedNovelId}
          defaultTargetMode={defaultTargetMode}
          initialFile={pendingZipFile}
          onInitialFileConsumed={() => setPendingZipFile(null)}
          onClose={onClose}
          onImported={onImported}
        />
      ) : (
      <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.zip,.gz,.epub,.docx"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void parseFile(file);
          event.target.value = "";
        }}
      />

      <div data-yf-layout="import-dialog" className="min-w-0">
      {!preview && !parsing ? (
        <div
          className="flex cursor-pointer flex-col items-center gap-3 rounded-lg border border-dashed border-line bg-surface-2/40 px-5 py-8 text-center"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files?.[0];
            if (file) void parseFile(file);
          }}
        >
          <span className="flex size-11 items-center justify-center rounded-full bg-surface text-ink-3 shadow-xs">
            <FileArchive className="size-5" aria-hidden />
          </span>
          <div>
            <p className="text-[13px] font-medium text-ink">{narrow ? tr("点击选择文件") : tr("拖放文件到这里，或点击选择")}</p>
            <p className="mt-1 text-[11.5px] leading-5 text-ink-3">
              {tr("支持 .txt / .md / .zip / .gz / .epub / .docx，单文件最大 31MB")}
            </p>
          </div>
          <Button variant="secondary" size="sm" icon={<Upload className="size-3.5" />} onClick={() => fileInputRef.current?.click()}>
            {tr("选择文件")}
          </Button>
        </div>
      ) : null}

      {parsing ? (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2/40 px-4 py-6 text-[12.5px] text-ink-3">
          <Spinner size="sm" />
          {tr("解析中…")}
        </div>
      ) : null}

      {preview ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2/50 px-3 py-2">
            <FileText className="size-4 shrink-0 text-ink-3" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12px] font-medium text-ink">{fileName}</p>
              <p className="mt-0.5 text-[10.5px] text-ink-3">
                {preview.format.toUpperCase()} · {preview.encoding.toUpperCase()} ·{" "}
                {preview.stats.volumes === 1
                  ? tr("共 {count} 章 · 1 卷", { count: preview.total })
                  : tr("共 {count} 章 · {volumes} 卷", { count: preview.total, volumes: preview.stats.volumes })}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
              {tr("重新选择")}
            </Button>
          </div>

          {preview.warnings.length > 0 ? (
            <div className="rounded-md border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11px] leading-5 text-ink-3">
              <p className="flex items-center gap-1 font-medium text-ink-2">
                <TriangleAlert className="size-3" aria-hidden />
                {tr("导入提示")}
              </p>
              <ul className="mt-1 space-y-0.5">
                {preview.warnings.slice(0, 5).map((warning, index) => (
                  <li key={`${warning.code}-${index}`} className="break-words">
                    {tr(warning.message)}
                    {warning.sourcePath ? <span className="text-ink-4"> · {warning.sourcePath}</span> : null}
                  </li>
                ))}
              </ul>
              {preview.warnings.length > 5 ? (
                <p className="mt-1 text-ink-4">{tr("还有 {count} 条提示", { count: preview.warnings.length - 5 })}</p>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <SelectAllBox checked={allSelected} indeterminate={someSelected} label={tr("全选")} onChange={() => (allSelected ? setSelected(new Set()) : selectAll())} />
            <Button variant="ghost" size="sm" onClick={selectAll}>
              {tr("全选")}
            </Button>
            <Button variant="ghost" size="sm" onClick={invertSelection}>
              {tr("反选")}
            </Button>
            <span className="text-[11px] text-ink-3">
              {tr("已选 {selected}/{total} 章", { selected: selectedItems.length, total: preview.total })}
            </span>
            <span className={overLimit ? "ml-auto text-[11px] font-medium text-danger" : "ml-auto text-[11px] text-ink-3"}>
              {tr("正文 {size} / 24MB", { size: formatBytes(selectedBytes) })}
            </span>
          </div>

          <div className="scroll-thin max-h-[38vh] space-y-2 overflow-y-auto pr-1">
            {groups.map((group) => {
              const groupSelected = group.items.filter((item) => selected.has(item.index)).length;
              const groupAll = groupSelected === group.items.length;
              return (
                <section key={group.title} className="rounded-md border border-line/70">
                  <div className="flex items-center gap-2 border-b border-line/60 bg-surface-2/40 px-2.5 py-1.5">
                    <SelectAllBox
                      checked={groupAll}
                      indeterminate={groupSelected > 0 && !groupAll}
                      label={tr("按卷勾选")}
                      onChange={() => toggleGroup(group.items)}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">{group.title}</span>
                    <span className="text-[10.5px] text-ink-3">
                      {tr("{selected}/{total} 章", { selected: groupSelected, total: group.items.length })}
                    </span>
                  </div>
                  <div className="divide-y divide-line/50">
                    {group.items.map(({ chapter, index }) => {
                      const isExpanded = expanded.has(index);
                      return (
                        <div key={`${chapter.sourcePath ?? ""}-${index}`} className="flex items-start gap-2 px-2.5 py-1.5">
                          <input
                            type="checkbox"
                            checked={selected.has(index)}
                            aria-label={tr("选择章节 {title}", { title: chapter.title })}
                            onChange={() => toggleSelected(index)}
                            className="mt-0.5 size-3.5 shrink-0 accent-accent"
                          />
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            aria-expanded={isExpanded}
                            onClick={() => toggleExpanded(index)}
                          >
                            <span className="flex items-baseline gap-2">
                              <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2">{chapter.title}</span>
                              <span className="shrink-0 font-mono text-[10px] text-ink-4">
                                {tr("{words} 字", { words: formatWords(countWords(chapter.content)) })}
                              </span>
                            </span>
                            {isExpanded ? (
                              <span className="mt-1 block max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-sm bg-surface-2/60 p-2 text-[11px] leading-5 text-ink-3">
                                {chapter.content.slice(0, 4000)}
                                {chapter.content.length > 4000 ? "…" : ""}
                              </span>
                            ) : null}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>

          <div className="grid gap-2.5 @min-[520px]/dialog:grid-cols-2">
            {lockedNovelId ? null : (
              <Select
                label={tr("导入到")}
                value={effectiveTargetMode}
                onChange={(event) => {
                  const next = event.target.value === "new" ? "new" : "existing";
                  setTargetMode(next);
                  if (next === "new") setVolumeMode("new");
                }}
                options={[
                  { value: "new", label: tr("新建作品") },
                  { value: "existing", label: tr("已有作品") },
                ]}
              />
            )}
            {effectiveTargetMode === "new" ? (
              <Input
                label={tr("新作品书名")}
                value={newTitle}
                maxLength={80}
                onChange={(event) => setNewTitle(event.target.value)}
                placeholder={tr("例如：夜行录")}
              />
            ) : lockedNovelId ? (
              <div className="rounded-md border border-line bg-surface-2/40 px-3 py-2 text-[12px] text-ink-2">
                {tr("追加到当前作品")}
              </div>
            ) : (
              <Select
                label={tr("目标作品")}
                value={selectedNovelId}
                onChange={(event) => setSelectedNovelId(event.target.value)}
                options={novels.length > 0 ? novels.map((novel) => ({ value: novel.id, label: novel.title })) : [{ value: "", label: tr("还没有作品") }]}
              />
            )}
          </div>

          <div className="grid gap-2.5 @min-[520px]/dialog:grid-cols-2">
            {effectiveTargetMode === "existing" ? (
              <Select
                label={tr("目标卷")}
                value={volumeMode === "existing" ? targetVolumeId : "new"}
                onChange={(event) => {
                  if (event.target.value === "new") {
                    setVolumeMode("new");
                    setTargetVolumeId("");
                    return;
                  }
                  if (event.target.value === "empty") return;
                  setVolumeMode("existing");
                  setTargetVolumeId(event.target.value);
                }}
                options={[
                  { value: "new", label: tr("按文稿分卷新建") },
                  ...(volumes.length > 0
                    ? volumes.map((volume) => ({ value: volume.id, label: tr("追加到「{title}」", { title: volume.title }) }))
                    : [{ value: "empty", label: tr("还没有卷"), disabled: true }]),
                ]}
              />
            ) : null}
            {volumeMode === "new" ? (
              <Input
                label={tr("默认卷名（可选）")}
                hint={tr("仅用于没有分卷的章节")}
                value={defaultVolumeTitle}
                maxLength={60}
                onChange={(event) => setDefaultVolumeTitle(event.target.value)}
                placeholder={tr("导入章节")}
              />
            ) : null}
          </div>

          {overLimit ? (
            <p className="flex items-center gap-1 text-[11.5px] text-danger">
              <TriangleAlert className="size-3" aria-hidden />
              {tr("已勾选章节正文超过 24MB，请减少勾选后重试")}
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="mt-3 flex items-start gap-1 text-[11.5px] leading-5 text-danger">
          <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}
      </div>
      </>
      )}
    </Dialog>
  );
}
