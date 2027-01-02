#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');
const DIST_DIR = path.join(DOCS_DIR, '.vitepress', 'dist');

const DOCS_ORIGIN = 'https://docs.auvtv.ccwu.cc';
const APP_ORIGIN = 'https://auvtv.bbroot.com';
const OG_IMAGE_URL = `${DOCS_ORIGIN}/og-card.png`;
const OG_IMAGE_TITLE = '地道影视 · AUV 使用指南与全平台 TVBox 客户端下载中心';

const DOC_ROUTES = [
  {
    route: '/',
    src: 'docs/index.md',
    distMd: 'index.md',
    title: '地道影视 · AUV 使用指南（首页）',
    summary:
      '全平台产品总览、加密离线缓存、弹幕音轨字幕、个人网盘多端同步、全端设备选型、主用与备用网址及文档导航。',
    priority: '1.0',
    changefreq: 'weekly',
    includeOgImage: true,
  },
  {
    route: '/guide/getting-started',
    src: 'docs/guide/getting-started.md',
    distMd: 'guide/getting-started.md',
    title: '全平台新手 3 步上手教程',
    summary:
      '3 分钟学会导入点播源与直播源、分类与联想搜索、弹幕/多音轨/外挂字幕、全端加密离线缓存、设置页连接五大网盘看 4K 及 6 位匹配码多端同步。',
    priority: '0.9',
    changefreq: 'weekly',
    includeOgImage: false,
  },
  {
    route: '/guide/ai-key-sync',
    src: 'docs/guide/ai-key-sync.md',
    distMd: 'guide/ai-key-sync.md',
    title: 'AI 模型服务配置与多端非对称加密同步原理',
    summary:
      '支持配置 OpenAI 兼容 AI 模型服务商与 API Key，基于每设备独立 NIST P-256 公私钥、零明文 6 位匹配码与双向 ECDSA 签名信任链实现跨端安全同步。',
    priority: '0.8',
    changefreq: 'monthly',
    includeOgImage: false,
  },
  {
    route: '/download',
    src: 'docs/download.md',
    distMd: 'download.md',
    title: '全平台客户端下载（Android 手机/电视 · Mac · Windows · Linux）',
    summary:
      '按设备卡片一键前往夸克网盘（免提取码）下载 Android 手机 APK、Android TV 64/32 位 APK、Mac（M1–M4 / Intel）、Windows 与 Linux 客户端，附各品牌安卓放行步骤。',
    priority: '0.9',
    changefreq: 'weekly',
    includeOgImage: false,
  },
  {
    route: '/guide/web-vs-desktop',
    src: 'docs/guide/web-vs-desktop.md',
    distMd: 'guide/web-vs-desktop.md',
    title: '网页版与各端客户端怎么选',
    summary:
      '一表对比在线网页版、Mac/Windows/Linux 桌面端、Android 手机/平板与 Android 电视/盒子版在离线缓存、弹幕字幕、网盘 4K 与多端同步上的差异。',
    priority: '0.8',
    changefreq: 'monthly',
    includeOgImage: false,
  },
  {
    route: '/guide/comparison',
    src: 'docs/guide/comparison.md',
    distMd: 'guide/comparison.md',
    title: '与主流播放器对比评测',
    summary:
      '客观对比地道影视 · AUV、原版 TVBox、OK影视、影视仓与普通网页影视站，附不同场景的选型建议。',
    priority: '0.8',
    changefreq: 'monthly',
    includeOgImage: false,
  },
  {
    route: '/guide/faq',
    src: 'docs/guide/faq.md',
    distMd: 'guide/faq.md',
    title: '常见问题解答（FAQ）',
    summary:
      '21 个高频问题解答：加密离线缓存、弹幕防错集、多音轨外挂字幕、HDR 开关、网盘自动清缓存、个人网盘多端同步、安卓各品牌放行、老盒子选包与备用域名切换。',
    priority: '0.9',
    changefreq: 'weekly',
    includeOgImage: false,
  },
  {
    route: '/guide/changelog',
    src: 'docs/guide/changelog.md',
    distMd: 'guide/changelog.md',
    title: '更新日志',
    summary:
      '地道影视 · AUV 按端独立发版与持续迭代记录，含多线路与 403/伪装 HLS 修复、全端加密离线缓存、网盘起播提速与清盘、HDR 重构、多音轨外挂字幕及原生弹幕。',
    priority: '0.7',
    changefreq: 'weekly',
    includeOgImage: false,
  },
  {
    route: '/about',
    src: 'docs/about.md',
    distMd: 'about.md',
    title: '关于我们',
    summary:
      '地道影视 · AUV 开源全平台纯空壳影视播放器介绍、产品理念、全平台覆盖、核心技术架构、官方入口与免责声明。',
    priority: '0.7',
    changefreq: 'monthly',
    includeOgImage: false,
  },
  {
    route: '/privacy',
    src: 'docs/privacy.md',
    distMd: 'privacy.md',
    title: '隐私协议',
    summary:
      '地道影视 · AUV 隐私政策：纯本地优先存储、零第三方同步服务器（个人网盘同步）、AES-256-CTR 私有加密离线缓存、敏感字段脱敏与用户数据控制权。',
    priority: '0.6',
    changefreq: 'monthly',
    includeOgImage: false,
  },
];

