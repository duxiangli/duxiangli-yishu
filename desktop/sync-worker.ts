/**
 * M2 桌面后台同步 worker：本地主写不变，周期 + 手动触发双向实体同步。
 * 仅当 mode=local 且配置了中枢地址与令牌时启用；默认未配置态零行为变化。
 * 云端模式（mode=cloud）写入直达 hub，不需要本地同步。
 */
import { runSyncOnce } from "../src/yanfield/lib/sync/engine"
import { isWorkspaceMutationLocked } from "../src/yanfield/lib/workspace/mutation-lock"
import type { SyncReport } from "../src/yanfield/lib/sync/types"

export interface SyncWorkerOptions {
  getHubUrl: () => string
  getToken: () => string
  getBaselineDir: () => string
  intervalMs?: number
  startupDelayMs?: number
}

export interface SyncWorkerState {
  enabled: boolean
  running: boolean
  intervalMs: number
  lastRunAt: string | null
  lastReport: SyncReport | null
  lastError: string | null
}

export const DEFAULT_SYNC_INTERVAL_MS = 60_000
export const DEFAULT_SYNC_STARTUP_DELAY_MS = 15_000

export function createSyncWorker(opts: SyncWorkerOptions) {
  const intervalMs = opts.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS
  const startupDelayMs = opts.startupDelayMs ?? DEFAULT_SYNC_STARTUP_DELAY_MS
  let timer: ReturnType<typeof setInterval> | null = null
  let startupTimer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let lastRunAt: string | null = null
  let lastReport: SyncReport | null = null
  let lastError: string | null = null

  const enabled = () => Boolean(opts.getHubUrl() && opts.getToken())

  async function tick(): Promise<SyncReport | null> {
    if (!enabled() || running) return null
    // 整库恢复/回滚期间本地库正在被整体替换：本轮直接跳过，绝不与恢复流程抢写
    if (isWorkspaceMutationLocked()) {
      lastError = "工作区正在恢复或回滚，已跳过本轮同步"
      lastRunAt = new Date().toISOString()
      return null
    }
    running = true
    try {
      const report = await runSyncOnce({ hubUrl: opts.getHubUrl(), token: opts.getToken(), baselineDir: opts.getBaselineDir() })
      lastReport = report
      lastError = report.ok ? null : (report.errors[0]?.message ?? "sync failed")
      return report
    } catch (error) {
      lastError = String(error instanceof Error ? error.message : error).slice(0, 300)
      return null
    } finally {
      running = false
      lastRunAt = new Date().toISOString()
    }
  }

  return {
    start(): void {
      if (timer || startupTimer) return
      startupTimer = setTimeout(() => {
        startupTimer = null
        void tick()
        timer = setInterval(() => void tick(), intervalMs)
      }, startupDelayMs)
    },
    stop(): void {
      if (startupTimer) { clearTimeout(startupTimer); startupTimer = null }
      if (timer) { clearInterval(timer); timer = null }
    },
    runNow: tick,
    getState(): SyncWorkerState {
      return { enabled: enabled(), running, intervalMs, lastRunAt, lastReport, lastError }
    },
  }
}

export type SyncWorker = ReturnType<typeof createSyncWorker>
