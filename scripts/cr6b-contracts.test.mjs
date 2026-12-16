/**
 * 洁净室终局阶段 CR-6b 契约测试：商业闭源专有版权协议切换。
 *
 * L1 协议与元数据终态：LICENSE 含 duxiangli 版权声明且无旧品牌/旧协议残留；
 *    package.json 与 package-lock.json 根包 license = UNLICENSED，private = true。
 * L2 门禁与 UI 清理：check.mjs 新许可硬门禁；关于页 / README / 桌面文档 / 英文词典无旧协议文案。
 * L3 洁净室 100% 闭环：manifest replaced=330, removed=0, pending=0。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readText = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

/* ================================================================
 * L1 协议与元数据终态
 * ================================================================ */
{
  const license = readText("LICENSE");
  assert.ok(license.includes("Copyright (c) 2026 duxiangli"), "LICENSE 顶部版权声明缺失");
  assert.ok(license.includes("All Rights Reserved"), "LICENSE 必须声明 All Rights Reserved");
  assert.equal(/PolyForm/i.test(license), false, "LICENSE 残留 PolyForm 字样");
  assert.equal(/ZzimaR/i.test(license), false, "LICENSE 残留旧上游品牌");
  assert.ok(/作者|创作者/.test(license) && /(小说|书稿|作品)/.test(license), "LICENSE 应说明用户创作内容版权归作者");
  assert.ok(/MIT|ISC|BSD|Apache/.test(license), "LICENSE 应说明第三方开源组件许可");

  const pkg = JSON.parse(readText("package.json"));
  assert.equal(pkg.license, "UNLICENSED", "package.json license 应为 UNLICENSED");
  assert.equal(pkg.private, true, "package.json 必须保留 private: true");
  assert.ok(pkg.scripts["test:cleanroom"].includes("scripts/cr6b-contracts.test.mjs"), "test:cleanroom 需登记 cr6b 契约测试");

  const lock = JSON.parse(readText("package-lock.json"));
  assert.equal(lock.packages[""].license, "UNLICENSED", "package-lock 根包 license 应同步为 UNLICENSED");
  assert.equal(lock.name, "yishu");
  console.log("[cr6b] L1 license & metadata terminal state passed");
}

/* ================================================================
 * L2 门禁与 UI 清理
 * ================================================================ */
{
  const check = readText("scripts/check.mjs");
  assert.ok(check.includes("Copyright (c) 2026 duxiangli"), "check.mjs 必须校验新版权声明");
  assert.ok(check.includes("All Rights Reserved"), "check.mjs 必须校验 All Rights Reserved");
  assert.ok(check.includes("process.exit(1)"), "check.mjs 校验失败必须非零退出");
  assert.equal(/ZzimaR/.test(check), false, "check.mjs 不得残留旧上游品牌");

  const cleaned = [
    "src/yanfield/components/settings/AboutSection.tsx",
    "src/yanfield/lib/i18n/en/settings.ts",
    "README.md",
    "README.en.md",
    "docs/desktop.md",
    "docs/en/desktop.md",
  ];
  for (const rel of cleaned) {
    const source = readText(rel);
    assert.equal(/PolyForm/i.test(source), false, `${rel} 残留 PolyForm 文案`);
    assert.equal(source.includes("不可商用"), false, `${rel} 残留「不可商用」文案`);
  }
  const about = readText("src/yanfield/components/settings/AboutSection.tsx");
  assert.ok(about.includes("商业专有许可 · Copyright © 2026 duxiangli，保留所有权利"), "关于页许可证说明未更新");
  assert.ok(about.includes('tr("独立商业版")'), "关于页缺少「独立商业版」徽标文案");
  assert.ok(about.includes('tr("版权所有")'), "关于页缺少「版权所有」徽标文案");
  assert.ok(about.includes('tr("本地优先")'), "关于页应保留「本地优先」徽标");

  const enSettings = readText("src/yanfield/lib/i18n/en/settings.ts");
  assert.equal(enSettings.includes('"不可商用"'), false, "英文词典不应再保留旧词条 不可商用");
  assert.equal(enSettings.includes('"源码公开"'), false, "英文词典不应再保留旧词条 源码公开");
  assert.ok(enSettings.includes('"独立商业版": "Commercial Edition"'), "缺少「独立商业版」英文词条");
  assert.ok(enSettings.includes('"版权所有": "All Rights Reserved"'), "缺少「版权所有」英文词条");
  assert.ok(
    enSettings.includes('"商业专有许可 · Copyright © 2026 duxiangli，保留所有权利": "Proprietary commercial license · Copyright © 2026 duxiangli. All Rights Reserved."'),
    "缺少新的许可证英文词条",
  );

  for (const rel of ["README.md", "README.en.md"]) {
    assert.ok(readText(rel).includes("Copyright © 2026 duxiangli. All Rights Reserved."), `${rel} 需写明版权声明`);
  }
  console.log("[cr6b] L2 gate, about UI & docs cleanup passed");
}

/* ================================================================
 * L3 洁净室 100% 闭环
 * ================================================================ */
{
  const manifest = JSON.parse(readText("docs/cleanroom-manifest.json"));
  const entries = manifest.files;
  assert.equal(entries.length, 330, "台账条目数应为 330");
  const replaced = entries.filter((entry) => entry.status === "replaced");
  const removed = entries.filter((entry) => entry.status === "removed");
  const pending = entries.filter((entry) => entry.status === "pending");
  assert.equal(replaced.length, 330, `replaced 应为 330，实际 ${replaced.length}`);
  assert.equal(removed.length, 0, "removed 应为 0");
  assert.equal(pending.length, 0, "pending 应为 0");
  const licenseEntry = entries.find((entry) => entry.path === "LICENSE");
  assert.ok(licenseEntry, "台账缺少 LICENSE 条目");
  assert.equal(licenseEntry.status, "replaced", "LICENSE 应标为 replaced");
  assert.equal(licenseEntry.contractTest, "scripts/cr6b-contracts.test.mjs", "LICENSE 契约测试应指向 cr6b");
  console.log("[cr6b] L3 cleanroom 100% closure passed");
}

console.log("[cr6b] all contract checks passed");
