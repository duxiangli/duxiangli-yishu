"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { BookMarked, Plus, X } from "lucide-react";
import { Button, Input, useToast } from "@/components/ui/kit";
import { apiGet, apiPut } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { BookAgentPlaybook, BookPovRule } from "@/lib/ai/agent/v2/types";
import { yanfieldPortal } from "@/lib/ui/portal";

interface PlaybookModalProps {
  open: boolean;
  novelId: string;
  onClose: () => void;
}

const EMPTY_PLAYBOOK: BookAgentPlaybook = {
  version: 1,
  povRule: "unlimited",
  activePovGuard: false,
  styleDos: [],
  styleDonts: [],
  forbiddenTerms: [],
  pinnedDecisions: [],
  updatedAt: "",
};

function TagListEditor({
  label,
  placeholder,
  items,
  onChange,
}: {
  label: string;
  placeholder: string;
  items: string[];
  onChange: (next: string[]) => void;
}) {
  const tr = useT();
  const [draft, setDraft] = React.useState("");

  const add = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!items.includes(trimmed)) onChange([...items, trimmed]);
    setDraft("");
  };

  return (
    <div className="space-y-1.5">
      <div className="text-[11.5px] font-medium text-ink-2">{label}</div>
      <div className="flex min-w-0 items-center gap-2.5">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          className="h-10 min-w-0 flex-1 text-[12px]"
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={!draft.trim()}
          icon={<Plus className="size-3.5 shrink-0" />}
          onClick={add}
          className="h-10 shrink-0 whitespace-nowrap px-3.5"
        >
          {tr("添加")}
        </Button>
      </div>
      {items.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {items.map((item) => (
            <span
              key={item}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-[11px] text-ink"
            >
              <span className="max-w-[220px] truncate">{item}</span>
              <button
                type="button"
                aria-label={tr("删除")}
                onClick={() => onChange(items.filter((x) => x !== item))}
                className="shrink-0 text-ink-3 hover:text-danger"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function PlaybookModal({ open, novelId, onClose }: PlaybookModalProps) {
  const tr = useT();
  const { toast } = useToast();
  const [playbook, setPlaybook] = React.useState<BookAgentPlaybook>(EMPTY_PLAYBOOK);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open || !novelId) return;
    let alive = true;
    setLoading(true);
    void apiGet<{ playbook: BookAgentPlaybook }>(
      `/api/ai/agent/playbook?bookId=${encodeURIComponent(novelId)}`,
    )
      .then((res) => {
        if (alive && res?.playbook) setPlaybook(res.playbook);
      })
      .catch(() => {
        if (alive) setPlaybook(EMPTY_PLAYBOOK);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, novelId]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await apiPut<{ playbook: BookAgentPlaybook }>("/api/ai/agent/playbook", {
        bookId: novelId,
        povRule: playbook.povRule,
        activePovGuard: playbook.activePovGuard,
        styleDos: playbook.styleDos,
        styleDonts: playbook.styleDonts,
        forbiddenTerms: playbook.forbiddenTerms,
        pinnedDecisions: playbook.pinnedDecisions,
      });
      if (res?.playbook) setPlaybook(res.playbook);
      toast({ title: tr("本书编审铁律已保存"), tone: "success" });
      onClose();
    } catch (error) {
      toast({
        title: tr("保存编审铁律失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr("本书编审手册")}
        className="flex max-h-[85vh] w-full max-w-[520px] flex-col overflow-hidden rounded-xl border border-line bg-surface text-ink shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <BookMarked className="size-4 text-accent" />
            <span>{tr("本书编审手册（稳态注入 Zone A）")}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("关闭")}
            className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="scroll-thin space-y-4 overflow-y-auto px-5 py-4 text-[12px]">
          {loading ? (
            <div className="py-6 text-center text-ink-3">{tr("读取中…")}</div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <label className="space-y-1.5">
                  <span className="block text-[11.5px] font-medium text-ink-2">{tr("叙事视角规则")}</span>
                  <select
                    value={playbook.povRule}
                    onChange={(e) =>
                      setPlaybook((p) => ({ ...p, povRule: e.target.value as BookPovRule }))
                    }
                    className="h-10 w-full rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink"
                  >
                    <option value="unlimited">{tr("不限视角")}</option>
                    <option value="limited_third">{tr("第三人称限制视角")}</option>
                    <option value="first_person">{tr("第一人称视角")}</option>
                  </select>
                </label>
                <label className="flex h-10 cursor-pointer items-center gap-2 self-end rounded-md border border-line bg-surface-2/50 px-3 text-[11.5px] text-ink-2">
                  <input
                    type="checkbox"
                    checked={playbook.activePovGuard}
                    onChange={(e) =>
                      setPlaybook((p) => ({ ...p, activePovGuard: e.target.checked }))
                    }
                    className="size-3.5 shrink-0 accent-[var(--accent)]"
                  />
                  <span className="truncate">{tr("单 POV 心理越界快检")}</span>
                </label>
              </div>

              <TagListEditor
                label={tr("文风铁律")}
                placeholder={tr("例如：动作细节优先、对话贴合身份")}
                items={playbook.styleDos}
                onChange={(styleDos) => setPlaybook((p) => ({ ...p, styleDos }))}
              />
              <TagListEditor
                label={tr("绝对禁区")}
                placeholder={tr("例如：禁上帝视角、禁强行说教")}
                items={playbook.styleDonts}
                onChange={(styleDonts) => setPlaybook((p) => ({ ...p, styleDonts }))}
              />
              <TagListEditor
                label={tr("时代违和禁用词")}
                placeholder={tr("例如：赋能、抓手、内卷")}
                items={playbook.forbiddenTerms}
                onChange={(forbiddenTerms) => setPlaybook((p) => ({ ...p, forbiddenTerms }))}
              />
              <TagListEditor
                label={tr("长期编审备注")}
                placeholder={tr("例如：第一卷压低金手指存在感")}
                items={playbook.pinnedDecisions}
                onChange={(pinnedDecisions) => setPlaybook((p) => ({ ...p, pinnedDecisions }))}
              />
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-line px-5 pt-3 pb-3.5">
          <Button size="sm" variant="ghost" onClick={onClose} className="shrink-0 whitespace-nowrap">
            {tr("取消")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            className="shrink-0 whitespace-nowrap"
          >
            {tr("保存编审铁律")}
          </Button>
        </div>
      </div>
    </div>,
    yanfieldPortal(),
  );
}
