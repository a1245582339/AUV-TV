# AUV-TV（地道影视 · AUV）底层原理：Web 与桌面端如何用 Wasm + 同构代理跨越原生环境壁垒

本文档系统梳理 **TVBox 的底层架构本质**、**传统方案被锁死在单一原生运行环境的根本原因**，以及 **AUV-TV（地道影视 · AUV）** 如何在浏览器网页端（Cloudflare Pages）与电脑桌面端（Tauri v2：macOS / Windows / Linux）通过 **WebAssembly（Wasm）+ 纯 TS 协议重构 + 三态同构代理 + 双核播放器** 完成跨平台解耦。

> 关于未知第三方 `spider.jar` 的后续兼容演进计划，请结合参阅 **[未来规划（ROADMAP.md）](./ROADMAP.md)**。

---

## 一、TVBox 的本质是什么？

如果剥离掉界面表象，TVBox 的本质是一个**「把后端采集爬虫下放到用户本地设备的专用音视频浏览器」**（可类比为 **影视版 RSS 阅读器 + 规则订阅客户端 + 本地解码器**）。

传统中心化影视应用与 TVBox 去中心化空壳模型的根本差异如下：

```mermaid
flowchart LR
  subgraph Legacy["传统中心化影视软件 (高成本 · 易单点崩溃)"]
    DevServer["开发者中心服务器\n(自建爬虫 + 数据库 + 视频中转带宽)"] -->|"单一服务器 IP 极易被封\n流量暴涨即停摆"| LegacyApp["客户端界面\n(强绑定开发者后端)"]
  end

  subgraph TvBoxModel["TVBox 去中心化纯空壳模型 (零中心业务后端)"]
    JsonSub["外部 JSON 订阅配置\n(sites / lives / parses / ads / hosts)"] -->|"用户自行填入"| Shell["纯空壳播放器本地运行时\n(订阅脱壳 + 本地爬虫沙箱 + 解码渲染)"]
    Shell -->|"用户本机宽带 IP 直接请求\n零中心服务器成本"| Upstream["上游站点 / 网盘官方接口 / 直播流"]
  end
```

它之所以生命力极强，核心在于完成了 **三层彻底解耦**：

1. **软件与内容解耦（纯空壳 + JSON 订阅协议）**
   播放器本体不存储任何影片，不硬编码任何站点地址，也没有中心业务后端。站点入口（`sites`）、电视直播表（`lives`）、解析器（`parses`）、切片广告过滤规则（`ads`）与自定义域名映射（`hosts`）全部收敛在一份外部 JSON 配置中。
2. **采集算力去中心化（本地动态爬虫运行时）**
   搜片、分类翻页、展开网盘分享目录、换取播放直链的全部计算与网络请求，均由**用户本地设备顶着自家宽带 IP 实时发起**，既消除了中心服务器带宽账单，也避开了针对单一机房 IP 的反爬封锁。
3. **万物归一的「五步数据契约」**
   无论上游是苹果 CMS 采集站、五大网盘分享页、B 站还是 `#EXTM3U` 直播源，爬虫层最终只负责将异构网页或接口统一清洗为标准五步输出：
   **首页分类（`home`） → 分类列表（`category`） → 聚合搜索（`search`） → 详情选集（`detail`） → 真实流地址与伪装请求头（`play: url + headers`）**。

---

## 二、为什么传统 TVBox 当年只能在特定原生系统里运行？

很多人误以为网页端跑不了 TVBox 仅仅是因为“浏览器跨域（CORS）”，其实跨域只是表象。传统订阅源之所以把浏览器、电脑桌面和苹果生态全部挡在门外，是因为它深度依赖以下 **三大原生底层特权**：

```mermaid
flowchart TB
  SubJson["传统 TVBox 订阅配置 (JSON)"] --> SpiderField["顶层 spider 字段: 指向伪装成图片或文本的 spider.jar"]
  SubJson --> CspSites["站点列表: type=3, api='csp_WoGG' / 'csp_Czsapp' ..."]

  SpiderField --> Wall1["壁垒 1: 动态加载 DEX 字节码 (DexClassLoader)\napi 写的不是网址而是 Java 类名，需在虚拟机内热加载 classes.dex 反射执行"]
  CspSites --> Wall2["壁垒 2: 底层无限制网络特权 (OkHttp)\n无视浏览器 CORS，任意伪造 Referer / UA / Cookie，拦截多跳 302 Set-Cookie，直连裸 IP"]
  CspSites --> Wall3["壁垒 3: 原生 C++ 全格式解码器 (ExoPlayer / FFmpeg)\n原生硬解 4K MKV 容器、HEVC-in-TS、杜比视界与伪装 PNG 图片头的 TS 切片"]
```

