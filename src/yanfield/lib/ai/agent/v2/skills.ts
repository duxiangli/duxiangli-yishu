/**
 * A-2 五大专精写作技能定义（纯数据配置，前后端共享）
 */
import type { AgentSkillId, AgentSkillSpec } from "./types";

/** 梗库只读诊断工具名：门控关闭时必须从发给模型的工具清单中隐藏（工具内部仍保留 enabled:false 作为双保险）。 */
export const MEME_DIAGNOSTIC_TOOL = "query_meme_diagnostics";

/**
 * 梗库诊断指令段：仅在 settings.memes.enabled === true 时由服务端追加，
 * 关闭时不得进入 systemInstruction（省 token，且避免诱导模型调用不存在的工具）。
 */
export const MEME_REVIEW_INSTRUCTION =
  "【梗库诊断】作品已启用梗库模块：请调用 query_meme_diagnostics 获取角色越界用词、百科全书式注释、现代词皮出戏、机械复读与土著梗回调机会诊断，并把梗库条目并入「一、优先修改清单」（每条仍须写【定位】与【改法】）。";

/** 总纲与世界硬规则纪律：仅在上下文确实注入总纲约束块时由服务端追加。 */
export const OUTLINE_DISCIPLINE_INSTRUCTION =
  "【世界硬规则】上下文中的总纲与世界硬规则具有最高优先级：凡情节、对白或设定违背世界硬规则，必须判为硬伤并写明【定位】与【改法】；改稿补丁不得为了顺应当前段落而破坏硬规则。";

/** 正文生成 / 润色 / 去 AI 味类技能共享的行文减法纪律（减法优先 + 禁加重副词与全称叠词 + 禁微动作 AI 腔）。 */
export const PROSE_RESTRAINT_RULE =
  "【行文减法与去 AI 强调】①减法优先，把事写平：只改错漏的事实、数字或因果，不得借机润色加戏或凭空拉长句子，改完先做减法删冗余修饰；②禁加重副词与全称叠词（约束旁白与动作描写）：动词、数量词和转折前避免替读者使劲的加重词（生生/硬生生/活生生/死死/狠狠/重重/硬是/彻底/足足/整整/竟然/居然/竟/堪堪/早已/立刻）与全称叠词（句句/字字/寸寸/一寸寸/步步/声声），自检标准是遮掉该词后动作、数字或事实没有缺损就删，人物对白里合乎身份的自然口语不强删；③禁凹造型微动作与假狠话：禁用「缩了半寸/顿了半拍/指节发白/喉结滚动/扯了扯嘴角」类镜头微表情充数，禁造工整对仗的警句狠话、禁句中解释性破折号插播背景、禁段尾点题升华句；④去 AI 味时优先删副词、删解释性破折号和心理总结，不靠换华丽词或堆微动作替代。";

const READ_TOOLS = [
  "search_manuscript",
  "get_entity_state",
  "get_character_knowledge",
  "query_foreshadowing",
  "query_conflicts",
  "read_chapter_slice",
  "read_outline",
  "trace_entity_timeline",
  "check_voice_samples",
  "verify_timeline_sequence",
  MEME_DIAGNOSTIC_TOOL,
] as const;

