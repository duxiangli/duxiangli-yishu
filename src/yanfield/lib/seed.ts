/**
 * 首次启动引导：把「空库」变成「能立刻开始写」的状态。
 *
 * 只做编排——Provider / 设置的准备在 `seed-providers.ts`，示例作品内容在 `demo-book.ts`。
 * 幂等：`ensureReady()` 全局只成功执行一次，且每个步骤自身重复执行也不会多写一行。
 */
import { get } from "./db";
import { BUILTIN_PRESETS } from "./defaults";
import {
  DEMO_BLUEPRINTS,
  DEMO_CHARACTERS,
  DEMO_CHAPTERS,
  DEMO_CHAT,
  DEMO_FORESHADOWS,
  DEMO_LOCATIONS,
  DEMO_NOVEL,
  DEMO_NOVEL_OUTLINE,
  DEMO_VOLUME_OUTLINES,
  DEMO_VOLUMES,
  DEMO_WORLD,
  demoArchives,
} from "./demo-book";
import * as repo from "./repo";
import { recoverInterruptedSandboxes } from "./sandbox/repo";
import { reconcileInterruptedRuns } from "./db/runtime-reconcile";
import { ensureDefaultSettings, ensureDemoProvider, ensureEnvProviders, ensureHarnessProvider } from "./seed-providers";
import type { Chapter, Novel, Volume } from "./types";

/** 旧版示例作品的痕迹：`resetDemo()` 一并清掉，免得旧装残留。 */
const LEGACY_DEMO_AUTHORS = ["易书示例", "砚田示例"];
const LEGACY_DEMO_TITLES = ["长夜行", "潮信"];

let ready = false;
let initializing: Promise<void> | undefined;

export { ensureDefaultSettings, ensureDemoProvider, ensureEnvProviders, ensureHarnessProvider };

export function isReady(): boolean {
  return ready;
}

export async function ensureReady(): Promise<void> {
  if (ready) return;
  initializing ??= initialize().catch((error) => {
    // 失败要清掉在途 Promise，否则后续请求会永远拿到同一个 rejected。
    initializing = undefined;
    throw error;
  });
  await initializing;
}

/** 顺序即依赖：先修复中断残留，再补预设与 Provider，最后才铺示例书。 */
async function initialize(): Promise<void> {
  const firstRun = !get("SELECT 1 FROM app_settings WHERE key = 'app'");
  recoverInterruptedSandboxes();
  reconcileInterruptedRuns();
  repo.ensureBuiltinPresets(BUILTIN_PRESETS);
  ensureDefaultSettings();
  ensureDemoProvider();
  ensureEnvProviders();
  await ensureHarnessProvider();
  if (firstRun && repo.listNovels().length === 0) seedDemo();
  ready = true;
}

/* ------------------------------------------------------------------ *
 * 示例作品
 * ------------------------------------------------------------------ */

function createVolumes(novel: Novel): Volume[] {
  return DEMO_VOLUMES.map((seed) => repo.createVolume(novel.id, { title: seed.title, summary: seed.summary }));
}

function createChapters(novel: Novel, volumes: Volume[]): Chapter[] {
  return DEMO_CHAPTERS.map((seed) => {
    const volume = volumes[seed.volumeIndex] ?? volumes[0];
    const chapter = repo.createChapter(
      novel.id,
      { title: seed.title, volumeId: volume?.id ?? null, content: seed.content },
      { trackWriting: false },
    );
    // 只有真的写了摘要/状态才补一次更新，避免示例书产生多余的历史写入。
    if (seed.summary || seed.status !== "draft") {
      repo.updateChapter(chapter.id, { summary: seed.summary, status: seed.status });
    }
    return chapter;
  });
}

function writePlans(novel: Novel, volumes: Volume[], chapters: Chapter[]): void {
  repo.saveNovelOutline(novel.id, DEMO_NOVEL_OUTLINE);
  volumes.forEach((volume, index) => {
    const plan = DEMO_VOLUME_OUTLINES[index];
    if (plan) repo.saveVolumeOutline(volume.id, plan);
  });
  DEMO_BLUEPRINTS.forEach((blueprint, index) => {
    const chapter = chapters[index];
    if (chapter) repo.saveBlueprint(chapter.id, blueprint);
  });
}

function writeCharacters(novel: Novel): void {
  const idByName = new Map<string, string>();
  for (const seed of DEMO_CHARACTERS) {
    idByName.set(seed.name, repo.createCharacter(novel.id, { ...seed }).id);
  }
  // 关系表在示例数据里写的是姓名，落库必须换成真实 id，否则详情页跳不过去。
  for (const seed of DEMO_CHARACTERS) {
    const selfId = idByName.get(seed.name);
    if (!selfId) continue;
    const relations = (seed.relations ?? []).map((relation) => ({
      ...relation,
      targetId: idByName.get(relation.targetId) ?? relation.targetId,
    }));
    repo.updateCharacter(selfId, { relations });
  }
}

function writeReferenceData(novel: Novel): void {
  for (const entry of DEMO_WORLD) repo.createWorld(novel.id, { ...entry });
  for (const entry of DEMO_LOCATIONS) repo.createLocation(novel.id, { ...entry });
  for (const entry of DEMO_FORESHADOWS) repo.createForeshadow(novel.id, { ...entry });
}

function writeArchives(novel: Novel, chapters: Chapter[]): void {
  demoArchives().forEach((archive, index) => {
    const chapter = chapters[index];
    if (chapter) repo.upsertArchive({ ...archive, novelId: novel.id, chapterId: chapter.id });
  });
}

function writeIntroChat(novel: Novel, chapters: Chapter[]): void {
  const session = repo.createChatSession(novel.id, {
    agentId: "supervisor",
    chapterId: chapters[0]?.id ?? null,
    title: DEMO_CHAT.title,
  });
  repo.addMessage(session.id, { role: "user", content: DEMO_CHAT.userMessage });
  repo.addMessage(session.id, {
    role: "assistant",
    content: DEMO_CHAT.assistantMessage,
    model: "离线演示模式 · 主编",
  });
}

/** 写入示例作品：卷 → 章 → 大纲/章纲 → 角色 → 设定 → 档案 → 示例对话。 */
export function seedDemo(): Novel {
  const novel = repo.createNovel(DEMO_NOVEL);
  const volumes = createVolumes(novel);
  const chapters = createChapters(novel, volumes);

  writePlans(novel, volumes, chapters);
  writeCharacters(novel);
  writeReferenceData(novel);
  writeArchives(novel, chapters);
  writeIntroChat(novel, chapters);

  return novel;
}

/** 开发脚本用：清掉示例作品再重新铺一份。 */
export function resetDemo(): { ok: true; novelId: string } {
  for (const novel of repo.listNovels()) {
    const looksLikeDemo = LEGACY_DEMO_AUTHORS.includes(novel.author) || LEGACY_DEMO_TITLES.includes(novel.title);
    if (looksLikeDemo) repo.deleteNovel(novel.id);
  }
  return { ok: true, novelId: seedDemo().id };
}

// 供脚本/调试使用
export const __internal = { get };
