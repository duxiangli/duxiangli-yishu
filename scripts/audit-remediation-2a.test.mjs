/**
 * 审计整改阶段 2a 验收测试：洁净室重写后的数据层兼容性、红线与相似度门禁。
 *
 * 覆盖：
 *  1. repo 门面导出完整性（子模块并集 + 白名单）与核心 CRUD / 行为回归；
 *  2. types 运行时导出与洁净室基线完全一致（23 个导出，含常量值与 applyAgentOverride 行为）；
 *  3. 红线源码扫描：0 同处 `; import`、0 人工 `import { a as b }` 别名、lib/types/* 0 `node:*` 导入；
 *  4. Fail-Closed 32-token 覆盖门禁：读取 082a52c7 基线，repo 合计 < 25%，types 合计 < 30%。
 *
 * 纯 node:assert + esbuild 临时打包 + 隔离临时数据目录，零外网。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";

const REWRITTEN_FILES = [
  "src/yanfield/lib/repo/shared.ts",
  "src/yanfield/lib/repo/manuscript.ts",
  "src/yanfield/lib/repo/codex.ts",
  "src/yanfield/lib/repo/ai.ts",
  "src/yanfield/lib/repo/metrics.ts",
  "src/yanfield/lib/repo/workspace.ts",
  "src/yanfield/lib/types/constants.ts",
  "src/yanfield/lib/types/novel.ts",
  "src/yanfield/lib/types/story.ts",
  "src/yanfield/lib/types/ai.ts",
  "src/yanfield/lib/types/settings.ts",
];

const REPO_GROUP = [
  "src/yanfield/lib/repo.ts",
  "src/yanfield/lib/repo/shared.ts",
  "src/yanfield/lib/repo/manuscript.ts",
  "src/yanfield/lib/repo/codex.ts",
  "src/yanfield/lib/repo/ai.ts",
  "src/yanfield/lib/repo/metrics.ts",
  "src/yanfield/lib/repo/workspace.ts",
];

const TYPES_GROUP = [
  "src/yanfield/lib/types.ts",
  "src/yanfield/lib/types/constants.ts",
  "src/yanfield/lib/types/novel.ts",
  "src/yanfield/lib/types/story.ts",
  "src/yanfield/lib/types/ai.ts",
  "src/yanfield/lib/types/settings.ts",
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yishu-remediation-2a-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;

/* ------------------------------ Fail-Closed 基线 ------------------------------ */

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
    assert.fail(`Fail-Closed：无法读取洁净室基线 ${BASELINE}:${rel} —— ${detail}`);
  }
}

/* ------------------------------ 32-token 覆盖 ------------------------------ */

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
}

