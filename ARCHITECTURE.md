# AUV-TV（地道影视 · AUV）系统架构设计规范

本文档定义 **AUV-TV（地道影视 · AUV）** 全平台客户端（Web 网页端、Tauri v2 桌面端、Android 手机端、Android TV 电视端）的整体技术架构、基于用户个人网盘的「我的设备 / 关联设备」多端同步协议、双轨源测速过滤机制及追更正片核验规范。

> 关于未知第三方 `spider.jar` 的渐进兼容路线，请结合参阅 **[未来规划（ROADMAP.md）](./ROADMAP.md)**。

---

## 一、全平台架构总览与分层边界

AUV-TV 坚持**纯空壳本地规则驱动**架构：播放器本体不内置、不托管、不中转任何影视内容库；订阅源解析、网盘直链鉴权、流媒体测速与剧集追更校验均由用户终端设备直接驱动；跨设备协同完全基于**用户自有个人网盘**（夸克网盘 / UC 网盘 / 阿里云盘 / 百度网盘 / 123云盘）根目录 **`/地道影视同步/`** 完成，**零第三方同步服务器、零账号体系**。

```mermaid
flowchart TB
  subgraph Clients["四端客户端矩阵"]
    Web["Web 网页端 (Cloudflare Pages)\nsrc/ · DualCorePlayer · 我的设备"]
    Desktop["桌面端 (Tauri v2: macOS / Win / Linux)\nsrc/ + crates/auv-proxy 本机 Axum 并发代理"]
    Mobile["Android 手机端 (Jetpack Compose)\nandroid/app-mobile + WorkManager 后台巡检"]
    TV["Android TV 电视端 (D-Pad 遥控交互)\nandroid/app-tv + 10-Foot 焦点导航"]
  end

  subgraph SharedEngines["跨平台核心引擎层"]
    TvboxCore["Rust Wasm / 静态核心 (crates/tvbox-core)\n订阅脱壳 · IDN 归一化 · M3U8 去广告 · 直播解析"]
    QjsSandbox["QuickJS Wasm 隔离沙箱 (drpySandbox.ts)\n无 DOM / 无 Cookie 权限运行第三方 JS 源"]
    AuvCore["共享原生引擎 (crates/auv-core + auv-core-ffi)\n5 大网盘同步存储 · 三级源测速熔断 · 正片追更校验 · UniFFI"]
    AndroidEngine["Android 公共桥接层 (android/core-engine)\nExoPlayer / Media3 · UniFFI 绑定 · 本地状态仓"]
  end

  subgraph NetworkAndStorage["同构代理与用户自有存储"]
    PagesProxy["主站同构流式代理 (/api/proxy & auv-proxy)\nHeader 还原 · 302 Set-Cookie 捕获 · PUT/ETag 透传 · 伪装头剥离"]
    PersonalNetdisk["用户自有个人网盘 (/地道影视同步/)\n夸克 · UC · 阿里云盘 · 百度网盘 · 123云盘\nauv_sync_state.json + auv_sync_pair.json"]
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
  AuvCore <-->|"直连 5 大网盘 JSON 同步 (schemaVersion: 2)"| PersonalNetdisk
```

### 各端核心代码模块映射

