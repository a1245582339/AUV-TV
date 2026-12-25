# AUV-TV（地道影视 · AUV）系统架构设计规范

本文档定义 **AUV-TV（地道影视 · AUV）** 全平台客户端（Web 网页端、Tauri v2 桌面端、Android 手机端、Android TV 电视端）与独立端到端加密同步服务（`auv-sync`）的整体技术架构、核心数据契约、密码学协议及零成本弹性扩容规范。

> 关于未知第三方 `spider.jar` 的渐进兼容路线，请结合参阅 **[未来规划（ROADMAP.md）](./ROADMAP.md)**。

---

## 一、全平台架构总览与分层边界

AUV-TV 坚持**纯空壳本地规则驱动**架构：播放器本体不内置、不托管、不中转任何影视内容库；订阅源解析、网盘直链鉴权、流媒体测速与剧集追更校验均由用户终端设备直接驱动；跨设备协同通过物理隔离配额的零知识端到端加密服务 `https://sync.auvtv.ccwu.cc` 完成。

```mermaid
flowchart TB
  subgraph Clients["四端客户端矩阵"]
    Web["Web 网页端 (Cloudflare Pages)\nsrc/ · WebCrypto · DualCorePlayer"]
    Desktop["桌面端 (Tauri v2: macOS / Win / Linux)\nsrc/ + src-tauri/ 本机 Axum 并发代理"]
    Mobile["Android 手机端 (Jetpack Compose)\nandroid/app-mobile + WorkManager 后台巡检"]
    TV["Android TV 电视端 (D-Pad 遥控交互)\nandroid/app-tv + 10-Foot 焦点导航"]
  end

  subgraph SharedEngines["跨平台核心引擎层"]
    TvboxCore["Rust Wasm / 静态核心 (crates/tvbox-core)\n订阅脱壳 · IDN 归一化 · M3U8 去广告 · 直播解析"]
    QjsSandbox["QuickJS Wasm 隔离沙箱 (drpySandbox.ts)\n无 DOM / 无 Cookie 权限运行第三方 JS 源"]
    AuvCore["共享原生引擎 (crates/auv-core + auv-core-ffi)\n三级源测速熔断 · 正片追更校验 · E2EE 同步 · UniFFI"]
    AndroidEngine["Android 公共桥接层 (android/core-engine)\nExoPlayer / Media3 · UniFFI 绑定 · 本地状态仓"]
  end

  subgraph EdgeServices["边缘与网络基础设施 (物理隔离配额)"]
    PagesProxy["主站同构流式代理 (tvbox-web: /api/proxy)\nHeader 还原 · 302 Set-Cookie 捕获 · 伪装头剥离"]
    SyncWorker["独立加密同步服务 (workers/auv-sync)\nhttps://sync.auvtv.ccwu.cc + D1 (auv-sync-db)"]
  end

  Web --> TvboxCore
  Web --> QjsSandbox
  Web --> PagesProxy
  Desktop --> TvboxCore
  Desktop --> QjsSandbox
  Mobile --> AndroidEngine
  TV --> AndroidEngine
  AndroidEngine --> AuvCore

  Web <-->|"AES-256-GCM 密文同步"| SyncWorker
  Desktop <-->|"AES-256-GCM 密文同步"| SyncWorker
  AuvCore <-->|"AES-256-GCM 密文同步"| SyncWorker
```

### 各端核心代码模块映射

| 架构层次 | 关键模块路径 | 运行环境 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **加密同步边缘端** | `workers/auv-sync/src/index.ts`<br>`workers/auv-sync/migrations/0001_init.sql` | Cloudflare Workers + D1 | 6 位数字配对码一次性交接、IP 防穷举限流、`SyncStateV1` 密文版本化存储与 90 天僵尸箱回收 |
| **共享原生核心** | `crates/auv-core/src/*`<br>`crates/auv-core-ffi/src/lib.rs` | Rust 原生 (`arm64-v8a` / `armeabi-v7a` / Desktop) | 订阅解析、网盘协议、三级漏斗源测速与 24h 熔断、防假更正片集数核验、PBKDF2 + AES-256-GCM 同步 |
| **同构二进制内核** | `crates/tvbox-core/src/*` | WebAssembly (`568 KB`) + Tauri Rust | `**` 隐写与 `2423` Hex-AES 订阅脱壳、Punycode 转换、`#EXT-X-DISCONTINUITY` 切片广告净洗、万级直播表解析 |
| **Web / 桌面应用层** | `src/engine/*` · `src/player/*` · `src/sync/*`<br>`functions/api/proxy.ts` · `src-tauri/src/local_proxy.rs` | 现代浏览器 / Tauri WebView | TS 协议适配器、QuickJS 沙箱、按需直连优先测速、WebCrypto E2EE 同步、HLS + MKV WebCodecs 双核播放 |
| **Android 双端应用** | `android/core-engine`<br>`android/app-mobile` · `android/app-tv` | Android Phone & Android TV | UniFFI 引擎驱动、遥控器 D-Pad 6 位配对面板、跨源进度无缝续播、`FollowUpdateWorker` Wi-Fi 周期追更通知 |

---

## 二、Web 与桌面端跨环境解耦底层原理（Wasm + 同构代理 + 双核解码）

传统 TVBox 订阅生态长期局限于单一原生系统，根源在于其配置与运行时耦合了三项底层特权：**`spider.jar`（`classes.dex`）动态字节码加载**、**无视 CORS 的 `OkHttp` 任意请求头伪造与多跳 `302 Set-Cookie` 捕获**、以及**原生解码器对 4K `.mkv` 容器、杜比视界与伪装 PNG 头 TS 切片的容错解码**。

AUV-TV 在网页端与桌面端将上述黑盒能力拆解为五块正交组件：

