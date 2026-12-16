"use client";

import * as React from "react";
import { Save } from "lucide-react";
import { Button, Dialog, Input, Select, Textarea } from "@/components/ui/kit"; import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import { isValidNovelWordGoal, MAX_NOVEL_WORD_GOAL } from "@/lib/novel-goal";
import { GENRES, type Novel } from "@/lib/types"; import { getYanfieldLocale, useT } from "@/lib/i18n";
import { CoverPicker } from "./CoverPicker";

export interface EditNovelDialogProps {
  open: boolean; novel: Novel | undefined; focusField?: "title" | "wordGoal"; onClose: () => void; onSaved: (novel: Novel) => void;
}

interface Form { title: string; subtitle: string; genre: string; synopsis: string; coverKey: string; wordGoal: string; }
const EMPTY: Form = { title: "", subtitle: "", genre: GENRES[0] as string, synopsis: "", coverKey: "ink", wordGoal: "1000000" };
const fromNovel = (novel: Novel | undefined): Form => (novel ? {
  title: novel.title, subtitle: novel.subtitle, genre: novel.genre, synopsis: novel.synopsis, coverKey: novel.coverKey || "ink", wordGoal: String(novel.wordGoal),
} : EMPTY);

/** 作品信息编辑 Dialog：PATCH /api/novels/[novelId]。 */
export function EditNovelDialog({ open, novel, focusField = "title", onClose, onSaved }: EditNovelDialogProps) {
  const tr = useT();
  const [form, setForm] = React.useState<Form>(EMPTY);
  const [saving, setSaving] = React.useState(false); const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Partial<Record<"title" | "wordGoal", string>>>({});
  const loadedId = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!open) { loadedId.current = null; return; }
    const id = novel?.id ?? null;
    if (loadedId.current === id) return;
    loadedId.current = id; setForm(fromNovel(novel)); setError(null); setFieldErrors({}); setSaving(false);
  }, [open, novel]);

  const patch = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((prev) => ({ ...prev, [key]: value })); setError(null);
    if (key === "title" || key === "wordGoal") setFieldErrors((prev) => { const next = { ...prev }; delete next[key as "title" | "wordGoal"]; return next; });
  };

  const submit = async () => {
    if (!novel) return;
    setFieldErrors({}); setError(null);
    const title = form.title.trim();
    if (!title) { setFieldErrors({ title: tr("书名不能为空。") }); return; }
    const goalText = form.wordGoal.trim(); const goal = Number(goalText);
    if (!/^\d+$/.test(goalText) || !isValidNovelWordGoal(goal)) {
      const locale = getYanfieldLocale() === "en" ? "en-US" : "zh-CN";
      setFieldErrors({ wordGoal: tr("目标字数需为 0 至 {max} 的整数；填 0 可不设置。", { max: MAX_NOVEL_WORD_GOAL.toLocaleString(locale) }) });
      return;
    }
    setSaving(true);
    try {
      const updated = await apiPatch<Novel>(`/api/novels/${novel.id}`, { title, subtitle: form.subtitle.trim(), genre: form.genre, synopsis: form.synopsis.trim(), coverKey: form.coverKey, wordGoal: goal });
      notifyDataChanged("novels"); onSaved(updated);
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。")); } finally { setSaving(false); }
  };
  const types = GENRES.map((item) => ({ value: item, label: tr(item) }));

  return (
    <Dialog open={open} onClose={onClose} width={560} title={tr("编辑作品信息")} description={tr("书名、类型、简介、封面底色与全书目标字数会展示在作品信息中。")}
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>{tr("取消")}</Button><Button variant="primary" icon={<Save className="size-4" />} onClick={submit} loading={saving}>{tr("保存修改")}</Button></>}>
      <form className="space-y-3.5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Input id="novel-title" label={tr("书名")} autoFocus={focusField === "title"} maxLength={80} value={form.title} onChange={(event) => patch("title", event.target.value)} placeholder={tr("例如：更漏亭")} error={fieldErrors.title} />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Select label={tr("类型")} value={form.genre} onChange={(event) => patch("genre", event.target.value)} options={types} />
          <Input label={tr("一句话简介")} maxLength={120} value={form.subtitle} onChange={(event) => patch("subtitle", event.target.value)} placeholder={tr("出现在封面与书架上")} />
        </div>
        <Input id="novel-word-goal" label={tr("全书目标字数")} hint={tr("0 表示不设置")} type="number" min={0} max={MAX_NOVEL_WORD_GOAL} step={1000} inputMode="numeric" autoFocus={focusField === "wordGoal"} value={form.wordGoal} onChange={(event) => patch("wordGoal", event.target.value)} error={fieldErrors.wordGoal} />
        <CoverPicker value={form.coverKey} onChange={(coverKey) => patch("coverKey", coverKey)} />
        <Textarea label={tr("作品简介")} rows={4} value={form.synopsis} onChange={(event) => patch("synopsis", event.target.value)} placeholder={tr("这本书讲什么？主角是谁？想写出什么感觉？")} />
        {error ? <p role="alert" className="text-[12px] text-danger">{error}</p> : null}
      </form>
    </Dialog>
  );
}
