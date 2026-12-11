"use client";
import * as React from "react";
import { BookOpen, User, MapPin, MapPinned, Bookmark, FolderOpen, Check, ChevronDown, CircleAlert, Loader2, RotateCcw, SplitSquareVertical, Wand2 } from "lucide-react";
import { DiffReview } from "@/components/diff/DiffReview";
import { copyText } from "@/lib/ui/clipboard";
import { entityTone } from "@/lib/ui/entity-tone";
import { AgentProgress } from "./AgentProgress";
import { AgentReply } from "./AgentReply";
import { ThinkingPreview } from "./ThinkingPreview";
import { MaterialPreview } from "@/components/cards/MaterialPreview";
import { Button, ConfirmDialog, Markdown, Sheet, useToast } from "@/components/ui/kit";
import { apiGet, apiPatch, notifyDataChanged, useDataChanged } from "@/lib/client/api";
import { textToInsertHtml, useEditorBridge } from "@/lib/editor/bridge";
import { handToAssistant } from "@/lib/editor/hand-off";
import { countWords, stripHtml } from "@/lib/ui/cn";
import { diffBlocks, diffInline, splitBlocks } from "@/lib/diff/blocks";
import { chapterReviewSections } from "@/lib/editor/agent-review";
import { AGENT_COMMIT_CHANGED, AGENT_UPDATED,broadcastRun,commitAgent,isAgentCommitting,openAgentReview } from "@/lib/ai/agent/client";
import { displayAgentReply } from "@/lib/ai/agent/reply";
import { buildAuditPatchOnlyScenePack, parseAuditAttribution } from "@/lib/ai/agent/audit-attribution";
import { shouldOfferSkipReadPatchCommit } from "@/lib/ai/agent/patch-only-request";
import { diagnoseAiError } from "@/lib/ai/error-diagnosis";
import { agentLinkField, agentLinkKey } from "@/lib/ai/agent/links";
import { ENTITY_LABEL, FIELD_LABEL, isChapterOperation, type AgentChange, type AgentRun, type AgentReference, type AgentThought } from "@/lib/ai/agent/types";
import { t, useT } from "@/lib/i18n";
import { BLUEPRINT_TENSION_LABEL } from "@/lib/types";

const AUDIT_PATCH_ONLY_DISCIPLINE = `【改稿纪律】
1) 每条建议都只通过 propose_text_patch 提交补丁；不要在回复里直接输出修订后的正文（那会被当成续写追加到章节末尾）。
2) anchorQuote 必填：填该段原文中要替换的精确片段，纯正文原文，不要带 [P1] 编号；replacementText 只放修改后的纯小说正文，不要夹杂 Markdown 或修改说明；reason 填一句简短理由。
3) 尽量同时填写 paragraphIndex（对应正文 [P1]、[P2] 编号，从 1 开始），并保证 anchorQuote 确实出自该段。
4) 不要整章重写，不要改动报告未提到的事实与锁金句；确实无法定位的条目直接跳过并在回复中说明，不要硬改。
5) 【因果反推自检】每次调用 propose_text_patch 修改人物对白、反应或推论前，必须反推：仅凭该角色当下目击与已知信息（不开上帝视角），正常人能否自然得出该结论？若推不出，禁止提交该补丁。
6) 【禁止套壳硬拗，允许主动跳过】严禁为了迁就局部数字或硬保原句骨架，编造违背生活常识的强行圆场；若某条诊断的局部改写必然导致因果断裂，或存在互斥多方案且作者未指定取舍，必须跳过该条，并在最终总结中简要列出未改条目与需作者拍板的前提。
7) 【紧邻前章禁复述 / 禁补丁腔】严禁在当前章用长段旁白复述紧邻上一章（N-1 章）已经正面演出的情节；严禁出现「早在……之时就」「众人/满船亲眼瞧见」「其实先前早已……」这类替读者背不在场证明的解释性补丁腔，也禁止用破折号硬塞注脚。若确需承接前章人物或场景，只允许用极短定语或自然动作一笔带过（如「王疤脸留下的那两个表亲」），且必须严格沿用前章已用器物、称谓与术语（前章用「搭板」则严禁擅改为「跳板」）。拿不准前章是否已演出时，先读上一章最新正文确认，不得凭旧摘要或旧记忆档案下判断。
8) 【行文减法与去 AI 强调】减法优先，把事写平：只改错漏的事实、数字或因果，不得借机润色加戏或凭空拉长句子，改完先做减法删冗余修饰。禁加重副词与全称叠词（约束旁白与动作描写）：动词、数量词和转折前避免替读者使劲的加重词（生生/硬生生/活生生/死死/狠狠/重重/硬是/彻底/足足/整整/竟然/居然/竟/堪堪/早已/立刻）与全称叠词（句句/字字/寸寸/一寸寸/步步/声声）；自检标准是遮掉该词后动作、数字或事实没有缺损就删，人物对白里合乎身份的自然口语不强删。禁凹造型微动作与假狠话：禁用「缩了半寸/顿了半拍/指节发白/喉结滚动/扯了扯嘴角」类镜头微表情充数，禁造工整对仗的警句狠话、禁句中解释性破折号插播背景、禁段尾点题升华句。`;

const entityIcons = { character: User, location: MapPinned, world: MapPin, foreshadow: Bookmark };

