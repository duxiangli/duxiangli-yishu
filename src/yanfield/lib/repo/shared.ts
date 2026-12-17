/**
 * 仓储基础设施层：声明式表描述、统一行编解码、动态 SQL 编排与通用查询辅助。
 *
 * 各领域仓储只声明「字段 → 语义类型」与少量归一化读取器，不再逐函数手写
 * INSERT / UPDATE 语句或重复的 row → 对象转换。
 */
import { all, boolOf, get, nowIso, numOrNull, parseJson, run, toJson, type Row } from "../db";
import type { ID } from "../types";

/** 还原撤销的删除时保留原 ID 与时间戳，避免引用和版本校验失效。 */
export interface KeptIdentity {
  id: ID;
  createdAt: string;
  updatedAt: string;
}

/** 宽松字符串读取：字符串原样返回，空值回退默认，其余转成 String。 */
export const s = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : value == null ? fallback : String(value);

/** 有限数字读取：无法转成有限数时回退默认值。 */
export const n = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const b = (value: unknown): boolean => boolOf(value);

/** 写入 SQLite 前的归一化：布尔转 0/1，对象与数组转 JSON 文本。 */
export function norm(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value !== null && typeof value === "object") return toJson(value);
  return value;
}

/** 取必存在结果，否则抛出带上下文的领域错误。 */
export function must<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

/** 枚举值归一：允许名单之外或空值统一回落。 */
export function pickEnum<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  const value = s(raw, fallback);
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** 仅把 SQL NULL 视为空，保留空字符串。 */
export const looseNullableText = (raw: unknown): string | null => (raw == null ? null : s(raw));

export type RowReader = (raw: unknown, row: Row) => unknown;

export interface TableShape<T extends object> {
  table: string;
  /** 输出对象与 INSERT 使用的字段顺序。 */
  fields: readonly (keyof T & string)[];
  /** 允许被 patch/update 写入的字段；缺省时排除主键与创建/更新时间。 */
  writable?: readonly (keyof T & string)[];
  /** JSON 文本列对应的字段。 */
  json?: readonly (keyof T & string)[];
  /** 布尔标记列（SQLite 以 0/1 存储）。 */
  flags?: readonly (keyof T & string)[];
  /** 数字列。 */
  numbers?: readonly (keyof T & string)[];
  /** 允许为空的文本列（空字符串按 NULL 处理）。 */
  nullableText?: readonly (keyof T & string)[];
  /** 允许为空的数字列。 */
  nullableNumber?: readonly (keyof T & string)[];
  /** 解码默认值（字符串/数字/JSON 回退等）。 */
  fallbacks?: Partial<Record<keyof T & string, unknown>>;
  /** 个别字段的专用读取器。 */
  readers?: Partial<Record<keyof T & string, RowReader>>;
  /** 是否存在 updated_at 列；默认 true。 */
  timestamps?: boolean;
}

export interface DataTable<T extends object> {
  readonly name: string;
  decode(row: Row): T;
  decodeMany(rows: Row[]): T[];
  list(orderBy?: string, limit?: number): T[];
  where(condition: string, params?: unknown[], orderBy?: string, limit?: number): T[];
  one(condition: string, params?: unknown[]): T | undefined;
  byId(id: string): T | undefined;
  count(condition?: string, params?: unknown[]): number;
  insert(record: T): void;
  update(id: string, changes: Partial<T>, options?: { touch?: string | false }): void;
  updateWhere(changes: Partial<T>, condition: string, params: unknown[], options?: { touch?: string | false }): void;
  delete(id: string): void;
  deleteWhere(condition: string, params: unknown[]): void;
  columnList(omit?: readonly (keyof T & string)[]): string;
}

const toColumnName = (field: string): string => field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

