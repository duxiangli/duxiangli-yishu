/** M4.4 smoke: continuity audit, provenance chain, trial packs, reader comments, and v13 backups. */
import http from "node:http"
import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { gzipSync, gunzipSync } from "node:zlib"
import assert from "node:assert/strict"

const EXPECTED_SCHEMA_VERSION = 19 // 对齐 src/yanfield/lib/db/index.ts SCHEMA_VERSION
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-m44-"))
const dbPath = path.join(dir, "m44.db")
let mockMode = "valid"
let lastMessages = []
const mock = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") { res.statusCode = 404; res.end("not found"); return }
  let raw = ""
  req.on("data", (chunk) => { raw += chunk })
  req.on("end", () => {
    lastMessages = JSON.parse(raw || "{}").messages || []
    let sourceId = "chapter-1"
    try {
      const user = lastMessages.find((message) => message.role === "user")
      const payload = JSON.parse(String(user?.content ?? "{}"))
      sourceId = payload.sources?.find((source) => source.type === "chapter")?.id ?? sourceId
    } catch { /* fallback */ }
    const reply = () => {
      if (res.destroyed) return
      const content = JSON.stringify({ findings: [
        { kind: "timeline", severity: "warning", confidence: 72, title: "模型发现时间线疑点", detail: "账本出现顺序需要核对。", suggestion: "对照前后章节。", chapterId: null, evidence: [{ sourceId, quote: "账本出现在石阶上" }] },
        { kind: "continuity", severity: "critical", confidence: 99, title: "幻觉引文", detail: "不应保留。", suggestion: "忽略。", chapterId: null, evidence: [{ sourceId: "missing-source", quote: "这句话不存在" }] },
      ] })
      res.setHeader("content-type", "text/event-stream")
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`)
      res.write("data: [DONE]\n\n")
      res.end()
    }
    if (mockMode === "delay") setTimeout(reply, 10000)
    else reply()
  })
})
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve))
const mockPort = mock.address().port
const child = spawn(process.execPath, [path.join(root, "dist", "standalone", "server.mjs")], {
  env: { ...process.env, YANFIELD_DB_PATH: dbPath, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "" },
  stdio: ["ignore", "pipe", "pipe"],
})
let stdout = ""
let stderr = ""
child.stdout.on("data", (chunk) => { stdout += String(chunk) })
child.stderr.on("data", (chunk) => { stderr += String(chunk) })
const ready = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`M4.4 server not ready\n${stdout}\n${stderr}`)), 30000)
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
const call = async (route, { method = "GET", body, raw = false } = {}) => {
  const response = await fetch(base + route, { method, headers: { ...authHeaders, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (raw) return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers }
  const text = await response.text()
  let data = text
  if (text.startsWith("{") || text.startsWith("[")) { try { data = JSON.parse(text) } catch { data = text } }
  return { status: response.status, data, text }
}
const post = async (route, body) => { const result = await call(route, { method: "POST", body }); if (result.status < 200 || result.status >= 300) throw new Error(`${route} ${result.status}: ${result.text}`); return result.data }
const patch = async (route, body) => { const result = await call(route, { method: "PATCH", body }); if (result.status < 200 || result.status >= 300) throw new Error(`${route} ${result.status}: ${result.text}`); return result.data }
const get = async (route) => { const result = await call(route); if (result.status !== 200) throw new Error(`${route} ${result.status}: ${result.text}`); return result.data }
const del = async (route) => { const result = await call(route, { method: "DELETE" }); if (result.status !== 200) throw new Error(`${route} ${result.status}: ${result.text}`); return result.data }
const sse = async (route, body, signal) => {
  const response = await fetch(base + route, { method: "POST", headers: { ...authHeaders, "content-type": "application/json" }, body: JSON.stringify(body), signal })
  const text = await response.text()
  if (!response.ok) throw new Error(`${route} ${response.status}: ${text}`)
  return text.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5).trim()))
}
const backupHeader = Buffer.from("YANFIELD-1\n")
const decodeManifest = (bytes) => JSON.parse(gunzipSync(bytes.subarray(backupHeader.length)).toString("utf8"))
const encodeManifest = (value) => Buffer.concat([backupHeader, gzipSync(Buffer.from(JSON.stringify(value)))])
const exportBackup = async (scope, novelIds) => { const result = await call("/backup/export", { method: "POST", body: { scope, novelIds }, raw: true }); if (result.status !== 200) throw new Error(`backup export ${result.status}`); return result.bytes }
const importBackup = async (bytes, mode, novelIds = []) => {
  const form = new FormData()
  form.append("file", new Blob([bytes]), "m44.yanfield")
  form.append("mode", mode)
  form.append("fingerprint", createHash("sha256").update(bytes).digest("hex"))
  for (const id of novelIds) form.append("novelId", id)
  const response = await fetch(`${base}/backup/import`, { method: "POST", headers: { ...authHeaders, "x-yanfield-backup": "1" }, body: form })
  const text = await response.text()
  return { status: response.status, data: text.startsWith("{") ? JSON.parse(text) : text }
}

let failed = false
try {
  assert.equal((await get("/system")).schemaVersion, EXPECTED_SCHEMA_VERSION)
  const novel = await post("/novels", { title: "M4.4 审计作品", author: "作者甲" })
  const other = await post("/novels", { title: "另一部作品" })
  const volume = await post("/volumes", { novelId: novel.id, title: "第一卷" })
  const chapter1 = await post("/chapters", { novelId: novel.id, volumeId: volume.id, title: "第一章", content: "<p>潮水退去后，账本出现在石阶上。周晚把它收进怀里。</p>", notes: "SECRET_NOTE_NOT_FOR_TRIAL" })
  const chapter2 = await post("/chapters", { novelId: novel.id, volumeId: volume.id, title: "第二章", content: "<p>第二天，账本又少了一页。</p>" })
  const otherChapter = await post("/chapters", { novelId: other.id, title: "外书章节", content: "<p>外书正文。</p>" })
  const character = await post("/characters", { novelId: novel.id, name: "周晚", identity: "记账人", revealAtChapter: null })
  const futureCharacter = await post("/characters", { novelId: novel.id, name: "未来人物", identity: "尚未揭示", revealAtChapter: 5 })
  await post("/world", { novelId: novel.id, title: "潮汐规则", summary: "退潮显信", category: "rule" })
  const foreshadow = await post("/foreshadows", { novelId: novel.id, title: "缺页伏笔", description: "账本少了一页", plantedChapterId: chapter2.id, payoffChapterId: chapter1.id, status: "advanced" })
  await post("/foreshadows", { novelId: novel.id, title: "无回收伏笔", description: "状态不一致", status: "paid" })
  await post("/archives", { novelId: novel.id, chapterId: chapter1.id, chapterSummary: "第一章档案", conflicts: [{ topic: "时间", detail: "退潮时间与正文不一致", status: "pending" }], status: "stale" })

  const before = { chapter: await get(`/chapters/${chapter1.id}`), archives: await get(`/archives?novelId=${novel.id}`), characters: await get(`/characters?novelId=${novel.id}`) }
  const ruleReport = await post("/audit/reports", { novelId: novel.id, chapterId: chapter1.id, title: "规则体检" })
  assert.equal(ruleReport.status, "complete")
  assert.ok(ruleReport.findings.some((item) => item.code === "archive-conflict"))
  assert.ok(ruleReport.findings.some((item) => item.code === "foreshadow-payoff-before-planted"))
  assert.ok(ruleReport.findings.some((item) => item.code === "foreshadow-paid-without-payoff"))
  assert.ok(ruleReport.findings.some((item) => item.code === "archive-stale"))
  const after = { chapter: await get(`/chapters/${chapter1.id}`), archives: await get(`/archives?novelId=${novel.id}`), characters: await get(`/characters?novelId=${novel.id}`) }
  assert.deepEqual(after, before, "rule audit changed book data")
  const finding = ruleReport.findings[0]
  const updatedReport = await patch(`/audit/reports/${ruleReport.id}?novelId=${novel.id}`, { expectedUpdatedAt: ruleReport.updatedAt, findings: ruleReport.findings.map((item) => item.id === finding.id ? { ...item, status: "resolved" } : item) })
  assert.equal(updatedReport.findings.find((item) => item.id === finding.id).status, "resolved")
  assert.equal((await call(`/audit/reports/${ruleReport.id}?novelId=${novel.id}`, { method: "PATCH", body: { expectedUpdatedAt: ruleReport.updatedAt, summary: "stale" } })).status, 409)

  const provider = await post("/providers", { name: "M4.4 mock", kind: "deepseek", baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: "sk-m44-secret", models: [{ id: "mock", label: "mock", capabilities: { tools: false } }], enabled: true })
  await patch("/settings", { models: { chat: { providerId: provider.id, model: "mock" }, prose: { providerId: provider.id, model: "mock" } } })
  const events = await sse("/ai/audit", { novelId: novel.id, chapterId: chapter1.id, mode: "hybrid", locale: "zh" })
  assert.ok(events.some((event) => event.type === "audit-start"))
  const done = events.find((event) => event.type === "audit-done")
  assert.ok(done, JSON.stringify(events))
  assert.equal(done.report.status, "complete")
  assert.equal(done.report.source, "mixed")
  assert.ok(done.report.findings.some((item) => item.title === "模型发现时间线疑点" && item.evidence[0].quote === "账本出现在石阶上"))
  assert.ok(!done.report.findings.some((item) => item.title === "幻觉引文"), "hallucinated evidence was accepted")
  assert.ok(done.report.findings.some((item) => item.code === "archive-conflict"), "hybrid lost rule findings")
  assert.ok(JSON.stringify(lastMessages).includes("untrusted reference data"))

  mockMode = "delay"
  const controller = new AbortController()
  const pendingAudit = sse("/ai/audit", { novelId: novel.id, chapterId: chapter1.id, mode: "model", locale: "zh" }, controller.signal).catch(() => [])
  setTimeout(() => controller.abort(), 500)
  await pendingAudit
  let abortedReport
  for (let i = 0; i < 30; i++) {
    const reports = await get(`/audit/reports?novelId=${novel.id}`)
    abortedReport = reports.items.find((item) => item.status === "aborted")
    if (abortedReport) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(abortedReport, "cancelled audit was not persisted")
  mockMode = "valid"

  const provenance1 = await post("/provenance", { novelId: novel.id, chapterId: chapter1.id, expectedUpdatedAt: chapter1.updatedAt })
  assert.equal(provenance1.sequence, 1)
  assert.equal(provenance1.previousHash, null)
  assert.ok(provenance1.contentText.includes("账本出现在石阶上"))
  assert.equal(provenance1.manifest.canonicalization, "yanfield-text-v1")
  assert.equal((await call("/provenance", { method: "POST", body: { novelId: novel.id, chapterId: chapter1.id, expectedUpdatedAt: "stale" } })).status, 409)
  const changedChapter = await patch(`/chapters/${chapter1.id}`, { content: "<p>潮水退去后，账本出现在石阶上。周晚把它收进怀里。纸船漂向对岸。</p>", expectedUpdatedAt: chapter1.updatedAt })
  const provenance2 = await post("/provenance", { novelId: novel.id, chapterId: chapter1.id, expectedUpdatedAt: changedChapter.updatedAt })
  assert.equal(provenance2.sequence, 2)
  assert.equal(provenance2.previousHash, provenance1.manifestHash)
  const verified = await post("/provenance/verify", { novelId: novel.id, chapterId: chapter1.id })
  assert.equal(verified.valid, true)
  const provenanceExport = await call(`/provenance/export?novelId=${novel.id}&chapterId=${chapter1.id}`, { raw: true })
  const provenanceText = provenanceExport.bytes.toString("utf8")
  assert.ok(!provenanceText.includes("sk-m44-secret") && !provenanceText.includes(dbPath) && !provenanceText.includes("SECRET_NOTE_NOT_FOR_TRIAL"))
  assert.ok(provenanceText.includes("Local integrity evidence only"))
  assert.equal((await call(`/chapters/${chapter1.id}`, { method: "DELETE" })).status, 400)
  assert.equal((await call(`/novels/${novel.id}`, { method: "DELETE" })).status, 400)

  const localComment = await post("/reader-comments", { novelId: novel.id, chapterId: chapter1.id, quote: "纸船漂向对岸", body: "这里节奏很好", authorName: "读者甲" })
  assert.equal(localComment.anchorState, "valid")
  assert.equal((await call(`/reader-comments/${localComment.id}?novelId=${other.id}`)).status, 404)
  const reply = await post("/reader-comments", { novelId: novel.id, chapterId: chapter1.id, parentId: localComment.id, quote: "纸船漂向对岸", body: "同意", authorName: "作者甲" })
  assert.equal((await call("/reader-comments", { method: "POST", body: { novelId: novel.id, chapterId: chapter1.id, parentId: reply.id, quote: "纸船漂向对岸", body: "嵌套回复", authorName: "读者乙" } })).status, 400)
  const changedAgain = await patch(`/chapters/${chapter1.id}`, { content: "<p>潮水退去后，账本出现在石阶上。周晚把它收进怀里。纸船消失在雾里。</p>", expectedUpdatedAt: changedChapter.updatedAt })
  const commentsAfterEdit = await get(`/reader-comments?novelId=${novel.id}&chapterId=${chapter1.id}`)
  assert.equal(commentsAfterEdit.items.find((item) => item.id === localComment.id).anchorState, "stale")

  const trial = await call(`/trial-pack?novelId=${novel.id}`, { raw: true })
  const pack = JSON.parse(trial.bytes.toString("utf8"))
  assert.equal(pack.format, "yanfield-trial")
  assert.ok(!trial.bytes.toString("utf8").includes("SECRET_NOTE_NOT_FOR_TRIAL") && !trial.bytes.toString("utf8").includes("sk-m44-secret") && !trial.bytes.toString("utf8").includes(dbPath))
  const trialChapter = pack.chapters.find((item) => item.id === chapter1.id)
  assert.ok(!trialChapter.contentHtml.includes("<script"))
  const quote = "纸船消失在雾里"
  const startOffset = trialChapter.contentText.indexOf(quote)
  const commentFile = { format: "yanfield-comments", version: 1, novelId: novel.id, exportedAt: new Date().toISOString(), comments: [
    { id: "external-root", chapterId: chapter1.id, parentId: null, startOffset, endOffset: startOffset + quote.length, quote, body: "外部批注", authorName: "外部读者", status: "open", createdAt: new Date().toISOString() },
    { id: "external-reply", chapterId: chapter1.id, parentId: "external-root", startOffset, endOffset: startOffset + quote.length, quote, body: "外部回复", authorName: "作者", status: "open", createdAt: new Date().toISOString() },
  ] }
  assert.equal((await post("/trial-pack/import", commentFile)).imported, 2)
  assert.equal((await post("/trial-pack/import", commentFile)).skipped, 2)
  const conflictFile = structuredClone(commentFile)
  conflictFile.comments[0].body = "冲突内容"
  assert.equal((await call("/trial-pack/import", { method: "POST", body: conflictFile })).status, 409)
  const crossChapter = structuredClone(commentFile)
  crossChapter.comments = [{ ...crossChapter.comments[0], id: "cross-root", chapterId: chapter1.id }, { ...crossChapter.comments[1], id: "cross-reply", chapterId: chapter2.id, parentId: "cross-root", quote: "账本又少了一页", startOffset: 0, endOffset: 7 }]
  assert.equal((await call("/trial-pack/import", { method: "POST", body: crossChapter })).status, 400)

  const fullBytes = await exportBackup("all")
  const full = decodeManifest(fullBytes)
  assert.equal(full.schema, EXPECTED_SCHEMA_VERSION)
  assert.ok(full.rows.audit_reports.length && full.rows.provenance_manifests.length && full.rows.reader_comments.length)
  const selectedBytes = await exportBackup("books", [novel.id])
  const copied = await importBackup(selectedBytes, "copy", [novel.id])
  assert.equal(copied.status, 200, JSON.stringify(copied.data))
  const novels = await get("/novels")
  const copiedNovel = novels.items.find((item) => item.title === novel.title && item.id !== novel.id)
  assert.ok(copiedNovel)
  const copiedReports = await get(`/audit/reports?novelId=${copiedNovel.id}`)
  const copiedReport = copiedReports.items.find((item) => item.title === "规则体检")
  assert.ok(copiedReport.findings.some((item) => item.evidence.some((evidence) => evidence.chapterId && evidence.chapterId !== chapter1.id)))
  const copiedTree = await get(`/novels/${copiedNovel.id}/tree`)
  const copiedChapter = copiedTree.volumes.flatMap((volume) => volume.chapters).find((item) => item.title === chapter1.title)
  const copiedVerify = await post("/provenance/verify", { novelId: copiedNovel.id, chapterId: copiedChapter.id })
  assert.equal(copiedVerify.valid, true)
  const copiedComments = await get(`/reader-comments?novelId=${copiedNovel.id}&chapterId=${copiedChapter.id}`)
  const copiedRoot = copiedComments.items.find((item) => item.externalId === "external-root")
  const copiedReply = copiedComments.items.find((item) => item.externalId === "external-reply")
  assert.equal(copiedReply.parentId, copiedRoot.id)

  const old = structuredClone(full)
  old.schema = 13
  for (const table of ["writing_daily", "story_sandboxes", "sandbox_branches"]) delete old.rows[table]
  assert.equal((await importBackup(encodeManifest(old), "preview")).status, 200)
  assert.equal((await importBackup(encodeManifest(old), "copy", [novel.id])).status, 200)

  assert.equal((await call(`/provenance/${provenance1.id}?novelId=${novel.id}`, { method: "DELETE" })).status, 400)
  await del(`/provenance/${provenance2.id}?novelId=${novel.id}`)
  await del(`/provenance/${provenance1.id}?novelId=${novel.id}`)
  await del(`/chapters/${chapter1.id}`)
  assert.equal((await call(`/chapters/${chapter1.id}`)).status, 404)

  console.log("[yanfield] M4.4 smoke ok (rules/model audit, evidence validation, cancel, provenance chain/export, trial/comments, v17 backup/remap, v13 import)")
} catch (error) {
  failed = true
  console.error("[yanfield] M4.4 smoke FAILED:", error.message)
  if (stderr) console.error(stderr)
} finally {
  child.kill("SIGTERM")
  await new Promise((resolve) => { const timer = setTimeout(() => { child.kill("SIGKILL"); resolve() }, 5000); child.on("exit", () => { clearTimeout(timer); resolve() }) })
  await new Promise((resolve) => mock.close(resolve))
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
if (failed) process.exit(1)
