"use client";

import * as React from "react";
import { CloudRain, Coffee, Play, Sparkles, Square, Waves } from "lucide-react";
import { Badge, Button, Card, Input, Sheet, useToast } from "@/components/ui/kit";
import { openReferenceWindow } from "./ReferenceWindows";
import { useT } from "@/lib/i18n";
import { countWords } from "@/lib/ui/cn";
import type { useAmbientSprint } from "@/lib/ui/use-ambient-sprint";
import { TtsPanel } from "./TtsPanel";
import { ChapterLocksPanel } from "./ChapterLocksPanel";
import { isLocalModeActive } from "@/lib/mobile/hub-connection";

function clock(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function WritingToolsPanel({ open, onClose, novelId, chapterId, chapterTitle, content, ambient, onOpenSpark }: {
  open: boolean;
  onClose: () => void;
  novelId: string;
  chapterId: string;
  chapterTitle: string;
  content: string;
  ambient: ReturnType<typeof useAmbientSprint>;
  onOpenSpark: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const [minutes, setMinutes] = React.useState(25);
  const [target, setTarget] = React.useState(500);
  const words = countWords(content);
  const delta = Math.max(0, words - ambient.startWords);
  const progress = ambient.running ? Math.min(100, Math.round(delta / ambient.targetDelta * 100)) : 0;

  const start = () => {
    ambient.startSprint(minutes, target, words)
    toast({ title: tr("冲刺已开始"), tone: "success" })
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr("写作工具")} width={760} footer={<div className="flex w-full justify-end"><Button variant="primary" size="sm" className="w-full sm:w-auto" onClick={onClose}>{tr("完成")}</Button></div>}>
      <div className="space-y-4">
        <Card className="p-4">
          <div className="flex items-center justify-between gap-2"><h3 className="text-[13px] font-medium text-ink">{tr("氛围与冲刺")}</h3><Badge tone={ambient.running ? "jade" : "default"}>{ambient.running ? clock(ambient.timerSec) : tr("未开始")}</Badge></div>
          <p className="mt-1 text-[11px] leading-5 text-ink-3">{tr("白噪音在本地生成，不下载音频、不请求麦克风。关闭窗口后仍会继续，直到你停止。")}</p>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([
              ["off", tr("关闭"), <Square className="size-4" />],
              ["rain", tr("雨声"), <CloudRain className="size-4" />],
              ["sea", tr("海浪"), <Waves className="size-4" />],
              ["room", tr("书房"), <Coffee className="size-4" />],
            ] as const).map(([value, label, icon]) => (
              <button key={value} type="button" onClick={() => ambient.startSound(value)} className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[11.5px] ${ambient.sound === value ? "border-accent/50 bg-accent/10 text-accent" : "border-line text-ink-2 hover:bg-surface-2"}`}>{icon}{label}</button>
            ))}
          </div>
          {ambient.error ? <p className="mt-2 text-[10.5px] text-danger">{ambient.error}</p> : null}
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="block text-[11px] text-ink-3">{tr("冲刺时长")}<select className="mt-1 h-9 w-full rounded-md border border-line bg-surface px-2 text-[12px] text-ink" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>{[15, 25, 45, 60].map((value) => <option key={value} value={value}>{tr("{count} 分钟", { count: value })}</option>)}</select></label>
            <Input label={tr("目标新增字数")} type="number" min={1} value={String(target)} onChange={(event) => setTarget(Math.max(1, Number(event.target.value) || 1))} />
            <div className="flex items-end"><Button variant="primary" size="md" className="w-full" icon={ambient.running ? <Square className="size-3.5" /> : <Play className="size-3.5" />} onClick={ambient.running ? ambient.stopSprint : start}>{ambient.running ? tr("停止冲刺") : tr("开始冲刺")}</Button></div>
          </div>
          {ambient.running ? (
            <div className="mt-3"><div className="h-2 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-accent transition-all" style={{ width: `${progress}%` }} /></div><p className="mt-1 text-[10.5px] text-ink-3">{tr("已写 {delta} / {target} 字", { delta, target: ambient.targetDelta })}</p></div>
          ) : null}
        </Card>

        {!isLocalModeActive() ? <TtsPanel open={open} onClose={onClose} novelId={novelId} chapterTitle={chapterTitle} content={content} /> : null}

        {!isLocalModeActive() ? <ChapterLocksPanel chapterId={chapterId} active={open} /> : null}

        <Card className="flex items-center justify-between gap-3 p-4">
          <div><h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Sparkles className="size-3.5 text-ink-3" aria-hidden />{tr("闪念收件箱")}</h3><p className="mt-1 text-[11px] text-ink-3">{tr("先收下灵感，之后再整理进正文、章纲或金句库。")}</p></div>
          {/* 按钮单独成列并禁止换行：窄屏下「打开闪念 / 撕离金句」不会再被压成两行 */}
          <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row sm:gap-2">
            <Button variant="secondary" size="sm" className="whitespace-nowrap" onClick={onOpenSpark}>{tr("打开闪念")}</Button>
            <Button variant="ghost" size="sm" className="whitespace-nowrap" onClick={() => openReferenceWindow({ id: "golden:all", kind: "golden", novelId, title: tr("金句参考") })}>{tr("撕离金句")}</Button>
          </div>
        </Card>
      </div>
    </Sheet>
  )
}
