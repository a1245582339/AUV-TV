import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HeadConfig, PageData, TransformContext } from 'vitepress';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DOCS_ORIGIN = 'https://docs.auvtv.ccwu.cc';
export const APP_ORIGIN = 'https://auvtv.bbroot.com';
export const SITE_NAME = '地道影视 · AUV 使用指南';
export const BRAND_NAME = '地道影视 · AUV';
export const DEFAULT_DESCRIPTION =
  '地道影视 · AUV 官方使用指南与客户端下载中心：打开即看的免费 TVBox 网页版与 Mac/Windows/Linux 桌面客户端，支持点播源、电视直播与网盘 4K 播放。';
export const OG_IMAGE_URL = `${DOCS_ORIGIN}/og-card.png`;
export const OG_IMAGE_ALT = '地道影视 · AUV 使用指南与全平台 TVBox 客户端下载中心';

export const PAGE_KEYWORDS: Record<string, string> = {
  '/': 'TVBox,TVBox网页版,TVBox电脑版,地道影视,AUV影视,OK影视替代,电视直播,网盘4K播放,Mac TVBox,Windows TVBox,使用指南',
  '/guide/getting-started':
    'TVBox网页版怎么用,TVBox点播源配置,电视直播源M3U,地道影视新手教程,TVBox手机观看,TVBox电脑观看,AUV上手指南',
  '/guide/web-vs-desktop':
    'TVBox网页版和客户端区别,TVBox电脑版,TVBox Mac,TVBox Windows,夸克网盘4K播放,百度网盘4K播放,阿里云盘4K播放,地道影视客户端',
  '/download':
    'TVBox电脑版下载,TVBox Mac下载,TVBox Apple Silicon M1 M2 M3 M4,TVBox Windows下载,TVBox Linux下载,地道影视客户端,Mac安装指南',
  '/guide/comparison':
    'TVBox网页版对比,TVBox vs OK影视,TVBox vs 影视仓,OK影视电脑版替代,影视仓网页版替代,免费影视播放器评测,地道影视AUV评测',
  '/guide/faq':
    'TVBox常见问题,地道影视FAQ,Mac首次打开安全提示,Windows已保护你的电脑,TVBox旧源失效,点播直播分开配置,夸克网盘4K,地道影视备用域名',
  '/guide/changelog':
    '地道影视更新日志,AUV版本记录,TVBox网页版更新,桌面客户端自动更新,黑金界面,电视直播优化',
};

const PRODUCT_INTENT_PATHS = new Set<string>([
  '/',
  '/download',
  '/guide/web-vs-desktop',
  '/guide/comparison',
]);

const BREADCRUMB_LABELS: Record<string, string> = {
  '/guide/getting-started': '新手 3 步上手',
  '/guide/web-vs-desktop': '网页版和客户端怎么选',
  '/guide/comparison': '与其他播放器对比',
  '/guide/faq': '常见问题 FAQ',
  '/guide/changelog': '更新日志',
  '/download': '下载与安装桌面客户端',
};

export interface FaqEntry {
  question: string;
  answer: string;
}

function readSoftwareVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '../../package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : '1.1.1';
  } catch {
    return '1.1.1';
  }
}

export function normalizeCleanPath(relativePath: string): string {
  const cleaned = relativePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.md$/i, '')
    .replace(/\.html$/i, '')
    .replace(/(^|\/)index$/i, '')
    .replace(/\/+$/, '');
  return cleaned ? `/${cleaned}` : '/';
}

export function stripMarkdownToPlainText(markdown: string): string {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => ` ${code.trim()} `)
    .replace(/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/gim, ' ')
    .replace(/^>\s?/gm, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractFaqEntries(faqFilePath?: string): FaqEntry[] {
  const targetPath = faqFilePath ?? path.resolve(__dirname, '../guide/faq.md');
  if (!fs.existsSync(targetPath)) return [];

  const raw = fs.readFileSync(targetPath, 'utf8');
  const withoutFrontmatter = raw.replace(/^---[\s\S]*?---\s*/, '');
  const headingRegex = /^##\s+(.+)$/gm;
  const matches: Array<{ question: string; startIndex: number; bodyStart: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(withoutFrontmatter)) !== null) {
    matches.push({
      question: stripMarkdownToPlainText(match[1]),
      startIndex: match.index,
      bodyStart: match.index + match[0].length,
    });
  }

  const entries: FaqEntry[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].startIndex : withoutFrontmatter.length;
    const rawBody = withoutFrontmatter.slice(current.bodyStart, nextStart);
    const answer = stripMarkdownToPlainText(rawBody);
    if (current.question && answer) {
      entries.push({ question: current.question, answer });
    }
  }
  return entries;
}