1. **第一道死穴：`spider.jar` 动态字节码热加载**
   主流订阅源里的 `"api": "csp_*"` **并不是网页接口 URL，而是一个编译好的 Java 类名**。订阅顶部的 `spider` 文件脱壳后是包含 `classes.dex` 的可执行字节码包。传统客户端依赖特定系统的 `DexClassLoader` 在运行期把网上下载的二进制代码直接塞进内存反射执行；而浏览器和其他桌面/移动系统既没有这套字节码虚拟机，也严禁从公网热加载未知原生可执行代码。
2. **第二道高墙：浏览器网络沙箱封锁**
   网页前端 `fetch()` 受浏览器同源策略与安全规范限制，**严禁前端脚本修改 `Referer`、`Origin`、`User-Agent`、`Cookie` 等受保护请求头**，更无法读取跨域 `302` 重定向链条中间下发的 `Set-Cookie`（而夸克、UC、百度网盘扫码登录与直链鉴权恰恰全靠多跳 Cookie 传递）。
3. **第三道高墙：浏览器 `<video>` 解码挑食**
   浏览器原生 `<video>` 与 MSE 仅面向标准 Web 流媒体设计：遇到网盘里常见的 `.mkv`（Matroska）封装直接黑屏罢工，遇到采集站常见的「把 MPEG-TS 切片开头塞 89 字节假 PNG 图片头」或「TS 内封 HEVC 编码」也会直接解码报错。

---

## 三、破局全貌：地道影视 · AUV 如何拆解并跨越这三道壁垒？

理解本项目架构最关键的一句实话是：**Wasm 并没有去硬跑那个 `spider.jar`，也不负责绕过跨域。**

我们的真实做法是把传统客户端揉在一起的三大原生特权，精准拆解为 **「Wasm 高性能安全计算 + TypeScript 原生协议重构 + 三态同构网络代理 + 双核容灾播放器」** 四块拼图，一对一接管所有能力：

```mermaid
flowchart LR
  subgraph OldWorld["传统原生 TVBox 的三大黑盒依赖"]
    A1["1. spider.jar 字节码热加载\n(跑加密脱壳 + 跑 csp_* 爬虫 + 跑 drpy 脚本)"]
    A2["2. 原生 OkHttp 网络栈\n(免跨域 + 伪造请求头 + 多跳 Cookie + 裸 IP)"]
    A3["3. 原生 FFmpeg / ExoPlayer\n(解 MKV + 剥伪装切片头 + 4K 硬解)"]
  end

  subgraph NewWorld["地道影视 · AUV (Web + Tauri v2 桌面端) 的拆解映射"]
    B1["Rust 核心 Wasm (tvbox_core_bg.wasm)\n接管: 多层加密订阅脱壳 / Punycode / M3U8 广告净洗 / 万级直播解析"]
    B2["QuickJS 沙箱 Wasm (quickjs-emscripten.wasm)\n接管: 物理隔离安全执行第三方 drpy / JS 爬虫脚本"]
    B3["纯 TS 协议适配器 (src/engine/adapters/*)\n接管: 原生重写五大网盘扫码与直链协议 / 苹果 CMS / 22 路高速采集池"]
    B4["三态同构流式代理 (/api/proxy)\n接管: 还原 X-TVBox-* 请求头 / 捕获 302 Cookie / 剥离假 PNG 头 / 32x~96x 多线程加速"]
    B5["双核 4K 容灾播放器 (DualCorePlayer)\n接管: HLS.js 优选 H.264 + MKV 流式解封装 + WebCodecs GPU 硬解 + WebGL2 杜比色调映射"]
  end

  A1 -->|"二进制脱壳与大文本解析"| B1
  A1 -->|"动态 JS 源安全执行"| B2
  A1 -->|"替代 csp_* 站点协议"| B3
  A2 -->|"Cloudflare 边缘 / Tauri 本机 Rust"| B4
  A3 -->|"切片伪装头实时剥离"| B4
  A3 -->|"容器解复用与 GPU 硬解"| B5
```

---

## 四、深潜解析：项目里的 Wasm 具体干了哪三件苦力活？

在前端构建产物（`dist/assets/`）中，WebAssembly 模块各自承担着明确且不可替代的边界职责，既不越界也不冗余：

