"use client";

import * as React from "react";
import {
  AlertTriangle,
  BookOpen,
  FileArchive,
  Sparkles,
  Upload,
} from "lucide-react";
import { Badge, Button, Input, Spinner, useToast } from "@/components/ui/kit";
import { apiPost, notifyDataChanged, parseResponse } from "@/lib/client/api";
import { hubFetch } from "@/lib/mobile/hub-connection";
import { useEditorSaveGuard } from "@/lib/editor/navigation";
import { useT } from "@/lib/i18n";
import type {
  ZipAnalysisMode,
  ZipAnalysisPreview,
  ZipAnalyzedItem,
  ZipApplyOverride,
  ZipApplyResult,
  ZipItemCategory,
} from "@/lib/import/zip-types";
import type { Novel } from "@/lib/types";
import { cn, formatWords } from "@/lib/ui/cn";
import type { ImportDialogResult } from "./ImportDialog";

interface ZipProjectImportPanelProps {
  novels: Novel[];
  lockedNovelId?: string;
  defaultTargetMode: "new" | "existing";
  initialFile?: File | null;
  onInitialFileConsumed?: () => void;
  onClose: () => void;
  onImported?: (result: ImportDialogResult) => void;
}

const CATEGORY_OPTIONS: Array<{ value: ZipItemCategory; label: string }> = [
  { value: "chapter", label: "目录与正文" },
  { value: "outline", label: "纲章" },
  { value: "setting", label: "设定" },
  { value: "dossier", label: "档案" },
  { value: "narrative", label: "叙事" },
  { value: "ignore", label: "跳过" },
];

