# AUV-TV（地道影视 · AUV）系统架构设计规范

本文档定义 **AUV-TV（地道影视 · AUV）** 全平台客户端（Web 网页端、Tauri v2 桌面端、Android 手机端、Android TV 电视端）的整体技术架构、基于用户个人网盘的「我的设备 / 关联设备」多端同步协议、自适应高并发代理与防盗链恢复、应用私有加密离线缓存、原生弹幕/多音轨/外挂字幕、双轨源测速过滤及追更正片核验规范。

> 关于未知第三方 `spider.jar` 的渐进兼容与后续规划，请结合参阅 **[未来规划（ROADMAP.md）](./ROADMAP.md)**；按端独立发版规范请参阅 **[AGENTS.md](./AGENTS.md)**。

---

## 一、全平台架构总览与分层边界

AUV-TV 坚持**纯空壳本地规则驱动**架构：播放器本体不内置、不托管、不中转任何影视内容库；订阅源解析、网盘直链鉴权、流媒体测速、离线加密缓存、弹幕匹配与剧集追更校验均由用户终端设备直接驱动；跨设备协同完全基于**用户自有个人网盘**（夸克网盘 / UC 网盘 / 阿里云盘 / 百度网盘 / 123云盘）根目录 **`/地道影视同步/`** 完成，**零第三方同步服务器、零账号体系**。

```mermaid
flowchart TB
  subgraph Clients["四端客户端矩阵"]
    Web["Web 网页端 (Cloudflare Pages)\nsrc/ · DualCorePlayer · 分类/搜索联想/弹幕/多音轨字幕"]
    Desktop["桌面端 (Tauri v2: macOS / Win / Linux)\nsrc/ + libmpv HDR + Embedded JRE Spider + 加密离线缓存"]
    Mobile["Android 手机端 (Jetpack Compose)\nandroid/app-mobile + Media3 HDR + 手势/弹幕 + 加密离线缓存"]
    TV["Android TV 电视端 (D-Pad 遥控交互)\nandroid/app-tv + 10-Foot 焦点导航 + 大屏加密离线缓存"]
  end

  subgraph SharedEngines["跨平台核心引擎层"]
    TvboxCore["Rust Wasm / 静态核心 (crates/tvbox-core)\n订阅脱壳 · IDN 归一化 · M3U8 去广告 · 直播解析"]
    QjsSandbox["QuickJS Wasm 隔离沙箱 (drpySandbox.ts)\n无 DOM / 无 Cookie 权限运行第三方 JS 源"]
    AuvCore["共享原生引擎 (crates/auv-core + auv-core-ffi)\n5 大网盘直连与清盘 · 个人网盘同步 · 源测速熔断 · 追更 · 弹幕 · UniFFI"]
    AndroidEngine["Android 公共桥接层 (android/core-engine)\nMedia3 1.9.5 · AndroidDexSpiderHost · AuvOfflineVault · UniFFI"]
  end

  subgraph NetworkAndStorage["同构代理与用户自有存储"]
    PagesProxy["主站同构与本机代理 (/api/proxy & crates/auv-proxy)\n自适应 256x 并发 · 夸克 dl-c 提速 · 403/伪装切片恢复 · 302 Cookie 捕获"]
    PersonalNetdisk["用户自有个人网盘 (/地道影视同步/ & TVBox缓存)\n夸克 · UC · 阿里云盘 · 百度网盘 · 123云盘\nauv_sync_state.json + auv_sync_pair.json + 说明文档"]
  end

  Web --> TvboxCore
  Web --> QjsSandbox
  Web --> PagesProxy
  Desktop --> TvboxCore
  Desktop --> QjsSandbox
  Desktop --> PagesProxy
  Mobile --> AndroidEngine
  TV --> AndroidEngine
  AndroidEngine --> AuvCore

  PagesProxy <-->|"网盘 API 读写 (PUT/GET)"| PersonalNetdisk
  AuvCore <-->|"直连 5 大网盘播放 / 同步 / 自动清理 TVBox缓存"| PersonalNetdisk
```

### 各端核心代码模块映射

