---
title: TVBox 电脑版下载：Mac (M1–M4 / Intel)、Windows 与 Linux 客户端安装指南
description: 地道影视 · AUV 桌面客户端官方下载与安装指南，支持 Windows 10/11、苹果 Mac（M1/M2/M3/M4 与 Intel 芯片）及 Linux，提供 10 秒选包表与系统安全提醒一步解决方法。
---

# 下载与安装桌面客户端（Mac / Windows / Linux）

想在 **苹果 Mac（M1 / M2 / M3 / M4 或 Intel）**、**Windows 10 / 11** 或 **Linux** 电脑上像 TVBox 一样看片追剧？直接安装 **地道影视 · AUV** 电脑桌面客户端即可：**不用登录网站账号**，直接走你自己的宽带加载视频，支持在线点播源、电视直播，绑定夸克、UC、百度、阿里、123 云盘后更可流畅播放 4K 超清大片。

---

## 第 1 步：打开官方下载页面

- **[前往下载最新版本 (Latest)](https://github.com/a1245582339/tvbox-web/releases/latest)**
- **[查看全部历史版本](https://github.com/a1245582339/tvbox-web/releases)**
- **[访问 GitHub 开源仓库](https://github.com/a1245582339/tvbox-web)**

> [!TIP]
> 本项目已在 GitHub 公开开源（[MIT License](https://github.com/a1245582339/tvbox-web/blob/main/LICENSE)），所有桌面安装包均公开托管在 GitHub Releases 页面，**无需登录账号即可直接免费下载**。如果偶尔打开较慢，刷新重试即可；安装完成后，后续版本支持在应用内 **「设置」** 页面自动检查更新。

<figure class="auv-shot-figure">
  <img class="auv-shot" src="/screenshots/desktop-settings-update.png" alt="地道影视 · AUV 桌面客户端设置界面预览，展示数据源配置、自动检查更新开关与立即检查更新按钮" width="1440" height="900" decoding="async" />
  <figcaption class="auv-shot-caption">桌面客户端界面与「软件更新」预览：安装一次后即可开启「自动检查更新」，有新版本时在应用内一键升级</figcaption>
</figure>

---

## 第 2 步：10 秒判断该下哪个版本

点开最新版本的 **Assets（文件列表）**，按你的电脑系统直接下载对应的文件即可（其中 `版本号` 例如 `v1.2.0`）：

| 你的电脑 | 下载这个文件 | 说明 |
| :--- | :--- | :--- |
| **Windows 电脑**（Win 10 / Win 11，最推荐） | `AUV-<版本号>-Windows-64bit-Setup.exe` | **绝大多数 Windows 用户直接下这个**，双击一路点「下一步」即可 |
| **Windows 电脑**（备用格式） | `AUV-<版本号>-Windows-64bit-MSI.msi` | 如果 `.exe` 安装不了，可以换用这个标准安装包 |
| **苹果 Mac（新款 M1 / M2 / M3 / M4 芯片）** | `AUV-<版本号>-macOS-AppleSilicon-M1-M4.dmg` | 2020 年底以后买的苹果电脑基本都是 M 芯片 |
| **苹果 Mac（老款 Intel 芯片）** | `AUV-<版本号>-macOS-Intel.dmg` | 2020 年及之前买的苹果老款电脑 |
| **Linux 电脑（通用免安装）** | `AUV-<版本号>-Linux-64bit.AppImage` | 下载后勾选可执行权限即可直接打开 |
| **Linux 电脑（Ubuntu / Debian）** | `AUV-<版本号>-Linux-64bit-Ubuntu-Debian.deb` | Ubuntu、Debian 等系统双击安装 |

### 不知道苹果 Mac 是 M 芯片还是 Intel 芯片？5 秒看明白

1. 点击电脑屏幕最左上角的 **🍎 苹果图标**。
2. 点击 **「关于本机」**。
3. 找到 **「芯片」** 或 **「处理器」** 这一行：
   - 写着 **Apple M1 / M2 / M3 / M4** → 下载 `AUV-<版本号>-macOS-AppleSilicon-M1-M4.dmg`
   - 写着 **Intel** → 下载 `AUV-<版本号>-macOS-Intel.dmg`

---

## 第 3 步：安装时遇到系统拦截怎么办？

首次打开桌面客户端时，如果系统弹出常规安全提示，按下面对应系统的步骤确认一次即可正常使用：

### Windows 提示「Windows 已保护你的电脑」

1. 在弹出的蓝色提示框里，点击左侧的 **「更多信息」**。
2. 再点击右下角出现的 **「仍要运行」**，按提示一路「下一步」就装好了。

### 苹果 Mac 首次打开

1. 双击下载好的 `.dmg` 文件，先把 **地道影视** 图标拖进旁边的 **「应用程序（Applications）」** 文件夹即可完成安装。
2. 首次打开如果系统弹出安全提示，前往 **系统设置 → 隐私与安全性**，点击 **「仍要打开」** 即可直接使用（只需确认一次，以后双击「地道影视」图标就能直接打开）。

### Linux 双击 `.AppImage` 没反应

右键下载的文件 → **属性** → **权限** → 勾选「允许作为程序执行」即可；或者在终端运行：

```bash
chmod +x AUV-*-Linux-64bit.AppImage
./AUV-*-Linux-64bit.AppImage
```

---

## 装好之后怎么用？

- 第一次使用、不知道怎么粘贴点播源和电视直播源？查看 **[新手 3 步上手](/guide/getting-started)**。
- 遇到片源失效、网盘绑定或画面异常？查看 **[常见问题解答（FAQ）](/guide/faq)**。
- 想了解近期新版本更新了什么？查看 **[更新日志](/guide/changelog)**。

> [!NOTE]
> **开源协议与免责声明**：地道影视 · AUV 基于 **[MIT License](https://github.com/a1245582339/tvbox-web/blob/main/LICENSE)** 在 **[GitHub](https://github.com/a1245582339/tvbox-web)** 公开开源，仅提供纯空壳播放器工具，不内置、不托管、不分发任何片源或直播链接，详见 **[免责声明（DISCLAIMER）](https://github.com/a1245582339/tvbox-web/blob/main/DISCLAIMER.md)**。

<!-- 赞赏支持卡片（通道配置见 docs/.vitepress/support.ts） -->
<SupportSection />
