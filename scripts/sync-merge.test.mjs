/**
 * M3 合并库单测（纯函数，0 外网 0 数据库）：
 * G1 切分无损；G2 单侧变更；G3 非同段双改无损；G4 同段双改冲突；G5 相同双改收敛；
 * G6 删除 vs 编辑；G7 同隙双插入并存/去重；G8 插入+编辑独立裁决；G9 字段三方；
 * G10 格式微调算变更；G11 超大输入安全降级；G12 纯文本空行段落。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-sync-merge-"));
const entryPath = path.join(tmpDir, "merge-entry.ts");
const outPath = path.join(tmpDir, "merge-bundle.mjs");
fs.writeFileSync(entryPath, `export * as merge from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/merge.ts"))};`, "utf8");
await esbuild.build({
  entryPoints: [entryPath],
  outfile: outPath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "@": path.join(root, "src/yanfield") },
  logLevel: "silent",
});
const { merge } = await import(pathToFileURL(outPath).href);
const { splitUnits, mergeText3, mergeChapter } = merge;

const ver = (over = {}) => ({ content: "<p>A</p>", title: "T", summary: "", notes: "", status: "draft", orderIndex: 0, volumeId: null, ...over });
let failed = false;
try {
  // G1 切分无损
  for (const sample of ["<p>甲</p><p>乙</p><p>丙</p>", "<div><p>甲</p></div><p>乙</p>", "甲\n\n乙\n\n丙", "", "<h2>标题</h2><p>正文</p><blockquote>引</blockquote>"]) {
    assert.equal(splitUnits(sample).join(""), sample, "split+join 必须逐字无损");
  }
  console.log("[sync-merge] G1 passed (split/join lossless HTML + plain)");

  // G2 单侧变更
  {
    const base = "<p>A</p><p>B</p>";
    const r = mergeText3(base, base, "<p>A</p><p>B2</p>");
    assert.equal(r.clean, true); assert.equal(r.text, "<p>A</p><p>B2</p>");
    const l = mergeText3(base, "<p>A1</p><p>B</p>", base);
    assert.equal(l.clean, true); assert.equal(l.text, "<p>A1</p><p>B</p>");
    console.log("[sync-merge] G2 passed (single-side change fast-forward)");
  }

  // G3 非同段双改无损
  {
    const r = mergeText3("<p>A</p><p>B</p><p>C</p>", "<p>A1</p><p>B</p><p>C</p>", "<p>A</p><p>B</p><p>C1</p>");
    assert.equal(r.clean, true, JSON.stringify(r.conflicts));
    assert.equal(r.text, "<p>A1</p><p>B</p><p>C1</p>");
    console.log("[sync-merge] G3 passed (non-same-paragraph both-changed lossless)");
  }

  // G4 同段双改冲突
  {
    const r = mergeText3("<p>A</p><p>B</p>", "<p>A</p><p>B-L</p>", "<p>A</p><p>B-R</p>");
    assert.equal(r.clean, false);
    assert.equal(r.conflicts.length, 1);
    assert.equal(r.conflicts[0].type, "paragraph");
    assert.ok(r.conflicts[0].local.includes("B-L"));
    assert.ok(r.conflicts[0].remote.includes("B-R"));
    assert.ok(r.text.includes("B-L"), "预览保留本地侧");
    console.log("[sync-merge] G4 passed (same-paragraph conflict never overwrites)");
  }

  // G5 相同双改收敛
  {
    const r = mergeText3("<p>A</p>", "<p>X</p>", "<p>X</p>");
    assert.equal(r.clean, true); assert.equal(r.text, "<p>X</p>");
    console.log("[sync-merge] G5 passed (identical both-changed converge)");
  }

  // G6 删除 vs 编辑 / 删除 vs 未变
  {
    const base = "<p>A</p><p>B</p><p>C</p>";
    const del = mergeText3(base, "<p>A</p><p>C</p>", base);
    assert.equal(del.clean, true); assert.equal(del.text, "<p>A</p><p>C</p>");
    const conflict = mergeText3(base, "<p>A</p><p>C</p>", "<p>A</p><p>B2</p><p>C</p>");
    assert.equal(conflict.clean, false);
    assert.equal(conflict.conflicts[0].type, "delete-edit");
    console.log("[sync-merge] G6 passed (delete propagation + delete-edit conflict)");
  }

  // G7 同隙双插入
  {
    const both = mergeText3("<p>A</p>", "<p>A</p><p>L</p>", "<p>A</p><p>R</p>");
    assert.equal(both.clean, true);
    assert.equal(both.text, "<p>A</p><p>L</p><p>R</p>");
    const same = mergeText3("<p>A</p>", "<p>A</p><p>X</p>", "<p>A</p><p>X</p>");
    assert.equal(same.clean, true);
    assert.equal(same.text, "<p>A</p><p>X</p>");
    console.log("[sync-merge] G7 passed (same-gap insertions coexist / dedupe)");
  }

  // G8 插入 + 编辑独立裁决
  {
    const r = mergeText3("<p>A</p><p>B</p>", "<p>A</p><p>X</p><p>B</p>", "<p>A</p><p>B2</p>");
    assert.equal(r.clean, true, JSON.stringify(r.conflicts));
    assert.equal(r.text, "<p>A</p><p>X</p><p>B2</p>");
    console.log("[sync-merge] G8 passed (insertion + edit independent arbitration)");
  }

  // G9 字段三方
  {
    const base = ver();
    const local = ver({ title: "T-L" });
    const remote = ver({ content: "<p>C-R</p>" });
    const r = mergeChapter(base, local, remote);
    assert.equal(r.clean, true, JSON.stringify(r.conflicts));
    assert.equal(r.fields.title, "T-L");
    assert.equal(r.content, "<p>C-R</p>");
    const clash = mergeChapter(base, ver({ title: "T-L" }), ver({ title: "T-R" }));
    assert.equal(clash.clean, false);
    assert.ok(clash.conflicts.some((c) => c.type === "field" && c.field === "title"));
    assert.equal(clash.fields.title, "T-L", "字段冲突预览保留本地");
    const num = mergeChapter(base, ver({ orderIndex: 2 }), ver({ volumeId: "vol_x" }));
    assert.equal(num.clean, true);
    assert.equal(num.fields.orderIndex, 2);
    assert.equal(num.fields.volumeId, "vol_x");
    console.log("[sync-merge] G9 passed (field-level three-way + numeric/null)");
  }

  // G10 格式微调算变更
  {
    const r = mergeText3("<p>甲</p>", "<p><b>甲</b></p>", "<p>甲</p>");
    assert.equal(r.clean, true);
    assert.equal(r.text, "<p><b>甲</b></p>");
    console.log("[sync-merge] G10 passed (formatting-only change is a change)");
  }

  // G11 超大输入安全降级
  {
    const paras = Array.from({ length: 2001 }, (_, i) => `<p>段${i}</p>`);
    const base = paras.join("");
    const local = "<p>段0改</p>" + paras.slice(1).join("");
    const remote = paras.slice(0, 2000).join("") + "<p>段2000改</p>";
    const r = mergeText3(base, local, remote);
    assert.equal(r.clean, false, "超限必须降级为整段冲突而非误合并");
    assert.equal(r.conflicts.length, 1);
    console.log("[sync-merge] G11 passed (oversized input safe degradation)");
  }

  // G12 纯文本空行段落
  {
    const r = mergeText3("甲\n\n乙\n\n丙", "甲改\n\n乙\n\n丙", "甲\n\n乙\n\n丙改");
    assert.equal(r.clean, true, JSON.stringify(r.conflicts));
    assert.equal(r.text, "甲改\n\n乙\n\n丙改");
    console.log("[sync-merge] G12 passed (plain-text blank-line paragraphs)");
  }

  console.log("[sync-merge] ALL 12 GROUPS PASSED");
} catch (error) {
  failed = true;
  console.error("[sync-merge] FAILED:", error);
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
}
process.exitCode = failed ? 1 : 0;
