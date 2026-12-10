/** M4.3 smoke: universe/map/item/moodboard APIs, asset safety, and asset-aware backups. */
import http from "node:http"
import { createHash } from "node:crypto"
import { mkdtemp, rm, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { gzipSync, gunzipSync } from "node:zlib"
import assert from "node:assert/strict"

const EXPECTED_SCHEMA_VERSION = 19 // 对齐 src/yanfield/lib/db/index.ts SCHEMA_VERSION
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-m43-"))
const dbPath = path.join(dir, "m43.db")
const mock = http.createServer((_req, res) => { res.statusCode = 404; res.end("not found") })
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve))
const child = spawn(process.execPath, [path.join(root, "dist", "standalone", "server.mjs")], {
  env: { ...process.env, YANFIELD_DB_PATH: dbPath, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "" },
  stdio: ["ignore", "pipe", "pipe"],
})
let stdout = ""
let stderr = ""
child.stdout.on("data", (chunk) => { stdout += String(chunk) })
child.stderr.on("data", (chunk) => { stderr += String(chunk) })
const ready = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`M4.3 server not ready\n${stdout}\n${stderr}`)), 30000)
  const check = () => {
    for (const line of stdout.split(/\r?\n/)) {
      try {
        const parsed = JSON.parse(line)
        if (parsed.event === "yanfield-standalone-ready") { clearTimeout(timer); resolve(parsed); return }
      } catch { /* log line */ }
    }
  }
  child.stdout.on("data", check)
  check()
})
const base = `${ready.url}/yanfield/api`
const authHeaders = { "x-yanfield-token": ready.token }
const call = async (route, { method = "GET", body, raw = false } = {}) => {
  const response = await fetch(base + route, {
    method,
    headers: { ...authHeaders, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (raw) return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers }
  const text = await response.text()
  let data = text
  if (text.startsWith("{") || text.startsWith("[")) {
    try { data = JSON.parse(text) } catch { data = text }
  }
  return { status: response.status, data, text }
}
const post = async (route, body) => {
  const result = await call(route, { method: "POST", body })
  if (result.status < 200 || result.status >= 300) throw new Error(`${route} ${result.status}: ${result.text}`)
  return result.data
}
const patch = async (route, body) => {
  const result = await call(route, { method: "PATCH", body })
  if (result.status < 200 || result.status >= 300) throw new Error(`${route} ${result.status}: ${result.text}`)
  return result.data
}
const get = async (route) => {
  const result = await call(route)
  if (result.status !== 200) throw new Error(`${route} ${result.status}: ${result.text}`)
  return result.data
}
const del = async (route) => {
  const result = await call(route, { method: "DELETE" })
  if (result.status !== 200) throw new Error(`${route} ${result.status}: ${result.text}`)
  return result.data
}
const backupHeader = Buffer.from("YANFIELD-1\n")
const decodeManifest = (bytes) => JSON.parse(gunzipSync(bytes.subarray(backupHeader.length)).toString("utf8"))
const encodeManifest = (value) => Buffer.concat([backupHeader, gzipSync(Buffer.from(JSON.stringify(value)))])
const exportBackup = async (scope, novelIds) => {
  const result = await call("/backup/export", { method: "POST", body: { scope, novelIds } , raw: true })
  if (result.status !== 200) throw new Error(`backup export ${result.status}`)
  return result.bytes
}
const importBackup = async (bytes, mode, novelIds = [], password = "") => {
  const form = new FormData()
  form.append("file", new Blob([bytes]), "m43.yanfield")
  form.append("password", password)
  form.append("mode", mode)
  form.append("fingerprint", createHash("sha256").update(bytes).digest("hex"))
  for (const id of novelIds) form.append("novelId", id)
  const response = await fetch(`${base}/backup/import`, { method: "POST", headers: { ...authHeaders, "x-yanfield-backup": "1" }, body: form })
  const text = await response.text()
  return { status: response.status, data: text.startsWith("{") ? JSON.parse(text) : text }
}

let failed = false
try {
  const system = await get("/system")
  assert.equal(system.schemaVersion, EXPECTED_SCHEMA_VERSION)
  const novelA = await post("/novels", { title: "M4.3 Book A" })
  const novelB = await post("/novels", { title: "M4.3 Book B" })
  const volumeA = await post("/volumes", { novelId: novelA.id, title: "Volume A" })
  const chapterA1 = await post("/chapters", { novelId: novelA.id, volumeId: volumeA.id, title: "A1", content: "<p>one</p>" })
  const chapterA2 = await post("/chapters", { novelId: novelA.id, volumeId: volumeA.id, title: "A2", content: "<p>two</p>" })
  const chapterB = await post("/chapters", { novelId: novelB.id, title: "B1" })
  const characterA = await post("/characters", { novelId: novelA.id, name: "Hero A" })
  const characterB = await post("/characters", { novelId: novelB.id, name: "Hero B" })
  const locationA = await post("/locations", { novelId: novelA.id, name: "Harbor", summary: "A harbor" })
  const itemWorld = await post("/world", { novelId: novelA.id, title: "Compass", category: "item", summary: "A compass" })

  const universe = await post("/universes", { name: "M4.3 Universe", description: "Shared world", rules: ["Magic has a cost"] })
  await post(`/universes/${universe.id}/members`, { novelId: novelA.id, note: "primary" })
  await post(`/universes/${universe.id}/members`, { novelId: novelB.id, note: "related" })
  assert.equal((await call(`/universes/${universe.id}/members`, { method: "POST", body: { novelId: novelA.id } })).status, 400)
  const entity = await post("/universe-entities", { universeId: universe.id, kind: "character", name: "Shared Hero", summary: "A shared hero", details: { characterId: characterA.id }, sourceNovelId: novelA.id, sourceEntityId: characterA.id })
  assert.equal((await call("/universe-entities", { method: "POST", body: { universeId: universe.id, kind: "character", name: "Bad", sourceNovelId: novelA.id } })).status, 400)
  assert.equal((await call("/universe-entities", { method: "POST", body: { universeId: universe.id, kind: "character", name: "Bad", sourceNovelId: novelB.id, sourceEntityId: characterA.id } })).status, 400)
  const staleUniverse = await patch(`/universes/${universe.id}`, { description: "Updated", expectedUpdatedAt: universe.updatedAt })
  assert.equal((await call(`/universes/${universe.id}`, { method: "PATCH", body: { description: "Stale", expectedUpdatedAt: universe.updatedAt } })).status, 409)

  const mapA = await post("/map-locations", { novelId: novelA.id, name: "Harbor node", sourceLocationId: locationA.id, x: 100, y: 120 })
  const mapChild = await post("/map-locations", { novelId: novelA.id, parentId: mapA.id, name: "Dock", x: 220, y: 180 })
  const mapShared = await post("/map-locations", { universeId: universe.id, name: "Shared harbor", x: 300, y: 200 })
  const mapB = await post("/map-locations", { novelId: novelB.id, name: "B private", x: 50, y: 50 })
  assert.equal((await call("/map-locations", { method: "POST", body: { novelId: novelA.id, parentId: mapShared.id, name: "Bad parent" } })).status, 400)
  assert.equal((await call(`/map-locations/${mapA.id}`, { method: "PATCH", body: { parentId: mapChild.id } })).status, 400)
  assert.equal((await call("/map-locations", { method: "POST", body: { novelId: novelA.id, universeId: universe.id, name: "Bad scope" } })).status, 400)
  assert.equal((await call("/map-locations", { method: "POST", body: { novelId: novelA.id, name: "Bad point", x: 9999, y: 0 } })).status, 400)
  const movedMap = await patch(`/map-locations/${mapA.id}`, { x: 140, y: 160, expectedUpdatedAt: mapA.updatedAt })
  assert.equal(movedMap.x, 140)

  const migration = await post("/migrations", { novelId: novelA.id, characterId: characterA.id, chapterId: chapterA2.id, fromLocationId: mapA.id, toLocationId: mapShared.id, storyTime: "Day 2", note: "By sea" })
  assert.equal((await call("/migrations", { method: "POST", body: { novelId: novelA.id, characterId: characterB.id, toLocationId: mapA.id } })).status, 400)
  assert.equal((await call("/migrations", { method: "POST", body: { novelId: novelA.id, characterId: characterA.id, toLocationId: mapB.id } })).status, 400)
  assert.equal((await call("/migrations", { method: "POST", body: { novelId: novelA.id, characterId: characterA.id } })).status, 400)
  const migrations = await get(`/migrations?novelId=${novelA.id}`)
  assert.equal(migrations.items[0].id, migration.id)

  const item = await post("/items", { novelId: novelA.id, sourceWorldId: itemWorld.id, name: "Compass", description: "Points home", tags: ["tool"] })
  assert.equal((await call("/items", { method: "POST", body: { novelId: novelB.id, name: "Bad source", sourceWorldId: itemWorld.id } })).status, 400)
  const ledger = await post("/item-ledger", { novelId: novelA.id, itemId: item.id, chapterId: chapterA1.id, actorCharacterId: characterA.id, holderCharacterId: characterA.id, action: "acquired", state: "intact", storyTime: "Day 1" })
  assert.equal((await call("/item-ledger", { method: "POST", body: { novelId: novelA.id, itemId: item.id, action: "acquired", holderCharacterId: characterB.id } })).status, 400)
  assert.equal((await call("/item-ledger", { method: "POST", body: { novelId: novelA.id, itemId: item.id, action: "invalid" } })).status, 400)
  assert.equal((await get(`/item-ledger?novelId=${novelA.id}`)).items[0].id, ledger.id)
  assert.equal((await call(`/items/${item.id}`, { method: "DELETE" })).status, 400)

  const board = await post("/moodboards", { novelId: novelA.id, title: "M4.3 Moodboard", description: "Visual references" })
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64")
  const asset = await post("/assets", { novelId: novelA.id, name: "pixel.png", mime: "image/png", dataBase64: png.toString("base64"), width: 999, height: 999 })
  assert.equal(asset.width, 1)
  assert.equal(asset.height, 1)
  assert.match(asset.relativePath, new RegExp(`^assets/${asset.id}-[a-f0-9]{64}\\.png$`))
  assert.equal((await call("/assets", { method: "POST", body: { novelId: novelA.id, name: "fake.png", mime: "image/png", dataBase64: Buffer.from("not an image").toString("base64") } })).status, 400)
  assert.equal((await call("/assets", { method: "POST", body: { novelId: novelA.id, name: "huge.png", mime: "image/png", dataBase64: "x".repeat(7_000_001) } })).status, 400)
  const assetResponse = await call(`/assets/${asset.id}`, { raw: true })
  assert.equal(assetResponse.status, 200)
  assert.equal(assetResponse.headers.get("content-type"), "image/png")
  assert.deepEqual(assetResponse.bytes, png)
  const card = await post("/moodboard-cards", { moodboardId: board.id, assetId: asset.id, title: "Pixel", note: "first", tags: ["test"], x: 10, y: 20, width: 220, height: 180 })
  assert.equal((await call("/moodboard-cards", { method: "POST", body: { moodboardId: board.id, assetId: asset.id, width: 220.5, height: 180 } })).status, 400)
  const movedCard = await patch(`/moodboard-cards/${card.id}`, { x: 40, y: 60, expectedUpdatedAt: card.updatedAt })
  assert.equal(movedCard.x, 40)
  assert.equal((await call(`/moodboard-cards/${card.id}`, { method: "PATCH", body: { x: 50, expectedUpdatedAt: card.updatedAt } })).status, 409)

  const fullBytes = await exportBackup("all")
  const full = decodeManifest(fullBytes)
  assert.equal(full.schema, EXPECTED_SCHEMA_VERSION)
  assert.ok(full.rows.universes.some(row => row.id === universe.id))
  assert.ok(full.rows.asset_files.some(row => row.id === asset.id))
  assert.equal(full.assets.length, 1)
  assert.equal(Buffer.from(full.assets[0].dataBase64, "base64").toString("hex"), png.toString("hex"))

  const selectedBytes = await exportBackup("books", [novelA.id])
  const selected = decodeManifest(selectedBytes)
  assert.ok(selected.rows.universes.some(row => row.id === universe.id))
  assert.ok(selected.rows.universe_entities.some(row => row.id === entity.id))
  assert.ok(selected.rows.map_locations.some(row => row.id === mapShared.id))
  assert.ok(!selected.rows.map_locations.some(row => row.id === mapB.id))
  assert.ok(!selected.rows.novels.some(row => row.id === novelB.id))
  assert.equal(selected.assets.length, 1)
  const copied = await importBackup(selectedBytes, "copy", [novelA.id])
  assert.equal(copied.status, 200, JSON.stringify(copied.data))
  const novels = await get("/novels")
  const copiedNovel = novels.items.find(row => row.title === novelA.title && row.id !== novelA.id)
  assert.ok(copiedNovel)
  const universes = await get("/universes")
  const copiedUniverse = universes.items.find(row => row.id !== universe.id && row.name === universe.name)
  assert.ok(copiedUniverse)
  const copiedMembers = await get(`/universes/${copiedUniverse.id}/members`)
  assert.ok(copiedMembers.items.some(row => row.novelId === copiedNovel.id))
  const copiedEntities = await get(`/universe-entities?universeId=${copiedUniverse.id}`)
  const copiedEntity = copiedEntities.items.find(row => row.name === entity.name)
  assert.ok(copiedEntity)
  assert.notEqual(copiedEntity.sourceEntityId, entity.sourceEntityId)
  assert.equal(copiedEntity.sourceNovelId, copiedNovel.id)
  const copiedCharacters = await get(`/characters?novelId=${copiedNovel.id}`)
  const copiedCharacter = copiedCharacters.items.find(row => row.name === characterA.name)
  assert.equal(copiedEntity.details.characterId, copiedCharacter.id)
  const copiedMaps = await get(`/map-locations?universeId=${copiedUniverse.id}`)
  assert.ok(copiedMaps.items.some(row => row.name === mapShared.name))
  const copiedBoards = await get(`/moodboards?novelId=${copiedNovel.id}`)
  const copiedBoard = copiedBoards.items.find(row => row.title === board.title)
  const copiedCards = await get(`/moodboard-cards?moodboardId=${copiedBoard.id}`)
  const copiedCard = copiedCards.items.find(row => row.title === card.title)
  assert.ok(copiedCard)
  assert.notEqual(copiedCard.assetId, asset.id)
  assert.equal((await call(`/assets/${copiedCard.assetId}`, { raw: true })).status, 200)
  await del(`/moodboard-cards/${copiedCard.id}`)
  assert.equal((await call(`/assets/${copiedCard.assetId}`)).status, 404)

  const corrupt = structuredClone(full)
  corrupt.assets[0].dataBase64 = Buffer.from("tampered").toString("base64")
  const corruptPreview = await importBackup(encodeManifest(corrupt), "preview")
  assert.equal(corruptPreview.status, 200, JSON.stringify(corruptPreview.data))
  assert.ok(corruptPreview.data.blockingErrors.some(item => item.code === "BACKUP_ASSET_HASH_MISMATCH"))
  assert.equal(corruptPreview.data.assetSummary.verified, false)
  const missingPayload = structuredClone(full)
  delete missingPayload.assets
  const missingPreview = await importBackup(encodeManifest(missingPayload), "preview")
  assert.equal(missingPreview.status, 200, JSON.stringify(missingPreview.data))
  assert.ok(missingPreview.data.blockingErrors.some(item => item.code === "BACKUP_ASSET_MISSING"))
  assert.equal(missingPreview.data.assetSummary.verified, false)

  const newerTables = ["writing_daily", "story_sandboxes", "sandbox_branches", "chapter_locks"]
  const old = structuredClone(full)
  old.schema = 13
  for (const table of newerTables) delete old.rows[table]
  const oldPreview = await importBackup(encodeManifest(old), "preview")
  assert.equal(oldPreview.status, 200, JSON.stringify(oldPreview.data))
  const oldCopy = await importBackup(encodeManifest(old), "copy", [novelA.id])
  assert.equal(oldCopy.status, 200, JSON.stringify(oldCopy.data))
  const tempBoard = await post("/moodboards", { novelId: novelA.id, title: "Temporary" })
  const tempAsset = await post("/assets", { novelId: novelA.id, name: "temporary.png", mime: "image/png", dataBase64: png.toString("base64") })
  await post("/moodboard-cards", { moodboardId: tempBoard.id, assetId: tempAsset.id, width: 220, height: 180 })
  const restored = await importBackup(fullBytes, "restore")
  assert.equal(restored.status, 200, JSON.stringify(restored.data))
  assert.ok((await get("/universes")).items.some(row => row.id === universe.id))
  assert.equal((await call(`/assets/${asset.id}`, { raw: true })).status, 200)
  assert.equal((await call(`/assets/${tempAsset.id}`)).status, 404)

  assert.equal((await call(`/characters/${characterA.id}`, { method: "DELETE" })).status, 400)
  await del(`/migrations/${migration.id}`)
  await del(`/characters/${characterA.id}`)
  await del(`/locations/${locationA.id}`)
  const entityAfterSourceDelete = await get(`/universe-entities?universeId=${universe.id}`)
  const cleared = entityAfterSourceDelete.items.find(row => row.id === entity.id)
  assert.equal(cleared.sourceNovelId, null)
  assert.equal(cleared.sourceEntityId, null)
  const mapAfterSourceDelete = await get(`/map-locations?novelId=${novelA.id}`)
  assert.equal(mapAfterSourceDelete.items.find(row => row.id === mapA.id).sourceLocationId, null)

  await unlink(path.join(dir, asset.relativePath))
  const missingAssetExport = await call("/backup/export", { method: "POST", body: { scope: "books", novelIds: [novelA.id] }, raw: true })
  assert.equal(missingAssetExport.status, 500)

  console.log(`[yanfield] M4.3 smoke ok (schema v${EXPECTED_SCHEMA_VERSION}, scoped CRUD, map cycles, asset safety, backup assets/copy/remap, v13 import)`)
} catch (error) {
  failed = true
  console.error("[yanfield] M4.3 smoke FAILED:", error.message)
  if (stderr) console.error(stderr)
} finally {
  child.kill("SIGTERM")
  await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve() }, 5000)
    child.on("exit", () => { clearTimeout(timer); resolve() })
  })
  await new Promise((resolve) => mock.close(resolve))
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
if (failed) process.exit(1)