| 架构层次 | 关键模块路径 | 运行环境 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **共享原生核心与网盘同步** | `crates/auv-core/src/engine.rs`<br>`crates/auv-core/src/maccms.rs`<br>`crates/auv-core/src/netdisk/*`<br>`crates/auv-core/src/sync.rs`<br>`crates/auv-core-ffi/src/lib.rs` | Rust 原生 (`arm64-v8a` / `armeabi-v7a` / Desktop) | 订阅与 T4/Spider 矩阵解析（保留完整多线与扩展请求头）、5 大网盘直连与 `dl-c` 提速、退出/启动自动清理 `TVBox缓存` 与回收站、`/地道影视同步/` JSON 读写与说明文档自动写入、外挂字幕匹配、精准集数弹幕匹配、三级漏斗源测速与 24h 熔断、防假更正片追更与 UniFFI 导出 |
| **本地与边缘同构代理** | `crates/auv-proxy/src/proxy.rs`<br>`functions/api/proxy.ts`<br>`server/proxyCore.ts` | Tauri / Android 本机 Rust Axum · Cloudflare Pages · Node | 自适应高达 256 并发 + AIMD 拥塞控制 + 对冲冷探测（秒开首屏并跑满宽带）、自定义扩展头 `eh=` 全链路透传、非网盘 `.m3u8` 跳过冷 Range 探测、HTTP 403 智能去 `Referer`/换 UA 恢复、伪装 PNG/图片头 HLS 切片剥离（对齐 `0x47` TS 同步字节）、`PUT/ETag` 透传 |
| **桌面端原生底座** | `src-tauri/src/mpv_player.rs`<br>`src-tauri/src/offline_vault.rs`<br>`src-tauri/src/java_spider.rs` | Tauri v2 (macOS / Windows / Linux) | `libmpv` 10-bit 真 HDR / 杜比视界与多音轨特效字幕硬解、内置精简 JRE Java Spider 引擎、桌面端 AES-256-CTR 应用私有加密离线缓存仓与本地鉴权回环流服务 |
| **同构二进制内核** | `crates/tvbox-core/src/*` | WebAssembly (`568 KB`) + Tauri Rust | `**` 隐写与 `2423` Hex-AES 订阅脱壳、Punycode 转换、`#EXT-X-DISCONTINUITY` 切片广告净洗、万级直播表解析 |
| **Web / 桌面应用层** | `src/engine/*` · `src/player/*`<br>`src/sync/*` · `src/components/*` | 现代浏览器 / Tauri WebView | 分类中心、搜索联想与实时热搜、单次返回与滚动位置保留、5 大网盘同步与「我的设备 / 关联设备」、原生弹幕与手势、HLS + MKV WebCodecs 双核播放、桌面离线缓存管理与详情页跳转 |
| **Android 双端应用** | `android/core-engine`<br>`android/app-mobile` · `android/app-tv` | Android Phone & Android TV | Media3 1.9.5 真 HDR 重构与独立 HDR 开关、`AndroidDexSpiderHost`（本地代理与 Base64 头解码/403 恢复）、`AuvOfflineVault` + `OfflineCacheService`（AES-256-CTR 加密缓存、队列、流量/空间保护与详情页跳转）、原生弹幕、滑动手势、前台服务后台更新、`FollowUpdateWorker` Wi-Fi 周期追更 |

---

## 二、流媒体代理、网盘满速引擎与多线路容错架构

1. **完整线路保留与 T4 / Java Spider 兼容**
   - `maccms.rs` / `maccmsAdapter.ts` 对带查询参数的播放地址保留查询指纹、对 T4（`type == 4`）与 Java Spider（`type == 3`）全量保留各条播放线路（如 `线路A+` / `线路QS+`），仅剔除真正的 HTML 壳页，并始终透传 `X-Auv-Play-Flag` / `spiderflag::` 防止缓存重启后丢 `flag`。
   - 统一大小写不敏感解析爬虫返回的 `UA` / `Header` / `Headers` 及自定义鉴权头（如 `Authorization`、`X-Token`），编码至代理 URL 的 `eh=` 参数并在 M3U8 清单重写与分片预取任务中完整透传。
