# 砚田安卓独立 App（Capacitor 壳）

手机端方案 1 · 阶段 4。**业务代码不复制第二套**：本目录只放壳工程、构建脚本与原生配置，
界面与逻辑全部复用主仓 `src/yanfield/` 与 `client/`（含阶段 3 的触屏批改抽屉、断线续接与软键盘适配）。

## 一、目录结构

| 路径 | 说明 |
| --- | --- |
| `package.json` | 独立依赖（Capacitor + jsQR），**不污染根目录 package-lock.json 与 Electron 打包体积** |
| `capacitor.config.json` | appId / webDir / androidScheme=https（与阶段 1 的 CORS 白名单对齐） |
| `src/main.tsx` | 壳入口：标记 `__YANFIELD_MOBILE__`、注册 jsQR 解码器、挂 `MobileShell` |
| `scripts/build-web.mjs` | 打包前端到 `www/`，并过主仓同一套离线资源门禁 |
| `scripts/patch-android.mjs` | 幂等修补 `adjustResize` 与 `network_security_config.xml` |
| `scripts/build-apk.mjs` | 环境自检 → 打包 → cap sync → 构建 Debug APK |
| `cleartext-hosts.example.json` | 需要明文 HTTP 的内网 / Tailscale 主机清单示例 |
| `android/` | `npx cap add android` 生成的安卓平台工程 |

## 二、前置环境

1. Node.js ≥ 22（与主仓一致）。
2. JDK 17 或 21，并设置 `JAVA_HOME`（Capacitor 9 要求 JDK 17+）。
3. Android SDK：安装 Android Studio 或 commandline-tools，设置 `ANDROID_HOME`（或 `ANDROID_SDK_ROOT`），
   并在 SDK Manager 安装 `platform-tools`、`build-tools` 与对应 `platforms`。
4. 首次使用先在**主仓根目录**跑一次 `npm run build`（生成 `client/styles.generated.css`）。

## 三、一键构建

```bash
cd mobile
npm install            # 安装 Capacitor 与 jsQR（独立依赖）
npx cap add android    # 首次生成 android/ 工程
npm run apk            # 环境自检 + 打包前端 + cap sync + 构建 Debug APK
```

`npm run apk` 会打印环境自检结果；缺 JDK / Android SDK 时**不会报错退出**，而是给出中文安装指引并跳过原生编译，
前端构建与 `cap sync android` 照常完成。

产物路径：`mobile/android/app/build/outputs/apk/debug/app-debug.apk`。

## 四、Release 签名（可选）

```bash
keytool -genkey -v -keystore yanfield-release.keystore -alias yanfield -keyalg RSA -keysize 2048 -validity 10000
```

然后在 `android/app/build.gradle` 的 `android { signingConfigs { ... } }` 里登记 keystore，
并在 `buildTypes.release` 引用该签名配置，最后执行 `./gradlew assembleRelease`。
**keystore 与密码不要提交进仓库**（已在 `.gitignore` 里忽略 `*.keystore` / `*.jks`）。

## 五、原生适配要点

- **返回键**：`@capacitor/app` 的 `backButton` 事件交给 `lib/mobile/back-stack.ts` 纯状态机：
  先关抽屉 / 弹窗 → 再回退应用内路由 → 根页面 2 秒内连按两次才退出。
- **软键盘**：`AndroidManifest.xml` 固定 `android:windowSoftInputMode="adjustResize"`，
  Keyboard 插件设 `resize: "none"`，由阶段 3 的 `visualViewport` 变量驱动底部输入区与审阅确认栏。
- **网络安全**：默认 `cleartextTrafficPermitted="false"`（强制 HTTPS），只对本机回环与显式列出的主机放行明文。
  Android 规范**不支持 CIDR 网段**，所以内网 / Tailscale 地址需要逐个写进 `mobile/cleartext-hosts.json`
  （或环境变量 `YANFIELD_MOBILE_CLEARTEXT_HOSTS`），再重跑 `npm run apk`。
  前端另有一层校验：公网地址一律拒绝明文 HTTP，只允许本机与内网 / Tailscale 网段。

## 六、扫码配对（无 GMS 依赖）

首次启动或「切换云端中枢」时进入引导页，三种接入方式：

1. **扫码**：`getUserMedia` 取景 + jsQR 纯本地解码，扫桌面端设置页的 `yanfield-pair:v1:…` 二维码；
2. **粘贴配对口令**；
3. **手动输入中枢地址 + 访问令牌**。

接入前先请求 `/yanfield/api/health` 与 `/yanfield/api/auth/status`（带 `Bearer`）做预检，
通过后把配置写进应用沙箱本地存储；切换中枢或退出登录时彻底清除。

## 七、弱网 / 离线草稿箱

`lib/mobile/offline-drafts.ts` 按 `(hubOrigin, bookId, chapterId)` 实时双写本地草稿（IndexedDB）。
恢复联网或切回前台时自动检查：云端 `updatedAt` 未变才静默回写；已被电脑端改过则弹冲突卡片，
提供「以手机草稿覆盖 / 放弃草稿用云端版 / 复制手机草稿」三个明确选项，绝不静默覆盖。
