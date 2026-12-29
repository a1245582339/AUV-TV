<div align="center">

<img src="docs/public/icon-512.png" alt="地道影视 AUV" width="76" />

# 地道影视 · AUV (AUV-TV)

免费开源的全平台 TVBox 播放器 —— 覆盖 **在线网页版 · Android 手机/平板 · Android 电视/老盒子 · macOS / Windows / Linux**，支持 **全端加密离线缓存（含弹幕断网看）**、**原生弹幕与多音轨外挂字幕**、**个人网盘「我的设备」6 位匹配码多端同步**、**一键追更提醒**、电视直播与五大网盘 4K 原画满速播放。

[![在线网页版](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E7%BD%91%E9%A1%B5%E7%89%88-auvtv.bbroot.com-e2e8f0?style=flat-square&labelColor=0f172a)](https://auvtv.bbroot.com)
[![下载全平台客户端](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E5%AE%A2%E6%88%B7%E7%AB%AF-docs.auvtv.ccwu.cc-cbd5e1?style=flat-square&labelColor=0f172a)](https://docs.auvtv.ccwu.cc/download)
[![GitHub Releases](https://img.shields.io/badge/Releases-GitHub-94a3b8?style=flat-square&logo=github&labelColor=0f172a)](https://github.com/a1245582339/AUV-TV/releases)
[![使用文档](https://img.shields.io/badge/%E4%BD%BF%E7%94%A8%E6%96%87%E6%A1%A3-docs.auvtv.ccwu.cc-94a3b8?style=flat-square&labelColor=0f172a)](https://docs.auvtv.ccwu.cc)
[![MIT License](https://img.shields.io/badge/License-MIT-475569?style=flat-square&labelColor=0f172a)](./LICENSE)

<br />

<img src="docs/public/og-card.png" alt="地道影视 · AUV 全平台使用指南与客户端下载" width="100%" />

</div>

---

## 界面预览（流光青橙影院暗夜视觉）

<p align="center">
  <img src="docs/screenshots/home-desktop.png" alt="网页版与桌面端流光青橙影院暗夜首页" width="100%" />
</p>

<table>
  <tr>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/tv-synced-home.png" alt="Android 电视/盒子版大屏毛玻璃首页" width="100%" /><br />
      <sub><b>Android 电视/盒子版（10 英尺遥控器大屏 + 离线缓存、追更与多端同步）</b></sub>
    </td>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/tv-pair-keypad.png" alt="电视遥控器 6 位数字匹配码关联键盘" width="100%" /><br />
      <sub><b>遥控器输入 6 位匹配码免打字关联设备与同步片源进度</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/detail-speed-follow.png" alt="影片详情页线路测速与一键追更" width="100%" /><br />
      <sub><b>影片详情页实时测速、多线完整保留与一键追更</b></sub>
    </td>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/docs-center.png" alt="官方使用文档与全平台下载中心" width="100%" /><br />
      <sub><b>官方文档与平台选择下载中心</b></sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" valign="middle" width="42%">
      <img src="docs/screenshots/backup-domains.png" alt="备用域名与多线路防失联弹窗" width="350" /><br />
      <sub><b>备用域名防失联切换</b></sub>
    </td>
    <td align="center" valign="middle" width="29%">
      <img src="docs/screenshots/android-mobile-synced.png" alt="原生 Android 手机客户端多端同步与追更" width="145" /><br />
      <sub><b>原生 Android 手机版</b></sub>
    </td>
    <td align="center" valign="middle" width="29%">
      <img src="docs/screenshots/mobile-home.png" alt="手机浏览器网页版自适应" width="145" /><br />
      <sub><b>手机免安装网页版</b></sub>
    </td>
  </tr>
</table>

## 核心亮点

- **全端加密离线缓存（手机 / 电视 / 电脑）**：在播放器控件直接一键选集缓存并自动拉取弹幕；视频与弹幕经 **AES-256-CTR 应用私有加密隔离**，不污染系统相册、仅限应用内播放；在「设置 → 离线缓存」中支持断网直看、管理删除、移动网络与剩余空间保护，并支持一键跳回原视频详情页。
- **跨平台原生弹幕、多音轨与外挂字幕**：内置按剧名与真实集数精准匹配的原生弹幕引擎（告别每集串成同一集弹幕，播放控件一键全局开关，切换全屏零抖动）；全端支持多音轨切换与内封/外置字幕加载（观看网盘资源时自动挂载同目录及子目录的 `.srt` / `.ass` / `.vtt` 外挂字幕）。
- **个人网盘多端同步（零账号 · 零第三方同步服务器）**：同步数据直接保存在用户自有个人网盘（夸克 / UC / 阿里云盘 / 百度网盘 / 123云盘）的 `/地道影视同步/` 目录（首次自动写入说明文档，网盘空间不足时弹 Toast 提醒）。在「设置 → 我的设备」查看 5 分钟有效的 6 位数字匹配码，另一台登录同一网盘的设备进入「设置 → 我的设备 → 关联设备」输入即自动同步观看历史、追更与订阅源；两端片源不一致弹覆盖确认，单台设备换源自动断开本机关联。
- **五大网盘 + B 站 4K 原画满速直连与自动清盘**：电脑桌面端与安卓手机/电视客户端无需注册网站账号，在「设置 → 网盘账号」扫码绑定（播放页登录成功自动起播），本机 Rust 自适应高并发代理（配合夸克高速通道）跑满宽带，严守所选原画绝不私自切普画；退出播放或下次启动自动清理 `TVBox缓存` 与回收站临时文件，不撑爆网盘空间。
- **精细观影交互与画质打磨**：全端新增「分类」导航、搜索联想补全、实时热门搜索与滚动条位置记忆；安卓与桌面端支持真 HDR 播放与仅 HDR 片源可见的独立 HDR 开关、顶栏实时解码分辨率、移动端左右滑调进度/左右半屏上下滑调亮度音量、单行可展开选集列表、详情页与播放页双入口一键追更（防预告花絮假更，安卓 Wi-Fi 系统通知栏提醒）。
- **纯空壳 · 零广告 · 点播直播分离 · 按端独立发版**：不内置任何片源、无开屏与贴片弹窗，兼容主流 TVBox 单仓 / 多仓、T4 与 Java 爬虫点播源以及独立 `M3U` / `TXT` 电视直播源；各平台维护独立版本号与 Release，客户端默认每 2 天自动检查更新。

## 全平台下载指引（10 秒看懂你的设备下哪个包）

前往 **[官网全平台下载页（含安卓各品牌安装放行指引）](https://docs.auvtv.ccwu.cc/download)**、**[国内高速下载 · 夸克网盘（永久链接・免提取码）](https://pan.quark.cn/s/bb4fcb8535cc)** 或 **[GitHub Releases 全部版本](https://github.com/a1245582339/AUV-TV/releases)**：

| 你的设备 | 推荐方式 / 对应安装包文件名 | 小白选包说明 |
| :--- | :--- | :--- |
| **手机 / 平板 / 电脑浏览器（含 iPhone / iPad）** | 直接打开 **[auvtv.bbroot.com](https://auvtv.bbroot.com)** | **免安装**，打开浏览器即看点播与直播（支持添加到主屏幕与竖屏真全屏） |
| **Android 手机 / 平板** | `AUV-<版本号>-Android-Phone-Tablet-arm64.apk` | 主流安卓手机与平板（64 位），支持离线缓存、弹幕手势、HDR 开关、画中画与 Wi-Fi 追更通知 |
| **Android 智能电视 / 投影仪（新款 64 位）** | `AUV-<版本号>-AndroidTV-64bit-arm64.apk` | 近两三年购买的新款 4K 智能电视、投影仪与高配盒子优先选这个 |
| **Android 老款电视 / 老机顶盒（32 位通用）** | `AUV-<版本号>-AndroidTV-32bit-armv7.apk` | 家里用了多年的老电视、1G/2G 小内存老盒子，或装 64 位提示无法安装时选这个 |
| **苹果 Mac（新款 M1 / M2 / M3 / M4 芯片）** | `AUV-<版本号>-macOS-AppleSilicon-M1-M4.dmg` | 2020 年底及之后新款 Mac（安装后为 `地道影视.app`） |
| **苹果 Mac（老款 Intel 芯片）** | `AUV-<版本号>-macOS-Intel.dmg` | 2020 年及之前老款 Intel Mac |
| **Windows 电脑（Win 10 / Win 11）** | `AUV-<版本号>-Windows-64bit-Setup.exe`（备用 `.msi`） | 绝大多数 Windows 电脑直接下 `.exe` 一路下一步安装 |
| **Linux 电脑** | `AUV-<版本号>-Linux-64bit.AppImage` / `.deb` | 通用免安装 AppImage 与 Ubuntu / Debian 安装包 |

## 快速入口 & 官方文档

- 🌐 **在线网页版**：[https://auvtv.bbroot.com](https://auvtv.bbroot.com)（备用：[auvbox.bbroot.com](https://auvbox.bbroot.com) · [auvtv.ccwu.cc](https://auvtv.ccwu.cc) · [tvbox-web-87r.pages.dev](https://tvbox-web-87r.pages.dev)）
- 📥 **全平台客户端下载**：[平台选择下载中心](https://docs.auvtv.ccwu.cc/download) · [夸克网盘直下](https://pan.quark.cn/s/bb4fcb8535cc) · [GitHub Releases](https://github.com/a1245582339/AUV-TV/releases)
- 📖 **使用指南**：[新手 3 步上手](https://docs.auvtv.ccwu.cc/guide/getting-started) · [网页版与各端怎么选](https://docs.auvtv.ccwu.cc/guide/web-vs-desktop) · [主流播放器对比](https://docs.auvtv.ccwu.cc/guide/comparison) · [常见问题 FAQ](https://docs.auvtv.ccwu.cc/guide/faq) · [更新日志](https://docs.auvtv.ccwu.cc/guide/changelog)
- 🧠 **进阶与源码文档**：[底层架构解析 (ARCHITECTURE.md)](./ARCHITECTURE.md) · [未来规划 (ROADMAP.md)](./ROADMAP.md) · [仓库发布规范 (AGENTS.md)](./AGENTS.md)

<details>
<summary>🛠️ 开发者本地运行与构建</summary>

```bash
npm install                  # 安装前端与文档站依赖
npm run dev                  # 启动本地开发服务与加速代理
npm run build:web            # 构建网页版生产产物
npm run tauri:build          # 打包桌面客户端 (macOS / Windows / Linux)
npm run build:android:apk    # 编译 Rust 核心并打包安卓手机版 + 电视版 3 个 APK
npm run docs:dev             # 本地预览官方文档站
npm run docs:build           # 构建官方文档站并生成 SEO / llms.txt 产物
npm run test:unit            # 运行前端单元测试
npm run test:rust            # 运行共享 Rust 核心与代理测试
```

各端当前独立版本号记录在根目录 [`versions.json`](./versions.json)，支持通过 `node scripts/bump-version.mjs --target android|macos|windows|linux|desktop|web patch` 仅针对受影响的端发版并自动同步安装包至夸克网盘。

</details>

## 🙏 开源致谢与协议溯源

**地道影视 · AUV** 全部代码（共享 Rust 核心库、本机高并发代理、Android 原生双端、TypeScript 解析引擎与双核播放器）均为**从零独立编写的净室实现（Clean-Room Implementation，零原版 Java 源码复制或二进制依赖）**；在外部订阅数据协议与产品交互理念上，兼容并致敬了以下开源先驱项目：

- **[CatVodTVOfficial/TVBoxOSC](https://github.com/CatVodTVOfficial/TVBoxOSC)**（原官仓已归档，社区镜像参见 **[o0HalfLife0o/TVBoxOSC](https://github.com/o0HalfLife0o/TVBoxOSC)** / **[takagen99/Box](https://github.com/takagen99/Box)** / **[q215613905/TVBoxOS](https://github.com/q215613905/TVBoxOS)**）：开创了纯空壳 JSON 订阅配置规范（`sites` / `lives` / `parses` / `ads` / `hosts` / 多仓 `urls` & `storeHouse`）、`#genre#` 直播列表格式以及 `**` 图像隐写与 `2423...2324` Hex-AES 配置信封标准。
- **[FongMi/TV](https://github.com/FongMi/TV)**：启发了本项目的「首页推荐海报 → 双栏跨站聚合搜索 → 单源严格隔离详情」零串源交互范式与多 `okhttp` User-Agent 订阅拉取兼容策略。
- **[catvod/CatVodOpen](https://github.com/catvod/CatVodOpen)**：定义了基于 QuickJS 的跨平台 JS Spider 生命周期接口规范（本项目在 `drpySandbox.ts` 中通过独立 Wasm 线性内存沙箱实现了该协议契约）。

## ⚖️ 开源协议与免责声明

- 本项目基于 **[MIT License](./LICENSE)** 开源（独立净室实现，不包含任何上游 GPL / AGPL 源码），按「现状（AS IS）」提供。
- **地道影视 · AUV** 仅为纯空壳播放器软件，不内置、不存储、不托管、不传播任何影视片源、直播地址或网盘资源。
- 所有点播源、直播链接与网盘内容均由用户自行合法配置，因使用第三方资源产生的法律与版权责任由用户自行承担，详见 **[免责声明 (DISCLAIMER.md)](./DISCLAIMER.md)**。

## ☕ 赞赏支持

如果 **地道影视 · AUV** 帮到了你，欢迎请作者喝杯咖啡：[**Ko-fi (PayPal / 信用卡)**](https://ko-fi.com/zhipeng0216) 或使用微信扫一扫下方赞赏码。

<p>
  <img src="public/sponsor/wechat-reward.jpg" alt="微信赞赏码" width="180" />
</p>
