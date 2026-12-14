import os from "node:os";
import path from "node:path";

/** 库文件名（各平台一致，方便跨平台搬库与排错）。 */
export const DB_FILE_NAME = "yanfield.db";

/*
 * 三个平台的数据目录是硬约定，改了等于用户既有书稿库「消失」：
 *   win32  → %APPDATA%\Yanfield（没有 APPDATA 时用 ~/AppData/Roaming）
 *   darwin → ~/Library/Application Support/Yanfield
 *   其他   → $XDG_DATA_HOME/yanfield，未设置时 ~/.local/share/yanfield
 *
 * 拼路径必须用对应平台实现：win32 段用 path.win32，其余用 path.posix，
 * 否则在非 Windows 上跑 win32 分支会得到反斜杠混排的怪路径。
 */

const WINDOWS_APPDATA_PARTS = ["AppData", "Roaming"];
const WINDOWS_DATA_DIR_NAME = "Yanfield";
const MAC_DATA_DIR_PARTS = ["Library", "Application Support", "Yanfield"];
const XDG_FALLBACK_PARTS = [".local", "share"];
const XDG_DATA_DIR_NAME = "yanfield";

function windowsDataDir(env, home) {
  const appData = env.APPDATA || path.win32.join(home, ...WINDOWS_APPDATA_PARTS);
  return path.win32.join(appData, WINDOWS_DATA_DIR_NAME);
}

function macDataDir(_env, home) {
  return path.posix.join(home, ...MAC_DATA_DIR_PARTS);
}

function unixDataDir(env, home) {
  const root = env.XDG_DATA_HOME || path.posix.join(home, ...XDG_FALLBACK_PARTS);
  return path.posix.join(root, XDG_DATA_DIR_NAME);
}

const DATA_DIR_BUILDERS = { win32: windowsDataDir, darwin: macDataDir };

function builderFor(platform) {
  return DATA_DIR_BUILDERS[platform] ?? unixDataDir;
}

/**
 * 操作系统约定的用户数据目录。
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {NodeJS.Platform} [platform]
 * @param {string} [home]
 * @returns {string}
 */
export function defaultDataDir(env = process.env, platform = process.platform, home = os.homedir()) {
  return builderFor(platform)(env, home);
}

/**
 * 数据库文件绝对路径：`YANFIELD_DB_PATH` 优先（相对路径按进程工作目录解析），
 * 否则落在系统数据目录——不管从哪个目录启动，读写的都是同一个库。
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {NodeJS.Platform} [platform]
 * @param {string} [home]
 * @returns {string}
 */
export function resolveDbPath(env = process.env, platform = process.platform, home = os.homedir()) {
  const custom = env.YANFIELD_DB_PATH?.trim();
  if (custom) return path.resolve(custom);
  const joinForPlatform = platform === "win32" ? path.win32.join : path.posix.join;
  return joinForPlatform(defaultDataDir(env, platform, home), DB_FILE_NAME);
}
