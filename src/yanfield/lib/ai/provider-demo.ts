import { getPath, pickString } from "./provider-core";
import type { AiMessage, CompletionRequest, ProviderChunk } from "./provider-types";

/** 离线演示正文段落：与示例作品《更漏亭》同一套人物与场景气质，全部为本仓库原创文本。 */
const DEMO_PROSE_BANK: readonly string[] = [
  "三更的梆子敲过，陆知白沿九巷往西走，石板缝里还存着白日的潮气。",
  "更漏亭的檐角挂着一盏旧灯，灯芯剪得很齐，油盏却只剩半盏。",
  "陶九说过，湿梆子敲出来的声音发闷，不算报时，得回更楼重取。",
  "陆知白把梆子换到左手，右手在衣襟上擦了擦，继续数门牌。",
  "第七户的窗纸透着微光，像有人刚把灯芯拨亮，又按住了。",
  "阿箬提着一只小油壶从巷口过来，鞋尖沾着灯油渍，她看见他便停住。",
  "「这一更，你听见过两声没有？」她问得很轻，眼睛却看着他背后的更漏亭。",
  "风从城门那边灌进来，把亭前的湿痕吹成一道细长的影子。",
  "陆知白没有答，只把梆子往袖里收了半寸，等着下一声更鼓从远处传来。",
  "城墙根下有只野猫窜过，碰翻了谁家放在门外的空竹筐。",
  "他低头看了一眼手里的梆子，木纹里还留着上一任更夫的指痕。",
  "天快亮时，九条巷子的灯一盏盏灭下去，只剩更漏里的水还在滴。",
];

function promptContainsProseCue(messages: AiMessage[]): boolean {
  const combined = messages.map((message) => message.content).join("\n");
  return /职业作者|续写要求|扩写要求|润色要求|改写要求|去\s*AI\s*味|只输出正文|正文只|续写要点|扩写要点|润色要点|改写要点|机器腔|文风分析员|文风分析者|只交正文|只交修改后的正文/.test(combined);
}

function textSeed(text: string): number {
  let value = 17;
  for (let position = 0; position < text.length; position += 1) {
    value = (value * 33 + text.charCodeAt(position)) >>> 0;
  }
  return value;
}

function demoProse(messages: AiMessage[]): string {
  const lastUser = [...messages].reverse().find((message) => message.role === "user");
  const latest = pickString(getPath(lastUser, "content"));
  const seed = textSeed(latest || "genglou");
  const start = seed % DEMO_PROSE_BANK.length;
  const paragraphCount = 3 + (seed % 3);
  const paragraphs: string[] = [];
  for (let offset = 0; offset < paragraphCount; offset += 1) {
    paragraphs.push(DEMO_PROSE_BANK[(start + offset) % DEMO_PROSE_BANK.length]);
  }
  return paragraphs.join("\n\n");
}