export function ZipProjectImportPanel({
  novels,
  lockedNovelId,
  defaultTargetMode,
  initialFile,
  onInitialFileConsumed,
  onClose,
  onImported,
}: ZipProjectImportPanelProps) {
  const tr = useT();
  const { toast } = useToast();
  const saveGuard = useEditorSaveGuard();
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = React.useState<ZipAnalysisMode>("ai");
  const [analyzing, setAnalyzing] = React.useState(false);
  const [phaseText, setPhaseText] = React.useState("");
  const [applying, setApplying] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<ZipAnalysisPreview | null>(null);
  const [overrides, setOverrides] = React.useState<Record<string, ZipApplyOverride>>({});
  const [filterCat, setFilterCat] = React.useState<ZipItemCategory | "all">("all");
  const [activeItemId, setActiveItemId] = React.useState<string | null>(null);

  const [targetMode, setTargetMode] = React.useState<"new_book" | "merge_book">(
    lockedNovelId ? "merge_book" : defaultTargetMode === "existing" ? "merge_book" : "new_book",
  );
  const [targetBookId, setTargetBookId] = React.useState(lockedNovelId ?? novels[0]?.id ?? "");
  const [bookTitle, setBookTitle] = React.useState("");

  React.useEffect(() => {
    if (!lockedNovelId && !targetBookId && novels.length > 0) {
      setTargetBookId(novels[0].id);
    }
  }, [lockedNovelId, novels, targetBookId]);

  const effectiveItems = React.useMemo(() => {
    if (!preview) return [];
    return preview.items.map((item): ZipAnalyzedItem => {
      const ov = overrides[item.itemId];
      if (!ov) return item;
      return {
        ...item,
        category: ov.category ?? item.category,
        included: ov.included ?? item.included,
        title: ov.title ?? item.title,
        volumeTitle: ov.volumeTitle ?? item.volumeTitle,
        order: ov.order ?? item.order,
      };
    });
  }, [overrides, preview]);

  const counts = React.useMemo(() => {
    const c = { chapter: 0, outline: 0, setting: 0, dossier: 0, narrative: 0, ignore: 0 };
    for (const item of effectiveItems) {
      if (!item.included || item.category === "ignore") c.ignore += 1;
      else c[item.category] += 1;
    }
    return c;
  }, [effectiveItems]);

  const activeTotal = counts.chapter + counts.outline + counts.setting + counts.dossier + counts.narrative;

  const filteredItems = React.useMemo(() => {
    if (filterCat === "all") return effectiveItems;
    return effectiveItems.filter((i) => i.category === filterCat);
  }, [effectiveItems, filterCat]);

  const activeItem = React.useMemo(() => {
    if (!effectiveItems.length) return null;
    return effectiveItems.find((i) => i.itemId === activeItemId) ?? filteredItems[0] ?? effectiveItems[0];
  }, [activeItemId, effectiveItems, filteredItems]);

  const handleAnalyzeFileRef = React.useRef<(file: File) => Promise<void>>(async () => {});
  const consumedFileRef = React.useRef<File | null>(null);

  const handleAnalyzeFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setError(tr("请选择 .zip 格式的书稿工程压缩包"));
      return;
    }
    setAnalyzing(true);
    setError(null);
    setPhaseText(tr("1/3 正在安全解压校验并识别中文编码…"));
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("mode", mode);
      if (targetBookId) form.append("targetBookId", targetBookId);

      const phaseTimer = window.setTimeout(() => {
        setPhaseText(
          mode === "ai"
            ? tr("2/3 目录结构分析完成，正在调用 AI 深度语义识别…")
            : tr("2/3 正在执行纯本地规则目录树与合集拆分…"),
        );
      }, 300);

      let res: ZipAnalysisPreview;
      try {
        const response = await hubFetch("/api/import/zip/analyze", {
          method: "POST",
          body: form,
        });
        res = await parseResponse<ZipAnalysisPreview>(response);
      } finally {
        window.clearTimeout(phaseTimer);
      }

      setPreview(res);
      setOverrides({});
      setFilterCat("all");
      setActiveItemId(res.items[0]?.itemId ?? null);
      setBookTitle(res.summary.suggestedBookTitle || file.name.replace(/\.zip$/i, ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("ZIP 工程包解析失败"));
    } finally {
      setAnalyzing(false);
      setPhaseText("");
    }
  };
  handleAnalyzeFileRef.current = handleAnalyzeFile;

  React.useEffect(() => {
    if (!initialFile || consumedFileRef.current === initialFile) return;
    consumedFileRef.current = initialFile;
    onInitialFileConsumed?.();
    void handleAnalyzeFileRef.current(initialFile);
  }, [initialFile, onInitialFileConsumed]);

  const updateItemOverride = (itemId: string, patch: Partial<ZipApplyOverride>) => {
    setOverrides((prev) => ({
      ...prev,
      [itemId]: { ...(prev[itemId] ?? { itemId }), ...patch },
    }));
  };

  const handleApply = async () => {
    if (!preview || activeTotal === 0 || applying) return;
    if (targetMode === "new_book" && !bookTitle.trim()) {
      setError(tr("请填写新作品书名"));
      return;
    }
    if (targetMode === "merge_book" && !targetBookId) {
      setError(tr("请选择要合入的目标作品"));
      return;
    }

    setApplying(true);
    setError(null);
    try {
      await saveGuard.flush();
      const res = await apiPost<ZipApplyResult>("/api/import/zip/apply", {
        analysisId: preview.analysisId,
        targetMode: lockedNovelId ? "merge_book" : targetMode,
        targetBookId: lockedNovelId ?? (targetMode === "merge_book" ? targetBookId : undefined),
        bookTitle: targetMode === "new_book" ? bookTitle.trim() : undefined,
        overrides: Object.values(overrides),
      });

      notifyDataChanged("novels");
      notifyDataChanged("chapters");
      notifyDataChanged("characters");
      notifyDataChanged("world");
      toast({
        title: tr("ZIP 工程包导入完成"),
        description: tr("已写入 {chapters} 章 · {settings} 设定 · {dossiers} 档案 · {narrative} 叙事", {
          chapters: res.counts.chapters,
          settings: res.counts.settings,
          dossiers: res.counts.dossiers,
          narrative: res.counts.narrative,
        }),
        tone: "success",
      });
      onImported?.({ novelId: res.bookId, chapterIds: [] });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("ZIP 导入落盘失败"));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div data-yf-layout="zip-import" className="min-w-0 space-y-3 overflow-x-hidden">
      {/* 模式切换与上传区 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2/60 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => setMode("ai")}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
              mode === "ai"
                ? "border-accent bg-accent/15 text-accent"
                : "border-line bg-surface text-ink-2 hover:text-ink",
            )}
          >
            <Sparkles className="size-3" />
            <span>{tr("AI 智能分析（推荐）")}</span>
          </button>
          <button
            type="button"
            onClick={() => setMode("rule_only")}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
              mode === "rule_only"
                ? "border-accent bg-accent/15 text-accent"
                : "border-line bg-surface text-ink-2 hover:text-ink",
            )}
          >
            <span>{tr("纯本地规则分析（0 Token）")}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={analyzing}
            icon={<FileArchive className="size-3.5" />}
            onClick={() => inputRef.current?.click()}
          >
            {preview ? tr("重新选择 ZIP") : tr("选择 .zip 工程包")}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleAnalyzeFile(f);
            }}
          />
        </div>
      </div>

      {analyzing ? (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface p-4 text-[12px] text-ink-2">
          <Spinner />
          <span>{phaseText || tr("正在解析 ZIP 工程包…")}</span>
        </div>
      ) : null}

      {error ? (
        <div className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 p-2.5 text-[11.5px] text-danger">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      ) : null}

      {!preview && !analyzing ? (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void handleAnalyzeFile(f);
          }}
          className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-2 bg-surface-2/40 px-4 py-8 text-center"
        >
          <FileArchive className="size-8 text-ink-3" />
          <div className="text-[13px] font-medium text-ink">{tr("拖拽或点击上传小说 .zip 工程包")}</div>
          <p className="max-w-md text-[11.5px] text-ink-3">
            {tr("自动识别目录与章节正文、总纲/卷纲/细纲、世界观设定、角色与实体档案（含多人物合集自动拆分）、叙事与伏笔笔记；支持 GBK/UTF-8 中文文件名自愈与 Markdown 富文本清洗。")}
          </p>
        </div>
      ) : null}

      {preview ? (
        <>
          {/* 5 槽位汇总胶囊 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "all", label: tr("全部 ({count})", { count: effectiveItems.length }) },
                { id: "chapter", label: tr("目录与正文 ({count})", { count: counts.chapter }) },
                { id: "outline", label: tr("纲章 ({count})", { count: counts.outline }) },
                { id: "setting", label: tr("设定 ({count})", { count: counts.setting }) },
                { id: "dossier", label: tr("档案 ({count})", { count: counts.dossier }) },
                { id: "narrative", label: tr("叙事 ({count})", { count: counts.narrative }) },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilterCat(pill.id)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                  filterCat === pill.id
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-line bg-surface text-ink-2 hover:text-ink",
                )}
              >
                {pill.label}
              </button>
            ))}
            {preview.summary.usedAi ? (
              <Badge tone="accent">{tr("AI 语义已增强")}</Badge>
            ) : (
              <Badge>{tr("纯本地规则")}</Badge>
            )}
          </div>

          {preview.warnings.length > 0 ? (
            <div className="rounded-md border border-gold/35 bg-gold/10 px-2.5 py-1.5 text-[11px] text-gold">
              {preview.warnings.slice(0, 3).join("；")}
            </div>
          ) : null}

          {/* 左树右预览 */}
          <div className="grid min-w-0 grid-cols-1 gap-2.5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface-2/30 p-2">
              {filteredItems.map((item) => (
                <div
                  key={item.itemId}
                  onClick={() => setActiveItemId(item.itemId)}
                  className={cn(
                    "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-[11.5px] transition-colors",
                    activeItem?.itemId === item.itemId
                      ? "border-accent/60 bg-accent/10"
                      : "border-transparent bg-surface hover:border-line",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={item.included && item.category !== "ignore"}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateItemOverride(item.itemId, { included: e.target.checked })}
                    className="size-3.5 shrink-0 accent-[var(--accent)]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className="truncate font-medium text-ink">{item.title}</span>
                      {item.lowConfidence ? (
                        <Badge tone="gold" className="shrink-0">{tr("低置信")}</Badge>
                      ) : null}
                    </div>
                    <div className="truncate text-[10px] text-ink-3">
                      {item.sourcePath} · {formatWords(item.wordCount)}
                    </div>
                  </div>
                  <select
                    aria-label={tr("条目分类")}
                    value={item.category}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      updateItemOverride(item.itemId, {
                        category: e.target.value as ZipItemCategory,
                        included: e.target.value !== "ignore",
                      })
                    }
                    className="h-6 shrink-0 rounded border border-line bg-surface px-1 text-[10.5px] text-ink"
                  >
                    {CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {tr(opt.label)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            {/* 右侧结构化预览 */}
            <div className="max-h-64 overflow-y-auto rounded-lg border border-line bg-surface p-2.5 text-[11.5px]">
              {activeItem ? (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="break-words font-semibold text-ink">{activeItem.title}</div>
                      <div className="text-[10px] text-ink-3">{activeItem.reason}</div>
                    </div>
                    <Badge tone="accent">{Math.round(activeItem.confidence * 100)}%</Badge>
                  </div>

                  {activeItem.category === "chapter" ? (
                    <div className="flex items-center gap-1 text-[10.5px] text-ink-2">
                      <BookOpen className="size-3 text-ink-3" />
                      <span>{tr("归属卷：{volume}", { volume: activeItem.volumeTitle || tr("第一卷") })}</span>
                    </div>
                  ) : null}

                  {activeItem.category === "dossier" ? (
                    <div className="space-y-1 rounded-md border border-line bg-surface-2/60 p-2 text-[11px]">
                      {activeItem.fields.identity ? (
                        <div><span className="text-ink-3">{tr("身份：")}</span>{activeItem.fields.identity}</div>
                      ) : null}
                      {activeItem.fields.aliases?.length ? (
                        <div><span className="text-ink-3">{tr("别名：")}</span>{activeItem.fields.aliases.join("、")}</div>
                      ) : null}
                      {activeItem.fields.traits ? (
                        <div><span className="text-ink-3">{tr("性格：")}</span>{activeItem.fields.traits}</div>
                      ) : null}
                      {activeItem.fields.bio ? (
                        <p className="text-ink-2">{activeItem.fields.bio}</p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="whitespace-pre-wrap break-words leading-relaxed text-ink-2">
                      {activeItem.previewText}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-ink-3">{tr("选择左侧条目查看结构化预览")}</p>
              )}
            </div>
          </div>

          {/* 目标作品选择与确认填入 */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {!lockedNovelId ? (
                <select
                  value={targetMode}
                  onChange={(e) => setTargetMode(e.target.value as "new_book" | "merge_book")}
                  className="h-8 w-36 rounded-md border border-line bg-surface px-2 text-[11.5px] text-ink outline-none focus:border-accent"
                >
                  <option value="new_book">{tr("创建为新作品")}</option>
                  <option value="merge_book" disabled={novels.length === 0}>{tr("合入已有作品")}</option>
                </select>
              ) : null}
              {targetMode === "new_book" && !lockedNovelId ? (
                <Input
                  value={bookTitle}
                  onChange={(e) => setBookTitle(e.target.value)}
                  placeholder={tr("新作品书名")}
                  className="h-8 min-w-[160px] flex-1 text-[12px]"
                />
              ) : (
                <select
                  value={lockedNovelId ?? targetBookId}
                  disabled={Boolean(lockedNovelId)}
                  onChange={(e) => setTargetBookId(e.target.value)}
                  className="h-8 min-w-[160px] flex-1 rounded-md border border-line bg-surface px-2 text-[12px] text-ink outline-none focus:border-accent"
                >
                  {novels.map((n) => (
                    <option key={n.id} value={n.id}>{n.title}</option>
                  ))}
                </select>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={onClose} disabled={applying}>
                {tr("取消")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={applying}
                disabled={activeTotal === 0}
                icon={<Upload className="size-3.5" />}
                onClick={() => void handleApply()}
              >
                {tr("确认填入 ({count} 项)", { count: activeTotal })}
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
