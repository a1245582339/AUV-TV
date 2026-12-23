# 地道影视（AUV）Web + Tauri v2 全栈双端同构技术架构

**地道影视（AUV）** 采用 **「Rust 跨端核心库 (`tvbox-core`) + 三态同构流式加速代理 (`/api/proxy`) + 影视仓/OK影视 (`FongMi`) 标准交互引擎 + 双核自适应 4K 容灾播放器」** 的同构架构。同一套前端与核心协议代码可同时部署于 **Cloudflare Pages 边缘无服务器架构** 与 **Tauri v2 跨平台原生桌面客户端（macOS / Windows / Linux）**。

---

## 1. 全局系统分层架构

```mermaid
flowchart TB
  subgraph ClientUI["前端应用层 (React 18 + HTML5 History SPA Router)"]
    Router["SPA 路由与快照栈 (/ · /search · /detail · /play · /live · /cloud · /admin)"]
    UX["影视仓 / OK影视 标准交互 (首页海报 -> 双栏聚合搜索 -> 单源隔离详情)"]
    Store["本机持久化存储 (localStorage: 订阅记录 / 观看进度 / 网盘凭证 / 播放偏好)"]
  end

  subgraph BrowserCompute["浏览器 / WebView 本地计算层"]
    WasmCore["Rust Wasm 核心 (tvbox-core: Punycode / 多层订阅脱壳 / M3U8 广告净洗 / 直播解析)"]
    SpiderEngine["多源解析路由器 (spiderRouter: 豆瓣 / MacCMS / 21路采集池 / 5大网盘 / B站)"]
    QuickJSSandbox["QuickJS Wasm 隔离沙箱 (drpy / JS 源安全执行)"]
    DualPlayer["双核 4K 容灾播放器 (Core 1: HLS.js + MPEGTS.js | Core 2: MKV WebCodecs + WebGL2 DV)"]
  end

  subgraph Transport["同构网络传输与门禁层 (/api/proxy)"]
    ProxyClient["同构代理客户端 (proxyClient.ts: X-TVBox-* 头封装 / HLS 预取计划注册)"]
    EdgeProxy["Cloudflare Pages Functions (functions/api/proxy.ts: 无状态流式转发 + cloudflare:sockets 裸IP直连)"]
    NodeProxy["Vite 本地开发/预览代理 (server/proxyCore.ts: 32x~128x Range + 32x~224x HLS 内存加速)"]
    TauriProxy["Tauri 本机回环代理 (src-tauri/local_proxy.rs: 127.0.0.1 随机端口 Axum + 32x Range + 96x HLS)"]
  end

  subgraph AuthLayer["网页端认证与防滥用门禁 (仅 Web 端生效)"]
    BetterAuth["Better Auth + PBKDF2-SHA256 (shared/authEdgeCore.ts: 30s 签名 cookieCache 零库读校验)"]
    NetdiskPolicy["网盘域名与重定向策略 (shared/netdiskPolicy.ts: HTTP 403 NETDISK_CLIENT_ONLY)"]
    AuthDB["Cloudflare D1 (线上) / .tvbox-auth.sqlite (本地开发)"]
  end

  subgraph Upstreams["外部上游生态 (纯客户端实时拉取 · 零内置片源)"]
    SubHost["TVBox 订阅配置源 (单仓 / 多仓 / PNG隐写 / AES-CBC / Gzip)"]
    VodCDN["MacCMS 点播采集站 & IPTV 直播流 (HLS / MP4 / FLV / 伪装图片头 TS)"]
    CloudDrives["五大网盘 & B站官方接口 (夸克 / UC / 百度 / 阿里 / 123云盘 / Bilibili)"]
  end

  Router --> UX
  UX --> Store
  UX --> SpiderEngine
  UX --> DualPlayer
  SpiderEngine --> WasmCore
  SpiderEngine --> QuickJSSandbox
  SpiderEngine --> ProxyClient
  DualPlayer --> WasmCore
  DualPlayer --> ProxyClient

  ProxyClient -->|"线上 Web 环境"| EdgeProxy
  ProxyClient -->|"本地 npm run dev"| NodeProxy
  ProxyClient -->|"Tauri 桌面客户端"| TauriProxy

  EdgeProxy --> NetdiskPolicy
  NodeProxy --> NetdiskPolicy
  NetdiskPolicy --> BetterAuth
  BetterAuth --> AuthDB

  EdgeProxy --> SubHost
  EdgeProxy --> VodCDN
  EdgeProxy -->|"仅授权账号放行"| CloudDrives
  NodeProxy --> VodCDN
  NodeProxy --> CloudDrives
  TauriProxy -->|"免登录 · 本机带宽满速直连"| SubHost
  TauriProxy -->|"免登录 · 本机带宽满速直连"| VodCDN
  TauriProxy -->|"免登录 · 本机带宽满速直连"| CloudDrives
```

