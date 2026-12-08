/**
 * 梗库四维分级 / 发酵状态机 / 三道防雷筛子的离线纯函数验收（esbuild 打包，不起服务、不碰数据库）。
 * - T01 默认值与非法输入回落（严禁默认 seeded）
 * - T02 触发机制多选解析与序列化
 * - T03 四维组合筛选 + 快捷芯片（待校准 / 待回收 / 有预警 / 入库待埋）
 * - T04 发酵状态机逐级推进（禁跳级、禁回退）
 * - T05 跨章间隔与复读统计
 * - T06 防雷预警阈值（L4 低透明度 / T3-T4 出戏 / 三振磨损 / 单章过载）
 */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-meme-taxonomy-"));
try {
  const outfile = path.join(dir, "taxonomy.mjs");
  await build({
    stdin: {
      contents: [
        'export * from "@/lib/memes/taxonomy"',
        'export * from "@/lib/memes/fermentation"',
        'export * from "@/lib/memes/guardrails"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "meme-taxonomy-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(outfile).href);

  // T01: 默认值与非法输入回落；fermentationStage 必须是 null（入库待埋），严禁默认 seeded
  {
    const defaults = mod.normalizeMemeTaxonomy(undefined);
    assert.equal(defaults.sourceKind, "meme");
    assert.equal(defaults.vitalityTier, null, "生命力必须默认未分级（NULL），不得用 T3 冒充已分级");
    assert.equal(defaults.carrierForm, "construction");
    assert.equal(defaults.audienceLayer, null, "传播门槛必须默认未分级（NULL）");
    assert.equal(defaults.literalTransparency, "medium");
    assert.equal(defaults.shellSwapReady, false);
    assert.equal(defaults.fermentationStage, null, "默认发酵阶段必须是 null（入库待埋），严禁 seeded");
    assert.deepEqual(defaults.triggerMechanisms, []);
    assert.deepEqual(defaults.allowedFactions, []);
    assert.deepEqual(defaults.forbiddenFactions, []);
    assert.equal(defaults.propagationPath, "");

    const dirty = mod.normalizeMemeTaxonomy({
      sourceKind: "nope",
      vitalityTier: "T9",
      carrierForm: "??",
      audienceLayer: "L9",
      originEngine: "bogus",
      literalTransparency: "ultra",
      shellSwapReady: "yes",
      fermentationStage: "seeded",
      propagationPath: "  码头苦力 → 商船驿卒 → 茶馆说书  ",
    });
    assert.equal(dirty.sourceKind, "meme", "非法来源类型必须回落安全默认");
    assert.equal(dirty.vitalityTier, null, "非法生命力必须回落未分级");
    assert.equal(dirty.carrierForm, "construction");
    assert.equal(dirty.audienceLayer, null, "非法传播门槛必须回落未分级");
    assert.equal(dirty.originEngine, null);
    assert.equal(dirty.literalTransparency, "medium");
    assert.equal(dirty.shellSwapReady, false, "只有布尔 true 才算已换壳");
    assert.equal(dirty.fermentationStage, "seeded", "显式传入的阶段应被保留");
    assert.equal(dirty.propagationPath, "码头苦力 → 商船驿卒 → 茶馆说书");

    const kept = mod.normalizeMemeTaxonomy({
      sourceKind: "argot",
      vitalityTier: "T2",
      carrierForm: "inworld_argot",
      audienceLayer: "L4",
      originEngine: "taboo_evasion",
      literalTransparency: "low",
      shellSwapReady: true,
      allowedFactions: ["底层苦力", "商帮账房", "底层苦力"],
      forbiddenFactions: ["科举官绅"],
    });
    assert.equal(kept.sourceKind, "argot");
    assert.equal(kept.vitalityTier, "T2");
    assert.equal(kept.shellSwapReady, true);
    assert.deepEqual(kept.allowedFactions, ["底层苦力", "商帮账房"], "阵营标签必须去重");
    console.log("[meme-taxonomy] T01 passed (safe defaults + invalid input fallback + never default seeded)");
  }

  // T02: 触发机制多选解析（数组与 JSON 字符串都可，非法项被丢弃）
  {
    assert.deepEqual(mod.parseMechanismList(["phonetic", "irony", "phonetic", "bogus"]), ["phonetic", "irony"]);
    assert.deepEqual(mod.parseMechanismList('["register_clash","logic_break"]'), ["register_clash", "logic_break"]);
    assert.deepEqual(mod.parseMechanismList("not-json"), []);
    assert.equal(mod.serializeStringList(["a", "b"]), '["a","b"]');
    console.log("[meme-taxonomy] T02 passed (trigger mechanism parsing & serialization)");
  }

  // T03: 四维组合筛选 + 快捷芯片
  {
    const memes = [
      { id: "m1", sourceKind: "argot", vitalityTier: "T2", triggerMechanisms: ["phonetic", "irony"], carrierForm: "inworld_argot", audienceLayer: "L4", fermentationStage: "seeded" },
      { id: "m2", sourceKind: "allusion", vitalityTier: "T0", triggerMechanisms: ["intertextual"], carrierForm: "allusion_easter", audienceLayer: "L3", fermentationStage: "inverted" },
      { id: "m3", sourceKind: "meme", vitalityTier: "T4", triggerMechanisms: [], carrierForm: "construction", audienceLayer: "L1", fermentationStage: null },
      { id: "m4", sourceKind: "meme", vitalityTier: null, triggerMechanisms: [], carrierForm: "construction", audienceLayer: null, fermentationStage: null },
    ];
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { sourceKind: "argot" }).map((m) => m.id), ["m1"]);
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { vitalityTier: "T4" }).map((m) => m.id), ["m3"]);
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { triggerMechanism: "irony" }).map((m) => m.id), ["m1"]);
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { carrierForm: "allusion_easter" }).map((m) => m.id), ["m2"]);
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { audienceLayer: "L4" }).map((m) => m.id), ["m1"]);
    assert.deepEqual(
      mod.filterMemesByTaxonomy(memes, { sourceKind: "argot", audienceLayer: "L4", triggerMechanism: "phonetic" }).map((m) => m.id),
      ["m1"],
      "多维组合筛选必须取交集",
    );
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { fermentationStage: "unplaced" }).map((m) => m.id), ["m3", "m4"]);
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { vitalityTier: "ungraded" }).map((m) => m.id), ["m4"], "未分级筛选项必须命中 NULL 分级");
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { audienceLayer: "ungraded" }).map((m) => m.id), ["m4"]);
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { quick: "calibrate" }).map((m) => m.id), ["m1"], "待校准 = seeded");
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { quick: "recall" }).map((m) => m.id), ["m2"], "待回收 = inverted");
    assert.deepEqual(mod.filterMemesByTaxonomy(memes, { quick: "unplaced" }).map((m) => m.id), ["m3", "m4"], "待埋设芯片命中所有发酵阶段为空的条目");
    assert.deepEqual(
      mod.filterMemesByTaxonomy(memes, { quick: "warning" }, new Set(["m3"])).map((m) => m.id),
      ["m3"],
      "有预警芯片必须依赖规则引擎给出的预警集合",
    );
    console.log("[meme-taxonomy] T03 passed (4D combined filter + quick chips)");
  }

  // T04: 发酵状态机逐级推荐判定（只用于 UI 温和提示，写接口不据此阻断跳级/回退）
  {
    assert.equal(mod.nextFermentationStage(null), "seeded");
    assert.equal(mod.nextFermentationStage("seeded"), "calibrated");
    assert.equal(mod.nextFermentationStage("calibrated"), "inverted");
    assert.equal(mod.nextFermentationStage("inverted"), "recalled");
    assert.equal(mod.nextFermentationStage("recalled"), null);
    assert.equal(mod.canAdvanceFermentation(null, "seeded"), true);
    assert.equal(mod.canAdvanceFermentation("seeded", "calibrated"), true);
    assert.equal(mod.canAdvanceFermentation("seeded", "inverted"), false, "禁止跳级");
    assert.equal(mod.canAdvanceFermentation("inverted", "seeded"), false, "禁止回退");
    assert.equal(mod.canAdvanceFermentation("seeded", "seeded"), false, "禁止原地重复推进");
    assert.equal(mod.canAdvanceFermentation("seeded", null), false);
    console.log("[meme-taxonomy] T04 passed (fermentation state machine: stepwise recommendation predicate)");
  }

  // T05: 跨章间隔与复读统计
  {
    const occurrences = [
      { chapterNum: 3, fermentationStage: "seeded" },
      { chapterNum: 7, fermentationStage: "seeded" },
      { chapterNum: 12, fermentationStage: "calibrated" },
    ];
    assert.equal(mod.countOccurrences(occurrences), 3);
    assert.equal(mod.chaptersSinceLastOccurrence(occurrences, 15), 3);
    assert.equal(mod.chaptersSinceLastOccurrence(occurrences, 2), null, "早于首次出场的章号不计入");
    assert.equal(mod.chaptersSinceLastOccurrence([], 10), null);
    assert.equal(mod.occurrencesWithoutStageAdvance(occurrences), 0, "阶段已推进则不算停滞");
    assert.equal(
      mod.occurrencesWithoutStageAdvance([
        { chapterNum: 1, fermentationStage: "seeded" },
        { chapterNum: 4, fermentationStage: "seeded" },
        { chapterNum: 9, fermentationStage: "seeded" },
      ]),
      3,
    );
    assert.equal(mod.hasAdjacentChapterRepeat(occurrences), false);
    assert.equal(
      mod.hasAdjacentChapterRepeat([{ chapterNum: 5 }, { chapterNum: 6 }]),
      true,
      "相邻 2 章内重复必须命中",
    );
    assert.equal(mod.hasAdjacentChapterRepeat([{ chapterNum: 0 }, { chapterNum: 0 }]), false, "章号未知不计入");
    console.log("[meme-taxonomy] T05 passed (chapter gap + repeat statistics)");
  }

  // T06: 防雷预警阈值
  {
    const base = { id: "m1", sourceKind: "argot", vitalityTier: "T2", audienceLayer: "L4", literalTransparency: "low", shellSwapReady: false };
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: base }).map((w) => w.code),
      ["low_literal_transparency"],
      "L4 + 低透明度必须提醒；非严肃语域不触发换壳预警",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, audienceLayer: "L1" } }),
      [],
      "非 L4 不触发透明度提醒",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, vitalityTier: "T3" }, seriousRegister: true }).map((w) => w.code),
      ["low_literal_transparency", "shell_swap_risk"],
      "严肃语域下 T3/T4 未换壳必须标红",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, vitalityTier: "T4", shellSwapReady: true, literalTransparency: "high" }, seriousRegister: true }),
      [],
      "已换壳则不再标红",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, vitalityTier: null, literalTransparency: "high" }, seriousRegister: true }),
      [],
      "未分级条目不得触发 T3/T4 出戏预警",
    );

    const stalled = [
      { chapterNum: 2, fermentationStage: "seeded" },
      { chapterNum: 5, fermentationStage: "seeded" },
      { chapterNum: 9, fermentationStage: "seeded" },
    ];
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, audienceLayer: "L2", literalTransparency: "high" }, occurrences: stalled }).map((w) => w.code),
      ["wear_out"],
      "非 T0 且阶段无推进累计 >= 3 次必须触发磨损预警",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, vitalityTier: "T0", audienceLayer: "L2", literalTransparency: "high" }, occurrences: stalled }),
      [],
      "T0 原型级条目豁免磨损预警",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({
        meme: { ...base, audienceLayer: "L2", literalTransparency: "high" },
        occurrences: [{ chapterNum: 4 }, { chapterNum: 5 }],
      }).map((w) => w.code),
      ["wear_out"],
      "相邻 2 章内重复必须触发磨损预警",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, audienceLayer: "L2", literalTransparency: "high" }, seededCountInChapter: 3 }).map((w) => w.code),
      ["chapter_overload"],
      "单章 seeded 超过 2 个必须提醒过载",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({ meme: { ...base, audienceLayer: "L2", literalTransparency: "high" }, seededCountInChapter: 2 }),
      [],
      "恰好 2 个不提醒",
    );
    assert.deepEqual(
      mod.evaluateMemeGuardrails({
        meme: { ...base, audienceLayer: "L2", literalTransparency: "high" },
        seededCountInChapter: 4,
        seededPerChapterLimit: 5,
      }),
      [],
      "阈值可配置",
    );

    const batch = mod.evaluateMemeGuardrailsBatch({
      memes: [base, { ...base, id: "m2", audienceLayer: "L1", literalTransparency: "high" }],
      occurrencesByMemeId: new Map([["m1", stalled]]),
      seededCountByMemeId: new Map([["m1", 3]]),
    });
    assert.deepEqual([...mod.warningIdSet(batch)].sort(), ["m1"]);
    console.log("[meme-taxonomy] T06 passed (guardrail thresholds: transparency / shell swap / wear out / overload)");
  }

  console.log("[meme-taxonomy] ALL 6 GROUPS PASSED");
} finally {
  await rm(dir, { recursive: true, force: true });
}