```mermaid
sequenceDiagram
  autonumber
  participant User as "用户浏览器 / 桌面窗口"
  participant CoreWasm as "Rust Wasm (tvbox_core_bg.wasm)"
  participant QjsWasm as "QuickJS Wasm 隔离沙箱"
  participant Engine as "TS 协议路由 + 同构代理 (/api/proxy)"
  participant Player as "双核播放器 (MSE + MKV WebCodecs)"

  User->>Engine: "1. 输入多态混淆订阅地址 (如中文域名 / 图片隐写源)"
  Engine->>CoreWasm: "coreNormalizeUrl() 转 Punycode + 传入原始响应字节流"
  CoreWasm-->>Engine: "剥离 PNG 尾部 **+Base64 -> 2423 Hex-AES 解密 -> Gzip 解压 -> 清洗非标 JSON"

  alt 站点为第三方 JS 爬虫源 (drpy / .js)
    Engine->>QjsWasm: "在独立线性内存沙箱中注入脚本并调用 home / search / detail"
    Note over QjsWasm: "无 DOM · 无 localStorage · 无裸网络权限\n彻底阻断恶意源窃取用户网盘 Cookie"
    QjsWasm-->>Engine: "仅吐出受控的纯 JSON 结果字符串"
  else 站点为网盘站 / 苹果 CMS / 采集源
    Engine->>Engine: "走 TS 原生协议适配器 + /api/proxy 注入伪装 Header 与并发预取"
  end

  Engine->>CoreWasm: "传入上游 M3U8 清单或万行直播源文本"
  CoreWasm-->>Player: "切除 #EXT-X-DISCONTINUITY 插播广告切片 / 秒级输出直播频道分组"
  Player->>Player: "常规流走 HLS/MSE；4K MKV 走流式 EBML 解封装 + WebCodecs GPU 硬解"
```

### 1. 第一块 Wasm：关住第三方 JS 脚本的「防盗小黑屋」（`quickjs-emscripten.wasm`）
- **解决什么痛点**：为了跨平台，社区除了 `.jar` 外还广泛使用 JavaScript 编写爬虫源（如 `drpy2`）。如果在网页里直接用浏览器的 `eval()` 或 `new Function()` 执行陌生订阅源下载的 JS 代码，一旦源作者夹带一行恶意脚本，就能直接读走你本地存储里的夸克、UC、百度网盘登录 Cookie（严重 XSS 漏洞）。
- **Wasm 怎么解决**：我们将 C 语言编写的轻量级 **QuickJS 引擎**编译为独立线性内存的 Wasm 虚拟机。第三方爬虫脚本被关在这个“无 `window`、无 `document`、无 `localStorage`”的真空黑盒里执行，算完后只能通过受控桥接吐出纯文本 JSON，既兼容了动态 JS 爬虫生态，又实现了零信任安全隔离。

### 2. 第二块 Wasm：跨端同构的高频二进制与大文本引擎（`tvbox_core_bg.wasm`）
由仓库内 `crates/tvbox-core` 纯 Rust 编写，网页端编译为约 `568 KB` 的 Wasm，桌面端 Tauri 则作为原生静态库直接链接（**一套代码双端零偏差复用**），专门干四件吃 CPU 的重活：
- **洋葱式订阅脱壳（`unwrap.rs`）**：许多订阅地址拉取下来表面是一张合法 PNG 图片，Rust 在字节流中快速扫描 `**` 锚点截取尾随 Base64、识别 `2423` 魔数完成 Hex 解码与 `AES-128-CBC` 解密、自动处理 `Gzip` 魔数解压，并剔除非标 JSON 中的 `//`、`/* */` 注释与尾随逗号。
- **中文 IDN 域名归一化（`url_norm.rs`）**：将含中文字符的订阅域名严格按 RFC 3492 转换为 `xn--` Punycode，并准确解析多跳重定向后的 `./` 相对资源路径。
- **M3U8 插播广告净洗（`m3u8.rs`）**：对上游 `.m3u8` 播放列表进行切片级扫描，利用 `#EXT-X-DISCONTINUITY` 时间轴跳变规律与路径相似度聚类，在送入播放器前精准剔除贴片广告。
- **万级直播源秒级解析（`live.rs`）**：几兆大小、上万条频道的 `#EXTM3U` 与传统 `#genre#` 直播源文本在 Rust 零拷贝切片中一次成型，彻底避免大字符串正则阻塞前端 UI 帧率。

### 3. 第三块底层二进制管线：突破浏览器 `<video>` 封装限制（MKV + WebCodecs + WebGL2）
- 针对浏览器 `<video>` 不识别网盘 4K `.mkv` 容器以及杜比视界（Dolby Vision）画面偏紫/偏绿的顽疾，前端播放层通过流式二进制 EBML/Matroska 解复用拆出底层 `hvc1 / avc1` 视频裸帧与内封字幕，直接送入浏览器 **`WebCodecs`（`VideoDecoder`）调用显卡硬件解码**，再经 **`WebGL2` 着色器实时完成杜比视界色调映射**；若当前设备浏览器硬件不支持该高规格 Profile，状态机还会在 `450ms` 内无感自动降级至同网盘「普画」云端 H.264 HLS 流无缝续播。

