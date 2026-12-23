// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCanonicalUrl,
  isStaticAssetPath,
  isUtilitySpaRoute,
  isValidSpaRoute,
  onRequest,
  prefersMarkdown,
  type MiddlewareContext,
} from '../../functions/_middleware';
import {
  DEFAULT_DOCUMENT_TITLE,
  resolveDocumentTitle,
  syncDocumentTitle,
} from '../../src/utils/seoMeta';

const REPO_ROOT = path.resolve(__dirname, '../..');
const SAMPLE_SPA_HTML =
  '<!DOCTYPE html><html lang="zh-CN"><head><title>地道影视 · AUV</title></head><body><div id="root"></div></body></html>';
const SAMPLE_INDEX_MD = '# 地道影视 · AUV\n\n免费 TVBox 网页版与全平台桌面影视播放器。';
const SAMPLE_ROBOTS_TXT = 'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\n';

function createContext(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    nextResponse?: Response | (() => Response);
    assetsHandler?: (req: Request) => Response | Promise<Response>;
  } = {}
): {
  ctx: MiddlewareContext;
  nextSpy: ReturnType<typeof vi.fn>;
  assetsFetchSpy: ReturnType<typeof vi.fn>;
} {
  const request = new Request(url, {
    method: options.method ?? 'GET',
    headers: options.headers,
  });

  const nextSpy = vi.fn(async () => {
    if (typeof options.nextResponse === 'function') {
      return options.nextResponse();
    }
    if (options.nextResponse) {
      return options.nextResponse;
    }
    return new Response(SAMPLE_SPA_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  });

  const assetsFetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const req = input instanceof Request ? input : new Request(String(input));
    if (options.assetsHandler) {
      return options.assetsHandler(req);
    }
    if (new URL(req.url).pathname === '/index.md') {
      return new Response(SAMPLE_INDEX_MD, {
        status: 200,
        headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
      });
    }
    return new Response('Not Found', { status: 404 });
  });

  return {
    ctx: {
      request,
      env: { ASSETS: { fetch: assetsFetchSpy } },
      next: nextSpy,
    },
    nextSpy,
    assetsFetchSpy,
  };
}

