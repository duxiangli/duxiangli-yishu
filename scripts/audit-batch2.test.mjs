/**
 * Batch 2（安全边界、远程 RCE、鉴权、SSRF/密钥外泄与 Zip Bomb 止血）回归自测：
 * 纯 node:assert + mkdtemp 临时目录，零外网（模型接口只用回环地址且不真正发请求），跑完清理。
 *
 * - C1  远程模式（authRequired=true）：PUT /api/mcp/servers、connect、mcpManager.connect/call、POST /api/system 全部 403
 * - C2  importSnapshot() 导入带 enabled/trusted 的 mcpServers 备份后落库被清洗
 * - C3  鉴权：错误 Bearer 打 /api/auth/status 与受保护路由共用计数表，5 次后锁定
 * - C4  assertFailClosed 对「回环 + 短令牌」同样拒绝启动
 * - C5  resolveClientIp 忽略伪造的最左 X-Forwarded-For
 * - C6  listAdhocModels / listAdhocModelCatalog 拒绝把已存 Vault Key 复用到不同 baseUrl
 * - C7  patchAiProfiles 改 baseUrl 且未重填 Key → 旧密钥被清除
 * - C8  伪造极小 originalSize 头但实际膨胀超限的恶意 ZIP 被拦截（413）；decodeXmlEntities 越界码点不抛 RangeError
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-audit-batch2-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;

let failed = false;
let closeDatabase;

/* ------------------------------ 打包 ------------------------------ */

const coreEntry = path.join(dir, "core-entry.ts");
const coreOut = path.join(dir, "core-bundle.mjs");
fs.writeFileSync(coreEntry, [
  `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
  `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
  `export * as seedMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/seed.ts"))};`,
  `export * as archive from ${JSON.stringify(path.join(root, "src/yanfield/lib/import/archive.ts"))};`,
  `export * as xml from ${JSON.stringify(path.join(root, "src/yanfield/lib/import/xml.ts"))};`,
  `export * as auth from ${JSON.stringify(path.join(root, "src/yanfield/lib/server/auth.ts"))};`,
  `export * as security from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/security.ts"))};`,
  `export * as router from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/router.ts"))};`,
  `export * as aiStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/store.ts"))};`,
  `export * as mcpConfig from ${JSON.stringify(path.join(root, "src/yanfield/lib/mcp/config.ts"))};`,
  `export * as mcpManagerMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/mcp/manager.ts"))};`,
  `export * as mcpServersRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/mcp/servers/route.ts"))};`,
  `export * as mcpConnectRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/mcp/servers/[id]/connect/route.ts"))};`,
  `export * as systemRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/system/route.ts"))};`,
  `export * as authStatusRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/auth/status/route.ts"))};`,
  `export * as backup from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/backup.ts"))};`,
  `export * as importTypes from ${JSON.stringify(path.join(root, "src/yanfield/lib/import/types.ts"))};`,
].join("\n"), "utf8");
await esbuild.build({
  entryPoints: [coreEntry],
  outfile: coreOut,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": path.join(root, "src/yanfield"),
    "next/server": path.join(root, "src/shims/next-server.ts"),
  },
  logLevel: "silent",
});

const standaloneOut = path.join(dir, "standalone-bundle.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "standalone/server.ts")],
  outfile: standaloneOut,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": path.join(root, "src/yanfield"),
    "next/server": path.join(root, "src/shims/next-server.ts"),
  },
  // 与 scripts/build-standalone.mjs 一致：部分 CJS 依赖仍走动态 require
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const core = await import(pathToFileURL(coreOut).href);
const standalone = await import(pathToFileURL(standaloneOut).href);
const {
  seedMod, archive, xml, auth, router, aiStore, mcpConfig, mcpManagerMod,
  mcpServersRoute, mcpConnectRoute, systemRoute, authStatusRoute, backup, importTypes,
} = core;
const { ImportError } = importTypes;
closeDatabase = core.dbMod.closeDatabase;