### 各层核心职责与代码映射

| 架构分层 | 核心目录 / 文件 | 关键工程职责 |
| :--- | :--- | :--- |
| **Rust 跨端核心层** | `crates/tvbox-core/src/`<br>`src/wasm/coreBridge.ts` | 纯 Rust 实现 `url_norm.rs`（中文 IDN Punycode 归一化与相对路径解析）、`unwrap.rs`（多态配置脱壳）、`m3u8.rs`（`#EXT-X-DISCONTINUITY` 插播广告净洗）、`live.rs`（M3U/`#genre#` 直播源解析）；Web 端编译为 Wasm，Tauri 端原生静态链接。 |
| **交互与路由层** | `src/router/appRouter.ts`<br>`src/App.tsx`<br>`src/components/` | HTML5 History SPA 路由、搜索快照无损恢复、零术语极简影院 UI、隐藏式 `/admin` 管理后台、移动端/桌面端分离手势防误触（含播放器控件双击防全屏冒泡保护）。 |
| **多源爬虫与协议层** | `src/engine/configLoader.ts`<br>`src/engine/spiderRouter.ts`<br>`src/engine/adapters/` | 站点能力自动分级（`douban` / `maccms` / `csp_vod` / `netdisk` / `drpy` / `bili`）、21 路高速 H.264 采集站优先级槽位分配、五网盘分享目录递归展开与官方扫码会话保活。 |
| **同构代理与加速层** | `src/transport/proxyClient.ts`<br>`functions/api/proxy.ts`<br>`server/proxyCore.ts`<br>`src-tauri/src/local_proxy.rs` | 统一还原 `User-Agent` / `Referer` / `Origin` / `Cookie`、多跳 `302` `Set-Cookie` 累积捕获、订阅 `hosts` 映射（仅限明文 HTTP 避免破坏 HTTPS SNI）、伪装图片头 TS 剥离，以及本地/桌面端多线程 Range + HLS 预取加速。 |
| **网页门禁与权限层** | `shared/authEdgeCore.ts`<br>`shared/netdiskPolicy.ts`<br>`migrations/0001_better_auth.sql` | Better Auth + Cloudflare D1（本地回退 `.tvbox-auth.sqlite`），Web Crypto `PBKDF2-SHA256`（< 2ms 边缘 CPU 开销），`30s` 签名 `cookieCache` 实现视频分片零数据库读取鉴权。 |
| **双核 4K 播放层** | `src/player/DualCorePlayer.tsx`<br>`src/player/mkvWebCodecsCore.ts` | `hls.js` + `mpegts.js` 原生 MSE 内核与流式 EBML/MKV + WebCodecs `VideoDecoder` + WebGL2 杜比视界色调映射内核协同，具备在线备线自动故障切换与网盘 `原画 -> 普画` 云端 HLS 无缝救援。 |

---

## 2. 订阅脱壳与「影视仓 / OK影视」标准交互数据流

为彻底解决传统网页播放器「打开详情页瞬间向数十个源站发请求导致卡死」以及「不同源站剧集列表混杂串源」的两大痛点，系统严格遵循 **影视仓 / OK影视 (`FongMi`)** 的单源隔离模型：