| 架构层次 | 关键模块路径 | 运行环境 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **共享原生核心与网盘同步** | `crates/auv-core/src/netdisk/sync_storage.rs`<br>`crates/auv-core/src/sync.rs`<br>`crates/auv-core-ffi/src/lib.rs` | Rust 原生 (`arm64-v8a` / `armeabi-v7a` / Desktop) | 5 大网盘 `/地道影视同步/` JSON 统一读写、`SyncStateV2` 关联设备协议、订阅解析、三级漏斗源测速与 24h 熔断、防假更正片集数核验与 UniFFI 导出 |
| **本地与边缘同构代理** | `functions/api/proxy.ts`<br>`server/proxyCore.ts`<br>`crates/auv-proxy/src/*` | Cloudflare Pages / Node / Tauri 本机 Rust Axum | 请求头还原、多跳 `302 Set-Cookie` 捕获、HTTP `PUT` 请求体转发与 `ETag` 响应头透传、伪装 PNG 切片头剥离、桌面端 24 线程 Range 并发与 HLS 预取 |
| **同构二进制内核** | `crates/tvbox-core/src/*` | WebAssembly (`568 KB`) + Tauri Rust | `**` 隐写与 `2423` Hex-AES 订阅脱壳、Punycode 转换、`#EXT-X-DISCONTINUITY` 切片广告净洗、万级直播表解析 |
| **Web / 桌面应用层** | `src/sync/netdiskSyncStorage.ts` · `src/sync/e2eeSync.ts`<br>`src/components/MultiDeviceSyncCard.tsx`<br>`src/engine/*` · `src/player/*` | 现代浏览器 / Tauri WebView | 5 大网盘同步存储适配器、「我的设备 / 关联设备」独立弹窗交互、TS 协议适配器、QuickJS 沙箱、按需直连优先测速、HLS + MKV WebCodecs 双核播放 |
| **Android 双端应用** | `android/core-engine`<br>`android/app-mobile` · `android/app-tv` | Android Phone & Android TV | UniFFI 引擎驱动、「设置 → 我的设备」个人网盘同步与独立配对弹窗（电视端 D-Pad 锁焦数字键盘）、跨源进度静默续播、`FollowUpdateWorker` Wi-Fi 周期追更通知 |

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
4. **三态同构流式代理（`functions/api/proxy.ts`、`server/proxyCore.ts` 与 `crates/auv-proxy`）**
   前端通过 `X-TVBox-*` 安全头传递目标 `Referer / Origin / User-Agent / Cookie`，由边缘节点、本地开发服务或 Tauri 本机 Rust Axum 代理还原真实上游请求、拦截多跳 `302 Set-Cookie`、支持 HTTP `PUT` 请求体转发并暴露 `ETag` 响应头（服务个人网盘同步分片上传），同时实时剥离伪装 PNG 切片头（定位 `0x47` MPEG-TS 同步字节），并在桌面端提供 `24 线程` Range 滑窗与 HLS 预取加速。
5. **双核 4K 容灾播放器（`src/player/DualCorePlayer.tsx` & `mkvWebCodecsCore.ts`）**
   常规流由 `hls.js` / `mpegts.js` 驱动；针对 `.mkv` 封装与杜比视界流，采用流式 EBML 解复用提取 `hvc1 / avc1` 裸帧送入浏览器 `WebCodecs`（`VideoDecoder`）硬件解码，配合 `WebGL2` 着色器完成色调映射，硬件不支持时 `450ms` 内自动降级至 H.264 流无缝续播。

---

## 三、基于用户个人网盘的「我的设备 / 关联设备」多端同步架构

为彻底消除跨端注册登录门槛与中心化同步服务器依赖，AUV-TV 全四端（Web / Desktop / Android Mobile / Android TV）采用**完全基于用户自有个人网盘的多端同步架构**：

- **零第三方同步服务器、零账号体系**：客户端直接读写用户个人网盘根目录下的 **`/地道影视同步/`** 文件夹，不经过任何外部同步中转服务器或云端数据库；数据归属权 100% 留存于用户个人网盘。
- **五大个人网盘统一支持**：原生兼容 **夸克网盘 (`quark`)**、**UC 网盘 (`uc`)**、**阿里云盘 (`ali`)**、**百度网盘 (`baidu`)** 与 **123云盘 (`pan123`)**，直接复用客户端已有的网盘扫码/账号登录会话，无需二次注册。
- **天然弹性与零运维成本**：同步状态文件仅数 KB～数十 KB，全部存储与读写配额随用户自有网盘自然扩展，不存在单点服务配额瓶颈。

### 3.1 五大网盘统一 JSON 存储适配层

TypeScript 端（`src/sync/netdiskSyncStorage.ts`）与 Rust 原生核心（`crates/auv-core/src/netdisk/sync_storage.rs`）实现完全一致的异步文件存储抽象 `read_sync_file(provider, file_name)` / `write_sync_file(provider, file_name, content)`（单次请求统一设 `10s` 超时并支持随时 `AbortSignal` / 协程取消）。

所有同步数据统一落在用户所选网盘根目录下固定路径：

```text
/地道影视同步/
  ├── auv_sync_state.json    # 跨端同步状态与已关联设备名录 (schemaVersion: 2)
  └── auv_sync_pair.json     # 6 位数字匹配码临时握手文件 (5 分钟有效)
```

