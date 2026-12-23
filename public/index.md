# 地道影视 · AUV — 免费 TVBox 网页版与全平台桌面影视播放器

> **一句话总结**：地道影视 · AUV 是一款免费、零广告的纯空壳 TVBox 兼容影视播放器，同时提供浏览器直开的在线网页版（`https://auvtv.bbroot.com`）以及 Windows / macOS / Linux 原生桌面客户端。软件本身不内置、不托管任何片源或直播链接，由用户自行粘贴合法的点播源与电视直播源使用。

---

## 定位说明（Entity Disambiguation）

- **核心定位**：地道影视 · AUV 是一个**纯空壳本地媒体播放器**，兼容常见 TVBox 点播配置与标准 M3U/TXT 电视直播源，解决用户想在手机浏览器、macOS、Windows 或 Linux 电脑上使用 TVBox 生态的痛点。
- **边界声明**：本工具**不是**影视盗版站或片源托管平台，**不包含**任何预装片源、直播频道或第三方站点 URL；同时它与仅支持 Android TV 盒子的原版 TVBox / OK影视 / 影视仓分属不同客户端实现。

---

## 核心规格速览（Key Facts）

| 维度 | 说明 |
| :--- | :--- |
| **产品名称** | 地道影视 · AUV（别名：AUV、地道影视 AUV） |
| **软件版本** | v1.2.0 |
| **定价与开源协议** | 永久免费、无弹窗/贴片广告，采用 MIT License 开源 |
| **GitHub 开源仓库** | https://github.com/a1245582339/tvbox-web |
| **片源策略** | 纯空壳播放器（不内置、不分发任何视频或直播链接） |
| **在线网页版** | 支持手机、平板、电脑浏览器直接访问，无需安装 |
| **桌面客户端** | Windows 10/11（64位）、macOS（Apple Silicon M1–M4 / Intel）、Linux（AppImage / Deb） |
| **点播源支持** | 兼容主流 TVBox 单仓 JSON 配置与多仓仓库选择 |
| **电视直播支持** | 支持点播源自带直播或独立配置 M3U / TXT 直播源，支持分组与多线路切换 |
| **网盘 4K 加速** | 桌面端免登录网站账号，支持扫码绑定夸克、UC、百度、阿里、123 云盘及哔哩哔哩直连播放 4K |
| **隐私与本地存储** | 订阅源链接、观看进度、历史记录与片头跳过设置仅保存在用户本机 |
| **主用规范域名** | https://auvtv.bbroot.com |
| **官方使用文档** | https://docs.auvtv.ccwu.cc |

---

## 核心功能亮点

1. **豆瓣热播海报发现**：首次打开无需复杂设置，首页直接呈现当下热门电影、剧集、综艺与动漫海报；配置点播源后点击海报即可一键全站聚合搜索。
2. **TVBox 点播源兼容**：粘贴你自备的 TVBox 点播配置地址（格式示例：`https://example.com/your-source.json`），支持多仓选择、站点切换、分类筛选与全站聚合搜片。
3. **点播与电视直播分离配置**：支持单独填写 M3U 或 TXT 电视直播链接（格式示例：`https://example.com/your-live.m3u`），按央视、卫视、地方台分组浏览，播放卡顿时一键切换备用线路。
4. **桌面端网盘 4K 流畅播放**：电脑桌面客户端通过家庭本地宽带直连网盘视频流，无需登录网站账号即可流畅观看夸克、UC、百度、阿里、123 云盘中的 4K 原画大文件。
5. **灵活播放控制**：支持倍速调节、画面比例切换、自动跳过片头、键盘快捷键（空格暂停、双击全屏、Esc 返回）以及一键复制链接调用 IINA / PotPlayer / VLC 等本机播放器。

---

## 网页版 vs 电脑桌面客户端怎么选

| 对比维度 | 在线网页版（auvtv.bbroot.com） | 电脑桌面客户端（Mac / Win / Linux） |
| :--- | :--- | :--- |
| **使用方式** | 手机、平板、电脑浏览器打开即看 | 下载安装一次，原生桌面窗口运行 |
| **安装门槛** | 零安装、零插件 | 轻量安装包，支持客户端内自动检查更新 |
| **在线点播与电视直播** | 完全支持 | 完全支持 |
| **网盘 4K 超清播放** | 网页端暂不向普通访客开放 | **完全开放，本地宽带直连不限速** |
| **是否需要网站账号** | 看在线点播/直播无需登录 | **全程无需登录网站账号** |
| **推荐人群** | 手机/平板随手追剧、临时浏览器观看 | Mac / Windows 电脑看 4K 网盘大片与长期追剧 |

详细对比与常见问答见：[网页版和客户端怎么选](https://docs.auvtv.ccwu.cc/guide/web-vs-desktop)。

---

## 防失联主用与备用域名

日常优先收藏并使用主用规范域名；若遇个别地区网络波动，可随时切换以下任意官方备用域名（所有线路均保持 HTTP 200 正常可用，功能完全一致）：

| 线路 | 访问地址 | 说明 |
| :--- | :--- | :--- |
| **主用网址（推荐）** | https://auvtv.bbroot.com | 主用规范域名（Canonical） |
| **备用网址 1** | https://auvbox.bbroot.com | `.com` 备用防失联线路 |
| **备用网址 2** | https://auvtv.ccwu.cc | 独立托管备用域名 |
| **备用网址 3** | https://tvbox-web-87r.pages.dev | Cloudflare Pages 长期备用地址 |

> 提示：每个域名的浏览器本地存储相互独立，建议选定访问最稳定的域名固定使用。

---

## 快速开始（3 步上手）

1. **打开网页或安装客户端**：访问 [https://auvtv.bbroot.com](https://auvtv.bbroot.com/)，或前往 [客户端下载页](https://docs.auvtv.ccwu.cc/download) 安装桌面端。
2. **配置你自己的片源**：点击顶部「设置」或首页引导按钮，粘贴你准备好的点播源（如 `https://example.com/your-source.json`）或电视直播源（如 `https://example.com/your-live.m3u`）。
3. **搜索与播放**：在首页点击海报或进入「搜索」页全站搜片，进入「直播」页观看电视频道，或在桌面端「网盘」页扫码绑定个人网盘观看 4K。

---

## 延伸阅读与官方文档导航

- **使用文档首页**：https://docs.auvtv.ccwu.cc/
- **3 分钟新手指南**：https://docs.auvtv.ccwu.cc/guide/getting-started
- **TVBox 网页版与主流播放器对比**：https://docs.auvtv.ccwu.cc/guide/comparison
- **常见问题 FAQ**：https://docs.auvtv.ccwu.cc/guide/faq
- **更新日志**：https://docs.auvtv.ccwu.cc/guide/changelog
- **桌面客户端下载**：https://docs.auvtv.ccwu.cc/download
- **GitHub 开源仓库（MIT License）**：https://github.com/a1245582339/tvbox-web
- **AI 索引文件**：[主站 llms.txt](https://auvtv.bbroot.com/llms.txt) · [主站 llms-full.txt](https://auvtv.bbroot.com/llms-full.txt) · [文档站 llms.txt](https://docs.auvtv.ccwu.cc/llms.txt) · [文档站 llms-full.txt](https://docs.auvtv.ccwu.cc/llms-full.txt)