```mermaid
flowchart LR
  Boot["输入订阅 URL (如中文域名 / 图片隐写源)"] --> WasmUnwrap["Rust Wasm 脱壳流水线 (Punycode -> Gzip -> PNG **+Base64 -> 2423 Hex-AES -> 非标JSON清洗)"]
  WasmUnwrap --> Classify["站点能力分级 & 槽位注册 (核心影视站优先分配高速 H.264 源)"]
  Classify --> Home["首页推荐流 (默认 indexs:1 或豆瓣热播海报)"]

  Home -->|"点击任意海报 (不直跳详情)"| AggSearch["双栏跨站聚合搜索页 (/search?q=片名)"]
  AggSearch --> WorkerPool["6 并发流式搜索池 (核心影视站与网盘站交替派发 · 单站独立超时隔离)"]
  WorkerPool --> LeftSidebar["左侧站点实时计数栏 (全部 / 厂长 / 玩偶 / 四盘 / 量子...)"]
  LeftSidebar -->|"点击具体站点结果卡片"| ScopedDetail["单源严格隔离详情页 (/detail/:siteKey/:vodId)"]

  ScopedDetail -->|"严格限定当前 (siteKey, vodId) · 零跨站混源"| Play["双核播放器 (/play/:siteKey/:vodId)"]
  ScopedDetail -->|"当前源不满意 · 点击「搜索其他源」"| AggSearch
```

### 详情页零请求风暴设计
1. **主源命中即短路**：网盘详情页（`buildMultiCloudPlayLines`）优先解析当前页面提取到的原生网盘分享链接（上限 6 条并发）；只要原生链接解析出 `>= 1` 条可用选集线路，**立即跳过** PanSou 与兄弟网盘站救援请求。
2. **故障域名 10 分钟冷却 (`failedOriginCooldown`)**：任何返回 `HTTP 403/404/5xx`、连接超时或被 Cloudflare 质询拦截的镜像源自动进入 10 分钟冷却池，后续请求直接跳过死链，不阻塞并发队列。
3. **搜索与救援三级缓存 + `AbortSignal` 即时取消**：PanSou 与兄弟站救援结果享有 3 分钟内存缓存；路由切换离开搜索页或详情页时立即触发 `AbortController.abort()` 回收在途请求。
4. **采集站竞速回退 (`cspVodSearch`)**：优先以 `2.5s` 紧凑超时探测主分配源，未命中时通过 `Promise.any` 并发竞速后备采集源（`2.8s` 超时），确保总耗时严格控制在聚合搜索 `6.5s` 预算之内。

---

## 3. 三态同构网络代理与高并发流式加速引擎

前端统一通过 `src/transport/proxyClient.ts` 生成代理请求，在不同运行环境下自动路由到对应的后端实现：

| 维度 | Cloudflare Pages (`functions/api/proxy.ts`) | Vite 本地开发/预览 (`server/proxyCore.ts`) | Tauri v2 桌面端 (`src-tauri/src/local_proxy.rs`) |
| :--- | :--- | :--- | :--- |
| **监听位置** | Cloudflare 全球边缘 Worker | 本地 Node HTTP 中间件 (`/api/proxy`) | 本机回环 `127.0.0.1:{random_port}` (Axum + Tokio) |
| **网盘门禁策略** | **强制校验 Better Auth 会话**（含重定向终点二次校验），未授权返回 `403 NETDISK_CLIENT_ONLY` | 默认校验本地 `.tvbox-auth.sqlite` 会话 | **完全免登录、无门禁、不经过 Cloudflare** |
| **公网裸 IPv4 直连** | 通过 `cloudflare:sockets` 原生 TCP 绕过 Workers `Error 1003` 限制，流式解码 Chunked 响应 | Node `http`/`https` 原生直连 | Rust `reqwest` 原生直连 |
| **直链 Range 并发加速** | 边缘零缓冲单流透传（保护 Worker 并发配额） | `64 KiB` 冷探测 + `32x` 并发（严重限速自动裂变为 `128x × 64 KiB` 微条带）+ 多 IPv4 DNS 轮询 + 慢连接对冲 + `192 MiB` LRU 缓存 | `64 KiB` 冷探测 + `32 × 512 KiB` 并发分片 + `64 MiB` 滑动预读 + `192 MiB` LRU 内存缓存 |
| **HLS 切片预取加速** | `POST ?hls_plan` 返回 `204` 降级为单切片流式剥离转发 | `32x -> 224x` 自适应并发预取（向前预取 `48~240` 切片，`256 MiB` 内存池） | `96` 并发 Semaphore 预取（网盘流向前预取 `160` 切片，常规流 `64` 切片，`256 MiB` 内存池） |
| **伪装 TS 头实时剥离** | 流式扫描前 `8 KiB` 定位连续 188 字节 `0x47` 同步字，剥离伪造 PNG/JPG 头并修正 `video/mp2t` | 内存切片级同步剥离并修正 `Content-Type` | Rust 零拷贝切片剥离（兼容 fMP4 `ftyp`/`moof` 保护） |