2. **自适应高并发网盘直连与自动清理 `TVBox缓存`**
   - 针对网盘单连接限速（常见 20～256 KiB/s），`auv-proxy` 采用**对冲冷探测（Hedged Cold Probe）+ 阶梯拉起 + AIMD 动态并发（最高 256 路长连接）+ 队头慢片对冲**，配合夸克高速通道（`dl-c` / `acquire_dl_token`），大幅压低起播缓冲时间并跑满用户宽带。
   - **严格尊重用户画质选择**：严禁在夸克/UC/百度原画直链报错时私自降级切换为低清普画。
   - **网盘空间保护与自动清盘**：退出播放页、切换剧集或应用下次冷启动时，自动清理用户网盘 `TVBox缓存` 目录及对应回收站临时转存文件（绝不触碰 `/地道影视同步/` 或用户个人文件）；若转存遇空间不足还会主动清缓存重试并给出通俗中文提示。
3. **非网盘 HTTP 403 恢复与伪装图片切片自动剥离**
   - 非网盘 `.m3u8` / 单次鉴权链接自动跳过冷 `Range` 探测，避免误烧一次性 Token 或触发 CDN 403；遇到非网盘 401/403 时，代理与 `AndroidDexSpiderHost` 自动尝试剥离错误 `Referer`/`Origin` 并切换标准浏览器 UA 重试，同时把生效的请求头继承到重写的 M3U8 分片与 `HlsPlan` 中。
   - 自动检测伪装为 `image/png` / `image/jpeg` 等魔数头的 HLS `.ts` 分片，定位 `0x47` MPEG-TS 同步字节实时剥离伪装头并修正为 `video/mp2t`（保持 `#EXT-X-KEY` 密钥和 `#EXT-X-MAP` 初始化段原样透传）。
   - 所有面向用户的播放报错经 `AuvMediaPlayer.formatFriendlyError` 与 `NetdiskSyncErrorFormatter.humanizePlaybackError` 转为通俗中文，不暴露 `HTTP 403` / `stoken` 等生涩术语。

---

## 三、全端应用私有加密离线缓存架构（Android Mobile / TV / Desktop）

为满足断网观影（飞机/高铁）同时避免在系统相册或外部文件夹暴露明文视频文件，Android 手机版、Android TV 版与桌面端共享统一设计的**应用私有加密离线缓存仓（Offline Vault）**：

- **加密隔离与随机寻址**：视频主体按分块使用 **AES-256-CTR** 加密写入应用私有沙箱目录（Android `filesDir/auv_offline_vault/` + `AndroidKeyStore` / 密钥封装；Desktop 应用私有数据目录 + 本机随机会话令牌回环流服务），支持任意字节偏移 `Range 206` 瞬时拖动进度条且无法被系统相册扫描器或第三方播放器识别。
- **视频与弹幕双缓存**：缓存剧集时自动拉取并 Gzip + 加密保存对应集数的弹幕数据，断网打开「设置 → 离线缓存」即可流畅播放并保留原版弹幕体验。
- **双向详情页联动与安全守护**：离线缓存管理页与离线播放页均保留剧集元数据（`siteKey` / `vodId` / `title` / 剧集索引），支持一键跳回在线视频详情页继续追更或缓存其他集数；内置队列调度、**仅 Wi-Fi 移动网络保护**与**磁盘低空间保护**。

---

## 四、基于用户个人网盘的「我的设备 / 关联设备」多端同步架构

AUV-TV 全四端（Web / Desktop / Android Mobile / Android TV）采用**完全基于用户自有个人网盘的多端同步架构**：

- **零第三方同步服务器、零账号体系**：客户端直接读写用户个人网盘根目录下的 **`/地道影视同步/`** 文件夹，并在首次写入时自动创建通俗易懂的说明文档（若已存在则跳过），告知文件夹用途与误删后果；若网盘空间不足导致同步不可用，主动弹出节流 Toast 提示。
- **五大个人网盘统一支持**：原生兼容 **夸克网盘 (`quark`)**、**UC 网盘 (`uc`)**、**阿里云盘 (`ali`)**、**百度网盘 (`baidu`)** 与 **123云盘 (`pan123`)**，与「设置 → 网盘账号」共享登录会话。

```text
/地道影视同步/
  ├── 使用说明-请勿删除.txt     # 自动生成的同步目录说明文档（存在时不重复写入）
  ├── auv_sync_state.json      # 跨端同步状态与已关联设备名录 (schemaVersion: 2)
  └── auv_sync_pair.json       # 6 位数字匹配码临时握手文件 (5 分钟有效)
```

