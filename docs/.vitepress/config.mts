import { defineConfig } from 'vitepress';

export default defineConfig({
  lang: 'zh-CN',
  title: '地道影视 · AUV 文档中心',
  description: '地道影视 (AUV) — Web (Cloudflare Pages) + Tauri v2 桌面端双端同构空壳影视播放器使用与部署指南',
  appearance: 'dark',
  lastUpdated: true,
  cleanUrls: true,
  themeConfig: {
    siteTitle: '地道影视 · AUV',
    nav: [
      { text: '首页', link: '/' },
      { text: '使用指南', link: '/guide/getting-started' },
      { text: '下载客户端', link: '/download' },
      { text: '部署与管理', link: '/deploy' },
      { text: '架构说明', link: '/architecture' },
      { text: '打开网页版', link: 'https://tvbox-web-87r.pages.dev' },
    ],
    sidebar: [
      {
        text: '上手指南',
        items: [
          { text: '快速开始与使用方式', link: '/guide/getting-started' },
          { text: '网页版与桌面客户端区别', link: '/guide/web-vs-desktop' },
          { text: '桌面客户端下载与安装', link: '/download' },
        ],
      },
      {
        text: '运维与进阶',
        items: [
          { text: 'Cloudflare 部署与管理员后台', link: '/deploy' },
          { text: '双端同构技术架构', link: '/architecture' },
        ],
      },
    ],
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: {
            noResultsText: '未找到相关内容',
            resetButtonTitle: '清除查询条件',
            footer: { selectText: '选择', navigateText: '切换' },
          },
        },
      },
    },
    outline: {
      label: '本页目录',
      level: [2, 3],
    },
    docFooter: {
      prev: '上一页',
      next: '下一页',
    },
    lastUpdated: {
      text: '最后更新于',
    },
    footer: {
      message: '纯空壳实时订阅播放器，不内置、不托管、不分发任何第三方片源地址。',
      copyright: '地道影视 · AUV (Web + Desktop)',
    },
  },
});