| 网盘标识 | 鉴权会话复用 | 目录查找与读取路径 | 写入与原子覆盖路径 |
| :--- | :--- | :--- | :--- |
| **夸克网盘 (`quark`)** | `quarkCookie`（写入前自动刷新会话） | `file/sort` 定位/创建 `地道影视同步`；`file/download` 获取直链拉取 JSON | `file/upload/pre` -> `file/update/hash`（MD5+SHA1 秒传判定）-> `file/upload/auth` + OSS `PUT`（取 `ETag`）+ `CompleteMultipartUpload` XML `POST` -> `file/upload/finish`，成功后清理同名旧 fid 防丢数据 |
| **UC 网盘 (`uc`)** | `ucCookie`（写入前自动刷新会话） | 与夸克共用参数化网盘客户端（`Referer` 与查询参数按 UC 规范切换） | 与夸克共用同一套参数化 OSS 上传、秒传校验与旧 fid 清理流程 |
| **阿里云盘 (`ali`)** | `aliRefreshToken` 换取 `access_token` + `default_drive_id` | `/adrive/v2/file/list` 定位/创建目录；`/v2/file/get_download_url` 拉取内容 | `/adrive/v2/file/createWithFolders`（`check_name_mode: "overwrite"`）+ 预签名 `PUT upload_url` + `/v2/file/complete` |
| **百度网盘 (`baidu`)** | `baiduCookie` | 自动创建 `/地道影视同步`；PCS `method=download` 直下（失败回退 `api/filemetas` dlink） | PCS `method=upload`（`ondup=overwrite` multipart `file` 上传，失败回退 `precreate / superfile2 / create`） |
| **123云盘 (`pan123`)** | `pan123Token`（Bearer Token） | `/b/api/file/list/new` 定位/创建目录；`/b/api/file/download_info` 获取直链 | `/b/api/file/upload_request`（`duplicate: 2` 覆盖）+ `s3_repare_upload_parts_batch` + `PUT` + `s3_complete_multipart_upload` + `upload_complete` |

### 3.2 跨端统一数据协议（`schemaVersion: 2`）与 6 位数字匹配码握手

四端严格共享同一套逐字段兼容的 JSON 协议，Web、桌面端、Android 手机与 Android TV 之间可无缝双向互通。

#### 1. 同步状态文件 `auv_sync_state.json`（`schemaVersion: 2`）

```json
{
  "schemaVersion": 2,
  "groupId": "grp_8f4a2c91b3e0",
  "version": 12,
  "updatedAt": 1766640000000,
  "subscriptions": {
    "vodUrl": "https://example.com/tvbox-vod.json",
    "liveUrl": "https://example.com/iptv.m3u",
    "updatedAt": 1766638000000
  },
  "devices": [
    {
      "deviceId": "dev_mac_01",
      "name": "Mac 桌面端",
      "platform": "desktop",
      "pairedAt": 1766630000000,
      "lastSeenAt": 1766640000000
    },
    {
      "deviceId": "dev_tv_02",
      "name": "客厅 Android TV",
      "platform": "tv",
      "pairedAt": 1766635000000,
      "lastSeenAt": 1766639800000
    }
  ],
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

#### 2. 匹配码握手文件 `auv_sync_pair.json`

```json
{
  "code": "087309",
  "groupId": "grp_8f4a2c91b3e0",
  "hostDeviceId": "dev_mac_01",
  "hostDeviceName": "Mac 桌面端",
  "hostPlatform": "desktop",
  "createdAt": 1766640000000,
  "expiresAt": 1766640300000,
  "claimedByDeviceId": null,
  "claimedAt": null
}
```

- **6 位数字匹配码规则**：允许首位为 `0`（例如 `087309`），排除全相同数字（`000000`..`999999`）及顺子弱码（`123456` / `654321`）。
- **5 分钟有效期与本地时钟漂移锚定**：默认有效期 `PAIR_TTL_SEC = 300` 秒（5 分钟）；发起端与认领端均对系统时钟偏差做容错锚定，弹窗倒计时始终锚定本地单调时钟并限制在 `[0, 300]` 秒区间，防止电视盒子系统时间快慢导致倒计时错乱或瞬间误判过期。

#### 3. 跨端匹配码关联时序

```mermaid
sequenceDiagram
  autonumber
  participant DevA as "设备 A (手机 / 电脑 / 网页)\n设置 → 我的设备"
  participant Drive as "用户自有个人网盘\n/地道影视同步/"
  participant DevB as "设备 B (Android TV / 另一台设备)\n设置 → 我的设备 → 关联设备"

  Note over DevA: "选择已登录网盘 (未登录可直接扫码/账号登录)\n点击「查看匹配码」生成 6 位数字 (5 分钟有效)"
  DevA->>Drive: "写入 auv_sync_pair.json + 合并推送 auv_sync_state.json (含本机)"
  Drive-->>DevA: "展示独立「本机匹配码」弹窗 (6 个数字格 + 05:00 倒计时)"

  DevB->>DevB: "打开独立「关联设备」弹窗，输入 6 位数字匹配码"
  DevB->>Drive: "读取 auv_sync_pair.json 校验匹配码与 5 分钟有效期"
  DevB->>Drive: "读取 auv_sync_state.json 检查两端片源一致性"
  Note over DevB: "若两端非空点播源不同 -> 弹覆盖确认框\n确认或同源 -> 合并历史/追更/订阅，将本机写入 devices[]"
  DevB->>Drive: "写回 auv_sync_state.json 并标记 auv_sync_pair.json 已认领"

  loop 每 3 秒静默轮询 (弹窗打开期间)
    DevA->>Drive: "检查 auv_sync_pair.json 认领态与最新 devices[]"
  end
  Drive-->>DevA: "检测到新设备已认领 -> 自动关闭弹窗并刷新「我的设备」列表"
