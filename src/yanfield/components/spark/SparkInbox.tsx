"use client";

import * as React from "react";
import { BookmarkPlus, Check, Mic, MicOff, Pencil, Save, Sparkles, Trash } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, IconButton, Sheet, Textarea, useToast } from "@/components/ui/kit";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { useLocale, useT } from "@/lib/i18n";
import { useSpeechRecognition } from "@/lib/ui/use-speech-recognition";
import type { SparkNote } from "@/lib/types";
import { mutateGoldenSnippets } from "@/components/settings/golden-snippets-client";
import { normalizeGoldenSnippetEntry, versionedSnippetId } from "@/lib/golden-snippets";

export function SparkInbox({ open, onClose, novelId, chapterId }: { open: boolean; onClose: () => void; novelId?: string | null; chapterId?: string | null }) {
  const tr = useT();
  const locale = useLocale();
  const { toast } = useToast();
  const api = useApi<{ items: SparkNote[] }>(`/api/spark${novelId ? `?novelId=${encodeURIComponent(novelId)}` : ""}`);
  const [text, setText] = React.useState("");
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const editingIdRef = React.useRef<string | null>(null);
  const draftRevRef = React.useRef(0);
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const [convertingId, setConvertingId] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<SparkNote | null>(null);
  const [voiceUsed, setVoiceUsed] = React.useState(false);
  const speech = useSpeechRecognition(locale === "en" ? "en-US" : "zh-CN");
  const baseText = React.useRef("");
  // 口述会话序号 + 编辑对象 + 识别实例身份：切换/取消/关闭/手动输入后旧会话立即失效。
  const voiceSeqRef = React.useRef(0);
  const activeVoiceRef = React.useRef<{ seq: number; editingId: string | null; recognitionId: number } | null>(null);

  const invalidateVoice = React.useCallback(() => {
    voiceSeqRef.current += 1
    const hadActive = activeVoiceRef.current !== null
    activeVoiceRef.current = null
    if (hadActive) {
      speech.cancel()
      speech.reset()
    }
  }, [speech.cancel, speech.reset])

  React.useEffect(() => {
    if (open) void api.refresh()
    else invalidateVoice()
  }, [open, api.refresh, invalidateVoice])

  React.useLayoutEffect(() => {
    if (!speech.transcript) return
    const binding = activeVoiceRef.current
    if (!binding) return
    if (binding.seq !== voiceSeqRef.current) return
    if (binding.editingId !== editingIdRef.current) return
    if (binding.recognitionId === 0 || binding.recognitionId !== speech.transcriptInstance) return
    draftRevRef.current += 1
    setText(`${baseText.current}${baseText.current && speech.transcript ? " " : ""}${speech.transcript}`)
    if (!speech.listening) speech.reset()
  }, [speech.transcript, speech.transcriptInstance, speech.listening, speech.reset])

  const startVoice = () => {
    baseText.current = text
    draftRevRef.current += 1
    setVoiceUsed(true)
    const seq = (voiceSeqRef.current += 1)
    const recognitionId = speech.start()
    activeVoiceRef.current = recognitionId > 0 ? { seq, editingId: editingIdRef.current, recognitionId } : null
  }

  const beginEdit = (note: SparkNote) => {
    invalidateVoice()
    draftRevRef.current += 1
    editingIdRef.current = note.id
    setEditingId(note.id)
    setText(note.content)
    setVoiceUsed(false)
  }

  const cancelEdit = () => {
    invalidateVoice()
    draftRevRef.current += 1
    editingIdRef.current = null
    setEditingId(null)
    setText("")
    setVoiceUsed(false)
  }

  const clearDraft = () => {
    invalidateVoice()
    draftRevRef.current += 1
    editingIdRef.current = null
    setEditingId(null)
    setText("")
    setVoiceUsed(false)
  }

  const save = async () => {
    // 等待最终转写期间禁止保存：按钮禁用 + 函数入口同步守卫（stop 后同 tick 点击也能拦截）。
    if (speech.stopping || speech.isStopping()) return;
    const submittedText = text;
    const submittedEditingId = editingId;
    const submittedRev = draftRevRef.current;
    const submittedVoiceUsed = voiceUsed;
    const content = submittedText.trim();
    if (!content || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (submittedEditingId) await apiPatch(`/api/spark/${submittedEditingId}`, { content })
      else await apiPost("/api/spark", { content, novelId: novelId ?? null, chapterId: chapterId ?? null, source: submittedVoiceUsed ? "voice" : "manual" })
      // 只在成功且草稿仍属于本次提交（目标编辑对象与修订号都未变）时消费；期间切换/继续输入/取消重编均保留。
      if (draftRevRef.current === submittedRev && editingIdRef.current === submittedEditingId) clearDraft();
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
      // 按正文版本建立操作身份：同内容重试幂等复用同 ID，正文改变后得到新 ID，不静默复用旧条目。
      const id = versionedSnippetId(`gs-spark-${note.id}`, note.content);
      const createdAt = note.createdAt || new Date().toISOString();
      const normalized = normalizeGoldenSnippetEntry({ id, tag: "闪念", text: note.content, createdAt });
      if (!normalized) throw new Error(tr("闪念内容为空，无法存入金句库"));
      const truncated = note.content.trim().length > normalized.text.length;
      const settings = await mutateGoldenSnippets({ op: "add", snippet: normalized });
      // 检查实际入库条目：同 ID 已被人工改写/不同内容时不得误报成功或标记已转换。
      const stored = (settings.goldenSnippets ?? []).find((item) => item.id === normalized.id);
      if (!stored || stored.text !== normalized.text || stored.tag !== normalized.tag) {
        throw new Error(tr("金句库中同 ID 条目内容不一致（可能已人工改写），未标记该闪念为已转换"));
      }
      notifyDataChanged("settings");
      // expectedUpdatedAt 防止在途期间原闪念被修改后仍被旧转换结果标记成功。
      await apiPatch(`/api/spark/${note.id}`, { status: "converted", expectedUpdatedAt: note.updatedAt });
      await api.refresh();
      toast(truncated
        ? { title: tr("已存入金句库"), description: tr("正文超过 4000 字，仅前 4000 字已存入金句库"), tone: "success" }
        : { title: tr("已存入金句库"), tone: "success" });
    } catch (error) {
      toast({ title: tr("保存失败"), description: error instanceof Error ? error.message : tr("请稍后再试"), tone: "error" });
    } finally {
      setConvertingId(null);
    }
  }

  const items = (api.data?.items ?? []).filter((note) => note.status === "inbox")

  return (
    <Sheet open={open} onClose={onClose} title={tr("闪念收件箱")} width={720} footer={
      <div className="flex w-full items-center justify-between gap-3">
        <span className="text-[11px] text-ink-3">{tr("灵感先收下，之后再整理进正文或资料。")}</span>
        <Button variant="primary" size="sm" icon={<Save className="size-3.5" />} loading={saving} disabled={!text.trim() || speech.stopping} onClick={() => void save()}>{editingId ? tr("保存修改") : tr("保存闪念")}</Button>
      </div>
    }>
      <div className="space-y-4">
        <Card className="p-3">
          <Textarea className="yf-spark-input" value={text} onChange={(event) => { draftRevRef.current += 1; invalidateVoice(); setText(event.target.value); }} rows={4} maxLength={20000} placeholder={tr("写下一句灵感、一个场景，或还没想好的对话…")} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant={speech.listening ? "danger" : "secondary"} size="sm" icon={speech.listening ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />} disabled={!speech.supported} onClick={speech.listening ? speech.stop : startVoice}>
              {speech.listening ? tr("停止口述") : tr("口述灵感")}
            </Button>
            {editingId ? <Button variant="ghost" size="sm" onClick={cancelEdit}>{tr("取消编辑")}</Button> : null}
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
                  <IconButton label={tr("编辑闪念")} size="sm" onClick={() => beginEdit(note)}><Pencil className="size-3.5" /></IconButton>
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
