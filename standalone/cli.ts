/**
 * Plain standalone CLI entry. Kept separate from server.ts so the desktop
 * shell can import startLocalServer() without accidentally auto-running the
 * CLI (Electron bundles its main as CJS).
 */
import { startLocalServer } from "./server"

const rawPort = Number(process.env.YANFIELD_PORT ?? "4780")
const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 4780

let localServer: Awaited<ReturnType<typeof startLocalServer>> | undefined
let closing: Promise<void> | undefined

startLocalServer({ port }).then((server) => {
  localServer = server
}).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`[yanfield] 端口 ${port} 已被占用：可能已有一个易书独立版在运行。可设置 YANFIELD_PORT 换一个端口。`)
  } else {
    console.error("[yanfield] 本地服务启动失败：", error.message)
  }
  process.exit(1)
})

const shutdown = () => {
  if (closing) return
  closing = (async () => {
    try {
      await localServer?.close()
    } finally {
      process.exit(0)
    }
  })()
  setTimeout(() => process.exit(0), 5000).unref()
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