```

### 3.3 「我的设备 / 关联设备」交互规范与源一致性保护

1. **统一设置入口与双独立弹窗**：
   - 所有跨端同步管理统一收纳于 **「设置 → 我的设备」**。
   - **未登录网盘时**：直接在「我的设备」卡片内展示 5 大网盘登录引导，点击即可调起扫码/账号登录弹窗，登录成功后自动设为当前同步网盘。
   - **已选定同步网盘时**：顶部标题栏右侧提供当前网盘胶囊支持一键切换；主卡片首行展示本机设备名、同步状态及 **「查看匹配码」** 按钮，下方依次列出其他已关联设备与 **「取消关联」** 操作；卡片下方提供独立通栏 **「关联设备」** 入口。
   - 点击 **「查看匹配码」** 与 **「关联设备」** 分别弹出各自的独立居中弹窗（6 个独立圆角数字格 / 输入格，输满 6 位自动提交；任意时刻点 `✕` / `Esc` / 遥控器返回键立即取消当前请求关闭弹窗；Android TV 端使用锁焦 `Dialog` + 遥控器紧凑 0–9 数字键盘，杜绝焦点穿透）。
2. **两端片源不一致覆盖确认（3 分支判定）**：
   - 输入 6 位匹配码认领时，若一端为空源或两端点播源一致，直接合并历史、追更与订阅源并加入设备列表；
   - 若两端均配置了不同的非空点播源且尚未确认覆盖，引擎返回 `conflict` 状态与两端 URL，界面弹出覆盖确认提示——用户选择 **「覆盖本机并同步」** 后以对端片源和观看记录覆盖本机，选择 **「取消」** 则两台设备原有数据均保持不变。
3. **换源自动断开本机关联保护**：
   - 在已关联多端同步的设备上更换或清空片源时，系统先弹出确认框；用户确认后，引擎先调用设备移出接口将本机从网盘 `auv_sync_state.json` 的 `devices[]` 中移除并断开本地 `groupId` 关联，再加载新片源，避免单台设备换源冲刷家里其他已关联设备的订阅源与观看记录。
4. **无冲突合并（CRDT-LWW）与跨源静默续播**：
   - `history`（上限保留最近 80 条）与 `follows`（上限保留 50 条）统一以归一化剧名 **`normKey = normalize_media_title(title)`** 作为跨设备主键对齐，按单条 `updatedAt` 保留较新记录；删除写入 `deleted: true` 软删除墓碑并刷新 `updatedAt`，防止离线设备旧缓存回推导致已删记录复活。
   - `siteHealth` 按 `siteKey` 合并最新健康分与 24 小时熔断时间戳，使多端共享实测死源账本。
   - 首页「继续观看」与观看历史页保持清爽卡片列表；点击来自其他设备的观看记录时，若本机原站已失效或不存在原 `siteKey + vodId`，引擎自动按 `normKey` 匹配当前健康分最高的活源并定位至相同集数与 `positionSec` 无缝续播。

### 3.4 Local-First 防抖调度与原生 FFI 契约

- **写路径（关键节点尾部防抖）**：播放期间每秒进度变化仅写本地持久化存储，零网络开销；仅在 **暂停播放、退出播放页、应用退后台、切集/换线、追更变更、订阅源变更** 6 个生命周期节点触发尾部防抖（`1.5s ~ 3s`）合并推送至个人网盘，离线或超时静默置 `dirty = true` 留待下次前台恢复重推。
- **读路径（前台节流拉取与移出感知）**：冷启动或前台唤醒（距上次拉取间隔超阈值）时拉取 `auv_sync_state.json`；若检测到本机 `deviceId` 已被其他设备从 `devices[]` 中取消关联（`removed: true`），本地静默解除关联并保留现有本地数据。
- **零阻塞配对通道**：生成匹配码与认领匹配码独立于后台常规同步互斥锁，配合 `AbortSignal` / Kotlin 协程即时取消，确保弹窗操作丝滑响应。
- **UniFFI 导出契约（`crates/auv-core-ffi/src/lib.rs`）**：原生引擎通过 6 个标准 JSON 接口服务 Android 双端：
  - `sync_create_netdisk_pairing_json(provider, device_json, local_state_json)`
  - `sync_poll_netdisk_pairing_json(provider, code, group_id)`
  - `sync_claim_netdisk_pairing_json(provider, code, device_json, local_state_json, overwrite_source_conflict)`
  - `sync_netdisk_now_json(provider, device_json, local_state_json, force_push)`
  - `sync_remove_netdisk_device_json(provider, group_id, target_device_id)`
  - `sync_merge_states_json(local_state_json, remote_state_json, sync_sources)`

---

## 四、双轨差异化源测速过滤与 24 小时死源熔断架构

第三方 TVBox 订阅源通常包含 30～100 个采集站或网盘站，其中常年混杂域名过期、伪装跳转（劫持跳搜索页或域名出售页）、接口超时及 M3U8 假活死链（清单返回 `200 OK` 但实际 `.ts` 媒体切片 `404` 或 `0 KB/s`）。

由于**原生客户端（Android / TV / Tauri）**与**浏览器网页端（Web）**的网络特权及边缘配额成本截然不同，系统采用**双轨差异化测速架构**，并通过用户个人网盘 `auv_sync_state.json` 中的 `siteHealth` 共享测速成果：

```mermaid
flowchart TB
  subgraph NativeTrack["轨道 A: 原生客户端三级漏斗测速 (crates/auv-core)"]
    NL1["第一级: 订阅接口存活巡检 (probe_sites_health)\n信号量=6 · 限时 3.5s · 识破伪装 HTML / 空分类\n连续失败 >= 2 次触发 24h 熔断冷却"]
    NL2["第二级: 详情页真流首切片 256KB 微测速 (probe_play_candidates)\n解析 Master/Media M3U8 首条 .ts/.m4s 或直链\nRange: bytes=0-262143 读满即断 · 计算 MB/s 标签"]
    NL3["第三级: 播放期卡顿看门狗 (Runtime Stall Failover)\n连续缓冲停滞自动无感切下一条高分活源并保持 positionSec"]
    NL1 --> NL2 --> NL3
  end

  subgraph WebTrack["轨道 B: 网页端零配额浪费按需测速 (src/engine/)"]
    WL1["启动 0 测速请求 (保护边缘代理配额)\n搜片 / 拉分类顺路被动记分 + 吸收个人网盘同步 siteHealth\n连续 2 次异常自动本地 24h 熔断"]
    WL2["详情页候选流 128KB 微测速 (streamProbe.ts, 前 3~4 路, 限时 2.5s)\nHTTPS 优先浏览器直连 fetch (0 代理消耗) -> CORS 失败才退回 /api/proxy\nRange: bytes=0-131071 + AbortController 掐表显示 ⚡ MB/s"]
    WL3["播放期无进展自动容灾换源续播"]
    WL1 --> WL2 --> WL3
  end

  NL1 <-->|"个人网盘 auv_sync_state.json siteHealth 共享"| WL1
