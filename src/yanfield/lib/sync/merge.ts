/**
 * M3 段落级 diff3 三方合并（纯函数，浏览器安全：零 node 依赖，桌面引擎与移动壳共用）。
 *
 * 口径：
 * - 切分单元保证 split+join 逐字无损（HTML 按块级闭标签后切；纯文本按空行切并保留分隔）；
 * - 单元判等用原文（含标签），格式微调也算变更；
 * - LCS 锚点对齐 base↔local / base↔remote，替换/删除按区域三方裁决：
 *   单侧变更取变更侧；双侧相同取其一；双侧相异且区域不可再分 → 冲突（绝不覆盖）；
 * - 插入独立于替换裁决：同隙双侧插入相异 → 顺序并存（无损）；相同 → 去重；
 * - 删除 vs 编辑 → delete-edit 冲突；结构字段逐字段三方，同字段双改 → 字段冲突。
 * - 超大输入（n*m > 4e6）降级为整体比较：相异即整段冲突，不做自动合并（安全降级）。
 */
import { looksLikeHtml } from "@/lib/import/html";

export interface ParagraphConflict {
  type: "paragraph" | "delete-edit";
  /** 冲突区域在合并预览中的起始单元序号。 */
  index: number;
  base: string;
  local: string;
  remote: string;
}

export interface FieldConflict {
  type: "field";
  field: string;
  base: string;
  local: string;
  remote: string;
}

export type MergeConflict = ParagraphConflict | FieldConflict;

export interface ContentMergeResult {
  clean: boolean;
  text: string;
  conflicts: ParagraphConflict[];
  mergedRegions: number;
  conflictRegions: number;
}

export interface ChapterVersion {
  content: string;
  title: string;
  summary: string;
  notes: string;
  status: string;
  orderIndex: number;
  volumeId: string | null;
}

export interface ChapterMergeResult {
  clean: boolean;
  /** 合并预览：冲突区域保留本地侧原文，绝不直接回写 dirty 结果。 */
  content: string;
  fields: Pick<ChapterVersion, "title" | "summary" | "notes" | "status" | "orderIndex" | "volumeId">;
  conflicts: MergeConflict[];
  mergedRegions: number;
  conflictRegions: number;
}

const MAX_LCS_CELLS = 4_000_000;

/** 切分为无损单元：join(splitUnits(x)) === x 恒成立。 */
export function splitUnits(content: string): string[] {
  if (!content) return [];
  if (looksLikeHtml(content)) {
    return content.split(/(?<=<\/p>|<\/div>|<\/h[1-6]>|<\/blockquote>|<\/li>|<\/pre>)/i).filter((u) => u.length > 0);
  }
  const parts = content.split(/(\n[ \t]*\n+)/);
  const units: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const sep = parts[i + 1] ?? "";
    const unit = parts[i] + sep;
    if (unit.length > 0) units.push(unit);
  }
  return units;
}

/** LCS 锚点（base 索引 ↔ other 索引），DP 上限保护。 */
function lcsAnchors(a: string[], b: string[]): Array<[number, number]> | null {
  if (a.length * b.length > MAX_LCS_CELLS) return null;
  const n = a.length;
  const m = b.length;
  const dp = new Uint32Array((n + 1) * (m + 1));
  const w = m + 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const anchors: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { anchors.push([i, j]); i += 1; j += 1; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i += 1;
    else j += 1;
  }
  return anchors;
}

interface Segment { start: number; end: number; units: string[] }

