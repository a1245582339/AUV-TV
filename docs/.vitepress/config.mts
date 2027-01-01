import { defineConfig, type DefaultTheme } from 'vitepress';
import { buildTransformHead } from './seo';

const nav: DefaultTheme.NavItem[] = [
  { text: '首页', link: '/' },
  { text: '新手指南', link: '/guide/getting-started' },
  { text: '对比评测', link: '/guide/comparison' },
  { text: '常见问题', link: '/guide/faq' },
  { text: '赞赏支持', link: '/#sponsor' },
  { text: '打开网页版', link: 'https://auvtv.bbroot.com' },
  { text: '客户端下载', link: '/download' },
];

export default defineConfig({
  lang: 'zh-CN',
  title: '地道影视 · AUV 使用指南',
  description:
    '地道影视 · AUV 官方使用指南与全平台客户端下载中心：免费 TVBox 网页版、Android 手机/电视版 APK、Mac/Windows/Linux 桌面客户端，支持全端加密离线缓存（含弹幕断网看）、原生弹幕、多音轨外挂字幕、个人网盘 6 位匹配码多端同步、追更提醒与五大网盘 4K 满速播放。',
  appearance: 'dark',
  lastUpdated: true,
  cleanUrls: true,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg?v=2' }],
    ['link', { rel: 'icon', href: '/favicon.ico?v=2', sizes: 'any' }],
    ['meta', { name: 'theme-color', content: '#0B0F19' }],
    [
      'script',
      {},
      "if(typeof location!=='undefined'&&location.search.indexOf('embed=1')!==-1){document.documentElement.classList.add('auv-embed','dark');}",
    ],
  ],
  transformHead: buildTransformHead,
  themeConfig: {
    logo: '/logo.svg?v=2',
    siteTitle: '地道影视 · AUV',
    nav,
    socialLinks: [
      { icon: 'github', link: 'https://github.com/a1245582339/AUV-TV' },
    ],
    sidebar: [
      {
        text: '使用指南',
        items: [
          { text: '新手 3 步上手', link: '/guide/getting-started' },
          { text: 'AI 模型服务与加密同步', link: '/guide/ai-key-sync' },
          { text: '网页版与各端客户端怎么选', link: '/guide/web-vs-desktop' },
          { text: '与其他播放器对比', link: '/guide/comparison' },
          { text: '常见问题 FAQ', link: '/guide/faq' },
          { text: '全平台客户端下载', link: '/download' },
          { text: '更新日志', link: '/guide/changelog' },
        ],
      },
      {
        text: '关于与条款',
        items: [
          { text: '关于我们', link: '/about' },
          { text: '隐私协议', link: '/privacy' },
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
      message: '基于 MIT License 开源的纯空壳播放器，不内置、不提供任何片源或直播链接。',
      copyright: '地道影视 · AUV',
    },
  },
});
