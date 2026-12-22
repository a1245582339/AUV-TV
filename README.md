# TVBox Web + Tauri v2 双端同构播放器

基于 **Rust WebAssembly 浏览器核心大脑 + 零缓冲同构网络代理 (`/api/proxy`) + 双核自适应 4K 播放器** 的空壳实时订阅播放器。同一套代码既可零成本静态托管至 **Cloudflare Pages**，也可直接编译为 **Tauri v2** 跨平台原生桌面应用（macOS / Windows / Linux）。

## 核心特性

1. **纯空壳实时挂载（零内置盗版资源）**
   - 冷启动仅呈现空壳配置弹窗，用户输入任意合规的 TVBox 订阅地址（如 `https://example.com/tvbox/config.json`，完整兼容中文 Punycode 域名、PNG 图片尾部 `**`+Base64 隐写、`2423` Hex-AES-128-CBC、Gzip、带注释与尾逗号的非标 JSON、单仓与多仓索引）后在客户端内存实时脱壳挂载。
   - 订阅记录、观看历史进度、收藏列表、扫码登录云盘凭证与播放器偏好全部存储在用户本机客户端。

2. **Rust 核心库双端复用 (`crates/tvbox-core`)**
   - **Web 端**：通过 `wasm-bindgen` 编译至源码树 `src/wasm/pkg/`，由 Vite 原生 ESM 与 `?url` 静态资源管线同时兼容 `npm run dev` 开发热更新与 `vite build` 生产打包，在浏览器内运行订阅脱壳、Punycode 归一化、相对路径解析、HLS `.m3u8` `#EXT-X-DISCONTINUITY` 插播广告净洗及 M3U / `#genre#` 直播列表解析。
   - **Tauri 桌面端**：在 `src-tauri` 中作为原生 Cargo 依赖直接链接，零重复逻辑。

3. **HTML5 History SPA 路由与完整前进后退栈 (`src/router/appRouter.ts`)**
   - 全站路由映射 `/`, `/live`, `/search?q=...`, `/history`, `/favorites`, `/cloud`, `/settings`, `/detail/:siteKey/:vodId`, `/play/:siteKey/:vodId?line=0&ep=0&t=0`，并配备 Cloudflare Pages `public/_redirects` 深链回退。
   - 详情页采用保留顶部导航栏的页面级路由视图，完整支持浏览器原生前进/后退键、触控板双指滑动返回、页内 `← 返回上一页` 以及搜索结果快照无损恢复。

4. **多源独立 CDN 线路聚合、流指纹去重与真切线**
   - 自动剥离 MacCMS 不可直播的 HTML `/share/` 包装组，并发扇出检索 15 路独立 VOD 采集源与订阅内原生站点，按第 1 集媒体流指纹（`host + pathname`）严格去重并展示真实流节点域名。
   - 播放器内切换线路时自动销毁并冲洗旧 `MediaSource` / `<video>` 缓冲区、匹配对应集数并保留当前播放秒数无缝续播。

5. **夸克网盘 / 阿里云盘 / 哔哩哔哩 手机 App 扫码登录与目录直连**
   - 同构代理层（Cloudflare Pages Functions、Vite Dev/Preview 中间件、Tauri Rust 本地代理）均支持 `X-TVBox-Capture-Cookies: 1` 多跳 `302` 重定向 `Set-Cookie` 累积捕获（完整获取夸克 4K 原画必需的 `__puus` 及 B 站 `SESSDATA`）。
   - 支持网盘站点（玩偶哥哥、四盘、我的云盘）、云盘中心与播放器鉴权提示一键唤起手机 App 扫码登录，支持夸克分享链接直解播放与个人夸克网盘文件夹浏览直连播放。

6. **双核自适应 4K 播放器**
   - **内核 1（原生 HLS / MSE）**：`hls.js` + `mpegts.js` + HTML5 `<video>`，支持智能直连优先与 CORS 异常自动回退反代、倍速、画面比例、跳过片头片尾与断点续播。
   - **内核 2（WebCodecs + WebGL2 4K 核）**：流式 EBML/Matroska (`.mkv`) 解复用 + 浏览器 GPU 硬件 `VideoDecoder` + WebGL2 杜比视界色彩映射着色器 + 内封 ASS/SRT 字幕渲染，并提供一键唤起本机 `IINA / PotPlayer / VLC` 外部播放器快捷入口。

7. **网页端管理员体系与网盘防滥用门禁（Better Auth + Cloudflare D1）**
   - 网页端集成 **Better Auth** 账号密码认证与内置管理员后台（关闭公开自主注册 `disableSignUp: true`），支持管理员在「设置 → 管理员后台」创建/删改指定授权用户并一键开关单用户的网页端网盘权限。
   - **边缘硬拦截**：`functions/api/proxy.ts` 与 `server/proxyCore.ts` 对夸克 / UC / 百度 / 阿里 / 123 云盘、PanSou 及网盘分享站域名强制校验 Better Auth 会话（基于签名 `cookieCache` 零 D1 读取开销验证），未授权访客直接返回 `HTTP 403 NETDISK_CLIENT_ONLY`，杜绝无限薅 Cloudflare Pages Functions 额度；常规在线点播与直播仍对公众开放。
   - **桌面客户端无限制**：Tauri v2 桌面端通过本机 Rust 代理（`127.0.0.1`）直连网盘，无需网页登录且无任何流量限制；非指定用户在网页端点击网盘入口时自动引导下载桌面客户端 App（支持 `VITE_APP_DOWNLOAD_URL` 或管理员后台动态配置）。