1. **Rust 二进制脱壳与解析内核（`crates/tvbox-core` -> `tvbox_core_bg.wasm`）**
   负责高吞吐字节级任务：扫描 PNG 尾部 `**` Base64 隐写载荷、解密 `2423` 魔数 `AES-128-CBC` 配置信封、解压 Gzip、剥离非标 JSON 注释与尾随逗号；按 RFC 3492 归一化中文 IDN 域名；基于时间轴跳变与路径聚类切除 M3U8 插播广告切片；零拷贝解析万行 `#EXTM3U` / `#genre#` 直播源。
2. **QuickJS Wasm 物理隔离沙箱（`src/engine/adapters/drpySandbox.ts`）**
   将第三方 `drpy` / `CatVodOpen` 动态 JS 源置于独立 Wasm 线性内存中运行，无 `window`、无 `document`、无 `localStorage` 访问路径，仅通过受控桥接输出纯 JSON，阻断恶意脚本窃取网盘登录凭证。
3. **纯 TypeScript 协议适配器（`src/engine/adapters/*`）**
   原生实现夸克、UC、百度、阿里、123 五大网盘扫码鉴权与直链换取、苹果 CMS 标准接口及高速采集替补池，统一收敛为 **`home -> category -> search -> detail -> play(url + headers)`** 五步数据契约。
4. **三态同构流式代理（`functions/api/proxy.ts` & `src-tauri/src/local_proxy.rs`）**
   前端通过 `X-TVBox-*` 安全头传递目标 `Referer / Origin / User-Agent / Cookie`，由 Cloudflare 边缘节点或 Tauri 本机 Rust Axum 代理还原真实上游请求、拦截多跳 `302 Set-Cookie`、实时剥离伪装 PNG 切片头（定位 `0x47` MPEG-TS 同步字节），并在桌面端提供 `32x` Range 滑窗与 `96x` HLS 预取加速。
5. **双核 4K 容灾播放器（`src/player/DualCorePlayer.tsx` & `mkvWebCodecsCore.ts`）**
   常规流由 `hls.js` / `mpegts.js` 驱动；针对 `.mkv` 封装与杜比视界流，采用流式 EBML 解复用提取 `hvc1 / avc1` 裸帧送入浏览器 `WebCodecs`（`VideoDecoder`）硬件解码，配合 `WebGL2` 着色器完成色调映射，硬件不支持时 `450ms` 内自动降级至 H.264 流无缝续播。

---

## 三、无账号 6 位数字配对与 `AES-256-GCM` 端到端加密同步架构

为消除跨端注册登录门槛（尤其是电视遥控器输入账号密码的高昂交互成本），同时避免同步流量与主站 `/api/proxy` 争抢配额，系统部署了独立 Cloudflare Worker 服务 **`auv-sync`**（自定义域名 **`https://sync.auvtv.ccwu.cc`**，绑定独立 D1 数据库 **`auv-sync-db`**）。

### 3.1 零知识密码学原语与跨端字节级互通规范

Web 端基于浏览器原生 **Web Crypto API（`crypto.subtle`）**，Android / Tauri 原生端基于纯 Rust 密码学库（`aes-gcm`、`pbkdf2`、`hmac`、`sha2`、`rand`、`base64`，无 OpenSSL 交叉编译依赖），两端严格遵循同一套字节级派生与封装格式：

- **统一编码约定**：
  - `base64url_nopad`：RFC 4648 URL-Safe Base64（`+` -> `-`，`/` -> `_`），去除末尾全部 `=` 填充。
  - `hex(bytes)`：全小写十六进制编码。
- **同步箱长期身份凭证（仅存于用户设备本地）**：
  - `boxId`：16 字节 CSPRNG 随机数编码为 **32 位小写 hex**（公开路由标识）。
  - `masterKey`：32 字节（256-bit）CSPRNG 随机数编码为 **`base64url_nopad`**（端到端主加密密钥，**永不离开客户端**）。
  - `X-Box-Auth`（HTTP 写读鉴权头）：
    $$\text{X-Box-Auth} = \text{hex}\!\left(\text{SHA-256}\!\left(\text{UTF8}(\text{"auv-auth-v1:"} \parallel \text{masterKey})\right)\right)$$
  - `auth_hash`（D1 服务端持久化校验值）：
    $$\text{auth\_hash} = \text{hex}\!\left(\text{SHA-256}\!\left(\text{UTF8}(\text{X-Box-Auth})\right)\right)$$
    服务端仅存储 `auth_hash` 二次哈希，即便数据库发生离线转储，攻击者既无法反推 `masterKey` 解密数据，也无法伪造合法的 `X-Box-Auth` 覆写同步箱。
- **统一密文信封格式（`v1`）**：
  $$\text{Envelope} = \text{"v1."} \parallel \text{base64url\_nopad}(\text{IV}_{12\text{B}}) \parallel \text{"."} \parallel \text{base64url\_nopad}(\text{Ciphertext} \parallel \text{Tag}_{16\text{B}})$$
  每次加密均重新生成 12 字节随机 Nonce（IV），采用 `AES-256-GCM`（128-bit 认证标签附加在密文尾部）。

### 3.2 6 位纯数字配对码交接协议与防穷举安全边界