function tokens(src) {
  const clean = stripComments(src);
  return clean.match(/[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|[^\s]/g) ?? [];
}

function baselineWindowSet(toks, width = 32) {
  const set = new Set();
  for (let i = 0; i + width <= toks.length; i += 1) {
    set.add(toks.slice(i, i + width).join("\u0001"));
  }
  return set;
}

function windowCoverage(current, windows, width = 32) {
  if (current.length < width) return { ratio: 0, hit: 0, total: 0 };
  let hit = 0;
  let total = 0;
  for (let i = 0; i + width <= current.length; i += 1) {
    total += 1;
    if (windows.has(current.slice(i, i + width).join("\u0001"))) hit += 1;
  }
  return { ratio: total ? hit / total : 0, hit, total };
}

let databaseHandle;
let bundleMod;

try {
  /* ================================================================
   * 1. 红线源码扫描
   * ============================================================== */
  for (const rel of REWRITTEN_FILES) {
    assert.ok(fs.existsSync(abs(rel)), `目标文件必须存在：${rel}`);
    const src = fs.readFileSync(abs(rel), "utf8");
    for (const [index, line] of src.split(/\r?\n/).entries()) {
      assert.equal(/;\s*import\b/.test(line), false, `${rel}:${index + 1} 不得出现同一行 \`; import\``);
    }
    for (const match of src.matchAll(/import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\b/g)) {
      assert.equal(/\bas\b/.test(match[1]), false, `${rel} 不得使用人工 \`import { a as b }\` 别名：${match[0].slice(0, 80)}`);
    }
  }

  const typesDir = abs("src/yanfield/lib/types");
  const typeModuleFiles = fs.readdirSync(typesDir).filter((name) => name.endsWith(".ts"));
  assert.ok(typeModuleFiles.length >= 7, `lib/types 目录应符合拆分布局，实际文件数 ${typeModuleFiles.length}`);
  for (const name of typeModuleFiles) {
    const src = fs.readFileSync(path.join(typesDir, name), "utf8");
    assert.equal(
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/.test(src),
      false,
      `lib/types/${name} 必须保持浏览器安全，不得导入 node:*`,
    );
  }
  console.log("[remediation-2a] red-line source checks passed (no inline ;import, no manual import alias, types zero node:*)");

  /* ================================================================
   * 2. Fail-Closed 32-token 覆盖门禁
   * ============================================================== */
  for (const [label, baseRel, files, gate] of [
    ["repo", "src/yanfield/lib/repo.ts", REPO_GROUP, 0.25],
    ["types", "src/yanfield/lib/types.ts", TYPES_GROUP, 0.3],
  ]) {
    const baselineSource = readBaseline(baseRel);
    assert.ok(typeof baselineSource === "string" && baselineSource.length > 0, `基线 ${baseRel} 不得为空`);
    const baselineTokens = tokens(baselineSource);
    assert.ok(baselineTokens.length >= 200, `基线 ${baseRel} 分词规模异常：${baselineTokens.length}`);
    const windows = baselineWindowSet(baselineTokens);
    const currentSource = files.map((rel) => fs.readFileSync(abs(rel), "utf8")).join("\n");
    const currentTokens = tokens(currentSource);
    const cov = windowCoverage(currentTokens, windows);
    assert.ok(cov.total > 0, `${label} 当前代码分词过少，无法计算覆盖率`);
    assert.ok(
      cov.ratio < gate,
      `${label} 32-token 覆盖门禁未通过：${(cov.ratio * 100).toFixed(2)}% (${cov.hit}/${cov.total}) 必须 < ${(gate * 100).toFixed(0)}%`,
    );
    console.log(
      `[remediation-2a] 32-token coverage ${label}: ${(cov.ratio * 100).toFixed(2)}% (${cov.hit}/${cov.total}) < ${(gate * 100).toFixed(0)}%`,
    );
  }

  /* ================================================================
   * 打包当前代码与基线类型，供运行时对比
   * ============================================================== */
  const baselineTypesFile = path.join(dir, "baseline-types.ts");
  fs.writeFileSync(baselineTypesFile, readBaseline("src/yanfield/lib/types.ts"), "utf8");

  const entryFile = path.join(dir, "entry.ts");
  const exportsMap = [
    ["repo", "src/yanfield/lib/repo.ts"],
    ["providerCredentials", "src/yanfield/lib/secrets/provider-credentials.ts"],
    ["repoAi", "src/yanfield/lib/repo/ai.ts"],
    ["repoCodex", "src/yanfield/lib/repo/codex.ts"],
    ["repoManuscript", "src/yanfield/lib/repo/manuscript.ts"],
    ["repoMetrics", "src/yanfield/lib/repo/metrics.ts"],
    ["repoShared", "src/yanfield/lib/repo/shared.ts"],
    ["repoWorkspace", "src/yanfield/lib/repo/workspace.ts"],
    ["db", "src/yanfield/lib/db/index.ts"],
    ["types", "src/yanfield/lib/types.ts"],
  ];
  fs.writeFileSync(
    entryFile,
    [
      ...exportsMap.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`),
      `export * as baselineTypes from ${JSON.stringify(baselineTypesFile)};`,
    ].join("\n"),
    "utf8",
  );

  const bundleFile = path.join(dir, "remediation-2a.mjs");
  await esbuild.build({
    entryPoints: [entryFile],
    outfile: bundleFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["node:sqlite"],
    alias: {
      "@": abs("src/yanfield"),
      "next/server": abs("src/shims/next-server.ts"),
    },
    logLevel: "silent",
  });
  bundleMod = await import(pathToFileURL(bundleFile).href);
  const { repo, db, types, baselineTypes } = bundleMod;
  databaseHandle = db;

  /* ================================================================
   * 3. 常量运行时严格对比（23 个导出）
   * ============================================================== */
  {
    const expectedKeys = [
      "AGENTS",
      "AI_FEATURE_LABEL",
      "ARCHIVE_STATUS_LABEL",
      "BLUEPRINT_TENSIONS",
      "BLUEPRINT_TENSION_LABEL",
      "CHAPTER_STATUS_LABEL",
      "CHARACTER_ROLE_LABEL",
      "COVER_KEYS",
      "COVER_STYLES",
      "CUSTOM_AGENT",
      "DEFAULT_APP_SETTINGS",
      "DEFAULT_CONTEXT_CONFIG",
      "DEFAULT_MEME_CONFIG",
      "FORESHADOW_STATUS_LABEL",
      "GENRES",
      "LOCATION_KINDS",
      "LOCATION_KIND_LABEL",
      "MAX_CONTEXT_BUDGET",
      "MAX_OUTPUT_TOKENS",
      "NOVEL_STATUS_LABEL",
      "WORLD_CATEGORY_LABEL",
      "WORLD_IMPORTANCE_LABEL",
      "applyAgentOverride",
    ].sort();
    const baselineKeys = Object.keys(baselineTypes).filter((key) => key !== "default").sort();
    const currentKeys = Object.keys(types).filter((key) => key !== "default").sort();
    assert.equal(expectedKeys.length, 23);
    assert.deepEqual(currentKeys, expectedKeys, "当前 types 运行时导出名必须与约定 23 项一致");
    assert.deepEqual(
      baselineKeys,
      expectedKeys.filter((key) => key !== "DEFAULT_MEME_CONFIG"),
      "基线 types 运行时导出应与约定的 23 项去掉后续新增 DEFAULT_MEME_CONFIG 一致",
    );

    for (const key of baselineKeys) {
      const baseValue = baselineTypes[key];
      const curValue = types[key];
      if (typeof baseValue === "function") {
        assert.equal(typeof curValue, "function", `${key} 必须保持函数导出`);
        continue;
      }
      if (key === "DEFAULT_APP_SETTINGS") continue;
      assert.equal(
        JSON.stringify(curValue),
        JSON.stringify(baseValue),
        `${key} 的值或键顺序与基线不一致`,
      );
      assert.deepEqual(curValue, baseValue, `${key} 与基线值不一致`);
    }

    const expectedMemeConfig = {
      enabled: false,
      defaultIntensity: "medium",
      defaultAdaptation: "auto",
      autoSelect: true,
      cooldownDays: 14,
      promptBudget: 2400,
    };
    assert.deepEqual(types.DEFAULT_MEME_CONFIG, expectedMemeConfig, "DEFAULT_MEME_CONFIG 默认值不符合约定");

    // 默认设置：基线已有字段逐项相等，后续版本追加字段按约定补齐且顺序稳定
    const baseSettings = baselineTypes.DEFAULT_APP_SETTINGS;
    const baseSettingKeys = Object.keys(baseSettings);
    for (const field of baseSettingKeys) {
      assert.equal(
        JSON.stringify(types.DEFAULT_APP_SETTINGS[field]),
        JSON.stringify(baseSettings[field]),
        `DEFAULT_APP_SETTINGS.${field} 与基线不一致`,
      );
      assert.deepEqual(types.DEFAULT_APP_SETTINGS[field], baseSettings[field], `DEFAULT_APP_SETTINGS.${field} 值不一致`);
    }
    const extraSettingFields = [
      "standaloneSetupCompleted",
      "rag",
      "styleDna",
      "goldenSnippets",
      "memes",
      "memoryAutoExtractOnLeave",
      "memoryAutoExtractMinCharDelta",
    ];
    assert.deepEqual(
      Object.keys(types.DEFAULT_APP_SETTINGS),
      [...baseSettingKeys, ...extraSettingFields],
      "DEFAULT_APP_SETTINGS 字段顺序应与基线追加顺序一致",
    );
    assert.equal(types.DEFAULT_APP_SETTINGS.standaloneSetupCompleted, false);
    assert.deepEqual(types.DEFAULT_APP_SETTINGS.rag, { enabled: false, providerId: null, model: "", topK: 6 });
    assert.deepEqual(types.DEFAULT_APP_SETTINGS.styleDna, { summary: "", forbiddenWords: [] });
    assert.deepEqual(types.DEFAULT_APP_SETTINGS.goldenSnippets, []);
    assert.deepEqual(types.DEFAULT_APP_SETTINGS.memes, expectedMemeConfig, "默认设置应引用 DEFAULT_MEME_CONFIG");
    assert.equal(types.DEFAULT_APP_SETTINGS.memoryAutoExtractOnLeave, false);
    assert.equal(types.DEFAULT_APP_SETTINGS.memoryAutoExtractMinCharDelta, 150);

    const sampleAgents = [...baselineTypes.AGENTS, baselineTypes.CUSTOM_AGENT];
    const overrides = [
      undefined,
      null,
      {},
      { name: "  新名字  " },
      { role: "新角色", description: "新描述" },
      { greeting: "你好，今天写什么" },
      { name: "", role: "   " },
      { instructions: "  只给三条建议  " },
      { name: "甲", instructions: "自定义指令" },
    ];
    for (const agent of sampleAgents) {
      for (const override of overrides) {
        const expected = baselineTypes.applyAgentOverride(agent, override);
        const actual = types.applyAgentOverride(agent, override);
        assert.deepEqual(actual, expected, `applyAgentOverride 行为与基线不一致：${JSON.stringify(override)}`);
      }
    }
    console.log("[remediation-2a] types runtime exports passed (23 exports verified; baseline values + applyAgentOverride behavior)");
  }

  /* ================================================================
   * 4. repo 门面导出完整性
   * ============================================================== */
  {
    const keysOf = (part) => Object.keys(part).filter((key) => key !== "default");
    const expected = new Set([
      ...keysOf(bundleMod.repoAi),
      ...keysOf(bundleMod.repoCodex),
      ...keysOf(bundleMod.repoManuscript),
      ...keysOf(bundleMod.repoWorkspace),
      "recordWordDelta",
      "recordAiTokens",
    ]);
    const actual = new Set(Object.keys(repo));
    assert.deepEqual([...expected].filter((key) => !actual.has(key)), [], "repo 门面缺少子模块导出");
    assert.deepEqual([...actual].filter((key) => !expected.has(key)), [], "repo 门面不得增加未约定的导出");
    assert.equal(actual.size, 92, `repo 门面导出数应保持 92，实际 ${actual.size}`);
    for (const leak of ["s", "n", "b", "norm", "patch", "localDayRange", "tokenBucket"]) {
      assert.equal(actual.has(leak), false, `内部助手 ${leak} 不得泄漏到 repo 门面`);
    }
    console.log("[remediation-2a] repo export integrity passed (92 exports, no internal helper leaks)");
  }

  /* ================================================================
   * 5. 核心 CRUD / 行为回归
   * ============================================================== */
  {
    /* ---------- 作品 / 卷 / 章 / 大纲 ---------- */
    const novel = repo.createNovel({ title: "长夜行", author: "测试作者", tags: ["悬疑"] });
    assert.equal(novel.title, "长夜行");
    assert.equal(novel.genre, "玄幻");
    assert.equal(novel.coverKey, "ink");
    assert.equal(novel.status, "draft");
    assert.equal(novel.wordGoal, 1_000_000);
    assert.equal(novel.targetChapters, 300);
    assert.deepEqual(novel.tags, ["悬疑"]);
    assert.ok(novel.id.startsWith("nov_"));
    assert.equal(novel.createdAt, novel.updatedAt);

    const unnamed = repo.createNovel({ title: "", id: "nov_fixed_id" });
    assert.equal(unnamed.title, "未命名作品");
    assert.equal(unnamed.id, "nov_fixed_id");
    assert.equal(repo.getNovel(unnamed.id)?.title, "未命名作品");

    const updatedNovel = repo.updateNovel(novel.id, { title: "长夜行·改", status: "serializing" });
    assert.equal(updatedNovel.title, "长夜行·改");
    assert.equal(updatedNovel.status, "serializing");
    assert.throws(() => repo.updateNovel("nov_missing", { title: "x" }), /novel not found: nov_missing/);

    // touchNovel 只写 last_opened_at，不得顺带修改 updated_at
    db.run("UPDATE novels SET updated_at = ?, last_opened_at = ? WHERE id = ?", [
      "2020-01-01T00:00:00.000Z",
      "2020-01-01T00:00:00.000Z",
      novel.id,
    ]);
    repo.touchNovel(novel.id);
    const touchedNovel = repo.getNovel(novel.id);
    assert.equal(touchedNovel.updatedAt, "2020-01-01T00:00:00.000Z", "touchNovel 不得修改 updated_at");
    assert.notEqual(touchedNovel.lastOpenedAt, "2020-01-01T00:00:00.000Z", "touchNovel 必须刷新 last_opened_at");

    const v1 = repo.createVolume(novel.id, { title: " 第一卷 ", summary: "卷摘要" });
    const v2 = repo.createVolume(novel.id);
    const v3 = repo.createVolume(novel.id, { title: "第三卷" });
    assert.equal(v1.title, "第一卷");
    assert.equal(v2.title, "第 2 卷");
    assert.deepEqual(repo.listVolumes(novel.id).map((item) => item.id), [v1.id, v2.id, v3.id]);

    const movedVolume = repo.moveVolume(v3.id, 0);
    assert.equal(movedVolume.orderIndex, 0);
    assert.deepEqual(repo.listVolumes(novel.id).map((item) => item.id), [v3.id, v1.id, v2.id]);
    const reorderedVolume = repo.updateVolume(v1.id, { title: "第一卷·改", orderIndex: 2 });
    assert.equal(reorderedVolume.title, "第一卷·改");
    assert.equal(reorderedVolume.orderIndex, 2);
    assert.deepEqual(repo.listVolumes(novel.id).map((item) => item.id), [v3.id, v2.id, v1.id]);

    const c1 = repo.createChapter(novel.id, {
      title: "第一章 潮起",
      volumeId: v3.id,
      content: "<p>青石阶上 lighthouse 有潮气</p>",
    });
    assert.equal(c1.title, "第一章 潮起");
    assert.equal(c1.volumeId, v3.id);
    assert.equal(c1.orderIndex, 0);
    assert.equal(c1.status, "draft");
    assert.ok(c1.wordCount > 0);
    const c2 = repo.createChapter(
      novel.id,
      { title: "第二章 风来", volumeId: v3.id, content: "<p>风从海上来</p>" },
      { trackWriting: false },
    );
    assert.equal(c2.orderIndex, 1);
    const c3 = repo.createChapter(novel.id, { content: "<p>散章正文</p>" }, { trackWriting: false });
    assert.equal(c3.volumeId, null);
    assert.equal(c3.title, "第 3 章");

    const editedChapter = repo.updateChapter(c1.id, { content: "<p>短正文 lighthouse</p>", wordCount: 3 });
    assert.ok(editedChapter.content.includes("短正文"));
    assert.equal(editedChapter.wordCount, 3, "updateChapter 必须接受调用方传入的新 wordCount");

    const summaries = repo.listChapters(novel.id, false);
    assert.ok(summaries.length >= 3);
    for (const item of summaries) {
      assert.equal(item.content, "", "listChapters(false) 不得返回正文");
      assert.ok(item.title.length > 0);
    }
    const byIds = repo.getChaptersByIds([c2.id, c1.id]);
    assert.deepEqual(byIds.map((item) => item.id), [c1.id, c2.id], "getChaptersByIds 按 order_index 排序");

    const tree = repo.getNovelTree(novel.id);
    assert.ok(tree);
    assert.equal(tree.novel.id, novel.id);
    assert.deepEqual(tree.volumes[0].chapters.map((item) => item.id), [c1.id, c2.id]);
    assert.deepEqual(tree.looseChapters.map((item) => item.id), [c3.id]);
    const treeLite = repo.getNovelTree(novel.id, false);
    assert.equal(treeLite.volumes[0].chapters[0].content, "", "getNovelTree(false) 不加载正文");
    assert.equal(treeLite.volumes[0].chapters[0].title, "第一章 潮起");

    repo.setChapterPositions(novel.id, [
      { id: c2.id, volumeId: v3.id, orderIndex: 0 },
      { id: c1.id, volumeId: v3.id, orderIndex: 1 },
      { id: c3.id, volumeId: v3.id, orderIndex: 2 },
    ]);
    assert.deepEqual(repo.listChapters(novel.id).map((item) => item.id), [c2.id, c1.id, c3.id]);
    const movedChapter = repo.moveChapter(c3.id, { volumeId: null, orderIndex: 0 });
    assert.equal(movedChapter.volumeId, null);
    assert.equal(movedChapter.orderIndex, 0);
    const treeAfterMove = repo.getNovelTree(novel.id);
    assert.deepEqual(treeAfterMove.volumes[0].chapters.map((item) => item.id), [c2.id, c1.id]);
    assert.deepEqual(treeAfterMove.looseChapters.map((item) => item.id), [c3.id]);

    const outline = repo.saveNovelOutline(novel.id, {
      premise: "长夜未央",
      theme: "守望",
      worldRules: ["规则一"],
      subplots: ["支线一"],
    });
    assert.equal(outline.premise, "长夜未央");
    assert.deepEqual(outline.worldRules, ["规则一"]);
    assert.deepEqual(outline.subplots, ["支线一"]);
    assert.equal(repo.getNovelOutline(novel.id, false).premise, "长夜未央");

    const volumeOutline = repo.saveVolumeOutline(v3.id, { summary: "本卷摘要", keyEvents: ["事件甲"] });
    assert.equal(volumeOutline.summary, "本卷摘要");
    assert.deepEqual(volumeOutline.keyEvents, ["事件甲"]);
    assert.equal(repo.getVolumeOutline(v3.id, false).summary, "本卷摘要");

    const blueprint = repo.saveBlueprint(c1.id, {
      goal: "立住人物",
      suspense: "high",
      plotPoints: ["点一"],
      targetWords: 1800,
    });
    assert.equal(blueprint.goal, "立住人物");
    assert.equal(blueprint.suspense, "high");
    assert.deepEqual(blueprint.plotPoints, ["点一"]);
    assert.equal(blueprint.targetWords, 1800);
    assert.ok(repo.listBlueprints(novel.id).some((item) => item.chapterId === c1.id));

    repo.deleteChapter(c2.id);
    assert.equal(repo.getChapter(c2.id), undefined);
    repo.deleteVolume(v2.id);
    assert.equal(repo.getVolume(v2.id), undefined);
    repo.deleteNovel(novel.id);
    assert.equal(repo.getNovel(novel.id), undefined);
    assert.equal(repo.getChapter(c1.id), undefined, "删除作品必须级联清理章节");
    assert.equal(repo.listVolumes(novel.id).length, 0, "删除作品必须级联清理卷");
    console.log("[remediation-2a] manuscript CRUD/behavior passed (novel/volume/chapter/tree/outline/blueprint)");

    /* ---------- 设定库：角色 / 世界观 / 伏笔 / 地点 / 档案 ---------- */
    const book = repo.createNovel({ title: "设定样书" });
    const alpha = repo.createCharacter(book.id, { name: "甲", aliases: ["阿甲"] });
    const beta = repo.createCharacter(book.id, { name: "乙", role: "antagonist" });
    assert.equal(alpha.role, "supporting");
    assert.equal(alpha.aiVisible, true);
    assert.equal(alpha.pinned, false);
    assert.deepEqual(alpha.aliases, ["阿甲"]);
    assert.equal(beta.role, "antagonist");

    db.run("UPDATE characters SET updated_at = ? WHERE id = ?", ["2020-02-02T00:00:00.000Z", beta.id]);
    repo.reorderCharacters([beta.id, alpha.id]);
    const pinnedBeta = repo.getCharacter(beta.id);
    assert.equal(pinnedBeta.pinned, true);
    assert.equal(pinnedBeta.updatedAt, "2020-02-02T00:00:00.000Z", "reorderCharacters 不修改 updated_at");
    assert.equal(repo.getCharacter(alpha.id).pinned, false);
    assert.deepEqual(repo.listCharacters(book.id).map((item) => item.id), [beta.id, alpha.id]);

    const updatedCharacter = repo.updateCharacter(alpha.id, { identity: "守夜人", role: "mentor" });
    assert.equal(updatedCharacter.identity, "守夜人");
    assert.equal(updatedCharacter.role, "mentor");
    assert.throws(() => repo.updateCharacter("char_missing", { name: "x" }), /character not found: char_missing/);
    repo.deleteCharacter(beta.id);
    assert.equal(repo.getCharacter(beta.id), undefined);

    const world1 = repo.createWorld(book.id, { title: "星海", summary: "群星之海" });
    const world2 = repo.createWorld(book.id, { title: "雾港" });
    assert.equal(world1.category, "custom");
    assert.equal(world1.importance, "medium");
    assert.equal(world1.orderIndex, 0);
    assert.equal(world2.orderIndex, 1);
    const updatedWorld = repo.updateWorld(world1.id, { importance: "high", summary: "改写后的星海" });
    assert.equal(updatedWorld.importance, "high");
    assert.equal(updatedWorld.summary, "改写后的星海");
    repo.deleteWorld(world2.id);
    assert.equal(repo.getWorld(world2.id), undefined);

    const fore1 = repo.createForeshadow(book.id, { title: "断剑", description: "旧剑" });
    assert.equal(fore1.status, "planted");
    assert.equal(fore1.plantedChapterId, null);
    const updatedFore = repo.updateForeshadow(fore1.id, { status: "advanced", notes: "推进" });
    assert.equal(updatedFore.status, "advanced");
    assert.equal(updatedFore.notes, "推进");
    repo.deleteForeshadow(fore1.id);
    assert.equal(repo.listForeshadows(book.id).length, 0);

    const rootLoc = repo.createLocation(book.id, { name: "长夜城" });
    const childLoc = repo.createLocation(book.id, { name: "城门", parentId: rootLoc.id });
    assert.equal(rootLoc.kind, "other");
    assert.equal(rootLoc.parentId, null);
    assert.equal(childLoc.parentId, rootLoc.id);
    assert.equal(repo.locationParentError(undefined, book.id), null);
    assert.equal(repo.locationParentError(rootLoc.id, book.id), null);
    assert.equal(repo.locationParentError(childLoc.id, book.id, childLoc.id), "父级地点不能是自身");
    assert.equal(repo.locationParentError(childLoc.id, book.id, rootLoc.id), "地点父级形成循环");
    assert.equal(repo.locationParentError(childLoc.id, "nov_other_book"), "父级地点不存在或不属于该作品");
    assert.equal(repo.locationParentError("loc_missing", book.id), "父级地点不存在或不属于该作品");
    const updatedLocation = repo.updateLocation(childLoc.id, { summary: "南门" });
    assert.equal(updatedLocation.summary, "南门");
    repo.deleteLocation(childLoc.id);
    assert.equal(repo.getLocation(childLoc.id), undefined);

    const archChapter1 = repo.createChapter(book.id, { title: "档案章一", content: "<p>正文一</p>" }, { trackWriting: false });
    const archChapter2 = repo.createChapter(book.id, { title: "档案章二", content: "<p>正文二</p>" }, { trackWriting: false });
    const archive1 = repo.upsertArchive({ novelId: book.id, chapterId: archChapter1.id, chapterSummary: "摘要甲" });
    assert.equal(archive1.chapterTitle, "档案章一");
    assert.equal(archive1.status, "fresh");
    assert.equal(archive1.generatedBy, "ai");
    assert.ok(archive1.orderIndex >= 1);
    const archive2 = repo.upsertArchive({ novelId: book.id, chapterId: archChapter2.id, chapterSummary: "摘要乙" });
    const archive1Again = repo.upsertArchive({ novelId: book.id, chapterId: archChapter1.id, chapterSummary: "摘要甲改" });
    assert.equal(archive1Again.id, archive1.id, "同章档案按 chapterId 覆盖更新");
    assert.equal(archive1Again.chapterSummary, "摘要甲改");
    repo.markArchivesStaleAfter(book.id, 1);
    assert.equal(repo.getArchive(archive2.id).status, "stale");
    assert.equal(repo.getArchive(archive1.id).status, "fresh");
    repo.markArchiveStale(archChapter1.id);
    assert.equal(repo.getArchive(archive1.id).status, "stale");
    repo.deleteArchive(archive2.id);
    assert.equal(repo.getArchive(archive2.id), undefined);
    console.log("[remediation-2a] codex CRUD/behavior passed (character/world/foreshadow/location/archive)");

    /* ---------- 对话 / 消息 / Provider / 预设 / 设置 / 日志 ---------- */
    const chatBook = repo.createNovel({ title: "对话样书" });
    const session = repo.createChatSession(chatBook.id);
    assert.equal(session.title, "新对话");
    assert.equal(session.agentId, "supervisor");
    assert.equal(session.mode, "chat");
    assert.equal(session.chapterId, null);
    assert.ok(session.id.startsWith("chat_"));

    const titledSession = repo.createChatSession(chatBook.id, { title: "已有标题" });
    const titledMsg = repo.addMessage(titledSession.id, { role: "user", content: "不该改标题" });
    assert.equal(titledMsg.content, "不该改标题");
    assert.equal(repo.getChatSession(titledSession.id).title, "已有标题", "已有标题不得被首条消息覆盖");

    const userMsg = repo.addMessage(session.id, { role: "user", content: "请帮我梳理主线" });
    assert.equal(userMsg.sessionId, session.id);
    assert.equal(userMsg.role, "user");
    assert.equal(userMsg.status, "complete");
    assert.equal(userMsg.content, "请帮我梳理主线");
    assert.deepEqual(userMsg.actions, []);
    assert.equal(userMsg.provider, "");
    assert.equal(userMsg.model, "");
    assert.equal(userMsg.usage, null);
    assert.equal(userMsg.error, "");
    assert.equal(repo.getChatSession(session.id).title, "请帮我梳理主线", "首条用户消息应生成会话标题");

    const assistantMsg = repo.addMessage(session.id, {
      role: "assistant",
      content: "初稿完成",
      status: "complete",
      provider: "deepseek",
      model: "deepseek-flash",
    });
    const streamingMsg = repo.addMessage(session.id, { role: "assistant", content: "流式中", status: "streaming" });
    const blankMsg = repo.addMessage(session.id, { role: "assistant", content: "   ", status: "complete" });

    const page1 = repo.listMessagesPage(session.id, null, 2);
    assert.ok(page1);
    assert.deepEqual(page1.items.map((item) => item.id), [streamingMsg.id, blankMsg.id]);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.beforeId, streamingMsg.id);

    const page2 = repo.listMessagesPage(session.id, page1.beforeId, 2);
    assert.ok(page2);
    assert.deepEqual(page2.items.map((item) => item.id), [userMsg.id, assistantMsg.id]);
    assert.equal(page2.hasMore, false);
    assert.equal(page2.beforeId, userMsg.id);

    const page3 = repo.listMessagesPage(session.id, userMsg.id, 2);
    assert.ok(page3);
    assert.deepEqual(page3.items, []);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.beforeId, null);
    assert.equal(repo.listMessagesPage(session.id, "msg_missing", 2), null);

    const historyAll = repo.listChatHistoryPage(session.id, 10);
    assert.deepEqual(
      historyAll.items.map((item) => item.id),
      [userMsg.id, assistantMsg.id, streamingMsg.id],
      "历史页应过滤空白正文并按时间正序返回",
    );
    assert.equal(historyAll.hasMore, false);
    const historyPage = repo.listChatHistoryPage(session.id, 1);
    assert.deepEqual(historyPage.items.map((item) => item.id), [streamingMsg.id]);
    assert.equal(historyPage.hasMore, true);

    const updatedMessage = repo.updateMessage(assistantMsg.id, { content: "定稿完成" });
    assert.equal(updatedMessage.content, "定稿完成");
    assert.equal(repo.deleteMessage("chat_other", blankMsg.id), false);
    assert.equal(repo.deleteMessage(session.id, blankMsg.id), true);
    assert.equal(repo.deleteMessage(session.id, blankMsg.id), false);
    const renamedSession = repo.updateChatSession(session.id, { title: "新标题" });
    assert.equal(renamedSession.title, "新标题");
    repo.deleteChatSession(titledSession.id);
    assert.equal(repo.getChatSession(titledSession.id), undefined);

    const provider = repo.createProvider({ name: "测试服务", kind: "unknown-kind" });
    assert.equal(provider.kind, "deepseek", "未知 Provider 类型必须规整为 deepseek");
    assert.equal(provider.baseUrl, "");
    assert.deepEqual(provider.models, []);
    assert.equal(provider.enabled, true);
    const keyedProvider = repo.createProvider({ name: "带密钥", kind: "demo", apiKey: "sk-provider-unit-001" });
    assert.equal(keyedProvider.kind, "demo");
    assert.equal(keyedProvider.apiKey, "sk-provider-unit-001");
    assert.equal(
      db.get("SELECT api_key FROM providers WHERE id = ?", [keyedProvider.id]).api_key,
      "",
      "数据库行不得存明文 API Key",
    );
    assert.equal(repo.getProvider(keyedProvider.id).apiKey, "sk-provider-unit-001", "读取时应从本地凭据库回填 Key");
    const updatedProvider = repo.updateProvider(keyedProvider.id, { apiKey: "sk-provider-unit-002", name: "带密钥·改" });
    assert.equal(updatedProvider.name, "带密钥·改");
    assert.equal(updatedProvider.apiKey, "sk-provider-unit-002");
    const keptProvider = repo.updateProvider(keyedProvider.id, { apiKey: "", name: "带密钥·保留" });
    assert.equal(keptProvider.name, "带密钥·保留");
    assert.equal(keptProvider.apiKey, "sk-provider-unit-002", "空字符串表示保持原 API Key 不变");
    assert.throws(() => repo.updateProvider("prov_missing", { name: "x" }), /provider not found: prov_missing/);
    assert.throws(
      () => repo.updateProvider("prov_missing_key", { apiKey: "sk-should-not-persist" }),
      /provider not found: prov_missing_key/,
    );
    assert.equal(
      bundleMod.providerCredentials.providerApiKey("prov_missing_key", ""),
      "",
      "对不存在的 provider 更新 Key 抛错后不得向本地凭据库写入孤儿密钥",
    );
    repo.deleteProvider(keyedProvider.id);
    assert.equal(repo.getProvider(keyedProvider.id), undefined);
    repo.deleteProvider(provider.id);

    const customPreset = repo.upsertPreset({
      feature: "chat",
      name: "自定义预设",
      systemPrompt: "系统提示",
      userTemplate: "用户模板",
      temperature: 0.5,
    });
    assert.ok(customPreset.id.startsWith("preset_"));
    assert.equal(customPreset.isBuiltin, false);
    assert.equal(customPreset.enabled, true);
    assert.equal(customPreset.modelRole, "chat");
    assert.equal(customPreset.temperature, 0.5);
    assert.equal(customPreset.novelId, null);
    const renamedPreset = repo.upsertPreset({ id: customPreset.id, feature: "chat", name: "自定义预设·改" });
    assert.equal(renamedPreset.id, customPreset.id);
    assert.equal(renamedPreset.name, "自定义预设·改");
    assert.equal(renamedPreset.systemPrompt, "系统提示", "更新自定义预设只覆盖传入字段");

    const builtinSeed = {
      feature: "chat",
      name: "内置助手",
      isBuiltin: true,
      enabled: true,
      modelRole: "chat",
      temperature: 0.7,
      userTemplate: "内置模板",
      systemPrompt: "内置提示一",
    };
    repo.ensureBuiltinPresets([builtinSeed]);
    let builtinPreset = repo.listPresets(chatBook.id).find((item) => item.name === "内置助手");
    assert.ok(builtinPreset, "ensureBuiltinPresets 必须写入内置预设");
    assert.equal(builtinPreset.isBuiltin, true);
    assert.equal(builtinPreset.novelId, null);
    repo.ensureBuiltinPresets([{ ...builtinSeed, systemPrompt: "内置提示二" }]);
    builtinPreset = repo.listPresets(chatBook.id).find((item) => item.name === "内置助手");
    assert.equal(builtinPreset.systemPrompt, "内置提示二", "内置预设文案变更必须同步");
    repo.ensureBuiltinPresets([{ ...builtinSeed, systemPrompt: "内置提示二" }]);
    assert.equal(repo.listPresets().filter((item) => item.name === "内置助手").length, 1, "重复初始化不得重复插入内置预设");
    repo.deletePreset(builtinPreset.id);
    assert.ok(repo.getPreset(builtinPreset.id), "内置预设不得被 deletePreset 删除");
    repo.deletePreset(customPreset.id);
    assert.equal(repo.getPreset(customPreset.id), undefined);

    const defaults = repo.getSettings();
    assert.equal(defaults.theme, "light");
    assert.equal(defaults.editorFontSize, 18);
    assert.equal(defaults.dailyWordGoal, 3000);
    assert.equal(defaults.memoryAutoExtractOnLeave, false);
    assert.equal(defaults.memoryAutoExtractMinCharDelta, 150);
    assert.deepEqual(defaults.goldenSnippets, []);
    assert.deepEqual(defaults.agentOverrides, {});

    const savedSettings = repo.saveSettings({
      theme: "dark",
      editorFontSize: 21,
      defaultContext: { ...defaults.defaultContext, contextBudget: 9_999_999 },
      memoryAutoExtractMinCharDelta: 9999,
      memoryAutoExtractOnLeave: true,
    });
    assert.equal(savedSettings.theme, "dark");
    const reloaded = repo.getSettings();
    assert.equal(reloaded.theme, "dark");
    assert.equal(reloaded.editorFontSize, 21);
    assert.equal(reloaded.defaultContext.contextBudget, 2_000_000, "contextBudget 必须夹取到 MAX_CONTEXT_BUDGET");
    assert.equal(reloaded.memoryAutoExtractMinCharDelta, 2000, "memoryAutoExtractMinCharDelta 必须夹取到 50..2000");
    assert.equal(reloaded.memoryAutoExtractOnLeave, true);

    repo.saveSettings({
      models: { chat: { providerId: "prov_x", model: "model_y" }, prose: { providerId: null, model: "" } },
    });
    const unifiedModels = repo.getSettings().models;
    assert.deepEqual(unifiedModels.chat, { providerId: "prov_x", model: "model_y" });
    assert.deepEqual(unifiedModels.prose, { providerId: "prov_x", model: "model_y" }, "模型槽位必须统一补齐");

    const pricingProvider = repo.createProvider({ name: "DeepSeek 官方", kind: "deepseek" });
    repo.saveSettings({
      aiPricing: { inputPerMillion: 0, outputPerMillion: 0 },
      models: { chat: { providerId: pricingProvider.id, model: "deepseek-flash" }, prose: { providerId: null, model: "" } },
    });
    const effectivePricing = repo.getEffectiveAiPricing();
    assert.ok(effectivePricing.inputPerMillion > 0 && effectivePricing.outputPerMillion > 0, "全 0 单价应按内置价目表回退");
    repo.saveSettings({ aiPricing: { inputPerMillion: 3, outputPerMillion: 9, cachedInputPerMillion: 0 } });
    assert.deepEqual(repo.getEffectiveAiPricing(), { inputPerMillion: 3, outputPerMillion: 9, cachedInputPerMillion: 0 });

    const previousKey = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = "sk-unit-secret-987654";
    try {
      repo.addAiLog({
        feature: "chat",
        provider: "deepseek",
        model: "deepseek-flash",
        novelId: chatBook.id,
        promptTokens: 123,
        completionTokens: 45,
        cachedInputTokens: 6,
        cacheReportedInputTokens: 7,
        latencyMs: 88,
        promptPreview: "提示 sk-unit-secret-987654",
        responsePreview: "回复 sk-unit-secret-987654",
        error: "失败 sk-unit-secret-987654",
      });
    } finally {
      if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = previousKey;
    }
    const aiLog = repo.listAiLogs(10).find((item) => item.promptTokens === 123 && item.completionTokens === 45);
    assert.ok(aiLog, "addAiLog/listAiLogs 必须回读刚写入的日志");
    assert.equal(aiLog.feature, "chat");
    assert.equal(aiLog.provider, "deepseek");
    assert.equal(aiLog.model, "deepseek-flash");
    assert.equal(aiLog.novelId, chatBook.id);
    assert.equal(aiLog.chapterId, null);
    assert.equal(aiLog.cachedInputTokens, 6);
    assert.equal(aiLog.cacheReportedInputTokens, 7);
    assert.equal(aiLog.latencyMs, 88);
    assert.equal(aiLog.status, "ok");
    for (const field of ["promptPreview", "responsePreview", "error"]) {
      assert.equal(aiLog[field].includes("sk-unit-secret-987654"), false, `AI 日志 ${field} 必须脱敏`);
      assert.ok(aiLog[field].includes("[redacted]"), `AI 日志 ${field} 应保留脱敏标记`);
    }
    console.log("[remediation-2a] ai CRUD/behavior passed (session/messages/provider/presets/settings/logs)");

    /* ---------- 闪念 / 检索 / 统计 ---------- */
    const noteBook = repo.createNovel({ title: "检索样书" });
    const noteChapter = repo.createChapter(
      noteBook.id,
      { title: "灯塔章", content: "<p>青石阶上 lighthouse 守望者</p>" },
      { trackWriting: false },
    );
    assert.throws(() => repo.createSparkNote({ content: "   " }), /闪念内容不能为空/);
    assert.throws(() => repo.createSparkNote({ content: "有效内容", novelId: "nov_missing" }), /作品不存在/);
    assert.throws(
      () => repo.createSparkNote({ content: "有效内容", novelId: noteBook.id, chapterId: "ch_missing" }),
      /章节不属于该作品/,
    );
    assert.throws(
      () => repo.createSparkNote({ content: "有效内容", chapterId: noteChapter.id }),
      /章节不属于该作品/,
    );

    const spark = repo.createSparkNote({
      content: "  灵光一现的记录  ",
      novelId: noteBook.id,
      chapterId: noteChapter.id,
      source: "voice",
    });
    assert.ok(spark.id.startsWith("spark_"));
    assert.equal(spark.content, "灵光一现的记录");
    assert.equal(spark.source, "voice");
    assert.equal(spark.status, "inbox");
    const globalSpark = repo.createSparkNote({ content: "无书闪念", source: "unknown" });
    assert.equal(globalSpark.source, "manual");
    assert.equal(globalSpark.novelId, null);

    assert.throws(
      () => repo.updateSparkNote(spark.id, { content: "x" }, "1999-01-01T00:00:00.000Z"),
      /闪念已被其他操作修改，请刷新后重试/,
    );
    assert.throws(() => repo.updateSparkNote("spark_missing", { content: "x" }), /闪念不存在/);
    const convertedSpark = repo.updateSparkNote(spark.id, { content: "转成正文的念头", status: "converted" });
    assert.equal(convertedSpark.content, "转成正文的念头");
    assert.equal(convertedSpark.status, "converted");
    assert.deepEqual(
      repo.listSparkNotes(noteBook.id).map((item) => item.id).sort(),
      [spark.id, globalSpark.id].sort(),
      "按作品列出闪念应包含该书与全局闪念",
    );
    repo.deleteSparkNote(spark.id);
    assert.equal(repo.getSparkNote(spark.id), undefined);
    repo.deleteSparkNote(globalSpark.id);

    const ftsHits = repo.search("lighthouse", noteBook.id);
    const chapterHit = ftsHits.find((item) => item.type === "chapter" && item.id === noteChapter.id);
    assert.ok(chapterHit, "FTS 检索（≥3 字符）必须命中章节正文");
    assert.equal(chapterHit.novelId, noteBook.id);
    assert.equal(chapterHit.chapterId, noteChapter.id);
    assert.equal(chapterHit.snippet.includes("<p>"), false, "检索摘要必须剥离 HTML 标签");
    const likeHits = repo.search("灯", noteBook.id);
    assert.ok(likeHits.some((item) => item.type === "chapter" && item.id === noteChapter.id), "LIKE 回退（<3 字符）必须命中");
    const novelLikeHits = repo.search("检索", noteBook.id);
    assert.ok(novelLikeHits.some((item) => item.type === "novel" && item.id === noteBook.id), "LIKE 回退必须覆盖作品表");
    assert.deepEqual(repo.search("   "), [], "空检索词必须返回空数组");

    const beforeStats = repo.getStats();
    assert.ok(beforeStats.novelCount >= 1);
    assert.ok(beforeStats.chapterCount >= 1);
    assert.equal(beforeStats.daily.length, 14);
    assert.ok(beforeStats.recentNovels.some((item) => item.id === noteBook.id));
    const todayKey = new Date().toISOString().slice(0, 10);
    const beforeToday = beforeStats.daily.find((point) => point.date === todayKey);
    assert.ok(beforeToday);
    repo.recordWordDelta(321, noteBook.id);
    repo.recordAiTokens(654);
    const afterStats = repo.getStats();
    assert.equal(afterStats.todayWords, beforeStats.todayWords + 321, "recordWordDelta 必须累计到今日字数");
    const afterToday = afterStats.daily.find((point) => point.date === todayKey);
    assert.equal(afterToday.aiTokens, beforeToday.aiTokens + 654, "recordAiTokens 必须累计到今日 AI token");
    assert.ok(afterStats.aiCalls >= 1);
    console.log("[remediation-2a] workspace CRUD/behavior passed (spark notes/search/stats/metrics)");
  }

  console.log("[remediation-2a] ALL GROUPS PASSED");
} catch (error) {
  console.error("[remediation-2a] FAILED:", error);
  process.exitCode = 1;
} finally {
  try {
    databaseHandle?.closeDatabase();
  } catch {
    /* 未打开时忽略 */
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}
