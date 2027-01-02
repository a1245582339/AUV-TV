# 地道影视 · AUV（tvbox-web）仓库开发与发布规范

## 改完验完即自动发版（禁止反问确认）

- 每次改完代码并通过单测、构建与必要验收后，**直接按受影响平台升版本号、打 Tag、推送触发 CI、盯到发布及夸克网盘同步成功，并同步部署网页版/官网（若 `versions.json` 或前端有变更）**。
- **不要**停下来反问用户「要不要现在发」「是否需要切一个 `android-vX.Y.Z`」。

## 按端独立发版（强制遵守）

**严禁**只改了单个平台就触发全端构建发布（既耗时又浪费 GitHub Actions runner）。每个端独立维护版本号与 Release，按本次实际改动范围只发布受影响的端：

| 本次改动范围 | 升版本命令 | 推送的 Git Tag | 触发的 CI / 发布范围 |
| :--- | :--- | :--- | :--- |
| **仅安卓端**（`android/` 或仅安卓使用的 FFI） | `node scripts/bump-version.mjs --target android patch` | `android-vX.Y.Z` | 仅 `release-android.yml`（Ubuntu runner，3 个 APK + `android-latest.json`）+ 夸克网盘仅替换安卓 3 个文件 |
| **仅 macOS 桌面端** | `node scripts/bump-version.mjs --target macos patch` | `macos-vX.Y.Z` | 仅 `release-desktop.yml` 的 macOS runner（M 芯片 + Intel + macOS `latest.json`）+ 夸克网盘仅替换 macOS 文件 |
| **仅 Windows 桌面端** | `node scripts/bump-version.mjs --target windows patch` | `windows-vX.Y.Z` | 仅 `release-desktop.yml` 的 Windows runner（exe + msi + Windows `latest.json`）+ 夸克网盘仅替换 Windows 文件 |
| **仅 Linux 桌面端** | `node scripts/bump-version.mjs --target linux patch` | `linux-vX.Y.Z` | 仅 `release-desktop.yml` 的 Linux runner（AppImage + deb）+ 夸克网盘仅替换 Linux 文件 |
| **全桌面端通用改动**（`src-tauri/`、桌面 UI 等） | `node scripts/bump-version.mjs --target desktop patch` | `desktop-vX.Y.Z` | 仅 `release-desktop.yml`（macOS + Windows + Linux，不跑安卓） |
| **仅网页版 / 官网文档 / Pages API** | `node scripts/bump-version.mjs --target web patch`（或无需升版本号） | **不打 Tag** | 仅通过 Wrangler CLI 部署 `tvbox-web` / `tvbox-web-docs` 到 Cloudflare Pages |
| **明确要求全端统一大版本发布** | `node scripts/bump-version.mjs --target all X.Y.Z` | `vX.Y.Z` | 全部客户端（Android + Desktop）+ Web / Docs |

## 版本真源与自动更新机制

- 各端当前最新版本与 Release Tag 统一记录在根目录 [`versions.json`](./versions.json)。
- 安卓 Gradle（`android/app-mobile`、`android/app-tv`）自动读取 `versions.json` 的 `android.version`（CI 构建时同步传入 `-PversionName`）。
- 桌面端 Tauri CI 在构建时按 Tag 语义版本号动态对齐 `tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 与前端 `__APP_VERSION__`。
- 服务端更新接口 `/api/desktop/latest.json` 按 `?target=android|darwin|windows|linux`（并兼容旧版安卓 `User-Agent: okhttp`）从 `versions.json` 解析各自最新的独立 Release Tag，各端互不干扰。
- 夸克网盘同步脚本（`scripts/upload-release-quark.mjs`）将所有平台的最新安装包平铺在 `/地道影视下载` 根目录，单端发版只替换该端对应的文件槽位并清理旧版本，其他端最新版保持不动；同时为每个平台最新安装包单独生成免提取码单文件分享链接（产出 `quark-shares.json` 挂载到对应 GitHub Release，供官网下载页与 `/api/release/quark/:slot` 按包独立直达，严禁将整个文件夹对外分享）。