```mermaid
sequenceDiagram
  autonumber
  participant DevA as "发起端 (手机 / 网页)\n持有 {boxId, masterKey}"
  participant Sync as "auv-sync Worker + D1\n(https://sync.auvtv.ccwu.cc)"
  participant DevB as "认领端 (Android TV / 新设备)\n遥控器输入 6 位数字"

  Note over DevA: "生成 6 位数字 code (100000..999999, 排除弱码)\ncodeHash = hex(SHA-256('auv-pair-v1:' + code))\n随机 16B salt, PBKDF2-HMAC-SHA256(100,000 次)\n派生临时 AES-256-GCM 密钥加密 {boxId, masterKey}"
  DevA->>Sync: "POST /v1/pair/create {codeHash, salt, encryptedCredentials, ttlSec: 600}"
  Note over Sync: "事务批处理: 清理 expires_at <= now 过期码\n若 codeHash 冲突返回 409 CODE_COLLISION (客户端自动换号)"
  Sync-->>DevA: "200 {ok: true, expiresAt} -> 展示 583 921 + 二维码"

  DevB->>DevB: "输入 583921 -> 计算相同 codeHash"
  DevB->>Sync: "POST /v1/pair/claim {codeHash}"
  Note over Sync: "校验 CF-Connecting-IP 1 分钟失败计数 (< 5)\nDELETE FROM pair_codes WHERE code_hash=? AND expires_at>now\nRETURNING salt, encrypted_credentials (原子即焚)"
  Sync-->>DevB: "200 {ok: true, salt, encryptedCredentials}"

  Note over DevB: "PBKDF2-HMAC-SHA256(code, salt, 100,000)\n本地解密出 {boxId, masterKey} 并派生 X-Box-Auth"
  DevB->>Sync: "GET /v1/box/:boxId (X-Box-Auth)"
  Sync-->>DevB: "200 {ok: true, version, ciphertext}"
  Note over DevB: "AES-256-GCM 解密 SyncStateV1\n合并订阅源 / 观看进度 / 追更列表 / 站点健康账本"
```

**防穷举数学安全边界**：
1. 有效码空间排除全重复位（`111111`..`999999`）及顺子弱码（`123456` / `654321`），共约 $899,989$ 种组合，单码最长存活 `TTL = 600 秒`（10 分钟）。
2. `POST /v1/pair/claim` 对 `sha256("auv-ip-v1:" + CF-Connecting-IP)` 实施 60 秒窗口限流：同一 IP 在 1 分钟内连续未命中（`404`）达 **5 次**后，后续请求直接短路返回 `429 RATE_LIMITED`（不触碰 `pair_codes` 表，亦绝不误删其他有效配对码）。
3. 单 IP 在配对码 10 分钟完整生命周期内最多仅能尝试 $5 \times 10 = 50$ 次，在线盲猜命中率上限仅为 $50 / 899,989 \approx 0.0055\%$；且合法设备一旦认领成功，`DELETE ... RETURNING` 单语句在 SQLite 事务内**原子销毁**该记录，彻底杜绝二次重放。
4. 二维码载荷采用标准 URI `auvsync://pair?code=583921`，同时兼容扫码一键填入与电视端纯 D-Pad 方向键大号数字键盘盲输。

### 3.3 `auv-sync` REST 接口与 D1 存储模型

全接口统一返回 `Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS`、`Access-Control-Allow-Headers: Content-Type, X-Box-Auth` 与 `Cache-Control: no-store`。

| 接口方法与路径 | 请求头 / 参数约束 | 核心服务端行为与状态码 |
| :--- | :--- | :--- |
| `GET /v1/health` | 无 | 返回 `200 {"ok":true,"service":"auv-sync","version":1}` |
| `POST /v1/pair/create` | Body: `{ codeHash, salt, encryptedCredentials, ttlSec }`（密文 `<= 4096 B`） | 事务内先清理过期码再 `INSERT OR IGNORE`；未过期重号返回 `409 CODE_COLLISION`；成功返回 `200 {"ok":true,"expiresAt":<ms>}` |
| `POST /v1/pair/claim` | Header: `CF-Connecting-IP`<br>Body: `{ codeHash }` | 1 分钟失败满 5 次短路返回 `429 RATE_LIMITED`；未找到或已过期返回 `404 CODE_NOT_FOUND_OR_EXPIRED`；命中则原子删除并返回 `200 {"ok":true,"salt","encryptedCredentials"}` |
| `PUT /v1/box/:boxId` | `:boxId` 为 32 位小写 hex；Header 必带 `X-Box-Auth`<br>Body: `{ ciphertext, updatedAt, schemaVersion }`（密文 `<= 262144 B`） | 首次创建写入 `auth_hash` 与 `version = 1`；已存在时常量时间比对 `auth_hash`（不匹配返回 `403 FORBIDDEN`），通过后原子 `version = version + 1` 更新密文；以 `2%` 概率通过 `ctx.waitUntil` 异步清理 `updated_at < now - 90天` 僵尸箱 |
| `GET /v1/box/:boxId` | Query: `?sinceVersion=<可选整数>`<br>Header 必带 `X-Box-Auth` | 不存在返回 `404 BOX_NOT_FOUND`；鉴权失败返回 `403 FORBIDDEN`；`sinceVersion === version` 时返回 `200 {"ok":true,"notModified":true,"version","updatedAt"}`（零密文传输），否则返回完整 `ciphertext` |

### 3.4 `SyncStateV1` 状态模型、无冲突合并（CRDT-LWW）与跨源接力播放

解密后的 `SyncStateV1` JSON 结构在四端完全统一：

