"use client";

import * as React from "react";
import { BookmarkPlus, Check, Mic, MicOff, Pencil, Save, Sparkles, Trash } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, IconButton, Sheet, Textarea, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPatch, apiPost, useApi } from "@/lib/client/api";
import { useLocale, useT } from "@/lib/i18n";
import { useSpeechRecognition } from "@/lib/ui/use-speech-recognition";
import type { AppSettings, SparkNote } from "@/lib/types";

export function SparkInbox({ open, onClose, novelId, chapterId }: { open: boolean; onClose: () => void; novelId?: string | null; chapterId?: string | null }) {
  const tr = useT();
  const locale = useLocale();
  const { toast } = useToast();
  const api = useApi<{ items: SparkNote[] }>(`/api/spark${novelId ? `?novelId=${encodeURIComponent(novelId)}` : ""}`);
  const [text, setText] = React.useState("");
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const [convertingId, setConvertingId] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<SparkNote | null>(null);
  const [voiceUsed, setVoiceUsed] = React.useState(false);
  const speech = useSpeechRecognition(locale === "en" ? "en-US" : "zh-CN");
  const baseText = React.useRef("");

  React.useEffect(() => {
    if (open) void api.refresh()
    else speech.stop()
  }, [open, api.refresh, speech.stop])

  React.useEffect(() => {
    if (!speech.transcript) return
    setText(`${baseText.current}${baseText.current && speech.transcript ? " " : ""}${speech.transcript}`)
    if (!speech.listening) speech.reset()
  }, [speech.transcript, speech.listening, speech.reset])

  const startVoice = () => {
    baseText.current = text
    setVoiceUsed(true)
    speech.start()
  }

  const save = async () => {
    if (!text.trim() || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (editingId) await apiPatch(`/api/spark/${editingId}`, { content: text.trim() })
      else await apiPost("/api/spark", { content: text.trim(), novelId: novelId ?? null, chapterId: chapterId ?? null, source: voiceUsed ? "voice" : "manual" })
      setText("")
      setEditingId(null)
      setVoiceUsed(false)
      await api.refresh()
      toast({ title: tr("闪念已保存"), tone: "success" })
    } catch (error) {
      toast({ title: tr("保存失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" })
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const saveAsSnippet = async (note: SparkNote) => {
    if (convertingId) return;
    setConvertingId(note.id);
    try {
      const settings = await apiGet<AppSettings>("/api/settings")
      const snippet = { id: `gs-spark-${note.id}`, tag: "闪念", text: note.content, createdAt: new Date().toISOString() }
      const existing = settings.goldenSnippets ?? []
      const goldenSnippets = existing.some((item) => item.id === snippet.id) ? existing : [snippet, ...existing].slice(0, 200)
      await apiPatch("/api/settings", { goldenSnippets })
      await apiPatch(`/api/spark/${note.id}`, { status: "converted" })
      await api.refresh()
      toast({ title: tr("已存入金句库"), tone: "success" })
    } catch (error) {
      toast({ title: tr("保存失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" })
    } finally {
      setConvertingId(null);
    }
  }

  const items = (api.data?.items ?? []).filter((note) => note.status === "inbox")

  return (
    <Sheet open={open} onClose={onClose} title={tr("闪念收件箱")} width={720} footer={
      <div className="flex w-full items-center justify-between gap-3">
        <span className="text-[11px] text-ink-3">{tr("灵感先收下，之后再整理进正文或资料。")}</span>
        <Button variant="primary" size="sm" icon={<Save className="size-3.5" />} loading={saving} disabled={!text.trim()} onClick={() => void save()}>{editingId ? tr("保存修改") : tr("保存闪念")}</Button>
      </div>
    }>
      <div className="space-y-4">
        <Card className="p-3">
          <Textarea className="yf-spark-input" value={text} onChange={(event) => setText(event.target.value)} rows={4} maxLength={20000} placeholder={tr("写下一句灵感、一个场景，或还没想好的对话…")} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant={speech.listening ? "danger" : "secondary"} size="sm" icon={speech.listening ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />} disabled={!speech.supported} onClick={speech.listening ? speech.stop : startVoice}>
              {speech.listening ? tr("停止口述") : tr("口述灵感")}
            </Button>
            {editingId ? <Button variant="ghost" size="sm" onClick={() => { setEditingId(null); setText("") }}>{tr("取消编辑")}</Button> : null}
            {speech.error ? <span className="text-[10.5px] text-danger">{speech.error}</span> : null}
            {!speech.supported ? <span className="text-[10.5px] text-ink-3">{tr("当前环境不支持口述识别，可直接输入文字。")}</span> : null}
            {speech.supported ? <span className="text-[10px] text-ink-4">{tr("口述仅在你点击后启用，不会自动发给 AI。")}</span> : null}
          </div>
        </Card>

        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[12px] font-medium text-ink"><Sparkles className="size-3.5 text-ink-3" aria-hidden />{tr("待整理")}</h3>
          <Badge tone="jade">{tr("{count} 条", { count: items.length })}</Badge>
        </div>
        <div className="max-h-[420px] space-y-2 overflow-y-auto scroll-thin">
          {items.map((note) => (
            <Card key={note.id} className="p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap text-[12px] leading-6 text-ink-2">{note.content}</p>
                  <p className="mt-1 text-[10px] text-ink-3">{note.source === "voice" ? tr("口述") : note.source === "import" ? tr("导入") : tr("手动")} · {new Date(note.updatedAt).toLocaleString(locale === "en" ? "en-US" : "zh-CN")}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <IconButton label={tr("编辑闪念")} size="sm" onClick={() => { setEditingId(note.id); setText(note.content) }}><Pencil className="size-3.5" /></IconButton>
                  <IconButton label={tr("存入金句库")} size="sm" disabled={Boolean(convertingId)} onClick={() => void saveAsSnippet(note)}><BookmarkPlus className="size-3.5" /></IconButton>
                  <IconButton label={tr("标记已处理")} size="sm" onClick={() => { void apiPatch(`/api/spark/${note.id}`, { status: "done" }).then(api.refresh) }}><Check className="size-3.5" /></IconButton>
                  <IconButton label={tr("删除闪念")} size="sm" onClick={() => setRemoving(note)}><Trash className="size-3.5" /></IconButton>
                </div>
              </div>
            </Card>
          ))}
          {!items.length ? <p className="py-8 text-center text-[11.5px] text-ink-3">{tr("收件箱是空的。想到什么，先放进来。")}</p> : null}
        </div>
      </div>
      <ConfirmDialog open={Boolean(removing)} title={tr("删除闪念")} description={tr("这条闪念将被删除，无法恢复。")} confirmText={tr("删除")} loading={false} onClose={() => setRemoving(null)} onConfirm={() => { if (removing) void apiDelete(`/api/spark/${removing.id}`).then(api.refresh).finally(() => setRemoving(null)) }} />
    </Sheet>
  )
}
