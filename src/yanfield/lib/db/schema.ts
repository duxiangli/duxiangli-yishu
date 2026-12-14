/**
 * v19 建表清单（声明式）。
 *
 * 按领域分组，每组一个 DDL 字符串；`BASE_SCHEMA` 决定首次建库的执行顺序，
 * 迁移步骤按需引用单个分组（例如 v2 只补地点卡、v11 只补宇宙层）。
 *
 * 合同：**表名 / 列名 / 约束 / 索引名一律与 v19 保持一致**，否则既有
 * `yanfield.db` 与 `.yanfield` 备份无法无缝打开。此文件只描述结构，不含逻辑。
 */
import type { DB } from "./connection";

/* ------------------------------ 书稿主干 ------------------------------ */

export const CORE_SCHEMA = `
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
`;

/* ------------------------------ 章纲 / 大纲 ------------------------------ */

export const OUTLINE_SCHEMA = `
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
`;

/* ------------------------------ 设定库 ------------------------------ */

export const CHARACTER_SCHEMA = `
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
`;

export const WORLD_SCHEMA = `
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
`;

export const FORESHADOW_SCHEMA = `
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
`;

/** v2 引入的地点卡；发布后结构变更只能追加新迁移。 */
export const LOCATION_SCHEMA = `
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

/* ------------------------------ 版本 / 金句 ------------------------------ */

export const CHAPTER_VERSION_SCHEMA = `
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

export const CHAPTER_LOCK_SCHEMA = `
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

/* ------------------------------ 故事档案 ------------------------------ */

export const ARCHIVE_SCHEMA = `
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
`;

/* ------------------------------ 对话 ------------------------------ */

export const CHAT_SCHEMA = `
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
`;

/* ------------------------------ AI 账本与设置 ------------------------------ */

export const PROVIDER_SCHEMA = `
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
`;

export const PROMPT_SCHEMA = `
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
`;

export const AI_LOG_SCHEMA = `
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
`;

export const SETTINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export const WORD_SNAPSHOT_SCHEMA = `
CREATE TABLE IF NOT EXISTS word_snapshots (
  date TEXT PRIMARY KEY,
  words INTEGER NOT NULL DEFAULT 0,
  ai_tokens INTEGER NOT NULL DEFAULT 0
);
`;

/** v14：按作品记录每日正文净变化。 */
export const WRITING_DAILY_SCHEMA = `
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

export const AGENT_RUN_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_novel ON agent_runs(novel_id, created_at DESC);
`;

/* ------------------------------ 系列宇宙 / 地图 / 道具 / 资产 ------------------------------ */

export const UNIVERSE_SCHEMA = `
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

/* ------------------------------ 体检 / 存证 / 批注 ------------------------------ */

export const REVIEW_SCHEMA = `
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

/* ------------------------------ 编剧圆桌 / 沙盘 ------------------------------ */

export const SANDBOX_SCHEMA = `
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

/* ------------------------------ 梗库 ------------------------------ */