function display(value:unknown):string {
  if(value===null||value===undefined||value==="") return t("未填写");
  if(Array.isArray(value)) return value.map(v=>typeof v==="string"?v:JSON.stringify(v)).join("\n");
  return typeof value==="object"?JSON.stringify(value,null,2):String(value);
}
function displayTension(value: unknown): string {
  return value === "low" || value === "medium" || value === "high" ? t(BLUEPRINT_TENSION_LABEL[value]) : display(value);
}
function displayScenes(value:unknown):string {
  if(!Array.isArray(value)||!value.length)return t("未填写");
  return value.map((item,index)=>{
    const scene=item as Partial<import("@/lib/types").ScenePlan>|null;
    const details=[
      scene?.summary,
      scene?.purpose && `${t("场景目的")} · ${scene.purpose}`,
      Array.isArray(scene?.characters) && scene.characters.length && `${t("角色")} · ${scene.characters.join(t("、"))}`,
      scene?.location && `${t("地点")} · ${scene.location}`,
      scene?.emotion && `${t("情绪")} · ${scene.emotion}`,
    ];
    return [scene?.title||t("场景 {index}",{index:index+1}),...details.filter(Boolean)].join("\n");
  }).join("\n\n");
}
function evidenceLabel(run:AgentRun,e:NonNullable<AgentChange["evidence"]>[number]):string {
  if(!e.candidate)return t("已有正文");
  const source=run.changes.find(c=>c.id===e.sourceId);
  if(source?.state==="applied")return stripHtml(String(source.saved?.content??source.after.content??"")).includes(e.quote)?t("本轮正文"):t("未采用的候选正文");
  if(stripHtml(String(source?.before?.content??"")).includes(e.quote))return t("已有正文");
  if(source?.state==="reverted")return t("已撤回正文");
  if(source?.state==="rejected")return t("已丢弃正文");
  return t("待确认正文");
}
export function FieldChange({before,after,format=display,wholeValue=false}:{before:unknown;after:unknown;format?:(value:unknown)=>string;wholeValue?:boolean}) {
  const tr=useT();
  const original = format(before);
  const updated = format(after);
  const segments = wholeValue
    ? [{ type: "del", text: original }, { type: "add", text: updated }]
    : diffInline(original, updated);
  return <div className="space-y-1.5 text-[12px] leading-[1.85]">
    <div className="whitespace-pre-wrap break-words rounded-md border-l-2 border-danger/25 bg-danger/[0.035] px-2.5 py-2 text-ink-3"><span className="mr-2 text-[10px] text-danger">{tr("原")}</span>{segments.filter(x=>x.type!=="add").map((s,i)=><span key={i} className={s.type==="del"?"bg-danger/10 text-danger line-through":""}>{s.text}</span>)}</div>
    <div className="whitespace-pre-wrap break-words rounded-md border-l-2 border-jade/35 bg-jade/[0.035] px-2.5 py-2 text-ink-2"><span className="mr-2 text-[10px] text-jade">{tr("改")}</span>{segments.filter(x=>x.type!=="del").map((s,i)=><span key={i} className={s.type==="add"?"bg-jade/15 text-jade":""}>{s.text}</span>)}</div>
  </div>;
}
export function AgentRunCard({runId,novelId,initial,thought,liveReply,streaming,disabled=false,onContinue}:{runId:string;novelId:string;initial?:AgentRun;thought?:AgentThought;liveReply?:string;streaming?:boolean;disabled?:boolean;onContinue?:(text:string, runId:string, options?:{patchOnly?:boolean;skipReadTools?:boolean;autoSend?:boolean;scenePackText?:string;chapterId?:string|null;originalPrompt?:string})=>void}) {
  const [run,setRun]=React.useState<AgentRun|undefined>(initial);
  const [error,setError]=React.useState("");
  const [expanded,setExpanded]=React.useState<string|null>(null);
  const [expandedMaterial,setExpandedMaterial]=React.useState<string|null>(null);
  const [confirmation,setConfirmation]=React.useState<{ op: "delete" | "discard"; changes: AgentChange[] } | null>(null);
  const materialDetailsId=React.useId();
  const materialButtons=React.useRef<Record<string,HTMLButtonElement|null>>({});
  const chapterActionButtons=React.useRef<Record<string,HTMLButtonElement|null>>({});
  const [picked,setPicked]=React.useState<Record<string,boolean>>({});
  const [fields,setFields]=React.useState<Record<string,string[]>>({});
  const [localBusy,setBusy]=React.useState(false);
  const [saving,setSaving]=React.useState(()=>isAgentCommitting(runId));
  const [recordOpen,setRecordOpen]=React.useState(false);
  const [recordTab,setRecordTab]=React.useState<"steps"|"sources">("steps");
  const [compareReview,setCompareReview]=React.useState<{scope:"selection"|"chapter";beforeHtml:string;afterHtml:string}|null>(null);
  const busy=localBusy||saving;
  const bridge=useEditorBridge(),{toast}=useToast();
  const tr=useT();
  const running=run?.status==="running";
  const validationStopped=run?.stoppedOnValidation || run?.summary.startsWith("同一条改动连续两次没有通过校验");
  const summary=displayAgentReply(validationStopped ? "" : run?.summary??"").split("\n").map(line=>tr(line)).join("\n");
  const liveText = liveReply?.trimStart() ?? "";
  const reply = liveText || (!running || run?.answering ? summary : "");
  const completedThoughts = React.useMemo(() => run?.thoughts?.map(entry => entry.text.trim()).filter(Boolean).join("\n\n") ?? "", [run?.thoughts]);
  const thinking = Boolean(streaming && running && (thought || (!run.steps.length && !completedThoughts && !reply)));
  const settled=!running;
  const receive=React.useCallback((value:AgentRun)=>setRun(current=>!current||current.id!==value.id||value.updatedAt>=current.updatedAt?{...value}:current),[]);
  const refresh=React.useCallback(()=>{void apiGet<AgentRun>(`/api/ai/agent/${runId}?novelId=${encodeURIComponent(novelId)}`).then(receive).catch(e=>setError(e.message));},[runId,novelId,receive]);
  React.useLayoutEffect(()=>{if(initial)receive(initial);},[initial,receive]);
  React.useEffect(()=>{if(!initial)refresh();},[initial,refresh]);
  React.useEffect(()=>{
    const listen=(event:Event)=>{const value=(event as CustomEvent<AgentRun>).detail;if(value.id===runId)receive(value);};
    window.addEventListener(AGENT_UPDATED,listen);return()=>window.removeEventListener(AGENT_UPDATED,listen);
  },[runId,receive]);
  React.useEffect(()=>{
    const listen=()=>setSaving(isAgentCommitting(runId));
    listen();
    window.addEventListener(AGENT_COMMIT_CHANGED,listen);
    return()=>window.removeEventListener(AGENT_COMMIT_CHANGED,listen);
  },[runId]);
  useDataChanged(refresh,["agent"]);
  React.useEffect(()=>{if(run?.status!=="running"||disabled)return;const timer=window.setInterval(refresh,1500);return()=>window.clearInterval(timer);},[run?.status,disabled,refresh]);
  const mutate=async(action:()=>Promise<AgentRun>)=>{
    if(busy)return;setBusy(true);setError("");
    try{const result=await action();setRun(result);broadcastRun(result);}
    catch(e){const text=e instanceof Error?e.message:tr("操作失败");setError(text);toast({title:tr("改动未应用"),description:text,tone:"error"});}
    finally{setBusy(false);}
  };
  if(!run)return <div className="mt-3 text-[12px] text-ink-3">{error||tr("正在读取任务…")}{error?<Button size="sm" onClick={refresh}>{tr("重试")}</Button>:null}</div>;
  const pending=run.changes.filter(c=>c.state==="pending");
  const ordinaryPending = pending.some(change => !isChapterOperation(change));
  const showBatchApply = ordinaryPending || pending.length > 1;
  const applied=run.changes.filter(c=>c.state==="applied");
  const live=run.changes.filter(c=>c.state!=="rejected"&&c.state!=="reverted");
  const materials=live.filter(c=>c.kind!=="chapter");
  const chapters=live.filter(c=>c.kind==="chapter");
  const discussion = run.status==="complete" && !run.changes.length && !run.error;
  const isBlocked = (change: AgentChange) => Boolean(
    (change.chapterDirectory?.kind === "delete" && change.chapterDirectory.blockers.length) ||
    (change.chapterPair?.kind === "merge" && change.chapterPair.blockers.length),
  );
  const isPicked=(change:AgentChange)=>!isBlocked(change) && (picked[change.id]??!change.evidence?.length);
  const apply=(changes:AgentChange[])=>mutate(async()=>{
    const result=await commitAgent(run,{selections:changes.map(c=>({id:c.id,fields:fields[c.id]}))},bridge);
    const chapter=result.changes.find(c=>changes.some(selected=>selected.id===c.id)&&c.kind==="chapter"&&c.op!=="delete"&&c.state==="applied");
    const id=chapter?.appliedId||chapter?.targetId;
    if(id)window.dispatchEvent(new CustomEvent("yanfield:agent-navigate",{detail:{kind:"chapter",id}}));
    return result;
  });
  const selected=pending.filter(isPicked);
  const reviewMaterial=materials.find(c=>c.id===expandedMaterial);
  const applySelection=(changes:AgentChange[])=>{
    if(changes.some(c=>c.op==="delete" || c.chapterPair?.kind === "merge"))setConfirmation({op:"delete",changes});
    else void apply(changes);
  };
  const navigateTo=(kind:AgentReference["kind"],id:string)=>{
    window.dispatchEvent(new CustomEvent("yanfield:agent-navigate",{detail:{kind,id,novelId:run.novelId}}));
  };
  const openTarget=(target:AgentReference & {changeId?:string})=>{
    const candidate=run.changes.find(c=>c.id===(target.changeId||target.id));
    if (candidate && isChapterOperation(candidate)) {
      setRecordOpen(false);
      window.requestAnimationFrame(() => chapterActionButtons.current[candidate.id]?.focus());
      return;
    }
    if(candidate && (!candidate.appliedId||candidate.op==="delete")){
      if(candidate.kind==="chapter"){openAgentReview(run,candidate.id);return;}
      if(!materials.includes(candidate))return;
      setRecordOpen(false);
      setExpandedMaterial(candidate.id);
      window.requestAnimationFrame(()=>materialButtons.current[candidate.id]?.focus());
      return;
    }
    navigateTo(target.kind,candidate?.appliedId||target.id);
  };
  const chapterCard=(c:AgentChange)=>{
    const isPending=c.state==="pending";
    const afterWords=countWords(String(c.after.content||""));
    const beforeWords=c.before?countWords(String(c.before.content||"")):0;
    const delta=beforeWords?afterWords-beforeWords:afterWords;
    return <div key={c.id} className="border-t border-line/70 px-4 py-4">
      <div className="flex items-center gap-2">
        {isPending?<input aria-label={tr("选择{title}",{title:c.title})} type="checkbox" checked={isPicked(c)} disabled={busy||running||disabled} onChange={e=>setPicked(p=>({...p,[c.id]:e.target.checked}))}/>:<Check className="size-3 text-jade"/>}
        <button type="button" className="min-w-0 flex-1 truncate text-left font-serif text-[16px] tracking-[0.035em] text-ink" onClick={()=>setExpanded(expanded===c.id?null:c.id)}>{c.title||tr("章节正文")}</button>
        <span className="shrink-0 text-[10px] text-ink-3">{c.state==="applied"?tr("已应用"):c.state==="reverted"?tr("已撤回"):c.state==="rejected"?tr("已丢弃"):beforeWords?tr("修改"):tr("新建")}</span>
      </div>
      <div className="my-2 flex items-center justify-between text-[10px] text-ink-4">
        <span>{run.model}</span>
        <span className="tabular-nums">{beforeWords?tr("{before} → {after} 字",{before:beforeWords,after:afterWords}):tr("{count} 字",{count:afterWords})}{beforeWords?tr("（{delta}）",{delta:`${delta>0?"+":""}${delta}`}):""}</span>
      </div>
      <p className={`whitespace-pre-wrap font-serif text-[14px] leading-[2] text-ink-2 ${expanded===c.id?"":"line-clamp-5"}`}>{stripHtml(String(c.after.content||""))}</p>
      <button type="button" className="my-2 flex w-full items-center justify-center gap-1 text-[11px] text-ink-3" onClick={()=>setExpanded(expanded===c.id?null:c.id)}><ChevronDown className="size-3"/>{expanded===c.id?tr("收起"):tr("展开全文")}</button>
      {c.state==="applied"?<Button className="w-full justify-center border-accent/20 bg-accent/5 py-2 text-accent hover:bg-accent/10" size="sm" variant="secondary" icon={<BookOpen className="size-3"/>} disabled={running||busy||disabled} onClick={()=>openTarget({kind:"chapter",id:c.appliedId||c.targetId||c.id,title:c.title,changeId:c.id})}>{tr("打开正文 · 继续编辑")}</Button>:null}
      <Button className="mt-1 w-full justify-center" size="sm" variant={isPending ? "secondary" : "ghost"} disabled={running||busy||disabled} onClick={()=>openAgentReview(run,c.id)}>{isPending?tr("在正文中审阅改动"):tr("查看历史改动")}</Button>
    </div>;
  };
  const chapterActionCard = (c: AgentChange) => {
    const split = c.chapterSplit;
    const action = c.chapterDirectory;
    const pair = c.chapterPair;
    const batch = c.chapterBatch;
    const pending = c.state === "pending";
    const blocked = isBlocked(c);
    const label = split ? tr("拆章 · {title}", { title: c.title })
      : batch ? tr("批量整理章节")
      : pair?.kind === "merge" ? tr("合并章节")
      : pair?.kind === "transfer" ? tr("跨章移动段落")
      : action?.kind === "delete" ? tr("准备删除章节「{title}」", { title: c.title })
      : action?.kind === "move" ? tr("移动章节「{title}」", { title: c.title })
      : tr("重命名章节「{title}」", { title: c.title });
    const nextTitle = typeof c.after.title === "string" ? c.after.title : null;
    return <div key={c.id} className="space-y-2 border-t border-line/70 px-4 py-4 text-[12px]">
      <div className="flex items-center gap-2">
        {pending && showBatchApply ? <input type="checkbox" aria-label={tr("选择{title}", { title: c.title })} checked={isPicked(c)} disabled={busy || running || disabled || blocked} onChange={event => setPicked(value => ({ ...value, [c.id]: event.target.checked }))} /> : null}
        <span className="min-w-0 flex-1 break-words font-medium">{label}</span>
        {!pending ? <span className="shrink-0 text-ink-3">{tr(c.state === "applied" ? "已应用" : c.state === "reverted" ? "已撤回" : "已丢弃")}</span> : null}
      </div>
      {split ? <>
        <p className="break-words text-ink-3">{tr(split.existing ? "截短原章，保留已有章节「{title}」并放在原章之后。" : "截短原章，并在其后插入新章「{title}」。", { title: split.title })}</p>
        <details className="space-y-2">
          <summary className="cursor-pointer text-accent">{tr("查看拆章正文")}</summary>
          <p className="text-ink-3">{tr("原章保留的正文")}</p>
          <div className="scroll-thin max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 p-2 font-serif">{stripHtml(String(c.after.content))}</div>
          <p className="text-ink-3">{split.existing ? tr("已有后半章的正文") : tr("移到下一章的正文")}</p>
          <div className="scroll-thin max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 p-2 font-serif">{stripHtml(split.existing?.content ?? split.content)}</div>
        </details>
      </> : null}
      {batch ? <>
        {batch.orderBefore.some((entry, index) => entry.id !== batch.orderAfter[index].id) ? (
          <details className="space-y-2">
            <summary className="cursor-pointer text-accent">{tr("查看目录顺序")}</summary>
            <p className="text-ink-3">{tr("原顺序")}</p>
            <ol className="list-decimal space-y-1 pl-5">{batch.orderBefore.map(entry => <li key={entry.id} className="break-words">{batch.titles[entry.id]}</li>)}</ol>
            <p className="text-ink-3">{tr("新顺序")}</p>
            <ol className="list-decimal space-y-1 pl-5">{batch.orderAfter.map(entry => <li key={entry.id} className="break-words">{batch.entries.find(edit => edit.before.id === entry.id)?.after.title ?? batch.titles[entry.id]}</li>)}</ol>
          </details>
        ) : null}
        {batch.entries.map(entry => <details key={entry.before.id} className="space-y-1">
          <summary className="cursor-pointer break-words text-accent">{entry.before.title}</summary>
          {entry.after.title !== undefined ? <p className="break-words">{tr("新标题为「{title}」。", { title: entry.after.title })}</p> : null}
          {entry.after.summary !== undefined ? <FieldChange before={entry.before.summary} after={entry.after.summary} wholeValue /> : null}
          {entry.proseBase !== undefined ? <div className="scroll-thin max-h-44 space-y-2 overflow-y-auto">
            {diffBlocks(entry.before.content, entry.proseBase).items.map(block => <FieldChange key={block.id} before={block.beforeText} after={block.afterText} />)}
          </div> : null}
          {entry.duplicateIn ? <>
            <p className="text-ink-3">{tr("截去 {count} 段重复章尾，原文已保留在「{title}」。", { count: entry.removedBlocks, title: entry.duplicateIn?.title })}</p>
            <div className="scroll-thin max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 p-2 font-serif">{stripHtml(entry.removedText ?? entry.before.content.slice(entry.after.content?.length))}</div>
          </> : null}
          {entry.transitions?.start ? <p className="break-words">{tr("章首过渡：{text}", { text: entry.transitions.start })}</p> : null}
          {entry.transitions?.end ? <p className="break-words">{tr("章尾过渡：{text}", { text: entry.transitions.end })}</p> : null}
        </details>)}
      </> : null}
      {pair ? <>
        <p className="break-words text-ink-3">{tr(pair.kind === "merge"
          ? "把「{second}」接到「{first}」末尾，合并后移除「{second}」。"
          : "从「{first}」移出段落，并插入「{second}」。", { first: c.title, second: pair.second.title })}</p>
        {pair.kind === "merge" && pair.firstLinks.length > 0 ? <p className="text-ink-3">{tr("前章保留这些关联，档案会标记为待更新。{items}", { items: pair.firstLinks.map(item => tr(item)).join(tr("、")) })}</p> : null}
        {pair.kind === "merge" && blocked ? <p className="text-danger">{tr("后章的这些关联需要先处理。{items}", { items: pair.blockers.map(item => tr(item)).join(tr("、")) })}</p> : null}
        <details className="space-y-2">
          <summary className="cursor-pointer text-accent">{tr(pair.kind === "merge" ? "查看拼接位置" : "查看两章改动")}</summary>
          <p className="break-words text-ink-3">{pair.kind === "merge" ? tr("拼接前的正文 · {title}", { title: c.title }) : tr("移动后的正文 · {title}", { title: c.title })}</p>
          <div className="scroll-thin max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 p-2 font-serif">{stripHtml(String(pair.kind === "merge" ? c.before?.content ?? "" : c.after.content)) || tr("正文为空")}</div>
          <p className="break-words text-ink-3">{pair.kind === "merge" ? tr("接在后面的正文 · {title}", { title: pair.second.title }) : tr("移动后的正文 · {title}", { title: pair.second.title })}</p>
          <div className="scroll-thin max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 p-2 font-serif">{stripHtml(pair.kind === "merge" ? pair.moved : pair.nextContent) || tr("正文为空")}</div>
        </details>
      </> : null}
      {action?.kind === "move" ? <p className="break-words text-ink-3">{tr(action.placement === "before" ? "移到「{title}」之前。" : "移到「{title}」之后。", { title: action.anchorTitle })}</p> : null}
      {nextTitle ? <p className="break-words text-ink-3">{tr("新标题为「{title}」。", { title: nextTitle })}</p> : null}
      {action?.kind === "delete" && blocked ? <p className="text-danger">{tr("请先处理以下关联，再重新发起删除。{items}", { items: action.blockers.map(item => tr(item)).join(tr("、")) })}</p> : null}
      {batch && chapterReviewSections(c).length ? <Button size="sm" variant="ghost" className="w-full justify-center" disabled={busy || disabled}
        onClick={() => openAgentReview(run, c.id)}>{pending ? tr("在正文中审阅改动") : tr("查看历史改动")}</Button> : null}
      {pending ? <div className="flex flex-wrap items-center gap-2">
        <button type="button" ref={element => { chapterActionButtons.current[c.id] = element; }} className="text-ink-3 hover:text-danger" disabled={busy || disabled} onClick={() => setConfirmation({ op: "discard", changes: [c] })}>{tr("丢弃此项")}</button>
        <Button size="sm" variant="primary" className="ml-auto" disabled={busy || disabled || blocked} onClick={() => applySelection([c])}>{split ? tr("应用拆章") : pair?.kind === "merge" ? tr("应用合并") : pair?.kind === "transfer" ? tr("应用段落移动") : tr("应用此项")}</Button>
      </div> : null}
    </div>;
  };
  const materialChip=(c:AgentChange)=>{
    const title=c.title||tr(ENTITY_LABEL[c.kind]);
    const isOpen=reviewMaterial?.id===c.id;
    const Icon=entityIcons[c.kind as keyof typeof entityIcons]??BookOpen;
    const status=c.op==="delete"?(c.state==="applied"?tr("已删除"):tr("删除整条"))
      :c.state==="applied"?tr("已应用"):c.before?tr("修改"):tr("新建");
    return <div key={c.id} className={`inline-flex max-w-full items-center rounded-md border ${entityTone(c.kind)} ${isOpen?"ring-1 ring-current":""}`}>
      {c.state==="pending"?<input className="ml-2 size-3 shrink-0 accent-current" aria-label={tr("选择{title}",{title})} type="checkbox" checked={isPicked(c)} disabled={busy||running||disabled} onChange={e=>setPicked(p=>({...p,[c.id]:e.target.checked}))}/>:null}
      <button ref={node=>{materialButtons.current[c.id]=node;}} type="button" aria-expanded={isOpen} aria-controls={materialDetailsId}
        className="inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] font-medium hover:bg-current/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current"
        title={tr("{kind} · {title}",{kind:`${status} · ${tr(ENTITY_LABEL[c.kind])}`,title})}
        onClick={()=>setExpandedMaterial(isOpen?null:c.id)}>
        <Icon aria-hidden className="size-3 shrink-0"/>
        <span className="truncate">{title}</span>
        {c.state==="applied"&&c.op!=="delete"?<Check aria-hidden className="size-3 shrink-0 text-jade"/>:null}
        {c.op==="delete"?<span className="shrink-0 text-[10px] text-danger">{status}</span>:null}
        <ChevronDown aria-hidden className={`size-3 shrink-0 opacity-65 ${isOpen?"rotate-180":""}`}/>
      </button>
    </div>;
  };
  const materialDetails=(c:AgentChange)=>{
    const isPending=c.state==="pending";
    const keys=Object.keys(c.after);
    const chosen=fields[c.id]??keys;
    const deleting=c.op==="delete";
    const title=c.title||tr(ENTITY_LABEL[c.kind]);
    const targetId=c.appliedId||c.targetId;
    return <div key={c.id} className="border-t border-line/60 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-[13px] font-medium text-ink">{title}</span>
        <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] ${entityTone(c.kind)}`}>{tr(ENTITY_LABEL[c.kind])}</span>
        <span className="ml-auto shrink-0 text-[10px] text-ink-4">{c.state==="applied"?(deleting?tr("已删除"):tr("已应用")):c.state==="reverted"?tr("已撤回"):c.state==="rejected"?tr("已丢弃"):deleting?<span className="text-danger">{tr("删除整条")}</span>:c.before?tr("修改"):tr("新建")}</span>
      </div>
      {c.reason && !run.request.includes(c.reason)?<p className="mt-1.5 text-[11px] leading-relaxed text-ink-3">{c.reason}</p>:null}
      {deleting
        ? <div className="mt-2 rounded-lg border border-danger/20 bg-danger/[0.03] p-2.5 opacity-80"><MaterialPreview kind={c.kind as "character"|"world"|"location"|"foreshadow"} fields={c.before??{}} showTitle={false}/></div>
        : <div className="scroll-thin mt-2.5 max-h-80 space-y-2.5 overflow-y-auto pr-1">
            {keys.map(key=>{
              const relation = agentLinkField(c.kind, key);
              const label = relation?.label ?? FIELD_LABEL[key];
              const format = relation ? (value: unknown) => {
                if (typeof value !== "string" || !value) return tr("未填写");
                return run.linkTitles?.[agentLinkKey(relation.kind, value)] ?? tr("未找到此资料");
              }
                : key === "scenes" ? displayScenes
                : key === "suspense" || key === "twist" ? displayTension : display;
              return <div key={key}>
              <label className="mb-1 flex items-center gap-1.5 text-[10.5px] text-ink-3">{isPending?<input type="checkbox" checked={chosen.includes(key)} disabled={busy||running||disabled} onChange={e=>setFields(p=>({...p,[c.id]:e.target.checked?[...chosen,key]:chosen.filter(k=>k!==key)}))}/>:null}{label?tr(label):key}</label>
              {c.before?<FieldChange before={c.before[key]} after={c.after[key]} format={format} wholeValue={Boolean(relation)}/>:<p className="whitespace-pre-wrap break-words rounded-md border-l-2 border-jade/25 bg-jade/[0.035] px-2.5 py-2 text-[12px] leading-[1.85] text-ink-2">{format(c.after[key])}</p>}
            </div>;
            })}
          </div>}
      {c.evidence?.length?<details className="mt-2 text-[11px] text-ink-3"><summary className="cursor-pointer">{tr("原文依据 · {count}",{count:c.evidence.length})}</summary><div className="mt-2 space-y-2">{c.evidence.map((e,i)=><blockquote key={i} className="border-l-2 border-jade/25 pl-2.5 leading-relaxed"><span className="mb-1 block text-[10px] text-jade">{e.field&&FIELD_LABEL[e.field]?`${tr(FIELD_LABEL[e.field])} · `:""}{e.title}{` · ${evidenceLabel(run,e)}`}</span>{e.quote}</blockquote>)}</div></details>:null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {isPending?<button type="button" className="text-[10px] text-ink-4 hover:text-danger" disabled={running||busy||disabled} onClick={()=>setConfirmation({op:"discard",changes:[c]})}>{tr("丢弃此项")}</button>:null}
        {targetId&&!deleting?<button type="button" className="inline-flex items-center gap-1 text-[11px] text-accent" onClick={()=>navigateTo(c.kind,targetId)}><FolderOpen className="size-3"/>{isPending?tr("打开原资料"):tr("打开资料")}</button>:null}
        {isPending?<Button className={`ml-auto ${deleting?"text-danger":""}`} size="sm" disabled={running||busy||disabled||(!deleting&&!chosen.length)} onClick={()=>applySelection([c])}>{deleting?tr("确认删除"):tr("应用此项")}</Button>:null}
      </div>
    </div>;
  };
  const chip=(target:AgentReference & {changeId?:string})=>{
    const Icon=entityIcons[target.kind as keyof typeof entityIcons]??BookOpen;
    return <button key={target.kind+target.id} type="button" title={tr("{kind} · {title}",{kind:tr(ENTITY_LABEL[target.kind]),title:target.title})} onClick={()=>openTarget(target)} className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors hover:brightness-95 focus-visible:outline-accent ${entityTone(target.kind)}`}>
    <Icon aria-hidden className="size-3 shrink-0"/>
    <span className="truncate">{target.title}</span><span className="shrink-0 text-[9px] opacity-70">{tr(ENTITY_LABEL[target.kind])}</span>
  </button>;
  };
  return <div className="min-w-0" data-testid="agent-run-card">
    {(thinking || completedThoughts) ? <div className="px-1 py-1">
      <ThinkingPreview text={thinking ? thought?.text ?? "" : ""} completed={completedThoughts} active={thinking} live={Boolean(streaming && running)} />
    </div> : null}
    {run.ragStatus === "degraded" && run.ragWarning ? <div role="status" className="mx-1 mb-1 flex items-start gap-1.5 rounded-md border border-danger/20 bg-danger/5 px-2.5 py-1.5 text-[11px] leading-relaxed text-ink-2">
      <CircleAlert className="mt-0.5 size-3 shrink-0 text-danger" aria-hidden />
      <span className="break-words">{tr(run.ragWarning.message)}</span>
    </div> : null}
    <AgentProgress run={run} compact={!running || run.answering} renderTargets={step=>step.targets?.length?<div className="mt-1.5 flex flex-wrap gap-1.5">{step.targets.map(chip)}</div>:null}/>
    {run.chiefEditorStages && run.chiefEditorStages.length > 0 ? (() => {
      const stageLabels: Record<string, string> = {
        plan: "意图规划",
        audit: "深度审计",
        critic: "证伪复核",
        logic_fix: "逻辑修复",
        rewrite: "定向改写",
        polish: "减法润色",
        memory_sync: "档案同步",
        self_verify: "改后回检",
      };
      const paused = run.chiefEditorStages.some((s) => s.status === "paused");
      const filteredTotal = run.chiefEditorStages.reduce((acc, s) => acc + (s.filteredFalsePositives ?? 0), 0);
      const retryTotal = run.chiefEditorStages.reduce((acc, s) => acc + (s.retryCount ?? 0), 0);
      return (
        <details
          open={!settled || paused}
          className="mx-1 my-2 rounded-lg border border-line/70 bg-surface-2/40 px-2.5 py-2 text-[11px]"
        >
          <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 font-medium text-ink-2">
            <span>{tr("主编执行流水线")}</span>
            <span className="text-[10px] font-normal tabular-nums text-ink-4">
              {tr("{count} 阶段", { count: run.chiefEditorStages.length })}
            </span>
            {filteredTotal > 0 ? (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-normal text-sky-700 dark:text-sky-300">
                {tr("过滤误报 {count}", { count: filteredTotal })}
              </span>
            ) : null}
            {retryTotal > 0 ? (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-gold-soft px-1.5 py-0.5 text-[10px] font-normal text-gold">
                {tr("回炉修正 {count} 次", { count: retryTotal })}
              </span>
            ) : null}
            {paused ? (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-normal text-amber-700 dark:text-amber-300">
                {tr("等待拍板")}
              </span>
            ) : null}
          </summary>
          <ol className="mt-2 space-y-1.5 border-l border-line pl-2.5">
            {run.chiefEditorStages.map((st) => (
              <li key={st.stage} className="flex flex-wrap items-start gap-1.5 text-[11px] leading-snug">
                <span className="mt-0.5 shrink-0">
                  {st.status === "running" ? (
                    <Loader2 className="size-3 animate-spin text-accent" />
                  ) : st.status === "paused" ? (
                    <CircleAlert className="size-3 text-amber-600 dark:text-amber-300" />
                  ) : st.status === "failed" ? (
                    <CircleAlert className="size-3 text-danger" />
                  ) : (
                    <Check className={`size-3 ${st.status === "skipped" ? "text-ink-4" : "text-jade"}`} />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{tr(stageLabels[st.stage] ?? st.stage)}</span>
                    {st.modelLabel ? (
                      <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[9.5px] text-ink-3">
                        {st.modelLabel}
                      </span>
                    ) : null}
                  </div>
                  {st.summary ? <p className="mt-0.5 break-words text-[10.5px] text-ink-3">{st.summary}</p> : null}
                </div>
              </li>
            ))}
          </ol>
        </details>
      );
    })() : null}
    {running && run.references.length?<details className="px-1 py-1 text-[11px] text-ink-3"><summary className="cursor-pointer">{tr("已读取资料 · {count}",{count:run.references.length})}</summary><div className="my-2 flex flex-wrap gap-1.5">{run.references.map(chip)}</div></details>:null}
    {reply.trim()?<AgentReply text={reply} streaming={Boolean(streaming && liveText)}/>:null}
    {settled && Boolean(run.incomplete)?<p className="px-1 py-1 text-[12px] text-danger" role="status">{tr("有 {count} 项操作未完成，详情见执行记录。",{count:run.incomplete!})}</p>:null}
    {settled && validationStopped?<p className="px-1 py-1 text-[13px] leading-relaxed text-ink-2" role="status">{
      applied.length ? tr("已应用 {count} 项改动。", { count:applied.length })
        : pending.length ? tr("已准备 {count} 项候选，等待你确认。", { count:pending.length })
          : tr("本轮未生成可审阅的改动。可在执行记录里查看原因。")
    }</p>:null}
    {settled && run.recap && pending.length && !validationStopped && !materials.length ? <div className="space-y-2 px-4 py-3 text-[13px] leading-relaxed text-ink-2">
      <p>{tr("已准备 {count} 项候选，等待你确认。", { count: pending.length })}</p>
      <ul className="list-disc space-y-1 pl-4">
        {pending.slice(0, 4).map(change => {
          const fields = Object.keys(change.after).map(key => agentLinkField(change.kind, key)?.label ?? FIELD_LABEL[key]).filter(Boolean).map(key => tr(key));
          return <li key={change.id}>
            {tr(change.op === "delete" ? "删除" : change.before ? "修改" : "新建")} · {tr(ENTITY_LABEL[change.kind])}
            {change.title ? ` · ${change.title}` : ""}
            {fields.length ? `（${fields.join("、")}）` : ""}
          </li>;
        })}
      </ul>
    </div> : null}
    {settled && chapters.length ? <div className="mt-3 overflow-hidden rounded-lg border border-line/80 bg-surface fade-in">{chapters.map(c => isChapterOperation(c) ? chapterActionCard(c) : chapterCard(c))}</div> : null}
    {settled && materials.length ? <section aria-label={tr("资料改动")} className="mt-3 rounded-lg border border-line/80 bg-surface fade-in">
      <div className="px-3 py-2.5">
        <div className="mb-1.5 text-[11px] text-ink-3">{materials.some(c=>c.state==="pending")?tr("资料待确认"):tr("资料改动")} <span className="text-ink-4">· {tr("{count} 项",{count:materials.length})}</span></div>
        <div className="flex flex-wrap gap-1.5">{materials.map(materialChip)}</div>
      </div>
      <div id={materialDetailsId} hidden={!reviewMaterial}>{reviewMaterial && materialDetails(reviewMaterial)}</div>
    </section> : null}
    {settled && (run.steps.length || run.references.length || applied.length) ? <div className="mt-2 flex flex-wrap items-center gap-x-1 gap-y-1">
      {run.steps.length || run.references.length ? <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-[11px]" onClick={()=>{setRecordTab(run.steps.length?"steps":"sources");setRecordOpen(true);}}>
        {tr("执行记录")}<span className="tabular-nums text-ink-4">{run.steps.length || run.references.length}</span>
        {!run.error && run.steps.some(step=>step.tool==="read" && step.status==="error")?<span className="text-danger">{tr("有资料读取失败")}</span>:null}
      </Button>:null}
      {applied.length?<Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" disabled={disabled||busy} icon={<RotateCcw className="size-3"/>} onClick={()=>void mutate(()=>commitAgent(run,{op:"undo"},bridge))}>{tr("撤回本轮")}</Button>:null}
    </div>:null}
    {recordOpen?<Sheet open onClose={()=>setRecordOpen(false)} title={tr("执行记录")} width={440}>
      <div className="px-4 py-3">
        <div role="group" aria-label={tr("执行记录")} className="mb-4 flex gap-2 border-b border-line">
          <Button variant="ghost" size="sm" aria-pressed={recordTab==="steps"} onClick={()=>setRecordTab("steps")}>{tr("工具状态")} · {run.steps.length}</Button>
          <Button variant="ghost" size="sm" aria-pressed={recordTab==="sources"} onClick={()=>setRecordTab("sources")}>{tr("已读取资料 · {count}",{count:run.references.length})}</Button>
        </div>
        {recordTab==="steps" ?
        <ol className="my-2 space-y-3 border-l border-line pl-3">{run.steps.map((step,index)=><li key={step.id}>
          <div className={`flex items-center gap-1.5 text-[12px] ${(step.status==="error"||step.status==="partial")?"text-danger":"text-ink-3"}`}>
            {step.status==="running"?<Loader2 className="size-3 animate-spin"/>:(step.status==="error"||step.status==="partial")?<CircleAlert className="size-3"/>:<Check className="size-3"/>}
            <span>{tr(step.label)}</span>
          </div>
          {step.issues?.length?<ul className="mt-1 space-y-1 text-danger">{step.issues.map((issue,index)=><li key={index} className="break-words">
            {issue.title ? `${issue.title} · ` : ""}{tr(issue.message)}
            {issue.fields?.map((field,fieldIndex)=><span key={fieldIndex} className="block text-ink-3">{field.path} · {field.message}</span>)}
          </li>)}</ul>:null}
          {step.targets?.length?<div className="mt-1.5 flex flex-wrap gap-1.5">{step.targets.map(chip)}</div>:null}
          {step.detail && (step.detailValues || step.status==="error" || step.detail!==run.steps[index-1]?.detail)?<p className="mt-1 whitespace-pre-line leading-relaxed text-ink-4">{tr(step.detail, step.detailValues && {
            ...step.detailValues,
            ...(typeof step.detailValues.kind === "string" ? { kind: tr(step.detailValues.kind) } : {}),
          })}</p>:null}
        </li>)}</ol> : <div className="flex flex-wrap gap-1.5">{run.references.map(chip)}</div>}
      </div>
    </Sheet>:null}
    {error||run.error?((): React.ReactNode=>{
      // 统一中文诊断：主红框只放可操作的中文说明，原始英文 JSON / request id 收进默认折叠区
      const rawError = error || run.error || "";
      const diagnosis = diagnoseAiError(rawError);
      return (
        <div role="alert" className="mx-3 mb-3 overflow-x-hidden rounded bg-danger/5 p-2 text-[11px] leading-relaxed text-danger">
          <p className="break-all whitespace-pre-wrap">
            <CircleAlert className="mr-1 inline size-3"/>
            {tr(diagnosis.title)}
          </p>
          <p className="mt-1 break-all whitespace-pre-wrap text-ink-2">{tr(diagnosis.detail)}</p>
          <p className="mt-1 break-all whitespace-pre-wrap text-ink-3">{tr(diagnosis.action)}</p>
          <details className="mt-1.5">
            <summary className="cursor-pointer text-ink-4">{tr("查看原始技术详情")}</summary>
            <pre className="mt-1 max-h-48 overflow-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-surface-2 p-2 text-ink-3">{diagnosis.raw}</pre>
          </details>
        </div>
      );
    })():null}
    {run.errorCode?<details className="mx-3 mb-3 rounded-md border border-line p-2 text-[11px] text-ink-3">
      <summary className="cursor-pointer">{tr("调试详情 · {detail}",{detail:run.errorCode||(run.diagnostics?.length?tr("已自动修复的协议错误"):tr("旧任务未记录错误码"))})}</summary>
      <p className="mt-2 break-all">{tr("任务 ID：{id}",{id:run.id})}</p>
      <p className="mt-1">{tr("模型：{provider} / {model}",{provider:run.provider,model:run.model})}</p>
      {run.error && !run.errorCode && !run.diagnostics?.length?<p className="mt-2">{tr("此任务由旧版执行器生成，没有保存原始返回或具体校验错误，无法补回历史调试详情。更新后的新任务会记录这些信息。")}</p>:null}
      {run.diagnostics?.length ? <p className="mt-1">{tr("以下仅包含模型返回的脱敏片段和校验结果，不包含请求密钥。预览可能含作品内容。")}</p> : null}
      {run.diagnostics?.map((diagnostic,index)=><details key={index} className="mt-2 border-t border-line pt-2">
        <summary className="cursor-pointer">{tr("第 {round} 轮 · 第 {attempt} 次 · {code} · {chars} 字符",{round:diagnostic.round,attempt:diagnostic.attempt,code:diagnostic.code,chars:diagnostic.responseChars})}</summary>
        <ul className="my-2 space-y-1">{diagnostic.issues.map((issue,i)=><li key={i} className="break-words">{issue.path} · {issue.code}：{issue.message}</li>)}</ul>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-2 p-2">{diagnostic.responsePreview}{diagnostic.responseTail?"\n"+tr("…[中间省略]…")+"\n"+diagnostic.responseTail:""}</pre>
      </details>)}
      <button type="button" className="mt-2 text-accent underline" onClick={async()=>{try{await copyText(JSON.stringify({runId:run.id,errorCode:run.errorCode,model:run.model,provider:run.provider,diagnostics:run.diagnostics},null,2));toast({title:tr("已复制调试信息"),tone:"success"});}catch{toast({title:tr("复制失败，请手动选中调试详情"),tone:"error"});}}}>{tr("复制调试信息")}</button>
    </details>:null}
    {settled && run.truncated ? (
      <div
        role="status"
        className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-gold/30 bg-gold-soft/45 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-2"
      >
        <CircleAlert className="size-3.5 shrink-0 text-gold" aria-hidden />
        <span className="min-w-0 flex-1">
          {tr("报告输出已达长度上限并提前截断，可点击「继续补全」接续未完成条目，或重试本轮。")}
        </span>
        {onContinue ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || disabled}
            onClick={() =>
              onContinue(
                tr("上一轮输出在末尾被截断，请紧接上文中断处继续完整补全剩余条目（不要重复前文），确保每条建议都包含完整的【定位】与【改法】。"),
                runId,
              )
            }
          >
            {tr("继续补全")}
          </Button>
        ) : null}
      </div>
    ) : null}
    {(() => {
      const hasChapterChange = run.changes.some((change) => change.kind === "chapter");
      const offerSkipReadCommit = shouldOfferSkipReadPatchCommit({
        settled,
        hasChapterChange,
        patchOnly: run.patchOnly,
        readOnlySkill: run.readOnlySkill,
        skillId: run.skillId,
        reply,
      });
      if (!settled || hasChapterChange || (!run.patchOnly && !offerSkipReadCommit)) return null;
      return (
        <div
          role="status"
          className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-line/60 bg-surface-2/60 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-2"
        >
          <CircleAlert className="size-3.5 shrink-0 text-ink-3" aria-hidden />
          <span className="min-w-0 flex-1">
            {offerSkipReadCommit
              ? tr("本轮未提交可审阅的正文补丁，可一键跳过查证并直接开放补丁工具提交。")
              : tr("未生成可应用的正文补丁，可点击重试。")}
          </span>
          {onContinue && offerSkipReadCommit ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || disabled}
              onClick={() =>
                onContinue(
                  tr("跳过只读查证，直接基于上一轮已查证的修改方案，立即一次性并行调用 propose_text_patch 提交全部正文补丁（填写 paragraphIndex、anchorQuote、replacementText 与 reason），严禁以纯文本输出补丁清单。"),
                  runId,
                  {
                    patchOnly: true,
                    skipReadTools: true,
                    autoSend: true,
                    scenePackText: run.requestContext?.scenePackText,
                    chapterId: run.chapterId,
                    originalPrompt: run.request,
                  },
                )
              }
            >
              {tr("跳过查证，立即提交补丁")}
            </Button>
          ) : null}
          {onContinue && run.patchOnly ? (
            <Button
              size="sm"
              variant={offerSkipReadCommit ? "ghost" : "secondary"}
              disabled={busy || disabled}
              onClick={() =>
                onContinue(
                  tr("上一轮没有提交任何 propose_text_patch 补丁。请重新按诊断报告逐条调用 propose_text_patch 提交补丁（填写 paragraphIndex、anchorQuote、replacementText 与 reason），不要输出文字清单或整段修订正文。"),
                  runId,
                  { patchOnly: true, scenePackText: run.requestContext?.scenePackText, chapterId: run.chapterId, originalPrompt: run.request },
                )
              }
            >
              {tr("重试")}
            </Button>
          ) : null}
        </div>
      );
    })()}
    {settled && discussion && reply.trim().length > 0 ? (() => {
      const nonProseSkill =
        Boolean(run.readOnlySkill) ||
        run.skillId === "chief_editor" ||
        run.skillId === "continuity_auditor" ||
        run.skillId === "research_qa" ||
        run.skillId === "plot_architect";
      if (nonProseSkill) {
        const auditSummary = run.skillId === "continuity_auditor" ? parseAuditAttribution(reply) : null;
        const noProseDefects = Boolean(auditSummary?.hasStructuredTags && auditSummary.counts.proseDefect === 0);
        return (
          <div className="mt-2.5 flex flex-col gap-2 border-t border-line/60 pt-2">
            {auditSummary?.hasStructuredTags ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className={
                    auditSummary.counts.proseDefect > 0
                      ? "shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300"
                      : "shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-ink-3"
                  }
                >
                  {tr("正文硬伤 {count}", { count: auditSummary.counts.proseDefect })}
                </span>
                {auditSummary.counts.archiveIssue > 0 ? (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-500/12 px-2 py-0.5 text-sky-700 dark:text-sky-300">
                    {tr("档案问题 {count}", { count: auditSummary.counts.archiveIssue })}
                  </span>
                ) : null}
                {auditSummary.counts.priorChapterConflict > 0 ? (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-violet-500/12 px-2 py-0.5 text-violet-700 dark:text-violet-300">
                    {tr("前章矛盾 {count}", { count: auditSummary.counts.priorChapterConflict })}
                  </span>
                ) : null}
                {auditSummary.counts.openQuestion > 0 ? (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-ink-3">
                    {tr("待拍板 {count}", { count: auditSummary.counts.openQuestion })}
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || busy}
                onClick={async () => {
                  try {
                    await copyText(reply);
                    toast({ title: tr("已复制报告内容"), tone: "success" });
                  } catch {
                    toast({ title: tr("复制失败"), tone: "error" });
                  }
                }}
              >
                {tr("复制报告")}
              </Button>
              {run.skillId === "continuity_auditor" ? (
                <Button
                  size="sm"
                  variant={noProseDefects || run.truncated ? "ghost" : "secondary"}
                  icon={<Wand2 className="size-3.5" />}
                  title={
                    noProseDefects
                      ? tr("本次诊断未检出正文硬伤，仅含档案问题、前章矛盾或待拍板项；如需拍板后局部修改，仍可点击填入并在输入框补充指令。")
                      : run.truncated
                        ? tr("报告已被截断，建议先点「继续补全」再修改；现在只会按已输出的条目修改。")
                        : auditSummary?.hasStructuredTags
                          ? tr("仅带入 {count} 条 [正文硬伤] 修改正文，自动隔离档案问题与待拍板项。", { count: auditSummary.counts.proseDefect })
                          : undefined
                  }
                  disabled={disabled || busy}
                  onClick={() => {
                    const report = displayAgentReply(run.summary ?? "").trim();
                    if (!report) return;
                    const rawTitle = run.chapterId ? run.linkTitles?.[`chapter:${run.chapterId}`] : undefined;
                    const chapterTag = rawTitle?.match(/^第[^章]{1,8}章/)?.[0] ?? rawTitle ?? tr("当前章节");
                    const routed = buildAuditPatchOnlyScenePack(report, AUDIT_PATCH_ONLY_DISCIPLINE);
                    handToAssistant({
                      reference: run.chapterId ? { type: "chapter", id: run.chapterId, label: tr("诊断章节") } : null,
                      taskId: `audit-apply:${run.id}`,
                      taskLabel: `${routed.noProseDefects ? tr("无正文硬伤") : run.truncated ? tr("按已输出修改") : tr("按诊断修改")} · ${chapterTag}`,
                      hint: tr("附带诊断报告与改稿模式，发送时一并带上；点 × 可移除"),
                      skillId: "scene_writer",
                      patchOnly: true,
                      // 归因分流后的诊断报告与改稿纪律放进附带任务上下文，不铺满输入框；作者可在输入框里补充取舍后再发送
                      scenePackText: routed.scenePackText,
                      prompt: routed.noProseDefects ? tr("本次诊断无正文硬伤，请仅按以下拍板处理：") : tr("按附带的诊断报告修改正文："),
                      autoSend: false,
                    });
                    toast({ title: tr("已填入修改指令，确认后发送"), tone: "success" });
                  }}
                >
                  {noProseDefects
                    ? tr("无正文硬伤（仅档案/待拍板项）")
                    : run.truncated
                      ? tr("按已输出修改")
                      : tr("按诊断修改正文")}
                </Button>
              ) : null}
              <span className="text-[11px] text-ink-4">
                {tr("当前为只读诊断 / 规划报告，不会覆盖正文")}
              </span>
            </div>
          </div>
        );
      }
      return (
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2">
        {bridge ? (
          <>
            <Button
              size="sm"
              variant="primary"
              icon={<SplitSquareVertical className="size-3.5" />}
              disabled={disabled || busy}
              onClick={() => {
                const sel = bridge.getSelectionText().trim();
                if (sel) {
                  setCompareReview({
                    scope: "selection",
                    beforeHtml: textToInsertHtml(sel),
                    afterHtml: textToInsertHtml(reply),
                  });
                } else {
                  const chapterHtml = bridge.getHtml();
                  const chapterWords = countWords(stripHtml(chapterHtml));
                  const replyWords = countWords(reply);
                  if (chapterWords >= 200 && replyWords < chapterWords * 0.55) {
                    toast({
                      title: tr("请先在正文中选中要替换的段落"),
                      description: tr(
                        "当前回复仅 {replyWords} 字，远少于整章正文（{chapterWords} 字）；直接整章对照会把未改段落标为删除。请先选中目标段落再对照，或点「插入光标处」。",
                        { replyWords, chapterWords },
                      ),
                      tone: "default",
                    });
                    return;
                  }
                  setCompareReview({
                    scope: "chapter",
                    beforeHtml: chapterHtml,
                    afterHtml: textToInsertHtml(reply),
                  });
                }
              }}
            >
              {tr("上下对照审阅")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled || busy}
              onClick={() => {
                const html = textToInsertHtml(reply);
                if (bridge.insertHtml) bridge.insertHtml(html);
                else bridge.insertText(reply);
                bridge.focus();
                toast({ title: tr("已插入光标处"), tone: "success" });
              }}
            >
              {tr("插入光标处")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled || busy}
              onClick={() => {
                const sel = bridge.getSelectionText().trim();
                if (!sel) {
                  toast({ title: tr("请先在正文中选中要替换的段落"), tone: "default" });
                  return;
                }
                bridge.replaceSelection(reply);
                bridge.focus();
                toast({ title: tr("已替换选中正文"), tone: "success" });
              }}
            >
              {tr("替换选中")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || busy}
              onClick={() => {
                bridge.appendText(reply);
                bridge.focus();
                toast({ title: tr("已追加到章末"), tone: "success" });
              }}
            >
              {tr("追加到章末")}
            </Button>
          </>
        ) : (
          <span className="text-[11px] text-ink-3">{tr("打开章节编辑器后可直接一键应用到正文")}</span>
        )}
      </div>
      );
    })() : null}
    {settled && !discussion && showBatchApply?<div className="mt-2 flex flex-wrap items-center gap-2">
      {pending.length?<Button variant="primary" size="sm" className="min-h-9 flex-1 justify-center shadow-none" loading={busy} disabled={disabled||!selected.length||selected.some(c=>fields[c.id]?.length===0)} onClick={()=>applySelection(selected)}>{tr("应用选中的 {count} 项",{count:selected.length})}{selected.some(c=>c.op==="delete")?tr("（含删除 {count}）",{count:selected.filter(c=>c.op==="delete").length}):""}</Button>:null}
      {onContinue && ordinaryPending?<button type="button" className="text-[11px] text-ink-3 hover:text-accent" disabled={busy||disabled} onClick={()=>onContinue(tr("请基于这份候选继续修改："), runId)}>{tr("继续修改")}</button>:null}
    </div>:null}
    {compareReview ? (
      <DiffReview
        open
        beforeHtml={compareReview.beforeHtml}
        afterHtml={compareReview.afterHtml}
        title={compareReview.scope === "selection" ? tr("选区上下对照审阅") : tr("章节上下对照审阅")}
        description={
          compareReview.scope === "selection"
            ? tr("正在将当前选中正文与 AI 修订稿做上下对照，可逐段勾选或切换全文上下分栏后一键替换。")
            : tr("正在将当前章节正文与 AI 修订稿做上下对照，可逐段勾选或切换全文上下分栏后一键写回。")
        }
        canApply={Boolean(bridge && (compareReview.scope === "selection" ? true : bridge.setHtml))}
        onClose={() => setCompareReview(null)}
        onApply={(nextHtml) => {
          if (!bridge) return;
          if (compareReview.scope === "selection") {
            const plain = splitBlocks(nextHtml).map((b) => b.text).join("\n\n");
            bridge.replaceSelection(plain);
            bridge.focus();
            toast({ title: tr("已应用上下对照修订到选区"), tone: "success" });
          } else if (bridge.setHtml) {
            bridge.setHtml(nextHtml);
            bridge.focus();
            toast({ title: tr("已应用上下对照修订到正文"), tone: "success" });
          }
          setCompareReview(null);
        }}
      />
    ) : null}
    {confirmation?<ConfirmDialog open danger
      title={tr(confirmation.op==="delete"?(confirmation.changes.some(c => c.chapterPair?.kind === "merge") ? "确认合并章节" : "确认删除"):"丢弃此项")}
      description={confirmation.op==="delete"
        ?confirmation.changes.some(c => c.chapterPair?.kind === "merge")
          ?tr("合并将保留前章并移除后章。确认后会一起保存所选改动，可以撤回本轮。")
          :confirmation.changes.some(c => c.chapterDirectory?.kind === "delete")
          ?tr("应用后将删除选中的章节及其他待删除项。可以撤回本轮。")
          :tr("应用这些改动将删除 {count} 条资料。应用后可以撤回本轮。",{count:confirmation.changes.filter(c=>c.op==="delete").length})
        :tr("丢弃「{title}」的候选改动？",{title:confirmation.changes[0].title||tr(ENTITY_LABEL[confirmation.changes[0].kind])})}
      confirmText={confirmation.op==="delete"?(confirmation.changes.some(c => c.chapterPair?.kind === "merge") ? "确认合并章节" : "确认删除"):"丢弃此项"}
      onClose={()=>setConfirmation(null)}
      onConfirm={()=>{
        setConfirmation(null);
        if(confirmation.op==="delete")void apply(confirmation.changes);
        else {
          setExpandedMaterial(null);
          const change = confirmation.changes[0];
          void mutate(async () => {
            const result = await apiPatch<AgentRun>(`/api/ai/agent/${run.id}`, { op: "reject", changeId: change.id, novelId: run.novelId });
            if (change.kind === "blueprint") notifyDataChanged("blueprint-review");
            return result;
          });
        }
      }}/>:null}
  </div>;
}