---

## 五、总结：Web 与桌面端各层分工速查表

| 传统原生环境里的难题 | 地道影视 · AUV 接管模块 | 所在代码路径 | 关键技术手段 |
| :--- | :--- | :--- | :--- |
| 加密 / 图片隐写 / 非标 JSON 订阅脱壳 | **Rust Wasm 核心** | `crates/tvbox-core/src/unwrap.rs` | 二进制锚点扫描 + `AES-128-CBC` + `Gzip` + 注释剥离 |
| 第三方动态 JS 爬虫脚本安全运行 | **QuickJS Wasm 沙箱** | `src/engine/adapters/drpySandbox.ts` | Wasm 线性内存物理隔离，杜绝 Cookie 窃取 |
| 常见 `csp_*` 网盘站与影视采集站协议 | **纯 TS 协议适配器** | `src/engine/adapters/*` | 五大网盘官方扫码与 `__puus` 自愈 + 22 路高速采集池 |
| 浏览器禁止跨域与禁止改 `Referer/UA/Cookie` | **三态同构流式代理** | `functions/api/proxy.ts`<br>`src-tauri/src/local_proxy.rs` | `X-TVBox-*` 协议头还原 + 多跳 `302 Set-Cookie` 捕获 + `cloudflare:sockets` 裸 IP 直连 |
| 网盘单连接限速 & 伪装 PNG 图片头 TS 切片 | **多线程流式加速引擎** | `server/proxyCore.ts`<br>`src-tauri/src/local_proxy.rs` | `64KiB` 秒探 + `32x` Range 分片滑窗 + `96x` HLS 预取 + `0x47` 同步字实时剥头 |
| 浏览器 `<video>` 无法播 MKV 与杜比偏色 | **双核 4K 容灾播放器** | `src/player/DualCorePlayer.tsx`<br>`src/player/mkvWebCodecsCore.ts` | `hls.js` H.264 优选 + 流式 EBML 解复用 + `WebCodecs` 硬解 + `WebGL2` 色调映射 |

---

## 六、开源致谢与协议规范溯源（Clean-Room 实现声明）

在源码与开源许可证边界上，有必要明确区分**「源代码实现」**与**「外部数据协议规范兼容」**：

1. **零源码复制（100% 独立净室实现）**
   原版 TVBox 生态核心客户端均基于 Java 开发并分别采用 `AGPL-3.0` 或 `GPL-3.0` 许可证；而 **地道影视 · AUV** 从底层的 `crates/tvbox-core`（Rust）、`src-tauri`（Rust Axum 并发流代理）到前端的 `src/`（TypeScript / React 18 / WebCodecs / WebGL2）与 `functions/`（Cloudflare Workers）**全部从零独立设计与编写，未复制、未编译、未链接任何一行原版 TVBox Java 源码或二进制库**。因此本项目代码库保持纯净的 **[MIT License](./LICENSE)** 授权。

2. **数据格式规范与交互理念致谢**
   本项目作为跨平台兼容空壳播放器，在外部配置文件格式互操作性与交互设计上致敬并参考了以下上游开源项目的公开规范：
   - **配置 Schema 与脱壳信封格式** — 源自初代官方开源仓库 **[CatVodTVOfficial/TVBoxOSC](https://github.com/CatVodTVOfficial/TVBoxOSC)**（原仓归档备份参见 **[o0HalfLife0o/TVBoxOSC](https://github.com/o0HalfLife0o/TVBoxOSC)**）及其社区演进分支 **[takagen99/Box](https://github.com/takagen99/Box)**、**[q215613905/TVBoxOS](https://github.com/q215613905/TVBoxOS)** 所确立的单仓/多仓 JSON 字段约定、`**` 尾随 Base64 图像隐写、`2423...2324` 十六进制 `AES-128-CBC` 信封及 `#genre#` 直播源格式（本项目于 `crates/tvbox-core` 中以纯 Rust 独立重现）。
   - **单源隔离交互与多 UA 订阅策略** — 参考了 **[FongMi/TV](https://github.com/FongMi/TV)** 的「首页海报 → 双栏聚合搜索 → 单源独立详情」防串源交互模型与多 `okhttp` User-Agent 订阅探测机制（本项目于 `src/engine/` 与 `src/components/` 中独立实现）。
   - **跨平台 JS Spider 接口契约** — 兼容 **[catvod/CatVodOpen](https://github.com/catvod/CatVodOpen)** 的 QuickJS 爬虫生命周期方法签名（本项目于 `src/engine/adapters/drpySandbox.ts` 中通过 `quickjs-emscripten` Wasm 线性内存沙箱独立实现）。

