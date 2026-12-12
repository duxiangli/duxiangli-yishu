/**
 * 桌面端本地/云端双模式 + 自动本地镜像冷备 + 离线扫码配对回归（0 外网）。
 *
 * - Group 1: 中枢地址校验与严格限源令牌注入（非法协议被拒、第三方域名绝不泄露令牌）
 * - Group 2: 连接预检状态分流（真实阶段 1 云端服务：正确口令通过 / 错误口令 401 提示 / 不可达端口离线 / 429 限频 / TLS 错误）
 * - Group 3: 真实端到端镜像拉取与防损坏（quick_check + user_version=19、--keep 滚动清理、损坏字节流清理 .tmp 且不污染已有镜像）
 * - Group 4: 离线配对串编解码往返一致 + 纯本地 SVG 二维码（不含任何 http:// / https:// 外部资源引用）
 * - Group 5: 默认本机模式零破坏（偏好文件旧形态兼容、云端配置不落明文令牌、cloud:false 回环默认态与兜底页门禁）
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
if (!fs.existsSync(serverEntry)) {
  console.error("[desktop-cloud-sync] 缺少 dist/standalone/server.mjs：请先运行 npm run build:standalone");
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-desktop-cloud-"));

/* ------------------------------ 打包被测纯逻辑模块 ------------------------------ */

const entryPath = path.join(tmpDir, "desktop-cloud-entry.ts");
const outPath = path.join(tmpDir, "desktop-cloud-bundle.mjs");
fs.writeFileSync(
  entryPath,
  [
    `export * as cloudConfig from ${JSON.stringify(path.join(root, "desktop/cloud-config.ts"))};`,
    `export * as cloudMirror from ${JSON.stringify(path.join(root, "desktop/cloud-mirror.ts"))};`,
    `export * as preferences from ${JSON.stringify(path.join(root, "desktop/preferences.ts"))};`,
    `export * as pairing from ${JSON.stringify(path.join(root, "src/yanfield/lib/pairing.ts"))};`,
    `export * as qr from ${JSON.stringify(path.join(root, "src/yanfield/lib/qr.ts"))};`,
  ].join("\n"),
  "utf8",
);
await esbuild.build({
  entryPoints: [entryPath],
  outfile: outPath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src/yanfield") },
  logLevel: "silent",
});
const { cloudConfig, cloudMirror, preferences, pairing, qr } = await import(pathToFileURL(outPath).href);

/* ------------------------------ 服务实例工具 ------------------------------ */

function spawnServer(env) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, DEEPSEEK_API_KEY: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const exited = new Promise((resolve) => {
    child.on("exit", (code) => resolve(code));
  });
  return {
    child,
    exited,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    waitForReady(timeoutMs = 30000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`服务未在 ${timeoutMs}ms 内就绪\n${stdout}\n${stderr}`)), timeoutMs);
        const check = () => {
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith("{")) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.event === "yanfield-standalone-ready") {
                clearTimeout(timer);
                resolve(parsed);
                return;
              }
            } catch { /* not the ready line */ }
          }
        };
        child.stdout.on("data", check);
        check();
      });
    },
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}

/** 显式端口启动（45000-45899，避开 undici 禁用端口与 Windows 动态端口段），被占时自动换端口。 */
async function startServer(env, attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = 45000 + Math.floor(Math.random() * 900);
    const server = spawnServer({ ...env, YANFIELD_PORT: String(port) });
    try {
      const ready = await new Promise((resolve, reject) => {
        server.exited.then((code) => reject(new Error(`服务提前退出（code ${code}）：${server.stderr}`)));
        server.waitForReady(30000).then(resolve, reject);
      });
      return { server, ready };
    } catch (error) {
      lastError = error;
      try {
        server.child.kill("SIGTERM");
      } catch {
        /* 已退出 */
      }
      await server.exited;
    }
  }
  throw lastError;
}

async function closedPort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