```

### 4.1 原生客户端（`crates/auv-core`）三级漏斗测速机制

原生环境直接走用户本地宽带网卡发起 Socket 连接，无浏览器跨域限制且零中心代理成本：

1. **第一级：接口存活与防伪装巡检（`health.rs` -> `probe_sites_health`）**
   - 订阅加载后或闲时后台以有界并发（`Semaphore = 6`，单站超时 `3500ms`）发轻量分类探针。
   - **四重死源判定**：① DNS / TCP / TLS / HTTP 非 2xx 错误；② 响应体为域名停放页、跳转搜索页等非预期伪装 HTML；③ 分类与推荐列表双空；④ Spider 初始化异常。
   - **健康账本（`SiteHealthLedger`）**：为每个 `site_key` 维护 `score (0..=100)`、`avg_latency_ms`、`consecutive_failures` 与 `cooldown_until_ms`。一旦 `consecutive_failures >= 2`，自动打入 **24 小时熔断池**（`cooldown_until_ms = now + 86_400_000`），聚合搜索与换源列表默认跳过熔断死站，活源按健康分与延迟综合排序（设置页支持一键重置强制重测）。
2. **第二级：播放前首切片 256KB 真流微测速（`probe.rs` -> `probe_stream_url` / `probe_play_candidates`）**
   - 仅测 `.m3u8` 文本响应耗时极易被“秒回清单但切片失效”的假活源欺骗。进入详情页后，引擎并发对候选播放地址发起限时 `2500ms` 的**真实媒体字节测速**：
     - 若上游为 `.m3u8`（或以 `#EXTM3U` 开头）：若为 Master Playlist 则递归跟进首个子 Media Playlist，提取**第 1 个真实媒体分片 URL（`.ts` / `.m4s` / `#EXT-X-MAP`）**；
     - 对真实分片或直链视频（`.mp4` / `.mkv` / `.flv`）附带请求头 `Range: bytes=0-262143`，流式读取至多 **256 KB** 后立即主动断开连接。
   - 精确计算首包响应 `ttfb_ms` 与有效吞吐率 `speed_kbps`，输出人类可读角标（如 `⚡ 4.8 MB/s`、`680 KB/s`）；`bytes_read == 0`、404 或超时线路直接置灰标记 `不可用` 并回写扣减该站健康分，默认自动选中实测最快活源。