### 多线程流式加速与网盘门禁时序图

```mermaid
sequenceDiagram
  autonumber
  participant Player as "DualCorePlayer / spiderRouter"
  participant Proxy as "同构代理 (/api/proxy)"
  participant Auth as "Better Auth (仅 Web 端)"
  participant CDN as "网盘 OSS / 点播 HLS CDN"

  alt 场景 A：网盘 4K MP4 / MKV 原画直链播放
    Player->>Proxy: "GET /api/proxy?media=1&url=<直链> (Range: bytes=0-)"
    opt 线上 Cloudflare Pages / Web 环境
      Proxy->>Auth: "校验签名 cookieCache (0 次 D1 数据库读取)"
      Auth-->>Proxy: "未授权则立即拦截返回 403 NETDISK_CLIENT_ONLY"
    end
    Proxy->>CDN: "1. 极速冷启动探测 (Range: bytes=0-65535)"
    CDN-->>Proxy: "206 Partial Content (获取总大小 TotalSize + 首包 64 KiB)"
    Proxy-->>Player: "立即刷出前 64 KiB (首包 < 400ms，video 瞬间解析 moov/EBML 头)"
    par 32~128 并发微块滑窗拉取 (64 MiB Read-Ahead)
      Proxy->>CDN: "Worker 1: Range bytes=65536-524287 (补齐 Chunk 0)"
      Proxy->>CDN: "Worker 2..32: 并发拉取后续 512 KiB 分片 (多 IP 轮询 + 慢连接对冲)"
    end
    CDN-->>Proxy: "乱序到达写入 192 MiB LRU 内存池，按序拼接字节流"
    Proxy-->>Player: "持续高吞吐输出 206 流 (聚合速率 16~45+ MB/s)"
  else 场景 B：在线点播 / 云端转码 HLS (.m3u8) 播放
    Player->>Proxy: "逐跳拉取 Master/Child M3U8 (自动尝试无Referer / 同源Referer / okhttp)"
    Proxy-->>Player: "返回清单 -> Wasm 剔除广告片段 -> 重写切片与 #EXT-X-KEY 为代理绝对 URL"
    Player->>Proxy: "POST /api/proxy?hls_plan=<planId> (注册切片队列与请求头)"
    par 后台并发预取窗口 (32x~224x / Rust 96x)
      Proxy->>CDN: "并发预拉取后续 48~240 个 TS/fMP4 切片并剥离伪装 PNG 头"
    end
    Player->>Proxy: "hls.js WebWorker 请求 hls_seq=0, 1, 2..."
    Proxy-->>Player: "直接从 256 MiB 内存池零延迟命中返回 (X-TVBox-Accel)"
  end
```

---

## 4. 五大网盘与 B 站协议解析及会话自愈架构

网盘适配器（`src/engine/adapters/netdiskAdapter.ts` 与 `src/engine/cloudQrAuth.ts`）在不依赖任何第三方中转后端的前提下，直接通过同构代理对接各家官方客户端协议：