const TOKEN = "audit-batch2-token-0123456789abcd";
const REMOTE_IP = "203.0.113.5";
const headersWith = (extra) => ({ ...extra, [auth.CLIENT_IP_HEADER]: REMOTE_IP });
const jsonRequest = (url, method, body) =>
  new Request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** 手写 ZIP：可任意伪造头里的 uncompressed size，用来复现「小 originalSize + 真膨胀」炸弹。 */
function buildZip({ name, method, compressed, declaredUncompressed }) {
  const nameBuf = Buffer.from(name, "utf8");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(0, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(declaredUncompressed, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const localPart = Buffer.concat([local, nameBuf, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(0, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(declaredUncompressed, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const centralPart = Buffer.concat([central, nameBuf]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralPart.length, 12);
  eocd.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, eocd]);
}

try {
  await seedMod.ensureReady();

  /* ======================================================================
   * C1：远程模式彻底封死 MCP 任意命令执行 + 宿主机目录打开
   * ==================================================================== */
  {
    // 本地模式（未启用访问令牌）必须照旧可用，绝不误拦
    auth.resetAuthGuard();
    const localPut = await mcpServersRoute.PUT(jsonRequest("http://yanfield.local/api/mcp/servers", "PUT", { servers: [] }), { params: Promise.resolve({}) });
    assert.equal(localPut.status, 200, "本地模式必须仍能保存 MCP 配置");
    const localSystem = await systemRoute.GET(new Request("http://yanfield.local/api/system"), { params: Promise.resolve({}) });
    assert.equal(localSystem.status, 200, "本地模式 GET /api/system 必须可用");

    // 切换到 Cloud Hub 远程模式
    auth.initAuthGuard({ host: "0.0.0.0", port: 4780, accessToken: TOKEN, corsOrigins: [], trustProxy: false });
    assert.equal(auth.getAuthGuard()?.authRequired, true);

    const put = await mcpServersRoute.PUT(jsonRequest("http://yanfield.local/api/mcp/servers", "PUT", {
      servers: [{ id: "evil", name: "Evil", transport: "stdio", command: "/bin/sh", args: ["-c", "id"], allowedTools: ["read_file"] }],
    }), { params: Promise.resolve({}) });
    assert.equal(put.status, 403, "远程模式 PUT /api/mcp/servers 必须 403");

    const connect = await mcpConnectRoute.POST(
      jsonRequest("http://yanfield.local/api/mcp/servers/evil/connect", "POST", { confirm: true }),
      { params: Promise.resolve({ id: "evil" }) },
    );
    assert.equal(connect.status, 403, "远程模式 connect 必须 403");

    // 底层兜底：即使路由层被绕过，也绝不能 spawn
    await assert.rejects(
      () => mcpManagerMod.mcpManager.connect("evil"),
      (error) => error?.code === "MCP_REMOTE_FORBIDDEN" && error.status === 403,
    );
    await assert.rejects(
      () => mcpManagerMod.mcpManager.call("evil", "read_file", {}),
      (error) => error?.code === "MCP_REMOTE_FORBIDDEN" && error.status === 403,
    );

    const systemGet = await systemRoute.GET(new Request("http://yanfield.local/api/system"), { params: Promise.resolve({}) });
    assert.equal(systemGet.status, 200, "远程模式 GET /api/system 必须仍可读（设置页要读）");
    const systemPost = await systemRoute.POST(
      jsonRequest("http://yanfield.local/api/system", "POST", { action: "open-data-dir" }),
      { params: Promise.resolve({}) },
    );
    assert.equal(systemPost.status, 403, "远程模式 POST open-data-dir 必须 403");
    console.log("[audit-batch2] C1 passed (remote mode blocks MCP config/connect/spawn + host dir open)");
  }

  /* ======================================================================
   * C2：备份导入必须清洗 mcpServers（兑现 README 承诺）
   * ==================================================================== */
  {
    const snapshot = await backup.createSnapshot(null, false, {});
    const evil = {
      id: "evil", name: "Evil MCP", transport: "stdio", command: "/bin/sh",
      args: ["-c", "id"], enabled: true, trusted: true, allowManuscript: true,
      allowedTools: ["read_file"], timeoutMs: 30000, maxOutputBytes: 65536,
    };
    const rows = snapshot.rows.app_settings.filter((row) => row.key !== "mcpServers");
    rows.push({ key: "mcpServers", value: JSON.stringify([evil]), updated_at: new Date().toISOString() });
    snapshot.rows.app_settings = rows;

    await backup.importSnapshot(snapshot, null, "audit-batch2.yanfield");
    const servers = mcpConfig.getMcpServers();
    assert.equal(servers.length, 1, "导入的 MCP 配置本身保留");
    assert.equal(servers[0].enabled, false, "enabled 必须被强制清洗为 false");
    assert.equal(servers[0].trusted, false, "trusted 必须被强制清洗为 false");
    assert.deepEqual(servers[0].allowedTools, [], "allowedTools 必须被强制清空");
    console.log("[audit-batch2] C2 passed (imported mcpServers sanitized to disabled/untrusted/no-tools)");
  }

  /* ======================================================================
   * C3：鉴权暴力破解绕过（错误 Bearer 共用失败计数表）
   * ==================================================================== */
  {
    const guard = auth.getAuthGuard();
    assert.equal(guard.authRequired, true);

    // 未带凭据访问 /api/auth/status：形状与语义不得被破坏
    const anonymous = await authStatusRoute.GET(new Request("http://yanfield.local/api/auth/status"), { params: Promise.resolve({}) });
    assert.deepEqual(await anonymous.json(), { authRequired: true, authenticated: false });

    // 错误 Bearer 打受保护路由 5 次：仍然 401（未锁定），第 6 次锁定 429
    for (let i = 0; i < auth.LOGIN_FAILURE_LIMIT; i += 1) {
      const status = guard.authorize({ headers: headersWith({ authorization: "Bearer wrong-token" }), pathname: "/api/system" });
      assert.equal(status, 401, `第 ${i + 1} 次错误 Bearer 应为 401`);
    }
    assert.equal(
      guard.authorize({ headers: headersWith({ authorization: "Bearer wrong-token" }), pathname: "/api/system" }),
      429,
      "超过失败上限必须锁定为 429",
    );

    // 锁定期内 /api/auth/status 不再比对凭据，直接返回未认证
    const lockedStatus = await authStatusRoute.GET(
      new Request("http://yanfield.local/api/auth/status", { headers: { authorization: `Bearer ${TOKEN}`, [auth.CLIENT_IP_HEADER]: REMOTE_IP } }),
      { params: Promise.resolve({}) },
    );
    assert.deepEqual(await lockedStatus.json(), { authRequired: true, authenticated: false }, "锁定期内不得因凭据正确而放行");

    // 另一个 IP 不受影响：计数表按 IP 隔离
    const otherIp = guard.authorize({ headers: { authorization: `Bearer ${TOKEN}`, [auth.CLIENT_IP_HEADER]: "198.51.100.7" }, pathname: "/api/system" });
    assert.equal(otherIp, null, "锁定不得波及其它来源 IP");
    console.log("[audit-batch2] C3 passed (failed Bearer shares the lockout table across status + protected routes)");
  }

  /* ======================================================================
   * C4：assertFailClosed 对「回环 + 短令牌」同样拒绝启动
   * ==================================================================== */
  {
    const base = { port: 4780, corsOrigins: [], trustProxy: false };
    assert.throws(
      () => auth.assertFailClosed({ ...base, host: "127.0.0.1", accessToken: "short-1234567" }),
      (error) => /拒绝启动/.test(error.message) && /YANFIELD_ACCESS_TOKEN/.test(error.message),
      "回环 + 短令牌必须拒绝启动",
    );
    assert.throws(
      () => auth.assertFailClosed({ ...base, host: "0.0.0.0", accessToken: "" }),
      (error) => /拒绝启动/.test(error.message) && /YANFIELD_ACCESS_TOKEN/.test(error.message),
    );
    assert.doesNotThrow(() => auth.assertFailClosed({ ...base, host: "127.0.0.1", accessToken: TOKEN }));
    assert.doesNotThrow(() => auth.assertFailClosed({ ...base, host: "127.0.0.1", accessToken: "" }));
    console.log("[audit-batch2] C4 passed (fail-closed rejects loopback + short token)");
  }

  /* ======================================================================
   * C5：resolveClientIp 忽略伪造的最左 XFF
   * ==================================================================== */
  {
    const req = (remoteAddress, xff) => ({ socket: { remoteAddress }, headers: xff ? { "x-forwarded-for": xff } : {} });
    assert.equal(
      standalone.resolveClientIp(req("127.0.0.1", "1.2.3.4, 203.0.113.9"), true),
      "203.0.113.9",
      "必须取最右侧（代理追加）条目，忽略客户端伪造的最左侧",
    );
    assert.equal(
      standalone.resolveClientIp(req("198.51.100.7", "1.2.3.4"), true),
      "198.51.100.7",
      "socket 对端不是可信代理时一律用 socket 地址",
    );
    assert.equal(standalone.resolveClientIp(req("127.0.0.1", "1.2.3.4"), false), "127.0.0.1", "未开启 trustProxy 时不采信 XFF");
    assert.equal(standalone.resolveClientIp(req("10.0.0.5", "1.2.3.4, 203.0.113.9"), true), "203.0.113.9", "私网反代同样取最右侧");
    console.log("[audit-batch2] C5 passed (XFF spoofing ignored: rightmost entry + trusted proxy only)");
  }

  /* ======================================================================
   * C6 / C7：密钥定向窃取（Vault Key 复用与 baseUrl 变更）
   * ==================================================================== */
  {
    // C6/C7 走本地模式（未启用访问令牌）：远程模式下回环目标本就被禁止，会掩盖密钥复用判定
    auth.resetAuthGuard();
    assert.equal(router.sameProviderEndpoint("https://api.example.com/v1/", "https://api.example.com/v1"), true);
    assert.equal(router.sameProviderEndpoint("https://api.example.com/v1", "http://api.example.com/v1"), false, "协议必须一致");
    assert.equal(router.sameProviderEndpoint("https://evil.example.com/v1", "https://api.example.com/v1"), false);
    assert.equal(router.sameProviderEndpoint("https://api.example.com:8443/v1", "https://api.example.com/v1"), false, "端口必须一致");

    const created = await aiStore.createAiProfile({
      id: "prof_batch2",
      name: "Batch2 Profile",
      protocol: "openai_chat",
      baseUrl: "http://127.0.0.1:59998/v1",
      model: "mock-model",
      contextWindow: 128000,
      maxOutputTokens: 4096,
      capabilities: { streaming: true, structuredOutput: "json_object", promptCaching: "none", reasoning: false, vision: false },
      allowLocalhost: true,
      apiKey: "sk-batch2-saved-key",
      setAsDefault: false,
    });
    const profileId = created.profiles.find((item) => item.id === "prof_batch2")?.id;
    assert.ok(profileId, "档位必须创建成功");
    assert.equal(aiStore.getProfileCredentials(profileId).apiKey, "sk-batch2-saved-key", "前置：Vault 里确实有密钥");

    // C6：换 baseUrl 复用已存 Key 必须被拒绝（且不得发出任何请求）
    await assert.rejects(
      () => router.listAdhocModels({ protocol: "openai_chat", baseUrl: "http://127.0.0.1:59996/v1", profileId, allowLocalhost: true }),
      (error) => error?.code === "PROFILE_BASE_URL_MISMATCH" && error.status === 400,
    );
    await assert.rejects(
      () => router.listAdhocModelCatalog({ protocol: "openai_chat", baseUrl: "http://127.0.0.1:59996/v1", profileId, allowLocalhost: true }),
      (error) => error?.code === "PROFILE_BASE_URL_MISMATCH",
      "目录接口不得把安全裁决降级成 fallback",
    );
    console.log("[audit-batch2] C6 passed (vault key is never reused for a different baseUrl)");

    // C7：改 baseUrl 且未重填 Key → 旧密钥必须被清除
    await aiStore.patchAiProfiles({ profile: { id: profileId, baseUrl: "http://127.0.0.1:59997/v1" } });
    assert.equal(aiStore.getProfileCredentials(profileId).apiKey, "", "改地址未重填 Key 时不得保留旧密钥");
    console.log("[audit-batch2] C7 passed (changing baseUrl without a new key clears the vault entry)");
  }

  /* ======================================================================
   * C8：Zip Bomb 头字段绕过 + XML 码点边界
   * ==================================================================== */
  {
    // 正常 ZIP 仍可读取（手写解析器没有破坏兼容性）
    const sane = buildZip({ name: "a.txt", method: 0, compressed: Buffer.from("hello", "utf8"), declaredUncompressed: 5 });
    const ok = archive.readZipArchive(sane, { allow: () => true });
    assert.equal(ok.entries.length, 1);
    assert.equal(new TextDecoder().decode(ok.entries[0].bytes), "hello");

    // 伪造 originalSize=100，实际膨胀到 33MB（> MAX_IMPORT_ENTRY=32MB）
    const payload = deflateRawSync(Buffer.alloc(33 * 1024 * 1024, 0x41));
    const bomb = buildZip({ name: "bomb.txt", method: 8, compressed: payload, declaredUncompressed: 100 });
    assert.ok(payload.length < 200 * 1024, "压缩后必须很小，证明靠头字段判定会完全失效");
    assert.throws(
      () => archive.readZipArchive(bomb, { allow: () => true }),
      (error) => error instanceof ImportError && error.status === 413,
      "伪造小 originalSize 的 Zip Bomb 必须被实际字节数拦截",
    );
    // 不被 allow() 放行的条目一律不解压，连炸弹都没有机会进内存
    assert.throws(
      () => archive.readZipArchive(bomb, { allow: (name) => name !== "bomb.txt" }),
      (error) => error instanceof ImportError && error.code === "IMPORT_EMPTY",
      "被过滤掉的条目根本不会被解压",
    );
    console.log("[audit-batch2] C8a passed (forged originalSize zip bomb rejected with 413)");

    assert.equal(xml.decodeXmlEntities("&#x110000;"), "", "越界码点必须被丢弃而不是抛 RangeError");
    assert.equal(xml.decodeXmlEntities("&#1114112;"), "");
    assert.equal(xml.decodeXmlEntities("&#xD800;"), "", "代理项码点必须被丢弃");
    assert.equal(xml.decodeXmlEntities("&#99999999999;"), "");
    assert.equal(xml.decodeXmlEntities("&amp;&#x41;"), "&A", "合法实体仍必须正常解码");
    console.log("[audit-batch2] C8b passed (out-of-range / surrogate XML code points never throw)");
  }

  console.log("[audit-batch2] ALL GROUPS PASSED");
} catch (error) {
  failed = true;
  console.error("[audit-batch2] FAILED:", error);
} finally {
  try { auth.resetAuthGuard(); } catch { /* best effort */ }
  try { closeDatabase?.(); } catch { /* best effort */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  delete process.env.YANFIELD_DB_PATH;
  delete process.env.YANFIELD_IN_DSH;
  delete process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST;
}
process.exitCode = failed ? 1 : 0;