3. **第三级：播放期运行时卡顿无感容灾**
   播放器监听缓冲进展看门狗，若播放途中上游限流导致连续卡死无字节推进，自动切换至候选队列中下一条已测活线路并 `seek` 至当前秒数无缝续播。

### 4.2 网页端（`src/engine/`）按需直连优先与顺路熔断策略

网页端若在打开首页时对几十个站点通过 `/api/proxy` 批量测速，会消耗大量边缘代理请求配额。因此网页端实施严格节流：

1. **启动零主动探测 + 顺路被动熔断（`siteHealth.ts` + `spiderRouter.ts`）**：页面加载时不发任何测速请求；在用户正常执行聚合搜索或切换分类时顺路采集各站响应耗时与成败，连续 2 次超时/报错/空壳响应即在 `localStorage` 熔断冷却 24 小时，并自动吸收个人网盘同步状态中由手机/电视原生客户端测出的 `siteHealth` 账本。
2. **详情页直连优先 128KB 微测速（`streamProbe.ts`）**：仅当用户点开某部剧集详情页时，对前 `3 ~ 4` 条候选播放线路并发执行限时 `2.5s` 的微测速：
   - **HTTPS 浏览器直连优先**：优先由浏览器原生 `fetch()` 直接请求目标流或首条 `.ts/.m4s` 分片（`Range: bytes=0-131071`，读满 `128 KB` 立即触发 `AbortController.abort()`），许多公网 CDN 视频流放行跨域读取，此时代理消耗为 0；
   - **按需代理回退**：仅当直连遭遇 CORS 或 Mixed-Content 拦截时，才回退经由 `/api/proxy` 拉取 `128 KB` 掐表测速，兼顾速度角标精准度与边缘配额健康。

---

## 五、全网追更真实正片集数校验（防假更）与多端提醒架构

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

### 5.1 跨站标准片名归一化（`normalize_media_title`）
在跨站对齐同一部剧集（追更跨站比对、观看历史合并、跨源静默续播）时，归一化函数统一执行：
1. 剥离方括号/圆括号内的画质、编码、年份与宣发标签（如 `[4K]`、`【HD中字】`、`(2026)`、`1080P`、`国语版`、`未删减`）；
2. 统一全半角字符、空白符与标点差异并转为小写；
3. **严格保留季数与部数语义**（如 `第二季`、`Season 2`、`第2部`），防止《庆余年》第一季与第二季发生串剧误合并。