```mermaid
flowchart TB
  subgraph QRAuth["手机官方 App 扫码认证 (cloudQrAuth.ts + QrLoginModal.tsx)"]
    Mutex["pollInFlightRef 轮询互斥锁 (防止并发轮询消耗单次 CAS service_ticket)"]
    QuarkQR["夸克扫码: uop.quark.cn (client_id=532) -> account/info 捕获 __pus + __puus"]
    UcQR["UC 扫码: api.open.uc.cn (client_id=381) -> 预种 drive.uc.cn ctoken -> 校验 file/sort 真实登录态"]
    BaiduQR["百度扫码: passport.baidu.com -> 捕获 BDUSS + STOKEN"]
    AliQR["阿里扫码: passport.aliyundrive.com -> bizExt 解码持久化 refresh_token"]
    Pan123Auth["123云盘 / B站: AccessToken 登录 & passport.bilibili.com 扫码捕获 SESSDATA"]
  end

  subgraph ShareExpand["匿名分享多层目录递归展开 (最多 4 层 · 自动过滤花絮/非视频文件)"]
    QExpand["夸克 / UC: sharepage/token -> sharepage/detail 分页递归 -> 生成 原画 + 普画 双线路"]
    BExpand["百度网盘: 首页捕获 BAIDUID/PANPSC -> share/verify 注入 BDCLND -> shorturlinfo 获取 shareid+uk -> share/list 展开全集"]
    AExpand["阿里云盘: get_share_token -> /adrive/v3/file/list_by_share 匿名枚举 (无需个人 drive_id)"]
    PExpand["123云盘: 多镜像域名自动切换 /b/api/share/get 分页递归"]
  end

  subgraph PlaybackResolve["高码率播放流解析与会话自愈"]
    PuusFlush["夸克 / UC 会话保活: 存在 __pus/_UP_A4A_11_ 时先剔除过期 __puus -> /auth/pc/flush 续期 (12min TTL)"]
    SaveCache["账号级提速转存: 自动转存至「TVBox缓存」目录 (满20个自动清理旧缓存 / 空间不足 32003 自动清空重试)"]
    UcDownload["UC 专属下载链路: file/download?entry=ft -> 401 自动强制重刷 -> 降级 entry=ft 分享直下 (捕获 __pugs)"]
    BaiduStream["百度双通道: PCS filemetas dlink 原画直链 -> 失败自动回退 /api/streaming M3U8 (4K/1080/720)"]
    Preflight["64 字节 Range 预检 (probeRawStreamPlayable): 拦截 OSS 401/403 触发二次会话重刷"]
  end

  Mutex --> QuarkQR & UcQR & BaiduQR & AliQR & Pan123Auth
  QuarkQR & UcQR --> PuusFlush --> SaveCache --> UcDownload --> Preflight
  BaiduQR --> BExpand --> BaiduStream
  QExpand --> PuusFlush
  AliQR --> AExpand
  Pan123Auth --> PExpand
```

---

## 5. 双核 4K 播放器与三级自动容灾状态机

针对浏览器原生 `<video>` 无法直接播放 `.mkv` 封装、不支持 HEVC-in-TS、或在杜比视界（Dolby Vision Profile 5/7）片源上出现「有声音无画面黑屏」的行业通病，`DualCorePlayer.tsx` 实现了三级无感自愈状态机：

```mermaid
flowchart TD
  Start(["用户点击选集播放"]) --> Resolve["spiderRouter.resolveEpisodePlayback"]

  Resolve -->|"在线 HLS (.m3u8)"| HlsSelect["pickBestHlsVariantUrl (优先选择 avc1 H.264 变体 · 规避 MSE HEVC-in-TS 崩溃)"]
  HlsSelect --> Core1Hls["Core 1: hls.js WebWorker + MSE 播放"]

  Resolve -->|"网盘 / 直链 MP4"| Core1Mp4["Core 1: HTML5 video + 32x 并发 Range 播放"]
  Resolve -->|"4K MKV 容器"| CheckPref{"首选内核配置?"}
  CheckPref -->|"wasm4k"| Core2Mkv["Core 2: MkvWebCodecsSession (流式 EBML 解复用 + RFC6381 hvc1 解析 + GPU VideoDecoder + WebGL2 DV 着色器)"]
  CheckPref -->|"默认 auto"| Core1Mp4

  Core1Hls -->|"MEDIA_ERROR"| RecoverMse["首次自动执行 hls.recoverMediaError()"]
  RecoverMse -->|"仍致命失败 / 流不可达"| OnlineFailover{"属于在线点播站且有同源备线?"}
  OnlineFailover -->|"是"| SwitchBackup["tryAutoOnlineLineFailover: 自动切换下一条同源备线并保留播放秒数"]
  SwitchBackup --> Resolve

  Core1Mp4 -->|"450ms 无视频轨黑屏 / 解码错误"| IsMkv{"是否为 MKV 且支持 WebCodecs?"}
  IsMkv -->|"是且未试过 Core 2"| Core2Mkv
  IsMkv -->|"否 (如 MP4 DV Profile 7)"| CloudRescue{"属于夸克 / UC / 百度 原画线路?"}
  Core2Mkv -->|"硬件不支持该 Profile"| CloudRescue

  CloudRescue -->|"是"| SwitchCloudHls["tryAutoCloudHlsRescue: 零报错无缝切换至同盘「普画」云端 H.264 HLS 并恢复进度"]
  SwitchCloudHls --> Resolve

  OnlineFailover -->|"否 (所有备线均耗尽)"| ErrorCard["展示错误卡片 (支持登录网盘 / 手动切线 / 一键唤起 IINA · VLC · PotPlayer)"]
  CloudRescue -->|"否"| ErrorCard
```

