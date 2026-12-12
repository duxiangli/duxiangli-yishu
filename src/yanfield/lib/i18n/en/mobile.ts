import type { TranslateValue } from "../core"

/** 移动壳（Capacitor 安卓 App）专属文案：配对引导、离线草稿、冲突处理与原生交互。 */
export const mobile: Record<string, TranslateValue> = {
  // 连接引导
  "连接云端中枢": "Connect to your cloud hub",
  "手机端需要先接入你的云端中枢，才能打开书架与稿件。": "The mobile app must connect to your cloud hub before the library and manuscripts can open.",
  "扫码配对": "Scan to pair",
  "粘贴配对口令": "Paste pairing code",
  "手动输入": "Enter manually",
  "把桌面端「云端中枢」设置里的配对二维码放进取景框中央。": "Hold the pairing QR code from the desktop Cloud hub settings in the center of the viewfinder.",
  "扫码中…": "Scanning…",
  "开始扫码": "Start scanning",
  "配对串": "Pairing string",
  "一键粘贴": "Paste",
  "解析并连接": "Parse and connect",
  "中枢地址": "Hub address",
  "连接": "Connect",
  "连接中…": "Connecting…",
  "中枢地址必须以 http:// 或 https:// 开头": "The hub address must start with http:// or https://",
  "请先填写中枢地址与访问令牌": "Enter the hub address and access token first",
  "访问令牌至少需要 16 位": "The access token must be at least 16 characters",
  "配对串格式不正确，请重新扫描或复制": "The pairing string is malformed. Scan or copy it again.",
  "读取剪贴板失败，请手动粘贴配对串": "Could not read the clipboard. Paste the pairing string manually.",
  "这个地址不是砚田中枢，请核对后重试": "This address is not a Yanfield hub. Check it and try again.",
  "公网地址必须使用 HTTPS；明文 HTTP 只允许本机与内网/Tailscale 地址。": "Public addresses must use HTTPS; plain HTTP is only allowed for loopback, private LAN and Tailscale addresses.",
  "访问令牌已失效或服务端已轮换，请重新配对": "The access token expired or was rotated on the server. Pair again.",
  "当前设备不支持摄像头扫码，请改用粘贴配对口令或手动输入。": "This device cannot scan with the camera. Paste the pairing code or enter it manually.",
  "扫码组件未就绪，请改用粘贴配对口令或手动输入。": "The scanner is not ready. Paste the pairing code or enter it manually.",
  "无法打开摄像头，请在系统设置里给砚田授予相机权限后重试。": "The camera could not be opened. Grant Yanfield camera permission in system settings and try again.",
  "已取消扫码。": "Scanning cancelled.",
  "扫码超时，请把二维码放进取景框中央重试。": "Scanning timed out. Center the QR code in the viewfinder and try again.",

  // 离线草稿与冲突
  "离线暂存中（已保本地）": "Offline: saved locally",
  "本地草稿 {count} 章待同步": "{count} chapter draft(s) waiting to sync",
  "云端这一章已被电脑端改过": "This chapter was changed on the computer",
  "为避免覆盖别人的改动，请选择如何处理手机上的草稿。": "To avoid overwriting someone else's edits, choose how to handle the draft on this phone.",
  "以手机草稿覆盖": "Overwrite with the phone draft",
  "放弃草稿用云端版": "Discard the draft and use the cloud version",
  "复制手机草稿": "Copy the phone draft",
  "已复制手机草稿": "Phone draft copied",
  "已用手机草稿覆盖云端": "Cloud version overwritten with the phone draft",
  "已放弃草稿，改用云端版": "Draft discarded; using the cloud version",

  // 中枢条目与原生交互
  "云端中枢": "Cloud hub",
  "测速": "Test speed",
  "切换云端中枢": "Switch cloud hub",
  "连接正常（{ms} 毫秒）": "Connection OK ({ms} ms)",
  "再按一次返回键退出": "Press back again to exit",
  "离线缓存": "Offline cache",
}
