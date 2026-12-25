<div align="center">

<img src="docs/public/icon-512.png" alt="地道影视 AUV" width="76" />

# 地道影视 · AUV (AUV-TV)

免费开源的全平台 TVBox 播放器 —— 覆盖 **在线网页版 · Android 手机/平板 · Android 电视/老盒子 · macOS / Windows / Linux**，支持 **6 位数字多端接力同步**、**自动源测速**、**一键追更提醒**、电视直播与网盘 4K 播放。

[![在线网页版](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E7%BD%91%E9%A1%B5%E7%89%88-auvtv.bbroot.com-e2e8f0?style=flat-square&labelColor=0f172a)](https://auvtv.bbroot.com)
[![下载全平台客户端](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E5%AE%A2%E6%88%B7%E7%AB%AF-Releases-cbd5e1?style=flat-square&logo=github&labelColor=0f172a)](https://github.com/a1245582339/AUV-TV/releases/latest)
[![使用文档](https://img.shields.io/badge/%E4%BD%BF%E7%94%A8%E6%96%87%E6%A1%A3-docs.auvtv.ccwu.cc-94a3b8?style=flat-square&labelColor=0f172a)](https://docs.auvtv.ccwu.cc)
[![MIT License](https://img.shields.io/badge/License-MIT-475569?style=flat-square&labelColor=0f172a)](./LICENSE)

<br />

<img src="docs/public/og-card.png" alt="地道影视 · AUV 全平台使用指南与客户端下载" width="100%" />

</div>

---

## 界面预览（全新暗色毛玻璃视觉）

<p align="center">
  <img src="docs/screenshots/home-desktop.png" alt="网页版与桌面端暗色毛玻璃首页" width="100%" />
</p>

<table>
  <tr>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/tv-synced-home.png" alt="Android 电视/盒子版大屏毛玻璃首页" width="100%" /><br />
      <sub><b>Android 电视/盒子版（10 英尺遥控器大屏 + 追更与接力）</b></sub>
    </td>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/tv-pair-keypad.png" alt="电视遥控器 6 位数字接力配对键盘" width="100%" /><br />
      <sub><b>遥控器按 6 位数字免打字同步片源与观看进度</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/detail-speed-follow.png" alt="自动源测速、失效源过滤与一键追更" width="100%" /><br />
      <sub><b>自动源测速优选最快线路 · 失效源过滤 · 一键追更</b></sub>
    </td>
    <td align="center" valign="middle" width="50%">
      <img src="docs/screenshots/docs-center.png" alt="官方使用文档与下载中心" width="100%" /><br />
      <sub><b>官方文档中心（同步升级暗色毛玻璃主题）</b></sub>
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
      <img src="docs/screenshots/android-mobile-synced.png" alt="原生 Android 手机客户端接力与追更" width="145" /><br />
      <sub><b>原生 Android 手机版</b></sub>
    </td>
    <td align="center" valign="middle" width="29%">
      <img src="docs/screenshots/mobile-home.png" alt="手机浏览器网页版自适应" width="145" /><br />
      <sub><b>手机免安装网页版</b></sub>
    </td>
  </tr>
</table>

## 核心亮点

- **免注册 6 位数字多端接力**：不用注册账号，在任意设备打开「多端接力」生成 6 位纯数字（电视支持遥控器方向键直接按数字），另一台设备输满 6 位即自动同步点播源、直播源、观看进度与追更记录，手机看一半打开电视接着看；两端片源不同自动提醒确认，中途换源自动断开本机同步保护其他设备。
- **自动源测速 · 失效源过滤**：自动识别并隐藏打不开或速度为 `0` 的失效源，打开详情页自动实测速度并默认选中最快线路，播放途中遇到卡顿自动切换备用可用源续播。
- **一键追更提醒（防预告花絮假更）**：在影片详情页点「追更」，自动剔除预告片和花絮，更新出真正的新正片集数后打开应用即在顶部提醒一键直看；安卓手机版在 Wi-Fi 下还支持系统通知栏提醒。
- **纯空壳 · 零广告 · 点播直播分离**：不内置任何片源、无开屏与贴片弹窗，兼容主流 TVBox 单仓 / 多仓点播源以及独立 `M3U` / `TXT` 电视直播源。
- **五大网盘 + B 站 4K 超清直连**：电脑桌面端与安卓手机/电视客户端无需注册网站账号，支持夸克、UC、百度、阿里、123 云盘及哔哩哔哩官方 App 扫码绑定，自家宽带多线程高速播放 4K 原画（桌面端内置真 HDR / 杜比视界硬解内核）。

## 全平台下载指引（10 秒看懂你的设备下哪个包）

前往 **[GitHub Releases 最新版下载页](https://github.com/a1245582339/AUV-TV/releases/latest)**（图文安装说明见 **[官网下载指南](https://docs.auvtv.ccwu.cc/download)**）：

| 你的设备 | 推荐方式 / 对应安装包文件名 | 小白选包说明 |
| :--- | :--- | :--- |
| **手机 / 平板 / 电脑浏览器（含 iPhone / iPad）** | 直接打开 **[auvtv.bbroot.com](https://auvtv.bbroot.com)** | **免安装**，打开浏览器即看在线点播与电视直播 |
| **Android 手机 / 平板** | `AUV-<版本号>-Android-Phone-Tablet-arm64.apk` | 主流安卓手机与平板（64 位），支持触屏手势、画中画与 Wi-Fi 追更通知 |
| **Android 智能电视 / 投影仪（新款 64 位）** | `AUV-<版本号>-AndroidTV-64bit-arm64.apk` | 近两三年购买的新款 4K 智能电视、投影仪与高配盒子优先选这个 |
| **Android 老款电视 / 老机顶盒（32 位通用）** | `AUV-<版本号>-AndroidTV-32bit-armv7.apk` | 家里用了多年的老电视、1G/2G 小内存老盒子，或装 64 位提示无法安装时选这个 |
| **苹果 Mac（新款 M1 / M2 / M3 / M4 芯片）** | `AUV-<版本号>-macOS-AppleSilicon-M1-M4.dmg` | 2020 年底及之后新款 Mac（安装后为 `地道影视.app`） |
| **苹果 Mac（老款 Intel 芯片）** | `AUV-<版本号>-macOS-Intel.dmg` | 2020 年及之前老款 Intel Mac |
| **Windows 电脑（Win 10 / Win 11）** | `AUV-<版本号>-Windows-64bit-Setup.exe`（备用 `.msi`） | 绝大多数 Windows 电脑直接下 `.exe` 一路下一步安装 |
| **Linux 电脑** | `AUV-<版本号>-Linux-64bit.AppImage` / `.deb` | 通用免安装 AppImage 与 Ubuntu / Debian 安装包 |

## 快速入口 & 官方文档

- 🌐 **在线网页版**：[https://auvtv.bbroot.com](https://auvtv.bbroot.com)（备用：[auvbox.bbroot.com](https://auvbox.bbroot.com) · [auvtv.ccwu.cc](https://auvtv.ccwu.cc) · [tvbox-web-87r.pages.dev](https://tvbox-web-87r.pages.dev)）
- 📥 **全平台客户端下载**：[GitHub Releases](https://github.com/a1245582339/AUV-TV/releases/latest) · [新手选包与安装图解](https://docs.auvtv.ccwu.cc/download)
- 📖 **使用指南**：[新手 3 步上手](https://docs.auvtv.ccwu.cc/guide/getting-started) · [网页版与各端怎么选](https://docs.auvtv.ccwu.cc/guide/web-vs-desktop) · [主流播放器对比](https://docs.auvtv.ccwu.cc/guide/comparison) · [常见问题 FAQ](https://docs.auvtv.ccwu.cc/guide/faq)
- 🧠 **进阶与源码文档**：[底层架构解析 (ARCHITECTURE.md)](./ARCHITECTURE.md) · [未来规划 (ROADMAP.md)](./ROADMAP.md)

<details>
<summary>🛠️ 开发者本地运行与构建</summary>

```bash
npm install                  # 安装前端与文档站依赖
npm run dev                  # 启动本地开发服务与加速代理
npm run build:web            # 构建网页版生产产物
npm run tauri:build          # 打包桌面客户端 (macOS / Windows / Linux)
npm run build:android:apk    # 编译 Rust 核心并打包安卓手机版 + 电视版 3 个 APK
npm run docs:dev             # 本地预览官方文档站
npm run test:unit            # 运行前端单元测试
npm run test:rust            # 运行共享 Rust 核心测试
```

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