```json
{
  "schemaVersion": 1,
  "updatedAt": 1766640000000,
  "subscriptions": {
    "vodUrl": "https://example.com/tvbox-vod.json",
    "liveUrl": "https://example.com/iptv.m3u",
    "updatedAt": 1766638000000
  },
  "history": [
    {
      "normKey": "庆余年第二季",
      "title": "庆余年 第二季 [4K HDR]",
      "poster": "https://example.com/poster.jpg",
      "siteKey": "site_alpha",
      "siteName": "线路A",
      "vodId": "90281",
      "lineIndex": 0,
      "lineName": "超清专线",
      "episodeIndex": 11,
      "episodeName": "第12集",
      "positionSec": 1425,
      "durationSec": 2700,
      "updatedAt": 1766640000000,
      "deleted": false
    }
  ],
  "follows": [
    {
      "normKey": "凡人修仙传",
      "title": "凡人修仙传",
      "poster": "https://example.com/fanren.jpg",
      "knownMaxEpisode": 124,
      "latestEpisodeCount": 125,
      "latestEpisodeName": "第125集",
      "hasUnreadUpdate": true,
      "preferredSiteKeys": ["site_alpha", "site_beta"],
      "lastBestSiteKey": "site_alpha",
      "lastBestSiteName": "线路A",
      "lastBestVodId": "55120",
      "addedAt": 1766500000000,
      "updatedAt": 1766639500000,
      "deleted": false
    }
  ],
  "siteHealth": {
    "site_alpha": {
      "score": 92,
      "avgLatencyMs": 310,
      "cooldownUntil": 0,
      "updatedAt": 1766639000000
    }
  }
}
```

- **无冲突合并规则（`merge_sync_states`）**：
  - `history`（上限保留最近 80 条）与 `follows`（上限保留 50 条）统一以归一化剧名 **`normKey = normalize_media_title(title)`** 作为跨设备主键对齐，比较单条记录的 `updatedAt`（Last-Write-Wins）；删除操作写入 `deleted: true` 软删除墓碑并更新 `updatedAt`，防止其他离线设备旧缓存回推导致已删记录复活。
  - `subscriptions` 受本地开关「同步点播源与直播源配置」（默认开启）控制，开启时取 `updatedAt` 较新版本。新装好的电视只需输入 6 位接力码，点播源、直播源、观看进度与追更列表一次性解密就位。
  - `siteHealth` 按 `siteKey` 合并最新健康分与熔断时间戳，使网页端可直接复用原生客户端测出的死源账本。
- **跨源丝滑接力续播**：
  当设备 B 点击来自设备 A 的观看记录，而设备 B 本地不存在原 `siteKey + vodId` 或原站已熔断时，引擎自动以 `normKey` 在当前健康分最高的活源中检索匹配剧集，自动定位至相同 `episodeIndex`（或同名集数）并调用播放器 `seekTo(positionSec)` 无缝接力。

### 3.5 Local-First 关键生命周期防抖与 Cloudflare 免费配额容量测算

为严守零运维成本边界，所有终端严格执行 **Local-First 事件驱动同步**，杜绝轮询与高频心跳上传：

- **写路径（Push 防抖）**：播放期间每秒进度变化**仅写入本地存储**（`localStorage` / Android 本地库），零网络请求；仅在以下 **6 个关键生命周期节点** 触发尾部防抖（Trailing Debounce `1.5s ~ 3s`）合并加密上传一次：
  1. 用户点击暂停播放；
  2. 退出播放页 / 关闭详情弹窗；
  3. 应用退至后台（Web `visibilitychange -> hidden` / Android Lifecycle `ON_STOP`）；
  4. 切换集数或切换播放线路；
  5. 点击「追更 / 取消追更」；
  6. 修改点播或直播订阅源配置。
  若遇离线或 `429`，本地静默标记 `dirty = true` 留待下次切回前台合并重推，绝不弹窗打断观影。
- **读路径（Pull 节流）**：仅在冷启动或从后台切回前台（距上次拉取间隔 `> 5 分钟`）时发起一次 `GET /v1/box/:boxId?sinceVersion=<localVersion>`；无远端变更时服务端仅读 1 行主键并返回 ~70 字节 `notModified: true`。

**单实例 Cloudflare Free Tier 容量测算**：

| 资源维度 | Cloudflare 免费层每日/总配额 | 单活跃用户日均消耗模型（3 次拉取 + 6 次关键节点推送） | 单免费实例安全承载上限 |
| :--- | :--- | :--- | :--- |
| **Workers 请求数** | `100,000` 次 / 天 | `9` 次请求 / 用户 / 天 | **~11,000 DAU** |
| **D1 读取行数** | `5,000,000` 行 / 天 | 每次 GET/PUT 均走 `box_id` 主键单行索引（约 `15` 行/天） | **> 300,000 DAU** |
| **D1 写入行数** | `100,000` 行 / 天 | 每次 PUT 更新 1 行主表 + 1 行二级索引（约 `12` 行写/天） | **~8,300 ~ 10,000 DAU** |
| **D1 存储容量** | `5 GB` 持久化空间 | 单 `SyncStateV1` 密文均值 `~16 KB`（上限 `256 KB`）+ 90 天僵尸清理 | **~250,000+ 活跃同步箱** |

测算表明，核心瓶颈为 **Workers 每日 10 万次请求与 D1 每日 10 万行写入**，单免费实例可零成本稳定支撑约 **8,000 ~ 10,000 日活设备**。当用户规模逼近该水位时，按以下两层零成本架构平滑水平扩展。

---

## 四、后续两层零成本弹性扩容架构规范（Tier 2 分片路由 & Tier 3 个人网盘卸载）

> **演进阶段标注**：当前线上运行 **Tier 1**（单独立 Worker `auv-sync` + D1 `auv-sync-db`）。以下 **Tier 2** 与 **Tier 3** 为完整预留架构规范，在保持客户端加密模型 `SyncStateV1` 与 `v1.<iv>.<ct>` 零变更的前提下实现水平扩容与重度流量卸载。

