import { defineConfig, type DefaultTheme } from 'vitepress';
import { BUY_ME_A_COFFEE_URL } from './support';

const supportUrl = BUY_ME_A_COFFEE_URL.trim();

const nav: DefaultTheme.NavItem[] = [
  { text: '首页', link: '/' },
  { text: '新手指南', link: '/guide/getting-started' },
  { text: '网页版与客户端', link: '/guide/web-vs-desktop' },
  { text: '下载客户端', link: '/download' },
  ...(supportUrl ? [{ text: '请喝杯咖啡', link: supportUrl }] : []),
  { text: '打开网页版', link: 'https://auvtv.bbroot.com' },
];

export default defineConfig({
  lang: 'zh-CN',
  title: '地道影视 · AUV 使用指南',
  description: '地道影视 · AUV 新手使用指南：打开即看、添加片源与直播、备用网址与桌面客户端下载。',
  appearance: 'dark',
  lastUpdated: true,
  cleanUrls: true,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
    ['link', { rel: 'icon', href: '/favicon.ico', sizes: 'any' }],
    ['meta', { name: 'theme-color', content: '#070709' }],
  ],
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: '地道影视 · AUV',
    nav,
    sidebar: [
      {
        text: '使用指南',
        items: [
          { text: '新手 3 步上手', link: '/guide/getting-started' },
          { text: '网页版和客户端怎么选', link: '/guide/web-vs-desktop' },
          { text: '下载与安装桌面客户端', link: '/download' },
        ],
      },
    ],
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索指南', buttonAriaLabel: '搜索指南' },
          modal: {
            noResultsText: '没有找到相关内容',
            resetButtonTitle: '清空搜索',
            footer: { selectText: '打开', navigateText: '切换' },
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
      text: '更新于',
    },
    footer: {
      message: '仅提供干净的播放器工具，不内置、不提供任何片源或直播链接。',
      copyright: '地道影视 · AUV',
    },
  },
});
