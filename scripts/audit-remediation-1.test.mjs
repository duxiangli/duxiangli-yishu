/**
 * 第三方审计整改阶段 1 合规门禁测试（audit-remediation-1）。
 *
 * 覆盖：
 *  - 归档目录不得残留上游脚本副本（backup-smoke.mjs.archived 已删除）；
 *  - 三端分发目录都产出 THIRD_PARTY_NOTICES.txt，含 MIT 全文与 React 的 Meta Platforms 版权声明；
 *  - CycloneDX 1.5 SBOM：required >= 50（含 react / react-dom / jsqr），无 UNLICENSED / 复合表达式 license.id；
 *  - 洁净室基线缺失时为 Fail-Closed（非零退出），不得静默降级；
 *  - THIRD_PARTY_NOTICES.md 准确记载 CHIME 1,458 / 1,282 过滤口径与 MIT 许可。
 */
import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const exists = (rel) => fs.existsSync(abs(rel));

function ensureNotices() {
  if (!exists("dist/standalone/THIRD_PARTY_NOTICES.txt")) {
    execSync("npm run build:standalone", { cwd: root, stdio: "pipe" });
  }
  if (!exists("dist/desktop/THIRD_PARTY_NOTICES.txt")) {
    execSync("npm run build:desktop", { cwd: root, stdio: "pipe" });
  }
  if (!exists("mobile/www/THIRD_PARTY_NOTICES.txt")) {
    execSync("npm --prefix mobile run build:web", { cwd: root, stdio: "pipe" });
  }
}

