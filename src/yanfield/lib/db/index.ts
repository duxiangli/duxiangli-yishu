import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDbPath, hasCustomDbPath, setPluginDbPath } from "./path";
import { migrateLegacyProviderKeys, registerDefaultDbGetter } from "@/lib/secrets/provider-credentials";

/**
 * SQLite 访问层（使用 Node 内置 node:sqlite，零原生依赖）
 * - 数据库文件默认在系统用户数据目录（见 data-path.mjs），可用 YANFIELD_DB_PATH 覆盖
 * - 单例 + WAL + 外键约束 + user_version 版本化迁移
 */

// v2 的表定义。发布后，地点表的结构变更放在新的迁移里。
const LOCATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES locations(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  kind TEXT NOT NULL DEFAULT 'other',
  importance TEXT NOT NULL DEFAULT 'medium',
  summary TEXT NOT NULL DEFAULT '',
  sensory TEXT NOT NULL DEFAULT '',
  layout TEXT NOT NULL DEFAULT '',
  occupants TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  story_role TEXT NOT NULL DEFAULT '',
  current_state TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  ai_visible INTEGER NOT NULL DEFAULT 1,
  reveal_at_chapter INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_locations_novel ON locations(novel_id);
`;

const CHAPTER_VERSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS chapter_versions (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  chapter_title TEXT NOT NULL,
  content TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  locks TEXT,
  source TEXT NOT NULL CHECK (source IN ('manual', 'before_restore')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapter_versions_chapter ON chapter_versions(chapter_id, created_at DESC);
`;

const UNIVERSE_SCHEMA = `
CREATE TABLE IF NOT EXISTS universes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS universe_members (
  id TEXT PRIMARY KEY,
  universe_id TEXT NOT NULL REFERENCES universes(id) ON DELETE CASCADE,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (universe_id, novel_id)
);
CREATE INDEX IF NOT EXISTS idx_universe_members_novel ON universe_members(novel_id);
CREATE TABLE IF NOT EXISTS universe_entities (
  id TEXT PRIMARY KEY,
  universe_id TEXT NOT NULL REFERENCES universes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('character','location','world','item','event')),
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '{}',
  source_novel_id TEXT REFERENCES novels(id) ON DELETE SET NULL,
  source_entity_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_universe_entities_universe ON universe_entities(universe_id, kind, name);
CREATE TABLE IF NOT EXISTS map_locations (
  id TEXT PRIMARY KEY,
  novel_id TEXT REFERENCES novels(id) ON DELETE CASCADE,
  universe_id TEXT REFERENCES universes(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES map_locations(id) ON DELETE SET NULL,
  source_location_id TEXT REFERENCES locations(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((novel_id IS NOT NULL AND universe_id IS NULL) OR (novel_id IS NULL AND universe_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_map_locations_novel ON map_locations(novel_id);
CREATE INDEX IF NOT EXISTS idx_map_locations_universe ON map_locations(universe_id);
CREATE TABLE IF NOT EXISTS migration_events (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  from_location_id TEXT REFERENCES map_locations(id) ON DELETE SET NULL,
  to_location_id TEXT REFERENCES map_locations(id) ON DELETE SET NULL,
  story_time TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_migration_events_novel ON migration_events(novel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_migration_events_character ON migration_events(character_id, created_at);
CREATE TABLE IF NOT EXISTS story_items (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  source_world_id TEXT REFERENCES world_settings(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_story_items_novel ON story_items(novel_id, name);
CREATE TABLE IF NOT EXISTS item_ledger_entries (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES story_items(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  actor_character_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
  holder_character_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('acquired','transferred','lost','used','changed')),
  state TEXT NOT NULL DEFAULT '',
  story_time TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_ledger_novel ON item_ledger_entries(novel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_item_ledger_item ON item_ledger_entries(item_id, created_at);
CREATE TABLE IF NOT EXISTS moodboards (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moodboards_novel ON moodboards(novel_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS asset_files (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  relative_path TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asset_files_novel ON asset_files(novel_id, created_at DESC);
CREATE TABLE IF NOT EXISTS moodboard_cards (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  moodboard_id TEXT NOT NULL REFERENCES moodboards(id) ON DELETE CASCADE,
  asset_id TEXT REFERENCES asset_files(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 220,
  height INTEGER NOT NULL DEFAULT 180,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moodboard_cards_board ON moodboard_cards(moodboard_id);
CREATE TRIGGER IF NOT EXISTS universe_entity_source_novel_delete AFTER DELETE ON novels BEGIN
  UPDATE universe_entities SET source_novel_id = NULL, source_entity_id = NULL WHERE source_novel_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS universe_entity_source_character_delete AFTER DELETE ON characters BEGIN
  UPDATE universe_entities SET source_novel_id = NULL, source_entity_id = NULL WHERE kind = 'character' AND source_entity_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS universe_entity_source_location_delete AFTER DELETE ON locations BEGIN
  UPDATE universe_entities SET source_novel_id = NULL, source_entity_id = NULL WHERE kind = 'location' AND source_entity_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS universe_entity_source_world_delete AFTER DELETE ON world_settings BEGIN
  UPDATE universe_entities SET source_novel_id = NULL, source_entity_id = NULL WHERE kind = 'world' AND source_entity_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS universe_entity_source_item_delete AFTER DELETE ON story_items BEGIN
  UPDATE universe_entities SET source_novel_id = NULL, source_entity_id = NULL WHERE kind = 'item' AND source_entity_id = OLD.id;
END;
`;

const REVIEW_SCHEMA = `
CREATE TABLE IF NOT EXISTS audit_reports (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','complete','partial','aborted','error')),
  source TEXT NOT NULL CHECK (source IN ('rules','model','mixed')),
  summary TEXT NOT NULL DEFAULT '',
  findings TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  input_fingerprint TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_reports_novel ON audit_reports(novel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_reports_chapter ON audit_reports(chapter_id, created_at DESC);
CREATE TABLE IF NOT EXISTS provenance_manifests (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  version_id TEXT REFERENCES chapter_versions(id) ON DELETE SET NULL,
  sequence INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  previous_hash TEXT,
  manifest_hash TEXT NOT NULL,
  manifest TEXT NOT NULL,
  content_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (novel_id, chapter_id, sequence),
  UNIQUE (novel_id, chapter_id, manifest_hash)
);
CREATE INDEX IF NOT EXISTS idx_provenance_chapter ON provenance_manifests(novel_id, chapter_id, sequence);
CREATE TABLE IF NOT EXISTS reader_comments (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES reader_comments(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  external_id TEXT,
  content_hash TEXT NOT NULL DEFAULT '',
  anchor_state TEXT NOT NULL CHECK (anchor_state IN ('valid','stale')),
  status TEXT NOT NULL CHECK (status IN ('open','resolved')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (novel_id, external_id),
  CHECK (start_offset >= 0 AND end_offset > start_offset)
);
CREATE INDEX IF NOT EXISTS idx_reader_comments_chapter ON reader_comments(novel_id, chapter_id, created_at);
CREATE INDEX IF NOT EXISTS idx_reader_comments_parent ON reader_comments(parent_id);
`;

const WRITING_DAILY_SCHEMA = `
CREATE TABLE IF NOT EXISTS writing_daily (
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  words INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (novel_id, date)
);
CREATE INDEX IF NOT EXISTS idx_writing_daily_date ON writing_daily(date);
`;

const SANDBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS story_sandboxes (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','running','complete','failed','aborted')),
  error TEXT NOT NULL DEFAULT '',
  input_fingerprint TEXT NOT NULL DEFAULT '',
  context_snapshot TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_story_sandboxes_novel ON story_sandboxes(novel_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS sandbox_branches (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  sandbox_id TEXT NOT NULL REFERENCES story_sandboxes(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES sandbox_branches(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  premise TEXT NOT NULL DEFAULT '',
  consequences TEXT NOT NULL DEFAULT '[]',
  recommendation TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active','selected','discarded')),
  source TEXT NOT NULL CHECK (source IN ('roundtable','model','manual')),
  input_fingerprint TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sandbox_branches_sandbox ON sandbox_branches(sandbox_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sandbox_branches_parent ON sandbox_branches(parent_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sandbox_branches_selected ON sandbox_branches(sandbox_id) WHERE status = 'selected';
`;

const CHAPTER_LOCK_SCHEMA = `
CREATE TABLE IF NOT EXISTS chapter_locks (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  quote TEXT NOT NULL,
  quote_hash TEXT NOT NULL,
  prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '',
  ambiguous INTEGER NOT NULL DEFAULT 0,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  chapter_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stale')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (chapter_id, quote_hash),
  CHECK (start_offset >= 0 AND end_offset > start_offset)
);
CREATE INDEX IF NOT EXISTS idx_chapter_locks_chapter ON chapter_locks(novel_id, chapter_id, status);
`;

const MEME_SCHEMA = `
CREATE TABLE IF NOT EXISTS memes (
  id TEXT PRIMARY KEY,
  novel_id TEXT REFERENCES novels(id) ON DELETE CASCADE,
  phrase TEXT NOT NULL,
  normalized_phrase TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '通用',
  tags TEXT NOT NULL DEFAULT '[]',
  tone TEXT NOT NULL DEFAULT '',
  intensity TEXT NOT NULL DEFAULT 'medium' CHECK (intensity IN ('light','medium','heavy')),
  adaptation TEXT NOT NULL DEFAULT 'auto' CHECK (adaptation IN ('auto','direct','adapted')),
  cooldown_days INTEGER NOT NULL DEFAULT 14 CHECK (cooldown_days >= 0 AND cooldown_days <= 365),
  enabled INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT '',
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memes_scope_phrase
  ON memes(COALESCE(novel_id, ''), normalized_phrase) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_memes_scope_category ON memes(COALESCE(novel_id, ''), category, updated_at DESC);
CREATE TABLE IF NOT EXISTS meme_subscriptions (
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (novel_id, category)
);
CREATE INDEX IF NOT EXISTS idx_meme_subscriptions_novel ON meme_subscriptions(novel_id, enabled);
CREATE TABLE IF NOT EXISTS meme_usages (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  chapter_num INTEGER NOT NULL DEFAULT 0,
  meme_id TEXT NOT NULL REFERENCES memes(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('manual','ai')),
  mode TEXT NOT NULL CHECK (mode IN ('direct','adapted')),
  phrase_used TEXT NOT NULL DEFAULT '',
  run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  change_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meme_usages_novel ON meme_usages(novel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_meme_usages_meme ON meme_usages(meme_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_meme_usages_chapter ON meme_usages(chapter_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_meme_usages_once
  ON meme_usages(run_id, change_id, meme_id) WHERE run_id IS NOT NULL AND change_id IS NOT NULL;
`;


const SCHEMA = `
CREATE TABLE IF NOT EXISTS novels (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '玄幻',
  tags TEXT NOT NULL DEFAULT '[]',
  synopsis TEXT NOT NULL DEFAULT '',
  cover_key TEXT NOT NULL DEFAULT 'ink',
  status TEXT NOT NULL DEFAULT 'draft',
  word_goal INTEGER NOT NULL DEFAULT 1000000,
  target_chapters INTEGER NOT NULL DEFAULT 300,
  style_guide TEXT NOT NULL DEFAULT '',
  pov TEXT NOT NULL DEFAULT '',
  forbidden_words TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_novels_updated ON novels(updated_at DESC);

CREATE TABLE IF NOT EXISTS volumes (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_volumes_novel ON volumes(novel_id, order_index);

CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  order_index INTEGER NOT NULL DEFAULT 0,
  word_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapters_novel ON chapters(novel_id, order_index);
CREATE INDEX IF NOT EXISTS idx_chapters_volume ON chapters(volume_id, order_index);

${CHAPTER_VERSION_SCHEMA}

${CHAPTER_LOCK_SCHEMA}

CREATE TABLE IF NOT EXISTS novel_outlines (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL UNIQUE REFERENCES novels(id) ON DELETE CASCADE,
  premise TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT '',
  main_plot TEXT NOT NULL DEFAULT '',
  subplots TEXT NOT NULL DEFAULT '[]',
  character_arcs TEXT NOT NULL DEFAULT '[]',
  world_rules TEXT NOT NULL DEFAULT '[]',
  ending TEXT NOT NULL DEFAULT '',
  hooks TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS volume_outlines (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL UNIQUE REFERENCES volumes(id) ON DELETE CASCADE,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  summary TEXT NOT NULL DEFAULT '',
  arc_goal TEXT NOT NULL DEFAULT '',
  key_events TEXT NOT NULL DEFAULT '[]',
  foreshadow_plan TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chapter_blueprints (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL UNIQUE REFERENCES chapters(id) ON DELETE CASCADE,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  goal TEXT NOT NULL DEFAULT '',
  pov TEXT NOT NULL DEFAULT '',
  conflict TEXT NOT NULL DEFAULT '',
  emotional_arc TEXT NOT NULL DEFAULT '',
  scenes TEXT NOT NULL DEFAULT '[]',
  plot_points TEXT NOT NULL DEFAULT '[]',
  hooks TEXT NOT NULL DEFAULT '[]',
  suspense TEXT NOT NULL DEFAULT 'medium',
  twist TEXT NOT NULL DEFAULT 'medium',
  target_words INTEGER NOT NULL DEFAULT 2500,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT 'supporting',
  gender TEXT NOT NULL DEFAULT '',
  age TEXT NOT NULL DEFAULT '',
  identity TEXT NOT NULL DEFAULT '',
  appearance TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  goals TEXT NOT NULL DEFAULT '',
  secrets TEXT NOT NULL DEFAULT '',
  arc TEXT NOT NULL DEFAULT '',
  speech_style TEXT NOT NULL DEFAULT '',
  relations TEXT NOT NULL DEFAULT '[]',
  current_state TEXT NOT NULL DEFAULT '',
  ai_visible INTEGER NOT NULL DEFAULT 1,
  reveal_at_chapter INTEGER,
  tags TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_characters_novel ON characters(novel_id);

CREATE TABLE IF NOT EXISTS world_settings (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES world_settings(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'custom',
  importance TEXT NOT NULL DEFAULT 'medium',
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  ai_visible INTEGER NOT NULL DEFAULT 1,
  reveal_at_chapter INTEGER,
  order_index INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_world_novel ON world_settings(novel_id, order_index);

CREATE TABLE IF NOT EXISTS foreshadows (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  planted_chapter_id TEXT,
  payoff_chapter_id TEXT,
  status TEXT NOT NULL DEFAULT 'planted',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_foreshadows_novel ON foreshadows(novel_id, status);

${LOCATION_SCHEMA}

CREATE TABLE IF NOT EXISTS story_archives (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  chapter_summary TEXT NOT NULL DEFAULT '',
  character_states TEXT NOT NULL DEFAULT '[]',
  setting_states TEXT NOT NULL DEFAULT '[]',
  ledger TEXT NOT NULL DEFAULT '[]',
  timeline TEXT NOT NULL DEFAULT '[]',
  foreshadows TEXT NOT NULL DEFAULT '[]',
  conflicts TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'fresh',
  source_word_count INTEGER NOT NULL DEFAULT 0,
  generated_by TEXT NOT NULL DEFAULT 'ai',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archives_novel ON story_archives(novel_id, order_index);
CREATE INDEX IF NOT EXISTS idx_archives_chapter ON story_archives(chapter_id);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '新对话',
  agent_id TEXT NOT NULL DEFAULT 'supervisor',
  mode TEXT NOT NULL DEFAULT 'chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_novel ON chat_sessions(novel_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  actions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'complete',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  usage TEXT,
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON chat_messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  models TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_presets (
  id TEXT PRIMARY KEY,
  novel_id TEXT REFERENCES novels(id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  name TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  user_template TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.8,
  model_role TEXT NOT NULL DEFAULT 'chat',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompts_feature ON prompt_presets(feature, enabled);

CREATE TABLE IF NOT EXISTS ai_logs (
  id TEXT PRIMARY KEY,
  novel_id TEXT,
  chapter_id TEXT,
  feature TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  error TEXT NOT NULL DEFAULT '',
  prompt_preview TEXT NOT NULL DEFAULT '',
  response_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON ai_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_novel ON ai_logs(novel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS word_snapshots (
  date TEXT PRIMARY KEY,
  words INTEGER NOT NULL DEFAULT 0,
  ai_tokens INTEGER NOT NULL DEFAULT 0
);
${WRITING_DAILY_SCHEMA}
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_novel ON agent_runs(novel_id, created_at DESC);
${MEME_SCHEMA}
`;

export type DB = DatabaseSync;

const WORKSPACE_REVISION_KEY = "workspace.revision";

let dbInstance: DB | null = null;

function columnsOf(db: DB, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
}

/**
 * 按 PRAGMA user_version 顺序执行的迁移；MIGRATIONS[i] 把库从版本 i 升到 i + 1。
 * 以后改表结构只追加新迁移，不要修改已发布的迁移。
 * 整次升级使用一个事务，迁移函数只负责修改表和数据。
 */
const MIGRATIONS: ((db: DB) => void)[] = [
  // v1：基线。补齐版本化之前开发期数据库缺少的列。
  (db) => {
    const logColumns = columnsOf(db, "ai_logs");
    for (const column of ["cached_input_tokens", "cache_reported_input_tokens"]) {
      if (!logColumns.has(column)) db.exec(`ALTER TABLE ai_logs ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    }
    if (!columnsOf(db, "world_settings").has("importance")) {
      db.exec("ALTER TABLE world_settings ADD COLUMN importance TEXT NOT NULL DEFAULT 'medium'");
    }
  },
  // v2：地点卡。场景发生的地方，和世界观里的规则、势力分开存。
  (db) => {
    db.exec(LOCATION_SCHEMA);
  },
  // v3：世界观不再有「地点」分类。原来的地点设定并进地点卡，避免和地点两套并存。
  (db) => {
    const rows = db.prepare("SELECT * FROM world_settings WHERE category = 'geography'").all() as {
      id: string; novel_id: string; parent_id: string | null; title: string; importance: string | null;
      summary: string | null; content: string | null; tags: string | null; ai_visible: number | null;
      reveal_at_chapter: number | null; pinned: number | null; created_at: string; updated_at: string;
    }[];
    const novelById = new Map(rows.map((row) => [row.id, row.novel_id]));
    // 旧地点没有类型字段，按名字推断类型，原有层级在第二轮恢复。
    const kindOfName = (title: string): string => {
      if (/[国朝邦]$/.test(title)) return "country";
      if (/[州郡府省县地区]$/.test(title)) return "region";
      if (/[镇乡]$/.test(title)) return "town";
      if (/[村]$/.test(title)) return "village";
      if (/[渡口关驿]$/.test(title)) return "route";
      if (/[宫殿楼阁塔寺]$/.test(title)) return "building";
      if (/[城]$/.test(title)) return "city";
      return "region";
    };
    const insert = db.prepare(
      `INSERT INTO locations (id,novel_id,name,kind,importance,summary,sensory,tags,ai_visible,reveal_at_chapter,pinned,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const row of rows) {
      const importance = row.importance === "high" || row.importance === "low" ? row.importance : "medium";
      insert.run(
        row.id, row.novel_id, row.title, kindOfName(row.title), importance,
        row.summary ?? "", row.content ?? "", row.tags ?? "[]",
        row.ai_visible ?? 1, row.reveal_at_chapter, row.pinned ?? 0, row.created_at, row.updated_at,
      );
    }
    // 目标行全部写入后再补父级，外键校验就不依赖旧行的读取顺序。
    const setParent = db.prepare("UPDATE locations SET parent_id = ? WHERE id = ?");
    for (const row of rows) {
      if (row.parent_id && novelById.get(row.parent_id) === row.novel_id) {
        setParent.run(row.parent_id, row.id);
      }
    }
    db.exec("UPDATE world_settings SET parent_id = NULL WHERE parent_id IN (SELECT id FROM world_settings WHERE category = 'geography')");
    db.exec("DELETE FROM world_settings WHERE category = 'geography'");
  },
  // v4：地点改成层级。旧的 settlement 现在拆成 city / town / village，统一并入 town，作者再按需改。
  (db) => {
    db.exec("UPDATE locations SET kind = 'town' WHERE kind = 'settlement'");
  },
  // v5：章纲加节奏标记（悬念 / 转折强度）。旧章纲一律按「中」起步，作者逐章改。
  (db) => {
    const blueprintColumns = columnsOf(db, "chapter_blueprints");
    if (!blueprintColumns.has("suspense")) {
      db.exec("ALTER TABLE chapter_blueprints ADD COLUMN suspense TEXT NOT NULL DEFAULT 'medium'");
    }
    if (!blueprintColumns.has("twist")) {
      db.exec("ALTER TABLE chapter_blueprints ADD COLUMN twist TEXT NOT NULL DEFAULT 'medium'");
    }
  },
  // v6：写作台资料列表的顺序独立于卡片内容和父级。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS codex_order (
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      group_key TEXT NOT NULL,
      ids TEXT NOT NULL,
      PRIMARY KEY (novel_id, group_key)
    )`);
  },
  // v7：章节正文版本历史。
  (db) => {
    db.exec(CHAPTER_VERSION_SCHEMA);
  },
  // v8：FTS5 全文索引（trigram 适合中文子串；短查询仍走 LIKE）。
  (db) => {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS yanfield_fts USING fts5(
      novel_id UNINDEXED,
      type UNINDEXED,
      entity_id UNINDEXED,
      title,
      content,
      tokenize='trigram'
    )`);
    const specs = [
      ["novels", "novel", "NEW.id", "NEW.id", "NEW.title", "COALESCE(NEW.synopsis,'')"],
      ["chapters", "chapter", "NEW.novel_id", "NEW.id", "NEW.title", "NEW.content"],
      ["characters", "character", "NEW.novel_id", "NEW.id", "NEW.name", "COALESCE(NEW.aliases,'') || ' ' || COALESCE(NEW.identity,'') || ' ' || COALESCE(NEW.personality,'') || ' ' || COALESCE(NEW.current_state,'')"],
      ["world_settings", "world", "NEW.novel_id", "NEW.id", "NEW.title", "COALESCE(NEW.summary,'') || ' ' || COALESCE(NEW.content,'') || ' ' || COALESCE(NEW.tags,'')"],
      ["locations", "location", "NEW.novel_id", "NEW.id", "NEW.name", "COALESCE(NEW.aliases,'') || ' ' || COALESCE(NEW.summary,'') || ' ' || COALESCE(NEW.sensory,'') || ' ' || COALESCE(NEW.layout,'') || ' ' || COALESCE(NEW.occupants,'') || ' ' || COALESCE(NEW.rules,'') || ' ' || COALESCE(NEW.story_role,'') || ' ' || COALESCE(NEW.current_state,'')"],
      ["foreshadows", "foreshadow", "NEW.novel_id", "NEW.id", "NEW.title", "COALESCE(NEW.description,'') || ' ' || COALESCE(NEW.notes,'')"],
      ["story_archives", "archive", "NEW.novel_id", "NEW.id", "NEW.chapter_title", "COALESCE(NEW.chapter_summary,'')"],
    ];
    for (const [table, type, novelId, id, title, content] of specs) {
      const values = `${novelId},'${type}',${id},${title},${content}`;
      db.exec(`CREATE TRIGGER IF NOT EXISTS yf_fts_${table}_ai AFTER INSERT ON ${table} BEGIN
        INSERT INTO yanfield_fts(novel_id,type,entity_id,title,content) VALUES (${values});
      END`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS yf_fts_${table}_au AFTER UPDATE ON ${table} BEGIN
        DELETE FROM yanfield_fts WHERE type='${type}' AND entity_id=OLD.id;
        INSERT INTO yanfield_fts(novel_id,type,entity_id,title,content) VALUES (${values});
      END`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS yf_fts_${table}_ad AFTER DELETE ON ${table} BEGIN
        DELETE FROM yanfield_fts WHERE type='${type}' AND entity_id=OLD.id;
      END`);
    }
    db.exec("DELETE FROM yanfield_fts");
    for (const [table, type, novelId, id, title, content] of specs) {
      const values = `${novelId},'${type}',${id},${title},${content}`.replaceAll("NEW.", "");
      db.exec(`INSERT INTO yanfield_fts(novel_id,type,entity_id,title,content) SELECT ${values} FROM ${table}`);
    }
  },
  // v9：本地 RAG 的章节分块与向量（向量用 TEXT JSON，保持备份格式兼容）。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS rag_chunks (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(novel_id, chapter_id, chunk_index)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rag_chunks_novel ON rag_chunks(novel_id, chapter_id, chunk_index)`);
    db.exec(`CREATE TABLE IF NOT EXISTS rag_vectors (
      chunk_id TEXT PRIMARY KEY REFERENCES rag_chunks(id) ON DELETE CASCADE,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL,
      model TEXT NOT NULL,
      dimension INTEGER NOT NULL,
      vector TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rag_vectors_novel ON rag_vectors(novel_id, provider_id, model)`);
  },
  // v10：闪念收件箱与口述灵感。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS spark_notes (
      id TEXT PRIMARY KEY,
      novel_id TEXT REFERENCES novels(id) ON DELETE CASCADE,
      chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'inbox',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_spark_notes_novel ON spark_notes(novel_id, status, updated_at DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_spark_notes_chapter ON spark_notes(chapter_id, updated_at DESC)`);
  },
  // v11：系列宇宙、地图迁徙、道具账本、情绪板与私有图片资产。
  (db) => {
    db.exec(UNIVERSE_SCHEMA);
  },
  // v12：吃书体检、原创存证与试读批注。
  (db) => {
    db.exec(REVIEW_SCHEMA);
  },
  // v13：编剧圆桌与剧情沙盘分支。
  (db) => {
    db.exec(SANDBOX_SCHEMA);
  },
  // v14：按作品记录每日正文净变化，用于趋势、连续创作日与目标预测。
  (db) => {
    db.exec(WRITING_DAILY_SCHEMA);
  },
  // v15：章节级不可变金句。
  (db) => {
    db.exec(CHAPTER_LOCK_SCHEMA);
  },
  // v16：记录锁金句创建时是否在同章重复，用于按上下文定位具体实例。
  (db) => {
    if (!columnsOf(db, "chapter_locks").has("ambiguous")) {
      db.exec("ALTER TABLE chapter_locks ADD COLUMN ambiguous INTEGER NOT NULL DEFAULT 0");
    }
  },
  // v17：章节快照保存当时的锁金句，回滚时一并恢复。
  (db) => {
    if (!columnsOf(db, "chapter_versions").has("locks")) {
      db.exec("ALTER TABLE chapter_versions ADD COLUMN locks TEXT");
    }
  },
  // v18：热梗库、单书分类订阅与使用记录。全部 IF NOT EXISTS，兼容备份 scratch 库重跑。
  (db) => {
    db.exec(MEME_SCHEMA);
  },
  // v19：梗库四维分级、土著梗发酵追踪与三道防雷自检字段；出场轨迹复用 meme_usages 增量扩展（不新建平行表）。
  (db) => {
    const memeColumns = columnsOf(db, "memes");
    const addMeme = (name: string, ddl: string) => {
      if (!memeColumns.has(name)) db.exec(`ALTER TABLE memes ADD COLUMN ${name} ${ddl}`);
    };
    // 存的是四维坐标的来源类型 MemeTaxonomySource（argot/meme/allusion/trend_core），
    // 与 live-sync 同步源类型 MemeSourceKind（builtin/rss/custom_json，仅存在于 settings JSON 的 kind 字段）无关。
    addMeme("source_kind", "TEXT NOT NULL DEFAULT 'meme'");
    // 生命力与传播门槛保持可空：NULL = 未分级，避免旧数据全库误报 T3/T4 出戏红点
    addMeme("vitality_tier", "TEXT");
    addMeme("trigger_mechanisms", "TEXT NOT NULL DEFAULT '[]'");
    addMeme("carrier_form", "TEXT NOT NULL DEFAULT 'construction'");
    addMeme("audience_layer", "TEXT");
    addMeme("origin_engine", "TEXT");
    addMeme("allowed_factions", "TEXT NOT NULL DEFAULT '[]'");
    addMeme("forbidden_factions", "TEXT NOT NULL DEFAULT '[]'");
    addMeme("propagation_path", "TEXT NOT NULL DEFAULT ''");
    // NULL = 入库待埋；严禁默认 seeded，只有作者标记或记录首次正文埋设后才进入发酵流转
    addMeme("fermentation_stage", "TEXT");
    addMeme("literal_transparency", "TEXT NOT NULL DEFAULT 'medium'");
    addMeme("shell_swap_ready", "INTEGER NOT NULL DEFAULT 0");
    const usageColumns = columnsOf(db, "meme_usages");
    const addUsage = (name: string, ddl: string) => {
      if (!usageColumns.has(name)) db.exec(`ALTER TABLE meme_usages ADD COLUMN ${name} ${ddl}`);
    };
    // 出场轨迹扩展列全部可空，旧记录原样兼容
    addUsage("fermentation_stage", "TEXT");
    addUsage("scene_summary", "TEXT");
    addUsage("characters", "TEXT");
    addUsage("anchor_detail", "TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_memes_scope_stage ON memes(COALESCE(novel_id, ''), fermentation_stage)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_memes_scope_tier ON memes(COALESCE(novel_id, ''), vitality_tier)");
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function readUserVersion(db: DB): number {
  return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
}

/** Scratch database for validating backup rows against the actual schema. */
export function openBackupDatabase(): DB {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  applySchemaMigrations(db, 0);
  return db;
}

export function applySchemaMigrations(db: DB, from: number): void {
  for (let step = from; step < SCHEMA_VERSION; step += 1) MIGRATIONS[step](db);
}

const KEEP_MIGRATION_BACKUPS = 3;
const NEWER_DATABASE_ERROR = "数据库由更新版本的易书创建，请升级易书后再打开";

/** VACUUM INTO includes committed changes in the WAL. */
function backupBeforeMigrate(db: DB, dbPath: string, from: number): void {
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath, path.extname(dbPath));
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const target = path.join(dir, `${base}.backup-v${from}-${stamp}-${randomUUID()}.db`);
  try {
    db.prepare("VACUUM INTO ?").run(target);
    if (process.platform !== "win32") fs.chmodSync(target, 0o600);
  } catch {
    throw new Error("无法创建升级前的数据库备份，升级已停止。请检查磁盘空间和数据库目录的写入权限后重试");
  }
}

function pruneMigrationBackups(dbPath: string): void {
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath, path.extname(dbPath));
  try {
    const prefix = `${base}.backup-v`;
    const stale = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && /^\d+-\d{8}(?:-\d{6}|T\d{9}Z-[a-f0-9-]{36})\.db$/.test(name.slice(prefix.length)))
      .map((name) => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
      .slice(KEEP_MIGRATION_BACKUPS);
    for (const file of stale) fs.unlinkSync(path.join(dir, file.name));
  } catch {
    /* 清理旧备份失败无所谓，下次迁移再清 */
  }
}

function migrate(db: DB, dbPath: string): void {
  const current = readUserVersion(db);
  if (current > SCHEMA_VERSION) {
    throw new Error(NEWER_DATABASE_ERROR);
  }
  db.exec("PRAGMA foreign_keys = ON");
  const fresh = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
  if (!fresh) {
    // Move legacy plaintext keys into the vault before any snapshot can copy them.
    migrateLegacyProviderKeys(db);
  }
  if (current === SCHEMA_VERSION) return;

  if (!fresh) backupBeforeMigrate(db, dbPath, current);

  db.exec("PRAGMA journal_mode = WAL");
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have completed the upgrade while this process was taking a backup.
    const version = readUserVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new Error(NEWER_DATABASE_ERROR);
    }
    if (version < SCHEMA_VERSION) {
      db.exec(SCHEMA);
      applySchemaMigrations(db, version);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (!fresh) pruneMigrationBackups(dbPath);
}

export { getDbPath, hasCustomDbPath, setPluginDbPath } from "./path";

function restrictDatabasePermissions(dbPath: string): void {
  if (process.platform === "win32") return;
  try { fs.chmodSync(path.dirname(dbPath), 0o700) } catch { /* best effort */ }
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try { fs.chmodSync(file, 0o600) } catch { /* file may not exist yet */ }
  }
}

let txDepth = 0;

export function closeDatabase(): void {
  txDepth = 0;
  if (!dbInstance) return;
  dbInstance.close();
  dbInstance = null;
}

/** Persistent cache-busting token for workspace-wide replacements such as restore/rollback. */
export function getWorkspaceRevision(): string {
  const row = get<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", [WORKSPACE_REVISION_KEY]);
  if (row) {
    try {
      const value: unknown = JSON.parse(row.value);
      if (typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value)) return value;
    } catch {
      /* Replace a malformed value below. */
    }
  }
  return writeWorkspaceRevision(randomUUID());
}

/** Generate a fresh token even when the restored database contains an older revision. */
export function bumpWorkspaceRevision(): string {
  return writeWorkspaceRevision(randomUUID());
}

function writeWorkspaceRevision(revision: string): string {
  run(
    "INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
    [WORKSPACE_REVISION_KEY, JSON.stringify(revision), nowIso()],
  );
  return revision;
}

export function getDb(): DB {
  if (dbInstance) return dbInstance;
  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    migrate(db, dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
  } catch (err) {
    db.close();
    throw err;
  }
  restrictDatabasePermissions(dbPath);
  dbInstance = db;
  return db;
}

registerDefaultDbGetter(getDb);

/* ---------------- 查询辅助 ---------------- */

export type Row = Record<string, unknown>;

export function all<T = Row>(sql: string, params: unknown[] = []): T[] {
  const stmt = getDb().prepare(sql);
  return stmt.all(...(params as never[])) as T[];
}

export function get<T = Row>(sql: string, params: unknown[] = []): T | undefined {
  const stmt = getDb().prepare(sql);
  return stmt.get(...(params as never[])) as T | undefined;
}

export function run(sql: string, params: unknown[] = []) {
  const stmt = getDb().prepare(sql);
  return stmt.run(...(params as never[]));
}

export function exec(sql: string) {
  getDb().exec(sql);
}

/** 可重入事务包装：顶层使用 BEGIN IMMEDIATE，嵌套层使用 SAVEPOINT */
export function tx<T>(fn: () => T): T {
  const db = getDb();
  if (txDepth === 0) {
    db.exec("BEGIN IMMEDIATE");
    txDepth = 1;
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
      throw err;
    } finally {
      txDepth = 0;
    }
  }
  const sp = `yf_sp_${txDepth}`;
  db.exec(`SAVEPOINT ${sp}`);
  txDepth += 1;
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
    } catch { /* savepoint cleanup */ }
    throw err;
  } finally {
    txDepth -= 1;
  }
}

/* ---------------- 序列化辅助 ---------------- */

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function boolOf(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

export function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