export function makeTable<T extends object>(shape: TableShape<T>): DataTable<T> {
  const { table, fields } = shape;
  const columnOf = (field: keyof T & string): string => toColumnName(field);
  const columns = fields.map(columnOf);
  const fieldToColumn = new Map<string, string>(fields.map((field, index) => [field, columns[index]]));
  const setOf = (values?: readonly (keyof T & string)[]): Set<string> => new Set<string>(values ?? []);
  const jsonFields = setOf(shape.json);
  const flagFields = setOf(shape.flags);
  const numberFields = setOf(shape.numbers);
  const nullableTextFields = setOf(shape.nullableText);
  const nullableNumberFields = setOf(shape.nullableNumber);
  const updatedColumn = shape.timestamps === false ? null : fieldToColumn.get("updatedAt") ?? null;
  const defaultWritable = fields.filter((field) => field !== "id" && field !== "createdAt" && field !== "updatedAt");
  const writeFields = shape.writable ?? defaultWritable;

  const decode = (row: Row): T => {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      const raw = row[columnOf(field)];
      const reader = shape.readers?.[field];
      if (reader) {
        out[field] = reader(raw, row);
        continue;
      }
      if (jsonFields.has(field)) {
        const fallback = shape.fallbacks?.[field];
        out[field] = parseJson(raw, fallback === undefined ? [] : fallback);
        continue;
      }
      if (flagFields.has(field)) {
        out[field] = boolOf(raw);
        continue;
      }
      if (nullableNumberFields.has(field)) {
        out[field] = numOrNull(raw);
        continue;
      }
      if (nullableTextFields.has(field)) {
        out[field] = raw ? s(raw) : null;
        continue;
      }
      if (numberFields.has(field)) {
        const fallback = shape.fallbacks?.[field];
        out[field] = n(raw, typeof fallback === "number" ? fallback : 0);
        continue;
      }
      const fallback = shape.fallbacks?.[field];
      out[field] = s(raw, typeof fallback === "string" ? fallback : "");
    }
    return out as T;
  };

  const encode = (field: keyof T & string, value: unknown, inserting: boolean): unknown => {
    if (jsonFields.has(field)) {
      if (value == null) return null;
      if (inserting) return toJson(value);
      return typeof value === "string" ? value : toJson(value);
    }
    if (inserting && flagFields.has(field)) return value ? 1 : 0;
    return norm(value);
  };

  const whereSuffix = (condition?: string): string => (condition && condition.trim() ? ` WHERE ${condition}` : "");
  const orderSuffix = (orderBy?: string): string => (orderBy ? ` ORDER BY ${orderBy}` : "");
  const limitSuffix = (limit?: number): string => (limit === undefined ? "" : " LIMIT ?");

  const collectSets = (changes: Partial<T>, sets: string[], params: unknown[]): void => {
    const source = changes as Record<string, unknown>;
    for (const field of writeFields) {
      const value = source[field];
      if (value === undefined) continue;
      sets.push(`"${columnOf(field)}" = ?`);
      params.push(encode(field, value, false));
    }
  };

  const resolveTouch = (options?: { touch?: string | false }): string | false => {
    if (options?.touch !== undefined) return options.touch;
    return updatedColumn ? nowIso() : false;
  };

  return {
    name: table,
    decode,
    decodeMany: (rows: Row[]): T[] => rows.map(decode),
    list(orderBy?: string, limit?: number): T[] {
      const params = limit === undefined ? [] : [limit];
      const rows = all<Row>(`SELECT * FROM ${table}${orderSuffix(orderBy)}${limitSuffix(limit)}`, params);
      return rows.map(decode);
    },
    where(condition: string, params: unknown[] = [], orderBy?: string, limit?: number): T[] {
      const values = limit === undefined ? params : [...params, limit];
      const rows = all<Row>(`SELECT * FROM ${table} WHERE ${condition}${orderSuffix(orderBy)}${limitSuffix(limit)}`, values);
      return rows.map(decode);
    },
    one(condition: string, params: unknown[] = []): T | undefined {
      const row = get<Row>(`SELECT * FROM ${table} WHERE ${condition} LIMIT 1`, params);
      return row ? decode(row) : undefined;
    },
    byId(id: string): T | undefined {
      const row = get<Row>(`SELECT * FROM ${table} WHERE id = ?`, [id]);
      return row ? decode(row) : undefined;
    },
    count(condition?: string, params: unknown[] = []): number {
      const row = get<{ total: unknown }>(`SELECT COUNT(*) AS total FROM ${table}${whereSuffix(condition)}`, params);
      return n(row?.total);
    },
    insert(record: T): void {
      const values = fields.map((field) => encode(field, (record as Record<string, unknown>)[field], true));
      const holes = fields.map(() => "?").join(", ");
      run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${holes})`, values);
    },
    update(id: string, changes: Partial<T>, options?: { touch?: string | false }): void {
      const sets: string[] = [];
      const params: unknown[] = [];
      collectSets(changes, sets, params);
      if (sets.length === 0) return;
      if (updatedColumn) {
        const touch = resolveTouch(options);
        if (touch !== false) {
          sets.push(`"${updatedColumn}" = ?`);
          params.push(touch);
        }
      }
      params.push(id);
      run(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`, params);
    },
    updateWhere(changes: Partial<T>, condition: string, params: unknown[], options?: { touch?: string | false }): void {
      const sets: string[] = [];
      const assignments: unknown[] = [];
      collectSets(changes, sets, assignments);
      if (sets.length === 0) return;
      if (updatedColumn) {
        const touch = resolveTouch(options);
        if (touch !== false) {
          sets.push(`"${updatedColumn}" = ?`);
          assignments.push(touch);
        }
      }
      run(`UPDATE ${table} SET ${sets.join(", ")} WHERE ${condition}`, [...assignments, ...params]);
    },
    delete(id: string): void {
      run(`DELETE FROM ${table} WHERE id = ?`, [id]);
    },
    deleteWhere(condition: string, params: unknown[]): void {
      run(`DELETE FROM ${table} WHERE ${condition}`, params);
    },
    columnList(omit?: readonly (keyof T & string)[]): string {
      const skip = new Set<string>(omit ?? []);
      return fields.filter((field) => !skip.has(field)).map(columnOf).join(", ");
    },
  };
}