```mermaid
flowchart LR
  Client["四端客户端统一 SyncAdapter"] --> Router{"分片与驱动路由器\n(读取本地凭证 driver / shardId)"}

  Router -->|"Tier 1 (现网默认)"| T1["S1: sync.auvtv.ccwu.cc\nCloudflare Worker + D1"]

  Router -->|"Tier 2 (水平分片预留)"| T2A["S2: sync-s2.auvtv.ccwu.cc\n独立免费 Worker + Turso libSQL"]
  Router -->|"Tier 2 (水平分片预留)"| T2B["S3: sync-s3.auvtv.ccwu.cc\n独立免费 Worker / Supabase REST"]

  Router -->|"Tier 3 (大户流量卸载预留)"| T3A["用户个人网盘隐藏应用目录\n夸克网盘 / 阿里云盘 /.auv-tv-sync/"]
  Router -->|"Tier 3 (大户流量卸载预留)"| T3B["用户自有 WebDAV 存储\n坚果云 / 群晖 NAS / OpenList"]
```

### 4.1 第二层扩容（Tier 2）：配对/同步箱分片路由前缀（`S1` / `S2`）与异构免费存储无感迁移

当单一免费账号的 D1 每日 `100,000` 写入配额使用率持续超过 `70%` 时，启用 **客户端静态分片路由（Client-Side Sharded Prefix Routing）**，无需中心网关转发（中心网关转发仍会消耗单一入口 Worker 请求数）：

#### 1. 分片寻址与编码规则
- **同步箱分片标识（`shardId`）**：将同步箱标识扩展为带前缀的路由格式 `<shardPrefix>.<32位boxId>`（例如 `s1.0123...cdef`、`s2.89ab...4567`；无前缀旧箱自动归属默认分片 `S1`，100% 向下兼容现网已绑定设备）。
- **配对码分片编码（保持极简输入体验）**：
  - 静态路由表 `shard-manifest.json` 托管于 Cloudflare Pages 静态资源或 GitHub Pages CDN（纯静态文件享无限免费带宽与请求配额）：
    ```json
    {
      "schemaVersion": 1,
      "activeCreateShard": "S2",
      "shards": {
        "S1": { "endpoint": "https://sync.auvtv.ccwu.cc", "provider": "cf-d1", "status": "draining", "migrateTo": "S2" },
        "S2": { "endpoint": "https://sync-s2.auvtv.ccwu.cc", "provider": "cf-turso", "status": "active" },
        "S3": { "endpoint": "https://sync-s3.auvtv.ccwu.cc", "provider": "supabase-edge", "status": "active" }
      }
    }
    ```
  - **数字首位隐式分片映射（无需遥控器输入字母）**：将 6 位数字配对码的首位数字（`1..9`）按静态路由表的槽位区间映射到指定分片（例如 `1..3 -> S1`，`4..6 -> S2`，`7..9 -> S3`；二维码 URI 同步携带 `auvsync://pair?code=483921&shard=S2`）。电视遥控器依旧只需输入 6 位纯数字即可直接命中对应分片实例发起 `/v1/pair/claim`！

#### 2. 多免费云底座同构协议表
各分片统一暴露完全相同的 5 个 `/v1/*` REST 端点，后端可按免费额度组合异构 Serverless 数据库，实现写配额线性叠加：

| 分片编号 | 计算层 | 存储层免费配额 | 适配方式与容量增益 |
| :--- | :--- | :--- | :--- |
| **`S1`（现网）** | Cloudflare Worker A | Cloudflare D1（`10万` 写/天，`5 GB`） | 原生绑定 `env.DB` SQLite 接口 |
| **`S2`（扩容槽）** | Cloudflare Worker B | Turso Free（libSQL HTTP，月级亿行读 / 千万行写，`5~9 GB`） | `@libsql/client/web` over HTTPS，SQL 语法与 `0001_init.sql` 100% 兼容 |
| **`S3`（扩容槽）** | Supabase Edge / CF Worker C | Supabase Free Postgres（`500 MB` 纯密文可存 ~3 万活跃箱，无每日行数硬顶） | PostgREST / 连接池执行同构 `pair_codes` 与 `sync_boxes` 原子 `DELETE/UPDATE ... RETURNING` |

#### 3. 存量同步箱无感热迁移状态机（Zero-Downtime Drain & Redirect）
当某个旧分片 `S1` 被标记为 `"status": "draining", "migrateTo": "S2"` 时，已配对的多台设备无需用户重新输入配对码即可自动收敛至新分片 `S2`：
1. **首台唤醒设备搬迁**：设备 A 拉取静态 `shard-manifest.json` 发现本机所属 `S1` 处于 `draining` 状态后，先从 `S1` 执行最后一次 `GET /v1/box/:boxId` 拉取最新 `version = N` 密文并与本地合并；随后使用**同一组 `{ boxId, masterKey, X-Box-Auth }`** 直接向目标分片 `S2` 执行 `PUT /v1/box/:boxId` 初始化同步箱。
2. **加密重定向墓碑（Encrypted Shard Tombstone）**：设备 A 搬迁至 `S2` 成功后，向旧分片 `S1` 写回一条仅 ~200 字节的加密重定向信封（解密后含 `{"redirectShard":"S2","migratedAt":<ms>}`）。
3. **其余关联设备自动跟随**：同一家庭下的电视端或手机端设备 B 下次唤醒访问旧分片 `S1` 时，解密出 `redirectShard: "S2"`，立即将本地持久化的 `shardId` 切换至 `S2` 并拉取最新状态，全程静默无感；旧分片上的微型墓碑在 90 天后由僵尸回收机制自动物理清除。

---

### 4.2 第三层扩容（Tier 3）：用户自带个人网盘隐藏目录与 WebDAV 加密文件同步（重度流量卸载）

针对拥有多台终端、高频追更切集或希望数据 100% 留存于自有存储空间的用户，**Tier 3** 将稳态同步流量彻底卸载至**用户本人的云盘或私有 NAS**，使开发者侧服务器稳态读写成本降为 **0**。