function readVersionsSnapshot() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'versions.json'), 'utf8'));
  } catch {
    return null;
  }
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '1.5.31';
  } catch {
    return '1.5.31';
  }
}

function getTodayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function getGitLastMod(relativeFilePath) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', relativeFilePath], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(out)) {
      return out;
    }
  } catch {
    // fallback below
  }
  return getTodayIsoDate();
}

function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { frontmatter: '', body: raw };
  }
  return {
    frontmatter: match[1],
    body: raw.slice(match[0].length),
  };
}

function extractHomeHeaderFromFrontmatter(frontmatter) {
  const lines = frontmatter.split(/\r?\n/);
  let heroName = '';
  let heroText = '';
  let heroTagline = '';
  const features = [];

  let section = '';
  let currentFeature = null;

  for (const line of lines) {
    if (/^hero:\s*$/.test(line)) {
      section = 'hero';
      continue;
    }
    if (/^features:\s*$/.test(line)) {
      section = 'features';
      continue;
    }
    if (/^[a-zA-Z0-9_-]+:/.test(line)) {
      section = '';
      continue;
    }

    if (section === 'hero') {
      const m = line.match(/^\s{2}(name|text|tagline):\s*(.+)$/);
      if (m) {
        const val = m[2].trim().replace(/^['"]|['"]$/g, '');
        if (m[1] === 'name') heroName = val;
        if (m[1] === 'text') heroText = val;
        if (m[1] === 'tagline') heroTagline = val;
      }
    } else if (section === 'features') {
      const itemStart = line.match(/^\s*-\s+(icon|title|details):\s*(.+)$/);
      if (itemStart) {
        if (currentFeature) features.push(currentFeature);
        currentFeature = {};
        currentFeature[itemStart[1]] = itemStart[2].trim().replace(/^['"]|['"]$/g, '');
        continue;
      }
      const field = line.match(/^\s{4}(icon|title|details):\s*(.+)$/);
      if (field && currentFeature) {
        currentFeature[field[1]] = field[2].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  }
  if (currentFeature) features.push(currentFeature);

  const chunks = [];
  if (heroName || heroText) {
    chunks.push(`# ${heroName}${heroText ? ` — ${heroText}` : ''}`);
  }
  if (heroTagline) {
    chunks.push('', `> ${heroTagline}`);
  }
  if (features.length > 0) {
    chunks.push('', '## 核心亮点', '');
    for (const f of features) {
      if (f.title && f.details) {
        chunks.push(`- **${f.title}**：${f.details}`);
      }
    }
  }
  return chunks.join('\n').trim();
}

function buildDownloadShadowMarkdown() {
  const vers = readVersionsSnapshot() || {};
  const androidVer = vers.android?.version || '1.5.45';
  const androidTag = vers.android?.tag || `android-v${androidVer}`;
  const macVer = vers.macos?.version || '1.5.45';
  const macTag = vers.macos?.tag || `desktop-v${macVer}`;
  const winVer = vers.windows?.version || macVer;
  const winTag = vers.windows?.tag || macTag;
  const linuxVer = vers.linux?.version || macVer;
  const linuxTag = vers.linux?.tag || macTag;

  return `# 全平台客户端下载 — 地道影视 · AUV

选择对应设备即可直达该安装包独立的夸克网盘单文件分享页（免提取码）或备用高速直连下载：

## 夸克网盘单文件独立分享（按包直达・免提取码）

- **macOS Apple 芯片（M1–M4）**（\`AUV-v${macVer}-macOS-AppleSilicon-M1-M4.dmg\`）：${APP_ORIGIN}/api/release/quark/macos-applesilicon-m1-m4.dmg
- **macOS Intel 芯片**（\`AUV-v${macVer}-macOS-Intel.dmg\`）：${APP_ORIGIN}/api/release/quark/macos-intel.dmg
- **Windows 64 位安装版**（\`AUV-v${winVer}-Windows-64bit-Setup.exe\`）：${APP_ORIGIN}/api/release/quark/windows-64bit-setup.exe
- **Windows 64 位 MSI**（\`AUV-v${winVer}-Windows-64bit-MSI.msi\`）：${APP_ORIGIN}/api/release/quark/windows-64bit-msi.msi
- **Android 手机 / 平板 64 位**（\`AUV-v${androidVer}-Android-Phone-Tablet-arm64.apk\`）：${APP_ORIGIN}/api/release/quark/android-phone-tablet-arm64.apk
- **Android 电视 / 盒子 64 位**（\`AUV-v${androidVer}-AndroidTV-64bit-arm64.apk\`）：${APP_ORIGIN}/api/release/quark/androidtv-64bit-arm64.apk
- **Android 老电视 / 盒子 32 位**（\`AUV-v${androidVer}-AndroidTV-32bit-armv7.apk\`）：${APP_ORIGIN}/api/release/quark/androidtv-32bit-armv7.apk
- **Linux 64 位 AppImage**（\`AUV-v${linuxVer}-Linux-64bit.AppImage\`）：${APP_ORIGIN}/api/release/quark/linux-64bit.appimage
- **Linux Ubuntu / Debian (.deb)**（\`AUV-v${linuxVer}-Linux-64bit-Ubuntu-Debian.deb\`）：${APP_ORIGIN}/api/release/quark/linux-64bit-ubuntu-debian.deb

## 备用高速直连与开源发布

- Android 手机 64 位 APK：${APP_ORIGIN}/api/release/download/${androidTag}/AUV-v${androidVer}-Android-Phone-Tablet-arm64.apk
- Android 电视 64 位 APK：${APP_ORIGIN}/api/release/download/${androidTag}/AUV-v${androidVer}-AndroidTV-64bit-arm64.apk
- Android 老电视 32 位 APK：${APP_ORIGIN}/api/release/download/${androidTag}/AUV-v${androidVer}-AndroidTV-32bit-armv7.apk
- macOS Apple Silicon (.dmg)：${APP_ORIGIN}/api/release/download/${macTag}/AUV-v${macVer}-macOS-AppleSilicon-M1-M4.dmg
- macOS Intel (.dmg)：${APP_ORIGIN}/api/release/download/${macTag}/AUV-v${macVer}-macOS-Intel.dmg
- Windows 64 位 (.exe)：${APP_ORIGIN}/api/release/download/${winTag}/AUV-v${winVer}-Windows-64bit-Setup.exe
- Linux 64 位 AppImage：${APP_ORIGIN}/api/release/download/${linuxTag}/AUV-v${linuxVer}-Linux-64bit.AppImage
- 在线网页版（免安装）：${APP_ORIGIN}
`;
}

function cleanDocMarkdown(raw, route) {
  if (route === '/download') {
    return buildDownloadShadowMarkdown();
  }
  const isHome = route === '/';
  const { frontmatter, body } = splitFrontmatter(raw);
  let cleaned = body
    // Remove HTML comments
    .replace(/<!--[\s\S]*?-->/g, '')
    // Remove self-closing Vue components like <SupportSection />
    .replace(/^\s*<[A-Z][A-Za-z0-9]*(?:\s+[^>]*)?\/>\s*$/gm, '')
    // Remove paired custom Vue components if any
    .replace(/<([A-Z][A-Za-z0-9]*)(?:\s+[^>]*)?>[\s\S]*?<\/\1>/g, '')
    // Convert root-relative Markdown links to canonical absolute docs URLs
    .replace(/\]\(\/([^)#\s][^)\s]*)\)/g, (_, relPath) => `](${DOCS_ORIGIN}/${relPath})`)
    .replace(/\]\(\/#([^)\s]+)\)/g, (_, hash) => `](${DOCS_ORIGIN}/#${hash})`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (isHome) {
    const heroIntro = extractHomeHeaderFromFrontmatter(frontmatter);
    if (heroIntro) {
      cleaned = `${heroIntro}\n\n${cleaned}`;
    }
  }

  return `${cleaned}\n`;
}

function buildSitemapXml(routeRecords) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
  ];

  for (const item of routeRecords) {
    const loc = item.route === '/' ? `${DOCS_ORIGIN}/` : `${DOCS_ORIGIN}${item.route}`;
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(loc)}</loc>`);
    lines.push(`    <lastmod>${escapeXml(item.lastmod)}</lastmod>`);
    lines.push(`    <changefreq>${escapeXml(item.changefreq)}</changefreq>`);
    lines.push(`    <priority>${escapeXml(item.priority)}</priority>`);
    if (item.includeOgImage) {
      lines.push('    <image:image>');
      lines.push(`      <image:loc>${escapeXml(OG_IMAGE_URL)}</image:loc>`);
      lines.push(`      <image:title>${escapeXml(OG_IMAGE_TITLE)}</image:title>`);
      lines.push('    </image:image>');
    }
    lines.push('  </url>');
  }

  lines.push('</urlset>');
  return `${lines.join('\n')}\n`;
}

function buildLlmsTxt(version, latestDate) {
  const vers = readVersionsSnapshot();
  const verLine = vers
    ? `Web v${vers.web} · Android v${vers.android?.version || version} · Desktop v${vers.macos?.version || version}`
    : `v${version}`;
  const pageLines = DOC_ROUTES.map(
    (item) => `- [${item.title}](${DOCS_ORIGIN}/${item.distMd}): ${item.summary}`,
  );

  return `# 地道影视 · AUV 使用指南

> 地道影视 · AUV 是一款兼容 TVBox 点播源与 M3U/TXT 电视直播源的免费全平台纯空壳影视播放器，提供免安装在线网页版（${APP_ORIGIN}）、原生 Android 手机/平板与 Android 电视/盒子（64位/32位）客户端以及 Windows / macOS / Linux 桌面客户端。本工具不内置、不托管、不分发任何视频片源或电视直播链接。

## Key Facts

- **产品名称**：地道影视 · AUV（应用名称：地道影视）
- **当前版本**：${verLine}（按端独立发版，最近更新：${latestDate}）
- **定位说明（Entity Disambiguation）**：纯空壳实时订阅播放器工具，兼容 TVBox 点播源与 M3U/TXT 直播源；不是影视资源站，不提供任何第三方片源或直播地址。
- **支持平台**：
  - 在线网页版：手机、平板（含 iPhone / iPad）、Mac、Windows、Linux 任意现代浏览器打开即看
  - Android 手机/平板端：64 位原生触屏 APK（手势播控、加密离线缓存、HDR 开关、Wi-Fi 追更通知）
  - Android 电视/盒子端：64 位新款电视 APK 与 32 位老盒子通用 APK（遥控器交互、大屏离线缓存、6 位匹配码免打字同步）
  - 桌面客户端：Windows 10/11（64 位 .exe / .msi）、macOS（Apple Silicon M1–M4 与 Intel .dmg）、Linux（.AppImage / .deb）
- **核心亮点**：全端加密离线缓存（含弹幕断网看、不污染相册、支持跳回详情页）、精准匹配集数的原生弹幕、多音轨与外挂字幕、基于个人网盘 \`/地道影视同步/\` 的 6 位匹配码多端同步（零第三方服务器）、五大网盘（夸克 / UC / 百度 / 阿里 / 123）及 B 站 4K 原画满速播放与自动清临时缓存。
- **费用与隐私**：完全免费、无开屏广告与贴片弹窗；默认纯本地保存，开启多端同步时仅写入用户自有个人网盘，不经第三方同步服务器。
- **主用与备用网址**：
  - 主用网页版：${APP_ORIGIN}
  - 备用网址 1：https://auvbox.bbroot.com
  - 备用网址 2：https://auvtv.ccwu.cc
  - 备用网址 3：https://tvbox-web-87r.pages.dev
- **官方文档与下载**：
  - 使用指南首页：${DOCS_ORIGIN}/
  - 全平台客户端按设备下载（各安装包独立夸克单文件分享・免提取码）：${DOCS_ORIGIN}/download
  - GitHub 开源与全部发布页：https://github.com/a1245582339/AUV-TV/releases

## Documentation Pages (Markdown)

${pageLines.join('\n')}

## Full Corpus & Discovery

- [完整文档语料（llms-full.txt）](${DOCS_ORIGIN}/llms-full.txt)
- [网站地图（sitemap.xml）](${DOCS_ORIGIN}/sitemap.xml)
- [网页版产品说明（主站 llms.txt）](${APP_ORIGIN}/llms.txt)
`;
}

function buildLlmsFullTxt(renderedDocs) {
  const sections = renderedDocs.map((doc) => {
    const mdUrl = `${DOCS_ORIGIN}/${doc.distMd}`;
    return `--- url: ${mdUrl} ---\n\n${doc.markdown.trim()}`;
  });
  return `${sections.join('\n\n')}\n`;
}

function buildCloudflareWorker() {
  return `// Auto-generated by scripts/build-docs-seo.mjs for Cloudflare Pages Advanced Mode (docs.auvtv.ccwu.cc)
const CANONICAL_ORIGIN = '${DOCS_ORIGIN}';

const STATIC_REDIRECTS = new Map([
  ['/guide', '/guide/getting-started'],
  ['/guide/', '/guide/getting-started'],
  ['/architecture', '/'],
  ['/architecture/', '/'],
  ['/deploy', '/'],
  ['/deploy/', '/'],
]);

const EMBEDDABLE_DOC_PATHS = new Set(['/privacy', '/privacy/', '/privacy.html', '/about', '/about/', '/about.html']);

function applySecurityHeaders(headers, pathname = '') {
  headers.set('X-Content-Type-Options', 'nosniff');
  if (EMBEDDABLE_DOC_PATHS.has(pathname)) {
    headers.delete('X-Frame-Options');
    headers.set(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://auvtv.bbroot.com https://auvbox.bbroot.com https://auvtv.ccwu.cc https://*.tvbox-web-87r.pages.dev http://localhost:* http://127.0.0.1:* tauri://localhost http://tauri.localhost https://tauri.localhost"
    );
  } else {
    headers.set('X-Frame-Options', 'SAMEORIGIN');
  }
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function appendVary(headers, token) {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', token);
    return;
  }
  const parts = existing.split(',').map((s) => s.trim().toLowerCase());
  if (!parts.includes(token.toLowerCase())) {
    headers.set('Vary', existing + ', ' + token);
  }
}

function resolveMarkdownShadowPath(pathname) {
  if (pathname === '/' || pathname === '/index.html') {
    return '/index.md';
  }
  const trimmed = pathname.replace(/\\/+$/, '');
  if (!trimmed || trimmed === '/404' || trimmed === '/404.html') {
    return null;
  }
  if (trimmed.endsWith('.html')) {
    return trimmed.slice(0, -5) + '.md';
  }
  const lastSegment = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  if (lastSegment.includes('.')) {
    return null;
  }
  return trimmed + '.md';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();

    // 1. Canonical 301 redirect for default Cloudflare Pages subdomains
    if (host === 'tvbox-web-docs.pages.dev' || host.endsWith('.tvbox-web-docs.pages.dev')) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: CANONICAL_ORIGIN + url.pathname + url.search,
          'X-Robots-Tag': 'noindex, nofollow',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    // 2. Clean 301 redirects for legacy or directory paths
    const redirectTarget = STATIC_REDIRECTS.get(url.pathname);
    if (redirectTarget) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: CANONICAL_ORIGIN + redirectTarget,
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    // 3. Serve /robots.txt directly from ASSETS to preserve full crawler directives
    if (url.pathname === '/robots.txt') {
      const robotsResp = await env.ASSETS.fetch(request);
      const headers = new Headers(robotsResp.headers);
      headers.set('Content-Type', 'text/plain; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=3600');
      applySecurityHeaders(headers);
      return new Response(robotsResp.body, { status: robotsResp.status, headers });
    }

    // 4. HTTP content negotiation for AI agents requesting Accept: text/markdown
    const accept = (request.headers.get('Accept') || '').toLowerCase();
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      accept.includes('text/markdown')
    ) {
      const mdPath = resolveMarkdownShadowPath(url.pathname);
      if (mdPath) {
        const mdUrl = new URL(mdPath, url.origin);
        const mdResp = await env.ASSETS.fetch(new Request(mdUrl.toString(), request));
        const mdType = (mdResp.headers.get('Content-Type') || '').toLowerCase();
        if (mdResp.ok && !mdType.includes('text/html')) {
          const headers = new Headers(mdResp.headers);
          headers.set('Content-Type', 'text/markdown; charset=utf-8');
          headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
          headers.set('Content-Signal', 'search=yes, ai-input=yes');
          appendVary(headers, 'Accept');
          applySecurityHeaders(headers);
          return new Response(mdResp.body, { status: 200, headers });
        }
      }
    }

    // 5. Default static asset serving from Cloudflare Pages ASSETS
    const assetResp = await env.ASSETS.fetch(request);
    if (assetResp.status >= 300 && assetResp.status < 400) {
      return assetResp;
    }

    const headers = new Headers(assetResp.headers);
    applySecurityHeaders(headers, url.pathname);

    if (url.pathname.startsWith('/assets/')) {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (
      url.pathname === '/og-card.png' ||
      url.pathname === '/favicon.ico' ||
      url.pathname === '/favicon.svg' ||
      url.pathname === '/logo.svg' ||
      url.pathname === '/icon-192.png' ||
      url.pathname === '/icon-512.png' ||
      url.pathname === '/apple-touch-icon.png'
    ) {
      headers.set('Cache-Control', 'public, max-age=86400');
    } else if (url.pathname === '/sitemap.xml') {
      headers.set('Content-Type', 'text/xml; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=3600');
    } else if (url.pathname === '/site.webmanifest') {
      headers.set('Content-Type', 'application/manifest+json; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=86400');
    } else if (
      url.pathname === '/llms.txt' ||
      url.pathname === '/llms-full.txt' ||
      url.pathname.endsWith('.md')
    ) {
      headers.set('Content-Type', 'text/markdown; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=3600');
      headers.set('Content-Signal', 'search=yes, ai-input=yes');
      appendVary(headers, 'Accept');
    }

    const contentType = (headers.get('Content-Type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      headers.set('Content-Signal', 'search=yes, ai-input=yes');
      appendVary(headers, 'Accept');
    }

    if (assetResp.status === 404) {
      headers.set('X-Robots-Tag', 'noindex, nofollow');
    }

    return new Response(assetResp.body, {
      status: assetResp.status,
      statusText: assetResp.statusText,
      headers,
    });
  },
};
`;
}

function main() {
  if (!fs.existsSync(DIST_DIR)) {
    console.error(`[build-docs-seo] Dist directory not found: ${DIST_DIR}`);
    console.error('[build-docs-seo] Run "npx vitepress build docs" before running this script.');
    process.exit(1);
  }

  const version = readPackageVersion();
  const routeRecords = [];
  const renderedDocs = [];

  for (const item of DOC_ROUTES) {
    const absSrc = path.join(ROOT_DIR, item.src);
    if (!fs.existsSync(absSrc)) {
      throw new Error(`Source doc missing: ${item.src}`);
    }

    const raw = fs.readFileSync(absSrc, 'utf8');
    const markdown = cleanDocMarkdown(raw, item.route);
    const lastmod = getGitLastMod(item.src);

    const outMdPath = path.join(DIST_DIR, item.distMd);
    fs.mkdirSync(path.dirname(outMdPath), { recursive: true });
    fs.writeFileSync(outMdPath, markdown, 'utf8');

    routeRecords.push({ ...item, lastmod });
    renderedDocs.push({ ...item, lastmod, markdown });
  }

  const latestDate = routeRecords
    .map((r) => r.lastmod)
    .sort()
    .at(-1) || getTodayIsoDate();

  const sitemapXml = buildSitemapXml(routeRecords);
  fs.writeFileSync(path.join(DIST_DIR, 'sitemap.xml'), sitemapXml, 'utf8');

  const llmsTxt = buildLlmsTxt(version, latestDate);
  fs.writeFileSync(path.join(DIST_DIR, 'llms.txt'), llmsTxt, 'utf8');

  const llmsFullTxt = buildLlmsFullTxt(renderedDocs);
  fs.writeFileSync(path.join(DIST_DIR, 'llms-full.txt'), llmsFullTxt, 'utf8');

  const workerJs = buildCloudflareWorker();
  fs.writeFileSync(path.join(DIST_DIR, '_worker.js'), workerJs, 'utf8');

  console.log(
    `[build-docs-seo] Generated sitemap.xml (${routeRecords.length} URLs), ${renderedDocs.length} .md shadow files, llms.txt, llms-full.txt, and _worker.js in ${path.relative(ROOT_DIR, DIST_DIR)}`,
  );
}

main();