describe('Cloudflare Pages SEO & GEO Middleware (functions/_middleware.ts)', () => {
  it('returns canonical Link and Content-Signal on primary host / without X-Robots-Tag', async () => {
    const { ctx } = createContext('https://auvtv.bbroot.com/');
    const res = await onRequest(ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('Link')).toBe('<https://auvtv.bbroot.com/>; rel="canonical"');
    expect(res.headers.get('Content-Signal')).toBe('search=yes, ai-input=yes');
    expect(res.headers.get('Vary')).toContain('Accept');
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
  });

  it.each([
    'auvbox.bbroot.com',
    'auvtv.ccwu.cc',
    'tvbox-web-87r.pages.dev',
    'preview-123.tvbox-web-87r.pages.dev',
  ])(
    'keeps backup mirror %s returning HTTP 200 (never redirects) with X-Robots-Tag: noindex, follow and canonical Link',
    async (mirrorHost) => {
      const { ctx } = createContext(`https://${mirrorHost}/`);
      const res = await onRequest(ctx);

      expect(res.status).toBe(200);
      expect(res.headers.get('Location')).toBeNull();
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, follow');
      expect(res.headers.get('Link')).toBe('<https://auvtv.bbroot.com/>; rel="canonical"');
    }
  );

  it('sets canonical pathname on mirror non-root SPA routes like /live', async () => {
    const { ctx } = createContext('https://auvbox.bbroot.com/live');
    const res = await onRequest(ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, follow');
    expect(res.headers.get('Link')).toBe('<https://auvtv.bbroot.com/live>; rel="canonical"');
  });

  it.each([
    '/admin',
    '/admin/',
    '/settings',
    '/search',
    '/history',
    '/cloud',
    '/detail/123',
    '/detail/siteA/vod-99',
    '/play/siteA/vod-99',
  ])('sets X-Robots-Tag: noindex, nofollow on utility/private SPA route %s', async (routePath) => {
    const { ctx } = createContext(`https://auvtv.bbroot.com${routePath}`);
    const res = await onRequest(ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it.each([
    '/totally-unknown-404',
    '/nonexistent/deep/path',
    '/wp-login.php',
    '/random-page.html',
  ])('returns real HTTP 404 with noindex on unknown junk path %s (fixes Soft-200)', async (junkPath) => {
    const { ctx, nextSpy } = createContext(`https://auvtv.bbroot.com${junkPath}`);
    const res = await onRequest(ctx);
    const body = await res.text();

    expect(res.status).toBe(404);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(body).toContain('noindex, nofollow');
    expect(body).toContain('href="/"');
    expect(nextSpy).not.toHaveBeenCalled();
  });

  it('converts Soft-200 SPA HTML fallback on missing static asset into real HTTP 404', async () => {
    const { ctx } = createContext('https://auvtv.bbroot.com/missing-image.png', {
      nextResponse: new Response(SAMPLE_SPA_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    });

    const res = await onRequest(ctx);
    expect(res.status).toBe(404);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it.each([
    ['/sitemap.xml', 'application/xml; charset=utf-8', '<urlset/>'],
    ['/llms.txt', 'text/markdown; charset=utf-8', '# llms'],
    ['/llms-full.txt', 'text/markdown; charset=utf-8', '# full'],
    ['/og-card.png', 'image/png', 'PNG'],
    ['/e7b4c91a3f084d2ea51c8d7f29b06e41.txt', 'text/plain; charset=utf-8', 'e7b4c91a3f084d2ea51c8d7f29b06e41'],
    ['/assets/index-abc123.js', 'application/javascript; charset=utf-8', 'console.log(1);'],
    ['/sponsor/wechat-reward.jpg', 'image/jpeg', 'JPG'],
  ])('passes existing static asset %s through as HTTP 200', async (assetPath, contentType, body) => {
    const { ctx } = createContext(`https://auvtv.bbroot.com${assetPath}`, {
      nextResponse: new Response(body, {
        status: 200,
        headers: { 'Content-Type': contentType },
      }),
    });

    const res = await onRequest(ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(contentType);
    expect(await res.text()).toBe(body);
  });

  it('negotiates Accept: text/markdown on / and serves /index.md with proper GEO headers', async () => {
    const { ctx, assetsFetchSpy, nextSpy } = createContext('https://auvtv.bbroot.com/', {
      headers: { Accept: 'text/markdown, text/html;q=0.8' },
    });

    const res = await onRequest(ctx);
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('Vary')).toBe('Accept');
    expect(res.headers.get('Content-Signal')).toBe('search=yes, ai-input=yes');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate');
    expect(res.headers.get('Link')).toBe('<https://auvtv.bbroot.com/>; rel="canonical"');
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    expect(body).toContain('地道影视 · AUV');
    expect(assetsFetchSpy).toHaveBeenCalledTimes(1);
    expect(nextSpy).not.toHaveBeenCalled();
  });

  it('adds mirror noindex header when Accept: text/markdown hits a backup mirror', async () => {
    const { ctx } = createContext('https://auvbox.bbroot.com/', {
      headers: { Accept: 'text/markdown' },
    });

    const res = await onRequest(ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, follow');
    expect(res.headers.get('Link')).toBe('<https://auvtv.bbroot.com/>; rel="canonical"');
  });

  it('ignores text/markdown;q=0 and serves normal HTML', async () => {
    const { ctx, assetsFetchSpy } = createContext('https://auvtv.bbroot.com/', {
      headers: { Accept: 'text/markdown;q=0, text/html;q=1' },
    });

    const res = await onRequest(ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(assetsFetchSpy).not.toHaveBeenCalled();
  });

  it.each(['auvtv.bbroot.com', 'auvbox.bbroot.com', 'auvtv.ccwu.cc', 'tvbox-web-87r.pages.dev'])(
    'returns /robots.txt as 200 text/plain without X-Robots-Tag on %s',
    async (host) => {
      const { ctx } = createContext(`https://${host}/robots.txt`, {
        nextResponse: new Response(SAMPLE_ROBOTS_TXT, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      });

      const res = await onRequest(ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('text/plain');
      expect(res.headers.get('X-Robots-Tag')).toBeNull();
      expect(await res.text()).toContain('Allow: /');
    }
  );

  it('passes /api/* through untouched (status, body, CORS) while setting X-Robots-Tag: noindex, nofollow', async () => {
    const { ctx, nextSpy } = createContext('https://auvtv.bbroot.com/api/proxy?url=https://example.com', {
      nextResponse: new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'X-Final-Url': 'https://example.com',
        },
      }),
    });

    const res = await onRequest(ctx);
    expect(nextSpy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('X-Final-Url')).toBe('https://example.com');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('handles 204 OPTIONS preflight on /api/* cleanly without throwing', async () => {
    const { ctx } = createContext('https://auvtv.bbroot.com/api/proxy', {
      method: 'OPTIONS',
      nextResponse: new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
        },
      }),
    });

    const res = await onRequest(ctx);
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it('helper predicates behave accurately on edge cases', () => {
    expect(isValidSpaRoute('/')).toBe(true);
    expect(isValidSpaRoute('/live/')).toBe(true);
    expect(isValidSpaRoute('/detail/abc/123')).toBe(true);
    expect(isValidSpaRoute('/unknown')).toBe(false);

    expect(isUtilitySpaRoute('/admin')).toBe(true);
    expect(isUtilitySpaRoute('/play/s/1')).toBe(true);
    expect(isUtilitySpaRoute('/')).toBe(false);
    expect(isUtilitySpaRoute('/live')).toBe(false);

    expect(isStaticAssetPath('/assets/main.js')).toBe(true);
    expect(isStaticAssetPath('/og-card.png')).toBe(true);
    expect(isStaticAssetPath('/index.html')).toBe(false);
    expect(isStaticAssetPath('/totally-unknown-404')).toBe(false);

    expect(prefersMarkdown('text/markdown')).toBe(true);
    expect(prefersMarkdown('text/html, application/xhtml+xml')).toBe(false);
    expect(prefersMarkdown('text/markdown;q=0')).toBe(false);

    expect(buildCanonicalUrl('/')).toBe('https://auvtv.bbroot.com/');
    expect(buildCanonicalUrl('/index.html')).toBe('https://auvtv.bbroot.com/');
    expect(buildCanonicalUrl('/live/')).toBe('https://auvtv.bbroot.com/live');
  });
});

describe('index.html SEO, GEO & JSON-LD Graph Integrity', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');

  it('contains required SEO/GEO meta tags, OpenGraph, Twitter Card, and semantic non-JS fallback', () => {
    expect(html).toContain(
      '<title>地道影视 · AUV — 免费 TVBox 网页版与电脑端｜在线点播・电视直播・4K网盘播放</title>'
    );
    expect(html).toContain('name="description"');
    expect(html).toContain('name="keywords"');
    expect(html).toContain('name="robots"');
    expect(html).toContain('max-image-preview:large');
    expect(html).toContain('name="applicable-device" content="pc,mobile"');
    expect(html).toContain('rel="canonical" href="https://auvtv.bbroot.com/"');
    expect(html).toContain('rel="manifest" href="/site.webmanifest"');
    expect(html).toContain('href="https://auvtv.bbroot.com/llms.txt"');
    expect(html).toContain('property="og:image" content="https://auvtv.bbroot.com/og-card.png"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');

    // Crawlable non-JS semantic shell inside #root
    expect(html).toContain('<h1>地道影视 · AUV — 免费 TVBox 网页版与桌面端影视播放器</h1>');
    expect(html).toContain('href="https://docs.auvtv.ccwu.cc/"');
    expect(html).toContain('href="https://docs.auvtv.ccwu.cc/guide/getting-started"');
    expect(html).toContain('href="https://docs.auvtv.ccwu.cc/guide/comparison"');
    expect(html).toContain('href="https://docs.auvtv.ccwu.cc/guide/faq"');
    expect(html).toContain('href="https://docs.auvtv.ccwu.cc/download"');
  });

  it('contains valid JSON-LD @graph with Organization, WebSite, SoftwareApplication, and FAQPage', () => {
    const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    const parsed = JSON.parse(match![1]);

    expect(parsed['@context']).toBe('https://schema.org');
    expect(Array.isArray(parsed['@graph'])).toBe(true);

    const graph: Array<Record<string, unknown>> = parsed['@graph'];
    const hasType = (node: Record<string, unknown>, target: string) =>
      node['@type'] === target || (Array.isArray(node['@type']) && node['@type'].includes(target));

    const org = graph.find((n) => hasType(n, 'Organization'));
    const website = graph.find((n) => hasType(n, 'WebSite'));
    const app = graph.find((n) => hasType(n, 'SoftwareApplication'));
    const faq = graph.find((n) => hasType(n, 'FAQPage'));

    expect(org).toBeDefined();
    expect(org?.['@id']).toBe('https://auvtv.bbroot.com/#organization');
    expect(org?.sameAs).toEqual([
      'https://docs.auvtv.ccwu.cc',
      'https://github.com/a1245582339/tvbox-web',
      'https://ko-fi.com/zhipeng0216',
    ]);

    expect(website).toBeDefined();
    expect(website?.['@id']).toBe('https://auvtv.bbroot.com/#website');
    expect((website?.potentialAction as Record<string, unknown>)?.['@type']).toBe('SearchAction');

    expect(app).toBeDefined();
    expect(hasType(app!, 'WebApplication')).toBe(true);
    expect(app?.['@id']).toBe('https://auvtv.bbroot.com/#app');
    expect(app?.softwareVersion).toBe('1.2.0');
    expect(app?.downloadUrl).toBe('https://docs.auvtv.ccwu.cc/download');
    expect(app?.codeRepository).toBe('https://github.com/a1245582339/tvbox-web');
    expect(app?.license).toBe('https://github.com/a1245582339/tvbox-web/blob/main/LICENSE');
    expect((app?.offers as Record<string, unknown>)?.price).toBe('0');
    expect(Array.isArray(app?.featureList) && (app?.featureList as unknown[]).length >= 5).toBe(true);

    expect(faq).toBeDefined();
    expect(Array.isArray(faq?.mainEntity)).toBe(true);
    expect((faq?.mainEntity as unknown[]).length).toBe(4);
  });
});

describe('Static Public SEO/GEO Files & IndexNow Verification', () => {
  it('robots.txt explicitly allows all 17 search/AI bots and disallows /api/ and /admin', () => {
    const robots = fs.readFileSync(path.join(REPO_ROOT, 'public/robots.txt'), 'utf8');
    const expectedBots = [
      'GPTBot',
      'OAI-SearchBot',
      'ChatGPT-User',
      'PerplexityBot',
      'ClaudeBot',
      'anthropic-ai',
      'Claude-SearchBot',
      'Googlebot',
      'Google-Extended',
      'Bingbot',
      'Applebot',
      'Applebot-Extended',
      'DuckDuckBot',
      'Baiduspider',
      'Bytespider',
      'Sogou',
      '360Spider',
    ];
    for (const bot of expectedBots) {
      expect(robots).toContain(`User-agent: ${bot}`);
    }
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toContain('Disallow: /admin');
    expect(robots).toContain('Sitemap: https://auvtv.bbroot.com/sitemap.xml');
    expect(robots).toContain('# Docs Sitemap: https://docs.auvtv.ccwu.cc/sitemap.xml');
  });

  it('IndexNow key, sitemap.xml, llms files, index.md, and _headers are present and well-formed', () => {
    const indexNow = fs.readFileSync(
      path.join(REPO_ROOT, 'public/e7b4c91a3f084d2ea51c8d7f29b06e41.txt'),
      'utf8'
    );
    expect(indexNow).toBe('e7b4c91a3f084d2ea51c8d7f29b06e41');

    const sitemap = fs.readFileSync(path.join(REPO_ROOT, 'public/sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://auvtv.bbroot.com/</loc>');
    expect(sitemap).toContain('<image:loc>https://auvtv.bbroot.com/og-card.png</image:loc>');
    expect(sitemap).toContain('<lastmod>2026-12-23</lastmod>');

    const llms = fs.readFileSync(path.join(REPO_ROOT, 'public/llms.txt'), 'utf8');
    const llmsFull = fs.readFileSync(path.join(REPO_ROOT, 'public/llms-full.txt'), 'utf8');
    const indexMd = fs.readFileSync(path.join(REPO_ROOT, 'public/index.md'), 'utf8');
    for (const doc of [llms, llmsFull, indexMd]) {
      expect(doc).toContain('https://auvtv.bbroot.com');
      expect(doc).toContain('auvbox.bbroot.com');
      expect(doc).toContain('auvtv.ccwu.cc');
      expect(doc).toContain('https://docs.auvtv.ccwu.cc/llms.txt');
      expect(doc).toContain('https://docs.auvtv.ccwu.cc/llms-full.txt');
      expect(doc).toContain('空壳');
    }

    const headers = fs.readFileSync(path.join(REPO_ROOT, 'public/_headers'), 'utf8');
    expect(headers).toContain('Cache-Control: public, max-age=31536000, immutable');
    expect(headers).toContain('Content-Type: text/markdown; charset=utf-8');
    expect(headers).toContain('Content-Type: application/manifest+json; charset=utf-8');
    expect(headers).toContain('Content-Signal: search=yes, ai-input=yes');
  });
});

describe('Dynamic Document Title Helpers (src/utils/seoMeta.ts)', () => {
  it('resolves tailored Chinese titles across all SPA tabs and views', () => {
    expect(resolveDocumentTitle('vod')).toBe(DEFAULT_DOCUMENT_TITLE);
    expect(resolveDocumentTitle('live')).toBe('电视直播 — 地道影视 · AUV');
    expect(resolveDocumentTitle('search')).toBe('全站搜索 — 地道影视 · AUV');
    expect(resolveDocumentTitle('search', { searchQuery: '流浪地球' })).toBe(
      '搜索「流浪地球」— 地道影视 · AUV'
    );
    expect(resolveDocumentTitle('history')).toBe('观看历史 — 地道影视 · AUV');
    expect(resolveDocumentTitle('cloud')).toBe('个人网盘 — 地道影视 · AUV');
    expect(resolveDocumentTitle('settings')).toBe('设置与数据源 — 地道影视 · AUV');
    expect(resolveDocumentTitle('admin')).toBe('管理控制台 — 地道影视 · AUV');
    expect(resolveDocumentTitle('detail', { detailTitle: '三体' })).toBe('三体 — 地道影视 · AUV');
    expect(resolveDocumentTitle('play', { detailTitle: '三体' })).toBe('正在播放：三体 — 地道影视 · AUV');
  });

  it('syncDocumentTitle is SSR/Node-safe when document is undefined', () => {
    expect(syncDocumentTitle('live')).toBe('电视直播 — 地道影视 · AUV');
  });
});
