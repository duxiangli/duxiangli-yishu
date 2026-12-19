/**
 * 阶段 4b-1 / 4b-1-R2 静态与量化回归：
 *  1. 三个允许修改的生产文件红线检查（严格 UTF-8、0 同行 `; import`、0 人工别名、
 *     0 旧品牌/旧色、会话接口契约保持、重复关闭逻辑移除）；
 *  2. 会话唯一性/请求失效/焦点优先级/列表与创建请求代次的结构防退化；
 *  3. 代码重合专项：以 082a52c7 为基线复算 AiPanel.tsx（以及 use-ai-chat.ts、
 *     ChatHistorySheet.tsx 顺带复算）的 Token 相似度、32-Token 覆盖率与最长连串，
 *     并对照修改前基线值确认不退化；
 *  4. 新增 4b-1 测试登记检查，保证无游离测试。
 *
 * 量化指标说明：
 *  - AiPanel.tsx 当前防退化阈值（不得放宽）：tokens <= 13802、Token 相似度 < 45%、
 *    32-Token 覆盖率 < 10%、最长连串 <= 167；后续洁净室目标：Token 相似度 < 35%、
 *    32-Token 覆盖率 < 5%、最长连串 <= 100（以独立洁净室重写验收为准）。
 *  - ChatHistorySheet.tsx 当前防退化阈值（不得放宽）：Token 相似度 < 70%、
 *    32-Token 覆盖率 < 10%、最长连串 <= 81；后续洁净室目标：Token 相似度 < 45%、
 *    32-Token 覆盖率 < 5%、最长连串 <= 60（以独立洁净室重写验收为准）。
 *  - use-ai-chat.ts 最长连串按严格 < 45 执行（Token 相似度 < 45%、32-Token 覆盖率 < 10%）。
 *  - 以上“防退化通过”仅表示相对基线的重合度未上升，不等同于全面版权合规通过。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";
const TOKEN_RE = /[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|[^\s]/g;
const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH", "ZzimaR", "PolyForm"];
const LEGACY_COLORS = ["#f5f1e8", "#14161a", "#366b9a", "#2f5d62", "#a97f2b"];

function readUtf8Strict(rel) {
  const raw = fs.readFileSync(abs(rel));
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    assert.fail(`${rel} 不是合法 UTF-8`);
  }
  assert.equal(text.includes("\uFFFD"), false, `${rel} 含 Unicode 替换字符`);
  return text;
}

function readBaseline(rel) {
  try {
    return execFileSync("git", ["show", `${BASELINE}:${rel}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim().slice(0, 240);
    assert.fail(`Fail-Closed：无法读取基线 ${BASELINE}:${rel} —— ${detail}`);
  }
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
}

function tokens(src) {
  return stripComments(src).match(TOKEN_RE) ?? [];
}

function sequenceRatio(left, right) {
  const dictionary = new Map();
  const encode = (list) => list.map((token) => {
    let id = dictionary.get(token);
    if (id === undefined) {
      id = dictionary.size;
      dictionary.set(token, id);
    }
    return id;
  });
  const a = encode(left);
  const b = encode(right);
  const stack = [[0, a.length, 0, b.length]];
  let matched = 0;
  let longest = 0;
  while (stack.length > 0) {
    const [alo, ahi, blo, bhi] = stack.pop();
    if (alo >= ahi || blo >= bhi) continue;
    const positions = new Map();
    for (let j = blo; j < bhi; j += 1) {
      const list = positions.get(b[j]);
      if (list) list.push(j);
      else positions.set(b[j], [j]);
    }
    const span = bhi - blo + 1;
    let prev = new Int32Array(span);
    let next = new Int32Array(span);
    let touched = [];
    let bi = alo;
    let bj = blo;
    let bs = 0;
    for (let i = alo; i < ahi; i += 1) {
      const hits = positions.get(a[i]);
      if (hits) {
        const written = [];
        for (const j of hits) {
          const p = j - blo + 1;
          const len = prev[p - 1] + 1;
          next[p] = len;
          written.push(p);
          if (len > bs) {
            bs = len;
            bi = i - len + 1;
            bj = j - len + 1;
          }
        }
        for (const p of touched) prev[p] = 0;
        const swap = prev;
        prev = next;
        next = swap;
        touched = written;
      } else {
        for (const p of touched) prev[p] = 0;
        touched = [];
      }
    }
    if (bs > 0) {
      matched += bs;
      if (bs > longest) longest = bs;
      stack.push([alo, bi, blo, bj]);
      stack.push([bi + bs, ahi, bj + bs, bhi]);
    }
  }
  return { ratio: (2 * matched) / (a.length + b.length), longest, tokens: a.length };
}

function windowCoverage(current, base, width = 32) {
  const set = new Set();
  for (let i = 0; i + width <= base.length; i += 1) set.add(base.slice(i, i + width).join("\u0001"));
  const total = Math.max(0, current.length - width + 1);
  if (total === 0) return 0;
  let hit = 0;
  for (let i = 0; i < total; i += 1) {
    if (set.has(current.slice(i, i + width).join("\u0001"))) hit += 1;
  }
  return hit / total;
}

const PROD_FILES = [
  "src/yanfield/components/ai/use-ai-chat.ts",
  "src/yanfield/components/ai/AiPanel.tsx",
  "src/yanfield/components/ai/ChatHistorySheet.tsx",
];

for (const rel of PROD_FILES) {
  const src = readUtf8Strict(rel);
  assert.equal(src.split(/\r?\n/).filter((line) => /;\s*import\b/.test(line)).length, 0, `${rel} 不得出现同行 ; import`);
  assert.equal(/;import\s/.test(src), false, `${rel} 不得出现 ;import`);
  for (const match of src.matchAll(/import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\b/g)) {
    for (const part of match[1].split(",")) {
      assert.equal(/\bas\b/.test(part.trim()), false, `${rel} 不得使用人工 import 别名：${part.trim()}`);
    }
  }
  for (const word of LEGACY_WORDS) assert.equal(src.includes(word), false, `${rel} 残留旧词：${word}`);
  for (const color of LEGACY_COLORS) assert.equal(src.toLowerCase().includes(color), false, `${rel} 残留旧色：${color}`);
}

const chatSrc = readUtf8Strict("src/yanfield/components/ai/use-ai-chat.ts");
assert.ok(chatSrc.includes("export const MAX_SESSION_TABS = 3;"), "MAX_SESSION_TABS 必须保持 3");
assert.ok(chatSrc.includes("const commit = React.useCallback"), "useAiChat 必须通过同步 commit 维护权威状态");
assert.ok(chatSrc.includes("stateRef.current = chatReducer(stateRef.current, action)"), "commit 必须同步推进 stateRef");
assert.ok(chatSrc.includes("if (session.novelId !== wantedNovel) return { ok: false, reason: \"context-changed\" };"), "跨作品会话必须被拒绝");
assert.ok(chatSrc.includes("const claimSessionId = React.useCallback"), "sessionId 绑定必须收口到统一唯一性入口");
assert.ok(chatSrc.includes("const invalidatePendingOpens = React.useCallback"), "必须维护未完成打开请求的失效机制");
assert.ok(chatSrc.includes("\"cancelled\""), "失效请求必须返回明确的取消结果");
assert.ok(chatSrc.includes("if (target.sessionId) return { ok: true, sessionId: target.sessionId, tabKey };"), "已绑定不同 sessionId 的标签不得被覆盖");
assert.ok(chatSrc.includes("pendingOpensRef"), "openSession 必须登记请求有效性凭证");
assert.ok(chatSrc.includes("focusGuardRef"), "活动标签切换必须具备用户最新操作优先级保护");
assert.ok(chatSrc.includes("pendingCreatesRef"), "创建请求必须登记任务归属令牌");
assert.ok(chatSrc.includes("deletedSessionsRef"), "删除会话必须记录删除代次供在途创建校验");
assert.ok(chatSrc.includes("invalidateCreatesForTab"), "标签关闭必须使对应在途创建失效");
assert.ok(chatSrc.includes("onSessionMergedRef"), "会话合并必须通知草稿等外部归属迁移");
const closeTabBlock = chatSrc.slice(chatSrc.indexOf("const closeTab"), chatSrc.indexOf("const closeSession"));
assert.ok(closeTabBlock.includes("streaming: false, streamingTabKey: null"), "关闭生成中的标签必须同步清空 streaming/streamingTabKey");
assert.ok(closeTabBlock.includes("invalidatePendingOpens(target.sessionId)"), "关闭标签必须使同会话迟到请求失效");
assert.ok(closeTabBlock.includes("invalidateCreatesForTab(key, \"closed\")"), "关闭标签必须使该标签在途创建请求失效");
const closeSessionBlock = chatSrc.slice(chatSrc.indexOf("const closeSession"), chatSrc.indexOf("const setAgent"));
assert.ok(closeSessionBlock.includes("invalidatePendingOpens(sessionId)"), "删除会话必须在无标签时也使其未完成请求失效");
assert.ok(closeSessionBlock.indexOf("invalidatePendingOpens(sessionId)") < closeSessionBlock.indexOf("if (dropped.length === 0) return;"), "删除会话必须先失效请求再判断标签是否为空");
assert.ok(closeSessionBlock.includes("deletedSessionsRef.current.set(sessionId, deleteSeqRef.current)"), "删除会话必须在无标签时也记录删除代次");
const openSessionBlock = chatSrc.slice(chatSrc.indexOf("const openSession"), chatSrc.indexOf("const loadOlderMessages"));
assert.ok(openSessionBlock.includes("const fresh = stateRef.current;"), "openSession 必须基于同步权威状态做最终容量/重复检查");
assert.equal((openSessionBlock.match(/commit\(\{\s*type: "patch-tabs"/g) || []).length, 1, "openSession 只能原子提交一次追加");
assert.ok(openSessionBlock.includes("duplicated"), "openSession 最终提交前必须复查重复 sessionId");
assert.ok(openSessionBlock.includes("fresh.tabs.length >= MAX_SESSION_TABS"), "openSession 最终提交前必须复查容量");
assert.ok(openSessionBlock.includes("if (!token.valid)"), "openSession 提交前必须复查请求有效性");
assert.ok(openSessionBlock.includes("const activate = opSeq > focusGuardRef.current;"), "后台加载与活动标签切换必须分离");
const serverBlock = chatSrc.slice(chatSrc.indexOf("const openServerSession"), chatSrc.indexOf("const saveTurnRows"));
assert.ok(serverBlock.includes("return claimSessionId(tabKey, created.id, wantedNovel)"), "服务端创建返回必须走统一唯一性与所属作品校验");
assert.ok(serverBlock.includes("if (!token.valid) return { ok: false, reason: token.reason };"), "创建响应返回前必须复查任务有效性");
assert.ok(serverBlock.includes("deletedAt > token.startDeleteSeq"), "创建响应返回后必须检查删除代次");
assert.ok(serverBlock.includes("pendingCreatesRef.current.filter"), "创建任务结算必须移除自身令牌而不影响新任务");
assert.ok(chatSrc.includes("function mergeCachedTabs"), "缓存恢复必须先归并重复会话");
assert.ok(chatSrc.includes("sessionId: group.sid || null,"), "缓存恢复必须规范化重复 sessionId");
assert.ok(chatSrc.includes("if (tabs.length > MAX_SESSION_TABS)"), "缓存恢复必须先合并再截断");
const stopBlock = chatSrc.slice(chatSrc.indexOf("const stop"), chatSrc.indexOf("const removeMessage"));
assert.ok(stopBlock.includes("task.createToken.reason = \"cancelled\""), "创建阶段 stop 必须使在途创建失效");
assert.ok(stopBlock.includes("task.relay?.flush({ status: \"aborted\" })"), "stop 必须提交累积器中已接收未渲染的内容与 aborted 状态");
assert.ok(stopBlock.indexOf("task.relay?.flush({ status: \"aborted\" })") < stopBlock.lastIndexOf("controller.abort()"), "stop 必须先提交内容再执行中止清理");
assert.ok(stopBlock.includes("if (mountedRef.current && abortRef.current === controller)"), "stop 提交必须校验当前任务仍拥有提交权限");
const prepareBlock = chatSrc.slice(chatSrc.indexOf("const prepareSessionForSend"), chatSrc.indexOf("const tabStatus"));
assert.ok(prepareBlock.includes("openServerSession(tab.key, tab.agentId, tab.sessionId)"), "prepareSession 必须复用统一创建绑定入口");
assert.ok(prepareBlock.includes("result.ok ? result.sessionId : null"), "prepareSession 兼容返回值必须与详细结果一致");

const panelSrc = readUtf8Strict("src/yanfield/components/ai/AiPanel.tsx");
const openHandlerBlock = panelSrc.slice(panelSrc.indexOf("const handleOpenSession"), panelSrc.indexOf("const handleAction"));
assert.equal(openHandlerBlock.includes("setHistoryOpen(false)"), false, "抽屉打开请求完成回调不得再关闭抽屉");
assert.ok(openHandlerBlock.includes("result.reason === \"max-tabs\" ? tr(\"最多同时打开 3 个会话\")"), "必须保留最大标签错误提示");
assert.ok(openHandlerBlock.includes("tr(\"历史消息加载失败\")"), "必须保留历史消息加载失败提示");
assert.ok(openHandlerBlock.includes("result.reason === \"cancelled\""), "被删除/关闭失效的请求不得弹出失败提示");
assert.ok(panelSrc.includes("const cancelTabAgent = React.useCallback"), "关闭生成标签必须收口中止所属 Agent 任务");
const closeAgentBlock = panelSrc.slice(panelSrc.indexOf("const handleCloseTab"), panelSrc.indexOf("const handleSessionDeleted"));
assert.ok(closeAgentBlock.indexOf("conversation.closeTab(key)") < closeAgentBlock.indexOf("cancelTabAgent(key)"), "关闭标签必须先原子清理会话状态再中止 Agent");
const deleteAgentBlock = panelSrc.slice(panelSrc.indexOf("const handleSessionDeleted"), panelSrc.indexOf("const handleContinue"));
assert.ok(deleteAgentBlock.indexOf("conversation.closeSession(sessionId)") < deleteAgentBlock.indexOf("cancelTabAgent"), "删除会话必须先关闭会话标签再中止 Agent");
assert.ok(deleteAgentBlock.includes("cancelTabAgent(target.key)"), "删除会话必须仅中止所属标签任务");
assert.ok(panelSrc.includes("agentRunTabKeyRef.current = originKey;"), "Agent 必须从 preparing 阶段开始记录所属标签");
const sendAgentBlock = panelSrc.slice(panelSrc.indexOf("const sendAgent"), panelSrc.indexOf("React.useEffect(() => {\n    if (!workspace.task?.skillId) return;"));
assert.ok(sendAgentBlock.indexOf("agentRunTabKeyRef.current = originKey;") < sendAgentBlock.indexOf("prepareSessionForSend"), "Agent 所属标签必须在 preparing/创建请求之前登记");
assert.ok(sendAgentBlock.includes("prepared.reason === \"unavailable\""), "Agent 必须区分创建失败本地降级与失效取消");
assert.ok(sendAgentBlock.includes("conversation.tabStatus(originKey) === \"active\""), "Agent 创建完成后必须校验所属标签与活动归属");
assert.ok(sendAgentBlock.indexOf("if (!canContinue)") < sendAgentBlock.indexOf("conversation.beginExchange"), "失效或失去归属的创建不得继续发送或降级");
assert.equal(panelSrc.includes("workspace.setDraft(\"\")"), false, "异步发送完成后不得无条件清空当前草稿");
assert.ok(sendAgentBlock.includes("if (!retryMessage) workspace.consumeDraft(workspace.draftToken)"), "仅非重试发送可按发送时草稿令牌条件清空");
assert.ok(panelSrc.includes("mergeDraftsRef.current = workspace.mergeDrafts"), "会话合并必须迁移保全两侧草稿");
assert.ok(panelSrc.includes("useAgentRunResume"), "AiPanel 必须保留云端进度续传");
assert.ok(panelSrc.includes("MemoryDiffReviewCard"), "AiPanel 必须保留记忆差异审阅");

const historySrc = readUtf8Strict("src/yanfield/components/ai/ChatHistorySheet.tsx");
assert.ok(historySrc.includes("/api/chat/sessions?novelId=${encodeURIComponent(bookId)}"), "历史列表必须使用 sessions + novelId");
assert.ok(historySrc.includes("apiPost<ChatSession>(\"/api/chat/sessions\", { novelId: bookId, agentId: newAgentId })"), "新建会话必须使用 sessions + novelId");
assert.ok(historySrc.includes("/api/chat/sessions/${encodeURIComponent(targetId)}?novelId=${encodeURIComponent(bookId)}"), "删除会话必须使用 sessions + novelId");
assert.equal(historySrc.includes("/api/chat/historyRows"), false, "不得残留 historyRows 错误接口");
assert.ok(historySrc.includes("openEpochRef"), "历史抽屉异步创建必须具备打开周期守卫");
assert.ok(historySrc.includes("listSeqRef"), "历史列表请求必须具备独立请求序号");
assert.ok(historySrc.includes("const listStillCurrent = React.useCallback"), "列表请求成功/失败/finally 必须统一校验有效性");
const refreshBlock = historySrc.slice(historySrc.indexOf("const refreshSessions"), historySrc.indexOf("React.useEffect(() => {\n    if (open) void refreshSessions();"));
assert.ok((refreshBlock.match(/listStillCurrent\(seq, epoch, wantedBook\)/g) || []).length >= 3, "列表请求成功/失败/finally 三处都必须校验有效性");
const createBlock = historySrc.slice(historySrc.indexOf("const createSession"), historySrc.indexOf("const confirmRemoval"));
assert.ok(createBlock.indexOf("if (!stillCurrent()) return;") < createBlock.indexOf("toaster.toast"), "创建失败必须先完成有效性判断再提示成功");
assert.ok(/dismiss\(\);\s*const fallback = registerSession\(null\)/.test(createBlock), "有效创建失败必须保留本地降级并避免提前提示");
assert.ok(historySrc.includes("dismiss(); openStored(record);"), "打开会话行应先关闭抽屉一次再发起加载");
assert.equal(historySrc.includes("/api/chat/historyRows"), false, "不得残留 historyRows 错误接口");

const panelStateSrc = readUtf8Strict("src/yanfield/components/ai/use-ai-panel-state.ts");
assert.ok(panelStateSrc.includes("case \"mergeDrafts\""), "草稿归并必须由面板状态层负责");
assert.ok(panelStateSrc.includes("kept + \"\\n\" + moved"), "合并草稿不得静默覆盖任一侧输入");
assert.ok(panelStateSrc.includes("draftRevisions"), "每标签草稿必须具备修订版本以区分相同文本重新输入");
assert.ok(panelStateSrc.includes("case \"draftSet\":\n      return {\n        ...model,\n        drafts: { ...model.drafts, [event.key]: event.value },\n        draftRevisions: { ...model.draftRevisions, [event.key]: (model.draftRevisions[event.key] ?? 0) + 1 },"), "每次草稿输入都必须递增修订版本");
assert.ok(panelStateSrc.includes("case \"consumeDraft\""), "草稿消费必须通过条件 reducer 检查令牌");
assert.ok(panelStateSrc.includes("if ((model.draftRevisions[event.key] ?? 0) !== event.revision) return model;"), "草稿消费必须校验修订版本而非只比较文本");
assert.ok(panelStateSrc.includes("if ((model.drafts[event.key] ?? \"\") !== event.value) return model;"), "草稿消费必须校验被消费值仍一致");
assert.ok(panelStateSrc.includes("const draftToken = { key: activeKey, revision: draftRevision, value: draft };"), "发送时必须记录所属标签与草稿修订令牌");
const pkg = JSON.parse(readUtf8Strict("package.json"));
assert.ok(pkg.scripts["test:audit"].includes("scripts/audit-remediation-4b1.test.mjs"), "4b1 静态回归必须登记 test:audit");
assert.ok(pkg.scripts["test:e2e:ui"].includes("scripts/audit-remediation-4b1-ui.test.mjs"), "4b1 浏览器回归必须登记 test:e2e:ui");
assert.ok(fs.existsSync(abs("scripts/audit-remediation-4b1-ui.test.mjs")), "4b1 UI 测试文件必须存在");

const BEFORE = {
  "src/yanfield/components/ai/AiPanel.tsx": { tokens: 13802, tokenSim: 0.4004, win32: 0.0676, longest: 167 },
  "src/yanfield/components/ai/use-ai-chat.ts": { tokens: 7252, tokenSim: 0.3921, win32: 0.0105, longest: 41 },
  "src/yanfield/components/ai/ChatHistorySheet.tsx": { tokens: 2364, tokenSim: 0.6626, win32: 0.0553, longest: 81 },
};
const GATES = {
  "src/yanfield/components/ai/AiPanel.tsx": { tokenGate: 0.45, windowGate: 0.1, runGate: 167, strictRun: false, noRegress: true, currentNote: "防退化阈值 tokens<=13802 / tokenSim<45% / win32<10% / longest<=167；后续洁净室目标 tokenSim<35% / win32<5% / longest<=100" },
  "src/yanfield/components/ai/use-ai-chat.ts": { tokenGate: 0.45, windowGate: 0.1, runGate: 45, strictRun: true, noRegress: false, currentNote: "防退化阈值 tokenSim<45% / win32<10% / longest<45（严格）" },
  "src/yanfield/components/ai/ChatHistorySheet.tsx": { tokenGate: 0.7, windowGate: 0.1, runGate: 81, strictRun: false, noRegress: false, currentNote: "防退化阈值 tokenSim<70% / win32<10% / longest<=81；后续洁净室目标 tokenSim<45% / win32<5% / longest<=60" },
};

const metrics = {};
for (const rel of PROD_FILES) {
  const current = tokens(readUtf8Strict(rel));
  const baseline = tokens(readBaseline(rel));
  const similarity = sequenceRatio(current, baseline);
  const win32 = windowCoverage(current, baseline);
  const result = {
    tokens: current.length,
    tokenSim: Number(similarity.ratio.toFixed(4)),
    win32: Number(win32.toFixed(4)),
    longest: similarity.longest,
  };
  metrics[rel] = result;
  const gate = GATES[rel];
  assert.ok(result.tokenSim < gate.tokenGate, `${rel} Token 相似度 ${result.tokenSim} 必须 < ${gate.tokenGate}`);
  assert.ok(result.win32 < gate.windowGate, `${rel} 32-Token 覆盖率 ${(result.win32 * 100).toFixed(2)}% 必须 < ${gate.windowGate * 100}%`);
  if (gate.strictRun) {
    assert.ok(result.longest < gate.runGate, `${rel} 最长连串 ${result.longest} 必须严格 < ${gate.runGate}`);
  } else {
    assert.ok(result.longest <= gate.runGate, `${rel} 最长连串 ${result.longest} 必须 <= ${gate.runGate}`);
  }
  if (gate.noRegress) {
    const before = BEFORE[rel];
    assert.ok(result.tokens <= before.tokens, `${rel} Token 数 ${result.tokens} 不得高于修改前 ${before.tokens}`);
    assert.ok(result.tokenSim <= before.tokenSim, `${rel} 相似度 ${result.tokenSim} 不得高于修改前 ${before.tokenSim}`);
    assert.ok(result.win32 <= before.win32, `${rel} 覆盖率 ${result.win32} 不得高于修改前 ${before.win32}`);
    assert.ok(result.longest <= before.longest, `${rel} 最长连串 ${result.longest} 不得高于修改前 ${before.longest}`);
  }
  console.log(
    `[remediation-4b1] gate ${rel}: tokens=${result.tokens} tokenSim=${result.tokenSim} win32=${(result.win32 * 100).toFixed(2)}% longest=${result.longest}` +
      (gate.noRegress ? ` (before: tokens=${BEFORE[rel].tokens} tokenSim=${BEFORE[rel].tokenSim} win32=${(BEFORE[rel].win32 * 100).toFixed(2)}% longest=${BEFORE[rel].longest})` : ""),
  );
  console.log(`[remediation-4b1] ${rel} ${gate.currentNote}（防退化通过 != 全面版权合规通过）`);
}
console.log("[remediation-4b1] red-line, R2/R3 contracts, registration and quantitative gates passed");
