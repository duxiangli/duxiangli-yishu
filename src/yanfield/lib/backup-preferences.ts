import type { BackupPreferences } from "./backup-format";

/**
 * 编辑器偏好的备份口径：只搬运「可安全跨设备还原」的白名单键，
 * 其余 localStorage 内容（会话、草稿、缓存）一律不进备份。
 *
 * 设计：每个键配一个取值器（accept），它同时负责形态校验与「原样保留」——
 * 通过校验就回写调用方给的原始字符串，绝不重新序列化，
 * 这样旧版本写下的 JSON 写法差异不会被静默改写。
 */

const EDITOR_PREFIX = "yanfield:editor:";
const THEME_KEY = "yanfield:theme";
const FONT_KEY = "yanfield:ui-font";
const SIZE_KEY = "yanfield:float-window:size";

/** 单个偏好值的长度上限：超过即视为损坏数据，不进入备份。 */
const MAX_VALUE_LENGTH = 256_000;

const THEMES = ["light", "dark", "system"] as const;
const FONTS = ["standard", "large", "xlarge"] as const;
const TABS = ["toc", "outline", "archives", "codex"] as const;
const EDITOR_FLAGS = ["left-open", "right-open", "immersive", "typewriter", "focus-paragraph"] as const;
const BOOK_KEYS = ["tab", "chapter", "collapsed", "toc-desc", "outline-desc"] as const;

type Raw = Record<string, unknown>;
type Accept = (raw: unknown) => string | undefined;

interface Field {
  readonly key: string;
  readonly accept: Accept;
}

function isRecord(value: unknown): value is Raw {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** JSON 形态的字段：解析成功且通过断言才保留原始字符串。 */
function jsonField(key: string, holds: (value: unknown) => boolean): Field {
  return {
    key,
    accept(raw) {
      if (typeof raw !== "string" || raw.length > MAX_VALUE_LENGTH) return undefined;
      try {
        return holds(JSON.parse(raw)) ? raw : undefined;
      } catch {
        // 旧版本或浏览器存储损坏：静默跳过，不影响其余偏好。
        return undefined;
      }
    },
  };
}

/** 裸字符串字段（主题、字号是直接存值，不是 JSON）。 */
function rawField(key: string, allowed: readonly string[]): Field {
  return {
    key,
    accept(raw) {
      return typeof raw === "string" && allowed.includes(raw) ? raw : undefined;
    },
  };
}

const GLOBAL_FIELDS: Field[] = [
  rawField(THEME_KEY, THEMES),
  rawField(FONT_KEY, FONTS),
  jsonField(SIZE_KEY, (value) => {
    if (!isRecord(value)) return false;
    const { width, height } = value;
    return (
      typeof width === "number" &&
      Number.isFinite(width) &&
      width > 0 &&
      typeof height === "number" &&
      Number.isFinite(height) &&
      height > 0
    );
  }),
  ...EDITOR_FLAGS.map((flag) => jsonField(`${EDITOR_PREFIX}${flag}`, (value) => typeof value === "boolean")),
];

const GLOBAL_KEYS = GLOBAL_FIELDS.map((field) => field.key);

const BOOK_FIELDS: Field[] = BOOK_KEYS.map((key) => {
  if (key === "tab") return jsonField(key, (value) => typeof value === "string" && (TABS as readonly string[]).includes(value));
  if (key === "chapter") return jsonField(key, (value) => value === null || typeof value === "string");
  if (key === "collapsed") {
    return jsonField(key, (value) => isRecord(value) && Object.values(value).every((item) => typeof item === "boolean"));
  }
  return jsonField(key, (value) => typeof value === "boolean");
});

function pick(source: Raw, fields: readonly Field[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const field of fields) {
    const value = field.accept(source[field.key]);
    if (value !== undefined) picked[field.key] = value;
  }
  return picked;
}

export function sanitizeBackupPreferences(
  source: unknown,
  novelIds: string[],
  includeGlobal: boolean,
): BackupPreferences {
  if (!isRecord(source)) return {};
  const { global, books } = source;
  const result: BackupPreferences = {
    global: includeGlobal && isRecord(global) ? pick(global, GLOBAL_FIELDS) : undefined,
    books: undefined,
  };
  if (!isRecord(books)) return result;
  const perBook: Record<string, Record<string, string>> = {};
  for (const id of novelIds) {
    if (!Object.hasOwn(books, id)) continue;
    perBook[id] = pick(isRecord(books[id]) ? (books[id] as Raw) : {}, BOOK_FIELDS);
  }
  result.books = perBook;
  return result;
}

/** 章节/折叠状态里引用的 id 需要跟着重建后的作品映射同步改写。 */
function remapBookValues(values: Record<string, string>, ids: ReadonlyMap<string, string>): Record<string, string> {
  const remapped: Record<string, string> = { ...values };
  if (remapped.chapter) {
    const chapter = JSON.parse(remapped.chapter) as string | null;
    remapped.chapter = JSON.stringify(chapter && ids.has(chapter) ? ids.get(chapter) : null);
  }
  if (remapped.collapsed) {
    const collapsed = JSON.parse(remapped.collapsed) as Record<string, boolean>;
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(collapsed)) {
      const mapped = key === "__loose__" ? key : ids.get(key);
      if (mapped) next[mapped] = value;
    }
    remapped.collapsed = JSON.stringify(next);
  }
  return remapped;
}

export function remapBackupPreferences(
  source: BackupPreferences,
  novelIds: string[],
  ids: ReadonlyMap<string, string>,
  includeGlobal: boolean,
): BackupPreferences {
  const selected = sanitizeBackupPreferences(source, novelIds, includeGlobal);
  if (!ids.size || !selected.books) return selected;
  const books: Record<string, Record<string, string>> = {};
  for (const [id, values] of Object.entries(selected.books)) {
    books[ids.get(id) ?? id] = remapBookValues(values, ids);
  }
  return { books };
}

export function readBackupPreferences(storage: Storage, novelIds: string[], includeGlobal: boolean): BackupPreferences {
  const snapshot = (fields: readonly Field[], keyOf: (field: Field) => string) => {
    const values: Raw = {};
    for (const field of fields) values[field.key] = storage.getItem(keyOf(field));
    return values;
  };
  const books: Raw = {};
  for (const id of novelIds) {
    books[id] = snapshot(BOOK_FIELDS, (field) => `${EDITOR_PREFIX}${field.key}:${id}`);
  }
  return sanitizeBackupPreferences(
    { global: includeGlobal ? snapshot(GLOBAL_FIELDS, (field) => field.key) : undefined, books },
    novelIds,
    includeGlobal,
  );
}

export function writeBackupPreferences(storage: Storage, preferences: BackupPreferences): void {
  if (preferences.global) {
    for (const key of GLOBAL_KEYS) storage.removeItem(key);
    for (const [key, value] of Object.entries(preferences.global)) storage.setItem(key, value);
  }
  for (const [id, values] of Object.entries(preferences.books ?? {})) {
    for (const key of BOOK_KEYS) storage.removeItem(`${EDITOR_PREFIX}${key}:${id}`);
    for (const [key, value] of Object.entries(values)) storage.setItem(`${EDITOR_PREFIX}${key}:${id}`, value);
  }
}