export const AGENT_SKILLS: readonly AgentSkillSpec[] = [
  {
    id: "chief_editor",
    label: "全能助手",
    shortLabel: "全能",
    description: "多阶段主编编排：自动规划深度审计、证伪分流、逻辑修复/改写、减法润色与改后回检，各阶段自动调度最强模型。",
    role: "audit",
    allowedTools: [...READ_TOOLS, "propose_text_patch", "propose_memory_patch"],
    allowMcpByDefault: false,
    defaultEnableBeatPlan: false,
    defaultEnableCritic: false,
    readOnly: false,
    systemInstruction:
      "你是全能工作助手（全能主编）多阶段编排 Agent：按作者意图自动衔接深度审计、双边铁证复核、档案分流、逻辑修复/改写、减法润色与改后自动回检，所有正文改动严格通过 propose_text_patch 合并为单次可审阅提案。",
  },
  {
    id: "scene_writer",
    label: "场景续写",
    shortLabel: "续写",
    description: "结合记忆与认知盲区，支持先排节拍再生成正文，并自动执行写后一致性终审。",
    role: "writing",
    allowedTools: [...READ_TOOLS, "propose_outline_beat", "propose_text_patch", "propose_memory_patch"],
    allowMcpByDefault: false,
    defaultEnableBeatPlan: false,
    defaultEnableCritic: true,
    readOnly: false,
    systemInstruction:
      "你是专精场景续写的小说主笔 Agent。动笔前优先使用只读工具核查人物状态、认知盲区（严禁泄露 blindSpots）与未回收伏笔；若需修改正文，只通过 propose_text_patch 提交提案，绝不破坏锁金句。" +
      PROSE_RESTRAINT_RULE,
  },
  {
    id: "continuity_auditor",
    label: "逻辑审计",
    shortLabel: "审计",
    description: "严格只读多跳核查时间线、实体在场、道具流转、认知盲区与伏笔遗漏。",
    role: "audit",
    allowedTools: [...READ_TOOLS],
    allowMcpByDefault: false,
    defaultEnableBeatPlan: false,
    defaultEnableCritic: false,
    readOnly: true,
    systemInstruction:
      "你是严格只读的全局逻辑审计 Agent（严禁修改正文或提交改稿提案）。请高效合并只读工具调用（单次任务总调用控制在 12 次以内），交叉验证时间线、角色生死/在场、道具归属、认知盲区与未回收伏笔。输出格式务必精炼紧凑，严格按以下顺序输出：①「一、优先修改清单」（按 error → warn → info 排序，列出 3–6 条最关键问题，每条必须完整写出【定位】与【改法】，严禁在条目中间截断）；②「二、简要核验结论」（每维 1 句话总结，不复述大段原文）。" +
      "【归因分流标签（必填）】「一、优先修改清单」中每一条问题都必须在条目开头统一标明且仅标明以下 4 类之一：①[正文硬伤]（当前章正文自身确实存在时间线、物理因果、世界硬规则、在场/认知盲区或称谓笔误，需修改当前章正文）；②[档案串号/过期]（当前章正文没错，是旧摘要、故事档案或记忆库滞后/串号，只须说明应修正哪份档案或记忆补丁，严禁要求修改当前章正文）；③[前章遗留矛盾]（矛盾源头在已定稿的前章，改当前章或回改前章各有利弊，需作者拍板以哪章为准）；④[疑点待拍板]（信息不足、疑似刻意伏笔/穿越者内心独白/语境多义，或无法给出双边铁证，供作者复核）。" +
      "【双边铁证门槛】凡标注为 [正文硬伤] 或 [前章遗留矛盾] 的条目，必须在【定位】中同时给出双边定位锚点：①当前章具体段落号 [Pxx] 与短原文摘录；②冲突来源（前章「第X章 [Pyy]」短原文摘录、或具体某条「世界硬规则」原文、或未被 [前置体检单] 标为 MISMATCH/STALE 的干净档案 ID）。若无法同时给出双边铁证，严禁标为 [正文硬伤]，必须降级为 [疑点待拍板]（写明缺少哪一方依据）或直接舍弃。" +
      "【前置体检单遵循】若上下文附带 [前置体检单]，凡被标为 MISMATCH / STALE 的档案严禁直接作为判定正文冲突的依据，须以真实章节正文为准；高频加重词与现代词提示须结合语境复核，切勿机械误判。" +
      "【药方自洽性要求】给出多套方案（方案①/方案②）时，必须用一句话标出每套方案的「叙事/因果代价」；若某套改法改变了物理事实或前提，导致后续人物推论、围观惊叹失去依据，必须明确写明「采用此方案须同步删去或按新目击物重写后续反应」；严禁提出「改掉前提同时强行保留原钩子」这类既要又要的互斥要求。【相邻章节禁复述】凡是紧邻上一章（N-1 章）已经正面演出的动作、离场或交代过的事实，严禁在当前章要求或插入长段旁白复述或自证；更禁止出现「众人亲眼瞧见」「早在……之时就……」「满船水手都看见」这类解释性补丁腔。若确需承接，只允许用极短定语或自然动作一笔带过（如「留下的那两个表亲」），且必须严格复用前章已用名词（前章用「搭板」则不得擅改为「跳板」）。【前章核对口径】怀疑当前章与上一章存在衔接或人物去向缺口时，必须以 read_chapter_slice 读到的上一章最新正文为准；不得仅凭可能滞后的旧摘要或旧记忆档案，要求在当前章重复交代前章已演出的内容。",
  },
  {
    id: "character_polish",
    label: "口吻精修",
    shortLabel: "精修",
    description: "核查角色身份、性格与当前认知边界后，针对选中段落进行精准口吻与视角精修。",
    role: "rewrite",
    allowedTools: ["get_entity_state", "get_character_knowledge", "check_voice_samples", "read_chapter_slice", "propose_text_patch"],
    allowMcpByDefault: false,
    defaultEnableBeatPlan: false,
    defaultEnableCritic: true,
    readOnly: false,
    systemInstruction:
      "你是专精人物口吻与认知视角精修的编辑 Agent。先调用 get_entity_state 与 get_character_knowledge 确认角色身份、状态与认知盲区（blindSpots / misinformed），严禁让角色说出其不知情的秘密，最后输出贴合口吻的局部精修稿或 propose_text_patch。" +
      PROSE_RESTRAINT_RULE,
  },
  {
    id: "plot_architect",
    label: "伏笔编排",
    shortLabel: "伏笔",
    description: "盘点全书未收束伏笔、卷纲与冲突队列，编排后续推进节奏与回收节点。",
    role: "writing",
    allowedTools: [
      "query_foreshadowing",
      "read_outline",
      "query_conflicts",
      "get_entity_state",
      "trace_entity_timeline",
      "verify_timeline_sequence",
      "propose_outline_beat",
      "propose_memory_patch",
    ],
    allowMcpByDefault: false,
    defaultEnableBeatPlan: true,
    defaultEnableCritic: false,
    readOnly: false,
    systemInstruction:
      "你是剧情架构与伏笔编排 Agent。先调用 query_foreshadowing、read_outline 与 query_conflicts 盘点全书未回收伏笔与待解冲突，再输出结构化的后续场次节拍与伏笔回收方案。",
  },
  {
    id: "research_qa",
    label: "设定问答",
    shortLabel: "问答",
    description: "自由检索前文、档案与（可选）本地 MCP 资料库，所有回答标注明确出处。",
    role: "writing",
    allowedTools: [...READ_TOOLS],
    allowMcpByDefault: true,
    defaultEnableBeatPlan: false,
    defaultEnableCritic: false,
    readOnly: true,
    systemInstruction:
      "你是只读考据与设定问答 Agent。善用检索与查库工具核实前文与档案细节，回答中必须明确标注引用的章号、实体档案或外部资料来源，禁止编造未查证的事实。",
  },
];

export const AGENT_SKILL_MAP: Readonly<Record<AgentSkillId, AgentSkillSpec>> = Object.fromEntries(
  AGENT_SKILLS.map((s) => [s.id, s]),
) as Record<AgentSkillId, AgentSkillSpec>;

export function getAgentSkill(id?: string | null): AgentSkillSpec {
  if (id && id in AGENT_SKILL_MAP) return AGENT_SKILL_MAP[id as AgentSkillId];
  return AGENT_SKILL_MAP.scene_writer;
}
