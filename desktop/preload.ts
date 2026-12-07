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
})
