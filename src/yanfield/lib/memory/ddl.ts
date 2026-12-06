/**
 * 记忆引擎 SQLite 连接初始化 PRAGMA 与派生库 DDL（严格对齐工程契约）。
 */

export const MEMORY_DB_PRAGMAS = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
`.trim();

export const MEMORY_SCHEMA_SQL = `
BEGIN TRANSACTION;

-- ============================================================================
-- 1. 元数据表：版本迁移与重建校验
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_meta (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO schema_meta (key, value) VALUES
    ('schema_version', '1'),
    ('fts_tokenizer', 'trigram'),
    ('static_zone_version', '1');

-- ============================================================================
-- 2. 章节主表与生命周期状态机（映射本地 chapters/*.md）
-- ============================================================================
CREATE TABLE IF NOT EXISTS chapters (
    id                  TEXT PRIMARY KEY,
    seq_order           INTEGER NOT NULL UNIQUE,
    volume_no           INTEGER NOT NULL DEFAULT 1,
    title               TEXT NOT NULL,
    file_path           TEXT NOT NULL UNIQUE,
    content_hash        TEXT NOT NULL,
    word_count          INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),

    in_story_time_start TEXT,
    in_story_time_end   TEXT,

    state               TEXT NOT NULL DEFAULT 'drafting'
                        CHECK (state IN ('drafting', 'dirty', 'extracting', 'pending_review', 'verified')),
    dirty_reason        TEXT,
    locked_by_job_id    TEXT,
    verified_at         TEXT,
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_chapters_state ON chapters(state);
CREATE INDEX IF NOT EXISTS idx_chapters_volume_seq ON chapters(volume_no, seq_order);

-- ============================================================================
-- 3. 实体表（L1 静态文档锚点 + L2 初始物理基准）
-- ============================================================================
CREATE TABLE IF NOT EXISTS entities (
    id              TEXT PRIMARY KEY,
    type            TEXT NOT NULL
                    CHECK (type IN ('character', 'location', 'item', 'faction', 'concept')),
    name            TEXT NOT NULL,
    aliases_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases_json)),
    l1_doc_path     TEXT,
    base_state_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(base_state_json)),
    is_archived     INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_entities_type_active ON entities(type, is_archived);
CREATE INDEX IF NOT EXISTS idx_entities_name ON entities(name);

-- ============================================================================
-- 4. 章节状态增量表（Event Sourcing 核心）
-- ============================================================================
CREATE TABLE IF NOT EXISTS chapter_diffs (
    id                  TEXT PRIMARY KEY,
    chapter_id          TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    seq_order           INTEGER NOT NULL,
    diff_version        INTEGER NOT NULL DEFAULT 1,
    source_content_hash TEXT NOT NULL,

    status              TEXT NOT NULL DEFAULT 'proposed'
                        CHECK (status IN ('proposed', 'verified', 'superseded', 'rejected')),

    time_cursor_delta   TEXT,
    entity_ops_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(entity_ops_json)),
    raw_llm_output_json TEXT CHECK (raw_llm_output_json IS NULL OR json_valid(raw_llm_output_json)),

    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    reviewed_at         TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_chapter_diffs_one_verified
    ON chapter_diffs(chapter_id) WHERE status = 'verified';

CREATE INDEX IF NOT EXISTS idx_chapter_diffs_replay
    ON chapter_diffs(status, seq_order);

CREATE TABLE IF NOT EXISTS diff_entity_refs (
    chapter_id   TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    entity_id    TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    seq_order    INTEGER NOT NULL,
    access_type  TEXT NOT NULL CHECK (access_type IN ('read', 'write', 'mentioned')),
    PRIMARY KEY (chapter_id, entity_id, access_type)
);

CREATE INDEX IF NOT EXISTS idx_diff_entity_refs_cascade
    ON diff_entity_refs(entity_id, seq_order);

-- ============================================================================
-- 5. 角色认知图谱（Epistemic Graph：客观真相与主观认知彻底隔离）
-- ============================================================================
CREATE TABLE IF NOT EXISTS facts (
    id                TEXT PRIMARY KEY,
    code              TEXT UNIQUE,
    summary           TEXT NOT NULL,
    is_secret         INTEGER NOT NULL DEFAULT 1 CHECK (is_secret IN (0, 1)),
    origin_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    origin_seq_order  INTEGER NOT NULL DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'obsolete')),
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_facts_active_secret ON facts(status, is_secret, origin_seq_order);

CREATE TABLE IF NOT EXISTS knowledge_edges (
    id               TEXT PRIMARY KEY,
    character_id     TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    fact_id          TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
    chapter_id       TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    seq_order        INTEGER NOT NULL,

    source_type      TEXT NOT NULL
                     CHECK (source_type IN ('initial', 'witnessed', 'heard', 'deduced', 'document')),
    confidence       TEXT NOT NULL DEFAULT 'certain'
                     CHECK (confidence IN ('certain', 'suspected', 'misinformed')),
    source_entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
    evidence_excerpt TEXT,

    status           TEXT NOT NULL DEFAULT 'proposed'
                     CHECK (status IN ('proposed', 'verified', 'retracted')),
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_knowledge_char_seq
    ON knowledge_edges(character_id, status, seq_order);
CREATE INDEX IF NOT EXISTS idx_knowledge_fact_seq
    ON knowledge_edges(fact_id, status, seq_order);
CREATE INDEX IF NOT EXISTS idx_knowledge_chapter
    ON knowledge_edges(chapter_id);

-- ============================================================================
-- 6. 伏笔追踪表（L4 Foreshadowing Tracker）
-- ============================================================================
CREATE TABLE IF NOT EXISTS hooks (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    description         TEXT NOT NULL,
    planted_chapter_id  TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    planted_seq_order   INTEGER NOT NULL,
    target_arc          TEXT,
    expected_payoff_seq INTEGER,

    state               TEXT NOT NULL DEFAULT 'open'
                        CHECK (state IN ('open', 'triggered', 'closed', 'abandoned')),
    closed_chapter_id   TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    closed_seq_order    INTEGER,
    priority            TEXT NOT NULL DEFAULT 'normal'
                        CHECK (priority IN ('low', 'normal', 'high')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_hooks_state_payoff ON hooks(state, expected_payoff_seq);

CREATE TABLE IF NOT EXISTS hook_entities (
    hook_id   TEXT NOT NULL REFERENCES hooks(id) ON DELETE CASCADE,
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    PRIMARY KEY (hook_id, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_hook_entities_entity ON hook_entities(entity_id);

-- ============================================================================
-- 7. 分级摘要表（L3 Hierarchical Summary）
-- ============================================================================
CREATE TABLE IF NOT EXISTS summaries (
    id             TEXT PRIMARY KEY,
    level          TEXT NOT NULL CHECK (level IN ('chapter', 'arc', 'volume')),
    start_seq      INTEGER NOT NULL,
    end_seq        INTEGER NOT NULL,
    chapter_id     TEXT REFERENCES chapters(id) ON DELETE CASCADE,
    content        TEXT NOT NULL,
    token_estimate INTEGER NOT NULL DEFAULT 0 CHECK (token_estimate >= 0),
    status         TEXT NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'verified', 'stale')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (start_seq <= end_seq),
    CHECK ((level = 'chapter' AND chapter_id IS NOT NULL AND start_seq = end_seq)
        OR (level IN ('arc', 'volume') AND chapter_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_summaries_level_range ON summaries(level, status, start_seq, end_seq);
CREATE UNIQUE INDEX IF NOT EXISTS idx_summaries_one_chapter
    ON summaries(chapter_id) WHERE level = 'chapter';

-- ============================================================================
-- 8. 正文缓存与 FTS5 全文检索索引（替代重型向量库）
-- ============================================================================
CREATE TABLE IF NOT EXISTS chapter_contents (
    doc_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter_id   TEXT NOT NULL UNIQUE REFERENCES chapters(id) ON DELETE CASCADE,
    seq_order    INTEGER NOT NULL,
    title        TEXT NOT NULL,
    body_text    TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    synced_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE VIRTUAL TABLE IF NOT EXISTS chapter_fts USING fts5(
    title,
    body_text,
    content='chapter_contents',
    content_rowid='doc_id',
    tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_chapter_contents_ai
AFTER INSERT ON chapter_contents BEGIN
    INSERT INTO chapter_fts(rowid, title, body_text)
    VALUES (new.doc_id, new.title, new.body_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_chapter_contents_ad
AFTER DELETE ON chapter_contents BEGIN
    INSERT INTO chapter_fts(chapter_fts, rowid, title, body_text)
    VALUES ('delete', old.doc_id, old.title, old.body_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_chapter_contents_au
AFTER UPDATE OF title, body_text ON chapter_contents BEGIN
    INSERT INTO chapter_fts(chapter_fts, rowid, title, body_text)
    VALUES ('delete', old.doc_id, old.title, old.body_text);
    INSERT INTO chapter_fts(rowid, title, body_text)
    VALUES (new.doc_id, new.title, new.body_text);
END;

-- ============================================================================
-- 9. 实体别名与中文泛称共现控噪检索表（P4-1 增量表）
-- ============================================================================
CREATE TABLE IF NOT EXISTS entity_aliases (
    id                   TEXT PRIMARY KEY,
    entity_type          TEXT NOT NULL
                         CHECK (entity_type IN ('character','location','item','faction','concept','setting')),
    entity_id            TEXT NOT NULL,
    alias_text           TEXT NOT NULL,
    char_len             INTEGER NOT NULL,
    is_primary           INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
    is_generic           INTEGER NOT NULL DEFAULT 0 CHECK (is_generic IN (0, 1)),
    is_stopword          INTEGER NOT NULL DEFAULT 0 CHECK (is_stopword IN (0, 1)),
    require_cooccurrence INTEGER NOT NULL DEFAULT 0 CHECK (require_cooccurrence IN (0, 1)),
    min_trigger_len      INTEGER NOT NULL DEFAULT 2 CHECK (min_trigger_len >= 1),
    weight               REAL    NOT NULL DEFAULT 1.0,
    created_at           TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (entity_type, alias_text),
    CHECK (char_len = length(alias_text)),
    CHECK (is_generic = 0 OR require_cooccurrence = 1)
);

CREATE INDEX IF NOT EXISTS idx_alias_lookup ON entity_aliases(alias_text);
CREATE INDEX IF NOT EXISTS idx_alias_short ON entity_aliases(char_len, alias_text)
    WHERE char_len <= 2 AND is_stopword = 0;

-- ============================================================================
-- 10. 抽取运行幂等与审阅耗时遥测表（P4-2 增量表，部分唯一索引确保失败不挡重试）
-- ============================================================================
CREATE TABLE IF NOT EXISTS extraction_runs (
    id                 TEXT PRIMARY KEY,
    chapter_id         TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    content_hash       TEXT NOT NULL,
    prompt_version     TEXT NOT NULL,
    model              TEXT NOT NULL,
    status             TEXT NOT NULL
                       CHECK (status IN ('running','succeeded','failed','superseded')),
    tokens_in          INTEGER,
    tokens_out         INTEGER,
    review_duration_ms INTEGER,
    error              TEXT,
    started_at         TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_extraction_runs_chapter
    ON extraction_runs(chapter_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_extraction_runs_idem
    ON extraction_runs(chapter_id, content_hash, prompt_version)
    WHERE status IN ('running','succeeded');

COMMIT;
`.trim();