- **6 位数字匹配码与时钟漂移锚定**：允许首位为 `0`，排除弱码；默认有效期 `300s`，弹窗倒计时锚定本地单调时钟。
- **源一致性保护与 CRDT-LWW 合并**：两端片源不一致时弹出覆盖确认，单台设备换源自动先断开本机关联再加载新源；观看历史（保留最近 80 条）、追更（保留 50 条）均以归一化剧名 `normKey` 对齐并带软删除墓碑，首页「继续观看」点击秒跳准确集数与播放进度。

---

## 五、原生弹幕、多音轨/外挂字幕与 HDR 画质管线

- **跨平台原生弹幕**：通过精确集数解析与剧名归一化从公开弹幕池拉取对应分集弹幕，解决常见 TVBox 变体「每集错配为第 1 集弹幕」问题；播放器提供全局一致的「弹幕」开关，并通过与帧率解耦的时间轴渲染消除横竖屏与全屏切换时的弹幕抖动。
- **多音轨与外挂字幕**：全端支持多音轨切换与内封/外置字幕切换；网盘解析阶段自动扫描同目录及字幕子目录（如 `Subs/`、`Subtitles/`）的 `.srt` / `.ass` / `.vtt` 文件按中文优先排序挂载，爬虫响应同步解析 `subs` / `subt` 字段。
- **真 HDR 播放与独立 HDR 开关**：Desktop 端采用 `libmpv`（macOS MoltenVK / Windows D3D11 + `libplacebo`）硬件直出；Android 端基于 Media3 1.9.5 重建 `SurfaceView` 与 HDR 色彩管线，横竖屏切换持续保持 HDR 亮彩，且仅在真实检测到 HDR 片源时才展示独立「HDR」开关（关闭时平滑走显示层切换，不触发低效软解或灰暗色偏）。

---

## 六、双轨源测速过滤、追更正片核验与按端独立发版

1. **双轨源健康与精准可用性**：原生端执行有界并发站点巡检（24h 熔断冷却）与 256 KB 首切片真流测速；网页端启动零主动探针，顺路被动记分并直连优先 128 KB 微测速。UI 仅对确认彻底失效（404/410/磁力/实际起播失败）的线路标「不可用」，绝不在正在播放时显示冲突的「不可用」标签。
2. **防预告花絮假更的追更系统**：`normalize_media_title` 保留季数信息、`count_real_episodes` 过滤「预告 / 花絮 / 彩蛋 / 抢先 / PV / 特辑」后统计真实正片集数；详情页与播放页双入口一键追更，Android 手机端通过 Jetpack `WorkManager`（每 6 小时、仅非计费 Wi-Fi）推送系统通知栏更新提醒。
3. **按端独立发版体系（`versions.json`）**：Android（`android-vX.Y.Z`）、Desktop（`desktop-vX.Y.Z` / `macos-` / `windows-` / `linux-`）与 Web 独立维护版本号与 GitHub Actions 发布流水线，自动更新接口 `/api/desktop/latest.json` 按目标端解析各自最新 Release（客户端每 2 天检查一次，Android 支持前台服务后台下载与即时取消），并自动同步最新安装包平铺至夸克网盘 `/地道影视下载`。

---

## 七、开源致谢与净室实现声明（Clean-Room Implementation）

**地道影视 · AUV** 从底层 Rust 引擎（`crates/tvbox-core`、`crates/auv-core`、`crates/auv-core-ffi`、`crates/auv-proxy`、`src-tauri`）、Web 前端与同构代理（`src/`、`functions/`、`server/`）到 Android 原生双端（`android/`）**全部从零独立设计与编写（MIT License 净室实现，未复制、未链接任何上游 GPL / AGPL 源码）**，在公开订阅协议与交互范式上兼容并致敬 **[CatVodTVOfficial/TVBoxOSC](https://github.com/CatVodTVOfficial/TVBoxOSC)**、**[FongMi/TV](https://github.com/FongMi/TV)** 与 **[catvod/CatVodOpen](https://github.com/catvod/CatVodOpen)**。
