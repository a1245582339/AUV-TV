# 双端同构技术架构

本项目采用 **「浏览器 Wasm 核心大脑 + 极薄同构网络代理 + 桌面端本机 Rust 加速代理」** 的双端同构架构。

## 1. 分层设计总览

### 第一层：Rust 共享核心 (`crates/tvbox-core`)

由纯 Rust 编写，同时编译为浏览器 `wasm32-unknown-unknown`（`src/wasm/pkg/`）与桌面端原生 `rlib`（被 `src-tauri` 直接链接）：

1. **IDN Punycode 与相对路径解析 (`url_norm.rs`)**：将含非 ASCII 字符的域名规范化为标准 ASCII Punycode URL，正确解析相对路径脚本与直播地址。
2. **多态订阅脱壳流水线 (`unwrap.rs`)**：依次识别并解包 Gzip、图片尾随 Base64、文本 Base64、AES 包装、BOM / 注释 / 尾随逗号非标 JSON，并区分单仓（`sites` / `lives`）与多仓（`urls` / `storeHouse`）。
3. **HLS `.m3u8` 广告净洗 (`m3u8.rs`)**：补全相对切片 URI，自动识别并剔除点播清单中的 `#EXT-X-DISCONTINUITY` 插播广告片段。
4. **直播源解析 (`live.rs`)**：统一解析标准 `#EXTM3U` 与传统 `分组,#genre#` 多线列表。

### 第二层：同构网络代理层 (`/api/proxy`)

| 运行环境 | 实现文件 | 特点与权限边界 |
| :--- | :--- | :--- |
| **Cloudflare Pages (Web)** | `functions/api/proxy.ts` | 无状态边缘流式转发，防 SSRF；对网盘域名、分享站及网盘 `Referer` 强制校验 Better Auth 会话，未授权直接返回 `403 NETDISK_CLIENT_ONLY` |
| **Vite 本地开发 / 预览** | `server/proxyCore.ts` | Node 流式代理 + 并发 Range / HLS 预取，挂载本地 `.tvbox-auth.sqlite` 与 Better Auth 中间件 |
| **Tauri v2 桌面端** | `src-tauri/src/local_proxy.rs` | 用户本机进程启动 `127.0.0.1:{random_port}` 原生 Axum + Reqwest 并发代理（32x Range + 96x HLS），**无登录鉴权、不经过 Cloudflare、无配额限制** |

### 第三层：网页端认证与权限核心 (`shared/authEdgeCore.ts` + `shared/netdiskPolicy.ts`)

- 认证框架：**Better Auth**（开启 `admin` 插件，关闭公开注册 `disableSignUp: true`）。
- 密码哈希：基于标准 Web Crypto `PBKDF2-SHA256`（100,000 次迭代），在 Cloudflare Workers 原生 C++ 密码引擎下耗时 < 2ms，稳定运行于免费额度内。
- 会话校验：采用 HMAC 签名 `compact cookieCache`，在视频分片高频请求期间实现零 D1 读取开销；管理后台与状态刷新接口使用 `disableCookieCache: true` 保证权限变更即时生效。

### 第四层：多协议解析与双核 4K 播放器 (`src/engine/` & `src/player/`)

- **解析引擎**：原生支持标准 MacCMS JSON/XML、QuickJS Wasm 隔离沙箱脚本、跨站并发聚合检索与流指纹去重（`host + pathname`）。
- **Core 1（HLS / MSE / `<video>`）**：集成 `hls.js` 与 `mpegts.js`，支持伪装图片头 MPEG-TS 切片自动剥离、断流自动故障切线、倍速、跳过片头片尾与断点续播。
- **Core 2（WebCodecs + WebGL2）**：面向 4K `.mkv` 容器的流式 EBML 解复用、GPU 硬件 `VideoDecoder` 解码与杜比视界色彩映射，并支持一键唤起本机外部播放器。