---

## 6. 网页端安全防滥用与 Better Auth 门禁架构

在公网 Cloudflare Pages 部署场景下，必须在「普通访客免登录流畅看剧」与「防止匿名爬虫/访客耗尽 Cloudflare Pages Functions 额度」之间取得精确平衡：

1. **前后端共享策略 (`shared/netdiskPolicy.ts`)**：
   - 精确匹配五大网盘官方 API 与下载域名、PanSou 搜索域名、主流网盘分享门户镜像集群，以及**携带网盘 `Referer` / `Origin` 的云存储 OSS 重定向直链**（注意将 `api.apibdzy.com` 等名称近似的普通在线点播采集站显式排除，不误伤公共点播）。
   - `functions/api/proxy.ts` 在发起上游请求前**及**跟随多跳 `302` 重定向落地后执行**双重域名校验**，彻底封堵开放重定向绕过。
2. **零数据库读取的高频分片鉴权 (`shared/authEdgeCore.ts`)**：
   - 无 Cookie 匿名请求直接同步短路放行（普通点播）或拒绝（网盘请求），零密码学与零 D1 开销。
   - 授权用户开启 `30s` HMAC 签名 `compact cookieCache`，播放 4K 视频产生的数千次并发 Range / HLS 分片请求完全在边缘内存中验签通过，**D1 数据库读取次数趋近于 0**。
   - 隐藏式管理后台（访问 `/admin` 或在「设置 → 版本信息」连击 5 次进入）与 `/api/access/status` 显式传入 `disableCookieCache: true`，确保管理员封禁账号或关闭某用户网盘权限时即时生效。

---

## 7. 全链路自动化验证体系

项目内置 `scripts/bootstrap_and_verify.sh` 一键闭环验收脚本，覆盖从底层 Rust 到实网播放的 7 个阶段：

1. **Rust 核心单测 (`crates/tvbox-core`)**：验证中文域名 Punycode、多层嵌套加密订阅脱壳、M3U8 `#EXT-X-DISCONTINUITY` 广告剔除与直播列表解析。
2. **Wasm 编译产物校验 (`scripts/build_wasm.sh`)**：生成浏览器端 `src/wasm/pkg/tvbox_core_bg.wasm`。
3. **Vitest 单元与高并发基准测试 (`tests/unit/`)**：覆盖 32 并发分片加速吞吐基准、180 KB/s 限速救活基准、SSRF 防护、伪装 PNG-TS 头剥离、网盘鉴权自愈、流指纹去重、双击防全屏冒泡等全部核心逻辑。
4. **TypeScript 严格类型检查与 Vite 生产构建**（`tsc --noEmit && vite build`）。
5. **Tauri v2 桌面宿主与本机 Rust 代理编译单测**（`cargo test --manifest-path src-tauri/Cargo.toml`）。
6. **Playwright 全栈确定性 E2E 验收 (`tests/e2e/tvbox.spec.ts` Test #1)**：端到端验证首页海报跳聚合搜索、单源隔离详情、百度子目录 39 集展开、UC 剔除脏 `__puus` 刷新播放、夸克原画失败自动救援至普画、伪装 PNG 头 HLS 与 AES-128 加密 HLS 播放、按钮双击零误触全屏。
7. **Playwright 实网订阅源验收 (`tests/e2e/tvbox.spec.ts` Test #2)**：挂载真实订阅源验证跨站聚合搜索、网盘单源详情隔离、厂长等在线源实网 H.264 HLS 解码出画与扫码弹窗。
