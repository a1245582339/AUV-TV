<div align="center">

<img src="public/icon-512.png" alt="地道影视 AUV" width="76" />

# 地道影视 · AUV (AUV-TV)

免费开源的 TVBox 网页版与全平台桌面客户端（macOS / Windows / Linux），支持点播源、电视直播与网盘 4K 播放。

[![在线网页版](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E7%BD%91%E9%A1%B5%E7%89%88-auvtv.bbroot.com-c9a66b?style=flat-square)](https://auvtv.bbroot.com)
[![下载客户端](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E5%AE%A2%E6%88%B7%E7%AB%AF-Releases-d4b47c?style=flat-square&logo=github)](https://github.com/a1245582339/tvbox-web/releases/latest)
[![使用文档](https://img.shields.io/badge/%E4%BD%BF%E7%94%A8%E6%96%87%E6%A1%A3-docs.auvtv.ccwu.cc-8c672d?style=flat-square)](https://docs.auvtv.ccwu.cc)
[![MIT License](https://img.shields.io/badge/License-MIT-3f3f46?style=flat-square)](./LICENSE)

<br />

<img src="public/og-card.png" alt="地道影视 · AUV" width="100%" />

</div>

---

## 界面预览

<p align="center">
  <img src="docs/screenshots/home-desktop.png" alt="桌面端黑金影院首页" width="100%" />
</p>

<table>
  <tr>
    <td align="center" valign="middle" width="42%">
      <img src="docs/screenshots/backup-domains.png" alt="备用域名与多线路" width="350" /><br />
      <sub><b>备用域名与多线路</b></sub>
    </td>
    <td align="center" valign="middle" width="16%">
      <img src="docs/screenshots/mobile-home.png" alt="移动端自适应" width="120" /><br />
      <sub><b>移动端自适应</b></sub>
    </td>
    <td align="center" valign="middle" width="42%">
      <img src="docs/screenshots/docs-center.png" alt="官方文档中心" width="350" /><br />
      <sub><b>官方文档中心</b></sub>
    </td>
  </tr>
</table>

## 核心亮点

- **纯空壳 · 零广告**：不内置任何片源、无开屏与贴片广告，填入自有 TVBox 订阅链接即可开看。
- **点播与直播分离**：兼容主流 TVBox 单仓 / 多仓点播源，以及独立的 M3U / TXT 电视直播源。
- **多源聚合 · 单源隔离**：全站快速搜片、一键切换其他线路，不同片源详情互不串源。
- **五大网盘 + B 站**：原生支持夸克、UC、百度、阿里、123 云盘及 B 站官方 App 扫码登录与 4K 播放。
- **网页即开 · 全平台桌面端**：手机和电脑浏览器打开即用；桌面端支持 macOS / Windows / Linux，畅享本地高速播放与自动更新。

## 快速开始 & 入口

- 🌐 **在线网页版**：[https://auvtv.bbroot.com](https://auvtv.bbroot.com)（备用：[auvbox.bbroot.com](https://auvbox.bbroot.com) · [auvtv.ccwu.cc](https://auvtv.ccwu.cc)）
- 💻 **桌面客户端**：[GitHub Releases 下载最新版](https://github.com/a1245582339/tvbox-web/releases/latest)（支持 macOS Apple Silicon / Intel、Windows、Linux，内置自动检查更新）
- 📖 **使用指南**：[新手 3 步上手](https://docs.auvtv.ccwu.cc/guide/getting-started) · [主流播放器对比](https://docs.auvtv.ccwu.cc/guide/comparison) · [常见问题 FAQ](https://docs.auvtv.ccwu.cc/guide/faq)
- 🧠 **进阶与源码文档**：[底层原理解析 (ARCHITECTURE.md)](./ARCHITECTURE.md) · [未来规划 (ROADMAP.md)](./ROADMAP.md)

<details>
<summary>🛠️ 开发者本地运行与构建</summary>

```bash
npm install            # 安装依赖
npm run dev            # 启动本地开发服务与加速代理
npm run build:web      # 构建网页版生产产物
npm run tauri:build    # 打包桌面客户端 (macOS / Windows / Linux)
npm run docs:dev       # 本地预览官方文档
npm run test:unit      # 运行单元测试
```

</details>

## 🙏 开源致谢与协议溯源

**地道影视 · AUV** 全部代码（Rust 核心库、本机高并发代理、TypeScript 解析引擎与双核播放器）均为**从零独立编写的净室实现（Clean-Room Implementation，零原版 Java 源码复制或二进制依赖）**；在外部订阅数据协议与产品交互理念上，兼容并致敬了以下开源先驱项目：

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
