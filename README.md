# 地道影视 · AUV（Web + Tauri v2 双端同构空壳播放器）

[![License: MIT](https://img.shields.io/badge/License-MIT-d4b47c.svg)](./LICENSE)
[![GitHub Repo](https://img.shields.io/badge/GitHub-tvbox--web-18181b?logo=github)](https://github.com/a1245582339/tvbox-web)
[![Web App](https://img.shields.io/badge/在线网页版-auvtv.bbroot.com-c9a66b)](https://auvtv.bbroot.com)
[![Docs](https://img.shields.io/badge/官方文档-docs.auvtv.ccwu.cc-8c672d)](https://docs.auvtv.ccwu.cc)

**地道影视（AUV）** 是基于 **Rust 跨端核心库 (`tvbox-core` -> Wasm / Native) + 三态同构流式加速代理 (`/api/proxy`) + 影视仓/OK影视 (`FongMi`) 标准交互模型 + 双核自适应 4K 播放器** 的开源纯空壳实时订阅播放器。同一套代码既可零成本部署至 **Cloudflare Pages**，也可直接编译为 **Tauri v2** 跨平台原生桌面客户端（`地道影视`，支持 macOS / Windows / Linux）。

> 🌐 **在线网页版**：[https://auvtv.bbroot.com](https://auvtv.bbroot.com) ｜ 📖 **官方文档中心**：[https://docs.auvtv.ccwu.cc](https://docs.auvtv.ccwu.cc) ｜ 🐙 **开源仓库**：[GitHub](https://github.com/a1245582339/tvbox-web) ｜ 🗺️ **演进规划**：[未来规划 (ROADMAP.md)](./ROADMAP.md) ｜ 📜 **协议与声明**：[MIT License](./LICENSE) · [免责声明](./DISCLAIMER.md)
>
> 快速入口：[新手 3 步上手](https://docs.auvtv.ccwu.cc/guide/getting-started) · [网页版与客户端对比](https://docs.auvtv.ccwu.cc/guide/web-vs-desktop) · [与主流播放器对比评测](https://docs.auvtv.ccwu.cc/guide/comparison) · [常见问题 FAQ](https://docs.auvtv.ccwu.cc/guide/faq) · [下载桌面客户端](https://docs.auvtv.ccwu.cc/download) · [更新日志](https://docs.auvtv.ccwu.cc/guide/changelog)（本地预览文档：`npm run docs:dev`）。

---

## 系统架构总览

```mermaid
flowchart TB
  subgraph UI["前端交互层 (React 18 + HTML5 History SPA)"]
    Home["首页推荐 / 豆瓣热播"] -->|"点击海报"| Search["双栏跨站聚合搜索 (/search)"]
    Search -->|"按站筛选"| Detail["单源严格隔离详情 (/detail/:siteKey/:vodId)"]
    Detail -->|"选集播放 / 搜索其他源"| Player["双核 4K 容灾播放器 (/play)"]
  end

  subgraph Engine["浏览器 / WebView 核心计算层"]
    RustWasm["Rust Wasm (crates/tvbox-core): Punycode / 多态订阅脱壳 / M3U8 广告净洗 / 直播解析"]
    Adapters["协议适配器: 21路高速 H.264 采集池 + 夸克/UC/百度/阿里/123 五大网盘 + B站 + QuickJS 沙箱"]
    Cores["播放双核: Core 1 (hls.js + mpegts.js) + Core 2 (MKV WebCodecs + WebGL2 DV) + 原画->普画无缝自愈"]
  end

  subgraph Proxy["三态同构代理与加速层 (/api/proxy)"]
    CF["Cloudflare Pages Functions: 边缘零缓冲转发 + cloudflare:sockets 裸IP直连 + Better Auth 网盘门禁"]
    ViteNode["Vite 本地代理: 64KiB 秒探 + 32x~128x 并发 Range + 32x~224x 自适应 HLS 预取 + SQLite 鉴权"]
    TauriRust["Tauri 本机 Rust 代理 (127.0.0.1): 免登录无配额 + 32x Range (192MiB 缓存) + 96x HLS (256MiB 缓存)"]
  end

  UI --> Engine
  Engine --> CF
  Engine --> ViteNode
  Engine --> TauriRust
```

---

## 核心特性

1. **纯空壳实时挂载（零内置片源）**
   - 冷启动不内置任何第三方片源地址。用户输入合规的 TVBox 订阅链接后，在客户端内存实时完成中文 IDN Punycode 归一化、Gzip 解压、PNG 尾部 `**`+Base64 隐写提取、`2423` Hex-AES-128-CBC 解密、非标 JSON 清洗及单仓/多仓识别。
   - 点播订阅与独立 `M3U / TXT` 直播源支持分离配置；订阅历史、观看进度、扫码凭证与播放偏好全部保存在本机存储。

2. **影视仓 / OK影视 (`FongMi`) 标准交互与零请求风暴**
   - **单源严格隔离**：采用 `首页海报 -> 双栏跨站聚合搜索 (/search?q=片名) -> 单源独立详情 (/detail/:siteKey/:vodId)` 标准链路，杜绝不同采集站或网盘站线路混杂串源，并提供一键「搜索其他源」快速回跳与搜索快照无损恢复。
   - **性能与反风暴保护**：核心影视站（如厂长等）优先分配高速 H.264 源槽位并采用 `2.5s 主源 + Promise.any 备源竞速`；网盘详情页原生分享命中即跳过 PanSou/兄弟站救援，配合 `failedOriginCooldown`（10 分钟死链冷却）与 `AbortSignal` 路由切换即时取消。

3. **高吞吐多线程流式加速引擎 (`server/proxyCore.ts` & `src-tauri/src/local_proxy.rs`)**
   - **64 KiB 极速冷启动秒探**：消除大块单连接阻塞探测，即使在单连接严重限速的网盘节点上首包也在 `< 400ms` 内返回并直接播种首分片。
   - **并发 Range 分片滑窗**：`32 × 512 KiB` 并发分片 + `64 MiB` 滑动预读 + `192 MiB` LRU 内存缓存（Node 端支持严重限速自动裂变 `128 × 64 KiB` 微条带、多 IPv4 DNS 轮询与慢连接对冲）。
   - **并发 HLS 切片预取与伪装头剥离**：前端重写 `.m3u8` 时注册 `POST /api/proxy?hls_plan`，后台并发预取 `48~240` 个切片至 `256 MiB` 内存池（Node `32x~224x` 自适应 / Tauri Rust `96x`），并实时剥离伪装 PNG/JPG 图片头的 MPEG-TS 切片（`0x47` 同步帧检测）。
   - **边缘公网裸 IP 直连**：Cloudflare Pages Functions 通过 `cloudflare:sockets` 原生 TCP 绕过 Workers `fetch()` 对裸 IPv4 的 `1003` 限制，保障公网 IP 直播与点播流正常播放。

4. **五大网盘 + B 站官方 App 扫码登录与会话自愈**
   - 原生支持 **夸克网盘、UC 网盘、百度网盘、阿里云盘、123 云盘、哔哩哔哩** 扫码/凭证绑定，同构代理支持 `X-TVBox-Capture-Cookies: 1` 多跳 `302` `Set-Cookie` 累积捕获与 `pollInFlightRef` 扫码轮询互斥保护。
   - **深度协议适配**：夸克/UC 定期剔除过期 `__puus` 调用 `/1/clouddrive/auth/pc/flush` 续期、自动转存 `TVBox缓存` 获取账号级下载带宽、UC `entry=ft` + `__pugs` 分享直下兜底；百度匿名 `BDCLND` + `shorturlinfo` 多层子目录全集展开与 `PCS dlink / streaming M3U8` 双通道；阿里 `/adrive/v3/file/list_by_share` 匿名枚举与 `refresh_token` 自动轮换。

5. **双核自适应 4K 容灾播放器**
   - **Core 1（原生 HLS / MSE）**：`hls.js`（WebWorker）+ `mpegts.js`，自动优选 `avc1` H.264 变体规避 MSE HEVC-in-TS 崩溃，支持三套请求头逐跳探测、HTML 嵌套流解包、`recoverMediaError()` 自愈与同源备线自动故障切换，并内置控件双击防误触全屏保护。
   - **Core 2（WebCodecs + WebGL2 4K 核）**：流式 EBML/Matroska (`.mkv`) 解复用 + RFC 6381 `hvc1` 解析 + GPU `VideoDecoder` 硬件解码 + WebGL2 杜比视界色调映射 + 内封字幕渲染。
   - **网盘原画 -> 普画无缝自愈**：当 4K 原画遇浏览器无法解码的杜比视界 Profile 5/7 或纯音频黑屏（`450ms` 检测）时，零报错自动切换至同盘「普画」云端 H.264 HLS 续播，同时保留一键唤起本机 `IINA / PotPlayer / VLC`。

6. **网页端隐藏管理员后台与网盘防滥用门禁（Better Auth + Cloudflare D1）**
   - 公开注册默认关闭（`disableSignUp: true`），隐藏管理入口位于 `/admin`（或在「设置 → 版本信息」连击 5 次进入）。
   - 网页端代理对网盘域名、分享站及携带网盘 `Referer` 的重定向流强制执行 Better Auth 校验（基于 Web Crypto `PBKDF2-SHA256` 与 `30s` 签名 `cookieCache`，分片请求 **0 次 D1 读取**），未授权访客返回 `HTTP 403 NETDISK_CLIENT_ONLY` 并引导下载桌面客户端；常规在线点播与直播对公众免登录开放。
   - **Tauri v2 桌面客户端**走本机 `127.0.0.1` Rust 代理，**无需登录网页账号、不经过 Cloudflare、无任何流量配额限制**。

---

## 目录结构

```text
tvbox-web/
├── crates/tvbox-core/              # Rust 跨端核心库（编译为浏览器 Wasm 并被 Tauri 原生静态链接）
├── shared/
│   ├── authEdgeCore.ts             # Better Auth 边缘/Node 双栈核心（D1 + SQLite + WebCrypto PBKDF2）
│   └── netdiskPolicy.ts            # 网盘代理域名、Referer 与重定向门禁策略（前后端共用）
├── migrations/
│   └── 0001_better_auth.sql        # Cloudflare D1 认证与系统设置表迁移 SQL
├── functions/api/
│   ├── proxy.ts                    # Cloudflare Pages Functions 边缘流式代理（含裸 IP Socket 与网盘门禁）
│   ├── auth/[[path]].ts            # Better Auth 认证接口 (`/api/auth/*`)
│   ├── access/status.ts            # 当前网页访问权限与客户端下载地址查询
│   └── admin/[[path]].ts           # 首次管理员初始化、授权用户管理与下载地址配置
├── server/
│   ├── localAuthDb.ts              # Vite 开发/预览本地 SQLite (`.tvbox-auth.sqlite`) 桥接
│   └── proxyCore.ts                # Vite 同构高并发流式加速代理（32x~128x Range + 32x~224x HLS）
├── src-tauri/                      # Tauri v2 桌面端宿主与本机 Axum 高并发代理 (`local_proxy.rs`)
├── src/
│   ├── auth/webAccess.ts           # Better Auth 前端会话、权限状态与管理 API
│   ├── router/appRouter.ts         # HTML5 History SPA 路由器
│   ├── wasm/                       # Wasm 模块桥接层与 wasm-bindgen 构建产物 (`pkg/`)
│   ├── transport/proxyClient.ts    # Web / Tauri 双端代理自动路由与 HLS 预取计划客户端
│   ├── engine/                     # 订阅加载器、单源隔离路由器、五大网盘/B站扫码认证与站点适配器
│   ├── player/                     # 双核 4K 容灾播放器与 MKV WebCodecs + WebGL2 渲染管线
│   ├── components/                 # 影院视图、双栏聚合搜索、扫码弹窗、隐藏管理后台与下载引导
│   └── styles/tvbox.css            # 深色影院主题样式
├── docs/                           # VitePress 官方文档中心（新手指南、播放器对比、FAQ、更新日志与客户端下载页）
├── tests/
│   ├── unit/                       # Vitest 单元测试与多线程吞吐基准测试
│   └── e2e/                        # Playwright 全栈确定性验收 + 实网真源播放验收
└── scripts/
    ├── build_wasm.sh               # 编译 Rust 核心库至 src/wasm/pkg/
    └── bootstrap_and_verify.sh     # 7 阶段全链路构建与自动化验收脚本
```

---

## 快速开始

### 1. 本地开发启动（Web + 本地高并发加速代理）

```bash
npm run build:wasm
npm install
npm run dev
```

本地开发模式自动使用项目根目录 `.tvbox-auth.sqlite` 存储 Better Auth 账号与配置；访问 `/admin`（或在设置页连击版本号 5 次）即可初始化本地管理员账号。

### 2. 部署到 Cloudflare Pages（含 Better Auth + D1）

```bash
# 1. 创建 D1 数据库并执行表结构迁移
npx wrangler d1 create tvbox-auth
# 将输出的 database_id 填入 wrangler.toml 的 [[d1_databases]]
npx wrangler d1 execute tvbox-auth --remote --file=migrations/0001_better_auth.sql

# 2. 在 Cloudflare Pages -> Settings -> Environment Variables 配置：
#    - BETTER_AUTH_SECRET: 32 位以上随机密钥（必填，如 openssl rand -hex 32）
#    - ADMIN_EMAIL / ADMIN_PASSWORD: 可选，冷启动自动创建管理员；不配则首次访问 /admin 页面初始化
#    - VITE_APP_DOWNLOAD_URL: 可选，桌面客户端默认下载链接（也可在 /admin 后台动态修改）

# 3. 构建并发布
npm run build
npx wrangler pages deploy dist
```

### 3. 运行或打包 Tauri v2 桌面客户端

```bash
npm run tauri:dev
npm run tauri:build
```

### 4. 本地预览或构建 VitePress 文档站

```bash
npm run docs:dev
npm run docs:build
```

### 5. 全链路测试与实网验收

```bash
npm run test:rust                 # Rust 核心脱壳、Punycode、M3U8 净洗与直播解析单测
npm run test:unit                 # 前端适配器、流式并发基准、网盘鉴权自愈、路由与门禁单测
npm run test:e2e                  # Playwright 全栈闭环与实网真源播放验收
bash scripts/bootstrap_and_verify.sh  # 一键执行全部 7 阶段构建与验收
```

---

## ⚖️ 开源协议与免责声明

- **开源协议**：本项目源代码基于 **[MIT License](./LICENSE)** 开源，按「现状（AS IS）」提供，不附带任何明示或默示担保。
- **纯空壳工具声明**：**地道影视 · AUV** 仅作为开源纯空壳播放器软件，**不内置、不存储、不托管、不传播、不分发**任何第三方影视片源、电视直播流地址或网盘资源。
- **合法使用与责任归属**：所有点播源、直播地址及网盘链接均需由用户自行合法获取与配置；本项目仅限学习交流与个人合法媒体播放研究使用，严禁用于任何违法或侵犯版权 / 知识产权的行为。因使用第三方资源产生的一切法律与版权责任由用户自行承担，与本项目及作者无关。
- 完整条款请参阅 **[免责声明（DISCLAIMER.md）](./DISCLAIMER.md)** 与 **[MIT License（LICENSE）](./LICENSE)**。

---

## ☕ 赞赏支持

如果 **地道影视 · AUV** 帮到了你，欢迎请作者喝杯咖啡，支持项目持续维护与更新：

- **Ko-fi**（支持 PayPal / 信用卡）：[https://ko-fi.com/zhipeng0216](https://ko-fi.com/zhipeng0216)

**微信赞赏码**（微信扫一扫）：

<p>
  <img src="public/sponsor/wechat-reward.jpg" alt="微信赞赏码" width="220" />
</p>
