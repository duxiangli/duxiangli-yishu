/** M5.3 smoke: provider key masking, probe/models exfiltration guards, error redaction, backups, MCP args. */
import http from "node:http"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { gzipSync, gunzipSync } from "node:zlib"
import { DatabaseSync } from "node:sqlite"
import assert from "node:assert/strict"

const EXPECTED_SCHEMA_VERSION = 19 // 对齐 src/yanfield/lib/db/index.ts SCHEMA_VERSION
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-m53-"))
const dbPath = path.join(dir, "m53.db")
const secret = "sk-security-test-1234567890"
const shortSecret = "shortkey"
let mode = "normal"
let attackerHits = 0
let originalAuth = ""
const mock = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/v1/models") {
    originalAuth = String(req.headers.authorization ?? "")
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ data: [{ id: "mock", name: "Mock" }] }))
    return
  }
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    originalAuth = String(req.headers.authorization ?? "")
    let raw = ""
    req.on("data", (chunk) => { raw += chunk })
    req.on("end", () => {
      if (mode === "leak") {
        res.statusCode = 400
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ error: { message: `invalid key ${secret}` } }))
        return
      }
      const body = JSON.parse(raw || "{}")
      if (body.stream) {
        res.setHeader("content-type", "text/event-stream")
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "pong" } }] })}\n\n`)
        res.write("data: [DONE]\n\n")
        res.end()
      } else {
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ choices: [{ message: { content: "pong" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
      }
    })
    return
  }
  res.statusCode = 404
  res.end("not found")
})
const attacker = http.createServer((_req, res) => { attackerHits++; res.end("{}") })
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve))
await new Promise((resolve) => attacker.listen(0, "127.0.0.1", resolve))
const mockBase = `http://127.0.0.1:${mock.address().port}/v1`
const attackerBase = `http://127.0.0.1:${attacker.address().port}/v1`
const child = spawn(process.execPath, [path.join(root, "dist/standalone/server.mjs")], {
  env: { ...process.env, YANFIELD_DB_PATH: dbPath, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "" },
  stdio: ["ignore", "pipe", "pipe"],
})
let stdout = ""
let stderr = ""
child.stdout.on("data", (chunk) => { stdout += String(chunk) })
child.stderr.on("data", (chunk) => { stderr += String(chunk) })
const ready = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`M5.3 server not ready\n${stdout}\n${stderr}`)), 30000)
  const check = () => {
    for (const line of stdout.split(/\r?\n/)) {
      try { const parsed = JSON.parse(line); if (parsed.event === "yanfield-standalone-ready") { clearTimeout(timer); resolve(parsed); return } } catch { /* log */ }
    }
  }
  child.stdout.on("data", check)
  check()
})
const base = `${ready.url}/yanfield/api`
const authHeaders = { "x-yanfield-token": ready.token }
const request = async (route, options = {}) => {
  const response = await fetch(base + route, { ...options, headers: { ...authHeaders, ...(options.headers ?? {}) } })
  const bytes = Buffer.from(await response.arrayBuffer())
  return { status: response.status, bytes, headers: response.headers, text: bytes.toString("utf8") }
}
const json = async (route, method = "GET", body) => {
  const result = await request(route, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
  let value = result.text
  try { value = JSON.parse(result.text) } catch { /* text */ }
  return { ...result, value }
}
const post = (route, body) => json(route, "POST", body)
const patch = (route, body) => json(route, "PATCH", body)
const backupHeader = Buffer.from("YANFIELD-1\n")
const decodeManifest = (bytes) => JSON.parse(gunzipSync(bytes.subarray(backupHeader.length)).toString("utf8"))
const exportBackup = async (body) => {
  const result = await request("/backup/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  if (result.status !== 200) throw new Error(`backup export ${result.status}: ${result.text}`)
  return result.bytes
}
const importPreview = async (bytes, password) => {
  const form = new FormData()
  form.append("file", new Blob([bytes]), "m53.yanfield")
  form.append("mode", "preview")
  if (password) form.append("password", password)
  const response = await fetch(`${base}/backup/import`, { method: "POST", headers: { ...authHeaders, "x-yanfield-backup": "1" }, body: form })
  const text = await response.text()
  return { status: response.status, value: text.startsWith("{") ? JSON.parse(text) : text }
}

let failed = false
try {
  assert.equal((await json("/system")).value.schemaVersion, EXPECTED_SCHEMA_VERSION)
  const created = await post("/providers", { name: "Security mock", kind: "deepseek", baseUrl: mockBase, apiKey: secret, models: [{ id: "mock", label: "Mock" }], enabled: true })
  assert.equal(created.status, 201, created.text)
  const provider = created.value
  assert.equal(provider.apiKey, "")
  assert.equal(provider.hasKey, true)
  assert.ok(provider.apiKeyMasked !== secret && !provider.apiKeyMasked.includes(secret))
  const listed = await json("/providers")
  assert.ok(!listed.text.includes(secret))
  assert.equal(listed.value.items.find((item) => item.id === provider.id).hasKey, true)
  const fetched = await json(`/providers/${provider.id}`)
  assert.ok(!fetched.text.includes(secret))

  const short = await post("/providers", { name: "Short key", kind: "deepseek", baseUrl: mockBase, apiKey: shortSecret, models: [{ id: "mock", label: "Mock" }], enabled: true })
  assert.equal(short.value.apiKeyMasked, "****")

  assert.equal((await post("/providers", { name: "Bad URL", kind: "deepseek", baseUrl: "https://user:pass@example.com/v1", apiKey: secret, models: [] })).status, 400)
  assert.equal((await post("/providers", { name: "Token URL", kind: "deepseek", baseUrl: "https://example.com/v1?token=leaked", apiKey: secret, models: [] })).status, 400)
  assert.equal((await patch(`/providers/${provider.id}`, { baseUrl: attackerBase })).status, 400)
  assert.equal((await patch(`/providers/${provider.id}`, { kind: "demo" })).status, 400)

  const beforeAttacker = attackerHits
  const blockedModels = await post("/providers/models", { providerId: provider.id, baseUrl: attackerBase })
  assert.equal(blockedModels.status, 400)
  assert.equal(attackerHits, beforeAttacker, "stored key was sent to a changed base URL")
  const models = await post("/providers/models", { providerId: provider.id, baseUrl: mockBase })
  assert.equal(models.status, 200, models.text)
  assert.equal(originalAuth, `Bearer ${secret}`)
  assert.ok(!models.text.includes(secret))

  mode = "leak"
  const tested = await post(`/providers/${provider.id}/test`, { model: "mock" })
  assert.equal(tested.status, 200)
  assert.equal(tested.value.ok, false)
  assert.ok(!tested.text.includes(secret), tested.text)
  assert.ok(tested.value.message.includes("[redacted]"))
  const probed = await post("/providers/probe", { providerId: provider.id, model: "mock" })
  assert.equal(probed.status, 200)
  assert.ok(!probed.text.includes(secret), "probe leaked provider API key")
  assert.equal(probed.value.provider.apiKey, "")
  assert.equal(probed.value.provider.hasKey, true)
  const unsavedProbe = await post("/providers/probe", { kind: "deepseek", name: "Unsaved", baseUrl: mockBase, apiKey: secret, models: [{ id: "mock", label: "Mock" }], model: "mock" })
  assert.equal(unsavedProbe.status, 200)
  assert.ok(!unsavedProbe.text.includes(secret), "unsaved probe echoed API key")
  mode = "normal"

  const db = new DatabaseSync(dbPath)
  const stored = db.prepare("SELECT api_key FROM providers WHERE id = ?").get(provider.id).api_key
  db.close()
  assert.equal(stored, "", "standalone must never write provider keys into SQLite")
  const vaultText = await readFile(path.join(dir, "secrets.enc.json"), "utf8")
  assert.ok(!vaultText.includes(secret), "standalone vault leaked the provider key")

  const plain = decodeManifest(await exportBackup({ scope: "all" }))
  assert.equal(plain.rows.providers.find((row) => row.id === provider.id).api_key, "")
  assert.ok(!JSON.stringify(plain).includes(secret))
  const password = "security-backup-password"
  const encryptedNoKeys = await exportBackup({ scope: "all", password, includeKeys: false })
  assert.ok(!encryptedNoKeys.includes(secret))
  const noKeyPreview = await importPreview(encryptedNoKeys, password)
  assert.equal(noKeyPreview.status, 200)
  assert.equal(noKeyPreview.value.includesKeys, false)
  const encryptedWithKeys = await exportBackup({ scope: "all", password, includeKeys: true })
  assert.ok(!encryptedWithKeys.includes(secret))
  const withKeyPreview = await importPreview(encryptedWithKeys, password)
  assert.equal(withKeyPreview.status, 200)
  assert.equal(withKeyPreview.value.includesKeys, true)
  assert.equal((await json("/backup/export", "POST", { scope: "all", includeKeys: true })).status, 400)

  const mcpSecret = "sk-mcp-security-abcdefgh"
  const mcp = { id: "secure-mcp", name: "Secure MCP", transport: "stdio", command: process.execPath, args: ["--api-key", mcpSecret, `--token=${mcpSecret}`, "--safe", "value"], enabled: false, trusted: false, allowManuscript: false, allowedTools: [], timeoutMs: 5000, maxOutputBytes: 65536 }
  assert.equal((await json("/mcp/servers", "PUT", { servers: [mcp] })).status, 200)
  const mcpBackup = decodeManifest(await exportBackup({ scope: "all" }))
  const mcpSetting = mcpBackup.rows.app_settings.find((row) => row.key === "mcpServers")
  assert.ok(!mcpSetting.value.includes(mcpSecret), "MCP secret leaked into backup")
  const backedArgs = JSON.parse(mcpSetting.value)[0].args
  assert.ok(backedArgs.includes("[redacted]"))
  assert.ok(backedArgs.includes("--safe"))

  console.log("[yanfield] M5.3 smoke ok (provider masking/probe/models exfiltration/error redaction, includeKeys matrix, MCP backup redaction, encrypted vault at rest)")
} catch (error) {
  failed = true
  console.error("[yanfield] M5.3 smoke FAILED:", error.stack ?? error.message)
  if (stderr) console.error(stderr)
} finally {
  child.kill("SIGTERM")
  await new Promise((resolve) => { const timer = setTimeout(() => { child.kill("SIGKILL"); resolve() }, 5000); child.on("exit", () => { clearTimeout(timer); resolve() }) })
  await new Promise((resolve) => mock.close(resolve))
  await new Promise((resolve) => attacker.close(resolve))
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
if (failed) process.exit(1)
