---
layout: home

hero:
  name: 地道影视 · AUV
  text: 双端同构空壳影视播放器
  tagline: 一套代码同时运行于 Cloudflare Pages 网页版与 Tauri v2 桌面端，内置 Rust 核心解析引擎、双核 4K 播放器与本机高速流式代理。
  actions:
    - theme: brand
      text: 快速开始
      link: /guide/getting-started
    - theme: alt
      text: 下载桌面客户端 App
      link: /download
    - theme: alt
      text: 打开在线网页版
      link: https://tvbox-web-87r.pages.dev

features:
  - icon: 📦
    title: 纯空壳实时挂载
    details: 不内置任何第三方片源或订阅地址。输入你自己维护的标准 TVBox JSON 订阅链接后，全部在本地浏览器或客户端内存实时脱壳挂载。
  - icon: 💻
    title: 桌面客户端本机代理 · 无限满速
    details: Tauri v2 客户端在用户本机直接运行 Rust 并发加速代理（127.0.0.1），无需账号登录、不经过 Cloudflare，无限制畅享夸克 / UC / 百度 / 阿里 / 123 云盘 4K 原画。
  - icon: 🛡️
    title: 网页端管理员权限管控
    details: 网页版集成 Better Auth + Cloudflare D1 认证体系，常规在线点播与直播对公众开放，网页端网盘功能仅对管理员与指定授权账号开放，杜绝云端额度滥用。
  - icon: 🎬
    title: 双核自适应 4K 播放器
    details: 支持 HLS / MSE / MPEG-TS、广告片段自动净洗、流指纹去重真切线，以及面向 4K MKV 的 WebCodecs 硬件解码、杜比视界色彩映射与外部播放器唤起。
---

## 推荐选择方式

| 使用场景 | 推荐端 | 说明 |
| :--- | :--- | :--- |
| 日常看在线点播、电视直播、免安装即开即用 | **在线网页版** | 打开浏览器填入你的订阅配置即可观看，数据保存在本地浏览器 |
| 看网盘 4K 原盘 / 蓝光大文件 / 个人云盘直连 | **桌面客户端 App** | 运行本机 Rust 并发代理，**无需登录网页账号**，不限流量、跑满本地带宽 |
| 管理员 / 团队指定成员在网页端使用网盘 | **网页版 + 授权账号登录** | 管理员在「设置 → 管理员后台」创建指定账号后即可在网页端解锁 |

> [!NOTE]
> 本文档仅介绍播放器的操作方式、客户端安装与自部署流程，不提供、不收录、不展示任何第三方影视接口或订阅源地址。