function buildBreadcrumbList(cleanPath: string, fallbackTitle: string): Record<string, unknown> | null {
  if (cleanPath === '/') return null;

  const currentLabel = BREADCRUMB_LABELS[cleanPath] || fallbackTitle;
  const currentUrl = `${DOCS_ORIGIN}${cleanPath}`;
  const items: Array<Record<string, unknown>> = [
    {
      '@type': 'ListItem',
      position: 1,
      name: '首页',
      item: `${DOCS_ORIGIN}/`,
    },
  ];

  if (cleanPath.startsWith('/guide/') && cleanPath !== '/guide/getting-started') {
    items.push({
      '@type': 'ListItem',
      position: 2,
      name: '使用指南',
      item: `${DOCS_ORIGIN}/guide/getting-started`,
    });
    items.push({
      '@type': 'ListItem',
      position: 3,
      name: currentLabel,
      item: currentUrl,
    });
  } else {
    items.push({
      '@type': 'ListItem',
      position: 2,
      name: currentLabel,
      item: currentUrl,
    });
  }

  return {
    '@type': 'BreadcrumbList',
    '@id': `${currentUrl}#breadcrumb`,
    itemListElement: items,
  };
}

function buildJsonLdGraph(
  cleanPath: string,
  canonicalUrl: string,
  title: string,
  description: string,
): Record<string, unknown> {
  const softwareVersion = readSoftwareVersion();
  const graph: Array<Record<string, unknown>> = [
    {
      '@type': 'Organization',
      '@id': `${APP_ORIGIN}/#organization`,
      name: BRAND_NAME,
      alternateName: ['AUV', '地道影视 AUV', '地道影视'],
      url: APP_ORIGIN,
      logo: {
        '@type': 'ImageObject',
        url: `${DOCS_ORIGIN}/icon-512.png`,
        width: 512,
        height: 512,
      },
      sameAs: [
        DOCS_ORIGIN,
        'https://github.com/a1245582339/tvbox-web',
        'https://ko-fi.com/zhipeng0216',
      ],
    },
    {
      '@type': 'WebSite',
      '@id': `${DOCS_ORIGIN}/#website`,
      name: SITE_NAME,
      alternateName: ['AUV 使用指南', 'TVBox 网页版使用指南'],
      url: `${DOCS_ORIGIN}/`,
      inLanguage: 'zh-CN',
      description: DEFAULT_DESCRIPTION,
      publisher: { '@id': `${APP_ORIGIN}/#organization` },
    },
    {
      '@type': 'WebPage',
      '@id': `${canonicalUrl}#webpage`,
      url: canonicalUrl,
      name: title,
      description,
      inLanguage: 'zh-CN',
      isPartOf: { '@id': `${DOCS_ORIGIN}/#website` },
      about: { '@id': `${APP_ORIGIN}/#organization` },
    },
  ];

  if (PRODUCT_INTENT_PATHS.has(cleanPath)) {
    graph.push({
      '@type': 'SoftwareApplication',
      '@id': `${APP_ORIGIN}/#software`,
      name: BRAND_NAME,
      alternateName: ['AUV 影视播放器', 'TVBox 网页版', 'TVBox 电脑版'],
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'macOS, Windows, Linux, Web',
      softwareVersion,
      inLanguage: 'zh-CN',
      url: APP_ORIGIN,
      codeRepository: 'https://github.com/a1245582339/tvbox-web',
      license: 'https://github.com/a1245582339/tvbox-web/blob/main/LICENSE',
      downloadUrl: `${DOCS_ORIGIN}/download`,
      releaseNotes: `${DOCS_ORIGIN}/guide/changelog`,
      image: OG_IMAGE_URL,
      screenshot: OG_IMAGE_URL,
      description:
        '地道影视 · AUV 是一款兼容 TVBox 点播源与 M3U/TXT 电视直播源的免费跨平台纯空壳播放器，提供免安装在线网页版与 Mac/Windows/Linux 桌面客户端，不内置、不托管任何片源，支持桌面端绑定夸克/UC/百度/阿里/123 网盘流畅播放 4K 超清影片。',
      featureList: [
        '打开浏览器即可使用的免费 TVBox 网页版，支持手机、平板与电脑',
        '提供 Windows 10/11、macOS（Apple Silicon M1–M4 与 Intel）及 Linux 桌面客户端',
        '点播源与 M3U/TXT 电视直播源分离配置，支持单仓与多仓切换',
        '桌面客户端免登录网站账号，支持夸克、UC、百度、阿里、123 云盘 4K 流畅播放',
        '纯空壳实时订阅播放器，不内置片源、无广告弹窗，配置保存在用户本地设备',
      ],
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'CNY',
      },
      publisher: { '@id': `${APP_ORIGIN}/#organization` },
    });
  }

  const breadcrumb = buildBreadcrumbList(cleanPath, title);
  if (breadcrumb) {
    graph.push(breadcrumb);
  }

  if (cleanPath === '/guide/faq') {
    const faqEntries = extractFaqEntries();
    if (faqEntries.length > 0) {
      graph.push({
        '@type': 'FAQPage',
        '@id': `${canonicalUrl}#faq`,
        url: canonicalUrl,
        inLanguage: 'zh-CN',
        mainEntity: faqEntries.map((entry) => ({
          '@type': 'Question',
          name: entry.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: entry.answer,
          },
        })),
      });
    }
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