## 目录结构

```text
tvbox-web/
├── crates/tvbox-core/              # Rust 核心库（编译为浏览器 Wasm 并被 Tauri 原生链接）
├── shared/
│   ├── authEdgeCore.ts             # Better Auth 边缘/Node 双栈核心（D1 + SQLite + WebCrypto PBKDF2）
│   └── netdiskPolicy.ts            # 网盘代理域名与 Header 策略（服务端 + 客户端共用）
├── migrations/
│   └── 0001_better_auth.sql        # Cloudflare D1 认证与设置表结构迁移 SQL
├── functions/api/
│   ├── proxy.ts                    # Cloudflare Pages Functions 边缘流式代理（含网盘权限拦截）
│   ├── auth/[[path]].ts            # Better Auth 认证入口 (`/api/auth/*`)
│   ├── access/status.ts            # 当前网页访问权限与客户端下载地址查询
│   └── admin/[[path]].ts           # 首次管理员初始化、指定用户管理与下载地址配置
├── server/
│   ├── localAuthDb.ts              # Vite 开发/预览本地 SQLite (`.tvbox-auth.sqlite`) 桥接
│   └── proxyCore.ts                # Vite 开发/预览同构代理与认证中间件
├── public/_redirects               # Cloudflare Pages SPA 深链路由回退规则
├── src-tauri/                      # Tauri v2 桌面端宿主与本机回环流式代理
├── src/
│   ├── auth/webAccess.ts           # Better Auth 前端客户端、权限状态与管理 API
│   ├── router/appRouter.ts         # HTML5 History SPA 路由器
│   ├── wasm/                       # Wasm 模块桥接层与 wasm-bindgen 源码构建产物 (pkg/)
│   ├── transport/                  # Web / Tauri 双端代理自动路由客户端
│   ├── engine/                     # 订阅加载器、多源独立 VOD 聚合、云盘官方扫码认证与站点适配器
│   ├── player/                     # 双核播放器与 MKV WebCodecs + WebGL2 渲染管线
│   ├── components/                 # TVBox 风格视图、登录弹窗、管理员后台与客户端下载引导
│   └── styles/tvbox.css            # 深色影院主题样式
├── tests/
│   ├── unit/                       # Vitest 单元测试
│   └── e2e/                        # Playwright 端到端闭环（直接针对 Vite Dev Server 与真源实测）
└── scripts/
    ├── build_wasm.sh               # 编译 Rust 核心库至 src/wasm/pkg/
    └── bootstrap_and_verify.sh     # 全链路构建与自动化验收脚本
```

## 快速开始

### 1. 构建 Wasm 并启动 Web 开发环境

```bash
npm run build:wasm
npm install
npm run dev
```

本地开发模式自动使用项目根目录 `.tvbox-auth.sqlite` 存储 Better Auth 账号与配置，首次打开网页点击右上角「初始化管理员」即可创建首个管理员账号（也可通过环境变量 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 预置）。

### 2. 部署到 Cloudflare Pages（含 Better Auth + D1）

```bash
# 1. 创建 D1 数据库并执行表结构迁移
npx wrangler d1 create tvbox-auth
# 将返回的 database_id 填入 wrangler.toml 的 [[d1_databases]]（或在 Pages 控制台绑定变量名 DB）
npx wrangler d1 execute tvbox-auth --remote --file=migrations/0001_better_auth.sql

# 2. 在 Cloudflare Pages -> Settings -> Environment Variables 配置 Secrets：
#    - BETTER_AUTH_SECRET: 32位以上随机密钥（必填，如 openssl rand -hex 32）
#    - ADMIN_EMAIL / ADMIN_PASSWORD: 可选，冷启动自动创建初始管理员；不配则首次访问页面初始化
#    - VITE_APP_DOWNLOAD_URL: 可选，桌面客户端默认下载链接（也可在管理员后台动态修改）

# 3. 构建并发布
npm run build
npx wrangler pages deploy dist
```

### 3. 运行或打包 Tauri v2 桌面端 App

```bash
npm run tauri:dev
npm run tauri:build
```

### 4. 运行全量测试与验收套件

```bash
npm run test:rust   # Rust 核心脱壳、Punycode、M3U8 净洗与直播解析单测
npm run test:unit   # 前端代理安全、流指纹去重、SPA 路由、多跳 Cookie 与持久化单测
npm run test:e2e    # Playwright 针对 Vite Dev Server 的完整路由、真切线、扫码与真源验收
```
