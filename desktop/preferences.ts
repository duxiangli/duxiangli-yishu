import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DEFAULT_DESKTOP_UPDATE_PREFERENCES, parseDesktopUpdatePreferences, type DesktopUpdatePreferences } from "./update-policy";
import { parseDesktopCloudSettings, serializeDesktopCloudSettings, type DesktopCloudSettings } from "./cloud-config";

/**
 * 桌面端偏好文件：根级保留原有的更新偏好（旧文件形态不变），
 * 云端中枢连接配置放在同级 cloud 字段里，两者互不覆盖。
 */
export interface DesktopPreferences {
  update: DesktopUpdatePreferences;
  cloud: DesktopCloudSettings;
}

export function desktopPreferencesPath(userDataDirectory: string): string {
  return path.join(userDataDirectory, "desktop-preferences.json");
}

function readRaw(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function readDesktopPreferences(file: string): DesktopPreferences {
  const raw = readRaw(file);
  return { update: parseDesktopUpdatePreferences(raw), cloud: parseDesktopCloudSettings(raw.cloud) };
}

/** Write through a same-directory temporary file so a crash cannot leave partial JSON. */
export function writeDesktopPreferences(file: string, preferences: DesktopPreferences): void {
  const raw = readRaw(file);
  const next = {
    ...raw,
    ...parseDesktopUpdatePreferences(preferences.update),
    cloud: serializeDesktopCloudSettings(preferences.cloud),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* renamed already */ }
  }
}

/** 兼容旧调用：只读写更新偏好，云端配置原样保留。 */
export function readDesktopUpdatePreferences(file: string): DesktopUpdatePreferences {
  return readDesktopPreferences(file).update;
}

export function writeDesktopUpdatePreferences(file: string, preferences: DesktopUpdatePreferences): void {
  const current = readDesktopPreferences(file);
  writeDesktopPreferences(file, { update: preferences, cloud: current.cloud });
}

export { DEFAULT_DESKTOP_UPDATE_PREFERENCES };