### 5.2 真实正片集数解析算法（`count_real_episodes`）
针对 TVBox 标准剧集串（`$$$` 分隔播放线路，`#` 分隔单集，`$` 分隔集标题与流地址）：
1. 逐条线路拆解剧集列表，对单集标题执行非正片黑名单过滤，严格剔除包含 **`预告`、`花絮`、`彩蛋`、`抢先`、`片花`、`特辑`、`PV`、`采访`、`直播`** 关键字的条目；
2. 过滤掉空链接或无效占位项后，统计每条有效线路的真实正片集数，取所有健康线路中的最大值 `(real_episode_count, latest_real_episode_name)`；
3. 仅当 `real_episode_count > known_max_episode` 时判定为真实正片更新，同时记录率先更新该集且健康分最高的站点（`best_site_key` / `best_site_name` / `best_vod_id`）。

### 5.3 零中心推送服务器的多端提醒触达
- **前台静默错峰巡检（全四端通用）**：应用启动完成首屏渲染 **2 秒后**，后台低优先级并发抽检每部追更剧的 `preferredSiteKeys` 与当前 Top 健康活源（每部剧封顶 `4 ~ 5` 个站）。发现真更新时：
  - 首页顶部展示可交互提醒胶囊 **`🔔《剧名》已更新至第 X 集 · 立即观看`**（网页/手机一键点击、Android TV 遥控器方向键聚焦确认直达最快更新站最新集）；
  - 首页「我的追更」海报右上角同步渲染 **`更新至第X集`** 高亮角标。
- **Android 手机端系统级后台通知（`FollowUpdateWorker`）**：
  无需架设任何中心化推送后端或常驻后台保活进程，手机端通过 Jetpack **`WorkManager`** 注册周期任务（每 **6 小时**、限定 **`NetworkType.UNMETERED` 非计费 Wi-Fi 网络**下触发），在后台静默拉起 `auv-core` 执行正片集数核验；检测到新集时通过系统 `NotificationManager` 发送本地通知（标题 `追更剧集有更新`，正文 `《剧名》已更新至第 X 集，点击立即观看`，Android 13+ 按需优雅申请通知权限），并在多端同步开启时将最新 `latestEpisodeCount` 写回用户个人网盘 `/地道影视同步/auv_sync_state.json` 实现全设备提醒状态收敛。

---

## 六、开源致谢与净室实现声明（Clean-Room Implementation）

在源码知识产权与开源许可证边界上，本项目严格区分**「源代码独立实现」**与**「公开数据协议互操作」**：

1. **零源码复制（MIT 净室实现）**
   原版 TVBox 生态客户端基于 Java 开发并采用 `AGPL-3.0` / `GPL-3.0` 许可证；**地道影视 · AUV** 从底层 Rust 引擎（`crates/tvbox-core`、`crates/auv-core`、`crates/auv-core-ffi`、`crates/auv-proxy`、`src-tauri`）、Web 前端与同构代理（`src/`、`functions/`、`server/`）到 Android 原生双端（`android/`）**全部从零独立设计与编写，未复制、未编译、未链接任何原版 Java 源码或二进制包**，全仓代码保持纯净 **[MIT License](./LICENSE)** 授权。
2. **外部配置规范与交互致谢**
   - **配置 Schema 与脱壳信封格式** — 兼容 **[CatVodTVOfficial/TVBoxOSC](https://github.com/CatVodTVOfficial/TVBoxOSC)**（归档镜像：**[o0HalfLife0o/TVBoxOSC](https://github.com/o0HalfLife0o/TVBoxOSC)** / **[takagen99/Box](https://github.com/takagen99/Box)** / **[q215613905/TVBoxOS](https://github.com/q215613905/TVBoxOS)**）定义的单仓/多仓 JSON 订阅结构、`**` 尾随 Base64 图像隐写、`2423...2324` Hex-AES 配置信封及 `#genre#` 直播源规范。
   - **单源隔离交互与多 UA 订阅探测** — 参考 **[FongMi/TV](https://github.com/FongMi/TV)** 的「首页海报 → 双栏跨站聚合搜索 → 单源独立详情」防串源交互范式。
   - **跨平台 JS Spider 接口契约** — 兼容 **[catvod/CatVodOpen](https://github.com/catvod/CatVodOpen)** 的 QuickJS 爬虫生命周期方法签名（于 `drpySandbox.ts` 中通过独立 Wasm 沙箱实现）。