function demoChat(messages: AiMessage[]): string {
  const allText = messages.map((message) => message.content).join("\n");
  const lastUser = [...messages].reverse().find((message) => message.role === "user");
  const rawUser = pickString(getPath(lastUser, "content"));
  const userLines = rawUser.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const questionLine = [...userLines].reverse().find((line) => !line.startsWith("【") && !line.startsWith(">")) ?? "";
  const question = questionLine.replace(/^[-*\d.\s]+/, "").slice(0, 80);
  const novelTitle = allText.match(/【作品】([^\n（(]{1,24})/)?.[1]?.trim() ?? "";
  const chapterTitle = allText.match(/【当前章节】[^\n]*?《([^》]{1,30})》/)?.[1]?.trim() ?? "";
  const opening = novelTitle
    ? `我翻过《${novelTitle}》${chapterTitle ? `里「${chapterTitle}」` : ""}的相关段落了。`
    : "我先按你描述的这一幕来想。";
  return [
    opening,
    "",
    `你问的是「${question || "这一章该怎么推进"}」，我建议从三个地方下手：`,
    "",
    "1. 先找出本章结束时读者必须多知道的那一件事，把它写在纸上，再倒推需要哪几个动作。",
    "2. 把抽象的紧张落到一个可见的物件或动作上，例如有人把茶盏挪开半寸，或把手按在门闩上没有松开。",
    "3. 章末不要总结，留一句还没说完的话或一个反常举动，让读者自己翻下一页。",
    "",
    "按这个思路，你现在的开头缺的不是结构，而是一个具体的异常细节；把主角进门后看到的第一处不对劲写实，节奏就会立起来。",
    "",
    "需要我直接续写一段，还是先把这三处改成可替换的句子？",
  ].join("\n");
}

function demoCardFill(user: string): string {
  const title = user.match(/标题：\s*\n?([^\n]+)/)?.[1]?.trim() || "这条设定";
  const summary = user.match(/摘要：\s*\n?([^\n]+)/)?.[1]?.trim();
  return JSON.stringify({
    summary: summary || `${title}：只记录这张卡自身的事实。`,
    content: `${title} 的补充内容只留在这张卡里，不替作者提问，也不把别处的设定展开进来。`,
  });
}

function demoCharacterFill(user: string): string {
  const name = user.match(/姓名：\s*\n?([^\n]+)/)?.[1]?.trim() || "这个人";
  return JSON.stringify({
    identity: `${name} 的身份只沿用角色卡上已经写出的部分。`,
    personality: `${name} 的性子从既有选择里看出，不另行补写经历。`,
  });
}

function demoForeshadowFill(user: string): string {
  const title = user.match(/标题：\s*\n?([^\n]+)/)?.[1]?.trim() || "这条伏笔";
  return JSON.stringify({
    description: `${title} 只写它埋下了什么、以后准备怎样收束。`,
    notes: "不要把别的线索混进这张卡。",
  });
}

function demoCodex(user: string): string {
  if (user.includes("旧城")) {
    return JSON.stringify({
      message: "已把旧城与九巷记成地点卡，并把更漏亭挂在九巷下；陆知白归入角色卡。",
      items: [
        { ref: "jiucheng", op: "create", kind: "location", title: "旧城", placeKind: "city", summary: "更声能传遍的旧城", content: "城墙不高，夜里只靠更夫报时。", relation: "" },
        { ref: "jiuxiang", op: "create", kind: "location", parentRef: "jiucheng", title: "九巷", placeKind: "region", summary: "旧城东侧的九条巷子", content: "青石铺路，一更一梆，巷尾通向更漏亭。", relation: "位于" },
        { ref: "genglouting", op: "create", kind: "location", parentRef: "jiuxiang", title: "更漏亭", placeKind: "building", summary: "巷尾报时的旧亭", content: "亭中一具更漏，石阶常年湿着。", relation: "位于" },
        { ref: "luzhibai", op: "create", kind: "character", name: "陆知白", role: "protagonist", identity: "旧城最后一任更夫", personality: "守规矩，话不多" },
      ],
    });
  }
  const title = user.match(/【作者这次说】\s*\n?([^\n]{1,16})/)?.[1]?.trim() || "新设定";
  return JSON.stringify({
    message: "演示模型一次只整理一条；接入真实模型后会按材料里的地名与人名拆成多张卡。",
    items: [{ ref: "one", op: "create", kind: "world", title, category: "custom", summary: "离线演示条目", content: title, relation: "" }],
  });
}

function demoArchivePayload(): string {
  return JSON.stringify({
    chapterSummary: "本章推进了主线冲突，主角拿到一条新线索，也为此付出了代价。",
    characterStates: [{ name: "主角", state: "停在追踪与迟疑之间", changes: "主动迈出一步" }],
    settingStates: [{ title: "核心设定", state: "本章首次露出使用限制" }],
    ledger: [{ name: "关键资源", delta: "-1", balance: "所剩不多", note: "本章消耗一次" }],
    timeline: [{ storyTime: "当夜", event: "冲突爆发，主角做出选择" }],
    foreshadows: [{ title: "旧信", status: "advanced", note: "本章首次被提起" }],
    conflicts: [],
  });
}

function demoCompletion(messages: AiMessage[]): string {
  const systemText = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n");
  const userText = messages.filter((message) => message.role === "user").map((message) => message.content).join("\n");
  if (userText.includes("这是资料整理")) return demoCodex(userText);
  if (userText.includes("这是补全当前角色卡")) return demoCharacterFill(userText);
  if (userText.includes("这是补全当前伏笔")) return demoForeshadowFill(userText);
  if (userText.includes("这是补全当前卡片")) return demoCardFill(userText);
  if (/故事档案员|档案记录员/.test(systemText) && /只输出 JSON|严格 JSON|返回 JSON|JSON Schema/i.test(systemText)) {
    return demoArchivePayload();
  }
  if (promptContainsProseCue(messages)) return demoProse(messages);
  return demoChat(messages);
}

export async function* streamDemo(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  const output = demoCompletion(request.messages);
  const chunkSize = 6;
  for (let cursor = 0; cursor < output.length; cursor += chunkSize) {
    if (request.signal?.aborted) return;
    yield { type: "delta", text: output.slice(cursor, cursor + chunkSize) };
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  const promptChars = request.messages.reduce((total, message) => total + message.content.length, 0);
  yield { type: "usage", promptTokens: Math.ceil(promptChars / 2), completionTokens: Math.ceil(output.length / 2) };
}
