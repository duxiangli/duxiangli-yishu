/**
 * Android 15（API 35）手势导航 AVD 一键搭建（幂等，0 外网）：
 * - 前置：system-images/android-35/google_apis/x86_64 已装（sdkmanager 斜杠语法）；
 * - 创建 yanfield_api35：1080x2340 @420dpi（贴近 S25U 19.5:9），hw.keyboard=no 保证软键盘可弹；
 * - 无窗口后台启动（-no-window -no-audio -gpu swiftshader_indirect，WHPX 加速）；
 * - 启用手势导航 overlay、动画归零，等待 boot 完成。
 * 运行：node scripts/setup-android-avd.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const sdk = process.env.ANDROID_HOME ?? path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk");
const adb = path.join(sdk, "platform-tools", "adb.exe");
const emulatorExe = path.join(sdk, "emulator", "emulator.exe");
const avdmanager = path.join(sdk, "cmdline-tools", "latest", "bin", "avdmanager.bat");
const AVD = "yanfield_api35";
const SERIAL = "emulator-5554";

const run = (cmd, args) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: cmd.endsWith(".bat") || cmd.endsWith(".cmd") });
  let out = "", err = "";
  child.stdout.on("data", (c) => { out += String(c); });
  child.stderr.on("data", (c) => { err += String(c); });
  child.on("exit", (code) => resolve({ code, out, err }));
  child.on("error", reject);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adbShell = (command) => run(adb, ["-s", SERIAL, "shell", command]);

async function main() {
  const img = path.join(sdk, "system-images", "android-35", "google_apis", "x86_64");
  if (!fs.existsSync(img)) {
    console.error("缺 system-images/android-35/google_apis/x86_64：先 sdkmanager --install 该包（斜杠语法）");
    process.exit(1);
  }
  const avdDir = path.join(os.homedir(), ".android", "avd", AVD + ".avd");
  if (!fs.existsSync(avdDir)) {
    const created = await run(avdmanager, ["create", "avd", "-n", AVD, "-k", "system-images;android-35;google_apis;x86_64", "-d", "pixel_5", "--force"]);
    if (created.code !== 0) throw new Error("avdmanager 创建失败：" + created.err + created.out);
  }
  const configPath = path.join(avdDir, "config.ini");
  const wanted = {
    "hw.lcd.width": "1080",
    "hw.lcd.height": "2340",
    "hw.lcd.density": "420",
    "hw.keyboard": "no",
    "hw.mainKeys": "no",
    "showDeviceFrame": "no",
  };
  const lines = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8").split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(wanted)) {
    const index = lines.findIndex((line) => line.startsWith(key + "="));
    if (index >= 0) lines[index] = key + "=" + value;
    else lines.push(key + "=" + value);
  }
  fs.writeFileSync(configPath, lines.join("\n"), "utf8");

  const devices = await run(adb, ["devices"]);
  if (!devices.out.includes(SERIAL + "\tdevice")) {
    const child = spawn(emulatorExe, ["-avd", AVD, "-no-window", "-no-audio", "-gpu", "swiftshader_indirect", "-no-snapshot", "-port", "5554"], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    console.log("[setup-avd] emulator 已后台启动，等待 boot…");
  } else {
    console.log("[setup-avd] emulator 已在运行");
  }
  await run(adb, ["-s", SERIAL, "wait-for-device"]);
  const deadline = Date.now() + 300000;
  for (;;) {
    const boot = await adbShell("getprop sys.boot_completed");
    if (boot.out.trim() === "1") break;
    if (Date.now() > deadline) throw new Error("boot 超时");
    await sleep(2000);
  }
  await adbShell("cmd overlay enable com.android.internal.systemui.navbar.gestural");
  const overlays = await adbShell("cmd overlay list");
  if (!/\[x\] com\.android\.internal\.systemui\.navbar\.gestural/.test(overlays.out)) {
    throw new Error("手势导航 overlay 未启用：" + overlays.out);
  }
  await adbShell("settings put global window_animation_scale 0");
  await adbShell("settings put global transition_animation_scale 0");
  await adbShell("settings put global animator_duration_scale 0");
  console.log("[setup-avd] READY：" + AVD + "（API35 手势导航 1080x2340@420dpi，boot 完成）");
}

main().catch((error) => { console.error("[setup-avd] FAILED:", error); process.exit(1); });