try {
  /* ---------------- 1. 归档副本清理 ---------------- */
  assert.equal(exists("scripts/archive/backup-smoke.mjs.archived"), false, "不得保留上游归档脚本副本 backup-smoke.mjs.archived");
  for (const rel of ["scripts/archive/meme-live-sync.test.mjs.archived", "scripts/archive/meme-ux-history.test.mjs.archived"]) {
    assert.ok(exists(rel), `基线中不存在的归档文件无需删除也不应新增：${rel}`);
  }
  console.log("[remediation-1] archive copy removal passed");

  /* ---------------- 2. 三端随包第三方许可通知 ---------------- */
  ensureNotices();
  for (const rel of [
    "dist/standalone/THIRD_PARTY_NOTICES.txt",
    "dist/desktop/THIRD_PARTY_NOTICES.txt",
    "mobile/www/THIRD_PARTY_NOTICES.txt",
  ]) {
    assert.ok(exists(rel), `缺少随包第三方许可通知: ${rel}`);
    const content = fs.readFileSync(abs(rel), "utf8");
    assert.ok(content.includes("Permission is hereby granted, free of charge"), `${rel} 缺少 MIT 许可全文`);
    assert.ok(content.includes("Meta Platforms"), `${rel} 缺少 React 的 Meta Platforms 版权声明`);
    assert.ok(content.includes("1,458") && content.includes("1,282"), `${rel} 缺少 CHIME 1,458/1,282 口径说明`);
    assert.ok(content.includes("yuboxie/chime"), `${rel} 缺少 CHIME 上游仓库归属`);
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(abs(rel)), "bundle-manifest.json"), "utf8"));
    assert.ok(Array.isArray(manifest.packages) && manifest.packages.length >= 20, `${rel} 的 bundle-manifest.json 组件数异常`);
    const names = new Set(manifest.packages.map((item) => item.name));
    assert.ok(names.has("react") && names.has("react-dom"), `${rel} 打包组件清单应含 react / react-dom`);
  }
  const mobileManifest = JSON.parse(fs.readFileSync(abs("mobile/www/bundle-manifest.json"), "utf8"));
  assert.ok(mobileManifest.packages.some((item) => item.name === "jsqr" && item.version === "1.4.0"), "移动端清单应含 jsqr@1.4.0");
  console.log("[remediation-1] bundled THIRD_PARTY_NOTICES (standalone/desktop/mobile) passed");

  /* ---------------- 3. SBOM 校验 ---------------- */
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yishu-sbom-audit-"));
  const sbomPath = path.join(tmpDir, "sbom.cdx.json");
  try {
    execFileSync(process.execPath, [abs("scripts/generate-sbom.mjs"), "--out", sbomPath], { cwd: root, stdio: "pipe" });
    const bom = JSON.parse(fs.readFileSync(sbomPath, "utf8"));
    assert.equal(bom.bomFormat, "CycloneDX");
    assert.equal(bom.specVersion, "1.5");
    const components = bom.components ?? [];
    const required = components.filter((item) => item.scope === "required");
    assert.ok(required.length >= 50, `SBOM required 组件数应 >= 50，实际 ${required.length}`);
    const byName = new Map(components.map((item) => [item.name, item]));
    for (const name of ["react", "react-dom", "jsqr"]) {
      const component = byName.get(name);
      assert.ok(component, `SBOM 缺少组件 ${name}`);
      assert.equal(component.scope, "required", `${name} 必须标为 required`);
    }
    assert.equal(byName.get("jsqr").version, "1.4.0", "移动端 jsqr 版本应为 1.4.0");
    for (const component of components) {
      for (const entry of component.licenses ?? []) {
        const id = entry?.license?.id;
        if (typeof id === "string") {
          assert.notEqual(id, "UNLICENSED", `${component.name} 不得把 UNLICENSED 写进 license.id`);
          assert.equal(/\s(?:OR|AND|WITH)\s/.test(id), false, `${component.name} 复合表达式不得写进 license.id`);
        }
      }
    }
    const rootLicenses = bom.metadata?.component?.licenses ?? [];
    assert.ok(
      rootLicenses.some((entry) => String(entry?.license?.name ?? "").includes("duxiangli") && String(entry?.license?.name ?? "").includes("All Rights Reserved")),
      "根包许可应为 Proprietary 名称对象",
    );
    const expressions = components.flatMap((item) => (item.licenses ?? []).filter((entry) => typeof entry.expression === "string").map((entry) => entry.expression));
    for (const expected of ["WTFPL OR ISC", "(MIT OR CC0-1.0)", "(WTFPL OR MIT)"]) {
      assert.ok(expressions.includes(expected), `复合许可应使用 expression 表达: ${expected}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log("[remediation-1] SBOM CycloneDX 1.5 (required/bundled/license expressions) passed");

  /* ---------------- 4. 洁净室门禁 Fail-Closed 负对照 ---------------- */
  {
    const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), "yishu-cleanroom-empty-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: fakeRepo, stdio: "pipe" });
      fs.mkdirSync(path.join(fakeRepo, "scripts"), { recursive: true });
      fs.mkdirSync(path.join(fakeRepo, "docs"), { recursive: true });
      fs.copyFileSync(abs("scripts/check-cleanroom.mjs"), path.join(fakeRepo, "scripts", "check-cleanroom.mjs"));
      fs.copyFileSync(abs("docs/cleanroom-manifest.json"), path.join(fakeRepo, "docs", "cleanroom-manifest.json"));
      let failed = false;
      let output = "";
      try {
        execFileSync(process.execPath, [path.join(fakeRepo, "scripts", "check-cleanroom.mjs")], {
          cwd: fakeRepo,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        failed = true;
        output = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
      }
      assert.equal(failed, true, "缺少上游基线提交时 check-cleanroom 必须非零退出（Fail-Closed）");
      assert.ok(/FAILED|缺少上游基线/.test(output), `Fail-Closed 错误信息应明确，实际输出：${output.slice(0, 200)}`);
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
    const cr4b = fs.readFileSync(abs("scripts/cr4b-contracts.test.mjs"), "utf8");
    assert.ok(cr4b.includes('assert.fail("缺少上游基线提交，无法执行长句复用率门禁")'), "cr4b 基线缺失必须 assert.fail");
    assert.equal(cr4b.includes("legacyCore"), false, "cr4b 不得保留过时的 legacyCore 跳过分支");
    assert.equal(cr4b.includes("skipped reuse-rate assertion"), false, "cr4b 不得跳过复用率断言");
  }
  console.log("[remediation-1] cleanroom & cr4b Fail-Closed negative checks passed");

  /* ---------------- 5. CHIME 许可文档口径 ---------------- */
  {
    const notices = fs.readFileSync(abs("THIRD_PARTY_NOTICES.md"), "utf8");
    assert.ok(notices.includes("1,458") && notices.includes("1,282"), "THIRD_PARTY_NOTICES.md 应记载 1,458 / 1,282 口径");
    assert.ok(notices.includes("176"), "应记载 176 条敏感词条标记");
    assert.ok(notices.includes("profanity") && notices.includes("offense"), "应说明保留 profanity / offense 标记");
    assert.ok(notices.includes("https://github.com/yuboxie/chime"), "应给出上游仓库地址");
    assert.ok(notices.includes("MIT License") && notices.includes("Permission is hereby granted, free of charge"), "应含完整 MIT 许可文本");
    assert.ok(notices.includes("hideSensitive"), "应说明运行时按用户设置过滤展示");
  }
  console.log("[remediation-1] CHIME license documentation passed");

  console.log("[remediation-1] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-1] FAILED:", error);
  process.exitCode = 1;
}