export const MEME_SCHEMA = `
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

/* ------------------------------ 后期版本引入的独立小表 ------------------------------ */

/** v6：写作台资料列表顺序。 */
export const CODEX_ORDER_SCHEMA = `
CREATE TABLE IF NOT EXISTS codex_order (
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  group_key TEXT NOT NULL,
  ids TEXT NOT NULL,
  PRIMARY KEY (novel_id, group_key)
);
`;

/** v9：本地 RAG 分块与向量（向量以 TEXT JSON 存放，保持备份格式兼容）。 */
export const RAG_SCHEMA = `
CREATE TABLE IF NOT EXISTS rag_chunks (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(novel_id, chapter_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_rag_chunks_novel ON rag_chunks(novel_id, chapter_id, chunk_index);
CREATE TABLE IF NOT EXISTS rag_vectors (
  chunk_id TEXT PRIMARY KEY REFERENCES rag_chunks(id) ON DELETE CASCADE,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dimension INTEGER NOT NULL,
  vector TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rag_vectors_novel ON rag_vectors(novel_id, provider_id, model);
`;

/** v10：闪念收件箱。 */
export const SPARK_SCHEMA = `
CREATE TABLE IF NOT EXISTS spark_notes (
  id TEXT PRIMARY KEY,
  novel_id TEXT REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'inbox',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spark_notes_novel ON spark_notes(novel_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_spark_notes_chapter ON spark_notes(chapter_id, updated_at DESC);
`;

/* ------------------------------ 全文索引 ------------------------------ */

export const FTS_TABLE_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS yanfield_fts USING fts5(
  novel_id UNINDEXED,
  type UNINDEXED,
  entity_id UNINDEXED,
  title,
  content,
  tokenize='trigram'
);
`;

/**
 * 参与全文索引的表：`[表名, 类型标签, novel_id 表达式, id 表达式, 标题表达式, 正文表达式]`。
 * 触发器由这些表达式生成，新增索引表只加一行。
 */
export const FTS_SOURCES = [
  ["novels", "novel", "NEW.id", "NEW.id", "NEW.title", "COALESCE(NEW.synopsis,'')"],
  ["chapters", "chapter", "NEW.novel_id", "NEW.id", "NEW.title", "NEW.content"],
  [
    "characters",
    "character",
    "NEW.novel_id",
    "NEW.id",
    "NEW.name",
    "COALESCE(NEW.aliases,'') || ' ' || COALESCE(NEW.identity,'') || ' ' || COALESCE(NEW.personality,'') || ' ' || COALESCE(NEW.current_state,'')",
  ],
  [
    "world_settings",
    "world",
    "NEW.novel_id",
    "NEW.id",
    "NEW.title",
    "COALESCE(NEW.summary,'') || ' ' || COALESCE(NEW.content,'') || ' ' || COALESCE(NEW.tags,'')",
  ],
  [
    "locations",
    "location",
    "NEW.novel_id",
    "NEW.id",
    "NEW.name",
    "COALESCE(NEW.aliases,'') || ' ' || COALESCE(NEW.summary,'') || ' ' || COALESCE(NEW.sensory,'') || ' ' || COALESCE(NEW.layout,'') || ' ' || COALESCE(NEW.occupants,'') || ' ' || COALESCE(NEW.rules,'') || ' ' || COALESCE(NEW.story_role,'') || ' ' || COALESCE(NEW.current_state,'')",
  ],
  ["foreshadows", "foreshadow", "NEW.novel_id", "NEW.id", "NEW.title", "COALESCE(NEW.description,'') || ' ' || COALESCE(NEW.notes,'')"],
  ["story_archives", "archive", "NEW.novel_id", "NEW.id", "NEW.chapter_title", "COALESCE(NEW.chapter_summary,'')"],
] as const;

/** 建全文表 + 每张源表三条同步触发器（增 / 改 / 删）。 */
export function createFullTextIndex(db: DB): void {
  db.exec(FTS_TABLE_SCHEMA);
  for (const [table, type, novelId, id, title, content] of FTS_SOURCES) {
    const row = `${novelId},'${type}',${id},${title},${content}`;
    db.exec(`CREATE TRIGGER IF NOT EXISTS yf_fts_${table}_ai AFTER INSERT ON ${table} BEGIN
        INSERT INTO yanfield_fts(novel_id,type,entity_id,title,content) VALUES (${row});
      END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS yf_fts_${table}_au AFTER UPDATE ON ${table} BEGIN
        DELETE FROM yanfield_fts WHERE type='${type}' AND entity_id=OLD.id;
        INSERT INTO yanfield_fts(novel_id,type,entity_id,title,content) VALUES (${row});
      END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS yf_fts_${table}_ad AFTER DELETE ON ${table} BEGIN
        DELETE FROM yanfield_fts WHERE type='${type}' AND entity_id=OLD.id;
      END`);
  }
}

/** 重建索引：清空后按源表回填（升级与修复都走这一条）。 */
export function backfillFullTextIndex(db: DB): void {
  db.exec("DELETE FROM yanfield_fts");
  for (const [table, type, novelId, id, title, content] of FTS_SOURCES) {
    const literals = `${novelId},'${type}',${id},${title},${content}`.replaceAll("NEW.", "");
    db.exec(`INSERT INTO yanfield_fts(novel_id,type,entity_id,title,content) SELECT ${literals} FROM ${table}`);
  }
}

/* ------------------------------ 首次建库顺序 ------------------------------ */

/**
 * 首次建库的执行顺序与 v19 结构等价：主干先落到引用方，再补后期版本引入的分组。
 * 迁移只负责把旧库补齐到同一结果，故这里按依赖从底向上排列。
 */
export const BASE_SCHEMA = [
  CORE_SCHEMA,
  CHAPTER_VERSION_SCHEMA,
  CHAPTER_LOCK_SCHEMA,
  OUTLINE_SCHEMA,
  CHARACTER_SCHEMA,
  WORLD_SCHEMA,
  FORESHADOW_SCHEMA,
  LOCATION_SCHEMA,
  ARCHIVE_SCHEMA,
  CHAT_SCHEMA,
  PROVIDER_SCHEMA,
  PROMPT_SCHEMA,
  AI_LOG_SCHEMA,
  SETTINGS_SCHEMA,
  WORD_SNAPSHOT_SCHEMA,
  WRITING_DAILY_SCHEMA,
  AGENT_RUN_SCHEMA,
  MEME_SCHEMA,
] as const;

/** 建主干表（不含只由迁移引入的分组）。 */
export function createBaseSchema(db: DB): void {
  for (const ddl of BASE_SCHEMA) db.exec(ddl);
}