#### 1. 双类存储驱动（复用现有鉴权体系）
- **驱动 A：标准 WebDAV 加密同步驱动（`driver = "webdav"`）**
  原生对接坚果云、Nextcloud、群晖 Synology / 威联通 NAS、OpenList / AList WebDAV 接口（`PROPFIND`、`MKCOL`、`GET`、`PUT`、`MOVE`、`DELETE`）。桌面端与 Android 原生端直连 WebDAV 服务器；网页端对于不支持浏览器 CORS 的 WebDAV 服务可按需复用同构代理透传 `Authorization: Basic ...`。
- **驱动 B：个人网盘隐藏应用目录驱动（`driver = "quark-drive" | "ali-drive"`）**
  AUV-TV 已内置夸克网盘与阿里云盘官方扫码登录能力。开启「使用我的网盘同步」后，客户端在用户个人网盘根目录下自动创建专用隐藏目录 **`/.auv-tv-sync/`**，仅读写该目录下的端到端加密快照文件，不扫描、不触碰用户网盘内任何其他私人文件；网盘服务商同样只能看到 `AES-256-GCM` 随机密文块，无法窥探订阅源 URL 或观影历史。

#### 2. 存储目录布局与无锁原子写入协议
对象存储与网盘接口不具备关系型数据库的 `UPDATE ... version = version + 1` 行锁，因此 Tier 3 采用 **「写临时文件 + 原子重命名 + 乐观版本清单」** 协议防止断网半包损坏与并发写覆盖：

```text
/.auv-tv-sync/
  ├── box-<boxId_前12位>/
  │     ├── head.v1.json           # 轻量版本指针 {"version": 42, "updatedAt": 1766640000000, "sha256": "..."}
  │     ├── state.v1.enc           # 已提交的完整 AES-256-GCM 密文信封 (v1.<iv_b64url>.<ct_b64url>)
  │     └── tmp.<deviceId>.enc     # 写入期临时文件 (写完校验长度后 MOVE 覆盖 state.v1.enc)
```

- **增量判重（低流量拉取）**：客户端每次前台唤醒先拉取不足 `128 B` 的 `head.v1.json`（或利用 WebDAV `HEAD` 请求对比 `ETag` / `Last-Modified`）；若远端 `version` 与本地一致则立即结束，无需下载完整 `state.v1.enc`。
- **乐观并发与分叉自愈**：写入前先读取远端 `head.v1.json`；若远端 `version > localLastSyncedVersion`，先下载远端 `state.v1.enc` 在内存执行 `merge_sync_states(local, remote)` 无冲突合并，再上传 `tmp.<deviceId>.enc` -> 原子重命名（WebDAV `MOVE Overwrite: T` / 网盘 API 同目录覆盖重命名）为 `state.v1.enc` -> 更新 `head.v1.json`（`version + 1`）。即使两台设备在极端毫秒级窗口同时写入，由于状态合并函数满足交换律、结合律与幂等律（CRDT State-based Semilattice），下一次任意设备拉取合并即可自愈收敛。

#### 3. 混合卸载交接（6 位码零输入接力 WebDAV / 网盘凭证）
在电视端用遥控器手动输入长串 WebDAV URL 与应用密码体验极差。Tier 3 巧妙复用 Tier 1 `auv-sync` 的一次性 6 位配对通道作为**纯启动握手信令**：
- 手机或电脑配置好 WebDAV / 个人网盘同步驱动后，点击「生成 6 位电视接力码」；
- `encryptedCredentials` 内部封装扩展载荷：
  `{ "boxId": "...", "masterKey": "...", "storageDriver": { "type": "webdav", "url": "...", "username": "...", "appPassword": "..." } }`（体积 `< 1 KB`，经 `PBKDF2 + AES-256-GCM` 端到端加密后暂存 `auv-sync` 最长 10 分钟，认领即焚）；
- 电视端输入 6 位数字认领成功后，后续**所有日常观看进度、订阅源与追更同步均直接走电视 <-> 用户自有 WebDAV / 个人网盘**，不再消耗 `auv-sync` 任何一行 D1 读写配额！

---

## 五、双轨差异化源测速过滤与 24 小时死源熔断架构

第三方 TVBox 订阅源通常包含 30～100 个采集站或网盘站，其中常年混杂域名过期、伪装跳转（劫持跳搜索页或域名出售页）、接口超时及 M3U8 假活死链（清单返回 `200 OK` 但实际 `.ts` 媒体切片 `404` 或 `0 KB/s`）。

由于**原生客户端（Android / TV / Tauri）**与**浏览器网页端（Web）**的网络特权及边缘配额成本截然不同，系统采用**双轨差异化测速架构**，并通过 `SyncStateV1.siteHealth` 共享测速成果：

```mermaid
flowchart TB
  subgraph NativeTrack["轨道 A: 原生客户端三级漏斗测速 (crates/auv-core)"]
    NL1["第一级: 订阅接口存活巡检 (probe_sites_health)\n信号量=6 · 限时 3.5s · 识破伪装 HTML / 空分类\n连续失败 >= 2 次触发 24h 熔断冷却"]
    NL2["第二级: 详情页真流首切片 256KB 微测速 (probe_play_candidates)\n解析 Master/Media M3U8 首条 .ts/.m4s 或直链\nRange: bytes=0-262143 读满即断 · 计算 MB/s 标签"]
    NL3["第三级: 播放期卡顿看门狗 (Runtime Stall Failover)\n连续缓冲停滞自动无感切下一条高分活源并保持 positionSec"]
    NL1 --> NL2 --> NL3
  end

  subgraph WebTrack["轨道 B: 网页端零配额浪费按需测速 (src/engine/)"]
    WL1["启动 0 测速请求 (保护 Cloudflare Pages 配额)\n搜片 / 拉分类顺路被动记分 + 吸收同步箱客户端 siteHealth\n连续 2 次异常自动本地 24h 熔断"]
    WL2["详情页候选流 128KB 微测速 (streamProbe.ts, 前 3~4 路, 限时 2.5s)\nHTTPS 优先浏览器直连 fetch (0 CF 配额) -> CORS 失败才退回 /api/proxy\nRange: bytes=0-131071 + AbortController 掐表显示 ⚡ MB/s"]
    WL3["播放期无进展自动容灾换源续播"]
    WL1 --> WL2 --> WL3
  end

  NL1 <-->|"SyncStateV1.siteHealth 加密共享"| WL1
```

