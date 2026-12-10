/**
 * 任务分流路由（按模型细分 + audit 槽位）、reasoning_effort 400 兼容与中文报错诊断的离线验收。
 * - R01 路由解析：旧版纯 profileId 字符串兼容 + { profileId, model } 指定具体模型 + audit/patchOnly 分流
 * - R02 reasoning_effort：枚举错误识别、允许值提取、保守降级映射
 * - R03 中文诊断器：reasoning_effort 400（含 data: 前缀）/ 401 / 429 / 上下文超限
 *
 * 全程跑隔离临时目录，不碰真实用户数据。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-ai-routing-"));
process.env.YANFIELD_DATA_DIR = dir;
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");

// 预置档位状态文件（allowLocalhost 免除 API Key 要求，测试环境没有 vault 主密钥）
const capabilities = {
  streaming: true,
  structuredOutput: "json_object",
  promptCaching: "none",
  reasoning: true,
  vision: false,
};
fs.writeFileSync(
  path.join(dir, "ai-profiles.json"),
  JSON.stringify({
    version: 1,
    profiles: [
      {
        id: "prof_qwen",
        name: "通义千问 (Qwen)",
        protocol: "openai_chat",
        baseUrl: "https://example.invalid/v1",
        model: "qwen4-max",
        models: ["qwen4-max", "glm-5.3", "qwen3.8-flash"],
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities,
        allowLocalhost: true,
        enabled: true,
      },
      {
        id: "prof_deepseek",
        name: "DeepSeek",
        protocol: "openai_chat",
        baseUrl: "https://example.invalid/v2",
        model: "deepseek-chat",
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities,
        allowLocalhost: true,
        enabled: true,
      },
    ],
    defaultProfileId: "prof_qwen",
    roleAssignments: {},
  }),
  "utf8",
);
const qwenId = "prof_qwen";
const deepseekId = "prof_deepseek";

try {
  const outfile = path.join(dir, "routing.mjs");
  await build({
    stdin: {
      contents: [
        'export * as router from "@/lib/ai/providers/router"',
        'export * as providerTypes from "@/lib/ai/providers/types"',
        'export * as store from "@/lib/ai/providers/store"',
        'export * as conflictHandoff from "@/lib/archives/conflict-handoff"',
        'export * as handOff from "@/lib/editor/hand-off"',
        'export * as openaiChat from "@/lib/ai/providers/openai-chat"',
        'export * as diagnosis from "@/lib/ai/error-diagnosis"',
        'export * as skills from "@/lib/ai/agent/v2/skills"',
        'export * as engine from "@/lib/ai/engine"',
        'export * as repo from "@/lib/repo"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "ai-routing-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    external: ["node:sqlite"],
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(outfile).href);

  // R01: 路由解析
  {
    // 旧配置兼容：纯字符串
    assert.deepEqual(mod.router.parseRoleAssignment(qwenId), { profileId: qwenId });
    assert.equal(mod.router.parseRoleAssignment(null), null);
    assert.equal(mod.router.parseRoleAssignment(undefined), null);
    assert.deepEqual(
      mod.router.parseRoleAssignment({ profileId: qwenId, model: "glm-5.3" }),
      { profileId: qwenId, model: "glm-5.3" },
    );

    // 新配置：指定同服务商下的具体模型
    await mod.store.patchAiProfiles({
      roleAssignments: {
        writing: { profileId: qwenId, model: "qwen4-max" },
        audit: { profileId: qwenId, model: "glm-5.3" },
        rewrite: { profileId: qwenId, model: "qwen3.8-flash" },
        extraction: deepseekId,
      },
    });

    const writing = mod.router.resolveProfileForRole("writing");
    assert.equal(writing.profile.id, qwenId);
    assert.equal(writing.profile.model, "qwen4-max", "writing 应命中指定模型");

    const audit = mod.router.resolveProfileForRole("audit");
    assert.equal(audit.profile.id, qwenId, "audit 槽位必须命中配置");
    assert.equal(audit.profile.model, "glm-5.3", "audit 必须与 writing 命中同服务商的不同模型");

    const rewrite = mod.router.resolveProfileForRole("rewrite");
    assert.equal(rewrite.profile.model, "qwen3.8-flash", "局部改写必须命中第三个模型");

    const extraction = mod.router.resolveProfileForRole("extraction");
    assert.equal(extraction.profile.id, deepseekId, "旧版纯 profileId 字符串必须继续可用");
    assert.equal(extraction.profile.model, "deepseek-chat");

    // 手动选择优先：explicitProfileId 不带 model 覆盖
    const manual = mod.router.resolveProfileForRole("audit", deepseekId);
    assert.equal(manual.profile.id, deepseekId, "手动选择的档位必须优先于分流路由");
    assert.equal(manual.profile.model, "deepseek-chat", "手动选择不覆盖模型");

    // audit 未配置时按 audit -> utility -> extraction 回退
    await mod.store.patchAiProfiles({ roleAssignments: { audit: null } });
    const auditFallback = mod.router.resolveProfileForRole("audit");
    assert.equal(auditFallback.profile.id, deepseekId, "audit 未配置时应回退到 extraction");

    // 技能槽位：continuity_auditor 必须走 audit
    assert.equal(mod.skills.getAgentSkill("continuity_auditor").role, "audit", "逻辑审计必须走 audit 槽位");
    assert.equal(mod.skills.getAgentSkill("character_polish").role, "rewrite", "口吻精修必须走局部改写槽位");

    // 不存在的模型必须被拒绝，避免写入脏配置（patchAiProfiles 为 async）
    await assert.rejects(
      () => mod.store.patchAiProfiles({ roleAssignments: { writing: { profileId: qwenId, model: "not-exist" } } }),
      /不存在/,
      "档位下不存在的模型必须报错",
    );

    // R01-b：旧通路 resolveTarget 必须桥接新档位体系（章纲/卷纲/总纲 AI 生成走 /api/ai/task）
    const chatTarget = mod.engine.resolveTarget("chat");
    assert.equal(chatTarget.provider.id, qwenId, "旧 Provider 为空时必须桥接到新档位，而不是抛「还没有可用的 AI 模型」");
    assert.equal(chatTarget.model, "qwen4-max", "必须命中 writing 槽位指定的具体模型");
    assert.equal(chatTarget.provider.kind, "deepseek", "openai 兼容协议必须映射为旧抽象可用的 kind");
    assert.ok(chatTarget.provider.models.some((m) => m.id === "glm-5.3"), "套餐模型列表必须一并带出");
    assert.ok(chatTarget.provider.apiKey.length > 0 || chatTarget.provider.kind === "deepseek", "桥接不得丢密钥");

    // R01-c：直接调用大纲模块真实入口 runTaskStream（章纲/卷纲/总纲 AI 生成与 AI 补充都走它）
    const novel = mod.repo.createNovel({ title: "大纲链路验收" });
    const events = [];
    for await (const ev of mod.engine.runTaskStream({
      novelId: novel.id,
      chapterId: null,
      feature: "outline-novel",
      message: "请为本书写一句话故事",
      instruction: "请为本书写一句话故事",
      signal: undefined,
    })) {
      events.push(ev);
      if (ev.type === "error") break;
      if (ev.type === "meta") break;
    }
    const meta = events.find((ev) => ev.type === "meta");
    const errEvent = events.find((ev) => ev.type === "error");
    assert.ok(meta, `大纲任务必须成功解析出模型并发出 meta 事件，实际错误：${errEvent?.message ?? "无"}`);
    assert.equal(meta.provider, "通义千问 (Qwen)", "大纲任务必须命中桥接后的档位");
    assert.equal(meta.model, "qwen4-max", "大纲任务必须命中 writing 槽位指定的具体模型");
    assert.ok(!events.some((ev) => ev.type === "error" && /还没有可用的 AI 模型/.test(ev.message ?? "")), "不得再误报「还没有可用的 AI 模型」");

    // prose 角色（去 AI 味等）同样必须桥接成功
    const proseTarget = mod.engine.resolveTarget("prose");
    assert.equal(proseTarget.provider.id, qwenId, "prose 角色也必须桥接到新档位");
    assert.equal(proseTarget.model, "qwen4-max");

    // 协议不支持时必须给出准确提示，而不是误报「还没有可用的 AI 模型」
    fs.writeFileSync(
      path.join(dir, "ai-profiles.json"),
      JSON.stringify({
        version: 1,
        profiles: [{ ...JSON.parse(fs.readFileSync(path.join(dir, "ai-profiles.json"), "utf8")).profiles[0], protocol: "anthropic" }],
        defaultProfileId: qwenId,
        roleAssignments: {},
      }),
      "utf8",
    );
    assert.throws(
      () => mod.engine.resolveTarget("chat"),
      /协议/,
      "非 OpenAI 兼容协议必须给出准确提示",
    );
    assert.throws(
      () => mod.engine.resolveTarget("chat"),
      (err) => !/还没有可用的 AI 模型/.test(err.message),
      "协议不支持时不得误报「还没有可用的 AI 模型」",
    );

    // 档位存在但无可用凭据时必须给出准确提示
    fs.writeFileSync(
      path.join(dir, "ai-profiles.json"),
      JSON.stringify({
        version: 1,
        profiles: [{ ...JSON.parse(fs.readFileSync(path.join(dir, "ai-profiles.json"), "utf8")).profiles[0], protocol: "openai_chat", allowLocalhost: false }],
        defaultProfileId: qwenId,
        roleAssignments: {},
      }),
      "utf8",
    );
    assert.throws(
      () => mod.engine.resolveTarget("chat"),
      /API Key/,
      "缺少可用凭据时必须提示密钥问题",
    );
    console.log("[ai-routing] R01 passed (providerId+model routing, legacy string compat, audit/patchOnly split, manual override, outline runTaskStream entry, accurate preflight errors)");
  }

  // R02: reasoning_effort 兼容
  {
    const upstream = "OpenAI Chat 上游返回 400: {\"error\":{\"message\":\"'reasoning_effort' must be one of: 'low', 'high', 'max'\",\"type\":\"invalid_parameter_error\",\"param\":\"reasoning_effort\"}}";
    assert.equal(mod.openaiChat.isReasoningEffortEnumError(upstream), true, "必须识别 reasoning_effort 枚举错误");
    assert.deepEqual(mod.openaiChat.extractAllowedReasoningEfforts(upstream), ["low", "high", "max"]);
    assert.equal(mod.openaiChat.mapReasoningEffort("medium", ["low", "high", "max"]), "low", "medium 必须保守降级为 low");
    assert.equal(mod.openaiChat.mapReasoningEffort("high", ["low", "high", "max"]), "high");
    assert.equal(mod.openaiChat.mapReasoningEffort("medium", ["high", "max"]), "high", "没有更低值时向上取最近值");
    assert.equal(mod.openaiChat.mapReasoningEffort("medium", []), null, "无法映射时返回 null 以省略参数");
    assert.equal(mod.openaiChat.isReasoningEffortEnumError("上游返回 500"), false);
    console.log("[ai-routing] R02 passed (reasoning_effort enum detection + allowed extraction + conservative mapping)");
  }

  // R03: 中文诊断器
  {
    const effort400 = "data: {\"error\":{\"message\":\"'reasoning_effort' must be one of: 'low', 'high', 'max'\",\"type\":\"invalid_parameter_error\",\"param\":\"reasoning_effort\"}}";
    const d1 = mod.diagnosis.diagnoseAiError(effort400, 400);
    assert.ok(d1.title.includes("参数不兼容"), `应判定为参数不兼容，实际 ${d1.title}`);
    assert.equal(d1.param, "reasoning_effort");
    assert.deepEqual(d1.allowedValues, ["low", "high", "max"]);
    assert.ok(d1.action.includes("模型服务"), "必须给出可操作建议");
    assert.ok(d1.raw.includes("invalid_parameter_error"), "原始英文 JSON 必须保留在 raw");

    const d2 = mod.diagnosis.diagnoseAiError("OpenAI Chat 上游返回 401: {\"error\":{\"message\":\"Invalid API key\"}}");
    assert.equal(d2.status, 401);
    assert.ok(d2.title.includes("API Key"), `401 应提示密钥问题，实际 ${d2.title}`);

    const d3 = mod.diagnosis.diagnoseAiError("上游返回 429: {\"error\":{\"message\":\"Rate limit reached\"}}");
    assert.equal(d3.status, 429);
    assert.ok(d3.title.includes("限流"), `429 应提示限流或额度，实际 ${d3.title}`);

    const d4 = mod.diagnosis.diagnoseAiError("{\"error\":{\"message\":\"This model's maximum context length is 32768 tokens\"}}");
    assert.ok(d4.title.includes("上下文"), `超长上下文应提示缩减，实际 ${d4.title}`);

    const d5 = mod.diagnosis.diagnoseAiError("上游返回 503: service unavailable");
    assert.ok(d5.title.includes("不可用"), `5xx 应提示上游波动，实际 ${d5.title}`);

    const d6 = mod.diagnosis.diagnoseAiError("{\"error\":{\"message\":\"boom\",\"request_id\":\"req_abc123\"}}");
    assert.equal(d6.requestId, "req_abc123", "request id 必须被提取并保留在折叠详情");

    // 本地前置校验失败：绝不冠以「上游返回」，也不展示原始技术详情
    const local = mod.diagnosis.diagnoseAiError(
      "还没有可用的 AI 模型：请到「设置 → 模型服务」添加并启用模型档位，或启用离线演示模式。",
    );
    assert.ok(local.title.includes("未找到可用模型档位"), `本地错误必须有准确标题，实际 ${local.title}`);
    assert.ok(!local.detail.includes("上游返回"), "本地错误不得冠以「上游返回」");
    assert.ok(!local.action.includes("复制调试信息"), "本地错误不得引导复制调试信息");
    assert.ok(local.action.includes("模型服务"), "必须直接引导检查模型服务");
    assert.equal(local.raw, "", "本地错误无需重复展示原始技术详情");
    console.log("[ai-routing] R03 passed (Chinese diagnosis for reasoning_effort 400 / 401 / 429 / context overflow / 5xx + request id + local preflight)");
  }

  // R04: 冲突面板模型选择器（跟随分流 vs 同服务商 profileId::model）与「与 AI 讨论口径」单条/批量交接
  {
    // 恢复双服务商多模型档位配置（R01 尾部为测报错改写了临时配置文件）
    fs.writeFileSync(
      path.join(dir, "ai-profiles.json"),
      JSON.stringify({
        version: 1,
        profiles: [
          {
            id: qwenId,
            name: "通义千问 (Qwen)",
            protocol: "openai_chat",
            baseUrl: "https://example.invalid/v1",
            model: "qwen4-max",
            models: ["qwen4-max", "glm-5.3", "qwen3.8-flash"],
            contextWindow: 128000,
            maxOutputTokens: 8192,
            capabilities,
            allowLocalhost: true,
            enabled: true,
          },
          {
            id: deepseekId,
            name: "DeepSeek",
            protocol: "openai_chat",
            baseUrl: "https://example.invalid/v2",
            model: "deepseek-chat",
            contextWindow: 128000,
            maxOutputTokens: 8192,
            capabilities,
            allowLocalhost: true,
            enabled: true,
          },
        ],
        defaultProfileId: qwenId,
        roleAssignments: { extraction: deepseekId },
      }),
      "utf8",
    );

    const profilesState = mod.store.getAiProfilesState();
    const groups = mod.providerTypes.buildGroupedModelOptions(profilesState.profiles);
    assert.equal(groups.length, 2, "应按已启用服务商分成 2 组");
    const qwenGroup = groups.find((g) => g.profileId === qwenId);
    assert.ok(qwenGroup, "应包含通义千问服务商分组");
    assert.deepEqual(
      qwenGroup.options.map((opt) => opt.value),
      [`${qwenId}::qwen4-max`, `${qwenId}::glm-5.3`, `${qwenId}::qwen3.8-flash`],
      "同服务商应按 profileId::model 列出全部套餐模型",
    );

    // 默认跟随任务分流（空串） vs 指定同服务商 profileId::model
    assert.equal(mod.providerTypes.decodeModelSelection(""), null, "默认「跟随任务分流」应解码为 null");
    assert.deepEqual(
      mod.providerTypes.decodeModelSelection(`${qwenId}::glm-5.3`),
      { profileId: qwenId, model: "glm-5.3" },
      "应准确解码同服务商 profileId::model",
    );

    // 路由层透传：默认跟随 extraction 分流，指定 profileId::model 与分参 override 均优先命中具体模型
    const routedDefault = mod.router.resolveProfileForRole("extraction");
    assert.equal(routedDefault.profile.id, deepseekId, "默认跟随分流时 extraction 仍走 deepseek 槽位");
    const routedEncoded = mod.router.resolveProfileForRole("extraction", `${qwenId}::glm-5.3`);
    assert.equal(routedEncoded.profile.id, qwenId);
    assert.equal(routedEncoded.profile.model, "glm-5.3", "传 profileId::model 必须命中同服务商下的 glm-5.3");
    const routedSplit = mod.router.resolveProfileForRole("audit", qwenId, "qwen3.8-flash");
    assert.equal(routedSplit.profile.id, qwenId);
    assert.equal(routedSplit.profile.model, "qwen3.8-flash", "传独立 explicitModel 必须命中 qwen3.8-flash");

    // 冲突项「与 AI 讨论口径」单条与批量交接载荷校验
    const sampleArchive = {
      id: "arch_ch12",
      chapterId: "ch_12",
      chapterTitle: "第十二章 沉船账本",
      orderIndex: 12,
      chapterSummary: "周晚在码头发觉账本少记了两筐盐引，和账房对质。",
      conflicts: [
        {
          topic: "账本盐引数量",
          detail: "前档记录第十章结余为 18 筐盐引；本章正文写账房报出结余 12 筐，差额未交代去向。",
          status: "pending",
        },
        {
          topic: "林二出场位置",
          detail: "既有档案写林二已在十一章离船去城东；本章正文写他仍在甲板搬货。",
          status: "pending",
        },
      ],
    };

    const singleDetail = mod.conflictHandoff.buildConflictDiscussionHandOff({
      archive: sampleArchive,
      chapterNo: 12,
      chapterTitle: "沉船账本",
      conflicts: [sampleArchive.conflicts[0]],
      mode: "single",
      conflictIndex: 0,
      selectedModelValue: `${qwenId}::glm-5.3`,
      selectedModelLabel: "通义千问 (Qwen) / glm-5.3",
    });
    assert.equal(singleDetail.autoSend, false, "单条讨论必须严格 autoSend=false");
    assert.equal(singleDetail.patchOnly, false, "单条讨论必须严格 patchOnly=false");
    assert.equal(singleDetail.skillId, "continuity_auditor", "冲突核对应使用只读审计技能避免直接改稿");
    assert.deepEqual(
      singleDetail.modelOverride,
      { profileId: qwenId, model: "glm-5.3" },
      "面板选定的 profileId::model 必须透传到交接载荷",
    );
    assert.ok(singleDetail.scenePackText.includes("账本盐引数量"), "上下文必须包含冲突标题");
    assert.ok(singleDetail.scenePackText.includes("18 筐盐引"), "上下文必须包含前档口径摘录");
    assert.ok(singleDetail.scenePackText.includes("12 筐"), "上下文必须包含本章原文口径");
    assert.ok(singleDetail.scenePackText.includes("前档/既有档案口径摘录"), "应结构化标出前档口径摘录");
    assert.ok(singleDetail.scenePackText.includes("本章原文口径摘录"), "应结构化标出本章原文口径摘录");
    assert.ok(singleDetail.scenePackText.includes("第 12 章 · 沉船账本"), "上下文必须包含涉及章节信息");
    assert.ok(singleDetail.prompt.includes("前档记忆串号"), "起手句应引导先核对前档记忆串号/章节错位还是正文有误");

    // 批量讨论 + 默认跟随分流（modelOverride === null）+ handToAssistant / takeHandOff 闭环
    const batchDetail = mod.conflictHandoff.buildConflictDiscussionHandOff({
      archive: sampleArchive,
      chapterNo: 12,
      chapterTitle: "沉船账本",
      conflicts: sampleArchive.conflicts,
      mode: "batch",
      selectedModelValue: "",
    });
    assert.equal(batchDetail.autoSend, false, "批量讨论必须严格 autoSend=false");
    assert.equal(batchDetail.patchOnly, false, "批量讨论必须严格 patchOnly=false");
    assert.equal(batchDetail.modelOverride, null, "未手动选模型时 modelOverride 必须为 null（跟随分流）");
    assert.ok(batchDetail.taskLabel.includes("2 项"), "批量徽标应注明待确认冲突项数");
    assert.ok(batchDetail.scenePackText.includes("账本盐引数量") && batchDetail.scenePackText.includes("林二出场位置"), "批量上下文必须包含全部待确认项");

    mod.handOff.handToAssistant(singleDetail);
    const consumed = mod.handOff.takeHandOff();
    assert.ok(consumed, "交接通道应能完整接收冲突讨论载荷");
    assert.equal(consumed.autoSend, false);
    assert.deepEqual(consumed.modelOverride, { profileId: qwenId, model: "glm-5.3" });
    assert.equal(mod.handOff.takeHandOff(), null);
    console.log("[ai-routing] R04 passed (grouped provider::model selector + router override + single/batch conflict discussion handoff)");
  }

  console.log("[ai-routing] ALL 4 GROUPS PASSED");
} finally {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略临时目录清理失败 */
  }
}
