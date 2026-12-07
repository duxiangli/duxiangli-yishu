"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  ArchiveRestore,
  Eye,
  EyeOff,
  Pencil,
  Pin,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Badge, Button, IconButton } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { Meme, MemeHistoryCatalogItem } from "@/lib/types";
import { yanfieldPortal } from "@/lib/ui/portal";

export type MemeDetailTarget =
  | { kind: "meme"; meme: Meme }
  | { kind: "catalog"; item: MemeHistoryCatalogItem };

interface MemeDetailPopoverProps {
  target: MemeDetailTarget | null;
  onClose: () => void;
  onInsertPhrase?: (phrase: string, meme?: Meme) => void;
  onImportCatalog?: (item: MemeHistoryCatalogItem) => void;
  onRestoreMeme?: (meme: Meme) => void;
}

export function MemeDetailPopover({
  target,
  onClose,
  onInsertPhrase,
  onImportCatalog,
  onRestoreMeme,
}: MemeDetailPopoverProps) {
  const tr = useT();

  React.useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target, onClose]);

  if (!target || typeof document === "undefined") return null;

  const isMeme = target.kind === "meme";
  const title = isMeme ? target.meme.phrase : target.item.title;
  const era = isMeme ? target.meme.era : target.item.era;
  const summary = isMeme
    ? (target.meme.enrichedCard?.meaning ?? target.meme.summary ?? "")
    : target.item.summary;
  const usageContext = isMeme
    ? (target.meme.enrichedCard?.usageContext ?? "")
    : target.item.usageContext;
  const sampleDialogue = isMeme
    ? (target.meme.enrichedCard?.sampleDialogue ?? "")
    : target.item.sampleDialogue;
  const tags = isMeme
    ? (target.meme.enrichedCard?.genreTags?.length ? target.meme.enrichedCard.genreTags : target.meme.tags)
    : target.item.genreTags;
  const sourceLabel = isMeme ? target.meme.source : tr("内置历史梗精选库");

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-3 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-meme-detail-popover="true"
    >
      <div
        className="w-full max-w-sm rounded-xl border border-line bg-surface p-3.5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="break-words text-[13.5px] font-semibold leading-snug text-ink">
              {title}
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {era ? <Badge tone="accent">{era}</Badge> : null}
              {sourceLabel ? <Badge>{sourceLabel}</Badge> : null}
              {isMeme && target.meme.lifecycle === "archived" ? (
                <Badge tone="gold">{tr("已归档")}</Badge>
              ) : null}
            </div>
          </div>
          <IconButton label={tr("关闭")} size="sm" onClick={onClose}>
            <X className="size-3.5" />
          </IconButton>
        </div>

        <div className="mt-3 space-y-2.5 text-[11.5px] leading-relaxed text-ink-2">
          <div>
            <div className="text-[10.5px] font-medium text-ink-3">{tr("释义与背景")}</div>
            <p className="mt-0.5 break-words text-ink">
              {summary || tr("暂无释义，可点击「AI 提炼」生成写作梗卡。")}
            </p>
          </div>

          {usageContext ? (
            <div>
              <div className="text-[10.5px] font-medium text-ink-3">{tr("适用语境")}</div>
              <p className="mt-0.5 break-words text-ink-2">{usageContext}</p>
            </div>
          ) : null}

          {sampleDialogue ? (
            <div className="rounded-lg border border-line bg-surface-2/70 p-2">
              <div className="text-[10px] font-medium text-ink-3">{tr("台词示例")}</div>
              <p className="mt-0.5 break-words text-[11.5px] italic text-ink">{sampleDialogue}</p>
            </div>
          ) : null}

          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {tags.slice(0, 8).map((tag) => (
                <Badge key={tag}>
                  {tag}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>

        <div className="mt-3.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-line pt-2.5">
          {isMeme && target.meme.lifecycle === "archived" && onRestoreMeme ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<ArchiveRestore className="size-3" />}
              onClick={() => {
                onRestoreMeme(target.meme);
                onClose();
              }}
            >
              {tr("恢复启用")}
            </Button>
          ) : null}
          {!isMeme && !target.item.alreadyImported && onImportCatalog ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus className="size-3" />}
              onClick={() => {
                onImportCatalog(target.item);
                onClose();
              }}
            >
              {tr("加入并启用")}
            </Button>
          ) : null}
          {onInsertPhrase ? (
            <Button
              size="sm"
              variant="primary"
              icon={<Sparkles className="size-3" />}
              onClick={() => {
                onInsertPhrase(title, isMeme ? target.meme : undefined);
                onClose();
              }}
            >
              {tr("插入光标处")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>,
    yanfieldPortal(),
  );
}

interface MemeOverflowMenuProps {
  meme: Meme | null;
  anchorRect: DOMRect | null;
  onClose: () => void;
  onViewDetail: (meme: Meme) => void;
  onTogglePin: (meme: Meme) => void;
  onEdit: (meme: Meme) => void;
  onToggleArchive: (meme: Meme) => void;
  onMute: (meme: Meme) => void;
  onDelete: (meme: Meme) => void;
}

export function MemeOverflowMenu({
  meme,
  anchorRect,
  onClose,
  onViewDetail,
  onTogglePin,
  onEdit,
  onToggleArchive,
  onMute,
  onDelete,
}: MemeOverflowMenuProps) {
  const tr = useT();

  React.useEffect(() => {
    if (!meme) return;
    const closeOnEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const closeOnScroll = () => onClose();
    window.addEventListener("keydown", closeOnEsc);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      window.removeEventListener("keydown", closeOnEsc);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [meme, onClose]);

  if (!meme || !anchorRect || typeof document === "undefined") return null;

  const menuWidth = 148;
  const menuHeight = 200;
  const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, anchorRect.right - menuWidth));
  const top =
    anchorRect.bottom + menuHeight + 8 > window.innerHeight
      ? Math.max(8, anchorRect.top - menuHeight - 4)
      : anchorRect.bottom + 4;

  const isArchived = meme.lifecycle === "archived";

  const itemClass =
    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink";

  return createPortal(
    <div className="fixed inset-0 z-[65]" onClick={onClose}>
      <div
        role="menu"
        data-meme-overflow-menu="true"
        style={{ left, top, width: menuWidth }}
        className="fixed rounded-lg border border-line bg-surface p-1 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onViewDetail(meme);
            onClose();
          }}
        >
          <Eye className="size-3.5 shrink-0 text-ink-3" />
          <span>{tr("查看详情")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onTogglePin(meme);
            onClose();
          }}
        >
          <Pin className="size-3.5 shrink-0 text-ink-3" />
          <span>{meme.pinned ? tr("取消置顶") : tr("置顶保护")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onEdit(meme);
            onClose();
          }}
        >
          <Pencil className="size-3.5 shrink-0 text-ink-3" />
          <span>{tr("编辑")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onToggleArchive(meme);
            onClose();
          }}
        >
          {isArchived ? (
            <ArchiveRestore className="size-3.5 shrink-0 text-ink-3" />
          ) : (
            <Archive className="size-3.5 shrink-0 text-ink-3" />
          )}
          <span>{isArchived ? tr("恢复启用") : tr("移入历史归档")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onMute(meme);
            onClose();
          }}
        >
          <EyeOff className="size-3.5 shrink-0 text-ink-3" />
          <span>{tr("屏蔽此梗")}</span>
        </button>
        <div className="my-1 border-t border-line" />
        <button
          type="button"
          role="menuitem"
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-danger transition-colors hover:bg-danger/10"
          onClick={() => {
            onDelete(meme);
            onClose();
          }}
        >
          <Trash2 className="size-3.5 shrink-0" />
          <span>{tr("删除")}</span>
        </button>
      </div>
    </div>,
    yanfieldPortal(),
  );
}
