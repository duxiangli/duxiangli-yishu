/**
 * Desktop smoke test: boots Electron in a temp data dir, verifies the local
 * server, OS-bound key encryption through the repository, staged-backup
 * handoff, and the single-instance lock (second launch must be blocked).
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import electronPath from "electron"
import assert from "node:assert/strict"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-desktop-"))
const dbPath = path.join(dir, "desktop.db")
const main = path.join(root, "dist", "desktop", "main.cjs")
const env = {
  ...process.env,
  YANFIELD_DB_PATH: dbPath,
  YANFIELD_PORT: "0",
  YANFIELD_PORTABLE_DIR: path.join(dir, "portable"),
  YANFIELD_PORTABLE_MARKER: path.join(dir, "portable-mode.json"),
  YANFIELD_UPDATE_CHECK_DELAY_MS: "0",
  DEEPSEEK_API_KEY: "",
}

const child = spawn(electronPath, [main, "--yanfield-smoke"], { env, stdio: ["ignore", "pipe", "pipe"] })
let stdout = ""
let stderr = ""
child.stdout.on("data", (chunk) => { stdout += String(chunk) })
child.stderr.on("data", (chunk) => { stderr += String(chunk) })

let failed = false
try {
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve(-1) }, 120000)
    child.on("exit", (value) => { clearTimeout(timer); resolve(value ?? -1) })
  })
  let result = null
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const parsed = JSON.parse(line)
      if (parsed.event === "yanfield-desktop-smoke") result = parsed
    } catch { /* log lines */ }
  }
  if (!result) console.error(stdout)
  assert.equal(code, 0, `Electron smoke exited ${code}\n${stdout}\n${stderr}`)
  assert.ok(result, "missing desktop smoke result")
  assert.equal(result.ok, true, `desktop smoke failed: ${JSON.stringify(result)}`)
  assert.equal(result.codecRoundtrip, true, "key codec roundtrip failed")
  assert.equal(result.encryptedAtRest, true, "key was not encrypted at rest")
  assert.equal(result.keyStorage, result.encryptionAvailable ? "os" : "local")
  assert.equal(result.secretStorageMode, result.encryptionAvailable ? "os_keychain" : "local_encrypted_vault")
  if (process.platform !== "linux") assert.equal(result.encryptionAvailable, true, "OS key encryption is unavailable")
  assert.equal(result.stagedRoundtrip, true, "staged backup roundtrip failed")
  assert.equal(result.secondInstanceBlocked, true, "second instance was not blocked")
  assert.equal(result.portableMigration, true, "portable migration failed")
  assert.equal(result.portableAssets, true, "portable asset migration failed")
  assert.equal(result.portableDatabaseClean, true, "portable snapshot contains a plaintext key")
  assert.equal(result.autoCheckUpdates, false, "auto update must default off")
  assert.equal(result.autoUpdateSchedulerArmed, false, "default update scheduler must not be armed")
  assert.equal(result.updateCheckCalls, 0, "default startup must not call the updater")
  assert.equal(result.noEnglishMenu, true, "native English File/Edit/View/Help menu must be removed")
  assert.equal(result.editShortcutsPresent, true, "edit shortcuts must remain registered")
  assert.equal(result.menuBarHiddenOnWin, true, "Windows menu bar must remain hidden")
  assert.equal(result.titlebarOverlayIpc, true, "titleBarOverlay IPC must validate and apply light/dark themes")
  assert.equal(result.titlebarAttrMatch, true, "data-desktop-titlebar=overlay must be set on win32")
  assert.equal(result.headerClearance1440, true, "editor header buttons must clear right 138px window controls at 1440px")
  assert.equal(result.headerClearance960, true, "editor header buttons must clear right 138px window controls at 960px")
  assert.equal(result.titlebarConsoleErrors, 0, "zero console errors during desktop titlebar smoke")
  console.log(`[yanfield] desktop smoke ok (Electron ${result.electron} / Node ${result.node}, encryption=${result.encryptionAvailable}, titleBarOverlay=ok, clearance 960/1440=ok, zero silent update checks)`)
} catch (error) {
  failed = true
  console.error("[yanfield] desktop smoke FAILED:", error.message)
  if (stderr) console.error(stderr)
} finally {
  child.kill()
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
if (failed) process.exit(1)