### 5.1 原生客户端（`crates/auv-core`）三级漏斗测速机制

原生环境直接走用户本地宽带网卡发起 Socket 连接，无浏览器跨域限制且零中心代理成本：

1. **第一级：接口存活与防伪装巡检（`health.rs` -> `probe_sites_health`）**
   - 订阅加载后或闲时后台以有界并发（`Semaphore = 6`，单站超时 `3500ms`）发轻量分类探针。
   - **四重死源判定**：① DNS / TCP / TLS / HTTP 非 2xx 错误；② 响应体为域名停放页、跳转百度等非预期伪装 HTML；③ 分类与推荐列表双空；④ Spider 初始化异常。
   - **健康账本（`SiteHealthLedger`）**：为每个 `site_key` 维护 `score (0..=100)`、`avg_latency_ms`、`consecutive_failures` 与 `cooldown_until_ms`。一旦 `consecutive_failures >= 2`，自动打入 **24 小时熔断池**（`cooldown_until_ms = now + 86_400_000`），聚合搜索与换源列表默认跳过熔断死站，活源按健康分与延迟综合排序（设置页支持一键重置强制重测）。
2. **第二级：播放前首切片 256KB 真流微测速（`probe.rs` -> `probe_stream_url` / `probe_play_candidates`）**
   - 仅测 `.m3u8` 文本响应耗时极易被“秒回清单但切片失效”的假活源欺骗。进入详情页后，引擎并发对候选播放地址发起限时 `2500ms` 的**真实媒体字节测速**：
     - 若上游为 `.m3u8`（或以 `#EXTM3U` 开头）：若为 Master Playlist 则递归跟进首个子 Media Playlist，提取**第 1 个真实媒体分片 URL（`.ts` / `.m4s` / `#EXT-X-MAP`）**；
     - 对真实分片或直链视频（`.mp4` / `.mkv` / `.flv`）附带请求头 `Range: bytes=0-262143`，流式读取至多 **256 KB** 后立即主动断开连接！
   - 精确计算首包响应 `ttfb_ms` 与有效吞吐率 `speed_kbps`，输出人类可读角标（如 `⚡ 4.8 MB/s`、`680 KB/s`）；`bytes_read == 0`、404 或超时线路直接置灰标记 `不可用` 并回写扣减该站健康分，默认自动选中实测最快活源。
3. **第三级：播放期运行时卡顿无感容灾**
   播放器监听缓冲进展看门狗，若播放途中上游限流导致连续卡死无字节推进，自动切换至候选队列中下一条已测活线路并 `seek` 至当前秒数无缝续播。

### 5.2 网页端（`src/engine/`）按需直连优先与顺路熔断策略

网页端若在打开首页时对几十个站点通过 `/api/proxy` 批量测速，会瞬间耗尽 Cloudflare Pages Functions 免费请求额度。因此网页端实施严格节流：

1. **启动零主动探测 + 顺路被动熔断（`siteHealth.ts` + `spiderRouter.ts`）**：页面加载时不发任何测速请求；在用户正常执行聚合搜索或切换分类时顺路采集各站响应耗时与成败，连续 2 次超时/报错/空壳响应即在 `localStorage` 熔断冷却 24 小时，并自动吸收多端同步箱内由手机/电视原生客户端测出的 `siteHealth` 账本。
2. **详情页直连优先 128KB 微测速（`streamProbe.ts`）**：仅当用户点开某部剧集详情页时，对前 `3 ~ 4` 条候选播放线路并发执行限时 `2.5s` 的微测速：
   - **HTTPS 浏览器直连优先**：优先由浏览器原生 `fetch()` 直接请求目标流或首条 `.ts/.m4s` 分片（`Range: bytes=0-131071`，读满 `128 KB` 立即触发 `AbortController.abort()`），许多公网 CDN 视频流本身放行了跨域读取，此时 **Cloudflare 代理消耗为 0**；
   - **按需代理回退**：仅当直连遭遇 CORS 或 Mixed-Content 拦截时，才回退经由 `/api/proxy` 拉取 `128 KB` 掐表测速，兼顾速度角标精准度与边缘配额健康。

---

## 六、全网追更真实正片集数校验（防假更）与多端提醒架构

不同采集站不仅剧名格式各异（常夹带画质、年份、语种后缀），且大量站点会在正片更新前预先挂出 `第16集预告`、`花絮特辑`、`彩蛋抢先看` 等非正片条目，传统按“列表总条数变化”判断更新会导致频繁误报假更。

