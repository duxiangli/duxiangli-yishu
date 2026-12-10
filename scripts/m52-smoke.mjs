/** M5.2 smoke: manuscript delta recording, per-book trends, goals, CSV/JSON export, and v14 backups. */
import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { gzipSync, gunzipSync } from "node:zlib"
import { DatabaseSync } from "node:sqlite"
import assert from "node:assert/strict"

const EXPECTED_SCHEMA_VERSION = 19 // 对齐 src/yanfield/lib/db/index.ts SCHEMA_VERSION
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-m52-"))
const dbPath = path.join(dir, "m52.db")
const child = spawn(process.execPath, [path.join(root, "dist/standalone/server.mjs")], {
  env: { ...process.env, YANFIELD_DB_PATH: dbPath, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "" },
  stdio: ["ignore", "pipe", "pipe"],
})
let stdout = ""
let stderr = ""
child.stdout.on("data", (chunk) => { stdout += String(chunk) })
child.stderr.on("data", (chunk) => { stderr += String(chunk) })
const ready = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`M5.2 server not ready\n${stdout}\n${stderr}`)), 30000)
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
  if (result.status < 200 || result.status >= 300) throw new Error(`${route} ${result.status}: ${result.text}`)
  return JSON.parse(result.text)
}
const post = (route, body) => json(route, "POST", body)
const patch = (route, body) => json(route, "PATCH", body)
const del = (route) => json(route, "DELETE")
const stats = (novelId, days = 14, date = today) => json(`/novels/${novelId}/stats?days=${days}&date=${date}&locale=en`)
const day = (offset) => new Date(Date.parse(`${today}T00:00:00.000Z`) + offset * 86400000).toISOString().slice(0, 10)
const today = new Date().toISOString().slice(0, 10)
const backupHeader = Buffer.from("YANFIELD-1\n")
const decodeManifest = (bytes) => JSON.parse(gunzipSync(bytes.subarray(backupHeader.length)).toString("utf8"))
const encodeManifest = (value) => Buffer.concat([backupHeader, gzipSync(Buffer.from(JSON.stringify(value)))])
const exportBackup = async (scope, novelIds) => {
  const result = await request("/backup/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope, novelIds }) })
  if (result.status !== 200) throw new Error(`backup export ${result.status}: ${result.text}`)
  return result.bytes
}
const importBackup = async (bytes, mode, novelIds = []) => {
  const form = new FormData()
  form.append("file", new Blob([bytes]), "m52.yanfield")
  form.append("mode", mode)
  form.append("fingerprint", createHash("sha256").update(bytes).digest("hex"))
  for (const id of novelIds) form.append("novelId", id)
  const result = await request("/backup/import", { method: "POST", headers: { "x-yanfield-backup": "1" }, body: form })
  return { status: result.status, data: result.text.startsWith("{") ? JSON.parse(result.text) : result.text }
}
const words = (count) => `<p>${Array.from({ length: count }, (_, index) => `w${index}`).join(" ")}</p>`

let failed = false
try {
  assert.equal((await json("/system")).schemaVersion, EXPECTED_SCHEMA_VERSION)
  const novelA = await post("/novels", { title: "统计作品 A" })
  const novelB = await post("/novels", { title: "统计作品 B" })
  const chapterA = await post("/chapters", { novelId: novelA.id, title: "A1", content: "<p>one two three</p>" })
  assert.equal((await stats(novelA.id)).todayWords, 3)
  assert.equal((await stats(novelA.id)).recordedWords, 3)
  const unchanged = await patch(`/chapters/${chapterA.id}`, { content: "<p>one two three</p>", expectedUpdatedAt: chapterA.updatedAt })
  assert.equal((await stats(novelA.id)).todayWords, 3, "identical save was counted twice")
  const changed = await patch(`/chapters/${chapterA.id}`, { content: "<p>one two three four five</p>", wordCount: 999, expectedUpdatedAt: unchanged.updatedAt })
  assert.equal(changed.wordCount, 5)
  assert.equal((await stats(novelA.id)).todayWords, 5, "client wordCount bypassed server counting")
  assert.equal((await request(`/chapters/${chapterA.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ wordCount: 9999 }) })).status, 400)
  assert.equal((await stats(novelA.id)).todayWords, 5)

  const chapterB = await post("/chapters", { novelId: novelB.id, title: "B1", content: "<p>alpha beta</p>" })
  assert.equal((await stats(novelB.id)).todayWords, 2)
  assert.equal((await stats(novelA.id)).todayWords, 5, "per-book stats leaked across novels")
  await del(`/chapters/${chapterB.id}`)
  assert.equal((await stats(novelB.id)).todayWords, 0, "deletion delta was not applied")

  const version = await post(`/chapters/${chapterA.id}/versions`, { expectedUpdatedAt: changed.updatedAt })
  const shortened = await patch(`/chapters/${chapterA.id}`, { content: "<p>one</p>", expectedUpdatedAt: changed.updatedAt })
  assert.equal((await stats(novelA.id)).todayWords, 1)
  await patch(`/chapters/${chapterA.id}/versions/${version.id}`, { expectedUpdatedAt: shortened.updatedAt })
  assert.equal((await stats(novelA.id)).todayWords, 5, "version restore delta missing")

  await post("/import/apply", { novelId: novelA.id, volumeTitle: "导入", chapters: [{ title: "Imported", content: "red green blue" }] })
  const statsA = await stats(novelA.id)
  assert.equal(statsA.todayWords, 8)
  assert.equal(statsA.totalWords, 8)
  assert.equal(statsA.distribution.count, 2)
  assert.equal(statsA.distribution.averageWords, 4)
  assert.equal((await json("/stats")).todayWords, 8, "global snapshot does not match per-book deltas")

  await patch("/settings", { dailyWordGoal: 10 })
  await patch(`/novels/${novelA.id}`, { wordGoal: 20 })
  const withGoals = await stats(novelA.id)
  assert.equal(withGoals.goal.dailyTargetWords, 10)
  assert.equal(withGoals.goal.dailyPercent, 80)
  assert.equal(withGoals.goal.totalPercent, 40)
  assert.equal(withGoals.goal.remainingWords, 12)
  assert.ok(withGoals.goal.estimatedDaysRemaining > 0)

  const novelC = await post("/novels", { title: '=1+1,"quoted"' })
  await patch(`/novels/${novelC.id}`, { wordGoal: 1000 })
  await post("/chapters", { novelId: novelC.id, title: "Short", content: words(100) })
  await post("/chapters", { novelId: novelC.id, title: "Medium", content: words(200) })
  await post("/chapters", { novelId: novelC.id, title: "Long", content: words(300) })
  const db = new DatabaseSync(dbPath)
  db.prepare("UPDATE writing_daily SET words = 0 WHERE novel_id = ? AND date = ?").run(novelC.id, today)
  const insert = db.prepare("INSERT INTO writing_daily (novel_id,date,words,created_at,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(novel_id,date) DO UPDATE SET words=excluded.words,updated_at=excluded.updated_at")
  const stamp = new Date().toISOString()
  insert.run(novelC.id, day(-1), 40, stamp, stamp)
  insert.run(novelC.id, day(-2), 20, stamp, stamp)
  insert.run(novelC.id, day(-4), 10, stamp, stamp)
  insert.run(novelC.id, day(1), 999, stamp, stamp)
  db.close()

  const statsC = await stats(novelC.id)
  assert.equal(statsC.timeZone, "UTC")
  assert.equal(statsC.todayWords, 0)
  assert.equal(statsC.weekWords, 70)
  assert.equal(statsC.monthWords, 70)
  assert.equal(statsC.recordedWords, 70)
  assert.equal(statsC.currentStreak, 2)
  assert.equal(statsC.summary.longestStreak, 2)
  assert.equal(statsC.daily.length, 14)
  assert.equal(statsC.weekly.length, 4)
  assert.equal(statsC.distribution.count, 3)
  assert.equal(statsC.distribution.averageWords, 200)
  assert.equal(statsC.distribution.medianWords, 200)
  assert.equal(statsC.distribution.maxWords, 300)
  assert.deepEqual(statsC.chapters.map((chapter) => chapter.order), [1, 2, 3])

  const jsonExport = await request(`/stats/export?novelId=${novelC.id}&format=json&days=14&date=${today}`)
  assert.equal(jsonExport.status, 200)
  assert.match(jsonExport.headers.get("content-type"), /application\/json/)
  const report = JSON.parse(jsonExport.text)
  assert.equal(report.format, "yanfield-writing-stats")
  assert.equal(report.version, 1)
  assert.equal(report.stats.recordedWords, 70)
  assert.ok(!jsonExport.text.includes(dbPath) && !jsonExport.text.includes("sk-"))

  const csvExport = await request(`/stats/export?novelId=${novelC.id}&format=csv&days=14&date=${today}`)
  assert.equal(csvExport.status, 200)
  assert.match(csvExport.headers.get("content-type"), /text\/csv/)
  assert.deepEqual([...csvExport.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
  assert.match(csvExport.text, /section,date,start,end,label,value/)
  assert.ok(csvExport.text.includes("'=1+1"), "CSV formula injection was not neutralized")
  assert.ok(!csvExport.text.includes(dbPath))

  assert.equal((await request(`/novels/${novelC.id}/stats?days=0`)).status, 400)
  assert.equal((await request(`/novels/${novelC.id}/stats?days=91`)).status, 400)
  assert.equal((await request(`/novels/${novelC.id}/stats?date=2026-02-30`)).status, 400)
  assert.equal((await request(`/stats/export?novelId=${novelC.id}&format=xml`)).status, 400)
  assert.equal((await request(`/stats/export?format=json`)).status, 400)

  const full = decodeManifest(await exportBackup("all"))
  assert.equal(full.schema, EXPECTED_SCHEMA_VERSION)
  assert.ok(full.rows.writing_daily.some((row) => row.novel_id === novelC.id && row.date === day(-1)))
  const copied = await importBackup(await exportBackup("books", [novelC.id]), "copy", [novelC.id])
  assert.equal(copied.status, 200, JSON.stringify(copied.data))
  const novels = (await json("/novels")).items
  const copiedNovel = novels.find((item) => item.title === novelC.title && item.id !== novelC.id)
  assert.ok(copiedNovel)
  assert.equal((await stats(copiedNovel.id)).recordedWords, 70)

  const old = structuredClone(full)
  old.schema = 13
  delete old.rows.writing_daily
  assert.equal((await importBackup(encodeManifest(old), "preview")).status, 200)
  assert.equal((await importBackup(encodeManifest(old), "copy", [novelC.id])).status, 200)

  console.log("[yanfield] M5.2 smoke ok (v14 per-book deltas, save/import/version/delete, trends/streak/goals, CSV/JSON safety, backup/remap, v13 import)")
} catch (error) {
  failed = true
  console.error("[yanfield] M5.2 smoke FAILED:", error.stack ?? error.message)
  if (stderr) console.error(stderr)
} finally {
  child.kill("SIGTERM")
  await new Promise((resolve) => { const timer = setTimeout(() => { child.kill("SIGKILL"); resolve() }, 5000); child.on("exit", () => { clearTimeout(timer); resolve() }) })
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
if (failed) process.exit(1)
