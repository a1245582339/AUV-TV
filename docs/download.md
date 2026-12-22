# 下载桌面客户端 App

桌面客户端基于 **Tauri v2 + 本机 Rust 并发流式代理** 构建，**无需登录网页账号**、不经过 Cloudflare，支持无限制满速播放夸克 / UC / 百度 / 阿里 / 123 云盘 4K 资源。

## 获取最新安装包

> [!IMPORTANT]
> 当前源码与发行版托管在 **GitHub 私有仓库（Private Repository）** 中。点击下方下载链接前，请先在浏览器中登录拥有仓库访问权限的 GitHub 账号。

- **[前往 GitHub Releases 下载最新版本 (Latest)](https://github.com/a1245582339/tvbox-web/releases/latest)**
- **[查看全部历史版本与构建产物](https://github.com/a1245582339/tvbox-web/releases)**

## 各平台安装包对应说明

| 平台 | 架构 | 推荐下载文件 |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon（M1 / M2 / M3 / M4） | `TVBox_*_aarch64.dmg` |
| **macOS** | Intel 芯片 | `TVBox_*_x64.dmg` |
| **Windows** | 64 位（Windows 10 / 11） | `TVBox_*_x64-setup.exe` 或 `TVBox_*_x64_en-US.msi` |
| **Linux** | x86_64（Ubuntu / Debian / Arch 等） | `TVBox_*_amd64.AppImage` 或 `TVBox_*_amd64.deb` |

## 平台安装注意事项

### macOS 首次打开提示「已损坏」或「无法验证开发者」

由于社区/私有自建版本未经过 Apple Developer 付费公证，macOS Gatekeeper 默认会隔离从浏览器下载的 `.app`。将 `TVBox.app` 拖入「应用程序」文件夹后，在终端执行一次以下命令解除隔离属性即可正常打开：

```bash
xattr -cr /Applications/TVBox.app
```

### Windows SmartScreen 拦截提示

首次运行 `.exe` / `.msi` 安装包时，若出现「Windows 已保护你的电脑」提示，点击 **更多信息 → 仍要运行** 即可完成安装。

### Linux AppImage 运行权限

```bash
chmod +x TVBox_*.AppImage
./TVBox_*.AppImage
```

## 本地自行编译客户端

如果你已拉取源码仓库并希望在本机直接打包：

```bash
npm install
npm run build:wasm
npm run tauri:build
```

编译完成后的安装包位于 `src-tauri/target/release/bundle/` 目录中。