```mermaid
sequenceDiagram
  autonumber
  participant App as "四端客户端 / WorkManager (每 6h Wi-Fi)"
  participant Core as "追更核验引擎 (follow.rs / followChecker.ts)"
  participant Sites as "优选站点 + Top 健康活源 (最多 4~5 站)"
  participant UI as "多端提醒触达层"

  App->>Core: "启动后延迟 2s (或后台定时) 传入 follows 列表"
  Core->>Core: "normalize_media_title(title) 清洗画质/年份噪声, 保留季数"
  Core->>Sites: "有界并发检索并拉取各站最新 detail (vod_play_url)"
  Sites-->>Core: "返回多线路剧集串 (线路A$$$线路B, 第1集$url#第2集预告$url...)"
  Note over Core: "count_real_episodes():\n剥离含 预告/花絮/彩蛋/抢先/片花/特辑/PV/采访/直播 的条目\n取有效线路中真实正片集数最大值 realCount"
  alt "realCount > knownMaxEpisode (确认为真更新)"
    Core-->>UI: "返回最新集数、最新集名及最快更新站 bestSiteKey + bestVodId"
    UI-->>UI: "1. 首页顶部浮出提醒胶囊: 🔔《剧名》已更新至第 X 集 · 立即观看\n2. 追更海报右上角渲染「更新至第X集」角标\n3. Android 手机后台弹出系统通知栏消息, 点击直达播放"
  end
```

### 6.1 跨站标准片名归一化（`normalize_media_title`）
在跨站对齐同一部剧集（追更跨站比对、观看历史合并、跨源接力续播）时，归一化函数统一执行：
1. 剥离方括号/圆括号内的画质、编码、年份与宣发标签（如 `[4K]`、`【HD中字】`、`(2026)`、`1080P`、`国语版`、`未删减`）；
2. 统一全半角字符、空白符与标点差异并转为小写；
3. **严格保留季数与部数语义**（如 `第二季`、`Season 2`、`第2部`），防止《庆余年》第一季与第二季发生串剧误合并。

### 6.2 真实正片集数解析算法（`count_real_episodes`）
针对 TVBox 标准剧集串（`$$$` 分隔播放线路，`#` 分隔单集，`$` 分隔集标题与流地址）：
1. 逐条线路拆解剧集列表，对单集标题执行非正片黑名单过滤，严格剔除包含 **`预告`、`花絮`、`彩蛋`、`抢先`、`片花`、`特辑`、`PV`、`采访`、`直播`** 关键字的条目；
2. 过滤掉空链接或无效占位项后，统计每条有效线路的真实正片集数，取所有健康线路中的最大值 `(real_episode_count, latest_real_episode_name)`；
3. 仅当 `real_episode_count > known_max_episode` 时判定为真实正片更新，同时记录率先更新该集且健康分最高的站点（`best_site_key` / `best_site_name` / `best_vod_id`）。

### 6.3 零中心推送服务器的多端提醒触达
- **前台静默错峰巡检（全四端通用）**：应用启动完成首屏渲染 **2 秒后**，后台低优先级并发抽检每部追更剧的 `preferredSiteKeys` 与当前 Top 健康活源（每部剧封顶 `4 ~ 5` 个站）。发现真更新时：
  - 首页顶部展示可交互提醒胶囊 **`🔔《剧名》已更新至第 X 集 · 立即观看`**（网页/手机一键点击、Android TV 遥控器方向键聚焦确认直达最快更新站最新集）；
  - 首页「我的追更」海报右上角同步渲染 **`更新至第X集`** 高亮角标。
- **Android 手机端系统级后台通知（`FollowUpdateWorker`）**：
  无需架设任何中心化推送后端或常驻后台保活进程，手机端通过 Jetpack **`WorkManager`** 注册周期任务（每 **6 小时**、限定 **`NetworkType.UNMETERED` 非计费 Wi-Fi 网络**下触发），在后台静默拉起 `auv-core` 执行正片集数核验；检测到新集时通过系统 `NotificationManager` 发送本地通知（标题 `追更剧集有更新`，正文 `《剧名》已更新至第 X 集，点击立即观看`，Android 13+ 按需优雅申请通知权限），并在多端同步开启时将最新 `latestEpisodeCount` 写回加密同步箱实现全设备提醒状态收敛。

---

## 七、开源致谢与净室实现声明（Clean-Room Implementation）

在源码知识产权与开源许可证边界上，本项目严格区分**「源代码独立实现」**与**「公开数据协议互操作」**：

1. **零源码复制（MIT 净室实现）**
   原版 TVBox 生态客户端基于 Java 开发并采用 `AGPL-3.0` / `GPL-3.0` 许可证；**地道影视 · AUV** 从底层 Rust 引擎（`crates/tvbox-core`、`crates/auv-core`、`crates/auv-core-ffi`、`src-tauri`）、端到端加密同步服务（`workers/auv-sync`）、Web 前端（`src/`、`functions/`）到 Android 原生双端（`android/`）**全部从零独立设计与编写，未复制、未编译、未链接任何原版 Java 源码或二进制包**，全仓代码保持纯净 **[MIT License](./LICENSE)** 授权。
2. **外部配置规范与交互致谢**
   - **配置 Schema 与脱壳信封格式** — 兼容 **[CatVodTVOfficial/TVBoxOSC](https://github.com/CatVodTVOfficial/TVBoxOSC)**（归档镜像：**[o0HalfLife0o/TVBoxOSC](https://github.com/o0HalfLife0o/TVBoxOSC)** / **[takagen99/Box](https://github.com/takagen99/Box)** / **[q215613905/TVBoxOS](https://github.com/q215613905/TVBoxOS)**）定义的单仓/多仓 JSON 订阅结构、`**` 尾随 Base64 图像隐写、`2423...2324` Hex-AES 配置信封及 `#genre#` 直播源规范。
   - **单源隔离交互与多 UA 订阅探测** — 参考 **[FongMi/TV](https://github.com/FongMi/TV)** 的「首页海报 → 双栏跨站聚合搜索 → 单源独立详情」防串源交互范式。
   - **跨平台 JS Spider 接口契约** — 兼容 **[catvod/CatVodOpen](https://github.com/catvod/CatVodOpen)** 的 QuickJS 爬虫生命周期方法签名（于 `drpySandbox.ts` 中通过独立 Wasm 沙箱实现）。
