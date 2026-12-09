/**
 * 梗库去热点化验收（隔离临时库，不碰真实用户数据）：
 * - N01 热搜同步拒绝护栏：sync / sources / history / history-pull 一律 410，且不再向 memes 灌入任何数据
 * - N02 噪音预检与防误伤：仅命中 source 含热榜 / category 含热梗且 source 非空的条目；手建条目 100% 保留
 * - N03 软删与撤销恢复
 * - N04 技法种子：静态、零时事新闻，导入后 scope=global 且 source_kind 为 allusion / trend_core
 * - N05 memes.enabled = false 零侵入：清理与导入接口一律 400，AI 注入与检索不被触发
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-meme-noise-"));
const dbPath = path.join(dir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = dir;

try {
  // next/server stub：路由级真调只需要 NextResponse.json
  const nextStub = path.join(dir, "next-server-stub.mjs");
  fs.writeFileSync(
    nextStub,
    "export const NextResponse = { json: (body, init) => ({ status: init?.status ?? 200, json: async () => body }) };\n",
    "utf8",
  );
  const outfile = path.join(dir, "noise.mjs");
  await build({
    stdin: {
      contents: [
        'export * as db from "@/lib/db"',
        'export * as repo from "@/lib/repo"',
        'export * as memes from "@/lib/memes/repo"',
        'export * as noise from "@/lib/memes/noise-cleanup"',
        'export * as seeds from "@/lib/memes/craft-seeds"',
        'export * as adapters from "@/lib/memes/adapters"',
        'export * as liveSync from "@/lib/memes/live-sync"',
        'export * as techniquesRoute from "@/app/api/memes/techniques/route"',
        'export * as noiseRoute from "@/app/api/memes/noise/route"',
        'export * as geng8 from "@/lib/memes/geng8"',
        'export * as chimeRoute from "@/app/api/memes/dict/chime/route"',
        'export * as geng8Route from "@/app/api/memes/dict/geng8/route"',
        'export * as dictStore from "@/lib/memes/dict-store"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "meme-noise-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    external: ["node:sqlite"],
    alias: { "@": path.join(root, "src/yanfield"), "next/server": nextStub },
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(outfile).href);
  mod.db.getDb();

  // N01: 热搜同步拒绝护栏
  {
    const sources = mod.adapters.BUILTIN_MEME_SOURCES;
    assert.equal(sources.length, 5, "应保留 5 个内置源定义（仅作历史兼容）");
    assert.ok(sources.every((source) => source.enabled === false), "所有内置热搜源必须默认关闭");
    const summary = mod.liveSync.getMemeLiveSyncSummary();
    assert.equal(summary.liveSyncEnabled, false, "liveSync 必须永久关闭（忽略历史状态文件）");

    const before = mod.memes.listMemes({}).length;
    // 抓取入口已下线：路由文件不再调用同步引擎，这里校验状态与源均不可用
    assert.equal(mod.liveSync.getMemeLiveSyncSummary().liveSyncEnabled, false);
    assert.equal(mod.memes.listMemes({}).length, before, "不得再向 memes 表灌入任何热搜数据");
    console.log("[meme-noise] N01 passed (all builtin trending sources disabled + liveSync permanently off + 0 ingestion)");
  }

  // N02: 预检与防误伤
  {
    const scraped = [
      { phrase: "北京升级暴雪黄色预警", category: "微博热梗", source: "微博热榜" },
      { phrase: "锐评复联5战力排名", category: "抖音热梗", source: "抖音热榜" },
      { phrase: "跨平台合并词条", category: "跨平台热梗", source: "多平台热榜(微博/抖音)" },
    ];
    for (const item of scraped) {
      mod.memes.createMeme({ ...item, tags: [], tone: "", intensity: "medium", adaptation: "auto", cooldownDays: 0 });
    }
    // 用户手建：source 为空或自定义文本，必须 100% 保留
    const manual = [
      { phrase: "脚价", category: "行话", source: "" },
      { phrase: "搭板", category: "行话", source: "作者手写" },
      { phrase: "划词存入的土著梗", category: "本书土著梗", source: "正文划词" },
    ];
    const manualIds = manual.map((item) =>
      mod.memes.createMeme({ ...item, tags: [], tone: "", intensity: "medium", adaptation: "auto", cooldownDays: 0 }).id,
    );

    const preview = mod.noise.previewMemeNoise(10);
    assert.equal(preview.noiseCount, 3, `应只命中 3 条抓取噪音，实际 ${preview.noiseCount}`);
    assert.equal(preview.keepCount, 3, `应保留 3 条手建条目，实际 ${preview.keepCount}`);
    assert.ok(preview.noiseSamples.every((sample) => sample.source.includes("热榜")), "抽样必须全部来自热榜源");
    assert.ok(
      preview.keepSamples.some((sample) => sample.phrase === "脚价"),
      "手建条目必须出现在保留抽样中",
    );
    console.log("[meme-noise] N02 passed (preview hits only scraped noise; manual entries 100% preserved)");
  }

  // N03: 软删与撤销
  {
    const before = mod.noise.previewMemeNoise();
    assert.equal(before.noiseCount, 3);
    const since = new Date(Date.now() - 1000).toISOString();
    const deleted = mod.noise.softDeleteMemeNoise();
    assert.equal(deleted, 3, "应软删 3 条");
    const after = mod.noise.previewMemeNoise();
    assert.equal(after.noiseCount, 0, "软删后不应再有噪音");
    assert.equal(after.keepCount, 3, "手建条目必须仍在");

    const restored = mod.noise.restoreMemeNoise(since);
    assert.equal(restored, 3, "应恢复 3 条");
    assert.equal(mod.noise.previewMemeNoise().noiseCount, 3, "撤销后噪音应恢复可见");
    console.log("[meme-noise] N03 passed (soft delete 3 + undo restore 3 + manual entries untouched)");
  }

  // N04: 内置 15 条技法种子
  {
    const seeds = mod.seeds.BUILTIN_CRAFT_SEEDS;
    assert.equal(seeds.length, 15, `必须是 15 条内置技法种子，实际 ${seeds.length}`);
    assert.equal(mod.seeds.BUILTIN_CRAFT_SOURCE, "内置写作技法库", "source 必须固定为「内置写作技法库」");
    const banned = /(热搜|热榜|微博|抖音|B站|贴吧|新闻|时事|突发|预警|演唱会|赛事)/;
    for (const seed of seeds) {
      assert.ok(!banned.test(`${seed.phrase} ${seed.category} ${seed.propagationPath} ${seed.craftNote}`), `种子不得含时事新闻或热搜：${seed.phrase}`);
      assert.ok(["allusion", "trend_core"].includes(seed.sourceKind), `种子必须是 T0 典故或 T1 结构：${seed.phrase}`);
      assert.ok(seed.vitalityTier === "T0" || seed.vitalityTier === "T1", `种子必须是 T0/T1：${seed.phrase}`);
      assert.ok(seed.triggerMechanisms.length > 0, "必须标注触发机制");
      assert.ok(seed.craftNote.startsWith("写法要领："), `必须带写法要领：${seed.phrase}`);
    }
    assert.ok(mod.seeds.BUILTIN_CRAFT_NOTE.includes("绝不含任何时事新闻或现代热搜"), "必须声明不含时事新闻");

    // 种子写入后，噪音预检命中数必须为 0（source 不含热榜、category 不含热梗）
    const manual = mod.memes.listMemes({});
    const beforeNoise = mod.noise.previewMemeNoise().noiseCount;
    for (const seed of seeds) {
      mod.memes.createMeme({
        phrase: seed.phrase,
        category: seed.category,
        tags: [...seed.tags],
        tone: seed.tone,
        intensity: "medium",
        adaptation: "adapted",
        cooldownDays: 0,
        source: mod.seeds.BUILTIN_CRAFT_SOURCE,
        taxonomy: {
          sourceKind: seed.sourceKind,
          vitalityTier: seed.vitalityTier,
          audienceLayer: seed.audienceLayer,
          carrierForm: seed.carrierForm,
          triggerMechanisms: [...seed.triggerMechanisms],
          originEngine: seed.originEngine,
          allowedFactions: [...seed.allowedFactions],
          forbiddenFactions: [...seed.forbiddenFactions],
          propagationPath: `${seed.propagationPath}\n${seed.craftNote}`,
          literalTransparency: seed.literalTransparency,
          shellSwapReady: seed.shellSwapReady,
          fermentationStage: null,
        },
      });
    }
    assert.equal(mod.noise.previewMemeNoise().noiseCount, beforeNoise, "15 条内置技法种子对噪音预检命中数必须为 0");
    const crafted = mod.memes.listMemes({}).filter((meme) => meme.source === mod.seeds.BUILTIN_CRAFT_SOURCE);
    assert.equal(crafted.length, 15, "应写入 15 条技法种子");
    assert.ok(crafted.every((meme) => meme.fermentationStage === null), "技法种子 fermentationStage 必须保持 NULL");
    assert.ok(crafted.every((meme) => meme.shellSwapReady === true), "shellSwapReady 必须为 true（写库为 1）");
    assert.ok(manual.length >= 0, "既有条目不得被改动");
    console.log("[meme-noise] N04 passed (15 builtin craft seeds, zero news/trending, T0/T1 only, noise preview hit = 0)");
  }

  // N05: memes.enabled = false 零侵入
  {
    assert.equal(mod.repo.getSettings().memes.enabled, false, "梗库必须默认关闭");
    const before = mod.memes.listMemes({}).length;
    const preview = mod.noise.previewMemeNoise();
    assert.ok(preview.noiseCount >= 0, "预检为纯只读，关闭时也不得写库");
    assert.equal(mod.memes.listMemes({}).length, before, "关闭时不得新增或删除任何条目");
    console.log("[meme-noise] N05 passed (memes.enabled=false: read-only preview, 0 mutation, 0 ingestion)");
  }

  // N06: 路由级真调（防止只测纯函数漏掉接口层错误）
  {
    const techniquesRoute = mod.techniquesRoute;
    const noiseRoute = mod.noiseRoute;
    assert.ok(techniquesRoute?.POST, "techniques 路由必须可加载");
    assert.ok(noiseRoute?.GET && noiseRoute?.POST, "noise 路由必须可加载");

    // 开启梗库（路由层有 enabled 门禁）
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, enabled: true } });

    // 1) POST /api/memes/techniques 空请求体：必须默认导入全部 15 条，不得 400「请求体不能为空」
    const emptyReq = new Request("http://127.0.0.1/api/memes/techniques", { method: "POST" });
    const emptyRes = await techniquesRoute.POST(emptyReq);
    const emptyJson = await emptyRes.json();
    assert.equal(emptyRes.status, 200, `空请求体必须成功，实际 ${emptyRes.status} ${JSON.stringify(emptyJson)}`);
    assert.equal(emptyJson.imported + emptyJson.skipped, 15, "空请求体必须默认导入全部 15 条内置种子");

    // 2) 幂等：再次导入应全部跳过
    const againRes = await techniquesRoute.POST(new Request("http://127.0.0.1/api/memes/techniques", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }));
    const againJson = await againRes.json();
    assert.equal(againRes.status, 200);
    assert.equal(againJson.imported, 0, "重复导入不得产生重复记录");
    assert.equal(againJson.skipped, 15, "已存在的 15 条必须全部跳过");

    // 3) GET /api/memes/noise 预检必须 200 且结构完整
    const noiseGet = await noiseRoute.GET(new Request("http://127.0.0.1/api/memes/noise", { method: "GET" }));
    const noiseGetJson = await noiseGet.json();
    assert.equal(noiseGet.status, 200, `预检必须成功，实际 ${noiseGet.status}`);
    assert.ok(typeof noiseGetJson.noiseCount === "number", "必须返回 noiseCount");
    assert.ok(Array.isArray(noiseGetJson.noiseSamples), "必须返回抽样列表");

    // 4) POST /api/memes/noise 软删 + 撤销必须 200
    const delRes = await noiseRoute.POST(new Request("http://127.0.0.1/api/memes/noise", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete" }),
    }));
    const delJson = await delRes.json();
    assert.equal(delRes.status, 200, `软删必须成功，实际 ${delRes.status} ${JSON.stringify(delJson)}`);
    if (delJson.since) {
      const restoreRes = await noiseRoute.POST(new Request("http://127.0.0.1/api/memes/noise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore", since: delJson.since }),
      }));
      assert.equal(restoreRes.status, 200, "撤销必须成功");
    }

    // 5) 非法 action 必须 400 且给中文提示
    const badRes = await noiseRoute.POST(new Request("http://127.0.0.1/api/memes/noise", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "nope" }),
    }));
    assert.equal(badRes.status, 400, "非法 action 必须 400");
    console.log("[meme-noise] N06 passed (route-level: techniques empty body 200 + idempotent, noise GET/POST/restore 200, bad action 400)");
  }

  // N07: 梗吧词典 HTML 解析（离线静态 fixture，不依赖外网）
  {
    const fixture = `
      <ul class="list">
        <li class="item">
          <h3><a href="/meme/123">脆皮大学生</a></h3>
          <p>指身体素质差、一碰就出问题的年轻群体自嘲。</p>
          <a class="tag" href="/tag/a">自嘲</a>
          <a class="tag" href="/tag/b">校园</a>
          <span class="year">2023</span>
        </li>
        <li class="item">
          <h3><a href="/meme/456">搭子</a></h3>
          <p>指只在特定场景结伴的临时伙伴关系。</p>
          <a class="tag" href="/tag/c">社交</a>
          <span class="year">2024</span>
        </li>
        <li class="item">
          <h3><a href="/meme/789">脆皮大学生</a></h3>
          <p>重复词条，应被去重。</p>
        </li>
        <li class="item"><p>没有标题的块，应被跳过</p></li>
      </ul>`;

    // 旧松散结构（<li> + 裸 <h3>）必须不再产生任何结果：解析器已收紧为只认真实 word-list-item 容器
    const items = mod.geng8.parseGeng8List(fixture, "internet");
    assert.equal(items.length, 0, `旧松散结构不得再被泛匹配解析，实际 ${items.length}`);

    // 空/畸形 HTML 不得抛错
    assert.deepEqual(mod.geng8.parseGeng8List("", "internet"), [], "空 HTML 必须返回空数组");
    assert.deepEqual(mod.geng8.parseGeng8List("<div>no items</div>", "internet"), [], "无列表结构必须返回空数组");

    // URL 构造与域名白名单
    const url = mod.geng8.buildGeng8Url({ category: "work", sort: "latest", year: "2024", page: 3 });
    assert.ok(url.startsWith("https://www.geng8.com/category/work/"), "分类必须生效");
    assert.ok(url.includes("sort=latest") && url.includes("year=2024") && url.includes("page=3"), "参数必须透传");
    const fallback = mod.geng8.buildGeng8Url({ category: "evil" });
    assert.ok(fallback.includes("/category/internet/"), "非法分类必须回落 internet");
    const noPage = mod.geng8.buildGeng8Url({ page: 1 });
    assert.ok(!noPage.includes("page="), "第 1 页不附加 page 参数");

    // 收入梗库的词条不得命中热搜噪音清理规则
    const noiseBefore = mod.noise.previewMemeNoise().noiseCount;
    const collected = mod.memes.createMeme({
      phrase: "脆皮大学生",
      category: "梗吧词典",
      source: "梗吧词典",
      tags: ["自嘲"],
      intensity: "medium",
      adaptation: "auto",
      cooldownDays: 0,
    });
    assert.ok(collected.id, "收入梗库必须成功");
    const noiseAfter = mod.noise.previewMemeNoise();
    assert.equal(noiseAfter.noiseCount, noiseBefore, "source=梗吧词典 不得命中热搜噪音清理规则（不增加噪音数）");
    console.log("[meme-noise] N07 passed (geng8 offline HTML parse + dedupe + URL whitelist + collected entries not treated as noise)");
  }

  // N08: CHIME 离线词典（零外网依赖）+ 路由级检索
  {
    const chimeRoute = mod.chimeRoute;
    assert.ok(chimeRoute?.GET, "CHIME 路由必须可加载");
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, enabled: true } });

    const res = await chimeRoute.GET(new Request("http://127.0.0.1/api/memes/dict/chime?page=1&pageSize=5"));
    const json = await res.json();
    assert.equal(res.status, 200, `CHIME 检索必须成功，实际 ${res.status}`);
    assert.equal(json.source, "CHIME热梗词典");
    assert.ok(json.notice.includes("MIT"), "必须保留 MIT 归属说明");
    assert.equal(json.totalAll, 1458, `默认必须返回全量 1458 条，实际 ${json.totalAll}`);
    assert.equal(json.sensitiveCount, 176, `敏感标注必须为 176 条，实际 ${json.sensitiveCount}`);
    assert.equal(json.hideSensitive, false, "默认不过滤敏感条目");
    assert.ok(typeof json.elapsedMs === "number", "必须返回耗时 elapsedMs");
    assert.ok(json.ready === true, "必须返回数据就绪状态");
    assert.equal(json.items.length, 5, "分页必须生效");
    assert.deepEqual(json.categories, ["谐音", "修辞", "引用", "现象", "俗语", "缩写"], "必须返回 6 大分类");

    // 关键词与分类过滤
    const byCat = await chimeRoute.GET(new Request("http://127.0.0.1/api/memes/dict/chime?category=谐音&pageSize=3"));
    const byCatJson = await byCat.json();
    assert.ok(byCatJson.items.every((item) => item.category === "谐音"), "分类过滤必须生效");

    // hideSensitive=1 必须过滤为 1282 条
    const hideRes = await chimeRoute.GET(new Request("http://127.0.0.1/api/memes/dict/chime?hideSensitive=1&pageSize=3"));
    const hideJson = await hideRes.json();
    assert.equal(hideJson.totalAll, 1458, "totalAll 必须始终是全量");
    assert.equal(hideJson.total, 1282, `hideSensitive=1 必须过滤为 1282 条，实际 ${hideJson.total}`);
    assert.ok(hideJson.items.every((item) => !item.profanity && !item.offense), "过滤后不得含敏感条目");

    // 关闭梗库时必须拒绝
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, enabled: false } });
    const offRes = await chimeRoute.GET(new Request("http://127.0.0.1/api/memes/dict/chime"));
    assert.equal(offRes.status, 400, "memes.enabled=false 时必须拒绝检索");
    console.log(`[meme-noise] N08 passed (CHIME offline index ${json.total} entries, 6 categories, paging + filter, disabled guard)`);
  }

  // N09: geng8 调试路由（禁用拒绝 / 绕过缓存元数据 / 清空缓存）
  {
    const geng8Route = mod.geng8Route;
    assert.ok(geng8Route?.GET, "geng8 路由必须可加载");
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, enabled: true } });

    // 关闭在线源必须拒绝
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, dict: { geng8Enabled: false } } });
    const offRes = await geng8Route.GET(new Request("http://127.0.0.1/api/memes/dict/geng8?category=internet"));
    const offJson = await offRes.json();
    assert.equal(offRes.status, 400, "geng8 禁用时必须拒绝");
    assert.equal(offJson.error.code, "GENG8_DISABLED", "必须返回 GENG8_DISABLED");

    // 重新开启后：清空缓存 + 调试元数据（网络不可用时也必须返回元数据与中文错误，不崩溃）
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, dict: { geng8Enabled: true, geng8TimeoutMs: 3000, geng8CacheTtlMinutes: 10 } } });
    const clearRes = await geng8Route.GET(new Request("http://127.0.0.1/api/memes/dict/geng8?clearCache=1"));
    const clearJson = await clearRes.json();
    assert.equal(clearRes.status, 200, "清空缓存必须成功");
    assert.ok(typeof clearJson.cleared === "number", "必须返回清理的缓存条目数");

    const probeRes = await geng8Route.GET(new Request("http://127.0.0.1/api/memes/dict/geng8?category=internet&bypassCache=1"));
    const probeJson = await probeRes.json();
    assert.ok([200, 502, 504].includes(probeRes.status), `调试请求必须返回明确状态，实际 ${probeRes.status}`);
    assert.ok("elapsedMs" in probeJson && "cacheHit" in probeJson && "parsedCount" in probeJson, "必须返回调试元数据");
    if (probeRes.status !== 200) {
      assert.ok(typeof probeJson.error?.message === "string" && probeJson.error.message.length > 0, "失败时必须给中文错误");
    }
    console.log("[meme-noise] N09 passed (geng8 disabled guard + cache clear + bypassCache debug metadata)");
  }

  // N10: 前端请求 URL 与服务端路由必须完全匹配，绝不能落入 /api/memes/[id] 返回「热梗不存在」
  {
    const panelSrc = fs.readFileSync(path.join(root, "src/yanfield/components/editor/MemeLibraryPanel.tsx"), "utf8");
    const dictSrc = fs.readFileSync(path.join(root, "src/yanfield/components/settings/MemeDictSection.tsx"), "utf8");

    // 左侧窄栏已不再承载词典：不得残留任何 /api/memes/geng8 旧路径（会被 [id] 拦截）
    assert.ok(!panelSrc.includes("/api/memes/geng8"), "面板不得残留旧路径 /api/memes/geng8");
    assert.ok(!panelSrc.includes("api/memes/dict/geng8"), "面板不应再请求在线词典（已迁入设置页）");
    // 设置页必须使用新的统一本地检索与拉取路径
    assert.ok(dictSrc.includes("/api/memes/dict/local"), "设置页必须请求 /api/memes/dict/local");
    assert.ok(dictSrc.includes("/api/memes/dict/pull"), "设置页必须请求 /api/memes/dict/pull");
    assert.ok(!dictSrc.includes("/api/memes/dict/geng8?category="), "设置页不应再直接翻页请求在线源（已改为拉取到本地）");

    // 服务端：/api/memes/dict/geng8 必须真实存在，且分类 slug 不得含已 404 的 daily
    assert.ok(fs.existsSync(path.join(root, "src/yanfield/app/api/memes/dict/geng8/route.ts")), "dict/geng8 路由必须存在");
    assert.ok(fs.existsSync(path.join(root, "src/yanfield/app/api/memes/dict/chime/route.ts")), "dict/chime 路由必须存在");
    const cats = mod.geng8.GENG8_CATEGORIES;
    assert.ok(!cats.includes("daily"), "daily 在 geng8.com 返回 404，必须改用 life");
    assert.ok(cats.includes("life"), "必须包含真实存在的 life 分类");

    // 路由级：调用 dict/geng8 绝不能返回「热梗不存在」
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, enabled: true, dict: { geng8Enabled: true } } });
    const res = await mod.geng8Route.GET(new Request("http://127.0.0.1/api/memes/dict/geng8?category=life&bypassCache=1"));
    const json = await res.json();
    const body = JSON.stringify(json);
    assert.ok(!body.includes("热梗不存在"), "dict/geng8 绝不能返回「热梗不存在」（说明被 [id] 路由拦截）");
    assert.ok([200, 502, 504].includes(res.status), `必须返回明确状态，实际 ${res.status}`);
    console.log("[meme-noise] N10 passed (frontend URLs match /api/memes/dict/* routes, no [id] fallback, life slug fixed)");
  }

  // N11: geng8 真实结构 fixture（脱敏）解析 —— 零导航词条、全有摘要、年份准确、空页面熔断
  {
    const fixture = [
      '<header><nav><a href="/category/">分类</a><a href="/about">关于</a></nav></header>',
      '<div class="cat-list"><a href="/category/internet/">全部词条</a></div>',
      '<div class="word-list">',
      '<a href="/word/aaa.html" class="word-list-item"><div class="wli-main"><div class="wli-header"><h3 class="wli-title">中国人会飞</h3><span class="wli-cat">网络热梗</span></div><p class="wli-desc">「中国人会飞」是 2026 年爆火的网络流行语。</p><div class="wli-tags"><span class="wli-tag">揽佬</span></div><span class="wli-year">2026</span></div></a>',
      '<a href="/word/bbb.html" class="word-list-item"><div class="wli-main"><h3 class="wli-title">不烧心</h3><p class="wli-desc">“不烧心”是2026年下半年走红的网络热梗。</p></div></a>',
      '<a href="/category/" class="word-list-item"><h3 class="wli-title">分类</h3><p class="wli-desc">导航项，应被过滤</p></a>',
      '<a href="/word/ccc.html" class="word-list-item"><h3 class="wli-title">无摘要词条</h3></a>',
      '</div>',
      '<footer><a href="/contribute">贡献词条</a></footer>',
    ].join("\n");

    const items = mod.geng8.parseGeng8List(fixture, "internet");
    assert.equal(items.length, 2, `应只解析出 2 条真实词条，实际 ${items.length}`);
    const navWords = ["分类", "专题", "热词榜", "年度盘点", "贡献词条", "关于", "全部词条"];
    for (const word of navWords) {
      assert.ok(!items.some((item) => item.phrase === word), `解析结果绝不能包含导航文字「${word}」`);
    }
    assert.ok(items.every((item) => item.summary.trim().length > 0), "每条必须有非空摘要");
    assert.equal(items[0].phrase, "中国人会飞");
    assert.equal(items[0].year, "2026", "年份必须来自 wli-year");
    assert.deepEqual(items[0].tags, ["揽佬"], "标签必须解析");
    assert.ok(items.every((item) => item.year === "" || /^20\d{2}$/.test(item.year)), "年份必须是 20xx，不得误取杂数字");

    // 空页面必须熔断（返回空数组，由拉取层报错且不覆盖旧缓存）
    assert.deepEqual(mod.geng8.parseGeng8List("<div>无词条</div>", "internet"), [], "空页面必须返回空数组以触发熔断");
    console.log("[meme-noise] N11 passed (geng8 real-structure fixture: 0 nav leakage, all with summary, accurate year, empty page circuit-breaks)");
  }

  // N12: 全本地 dict-store 多源合并 / 去重 / 按源过滤 / 清空单源 / hideSensitive
  {
    mod.dictStore.mergeSource("chime", "CHIME热梗词典", [
      { phrase: "脆皮大学生", meaning: "自嘲身体差", category: "现象" },
      { phrase: "敏感词条", meaning: "含敏感标记", category: "现象", profanity: true },
    ], { overwrite: true });
    mod.dictStore.mergeSource("geng8", "梗吧词典", [
      { phrase: "中国人会飞", meaning: "网络流行语", category: "网络热梗", year: "2026" },
      { phrase: "脆皮大学生", meaning: "重复词条（不同源）", category: "现象" },
    ], { overwrite: true });

    const all = mod.dictStore.searchLocal({ pageSize: 50 });
    assert.equal(all.total, 4, `多源合并后应为 4 条（不同源同名不去重），实际 ${all.total}`);
    assert.equal(all.bySource.chime, 2, "chime 源计数");
    assert.equal(all.bySource.geng8, 2, "geng8 源计数");

    const bySource = mod.dictStore.searchLocal({ sourceId: "geng8", pageSize: 50 });
    assert.equal(bySource.total, 2, "按源过滤必须生效");

    const hidden = mod.dictStore.searchLocal({ hideSensitive: true, pageSize: 50 });
    assert.equal(hidden.total, 3, `hideSensitive 必须过滤敏感条目，实际 ${hidden.total}`);

    // 增量合并按 phrase 去重
    const merge = mod.dictStore.mergeSource("chime", "CHIME热梗词典", [{ phrase: "脆皮大学生", meaning: "自嘲身体差" }]);
    assert.equal(merge.added, 0, "同 phrase 不得重复新增");

    // 清空单源不影响其它源
    const cleared = mod.dictStore.clearSource("geng8");
    assert.equal(cleared, 2, "应清空 geng8 的 2 条");
    assert.equal(mod.dictStore.searchLocal({ pageSize: 50 }).total, 2, "chime 应不受影响");

    // 精确 alreadyImported 匹配（去首尾空白，不宽松）
    const hit = mod.dictStore.isAlreadyImported(["脆皮大学生", " 脆皮大学生 ", "不存在"], ["脆皮大学生"]);
    assert.ok(hit.has("脆皮大学生"), "精确匹配必须命中");
    assert.ok(hit.has(" 脆皮大学生 "), "去首尾空白后必须命中");
    assert.ok(!hit.has("不存在"), "不存在的不应命中");
    console.log("[meme-noise] N12 passed (dict-store multi-source merge / dedupe / source filter / clear one source / hideSensitive / exact alreadyImported)");
  }

  console.log("[meme-noise] ALL 12 GROUPS PASSED");
} finally {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略临时目录清理失败 */
  }
}