let failed = false;
let hub = null;
let local = null;
try {
  // =========================================================================
  // Group 1: URL 校验与严格限源注入
  // =========================================================================
  {
    const rejected = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "ftp://hub.example.com",
      "chrome://settings",
      "//hub.example.com",
      "https://user:secret@hub.example.com",
      "https://hub.example.com/?token=leak",
      "https://hub.example.com/#frag",
      "not a url",
      "",
      "   ",
    ];
    for (const bad of rejected) {
      assert.equal(cloudConfig.normalizeHubUrl(bad), null, `必须拒绝非法地址 ${JSON.stringify(bad)}`);
    }
    assert.equal(cloudConfig.normalizeHubUrl(null), null, "非字符串必须被拒");
    assert.equal(cloudConfig.normalizeHubUrl(42), null, "非字符串必须被拒");

    assert.equal(cloudConfig.normalizeHubUrl("https://hub.example.com/"), "https://hub.example.com", "必须去掉末尾斜杠");
    assert.equal(cloudConfig.normalizeHubUrl("  https://hub.example.com///  "), "https://hub.example.com");
    assert.equal(cloudConfig.normalizeHubUrl("https://hub.example.com:8443/base/"), "https://hub.example.com:8443/base");
    assert.equal(cloudConfig.normalizeHubUrl("http://127.0.0.1:45000"), "http://127.0.0.1:45000");

    const hubUrl = "https://hub.example.com";
    const token = "strict-origin-token-0123456789";

    assert.equal(
      cloudConfig.shouldAttachCloudToken({ hubUrl, requestUrl: "https://hub.example.com/yanfield/api/novels" }),
      true,
      "精确匹配的中枢源必须注入",
    );
    const foreign = [
      "https://evil.example.com/yanfield/api/novels",
      "https://hub.example.com.evil.com/yanfield/api/novels",
      "https://sub.hub.example.com/yanfield/api/novels",
      "http://hub.example.com/yanfield/api/novels",
      "https://hub.example.com:8443/yanfield/api/novels",
      "https://hub.example.com./x",
      "file:///etc/passwd",
      "not a url",
      "",
    ];
    for (const target of foreign) {
      assert.equal(
        cloudConfig.shouldAttachCloudToken({ hubUrl, requestUrl: target }),
        false,
        `第三方目标绝不能注入令牌：${target}`,
      );
    }

    const own = cloudConfig.injectCloudAuthHeader({
      hubUrl,
      token,
      requestUrl: "https://hub.example.com/yanfield/api/novels",
      requestHeaders: { accept: "application/json" },
    });
    assert.equal(own.Authorization, `Bearer ${token}`, "精确匹配时必须附加 Authorization: Bearer");

    for (const target of foreign) {
      const headers = cloudConfig.injectCloudAuthHeader({
        hubUrl,
        token,
        requestUrl: target,
        requestHeaders: { accept: "application/json" },
      });
      assert.equal(
        Object.keys(headers).some((key) => key.toLowerCase() === "authorization"),
        false,
        `第三方请求不得带 Authorization：${target}`,
      );
      assert.equal(JSON.stringify(headers).includes(token), false, `第三方请求绝不能泄露令牌：${target}`);
    }

    const overridden = cloudConfig.injectCloudAuthHeader({
      hubUrl,
      token,
      requestUrl: "https://hub.example.com/x",
      requestHeaders: { authorization: "Bearer stale-value" },
    });
    assert.equal(
      Object.keys(overridden).filter((key) => key.toLowerCase() === "authorization").length,
      1,
      "已有 Authorization 必须被覆盖而不是叠加",
    );
    assert.equal(overridden.Authorization, `Bearer ${token}`);

    const localMode = cloudConfig.injectCloudAuthHeader({
      hubUrl: "",
      token,
      requestUrl: "http://127.0.0.1:4780/yanfield/api/novels",
      requestHeaders: {},
    });
    assert.equal(localMode.Authorization, undefined, "本机模式（未配置中枢）绝不注入令牌");

    // 令牌落盘：优先 safeStorage 密文；不支持时必须显式降级并标注状态。
    const osCodec = {
      available: true,
      encrypt: (value) => Buffer.from(`enc:${value}`, "utf8").toString("base64"),
      decrypt: (ciphertext) => Buffer.from(ciphertext, "base64").toString("utf8").replace(/^enc:/, ""),
    };
    const encoded = cloudConfig.encodeCloudToken(token, osCodec);
    assert.equal(encoded.tokenStorage, "os-keychain");
    assert.equal(encoded.token, undefined, "支持 safeStorage 时不得落明文");
    assert.equal(String(encoded.encryptedToken).includes(token), false, "密文里不得出现明文令牌");
    assert.equal(cloudConfig.decodeCloudToken(encoded, osCodec), token);

    const fallbackCodec = {
      available: false,
      encrypt: () => { throw new Error("safeStorage unavailable"); },
      decrypt: () => "",
    };
    const degraded = cloudConfig.encodeCloudToken(token, fallbackCodec);
    assert.equal(degraded.tokenStorage, "plaintext-fallback", "不支持 safeStorage 必须显式降级并标注状态");
    assert.equal(cloudConfig.decodeCloudToken(degraded, fallbackCodec), token);

    const foreignCodec = {
      available: true,
      encrypt: () => "",
      decrypt: () => { throw new Error("another machine key"); },
    };
    assert.equal(
      cloudConfig.decodeCloudToken(
        { tokenStorage: "os-keychain", encryptedToken: cloudConfig.CLOUD_TOKEN_ENC_PREFIX + "QUJD" },
        foreignCodec,
      ),
      "",
      "无法解密的密文必须返回空串而不是抛错",
    );

    console.log("[desktop-cloud-sync] Group 1 passed (URL validation + strict-origin token injection)");
  }

  // =========================================================================
  // Group 2: 连接预检状态分流（真实阶段 1 云端服务）
  // =========================================================================
  const token = "desktop-cloud-token-0123456789abcdef";
  hub = await startServer({
    YANFIELD_HOST: "127.0.0.1",
    YANFIELD_ACCESS_TOKEN: token,
    YANFIELD_DB_PATH: path.join(tmpDir, "hub.db"),
  });
  {
    const hubUrl = hub.ready.url;

    const okResult = await cloudConfig.testCloudConnection({ hubUrl, token });
    assert.equal(okResult.ok, true, `正确口令必须通过：${okResult.message}`);
    assert.equal(okResult.status, "ok");
    assert.match(okResult.message, /连接成功/);
    assert.equal(okResult.schemaVersion, 19, "健康检查必须报告 schema 19");

    const wrong = await cloudConfig.testCloudConnection({ hubUrl, token: "wrong-token-value-000000" });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.status, "unauthorized", "错误口令必须分流到 401 口令错误");
    assert.match(wrong.message, /口令错误/);

    const missing = await cloudConfig.testCloudConnection({ hubUrl, token: "" });
    assert.equal(missing.status, "missing-token");

    const invalid = await cloudConfig.testCloudConnection({ hubUrl: "file:///etc/passwd", token });
    assert.equal(invalid.status, "invalid-url");

    const deadPort = await closedPort();
    const unreachable = await cloudConfig.testCloudConnection({
      hubUrl: `http://127.0.0.1:${deadPort}`,
      token,
      timeoutMs: 5000,
    });
    assert.equal(unreachable.ok, false);
    assert.equal(unreachable.status, "unreachable", "不可达端口必须返回明确的离线错误");
    assert.match(unreachable.message, /地址不可达/);

    const limited = await cloudConfig.testCloudConnection({
      hubUrl: "https://hub.example.com",
      token,
      fetchImpl: async () => new Response("{}", { status: 429 }),
    });
    assert.equal(limited.status, "rate-limited", "429 必须分流到限频锁定");
    assert.match(limited.message, /限频锁定/);

    const tlsError = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }),
    });
    const tls = await cloudConfig.testCloudConnection({
      hubUrl: "https://hub.example.com",
      token,
      fetchImpl: async () => { throw tlsError; },
    });
    assert.equal(tls.status, "tls-error", "证书错误必须分流到 TLS 错误");
    assert.match(tls.message, /TLS/);

    const serialized = JSON.stringify([okResult, wrong, missing, invalid, unreachable, limited, tls]);
    assert.equal(serialized.includes(token), false, "预检结果里绝不能出现明文令牌");

    console.log("[desktop-cloud-sync] Group 2 passed (preflight status routing against a real cloud hub)");
  }

  // =========================================================================
  // Group 3: 真实端到端镜像拉取与防损坏
  // =========================================================================
  {
    const mirrorDir = path.join(tmpDir, "cloud-mirrors");
    const hubUrl = hub.ready.url;

    const first = await cloudMirror.pullCloudMirror({ hubUrl, token, mirrorDir, keepCount: 2 });
    assert.equal(first.ok, true, `镜像拉取必须成功：${first.reason}`);
    assert.equal(first.status, "ok");
    assert.equal(first.schemaVersion, 19, "镜像必须保留 user_version = 19");
    assert.match(first.file, /^yanfield-mirror-.*\.db$/, "镜像文件名必须是时间戳格式");
    assert.ok(first.sizeBytes > 0, "镜像大小必须非零");

    const inspection = cloudMirror.verifyMirrorFile(first.path);
    assert.deepEqual(inspection.quickCheck, ["ok"], "镜像必须通过 PRAGMA quick_check");
    assert.equal(inspection.userVersion, 19, "镜像必须保留 user_version = 19");

    // 滚动保留：keep=2 时拉三次只剩两份，最旧一份被清理。
    let clock = Date.parse("2026-01-01T00:00:00.000Z");
    const pulls = [];
    for (let index = 0; index < 3; index += 1) {
      clock += 60_000;
      const stamp = new Date(clock);
      pulls.push(await cloudMirror.pullCloudMirror({ hubUrl, token, mirrorDir, keepCount: 2, now: () => stamp }));
      assert.equal(pulls[index].ok, true, `第 ${index + 1} 次镜像必须成功：${pulls[index].reason}`);
    }
    const kept = cloudMirror.listMirrorFiles(mirrorDir);
    assert.equal(kept.length, 2, "必须按 mirrorKeepCount 滚动保留");
    assert.equal(kept.some((info) => info.file === first.file), false, "最旧镜像必须被清理");
    assert.ok(pulls[pulls.length - 1].removed.length >= 1, "必须报告被清理的旧镜像");

    // 损坏字节流：.tmp 必须清理，已有镜像一个字节都不能变。
    const before = cloudMirror.listMirrorFiles(mirrorDir);
    const beforeBytes = new Map(before.map((info) => [info.file, fs.readFileSync(info.path)]));
    const corrupted = await cloudMirror.pullCloudMirror({
      hubUrl,
      token,
      mirrorDir,
      keepCount: 2,
      fetchImpl: async () =>
        new Response(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    });
    assert.equal(corrupted.ok, false);
    assert.equal(corrupted.status, "verify-failed", "损坏字节流必须判定为校验失败");
    assert.equal(
      fs.readdirSync(mirrorDir).filter((name) => name.endsWith(".tmp")).length,
      0,
      "失败必须清理 .tmp 临时文件",
    );
    const after = cloudMirror.listMirrorFiles(mirrorDir);
    assert.deepEqual(
      after.map((info) => info.file).sort(),
      before.map((info) => info.file).sort(),
      "已有镜像不得被新增、覆盖或删除",
    );
    for (const info of after) {
      assert.ok(beforeBytes.get(info.file).equals(fs.readFileSync(info.path)), `已有镜像 ${info.file} 字节不得变化`);
    }

    const denied = await cloudMirror.pullCloudMirror({
      hubUrl,
      token: "wrong-token-value-000000",
      mirrorDir,
      keepCount: 2,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.status, "unauthorized", "错误令牌必须被云端拒绝");

    const badUrl = await cloudMirror.pullCloudMirror({ hubUrl: "javascript:alert(1)", token, mirrorDir });
    assert.equal(badUrl.status, "invalid-url");

    // 镜像目录里绝不能出现本机离线数据库文件。
    assert.equal(
      fs.readdirSync(mirrorDir).some((name) => name === "yanfield.db"),
      false,
      "镜像冷备不得覆盖本机离线数据库",
    );

    console.log("[desktop-cloud-sync] Group 3 passed (end-to-end mirror pull, keep pruning, corruption defense)");
  }

  // =========================================================================
  // Group 4: 离线配对串与纯本地 SVG 二维码
  // =========================================================================
  {
    const payload = { v: 1, url: "https://hub.example.com", token: "pairing-token-0123456789" };
    const encoded = pairing.encodePairing(payload);
    assert.ok(encoded.startsWith("yanfield-pair:v1:"), "配对串必须带固定前缀");
    assert.match(encoded.slice("yanfield-pair:v1:".length), /^[A-Za-z0-9_-]+$/, "载荷必须是 base64url");
    assert.deepEqual(pairing.decodePairing(encoded), payload, "配对载荷编解码必须往返一致");

    const unicode = { v: 1, url: "https://hub.example.com/base", token: "令牌-Ω-0123456789" };
    assert.deepEqual(pairing.decodePairing(pairing.encodePairing(unicode)), unicode, "含中文与符号的载荷也必须往返一致");

    const badPayloads = [
      "",
      "yanfield-pair:v2:AAAA",
      "yanfield-pair:v1:",
      "yanfield-pair:v1:!!!!",
      `yanfield-pair:v1:${Buffer.from(JSON.stringify({ v: 2, url: "https://x.example", token: "t" })).toString("base64url")}`,
      `yanfield-pair:v1:${Buffer.from(JSON.stringify({ v: 1, url: "file:///etc/passwd", token: "t" })).toString("base64url")}`,
      `yanfield-pair:v1:${Buffer.from(JSON.stringify({ v: 1, url: "https://x.example", token: "" })).toString("base64url")}`,
      "https://hub.example.com",
      null,
      42,
    ];
    for (const bad of badPayloads) {
      assert.equal(pairing.decodePairing(bad), null, `必须拒绝非法配对串 ${JSON.stringify(bad)}`);
    }

    const svg = qr.encodeQrSvg(encoded, { margin: 3, dark: "#201d18", light: "#ffffff" });
    assert.match(svg, /^<svg /, "必须是 SVG 根节点");
    assert.ok(svg.endsWith("</svg>"), "SVG 必须闭合");
    assert.match(svg, /viewBox="0 0 \d+ \d+"/, "必须带 viewBox");
    assert.match(svg, /<path fill="#201d18" d="M/, "深色模块必须用矢量路径绘制");
    assert.match(svg, /<rect x="0" y="0"/, "必须带浅色背景");
    assert.equal(/https?:\/\//i.test(svg), false, "SVG 不得包含任何 http:// / https:// 外部资源引用");
    assert.equal(/<(?:script|image|use|foreignObject|iframe)\b/i.test(svg), false, "SVG 不得引用外部资源元素");
    assert.equal(/(?:xlink:href|\shref\s*=)/i.test(svg), false, "SVG 不得带任何 href 外链");
    assert.equal(/url\(/i.test(svg), false, "SVG 不得使用 url() 外部引用");
    assert.equal(/@import/i.test(svg), false, "SVG 不得使用 @import");

    const matrix = qr.encodeQrMatrix(encoded);
    assert.equal(matrix.size, 17 + 4 * matrix.version, "矩阵边长必须等于 17 + 4 × 版本");
    assert.equal(matrix.modules.length, matrix.size);
    assert.equal(matrix.modules.every((row) => row.length === matrix.size), true);

    // 三个定位图案的左上角必须是深色模块。
    const size = matrix.size;
    for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      assert.equal(matrix.modules[y][x], true, "定位图案左上角必须为深色");
      assert.equal(matrix.modules[y + 6][x + 6], true, "定位图案右下角必须为深色");
      assert.equal(matrix.modules[y + 3][x + 3], true, "定位图案中心必须为深色");
    }

    assert.throws(() => qr.encodeQrSvg(""), /二维码/, "空内容必须抛出中文错误");

    console.log("[desktop-cloud-sync] Group 4 passed (pairing roundtrip + pure-local SVG QR)");
  }

  // =========================================================================
  // Group 5: 默认本机模式零破坏
  // =========================================================================
  {
    assert.deepEqual(
      cloudConfig.parseDesktopCloudSettings(undefined),
      { mode: "local", hubUrl: "", autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "none" },
      "未配置云端时必须默认本机离线模式",
    );
    assert.equal(
      cloudConfig.parseDesktopCloudSettings({ mode: "cloud", hubUrl: "file:///etc/passwd" }).mode,
      "local",
      "地址不合法时必须回落本机模式",
    );
    assert.equal(cloudConfig.parseDesktopCloudSettings({ mode: "cloud" }).mode, "local", "缺地址时必须回落本机模式");
    assert.equal(
      cloudConfig.parseDesktopCloudSettings({ mode: "cloud", hubUrl: "https://hub.example.com" }).mode,
      "cloud",
      "合法配置才允许进入云端模式",
    );

    const prefsFile = path.join(tmpDir, "desktop-preferences.json");
    fs.writeFileSync(prefsFile, JSON.stringify({ autoCheckUpdates: true }), "utf8");
    const legacy = preferences.readDesktopPreferences(prefsFile);
    assert.deepEqual(legacy.update, { autoCheckUpdates: true }, "旧偏好文件形态必须保持兼容");
    assert.equal(legacy.cloud.mode, "local");
    assert.equal(legacy.cloud.tokenStorage, "none");

    preferences.writeDesktopUpdatePreferences(prefsFile, { autoCheckUpdates: false });
    const afterUpdate = preferences.readDesktopPreferences(prefsFile);
    assert.deepEqual(afterUpdate.update, { autoCheckUpdates: false });
    assert.equal(afterUpdate.cloud.mode, "local", "只写更新偏好不得影响云端配置");

    preferences.writeDesktopPreferences(prefsFile, {
      update: { autoCheckUpdates: true },
      cloud: {
        ...cloudConfig.DEFAULT_DESKTOP_CLOUD_PREFERENCES,
        tokenStorage: "os-keychain",
        encryptedToken: cloudConfig.CLOUD_TOKEN_ENC_PREFIX + "QUJDRA==",
      },
    });
    const roundtrip = preferences.readDesktopPreferences(prefsFile);
    assert.equal(roundtrip.update.autoCheckUpdates, true, "写云端配置不得丢掉更新偏好");
    assert.equal(roundtrip.cloud.tokenStorage, "os-keychain");
    assert.equal(roundtrip.cloud.mode, "local", "默认必须保持本机模式");
    assert.equal(roundtrip.cloud.mirrorKeepCount, 14);
    assert.equal(roundtrip.cloud.autoMirrorOnStartup, true);
    assert.equal(fs.readFileSync(prefsFile, "utf8").includes(token), false, "偏好文件里不得出现明文令牌");

    // cloud: false 回环默认态：与原版行为 100% 一致。
    local = await startServer({ YANFIELD_DB_PATH: path.join(tmpDir, "local.db") });
    const localUrl = local.ready.url;
    assert.ok(localUrl.startsWith("http://127.0.0.1:"), "默认必须只绑定回环地址");
    assert.ok(local.ready.authUrl.includes(`token=${local.ready.token}`), "免登兼容模式必须返回带令牌地址");

    const unauth = await fetch(`${localUrl}/yanfield/api/system`);
    assert.equal(unauth.status, 401, "未带会话令牌的 API 请求必须被拒绝");
    const authed = await fetch(`${localUrl}/yanfield/api/system`, {
      headers: { "x-yanfield-token": local.ready.token },
    });
    assert.equal(authed.status, 200, "带本机会话令牌的 API 请求必须放行");
    const handoff = await fetch(local.ready.authUrl, { redirect: "manual" });
    assert.equal(handoff.status, 302, "带令牌访问首页应 302 交换会话 Cookie");

    const fallbackNoToken = await fetch(`${localUrl}/cloud-fallback.html`);
    assert.equal(fallbackNoToken.status, 401, "兜底页必须要求本机会话令牌");
    const fallbackOk = await fetch(`${localUrl}/cloud-fallback.html`, {
      headers: { "x-yanfield-token": local.ready.token },
    });
    assert.equal(fallbackOk.status, 200, "带本机会话令牌时兜底页必须可读");
    const fallbackHtml = await fallbackOk.text();
    for (const label of ["重试连接", "查看本地镜像目录", "一键切回本机离线模式"]) {
      assert.ok(fallbackHtml.includes(label), `兜底页必须提供「${label}」`);
    }
    assert.equal(/https?:\/\//i.test(fallbackHtml), false, "兜底页不得引用任何外部资源");

    const fallbackScript = await fetch(`${localUrl}/cloud-fallback.js`, {
      headers: { "x-yanfield-token": local.ready.token },
    });
    assert.equal(fallbackScript.status, 200, "兜底页脚本必须可读");

    const cloudFallback = await fetch(`${hub.ready.url}/cloud-fallback.html`);
    assert.equal(cloudFallback.status, 404, "云端部署不得暴露桌面兜底页");

    assert.equal(
      cloudConfig.injectCloudAuthHeader({ hubUrl: "", token, requestUrl: localUrl, requestHeaders: {} }).Authorization,
      undefined,
      "本机模式绝不注入云端令牌",
    );

    console.log("[desktop-cloud-sync] Group 5 passed (default local mode is a no-op vs. the loopback baseline)");
  }

  console.log("[desktop-cloud-sync] all groups passed");
} catch (error) {
  failed = true;
  console.error("[desktop-cloud-sync] FAILED:", error);
} finally {
  try { await hub?.server.stop(); } catch { /* 已退出 */ }
  try { await local?.server.stop(); } catch { /* 已退出 */ }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* Windows 下偶发句柄未释放：清理失败不影响断言结论 */
  }
}

process.exit(failed ? 1 : 0);