function isTransformContext(input: TransformContext | PageData): input is TransformContext {
  return 'pageData' in input && typeof input.pageData === 'object' && input.pageData !== null;
}

export function buildTransformHead(input: TransformContext | PageData): HeadConfig[] {
  const pageData = isTransformContext(input) ? input.pageData : input;
  const cleanPath = normalizeCleanPath(pageData.relativePath || '');
  const isNotFound =
    Boolean(pageData.isNotFound) ||
    pageData.relativePath === '404.md' ||
    cleanPath === '/404';

  if (isNotFound) {
    return [
      ['meta', { name: 'robots', content: 'noindex, nofollow' }],
      ['link', { rel: 'manifest', href: '/site.webmanifest' }],
      ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' }],
    ];
  }

  const canonicalUrl = cleanPath === '/' ? `${DOCS_ORIGIN}/` : `${DOCS_ORIGIN}${cleanPath}`;
  const resolvedTitle =
    (isTransformContext(input) && input.title ? input.title : '') ||
    pageData.frontmatter?.title ||
    pageData.title ||
    SITE_NAME;
  const resolvedDescription =
    (isTransformContext(input) && input.description ? input.description : '') ||
    pageData.frontmatter?.description ||
    pageData.description ||
    DEFAULT_DESCRIPTION;
  const keywords = PAGE_KEYWORDS[cleanPath] || PAGE_KEYWORDS['/'];
  const ogType = cleanPath === '/' ? 'website' : 'article';
  const jsonLd = JSON.stringify(
    buildJsonLdGraph(cleanPath, canonicalUrl, resolvedTitle, resolvedDescription),
  ).replace(/</g, '\\u003c');

  return [
    ['link', { rel: 'canonical', href: canonicalUrl }],
    [
      'meta',
      {
        name: 'robots',
        content: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      },
    ],
    ['meta', { name: 'applicable-device', content: 'pc,mobile' }],
    ['meta', { name: 'keywords', content: keywords }],
    ['meta', { name: 'author', content: BRAND_NAME }],
    ['link', { rel: 'manifest', href: '/site.webmanifest' }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' }],
    [
      'link',
      {
        rel: 'alternate',
        type: 'text/markdown',
        href: `${DOCS_ORIGIN}/llms.txt`,
        title: 'LLMs.txt',
      },
    ],
    ['meta', { property: 'og:site_name', content: SITE_NAME }],
    ['meta', { property: 'og:type', content: ogType }],
    ['meta', { property: 'og:locale', content: 'zh_CN' }],
    ['meta', { property: 'og:url', content: canonicalUrl }],
    ['meta', { property: 'og:title', content: resolvedTitle }],
    ['meta', { property: 'og:description', content: resolvedDescription }],
    ['meta', { property: 'og:image', content: OG_IMAGE_URL }],
    ['meta', { property: 'og:image:type', content: 'image/png' }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: OG_IMAGE_ALT }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:title', content: resolvedTitle }],
    ['meta', { name: 'twitter:description', content: resolvedDescription }],
    ['meta', { name: 'twitter:image', content: OG_IMAGE_URL }],
    ['meta', { name: 'twitter:image:alt', content: OG_IMAGE_ALT }],
    ['script', { type: 'application/ld+json' }, jsonLd],
  ];
}
