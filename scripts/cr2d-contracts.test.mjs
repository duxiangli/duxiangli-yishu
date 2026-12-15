/**
 * 洁净室 Phase CR-2d 契约测试（test-first）：锁定剩余 29 个书稿/设定域 CRUD 路由。
 *
 * D1 novels/** 与 volumes/**：CRUD、syncId、wordGoal、expectedUpdatedAt、/tree、删书清理与存证拦截
 * D2 chapters/**、outlines/**、blueprints：摘要/过滤、正文副作用链、锁金句/存证拦截、move、versions 全生命周期
 * D3 characters/**、world/**、locations/**、foreshadows/**、archives/**：父资源语义、枚举/关系/层级与归档闭环
 * D4 presets/**、codex-order、search、stats：内置预设保护、排序覆盖、FTS 检索、统计聚合
 *
 * 纯 node:assert + 隔离临时目录，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr2d-"));
const dbPath = path.join(dir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;

/* ------------------------------ 打包 ------------------------------ */

const bundle = path.join(dir, "cr2d.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["novelsRoute", "src/yanfield/app/api/novels/route.ts"],
  ["novelIdRoute", "src/yanfield/app/api/novels/[id]/route.ts"],
  ["novelTreeRoute", "src/yanfield/app/api/novels/[id]/tree/route.ts"],
  ["volumesRoute", "src/yanfield/app/api/volumes/route.ts"],
  ["volumeIdRoute", "src/yanfield/app/api/volumes/[id]/route.ts"],
  ["chaptersRoute", "src/yanfield/app/api/chapters/route.ts"],
  ["chapterIdRoute", "src/yanfield/app/api/chapters/[id]/route.ts"],
  ["chapterMoveRoute", "src/yanfield/app/api/chapters/[id]/move/route.ts"],
  ["chapterBlueprintRoute", "src/yanfield/app/api/chapters/[id]/blueprint/route.ts"],
  ["chapterVersionsRoute", "src/yanfield/app/api/chapters/[id]/versions/route.ts"],
  ["chapterVersionIdRoute", "src/yanfield/app/api/chapters/[id]/versions/[versionId]/route.ts"],
  ["novelOutlineRoute", "src/yanfield/app/api/outlines/novel/[novelId]/route.ts"],
  ["volumeOutlineRoute", "src/yanfield/app/api/outlines/volume/[volumeId]/route.ts"],
  ["blueprintsRoute", "src/yanfield/app/api/blueprints/route.ts"],
  ["charactersRoute", "src/yanfield/app/api/characters/route.ts"],
  ["characterIdRoute", "src/yanfield/app/api/characters/[id]/route.ts"],
  ["worldRoute", "src/yanfield/app/api/world/route.ts"],
  ["worldIdRoute", "src/yanfield/app/api/world/[id]/route.ts"],
  ["locationsRoute", "src/yanfield/app/api/locations/route.ts"],
  ["locationIdRoute", "src/yanfield/app/api/locations/[id]/route.ts"],
  ["foreshadowsRoute", "src/yanfield/app/api/foreshadows/route.ts"],
  ["foreshadowIdRoute", "src/yanfield/app/api/foreshadows/[id]/route.ts"],
  ["archivesRoute", "src/yanfield/app/api/archives/route.ts"],
  ["archiveIdRoute", "src/yanfield/app/api/archives/[id]/route.ts"],
  ["presetsRoute", "src/yanfield/app/api/presets/route.ts"],
  ["presetIdRoute", "src/yanfield/app/api/presets/[id]/route.ts"],
  ["codexOrderRoute", "src/yanfield/app/api/codex-order/route.ts"],
  ["searchRoute", "src/yanfield/app/api/search/route.ts"],
  ["statsRoute", "src/yanfield/app/api/stats/route.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["seed", "src/yanfield/lib/seed.ts"],
  ["locks", "src/yanfield/lib/locks/repo.ts"],
  ["review", "src/yanfield/lib/review/repo.ts"],
  ["provenance", "src/yanfield/lib/provenance/hash.ts"],
  ["universeRepo", "src/yanfield/lib/universe/repo.ts"],
  ["assets", "src/yanfield/lib/universe/assets.ts"],
  ["cn", "src/yanfield/lib/ui/cn.ts"],
];
fs.writeFileSync(
  entry,
  modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);

await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const {
  novelsRoute, novelIdRoute, novelTreeRoute, volumesRoute, volumeIdRoute, chaptersRoute, chapterIdRoute,
  chapterMoveRoute, chapterBlueprintRoute, chapterVersionsRoute, chapterVersionIdRoute,
  novelOutlineRoute, volumeOutlineRoute, blueprintsRoute,
  charactersRoute, characterIdRoute, worldRoute, worldIdRoute, locationsRoute, locationIdRoute,
  foreshadowsRoute, foreshadowIdRoute, archivesRoute, archiveIdRoute, presetsRoute, presetIdRoute,
  codexOrderRoute, searchRoute, statsRoute,
  repo, db, seed, locks, review, provenance, universeRepo, assets, cn,
} = mod;

/* ------------------------------ 工具 ------------------------------ */

const routeCtx = (params = {}) => ({ params: Promise.resolve(params) });
const req = (method, url, body, headers = {}) =>
  new Request(url, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (response) => {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
async function expectError(response, status, pattern) {
  assert.equal(response.status, status, `状态码应为 ${status}，实际 ${response.status}：${await response.clone().text()}`);
  const payload = await json(response);
  if (pattern) assert.match(String(payload.error), pattern);
  return payload;
}
const b64Png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";
const manifestFor = (novelId, chapter, sequence = 1, previousHash = null) => {
  const built = provenance.buildProvenanceManifest({
    novelId, chapterId: chapter.id, chapterTitle: chapter.title, versionId: null,
    sequence, previousHash, contentHtml: chapter.content, sourceUpdatedAt: chapter.updatedAt,
  });
  return review.createProvenanceManifest({
    novelId, chapterId: chapter.id, versionId: null, sequence,
    contentHash: built.manifest.contentHash, previousHash,
    manifestHash: built.manifestHash, manifest: built.manifest, contentText: built.text,
  });
};

const state = {};

try {
  await seed.ensureReady();

  /* ================================================================
   * D1 作品与卷
   * ============================================================== */
  {
    const listRes = await novelsRoute.GET(req("GET", "http://yanfield.local/api/novels"), routeCtx());
    assert.equal(listRes.status, 200);
    const listBody = await json(listRes);
    assert.ok(Array.isArray(listBody.items));
    const demoItem = listBody.items.find((item) => item.title === "更漏亭");
    assert.ok(demoItem, "种子示例《更漏亭》应在列表汇总中");
    for (const key of ["volumeCount", "chapterCount", "wordCount", "doneChapters", "lastChapterId"]) {
      assert.ok(key in demoItem, `NovelSummary 缺少字段 ${key}`);
    }

    await expectError(
      await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { author: "甲" }), routeCtx()),
      400, /作品标题不能为空/,
    );
    await expectError(
      await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "书", wordGoal: 100000001 }), routeCtx()),
      400, /全书目标字数必须是 0 至 100,000,000 之间的整数/,
    );
    await expectError(
      await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "书", wordGoal: 1.5 }), routeCtx()),
      400, /全书目标字数必须是 0 至 100,000,000 之间的整数/,
    );
    await expectError(
      await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "书", status: "writing" }), routeCtx()),
      400, /作品状态取值不合法/,
    );
    await expectError(
      await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "书", id: "bad id" }), routeCtx()),
      400, /ID 格式无效/,
    );

    const createRes = await novelsRoute.POST(
      req("POST", "http://yanfield.local/api/novels", {
        id: "nov_sync_d1", title: " 星港纪事 ", subtitle: "副标题", author: "作者甲", genre: "科幻",
        tags: ["星港", "长篇"], synopsis: "一句话简介", coverKey: "night", status: "serializing",
        wordGoal: 123456, targetChapters: 30, styleGuide: "冷静克制", pov: "第一人称", forbiddenWords: ["仿佛"],
        unknownExtra: "ignored",
      }),
      routeCtx(),
    );
    assert.equal(createRes.status, 201);
    const created = await json(createRes);
    assert.equal(created.id, "nov_sync_d1");
    assert.equal(created.title, "星港纪事");
    assert.equal(created.status, "serializing");
    assert.equal(created.wordGoal, 123456);
    assert.equal(created.targetChapters, 30);
    assert.deepEqual(created.tags, ["星港", "长篇"]);
    assert.equal("unknownExtra" in created, false);
    state.d1Novel = created;

    await expectError(
      await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { id: "nov_sync_d1", title: "重复" }), routeCtx()),
      409, /ID 已存在/,
    );

    const getOne = await novelIdRoute.GET(req("GET", `http://yanfield.local/api/novels/${created.id}`), routeCtx({ id: created.id }));
    assert.equal(getOne.status, 200);
    assert.equal((await json(getOne)).title, "星港纪事");
    await expectError(
      await novelIdRoute.GET(req("GET", "http://yanfield.local/api/novels/novel_missing"), routeCtx({ id: "novel_missing" })),
      404, /作品不存在/,
    );

    await expectError(
      await novelIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/novels/${created.id}`, { subtitle: "不应写入", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
        routeCtx({ id: created.id }),
      ),
      409, /作品已有新修改。请刷新后再试。/,
    );
    assert.equal(repo.getNovel(created.id).subtitle, "副标题", "409 冲突不得落库");
    await expectError(
      await novelIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/novels/${created.id}`, { wordGoal: 100000001 }), routeCtx({ id: created.id })),
      400, /全书目标字数必须是 0 至 100,000,000 之间的整数/,
    );
    await expectError(
      await novelIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/novels/${created.id}`, { title: "   " }), routeCtx({ id: created.id })),
      400, /作品标题不能为空/,
    );
    await expectError(
      await novelIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/novels/${created.id}`, { unknown: 1 }), routeCtx({ id: created.id })),
      400, /没有可更新的字段/,
    );
    await expectError(
      await novelIdRoute.PATCH(req("PATCH", "http://yanfield.local/api/novels/novel_missing", { title: "x" }), routeCtx({ id: "novel_missing" })),
      404, /作品不存在/,
    );
    const patchRes = await novelIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/novels/${created.id}`, {
        expectedUpdatedAt: created.updatedAt, title: " 新名字 ", status: "completed", wordGoal: 200000,
        tags: ["新标签"], subtitle: "新副标题",
      }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchRes.status, 200);
    const patchedNovel = await json(patchRes);
    assert.equal(patchedNovel.title, "新名字");
    assert.equal(patchedNovel.status, "completed");
    assert.equal(patchedNovel.wordGoal, 200000);
    assert.deepEqual(patchedNovel.tags, ["新标签"]);
    assert.equal(patchedNovel.subtitle, "新副标题");
    state.d1Novel = patchedNovel;

    // /tree：全量与摘要视图 + chapterId 选择
    const treeRes = await novelTreeRoute.GET(
      req("GET", `http://yanfield.local/api/novels/${created.id}/tree`),
      routeCtx({ id: created.id }),
    );
    assert.equal(treeRes.status, 200);
    const treeBody = await json(treeRes);
    assert.equal(treeBody.novel.id, created.id);
    assert.ok(Array.isArray(treeBody.volumes));
    await expectError(
      await novelTreeRoute.GET(req("GET", "http://yanfield.local/api/novels/novel_missing/tree"), routeCtx({ id: "novel_missing" })),
      404, /作品不存在/,
    );

    // 删书：存证拦截
    const provenancedNovel = repo.createNovel({ title: "存证作品" });
    const provenancedChapter = repo.createChapter(provenancedNovel.id, { title: "存证章", content: "<p>存证正文内容。</p>" });
    manifestFor(provenancedNovel.id, provenancedChapter);
    await expectError(
      await novelIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/novels/${provenancedNovel.id}`), routeCtx({ id: provenancedNovel.id })),
      400, /作品存在本地存证，请先导出或删除存证记录/,
    );
    assert.ok(repo.getNovel(provenancedNovel.id), "存证拦截后作品仍存在");

    // 删书：清理资产行与磁盘文件
    const assetNovel = repo.createNovel({ title: "资产作品" });
    const savedAsset = await assets.saveAssetImage({
      novelId: assetNovel.id, name: "pixel.png", mime: "image/png", dataBase64: b64Png, width: 1, height: 1,
    });
    const assetPath = path.join(dir, savedAsset.relativePath);
    assert.equal(fs.existsSync(assetPath), true, "资产文件应写入数据目录");
    const deleteNovelRes = await novelIdRoute.DELETE(
      req("DELETE", `http://yanfield.local/api/novels/${assetNovel.id}`),
      routeCtx({ id: assetNovel.id }),
    );
    assert.equal(deleteNovelRes.status, 200);
    assert.deepEqual(await json(deleteNovelRes), { ok: true });
    assert.equal(repo.getNovel(assetNovel.id), undefined);
    assert.equal(fs.existsSync(assetPath), false, "删书必须清理磁盘资产");
    assert.deepEqual(universeRepo.listAssets(assetNovel.id), []);
    await expectError(
      await novelIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/novels/novel_missing"), routeCtx({ id: "novel_missing" })),
      404, /作品不存在/,
    );

    // 卷：父资源缺失列表返回空
    const emptyVolumes = await volumesRoute.GET(req("GET", "http://yanfield.local/api/volumes?novelId=novel_missing"), routeCtx());
    assert.equal(emptyVolumes.status, 200);
    assert.deepEqual(await json(emptyVolumes), { items: [] });
    await expectError(
      await volumesRoute.GET(req("GET", "http://yanfield.local/api/volumes"), routeCtx()),
      400, /缺少查询参数 novelId/,
    );
    await expectError(
      await volumesRoute.POST(req("POST", "http://yanfield.local/api/volumes", { novelId: "novel_missing", title: "卷" }), routeCtx()),
      404, /作品不存在/,
    );
    await expectError(
      await volumesRoute.POST(req("POST", "http://yanfield.local/api/volumes", { novelId: created.id, title: "   " }), routeCtx()),
      400, /卷标题不能为空/,
    );
    await expectError(
      await volumesRoute.POST(req("POST", "http://yanfield.local/api/volumes", { novelId: created.id, title: "卷", id: "bad id" }), routeCtx()),
      400, /ID 格式无效/,
    );
    const volumeCreateRes = await volumesRoute.POST(
      req("POST", "http://yanfield.local/api/volumes", {
        novelId: created.id, id: "vol_sync_d1", title: " 第一卷 ", summary: "卷摘要",
      }),
      routeCtx(),
    );
    assert.equal(volumeCreateRes.status, 201);
    const createdVolume = await json(volumeCreateRes);
    assert.equal(createdVolume.id, "vol_sync_d1");
    assert.equal(createdVolume.title, "第一卷");
    assert.equal(createdVolume.summary, "卷摘要");
    assert.equal(createdVolume.novelId, created.id);
    state.d1Volume = createdVolume;
    await expectError(
      await volumesRoute.POST(req("POST", "http://yanfield.local/api/volumes", { novelId: created.id, title: "重复", id: "vol_sync_d1" }), routeCtx()),
      409, /ID 已存在/,
    );
    const volumeList = await volumesRoute.GET(req("GET", `http://yanfield.local/api/volumes?novelId=${created.id}`), routeCtx());
    assert.equal(volumeList.status, 200);
    assert.ok((await json(volumeList)).items.some((item) => item.id === createdVolume.id));

    const getVolume = await volumeIdRoute.GET(req("GET", `http://yanfield.local/api/volumes/${createdVolume.id}`), routeCtx({ id: createdVolume.id }));
    assert.equal(getVolume.status, 200);
    assert.equal((await json(getVolume)).title, "第一卷");
    await expectError(
      await volumeIdRoute.GET(req("GET", "http://yanfield.local/api/volumes/vol_missing"), routeCtx({ id: "vol_missing" })),
      404, /卷不存在/,
    );
    await expectError(
      await volumeIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/volumes/${createdVolume.id}`, { summary: "不应写入", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
        routeCtx({ id: createdVolume.id }),
      ),
      409, /卷已有新修改。请刷新后再试。/,
    );
    assert.equal(repo.getVolume(createdVolume.id).summary, "卷摘要");
    await expectError(
      await volumeIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/volumes/${createdVolume.id}`, { title: "  " }), routeCtx({ id: createdVolume.id })),
      400, /卷标题不能为空/,
    );
    await expectError(
      await volumeIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/volumes/${createdVolume.id}`, { unknown: 1 }), routeCtx({ id: createdVolume.id })),
      400, /没有可更新的字段/,
    );
    const volumePatchRes = await volumeIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/volumes/${createdVolume.id}`, {
        expectedUpdatedAt: createdVolume.updatedAt, title: " 卷一 ", summary: "改后摘要",
      }),
      routeCtx({ id: createdVolume.id }),
    );
    assert.equal(volumePatchRes.status, 200);
    const patchedVolume = await json(volumePatchRes);
    assert.equal(patchedVolume.title, "卷一");
    assert.equal(patchedVolume.summary, "改后摘要");
    state.d1Volume = patchedVolume;

    const tempVolume = repo.createVolume(created.id, { title: "待删卷" });
    const delVolumeRes = await volumeIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/volumes/${tempVolume.id}`), routeCtx({ id: tempVolume.id }));
    assert.equal(delVolumeRes.status, 200);
    assert.deepEqual(await json(delVolumeRes), { ok: true });
    assert.equal(repo.getVolume(tempVolume.id), undefined);
    await expectError(
      await volumeIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/volumes/vol_missing"), routeCtx({ id: "vol_missing" })),
      404, /卷不存在/,
    );

    console.log("[cr2d] D1 passed (novels + volumes CRUD, syncId, wordGoal, optimistic lock, tree, asset/provenance delete guards)");
  }

  /* ================================================================
   * D2 章节、移动、版本、蓝图与大纲
   * ============================================================== */
  {
    const d2NovelRes = await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "D2 测试书" }), routeCtx());
    assert.equal(d2NovelRes.status, 201);
    state.d2Novel = await json(d2NovelRes);
    const otherNovel = repo.createNovel({ title: "D2 另一本" });
    const otherVolume = repo.createVolume(otherNovel.id, { title: "他卷" });
    state.otherNovel = otherNovel;
    state.otherVolume = otherVolume;

    const volARes = await volumesRoute.POST(req("POST", "http://yanfield.local/api/volumes", { novelId: state.d2Novel.id, title: "甲卷" }), routeCtx());
    const volBRes = await volumesRoute.POST(req("POST", "http://yanfield.local/api/volumes", { novelId: state.d2Novel.id, title: "乙卷" }), routeCtx());
    state.volA = await json(volARes);
    state.volB = await json(volBRes);

    // chapters POST 校验
    await expectError(
      await chaptersRoute.POST(req("POST", "http://yanfield.local/api/chapters", { novelId: "novel_missing", title: "章" }), routeCtx()),
      404, /作品不存在/,
    );
    await expectError(
      await chaptersRoute.POST(req("POST", "http://yanfield.local/api/chapters", { novelId: state.d2Novel.id, title: "章", volumeId: otherVolume.id }), routeCtx()),
      400, /卷不存在或不属于该作品/,
    );
    await expectError(
      await chaptersRoute.POST(req("POST", "http://yanfield.local/api/chapters", { novelId: state.d2Novel.id, title: "   " }), routeCtx()),
      400, /章节标题不能为空/,
    );
    await expectError(
      await chaptersRoute.POST(req("POST", "http://yanfield.local/api/chapters", { novelId: state.d2Novel.id, title: "章", id: "bad id" }), routeCtx()),
      400, /ID 格式无效/,
    );

    const ch1Content = "<p>山门前风起，少年握紧木剑。</p>";
    const ch1Res = await chaptersRoute.POST(
      req("POST", "http://yanfield.local/api/chapters", {
        novelId: state.d2Novel.id, id: "ch_sync_d2", title: "第一章 山门", content: ch1Content, volumeId: state.volA.id,
      }),
      routeCtx(),
    );
    assert.equal(ch1Res.status, 201);
    state.ch1 = await json(ch1Res);
    assert.equal(state.ch1.id, "ch_sync_d2");
    assert.equal(state.ch1.title, "第一章 山门");
    assert.equal(state.ch1.wordCount, cn.countWords(ch1Content));

    await expectError(
      await chaptersRoute.POST(
        req("POST", "http://yanfield.local/api/chapters", { novelId: state.d2Novel.id, id: "ch_sync_d2", title: "重复" }),
        routeCtx(),
      ),
      409, /ID 已存在/,
    );

    const ch2Res = await chaptersRoute.POST(
      req("POST", "http://yanfield.local/api/chapters", {
        novelId: state.d2Novel.id, title: "第二章 夜路", content: "<p>第二章正文，夜路漫长。</p>", volumeId: state.volA.id,
      }),
      routeCtx(),
    );
    state.ch2 = await json(ch2Res);
    const ch3Res = await chaptersRoute.POST(
      req("POST", "http://yanfield.local/api/chapters", {
        novelId: state.d2Novel.id, title: "第三章 异卷", content: "<p>异卷正文。</p>", volumeId: state.volB.id,
      }),
      routeCtx(),
    );
    state.ch3 = await json(ch3Res);
    const looseRes = await chaptersRoute.POST(
      req("POST", "http://yanfield.local/api/chapters", {
        novelId: state.d2Novel.id, title: "番外", content: "<p>番外正文。</p>", volumeId: null,
      }),
      routeCtx(),
    );
    state.loose = await json(looseRes);

    // chapters GET
    await expectError(await chaptersRoute.GET(req("GET", "http://yanfield.local/api/chapters"), routeCtx()), 400, /缺少查询参数 novelId/);
    const emptyChapters = await chaptersRoute.GET(req("GET", "http://yanfield.local/api/chapters?novelId=novel_missing"), routeCtx());
    assert.equal(emptyChapters.status, 200);
    assert.deepEqual(await json(emptyChapters), { items: [] });
    const fullChapters = await json(await chaptersRoute.GET(req("GET", `http://yanfield.local/api/chapters?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.equal(fullChapters.items.length, 4);
    assert.ok(fullChapters.items.some((item) => item.content.includes("山门前风起")));
    const summaryChapters = await json(
      await chaptersRoute.GET(req("GET", `http://yanfield.local/api/chapters?novelId=${state.d2Novel.id}&view=summary`), routeCtx()),
    );
    assert.equal(summaryChapters.items.length, 4);
    assert.equal(summaryChapters.items.every((item) => item.content === ""), true, "摘要视图不得返回正文");
    const filteredChapters = await json(
      await chaptersRoute.GET(req("GET", `http://yanfield.local/api/chapters?novelId=${state.d2Novel.id}&volumeId=${state.volA.id}`), routeCtx()),
    );
    assert.deepEqual(filteredChapters.items.map((item) => item.id).sort(), [state.ch1.id, state.ch2.id].sort());

    const getChapterOne = await chapterIdRoute.GET(req("GET", `http://yanfield.local/api/chapters/${state.ch1.id}`), routeCtx({ id: state.ch1.id }));
    assert.equal(getChapterOne.status, 200);
    assert.equal((await json(getChapterOne)).content, ch1Content);
    await expectError(
      await chapterIdRoute.GET(req("GET", "http://yanfield.local/api/chapters/ch_missing"), routeCtx({ id: "ch_missing" })),
      404, /章节不存在/,
    );

    // chapters PATCH 校验
    await expectError(
      await chapterIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/chapters/${state.ch1.id}`, { status: "bad" }), routeCtx({ id: state.ch1.id })),
      400, /章节状态取值不合法/,
    );
    await expectError(
      await chapterIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/chapters/${state.ch1.id}`, { title: "  " }), routeCtx({ id: state.ch1.id })),
      400, /章节标题不能为空/,
    );
    await expectError(
      await chapterIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/chapters/${state.ch1.id}`, { unknown: 1 }), routeCtx({ id: state.ch1.id })),
      400, /没有可更新的字段/,
    );
    await expectError(
      await chapterIdRoute.PATCH(req("PATCH", "http://yanfield.local/api/chapters/ch_missing", { content: "<p>x</p>" }), routeCtx({ id: "ch_missing" })),
      404, /章节不存在/,
    );

    // 档案新鲜度 + 锁金句重锚
    repo.upsertArchive({ novelId: state.d2Novel.id, chapterId: state.ch1.id, status: "fresh" });
    repo.upsertArchive({ novelId: state.d2Novel.id, chapterId: state.ch2.id, status: "fresh" });
    const lock = locks.createChapterLock({ novelId: state.d2Novel.id, chapterId: state.ch1.id, quote: "山门前风起" });
    assert.ok(lock.id);

    await expectError(
      await chapterIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/chapters/${state.ch1.id}`, {
          content: "<p>不应写入的新正文。</p>", expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
        }),
        routeCtx({ id: state.ch1.id }),
      ),
      409, /章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。/,
    );
    assert.equal(repo.getChapter(state.ch1.id).content, ch1Content);
    assert.equal(repo.getArchiveByChapter(state.ch1.id).status, "fresh");

    const newContent = "<p>山门前风起，少年握紧木剑。远处钟声传来。</p>";
    const chapterPatchRes = await chapterIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/chapters/${state.ch1.id}`, {
        expectedUpdatedAt: state.ch1.updatedAt, content: newContent, summary: "新摘要", notes: "新笔记", status: "revising",
      }),
      routeCtx({ id: state.ch1.id }),
    );
    assert.equal(chapterPatchRes.status, 200);
    const patchedChapter = await json(chapterPatchRes);
    assert.equal(patchedChapter.content, newContent);
    assert.equal(patchedChapter.wordCount, cn.countWords(newContent));
    assert.equal(patchedChapter.summary, "新摘要");
    assert.equal(patchedChapter.notes, "新笔记");
    assert.equal(patchedChapter.status, "revising");
    assert.ok(patchedChapter.lockSummary && typeof patchedChapter.lockSummary.active === "number", "正文更新必须重锚锁金句");
    assert.equal(patchedChapter.lockSummary.active, 1);
    assert.equal("memoryExtractionHint" in patchedChapter, false, "无记忆库时不应给出抽取提示");
    assert.equal(repo.getArchiveByChapter(state.ch1.id).status, "stale");
    assert.equal(repo.getArchiveByChapter(state.ch2.id).status, "stale");
    state.ch1 = patchedChapter;

    // DELETE 章节：锁金句 409 / 存证 400 / 正常删除
    await expectError(
      await chapterIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/chapters/${state.ch1.id}`), routeCtx({ id: state.ch1.id })),
      409, /该章有锁定金句，请先解锁或导出备份/,
    );
    const provenancedChapter = repo.createChapter(state.d2Novel.id, { title: "存证章", content: "<p>存证正文内容。</p>" });
    manifestFor(state.d2Novel.id, provenancedChapter);
    await expectError(
      await chapterIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/chapters/${provenancedChapter.id}`), routeCtx({ id: provenancedChapter.id })),
      400, /章节存在本地存证，请先导出或删除存证记录/,
    );
    assert.ok(repo.getChapter(provenancedChapter.id));
    const deleteChapterRes = await chapterIdRoute.DELETE(
      req("DELETE", `http://yanfield.local/api/chapters/${provenancedChapter.id}`),
      routeCtx({ id: provenancedChapter.id }),
    );
    assert.equal(deleteChapterRes.status, 400, "有存证仍不能删");
    const deletable = repo.createChapter(state.d2Novel.id, { title: "可删章", content: "<p>可删正文。</p>" });
    const normalDelete = await chapterIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/chapters/${deletable.id}`), routeCtx({ id: deletable.id }));
    assert.equal(normalDelete.status, 200);
    assert.deepEqual(await json(normalDelete), { ok: true });
    assert.equal(repo.getChapter(deletable.id), undefined);
    await expectError(
      await chapterIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/chapters/ch_missing"), routeCtx({ id: "ch_missing" })),
      404, /章节不存在/,
    );

    // move：跨卷移动与归属校验
    await expectError(
      await chapterMoveRoute.POST(
        req("POST", `http://yanfield.local/api/chapters/${state.ch2.id}/move`, { volumeId: otherVolume.id }),
        routeCtx({ id: state.ch2.id }),
      ),
      400, /卷不存在或不属于该作品/,
    );
    await expectError(
      await chapterMoveRoute.POST(req("POST", "http://yanfield.local/api/chapters/ch_missing/move", {}), routeCtx({ id: "ch_missing" })),
      404, /章节不存在/,
    );
    const moveRes = await chapterMoveRoute.POST(
      req("POST", `http://yanfield.local/api/chapters/${state.ch2.id}/move`, { volumeId: state.volB.id, orderIndex: 0 }),
      routeCtx({ id: state.ch2.id }),
    );
    assert.equal(moveRes.status, 200);
    const moved = await json(moveRes);
    assert.equal(moved.id, state.ch2.id);
    assert.equal(moved.volumeId, state.volB.id);
    state.ch2 = moved;

    // versions 全生命周期
    const verChapRes = await chaptersRoute.POST(
      req("POST", "http://yanfield.local/api/chapters", {
        novelId: state.d2Novel.id, title: "版本章", content: "<p>原始正文甲。</p>", volumeId: state.volA.id,
      }),
      routeCtx(),
    );
    assert.equal(verChapRes.status, 201);
    state.verChap = await json(verChapRes);

    const emptyVersions = await chapterVersionsRoute.GET(
      req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions`),
      routeCtx({ id: state.verChap.id }),
    );
    assert.equal(emptyVersions.status, 200);
    assert.deepEqual(await json(emptyVersions), { items: [] });
    await expectError(
      await chapterVersionsRoute.GET(req("GET", "http://yanfield.local/api/chapters/ch_missing/versions"), routeCtx({ id: "ch_missing" })),
      404, /章节不存在/,
    );
    await expectError(
      await chapterVersionsRoute.POST(
        req("POST", `http://yanfield.local/api/chapters/${state.verChap.id}/versions`, { expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
        routeCtx({ id: state.verChap.id }),
      ),
      409, /章节已有新修改，请重新打开后再操作/,
    );
    const versionCreate = await chapterVersionsRoute.POST(
      req("POST", `http://yanfield.local/api/chapters/${state.verChap.id}/versions`, { expectedUpdatedAt: state.verChap.updatedAt }),
      routeCtx({ id: state.verChap.id }),
    );
    assert.equal(versionCreate.status, 201);
    const version1 = await json(versionCreate);
    assert.equal(version1.source, "manual");
    assert.equal(version1.chapterTitle, "版本章");
    assert.equal(version1.wordCount, cn.countWords("<p>原始正文甲。</p>"));

    const changedContent = "<p>修改后的正文乙。</p>";
    const changeVerChap = await chapterIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/chapters/${state.verChap.id}`, {
        expectedUpdatedAt: state.verChap.updatedAt, content: changedContent,
      }),
      routeCtx({ id: state.verChap.id }),
    );
    assert.equal(changeVerChap.status, 200);
    state.verChap = await json(changeVerChap);

    const listVersions = await chapterVersionsRoute.GET(
      req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions`),
      routeCtx({ id: state.verChap.id }),
    );
    const versionList = await json(listVersions);
    assert.equal(versionList.items.length, 1);
    assert.equal(versionList.items[0].id, version1.id);
    const versionDetail = await chapterVersionIdRoute.GET(
      req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${version1.id}`),
      routeCtx({ id: state.verChap.id, versionId: version1.id }),
    );
    assert.equal(versionDetail.status, 200);
    const detailBody = await json(versionDetail);
    assert.equal(detailBody.content, "<p>原始正文甲。</p>");
    await expectError(
      await chapterVersionIdRoute.GET(
        req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/version_missing`),
        routeCtx({ id: state.verChap.id, versionId: "version_missing" }),
      ),
      404, /章节版本不存在/,
    );
    await expectError(
      await chapterVersionIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${version1.id}`, {
          expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
        }),
        routeCtx({ id: state.verChap.id, versionId: version1.id }),
      ),
      409, /章节已有新修改，请重新打开后再操作/,
    );
    const restoreRes = await chapterVersionIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${version1.id}`, {
        expectedUpdatedAt: state.verChap.updatedAt,
      }),
      routeCtx({ id: state.verChap.id, versionId: version1.id }),
    );
    assert.equal(restoreRes.status, 200);
    const restored = await json(restoreRes);
    assert.equal(restored.content, "<p>原始正文甲。</p>");
    assert.equal(restored.wordCount, cn.countWords("<p>原始正文甲。</p>"));
    const versionsAfterRestore = await json(
      await chapterVersionsRoute.GET(
        req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions`),
        routeCtx({ id: state.verChap.id }),
      ),
    );
    assert.equal(versionsAfterRestore.items.length, 2);
    const beforeRestore = versionsAfterRestore.items.find((item) => item.source === "before_restore");
    assert.ok(beforeRestore, "恢复前必须自动留存 before_restore 快照");
    const beforeDetail = await json(
      await chapterVersionIdRoute.GET(
        req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${beforeRestore.id}`),
        routeCtx({ id: state.verChap.id, versionId: beforeRestore.id }),
      ),
    );
    assert.equal(beforeDetail.content, changedContent);
    const deleteVersion = await chapterVersionIdRoute.DELETE(
      req("DELETE", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${version1.id}`),
      routeCtx({ id: state.verChap.id, versionId: version1.id }),
    );
    assert.equal(deleteVersion.status, 200);
    assert.deepEqual(await json(deleteVersion), { ok: true });
    await expectError(
      await chapterVersionIdRoute.GET(
        req("GET", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${version1.id}`),
        routeCtx({ id: state.verChap.id, versionId: version1.id }),
      ),
      404, /章节版本不存在/,
    );
    await expectError(
      await chapterVersionIdRoute.DELETE(
        req("DELETE", `http://yanfield.local/api/chapters/${state.verChap.id}/versions/${version1.id}`),
        routeCtx({ id: state.verChap.id, versionId: version1.id }),
      ),
      404, /章节版本不存在/,
    );

    // blueprint
    await expectError(
      await chapterBlueprintRoute.GET(req("GET", "http://yanfield.local/api/chapters/ch_missing/blueprint"), routeCtx({ id: "ch_missing" })),
      404, /章节不存在/,
    );
    const defaultBlueprint = await json(
      await chapterBlueprintRoute.GET(req("GET", `http://yanfield.local/api/chapters/${state.ch2.id}/blueprint`), routeCtx({ id: state.ch2.id })),
    );
    assert.equal(defaultBlueprint.chapterId, state.ch2.id);
    assert.equal(defaultBlueprint.suspense, "medium");
    assert.equal(defaultBlueprint.twist, "medium");
    await expectError(
      await chapterBlueprintRoute.PATCH(req("PATCH", `http://yanfield.local/api/chapters/${state.ch2.id}/blueprint`, { scenes: {} }), routeCtx({ id: state.ch2.id })),
      400, /scenes 必须是数组/,
    );
    await expectError(
      await chapterBlueprintRoute.PATCH(req("PATCH", `http://yanfield.local/api/chapters/${state.ch2.id}/blueprint`, { suspense: "extreme" }), routeCtx({ id: state.ch2.id })),
      400, /悬念强度只能是 low、medium、high/,
    );
    await expectError(
      await chapterBlueprintRoute.PATCH(req("PATCH", `http://yanfield.local/api/chapters/${state.ch2.id}/blueprint`, { twist: "bad" }), routeCtx({ id: state.ch2.id })),
      400, /转折强度只能是 low、medium、high/,
    );
    const savedBlueprint = await json(
      await chapterBlueprintRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/chapters/${state.ch2.id}/blueprint`, {
          goal: "目标", pov: "第一人称", scenes: [{ title: "幕一" }], plotPoints: ["点一"], suspense: "high", twist: "low", targetWords: 3000,
        }),
        routeCtx({ id: state.ch2.id }),
      ),
    );
    assert.equal(savedBlueprint.goal, "目标");
    assert.equal(savedBlueprint.suspense, "high");
    assert.equal(savedBlueprint.twist, "low");
    assert.deepEqual(savedBlueprint.scenes, [{ title: "幕一" }]);
    assert.equal(savedBlueprint.targetWords, 3000);

    // blueprints 总览
    await expectError(await blueprintsRoute.GET(req("GET", "http://yanfield.local/api/blueprints"), routeCtx()), 400, /缺少查询参数 novelId/);
    const emptyBlueprints = await blueprintsRoute.GET(req("GET", "http://yanfield.local/api/blueprints?novelId=novel_missing"), routeCtx());
    assert.equal(emptyBlueprints.status, 200);
    assert.deepEqual(await json(emptyBlueprints), { items: [] });
    const overview = await json(await blueprintsRoute.GET(req("GET", `http://yanfield.local/api/blueprints?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.ok(overview.items.some((item) => item.chapterId === state.ch2.id));
    assert.ok(Array.isArray(overview.pendingChapterIds));

    // outlines
    await expectError(
      await novelOutlineRoute.GET(req("GET", "http://yanfield.local/api/outlines/novel/novel_missing"), routeCtx({ novelId: "novel_missing" })),
      404, /作品不存在/,
    );
    const defaultOutline = await json(
      await novelOutlineRoute.GET(req("GET", `http://yanfield.local/api/outlines/novel/${state.d2Novel.id}`), routeCtx({ novelId: state.d2Novel.id })),
    );
    assert.equal(defaultOutline.novelId, state.d2Novel.id);
    await expectError(
      await novelOutlineRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/outlines/novel/${state.d2Novel.id}`, { characterArcs: [{ character: "甲" }] }),
        routeCtx({ novelId: state.d2Novel.id }),
      ),
      400, /characterArcs 格式不正确/,
    );
    const savedOutline = await json(
      await novelOutlineRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/outlines/novel/${state.d2Novel.id}`, {
          premise: "前提", theme: "主题", tone: "基调", mainPlot: "主线", subplots: ["副线"],
          characterArcs: [{ character: "甲", arc: "成长" }], worldRules: ["规则"], ending: "结局", hooks: ["钩子"],
        }),
        routeCtx({ novelId: state.d2Novel.id }),
      ),
    );
    assert.equal(savedOutline.premise, "前提");
    assert.deepEqual(savedOutline.characterArcs, [{ character: "甲", arc: "成长" }]);
    assert.deepEqual(savedOutline.subplots, ["副线"]);
    const reloadedOutline = await json(
      await novelOutlineRoute.GET(req("GET", `http://yanfield.local/api/outlines/novel/${state.d2Novel.id}`), routeCtx({ novelId: state.d2Novel.id })),
    );
    assert.equal(reloadedOutline.mainPlot, "主线");

    await expectError(
      await volumeOutlineRoute.GET(req("GET", "http://yanfield.local/api/outlines/volume/vol_missing"), routeCtx({ volumeId: "vol_missing" })),
      404, /卷不存在/,
    );
    const defaultVolumeOutline = await json(
      await volumeOutlineRoute.GET(req("GET", `http://yanfield.local/api/outlines/volume/${state.volA.id}`), routeCtx({ volumeId: state.volA.id })),
    );
    assert.equal(defaultVolumeOutline.volumeId, state.volA.id);
    const savedVolumeOutline = await json(
      await volumeOutlineRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/outlines/volume/${state.volA.id}`, {
          summary: "卷纲摘要", arcGoal: "弧光", keyEvents: ["事件"], foreshadowPlan: ["伏笔计划"],
        }),
        routeCtx({ volumeId: state.volA.id }),
      ),
    );
    assert.equal(savedVolumeOutline.summary, "卷纲摘要");
    assert.deepEqual(savedVolumeOutline.keyEvents, ["事件"]);
    await expectError(
      await volumeOutlineRoute.PATCH(req("PATCH", "http://yanfield.local/api/outlines/volume/vol_missing", { summary: "x" }), routeCtx({ volumeId: "vol_missing" })),
      404, /卷不存在/,
    );

    console.log("[cr2d] D2 passed (chapters lifecycle/move/versions/blueprint/outlines + side-effect chain)");
  }

  /* ================================================================
   * D3 设定与档案
   * ============================================================== */
  {
    // 集合 GET 父资源不存在 -> items: []；POST 父不存在 -> 404
    for (const [route, label] of [
      [charactersRoute, "characters"],
      [worldRoute, "world"],
      [locationsRoute, "locations"],
      [foreshadowsRoute, "foreshadows"],
    ]) {
      const empty = await route.GET(req("GET", `http://yanfield.local/api/${label}?novelId=novel_missing`), routeCtx());
      assert.equal(empty.status, 200, `${label} GET 应宽松返回 200`);
      assert.deepEqual(await json(empty), { items: [] });
      await expectError(await route.GET(req("GET", `http://yanfield.local/api/${label}`), routeCtx()), 400, /缺少查询参数 novelId/);
      await expectError(
        await route.POST(req("POST", `http://yanfield.local/api/${label}`, { novelId: "novel_missing" }), routeCtx()),
        404, /作品不存在/,
      );
    }

    // characters
    await expectError(
      await charactersRoute.POST(req("POST", "http://yanfield.local/api/characters", { novelId: state.d2Novel.id }), routeCtx()),
      400, /角色名不能为空/,
    );
    await expectError(
      await charactersRoute.POST(req("POST", "http://yanfield.local/api/characters", { novelId: state.d2Novel.id, name: "甲", role: "god" }), routeCtx()),
      400, /角色定位取值不合法/,
    );
    await expectError(
      await charactersRoute.POST(
        req("POST", "http://yanfield.local/api/characters", { novelId: state.d2Novel.id, name: "甲", relations: [{ targetId: "x" }] }),
        routeCtx(),
      ),
      400, /relations 格式不正确/,
    );
    const charCreate = await charactersRoute.POST(
      req("POST", "http://yanfield.local/api/characters", {
        novelId: state.d2Novel.id, name: " 林舟 ", role: "protagonist", aliases: ["阿舟"], identity: "医者",
        relations: [{ targetId: "char_x", relation: "旧友" }], tags: ["主角"], revealAtChapter: 2, pinned: true,
      }),
      routeCtx(),
    );
    assert.equal(charCreate.status, 201);
    const character = await json(charCreate);
    assert.equal(character.name, "林舟");
    assert.equal(character.role, "protagonist");
    assert.deepEqual(character.aliases, ["阿舟"]);
    assert.deepEqual(character.relations, [{ targetId: "char_x", relation: "旧友" }]);
    assert.equal(character.revealAtChapter, 2);
    state.character = character;

    const charList = await json(await charactersRoute.GET(req("GET", `http://yanfield.local/api/characters?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.ok(charList.items.some((item) => item.id === character.id));
    assert.equal((await json(await characterIdRoute.GET(req("GET", `http://yanfield.local/api/characters/${character.id}`), routeCtx({ id: character.id })))).name, "林舟");
    await expectError(
      await characterIdRoute.GET(req("GET", "http://yanfield.local/api/characters/char_missing"), routeCtx({ id: "char_missing" })),
      404, /角色不存在/,
    );
    await expectError(
      await characterIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/characters/${character.id}`, {
          name: "不应写入", expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
        }),
        routeCtx({ id: character.id }),
      ),
      409, /资料已有新修改，请重新打开并核对后保存/,
    );
    await expectError(
      await characterIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/characters/${character.id}`, { name: "   " }), routeCtx({ id: character.id })),
      400, /角色名不能为空/,
    );
    await expectError(
      await characterIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/characters/${character.id}`, { relations: "x" }), routeCtx({ id: character.id })),
      400, /relations 格式不正确/,
    );
    await expectError(
      await characterIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/characters/${character.id}`, { unknown: 1 }), routeCtx({ id: character.id })),
      400, /没有可更新的字段/,
    );
    await expectError(
      await characterIdRoute.PATCH(req("PATCH", "http://yanfield.local/api/characters/char_missing", { name: "x" }), routeCtx({ id: "char_missing" })),
      404, /角色不存在/,
    );
    const charPatch = await characterIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/characters/${character.id}`, {
        expectedUpdatedAt: character.updatedAt, name: " 林舟舟 ", role: "mentor", currentState: "在渡口",
      }),
      routeCtx({ id: character.id }),
    );
    assert.equal(charPatch.status, 200);
    const updatedChar = await json(charPatch);
    assert.equal(updatedChar.name, "林舟舟");
    assert.equal(updatedChar.role, "mentor");
    assert.equal(updatedChar.currentState, "在渡口");

    const guardChar = repo.createCharacter(state.d2Novel.id, { name: "迁徙角色" });
    const migration = universeRepo.createMigration(state.d2Novel.id, {
      characterId: guardChar.id, chapterId: null, fromLocationId: null, toLocationId: null, storyTime: "2026", note: "",
    });
    await expectError(
      await characterIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/characters/${guardChar.id}`), routeCtx({ id: guardChar.id })),
      400, /角色仍被迁徙事件引用，请先修改或删除相关事件/,
    );
    universeRepo.deleteMigration(migration.id);
    const delGuardChar = await characterIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/characters/${guardChar.id}`), routeCtx({ id: guardChar.id }));
    assert.equal(delGuardChar.status, 200);
    assert.deepEqual(await json(delGuardChar), { ok: true });
    await expectError(
      await characterIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/characters/char_missing"), routeCtx({ id: "char_missing" })),
      404, /角色不存在/,
    );

    // world
    await expectError(
      await worldRoute.POST(req("POST", "http://yanfield.local/api/world", { novelId: state.d2Novel.id }), routeCtx()),
      400, /设定标题不能为空/,
    );
    await expectError(
      await worldRoute.POST(req("POST", "http://yanfield.local/api/world", { novelId: state.d2Novel.id, title: "设定", category: "bad" }), routeCtx()),
      400, /设定分类取值不合法/,
    );
    await expectError(
      await worldRoute.POST(req("POST", "http://yanfield.local/api/world", { novelId: state.d2Novel.id, title: "设定", importance: "huge" }), routeCtx()),
      400, /重要程度取值不合法/,
    );
    await expectError(
      await worldRoute.POST(req("POST", "http://yanfield.local/api/world", { novelId: state.d2Novel.id, title: "设定", parentId: "world_missing" }), routeCtx()),
      400, /父级设定不存在或不属于该作品/,
    );
    await expectError(
      await worldRoute.POST(
        req("POST", "http://yanfield.local/api/world", { novelId: state.d2Novel.id, title: "设定", parentId: repo.createWorld(state.otherNovel.id, { title: "异书设定" }).id }),
        routeCtx(),
      ),
      400, /父级设定不存在或不属于该作品/,
    );
    const rootWorld = await json(
      await worldRoute.POST(
        req("POST", "http://yanfield.local/api/world", {
          novelId: state.d2Novel.id, title: " 力量体系 ", category: "power", importance: "high", summary: "设定摘要", content: "设定正文", tags: ["规则"],
        }),
        routeCtx(),
      ),
    );
    assert.equal(rootWorld.title, "力量体系");
    assert.equal(rootWorld.category, "power");
    assert.equal(rootWorld.importance, "high");
    const childWorld = await json(
      await worldRoute.POST(
        req("POST", "http://yanfield.local/api/world", {
          novelId: state.d2Novel.id, title: "子设定", category: "rule", parentId: rootWorld.id,
        }),
        routeCtx(),
      ),
    );
    assert.equal(childWorld.parentId, rootWorld.id);
    const worldList = await json(await worldRoute.GET(req("GET", `http://yanfield.local/api/world?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.ok(worldList.items.some((item) => item.id === rootWorld.id));
    await expectError(
      await worldIdRoute.GET(req("GET", "http://yanfield.local/api/world/world_missing"), routeCtx({ id: "world_missing" })),
      404, /设定不存在/,
    );
    await expectError(
      await worldIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/world/${rootWorld.id}`, { title: "不应写入", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
        routeCtx({ id: rootWorld.id }),
      ),
      409, /资料已有新修改，请重新打开并核对后保存/,
    );
    await expectError(
      await worldIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/world/${rootWorld.id}`, { parentId: rootWorld.id }), routeCtx({ id: rootWorld.id })),
      400, /父级设定不能是自身/,
    );
    await expectError(
      await worldIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/world/${rootWorld.id}`, { parentId: "world_missing" }), routeCtx({ id: rootWorld.id })),
      400, /父级设定不存在或不属于该作品/,
    );
    await expectError(
      await worldIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/world/${rootWorld.id}`, { title: "  " }), routeCtx({ id: rootWorld.id })),
      400, /设定标题不能为空/,
    );
    await expectError(
      await worldIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/world/${rootWorld.id}`, { unknown: 1 }), routeCtx({ id: rootWorld.id })),
      400, /没有可更新的字段/,
    );
    const worldPatch = await worldIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/world/${rootWorld.id}`, {
        expectedUpdatedAt: rootWorld.updatedAt, title: " 新力量体系 ", category: "history", importance: "low", summary: "新摘要",
      }),
      routeCtx({ id: rootWorld.id }),
    );
    assert.equal(worldPatch.status, 200);
    const patchedWorld = await json(worldPatch);
    assert.equal(patchedWorld.title, "新力量体系");
    assert.equal(patchedWorld.category, "history");
    assert.equal(patchedWorld.importance, "low");
    const delWorld = await worldIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/world/${childWorld.id}`), routeCtx({ id: childWorld.id }));
    assert.equal(delWorld.status, 200);
    assert.equal(repo.getWorld(childWorld.id), undefined);
    await expectError(
      await worldIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/world/world_missing"), routeCtx({ id: "world_missing" })),
      404, /设定不存在/,
    );

    // locations
    await expectError(
      await locationsRoute.POST(req("POST", "http://yanfield.local/api/locations", { novelId: state.d2Novel.id }), routeCtx()),
      400, /地点名不能为空/,
    );
    await expectError(
      await locationsRoute.POST(req("POST", "http://yanfield.local/api/locations", { novelId: state.d2Novel.id, name: "地", kind: "bad" }), routeCtx()),
      400, /地点类型取值不合法/,
    );
    await expectError(
      await locationsRoute.POST(req("POST", "http://yanfield.local/api/locations", { novelId: state.d2Novel.id, name: "地", importance: "huge" }), routeCtx()),
      400, /重要程度取值不合法/,
    );
    await expectError(
      await locationsRoute.POST(req("POST", "http://yanfield.local/api/locations", { novelId: state.d2Novel.id, name: "地", parentId: "loc_missing" }), routeCtx()),
      400, /父级地点不存在或不属于该作品/,
    );
    const rootLocation = await json(
      await locationsRoute.POST(
        req("POST", "http://yanfield.local/api/locations", {
          novelId: state.d2Novel.id, name: " 青石城 ", kind: "city", importance: "high", aliases: ["石头城"], summary: "城摘要",
        }),
        routeCtx(),
      ),
    );
    assert.equal(rootLocation.name, "青石城");
    assert.equal(rootLocation.kind, "city");
    assert.deepEqual(rootLocation.aliases, ["石头城"]);
    const childLocation = await json(
      await locationsRoute.POST(
        req("POST", "http://yanfield.local/api/locations", {
          novelId: state.d2Novel.id, name: "钟楼", kind: "building", parentId: rootLocation.id,
        }),
        routeCtx(),
      ),
    );
    assert.equal(childLocation.parentId, rootLocation.id);
    const locList = await json(await locationsRoute.GET(req("GET", `http://yanfield.local/api/locations?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.ok(locList.items.some((item) => item.id === rootLocation.id));
    await expectError(
      await locationIdRoute.GET(req("GET", "http://yanfield.local/api/locations/loc_missing"), routeCtx({ id: "loc_missing" })),
      404, /地点不存在/,
    );
    await expectError(
      await locationIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/locations/${rootLocation.id}`, { summary: "不应写入", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
        routeCtx({ id: rootLocation.id }),
      ),
      409, /资料已有新修改，请重新打开并核对后保存/,
    );
    await expectError(
      await locationIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/locations/${rootLocation.id}`, { parentId: rootLocation.id }), routeCtx({ id: rootLocation.id })),
      400, /父级地点不能是自身/,
    );
    await expectError(
      await locationIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/locations/${rootLocation.id}`, { parentId: childLocation.id }), routeCtx({ id: rootLocation.id })),
      400, /地点父级形成循环/,
    );
    await expectError(
      await locationIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/locations/${rootLocation.id}`, { name: "   " }), routeCtx({ id: rootLocation.id })),
      400, /地点名不能为空/,
    );
    await expectError(
      await locationIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/locations/${rootLocation.id}`, { unknown: 1 }), routeCtx({ id: rootLocation.id })),
      400, /没有可更新的字段/,
    );
    const locPatch = await locationIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/locations/${rootLocation.id}`, {
        expectedUpdatedAt: rootLocation.updatedAt, name: " 青石新城 ", kind: "town", summary: "新摘要",
      }),
      routeCtx({ id: rootLocation.id }),
    );
    assert.equal(locPatch.status, 200);
    const patchedLocation = await json(locPatch);
    assert.equal(patchedLocation.name, "青石新城");
    assert.equal(patchedLocation.kind, "town");
    const delLoc = await locationIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/locations/${childLocation.id}`), routeCtx({ id: childLocation.id }));
    assert.equal(delLoc.status, 200);
    assert.equal(repo.getLocation(childLocation.id), undefined);
    await expectError(
      await locationIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/locations/loc_missing"), routeCtx({ id: "loc_missing" })),
      404, /地点不存在/,
    );

    // foreshadows
    await expectError(
      await foreshadowsRoute.POST(req("POST", "http://yanfield.local/api/foreshadows", { novelId: state.d2Novel.id }), routeCtx()),
      400, /伏笔标题不能为空/,
    );
    await expectError(
      await foreshadowsRoute.POST(req("POST", "http://yanfield.local/api/foreshadows", { novelId: state.d2Novel.id, title: "伏", status: "bad" }), routeCtx()),
      400, /伏笔状态取值不合法/,
    );
    await expectError(
      await foreshadowsRoute.POST(
        req("POST", "http://yanfield.local/api/foreshadows", { novelId: state.d2Novel.id, title: "伏", plantedChapterId: "chapter_missing" }),
        routeCtx(),
      ),
      400, /埋设章节不存在或不属于该作品/,
    );
    const otherChapter = repo.createChapter(state.otherNovel.id, { title: "他书章", content: "<p>他书</p>" });
    await expectError(
      await foreshadowsRoute.POST(
        req("POST", "http://yanfield.local/api/foreshadows", { novelId: state.d2Novel.id, title: "伏", payoffChapterId: otherChapter.id }),
        routeCtx(),
      ),
      400, /回收章节不存在或不属于该作品/,
    );
    const foreshadow = await json(
      await foreshadowsRoute.POST(
        req("POST", "http://yanfield.local/api/foreshadows", {
          novelId: state.d2Novel.id, title: " 钟声 ", description: "远处钟声", plantedChapterId: state.ch1.id,
          payoffChapterId: null, status: "planted", notes: "备注",
        }),
        routeCtx(),
      ),
    );
    assert.equal(foreshadow.title, "钟声");
    assert.equal(foreshadow.plantedChapterId, state.ch1.id);
    const foreList = await json(await foreshadowsRoute.GET(req("GET", `http://yanfield.local/api/foreshadows?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.ok(foreList.items.some((item) => item.id === foreshadow.id));
    assert.equal((await json(await foreshadowIdRoute.GET(req("GET", `http://yanfield.local/api/foreshadows/${foreshadow.id}`), routeCtx({ id: foreshadow.id })))).title, "钟声");
    await expectError(
      await foreshadowIdRoute.GET(req("GET", "http://yanfield.local/api/foreshadows/fore_missing"), routeCtx({ id: "fore_missing" })),
      404, /伏笔不存在/,
    );
    await expectError(
      await foreshadowIdRoute.PATCH(
        req("PATCH", `http://yanfield.local/api/foreshadows/${foreshadow.id}`, { title: "不应写入", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
        routeCtx({ id: foreshadow.id }),
      ),
      409, /资料已有新修改，请重新打开并核对后保存/,
    );
    await expectError(
      await foreshadowIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/foreshadows/${foreshadow.id}`, { title: "  " }), routeCtx({ id: foreshadow.id })),
      400, /伏笔标题不能为空/,
    );
    await expectError(
      await foreshadowIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/foreshadows/${foreshadow.id}`, { plantedChapterId: "chapter_missing" }), routeCtx({ id: foreshadow.id })),
      400, /埋设章节不存在或不属于该作品/,
    );
    await expectError(
      await foreshadowIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/foreshadows/${foreshadow.id}`, { payoffChapterId: otherChapter.id }), routeCtx({ id: foreshadow.id })),
      400, /回收章节不存在或不属于该作品/,
    );
    await expectError(
      await foreshadowIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/foreshadows/${foreshadow.id}`, { unknown: 1 }), routeCtx({ id: foreshadow.id })),
      400, /没有可更新的字段/,
    );
    const forePatch = await foreshadowIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/foreshadows/${foreshadow.id}`, {
        expectedUpdatedAt: foreshadow.updatedAt, title: " 钟声再起 ", payoffChapterId: state.ch2.id, status: "paid",
      }),
      routeCtx({ id: foreshadow.id }),
    );
    assert.equal(forePatch.status, 200);
    const patchedFore = await json(forePatch);
    assert.equal(patchedFore.title, "钟声再起");
    assert.equal(patchedFore.payoffChapterId, state.ch2.id);
    assert.equal(patchedFore.status, "paid");
    const delFore = await foreshadowIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/foreshadows/${foreshadow.id}`), routeCtx({ id: foreshadow.id }));
    assert.equal(delFore.status, 200);
    await expectError(
      await foreshadowIdRoute.GET(req("GET", `http://yanfield.local/api/foreshadows/${foreshadow.id}`), routeCtx({ id: foreshadow.id })),
      404, /伏笔不存在/,
    );
    await expectError(
      await foreshadowIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/foreshadows/fore_missing"), routeCtx({ id: "fore_missing" })),
      404, /伏笔不存在/,
    );

    // archives
    await expectError(await archivesRoute.GET(req("GET", "http://yanfield.local/api/archives"), routeCtx()), 400, /缺少查询参数 novelId 或 chapterId/);
    const emptyArchives = await archivesRoute.GET(req("GET", "http://yanfield.local/api/archives?novelId=novel_missing"), routeCtx());
    assert.equal(emptyArchives.status, 200);
    assert.deepEqual(await json(emptyArchives), { items: [] });
    await expectError(
      await archivesRoute.GET(req("GET", "http://yanfield.local/api/archives?chapterId=ch_missing"), routeCtx()),
      404, /章节不存在/,
    );
    await expectError(
      await archivesRoute.POST(req("POST", "http://yanfield.local/api/archives", { novelId: "novel_missing" }), routeCtx()),
      404, /作品不存在/,
    );
    await expectError(
      await archivesRoute.POST(req("POST", "http://yanfield.local/api/archives", { novelId: state.d2Novel.id, status: "bad" }), routeCtx()),
      400, /档案状态取值不合法/,
    );
    await expectError(
      await archivesRoute.POST(req("POST", "http://yanfield.local/api/archives", { novelId: state.d2Novel.id, generatedBy: "robot" }), routeCtx()),
      400, /档案来源取值不合法/,
    );
    await expectError(
      await archivesRoute.POST(req("POST", "http://yanfield.local/api/archives", { novelId: state.d2Novel.id, characterStates: {} }), routeCtx()),
      400, /characterStates 必须是数组/,
    );
    await expectError(
      await archivesRoute.POST(req("POST", "http://yanfield.local/api/archives", { novelId: state.d2Novel.id, chapterId: "chapter_missing" }), routeCtx()),
      400, /章节不存在或不属于该作品/,
    );
    await expectError(
      await archivesRoute.POST(req("POST", "http://yanfield.local/api/archives", { novelId: state.d2Novel.id, chapterId: otherChapter.id }), routeCtx()),
      400, /章节不存在或不属于该作品/,
    );
    const archiveTarget = repo.createChapter(state.d2Novel.id, { title: "档案章", content: "<p>档案章正文。</p>" });
    const archiveCreate = await archivesRoute.POST(
      req("POST", "http://yanfield.local/api/archives", {
        novelId: state.d2Novel.id, chapterId: archiveTarget.id, chapterSummary: "初始摘要", characterStates: [], settingStates: [],
        ledger: [], timeline: [], foreshadows: [], conflicts: [], status: "fresh", generatedBy: "manual", model: "m", sourceWordCount: 10,
      }),
      routeCtx(),
    );
    assert.equal(archiveCreate.status, 201);
    const archive = await json(archiveCreate);
    assert.equal(archive.novelId, state.d2Novel.id);
    assert.equal(archive.chapterId, archiveTarget.id);
    assert.equal(archive.chapterSummary, "初始摘要");
    assert.equal(archive.generatedBy, "manual");
    assert.equal(archive.chapterTitle, "档案章");

    const upsertArchiveRes = await archivesRoute.POST(
      req("POST", "http://yanfield.local/api/archives", {
        novelId: state.d2Novel.id, chapterId: archiveTarget.id, chapterSummary: "更新后的摘要",
      }),
      routeCtx(),
    );
    assert.equal(upsertArchiveRes.status, 201);
    const upsertedArchive = await json(upsertArchiveRes);
    assert.equal(upsertedArchive.id, archive.id);
    assert.equal(upsertedArchive.chapterSummary, "更新后的摘要");

    const byNovel = await json(await archivesRoute.GET(req("GET", `http://yanfield.local/api/archives?novelId=${state.d2Novel.id}`), routeCtx()));
    assert.ok(byNovel.items.some((item) => item.id === archive.id));
    const byChapterAndNovel = await json(
      await archivesRoute.GET(req("GET", `http://yanfield.local/api/archives?novelId=${state.d2Novel.id}&chapterId=${archiveTarget.id}`), routeCtx()),
    );
    assert.equal(byChapterAndNovel.item.id, archive.id);
    assert.ok(byChapterAndNovel.items.some((item) => item.id === archive.id));
    const byChapterMismatch = await json(
      await archivesRoute.GET(req("GET", `http://yanfield.local/api/archives?novelId=${state.otherNovel.id}&chapterId=${archiveTarget.id}`), routeCtx()),
    );
    assert.equal(byChapterMismatch.item.id, archive.id);
    assert.equal(byChapterMismatch.items.length, 1);
    const noArchiveChapter = repo.createChapter(state.d2Novel.id, { title: "无档案章", content: "<p>无档案。</p>" });
    const missingArchive = await json(
      await archivesRoute.GET(req("GET", `http://yanfield.local/api/archives?chapterId=${noArchiveChapter.id}`), routeCtx()),
    );
    assert.deepEqual(missingArchive, { item: null, items: [] });

    const getArchive = await archiveIdRoute.GET(req("GET", `http://yanfield.local/api/archives/${archive.id}`), routeCtx({ id: archive.id }));
    assert.equal(getArchive.status, 200);
    assert.equal((await json(getArchive)).chapterSummary, "更新后的摘要");
    await expectError(
      await archiveIdRoute.GET(req("GET", "http://yanfield.local/api/archives/arch_missing"), routeCtx({ id: "arch_missing" })),
      404, /档案不存在/,
    );
    const delArchive = await archiveIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/archives/${archive.id}`), routeCtx({ id: archive.id }));
    assert.equal(delArchive.status, 200);
    assert.deepEqual(await json(delArchive), { ok: true });
    await expectError(
      await archiveIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/archives/arch_missing"), routeCtx({ id: "arch_missing" })),
      404, /档案不存在/,
    );

    console.log("[cr2d] D3 passed (characters/world/locations/foreshadows/archives CRUD + parent semantics + guards)");
  }

  /* ================================================================
   * D4 预设、排序、搜索与统计
   * ============================================================== */
  {
    // presets
    const presetList = await json(await presetsRoute.GET(req("GET", "http://yanfield.local/api/presets"), routeCtx()));
    assert.ok(Array.isArray(presetList.items));
    const builtinPreset = presetList.items.find((item) => item.isBuiltin === true);
    assert.ok(builtinPreset, "引导数据必须包含内置预设");
    await expectError(
      await presetsRoute.POST(req("POST", "http://yanfield.local/api/presets", { feature: "continue" }), routeCtx()),
      400, /预设名称不能为空/,
    );
    await expectError(
      await presetsRoute.POST(req("POST", "http://yanfield.local/api/presets", { name: "预设" }), routeCtx()),
      400, /feature 不能为空/,
    );
    await expectError(
      await presetsRoute.POST(req("POST", "http://yanfield.local/api/presets", { name: "预设", feature: "bogus" }), routeCtx()),
      400, /功能类型取值不合法/,
    );
    await expectError(
      await presetsRoute.POST(req("POST", "http://yanfield.local/api/presets", { name: "预设", feature: "continue", modelRole: "bogus" }), routeCtx()),
      400, /模型角色取值不合法/,
    );
    await expectError(
      await presetsRoute.POST(req("POST", "http://yanfield.local/api/presets", {
        name: "预设", feature: "continue", novelId: "novel_missing",
      }), routeCtx()),
      400, /作品不存在/,
    );
    const presetCreate = await presetsRoute.POST(
      req("POST", "http://yanfield.local/api/presets", {
        name: " 测试预设 ", feature: "continue", systemPrompt: "系统", userTemplate: "模板",
        temperature: 5, modelRole: "prose", enabled: false, novelId: state.d2Novel.id,
      }),
      routeCtx(),
    );
    assert.equal(presetCreate.status, 201);
    const preset = await json(presetCreate);
    assert.equal(preset.name, "测试预设");
    assert.equal(preset.feature, "continue");
    assert.equal(preset.temperature, 2);
    assert.equal(preset.modelRole, "prose");
    assert.equal(preset.enabled, false);
    assert.equal(preset.isBuiltin, false);
    const presetListByNovel = await json(
      await presetsRoute.GET(req("GET", `http://yanfield.local/api/presets?novelId=${state.d2Novel.id}`), routeCtx()),
    );
    assert.ok(presetListByNovel.items.some((item) => item.id === preset.id));
    assert.ok(presetListByNovel.items.some((item) => item.isBuiltin === true));

    const getPreset = await presetIdRoute.GET(req("GET", `http://yanfield.local/api/presets/${preset.id}`), routeCtx({ id: preset.id }));
    assert.equal(getPreset.status, 200);
    assert.equal((await json(getPreset)).name, "测试预设");
    await expectError(
      await presetIdRoute.GET(req("GET", "http://yanfield.local/api/presets/preset_missing"), routeCtx({ id: "preset_missing" })),
      404, /预设不存在/,
    );
    await expectError(
      await presetIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/presets/${preset.id}`, { name: "  " }), routeCtx({ id: preset.id })),
      400, /预设名称不能为空/,
    );
    await expectError(
      await presetIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/presets/${preset.id}`, { novelId: "novel_missing" }), routeCtx({ id: preset.id })),
      400, /作品不存在/,
    );
    await expectError(
      await presetIdRoute.PATCH(req("PATCH", `http://yanfield.local/api/presets/${preset.id}`, { unknown: 1 }), routeCtx({ id: preset.id })),
      400, /没有可更新的字段/,
    );
    const presetPatch = await presetIdRoute.PATCH(
      req("PATCH", `http://yanfield.local/api/presets/${preset.id}`, {
        name: " 改名预设 ", systemPrompt: "新系统", temperature: -2, enabled: true, modelRole: "chat",
      }),
      routeCtx({ id: preset.id }),
    );
    assert.equal(presetPatch.status, 200);
    const patchedPreset = await json(presetPatch);
    assert.equal(patchedPreset.name, "改名预设");
    assert.equal(patchedPreset.systemPrompt, "新系统");
    assert.equal(patchedPreset.temperature, 0);
    assert.equal(patchedPreset.enabled, true);
    assert.equal(patchedPreset.modelRole, "chat");
    assert.equal(patchedPreset.feature, "continue", "PATCH 必须保留原 feature");
    assert.equal(patchedPreset.id, preset.id);
    const builtinDelete = await presetIdRoute.DELETE(
      req("DELETE", `http://yanfield.local/api/presets/${builtinPreset.id}`),
      routeCtx({ id: builtinPreset.id }),
    );
    assert.equal(builtinDelete.status, 400);
    assert.match((await json(builtinDelete)).error, /内置预设不可删除，可通过 PATCH 停用/);
    const delCustomPreset = await presetIdRoute.DELETE(req("DELETE", `http://yanfield.local/api/presets/${preset.id}`), routeCtx({ id: preset.id }));
    assert.equal(delCustomPreset.status, 200);
    assert.deepEqual(await json(delCustomPreset), { ok: true });
    await expectError(
      await presetIdRoute.DELETE(req("DELETE", "http://yanfield.local/api/presets/preset_missing"), routeCtx({ id: "preset_missing" })),
      404, /预设不存在/,
    );

    // codex-order
    const d4Novel = await json(await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "D4 排序书" }), routeCtx()));
    const orderCharIds = [];
    for (const name of ["排序甲", "排序乙", "排序丙"]) {
      const res = await charactersRoute.POST(
        req("POST", "http://yanfield.local/api/characters", { novelId: d4Novel.id, name }),
        routeCtx(),
      );
      assert.equal(res.status, 201);
      orderCharIds.push((await json(res)).id);
    }
    await expectError(await codexOrderRoute.GET(req("GET", "http://yanfield.local/api/codex-order"), routeCtx()), 400, /缺少查询参数 作品/);
    await expectError(
      await codexOrderRoute.GET(req("GET", "http://yanfield.local/api/codex-order?novelId=novel_missing"), routeCtx()),
      404, /作品不存在/,
    );
    const emptyOrder = await json(await codexOrderRoute.GET(req("GET", `http://yanfield.local/api/codex-order?novelId=${d4Novel.id}`), routeCtx()));
    assert.deepEqual(emptyOrder, {});
    await expectError(
      await codexOrderRoute.POST(req("POST", "http://yanfield.local/api/codex-order", { novelId: d4Novel.id, group: "characters" }), routeCtx()),
      400, /资料排序参数无效/,
    );
    await expectError(
      await codexOrderRoute.POST(
        req("POST", "http://yanfield.local/api/codex-order", {
          novelId: d4Novel.id, group: "bad", id: orderCharIds[0], anchor: orderCharIds[1], after: true,
        }),
        routeCtx(),
      ),
      400, /资料排序参数无效/,
    );
    await expectError(
      await codexOrderRoute.POST(
        req("POST", "http://yanfield.local/api/codex-order", {
          novelId: "novel_missing", group: "characters", id: orderCharIds[0], anchor: orderCharIds[1], after: true,
        }),
        routeCtx(),
      ),
      404, /作品不存在/,
    );
    const initialChars = await json(await charactersRoute.GET(req("GET", `http://yanfield.local/api/characters?novelId=${d4Novel.id}`), routeCtx()));
    const initialCharIds = initialChars.items.map((item) => item.id);
    assert.ok(initialCharIds.length >= 3);
    const moveThirdToAfterFirst = {
      novelId: d4Novel.id, group: "characters",
      id: initialCharIds[2], anchor: initialCharIds[0], after: true,
    };
    const orderMoveRes = await codexOrderRoute.POST(
      req("POST", "http://yanfield.local/api/codex-order", moveThirdToAfterFirst),
      routeCtx(),
    );
    assert.equal(orderMoveRes.status, 200);
    const orderMoved = await json(orderMoveRes);
    assert.equal(orderMoved.characters.indexOf(initialCharIds[2]), orderMoved.characters.indexOf(initialCharIds[0]) + 1);
    assert.equal(orderMoved.characters.length, initialCharIds.length);
    const savedOrder = await json(await codexOrderRoute.GET(req("GET", `http://yanfield.local/api/codex-order?novelId=${d4Novel.id}`), routeCtx()));
    assert.deepEqual(savedOrder.characters, orderMoved.characters);

    // 同组不同层级不可调整
    const orderRootWorld = await json(
      await worldRoute.POST(req("POST", "http://yanfield.local/api/world", { novelId: d4Novel.id, title: "排序父设定", category: "rule" }), routeCtx()),
    );
    const orderChildWorld = await json(
      await worldRoute.POST(
        req("POST", "http://yanfield.local/api/world", { novelId: d4Novel.id, title: "排序子设定", category: "rule", parentId: orderRootWorld.id }),
        routeCtx(),
      ),
    );
    await expectError(
      await codexOrderRoute.POST(
        req("POST", "http://yanfield.local/api/codex-order", {
          novelId: d4Novel.id, group: "world", id: orderChildWorld.id, anchor: orderRootWorld.id, after: true,
        }),
        routeCtx(),
      ),
      400, /只能在同一组同一层级内调整顺序/,
    );

    // search（FTS 长词与短词 LIKE）
    const searchNovel = await json(await novelsRoute.POST(req("POST", "http://yanfield.local/api/novels", { title: "检索测试书" }), routeCtx()));
    const searchChapter = await json(
      await chaptersRoute.POST(
        req("POST", "http://yanfield.local/api/chapters", {
          novelId: searchNovel.id, title: "检索章", content: "<p>这里藏着 cr2dsearchtoken 独特标记。</p>",
        }),
        routeCtx(),
      ),
    );
    const searchLong = await json(await searchRoute.GET(req("GET", "http://yanfield.local/api/search?q=cr2dsearchtoken"), routeCtx()));
    assert.ok(Array.isArray(searchLong.items));
    assert.ok(searchLong.items.some((item) => item.type === "chapter" && item.id === searchChapter.id && item.novelId === searchNovel.id));
    const searchScoped = await json(
      await searchRoute.GET(req("GET", `http://yanfield.local/api/search?q=cr2dsearchtoken&novelId=${state.otherNovel.id}`), routeCtx()),
    );
    assert.deepEqual(searchScoped.items, []);
    const searchShort = await json(await searchRoute.GET(req("GET", "http://yanfield.local/api/search?q=检索测试"), routeCtx()));
    assert.ok(searchShort.items.some((item) => item.type === "novel" && item.id === searchNovel.id));
    const searchEmpty = await json(await searchRoute.GET(req("GET", "http://yanfield.local/api/search?q="), routeCtx()));
    assert.deepEqual(searchEmpty.items, []);
    const searchMissing = await json(await searchRoute.GET(req("GET", "http://yanfield.local/api/search"), routeCtx()));
    assert.deepEqual(searchMissing.items, []);

    // stats
    const statsRes = await statsRoute.GET(req("GET", "http://yanfield.local/api/stats"), routeCtx());
    assert.equal(statsRes.status, 200);
    const statsBody = await json(statsRes);
    assert.deepEqual(statsBody, repo.getStats());
    assert.equal(typeof statsBody.novelCount, "number");
    assert.equal(typeof statsBody.chapterCount, "number");
    assert.equal(typeof statsBody.totalWords, "number");

    console.log("[cr2d] D4 passed (presets builtin protection, codex-order, FTS search, stats)");
  }

  console.log("[cr2d] ALL GROUPS PASSED");
} finally {
  try {
    db.closeDatabase();
  } catch {
    /* 已关闭 */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
