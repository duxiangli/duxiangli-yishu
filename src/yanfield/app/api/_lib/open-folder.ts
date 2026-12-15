import { spawn } from "node:child_process";

const LAUNCHER_BY_PLATFORM: Partial<Record<NodeJS.Platform, string>> = {
  win32: "explorer.exe",
  darwin: "open",
  linux: "xdg-open",
};
const DEFAULT_LAUNCHER = "xdg-open";

/** 用系统文件管理器打开目录。只在本机运行时有效，容器或无图形环境会失败。 */
export function openFolder(dir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const launcher = LAUNCHER_BY_PLATFORM[platform] ?? DEFAULT_LAUNCHER;
  return new Promise<void>((resolve, reject) => {
    const child = spawn(launcher, [dir], { detached: true, stdio: "ignore", windowsHide: false });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
