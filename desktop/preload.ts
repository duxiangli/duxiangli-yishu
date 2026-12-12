const { contextBridge, ipcRenderer } = require("electron")

const desktopTitlebarMode = process.platform === "win32" ? "overlay" : "native"

contextBridge.exposeInMainWorld("yanfieldDesktop", {
  desktopTitlebarMode,
  getInfo: () => ipcRenderer.invoke("yanfield:get-info"),
  setPortable: (enabled: boolean) => ipcRenderer.invoke("yanfield:set-portable", Boolean(enabled)),
  setAutoCheckUpdates: (enabled: boolean) => ipcRenderer.invoke("yanfield:set-auto-check-updates", Boolean(enabled)),
  checkForUpdates: () => ipcRenderer.invoke("yanfield:check-for-updates"),
  setTitleBarOverlay: (options: { color: string; symbolColor: string; height?: number }) =>
    ipcRenderer.invoke("yanfield:set-titlebar-overlay", options),
  // 云端中枢桥接：主进程只在本机回环源或已配置 hubUrl 的精确源响应这些 IPC。
  cloud: {
    getState: () => ipcRenderer.invoke("yanfield:cloud:get-state"),
    saveConfig: (input: unknown) => ipcRenderer.invoke("yanfield:cloud:save-config", input ?? {}),
    testConnection: (input: unknown) => ipcRenderer.invoke("yanfield:cloud:test-connection", input ?? {}),
    setMode: (mode: string) => ipcRenderer.invoke("yanfield:cloud:set-mode", mode),
    mirrorNow: () => ipcRenderer.invoke("yanfield:cloud:mirror-now"),
    openMirrorDirectory: () => ipcRenderer.invoke("yanfield:cloud:open-mirror-directory"),
    getPairing: () => ipcRenderer.invoke("yanfield:cloud:get-pairing"),
    retryConnection: () => ipcRenderer.invoke("yanfield:cloud:retry-connection"),
    switchToLocal: () => ipcRenderer.invoke("yanfield:cloud:switch-to-local"),
  },
})
