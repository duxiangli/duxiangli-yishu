"use client";

import * as React from "react";
import { BookmarkPlus, Sparkles, Trash } from "lucide-react";
import { Button, Card, IconButton, Input, Textarea, useToast } from "@/components/ui/kit";
import { notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { mutateGoldenSnippets } from "./golden-snippets-client";

type UpdateSettings = (patch: Partial<AppSettings>) => void | Promise<boolean>;

function parseForbiddenWords(value: string): string[] {
  return [...new Set(value.split(/[、,，]/).map((word) => word.trim()).filter(Boolean))].slice(0, 200);
}

export function StyleAssetsSection({ settings, update }: { settings: AppSettings; update: UpdateSettings }) {
  const tr = useT();
  const { toast } = useToast();
  const [snippet, setSnippet] = React.useState("");
  const [tag, setTag] = React.useState("");
  const forbiddenWords = settings.styleDna.forbiddenWords;
  const forbiddenSerialized = forbiddenWords.join("、");
  const [forbidden, setForbidden] = React.useState(forbiddenSerialized);
  const [savingSnippet, setSavingSnippet] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const addBusyRef = React.useRef(false);
  const deleteBusyRef = React.useRef(false);
  const pendingAddRef = React.useRef<{ id: string; createdAt: string; text: string; tag: string } | null>(null);
  const snippetRevRef = React.useRef(0);
  const tagRevRef = React.useRef(0);
  const forbiddenRef = React.useRef(forbiddenSerialized);
  const forbiddenDirtyRef = React.useRef(false);
  const forbiddenRevRef = React.useRef(0);
  const forbiddenSubmittedRef = React.useRef<{ rev: number; serialized: string } | null>(null);

  const applyForbidden = React.useCallback((value: string) => {
    forbiddenRef.current = value;
    setForbidden(value);
  }, []);

  // 干净时同步外部最新值（含未修改聚焦对照）；本地草稿 dirty / 已提交待确认版本期间不被刷新覆盖。
  React.useEffect(() => {
    if (forbiddenDirtyRef.current) return;
    if (forbiddenRef.current !== forbiddenSerialized) applyForbidden(forbiddenSerialized);
  }, [forbiddenSerialized, applyForbidden]);

  const commitForbidden = () => {
    const raw = forbiddenRef.current;
    const words = parseForbiddenWords(raw);
    const serialized = words.join("、");
    const currentSerialized = forbiddenWords.join("、");
    if (!forbiddenDirtyRef.current && serialized === currentSerialized) {
      if (raw !== serialized) applyForbidden(serialized);
      return;
    }
    const rev = forbiddenRevRef.current;
    const submitted = { rev, serialized };
    forbiddenSubmittedRef.current = submitted;
    const result = update({ styleDna: { ...settings.styleDna, forbiddenWords: words } }) as unknown;
    const pending = result && typeof (result as Promise<boolean>).then === "function" ? (result as Promise<boolean>) : null;
    if (!pending) return;
    void pending.then((ok) => {
      if (!ok) return;
      // 仅确认对应提交修订：期间如有新输入（rev 变化或提交身份被替换）则保留新草稿。
      if (forbiddenSubmittedRef.current !== submitted || forbiddenRevRef.current !== submitted.rev) return;
      forbiddenSubmittedRef.current = null;
      forbiddenDirtyRef.current = false;
      applyForbidden(submitted.serialized);
    });
  };

  const addSnippet = async () => {
    const rawSnippet = snippet;
    const rawTag = tag;
    const submittedSnippetRev = snippetRevRef.current;
    const submittedTagRev = tagRevRef.current;
    const text = rawSnippet.trim();
    const trimmedTag = rawTag.trim();
    if (!text || addBusyRef.current) return;
    addBusyRef.current = true;
    setSavingSnippet(true);
    try {
      // 同一输入内容的失败重试复用稳定 ID 与 createdAt，服务端按 ID 幂等去重。
      let pending = pendingAddRef.current;
      if (!pending || pending.text !== text || pending.tag !== trimmedTag) {
        pending = { id: `gs-${Date.now()}`, createdAt: new Date().toISOString(), text, tag: trimmedTag };
        pendingAddRef.current = pending;
      }
      await mutateGoldenSnippets({
        op: "add",
        snippet: { id: pending.id, tag: trimmedTag || "金句", text, createdAt: pending.createdAt },
      });
      pendingAddRef.current = null;
      // 按提交时草稿修订身份消费：只有对应输入此后未被编辑过才清空，同文重输/改标签均保留。
      if (snippetRevRef.current === submittedSnippetRev) setSnippet("");
      if (tagRevRef.current === submittedTagRev) setTag("");
      notifyDataChanged("settings");
      toast({ title: tr("已存入金句库"), tone: "success" });
    } catch (error) {
      toast({ title: tr("保存失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" });
    } finally {
      addBusyRef.current = false;
      setSavingSnippet(false);
    }
  };

  const deleteSnippet = async (id: string) => {
    if (deleteBusyRef.current) return;
    deleteBusyRef.current = true;
    setDeletingId(id);
    try {
      await mutateGoldenSnippets({ op: "remove", id });
      notifyDataChanged("settings");
      toast({ title: tr("已删除"), tone: "success" });
    } catch (error) {
      toast({ title: tr("删除失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" });
    } finally {
      deleteBusyRef.current = false;
      setDeletingId(null);
    }
  };

  return (
    <Card className="p-4">
      <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Sparkles className="size-3.5 text-ink-3" aria-hidden />{tr("文风资产")}</h3>
      <p className="mt-1.5 text-[12px] leading-6 text-ink-2">{tr("全局文风 DNA 与私有金句会注入智能体和写作子调用；金句只参考语气与节奏，不会要求模型照抄。")}</p>
      <div className="mt-3 space-y-3">
        <Textarea label={tr("文风 DNA")} rows={3} maxLength={4000} value={settings.styleDna.summary} onChange={(event) => update({ styleDna: { ...settings.styleDna, summary: event.target.value } })} placeholder={tr("例如：短句为主，善用感官物象代写情绪，对话留白，克制心理剖析。")} />
        <Input label={tr("全局禁用词")} value={forbidden} onChange={(event) => { applyForbidden(event.target.value); forbiddenDirtyRef.current = true; forbiddenRevRef.current += 1; forbiddenSubmittedRef.current = null; }} onBlur={commitForbidden} placeholder={tr("用顿号分隔，例如：不禁、不由得、深吸一口气")} />
        <div className="rounded-md border border-line bg-surface-2/40 p-3">
          <div className="flex items-center justify-between gap-2"><h4 className="flex items-center gap-1.5 text-[12px] font-medium text-ink"><BookmarkPlus className="size-3.5 text-ink-3" aria-hidden />{tr("私有金句库")}</h4><BadgeCount count={settings.goldenSnippets.length} /></div>
          <div className="mt-2 grid gap-2 @min-[640px]/settings:grid-cols-[140px_1fr_auto]">
            <Input value={tag} onChange={(event) => { setTag(event.target.value); tagRevRef.current += 1; }} placeholder={tr("标签")} />
            <Input value={snippet} onChange={(event) => { setSnippet(event.target.value); snippetRevRef.current += 1; }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void addSnippet() } }} placeholder={tr("粘贴或写下一句想保留的高光文本")} />
            <Button variant="secondary" size="md" loading={savingSnippet} disabled={!snippet.trim() || savingSnippet} onClick={() => void addSnippet()}>{tr("添加")}</Button>
          </div>
          <div className="mt-2 max-h-52 space-y-1.5 overflow-y-auto scroll-thin">
            {settings.goldenSnippets.map((item) => (
              <div key={item.id} className="flex items-start gap-2 rounded-md bg-surface p-2">
                <div className="min-w-0 flex-1"><span className="text-[10px] text-accent">{tr(item.tag)}</span><p className="mt-0.5 text-[11px] leading-5 text-ink-2">{item.text}</p></div>
                <IconButton label={tr("删除金句")} size="sm" disabled={deletingId === item.id} onClick={() => void deleteSnippet(item.id)}><Trash className="size-3.5" /></IconButton>
              </div>
            ))}
            {!settings.goldenSnippets.length ? <p className="py-3 text-center text-[10.5px] text-ink-3">{tr("还没有金句。可在编辑器选中文字后快速收藏。")}</p> : null}
          </div>
        </div>
      </div>
    </Card>
  )
}

function BadgeCount({ count }: { count: number }) {
  const tr = useT();
  return <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10px] text-accent">{tr("{count} 条", { count })}</span>;
}