/** 由锚点导出替换/删除/插入段（start==end 为纯插入）。 */
function segmentsOf(baseLen: number, other: string[], anchors: Array<[number, number]>): Segment[] {
  const segs: Segment[] = [];
  let bi = 0;
  let oi = 0;
  for (const [ab, ao] of anchors) {
    if (ab > bi || ao > oi) segs.push({ start: bi, end: ab, units: other.slice(oi, ao) });
    bi = ab + 1;
    oi = ao + 1;
  }
  if (bi < baseLen || oi < other.length) segs.push({ start: bi, end: baseLen, units: other.slice(oi) });
  return segs;
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function covering(segs: Segment[], p: number): Segment | undefined {
  return segs.find((s) => s.start <= p && s.end > p);
}

function insertionsAt(segs: Segment[], p: number): string[] {
  return segs.filter((s) => s.start === p && s.end === p).flatMap((s) => s.units);
}

/** 区域 [s,e) 内某侧的单元序列（不含插入；插入单独裁决）。 */
function sideUnits(base: string[], segs: Segment[], s: number, e: number): string[] {
  const out: string[] = [];
  let p = s;
  while (p < e) {
    const seg = covering(segs, p);
    if (seg) {
      const end = Math.min(seg.end, e);
      out.push(...seg.units);
      p = end;
    } else {
      out.push(base[p]);
      p += 1;
    }
  }
  return out;
}

/** 区域内是否存在双侧都锚定的分割点（可独立裁决的子区域）。 */
function splitPoint(base: string[], lSegs: Segment[], rSegs: Segment[], s: number, e: number): number | null {
  for (let k = s + 1; k < e; k += 1) {
    if (!covering(lSegs, k) && !covering(rSegs, k)) return k;
  }
  return null;
}

/** 段落级三方合并核心。 */
export function mergeText3(baseText: string, localText: string, remoteText: string): ContentMergeResult {
  if (localText === remoteText) {
    return { clean: true, text: localText, conflicts: [], mergedRegions: localText === baseText ? 0 : 1, conflictRegions: 0 };
  }
  if (localText === baseText) return { clean: true, text: remoteText, conflicts: [], mergedRegions: 1, conflictRegions: 0 };
  if (remoteText === baseText) return { clean: true, text: localText, conflicts: [], mergedRegions: 1, conflictRegions: 0 };
  const base = splitUnits(baseText);
  const local = splitUnits(localText);
  const remote = splitUnits(remoteText);
  const la = lcsAnchors(base, local);
  const ra = lcsAnchors(base, remote);
  if (!la || !ra) {
    return {
      clean: false,
      text: localText,
      conflicts: [{ type: "paragraph", index: 0, base: baseText, local: localText, remote: remoteText }],
      mergedRegions: 0,
      conflictRegions: 1,
    };
  }
  const lSegs = segmentsOf(base.length, local, la);
  const rSegs = segmentsOf(base.length, remote, ra);
  const out: string[] = [];
  const conflicts: ParagraphConflict[] = [];
  let mergedRegions = 0;
  let conflictRegions = 0;

  const emitInsertions = (p: number) => {
    const li = insertionsAt(lSegs, p);
    const ri = insertionsAt(rSegs, p);
    if (li.length && ri.length) {
      if (arraysEqual(li, ri)) out.push(...li);
      else out.push(...li, ...ri);
      mergedRegions += 1;
    } else if (li.length) { out.push(...li); mergedRegions += 1; }
    else if (ri.length) { out.push(...ri); mergedRegions += 1; }
  };

  const resolveRegion = (s: number, e: number) => {
    const baseUnits = base.slice(s, e);
    const lUnits = sideUnits(base, lSegs, s, e);
    const rUnits = sideUnits(base, rSegs, s, e);
    if (arraysEqual(lUnits, rUnits)) { out.push(...lUnits); if (!arraysEqual(lUnits, baseUnits)) mergedRegions += 1; return; }
    if (arraysEqual(lUnits, baseUnits)) { out.push(...rUnits); mergedRegions += 1; return; }
    if (arraysEqual(rUnits, baseUnits)) { out.push(...lUnits); mergedRegions += 1; return; }
    const k = splitPoint(base, lSegs, rSegs, s, e);
    if (k !== null) { resolveRegion(s, k); resolveRegion(k, e); return; }
    const type = lUnits.length === 0 || rUnits.length === 0 ? "delete-edit" : "paragraph";
    conflicts.push({ type, index: out.length, base: baseUnits.join(""), local: lUnits.join(""), remote: rUnits.join("") });
    out.push(...lUnits);
    conflictRegions += 1;
  };

  let p = 0;
  while (p <= base.length) {
    emitInsertions(p);
    if (p === base.length) break;
    const ls = covering(lSegs, p);
    const rs = covering(rSegs, p);
    if (!ls && !rs) { out.push(base[p]); p += 1; continue; }
    let s = p;
    let e = p + 1;
    if (ls) { s = Math.min(s, ls.start); e = Math.max(e, ls.end); }
    if (rs) { s = Math.min(s, rs.start); e = Math.max(e, rs.end); }
    // 扩展至覆盖段并集闭包
    for (;;) {
      let extended = false;
      for (const seg of [...lSegs, ...rSegs]) {
        if (seg.start < e && seg.end > s && (seg.start < s || seg.end > e)) {
          s = Math.min(s, seg.start);
          e = Math.max(e, seg.end);
          extended = true;
        }
      }
      if (!extended) break;
    }
    resolveRegion(s, e);
    // 区域内部间隙的插入：区域输出后按序补入（无损优先，位置微漂移可接受）
    for (let g = s + 1; g < e; g += 1) emitInsertions(g);
    p = e;
  }
  return { clean: conflicts.length === 0, text: out.join(""), conflicts, mergedRegions, conflictRegions };
}

/**
 * 稳定结构相等：数组/对象按内容比较，避免 `tags` / `forbiddenWords` 这类字段
 * 因两侧是不同引用而恒判为「双改冲突」，导致字段级三方合并彻底失效。
 */
function structurallyEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => structurallyEqual(v, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    const ka = Object.keys(ra);
    const kb = Object.keys(rb);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.hasOwn(rb, k) && structurallyEqual(ra[k], rb[k]));
  }
  return false;
}

export function mergeValue3<T>(base: T, local: T, remote: T): { value: T; conflict: boolean } {
  if (structurallyEqual(local, remote)) return { value: local, conflict: false };
  if (structurallyEqual(local, base)) return { value: remote, conflict: false };
  if (structurallyEqual(remote, base)) return { value: local, conflict: false };
  return { value: local, conflict: true };
}

/** 章节整体三方合并：正文段落 diff3 + 结构字段逐字段三方。dirty 结果只作预览，绝不回写。 */
export function mergeChapter(base: ChapterVersion, local: ChapterVersion, remote: ChapterVersion): ChapterMergeResult {
  const content = mergeText3(base.content, local.content, remote.content);
  const conflicts: MergeConflict[] = [...content.conflicts];
  const fields = {} as ChapterMergeResult["fields"];
  const fieldNames = ["title", "summary", "notes", "status", "orderIndex", "volumeId"] as const;
  for (const name of fieldNames) {
    const r = mergeValue3(base[name], local[name], remote[name]);
    (fields as Record<string, unknown>)[name] = r.value;
    if (r.conflict) {
      conflicts.push({ type: "field", field: name, base: String(base[name] ?? ""), local: String(local[name] ?? ""), remote: String(remote[name] ?? "") });
    }
  }
  return {
    clean: conflicts.length === 0,
    content: content.text,
    fields,
    conflicts,
    mergedRegions: content.mergedRegions,
    conflictRegions: content.conflictRegions,
  };
}
