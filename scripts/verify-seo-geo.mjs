#!/usr/bin/env node
/**
 * Comprehensive SEO & GEO Verification Suite for 地道影视 · AUV
 *
 * Modes:
 *   - Default (local): Audits built artifacts in `dist/` and `docs/.vitepress/dist/`
 *     plus a strict privacy gate confirming zero real third-party source URLs.
 *   - `--live`: Audits live production responses across all 6 domains:
 *       Main canonical : https://auvtv.bbroot.com
 *       Backup mirrors : https://auvbox.bbroot.com, https://auvtv.ccwu.cc, https://tvbox-web-87r.pages.dev
 *       Docs canonical : https://docs.auvtv.ccwu.cc
 *       Docs pages.dev : https://tvbox-web-docs.pages.dev
 *
 * Usage:
 *   node scripts/verify-seo-geo.mjs
 *   node scripts/verify-seo-geo.mjs --live [--timeout 15000]
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const INDEXNOW_KEY = 'e7b4c91a3f084d2ea51c8d7f29b06e41';
const MAIN_CANONICAL = 'https://auvtv.bbroot.com';
const BACKUP_MIRRORS = [
  'https://auvbox.bbroot.com',
  'https://auvtv.ccwu.cc',
  'https://tvbox-web-87r.pages.dev',
];
const DOCS_CANONICAL = 'https://docs.auvtv.ccwu.cc';
const DOCS_PAGES_DEV = 'https://tvbox-web-docs.pages.dev';

const USER_AGENT = 'AUV-SEO-GEO-Audit/1.2 (+https://auvtv.bbroot.com)';

const DOCS_PAGES = [
  {
    file: 'index.html',
    mdFile: 'index.md',
    canonical: `${DOCS_CANONICAL}/`,
    productIntent: true,
    subpage: false,
    minFaqCount: 0,
  },
  {
    file: 'download.html',
    mdFile: 'download.md',
    canonical: `${DOCS_CANONICAL}/download`,
    productIntent: true,
    subpage: true,
    minFaqCount: 0,
  },
  {
    file: 'guide/getting-started.html',
    mdFile: 'guide/getting-started.md',
    canonical: `${DOCS_CANONICAL}/guide/getting-started`,
    productIntent: false,
    subpage: true,
    minFaqCount: 0,
  },
  {
    file: 'guide/ai-key-sync.html',
    mdFile: 'guide/ai-key-sync.md',
    canonical: `${DOCS_CANONICAL}/guide/ai-key-sync`,
    productIntent: false,
    subpage: true,
    minFaqCount: 0,
  },
  {
    file: 'guide/web-vs-desktop.html',
    mdFile: 'guide/web-vs-desktop.md',
    canonical: `${DOCS_CANONICAL}/guide/web-vs-desktop`,
    productIntent: true,
    subpage: true,
    minFaqCount: 0,
  },
  {
    file: 'guide/comparison.html',
    mdFile: 'guide/comparison.md',
    canonical: `${DOCS_CANONICAL}/guide/comparison`,
    productIntent: true,
    subpage: true,
    minFaqCount: 0,
  },
  {
    file: 'guide/faq.html',
    mdFile: 'guide/faq.md',
    canonical: `${DOCS_CANONICAL}/guide/faq`,
    productIntent: false,
    subpage: true,
    minFaqCount: 8,
  },
  {
    file: 'guide/changelog.html',
    mdFile: 'guide/changelog.md',
    canonical: `${DOCS_CANONICAL}/guide/changelog`,
    productIntent: false,
    subpage: true,
    minFaqCount: 0,
  },
];

const PRODUCT_INTENT_DOCS_URLS = new Set(
  DOCS_PAGES.filter((p) => p.productIntent).map((p) => p.canonical),
);

const REQUIRED_OG_KEYS = [
  'og:site_name',
  'og:type',
  'og:locale',
  'og:url',
  'og:title',
  'og:description',
  'og:image',
  'og:image:width',
  'og:image:height',
  'og:image:alt',
];

const REQUIRED_TWITTER_KEYS = [
  'twitter:card',
  'twitter:title',
  'twitter:description',
  'twitter:image',
  'twitter:image:alt',
];

const REQUIRED_ROBOTS_BOTS = [
  'GPTBot',
  'OAI-SearchBot',
  'PerplexityBot',
  'ClaudeBot',
  'Googlebot',
  'Bingbot',
  'Baiduspider',
];

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

class AuditReporter {
  constructor() {
    this.passed = 0;
    this.failed = 0;
    this.currentSection = '';
  }

  section(title) {
    this.currentSection = title;
    console.log(`\n=== ${title} ===`);
  }

  pass(label, detail = '') {
    this.passed += 1;
    const suffix = detail ? ` (${detail})` : '';
    console.log(`  [PASS] ${label}${suffix}`);
  }

  fail(label, detail = '') {
    this.failed += 1;
    const suffix = detail ? ` — ${detail}` : '';
    console.log(`  [FAIL] ${label}${suffix}`);
  }

  check(condition, label, passDetail = '', failDetail = '') {
    if (condition) {
      this.pass(label, passDetail);
      return true;
    }
    this.fail(label, failDetail || passDetail);
    return false;
  }

  summary() {
    const total = this.passed + this.failed;
    console.log('\n========================================');
    console.log(
      `SEO & GEO Audit Summary: ${this.passed}/${total} passed, ${this.failed} failed`,
    );
    console.log('========================================');
    return this.failed === 0;
  }
}

// ---------------------------------------------------------------------------
// Low-level Parsers (HTML, XML, JSON-LD, PNG)
// ---------------------------------------------------------------------------

function decodeHtmlEntities(str) {
  return String(str ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function getHeadHtml(html) {
  const match = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  return match ? match[1] : html;
}

function parseAttributes(tag) {
  const attrs = {};
  const attrRegex =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  // Strip opening tag name (`<meta`, `<link`, etc.)
  const body = tag.replace(/^<\s*[a-zA-Z0-9:-]+/, '').replace(/\/?\s*>$/, '');
  let m;
  while ((m = attrRegex.exec(body)) !== null) {
    const key = m[1].toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(rawVal).trim();
  }
  return attrs;
}

function extractTags(html, tagName) {
  const regex = new RegExp(`<${tagName}\\b(?:"[^"]*"|'[^']*'|[^>"'])*>`, 'gi');
  const results = [];
  let m;
  while ((m = regex.exec(html)) !== null) {
    results.push(parseAttributes(m[0]));
  }
  return results;
}

function getTitle(html) {
  const head = getHeadHtml(html);
  const m = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

function getMetaMap(html) {
  const head = getHeadHtml(html);
  const metas = extractTags(head, 'meta');
  const byName = new Map();
  const byProperty = new Map();

  for (const attrs of metas) {
    if (attrs.name) {
      const k = attrs.name.toLowerCase();
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(attrs.content ?? '');
    }
    if (attrs.property) {
      const k = attrs.property.toLowerCase();
      if (!byProperty.has(k)) byProperty.set(k, []);
      byProperty.get(k).push(attrs.content ?? '');
    }
  }

  return {
    getName(name) {
      const vals = byName.get(name.toLowerCase());
      return vals && vals.length > 0 ? vals[vals.length - 1] : '';
    },
    getProperty(prop) {
      const vals = byProperty.get(prop.toLowerCase());
      return vals && vals.length > 0 ? vals[vals.length - 1] : '';
    },
    getAny(key) {
      const k = key.toLowerCase();
      const fromProp = byProperty.get(k);
      if (fromProp && fromProp.length > 0) return fromProp[fromProp.length - 1];
      const fromName = byName.get(k);
      if (fromName && fromName.length > 0) return fromName[fromName.length - 1];
      return '';
    },
    getAllNames(name) {
      return byName.get(name.toLowerCase()) ?? [];
    },
  };
}

function getLinksByRel(html, relToken) {
  const head = getHeadHtml(html);
  const target = relToken.toLowerCase();
  return extractTags(head, 'link').filter((attrs) => {
    const tokens = (attrs.rel || '').toLowerCase().split(/\s+/).filter(Boolean);
    return tokens.includes(target);
  });
}

function extractJsonLd(html) {
  const regex =
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const blocks = [];
  const errors = [];
  const nodes = [];
  let hasGraph = false;

  let m;
  while ((m = regex.exec(html)) !== null) {
    const attrs = parseAttributes(`<script ${m[1]}>`);
    if ((attrs.type || '').toLowerCase() !== 'application/ld+json') continue;
    const raw = m[2].trim();
    try {
      const parsed = JSON.parse(raw);
      blocks.push(parsed);
      if (parsed && Array.isArray(parsed['@graph'])) {
        hasGraph = true;
        for (const item of parsed['@graph']) {
          if (item && typeof item === 'object') nodes.push(item);
        }
      } else if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') nodes.push(item);
        }
      } else if (parsed && typeof parsed === 'object') {
        nodes.push(parsed);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { blocks, errors, nodes, hasGraph };
}

function getEntitiesByType(nodes, typeName) {
  return nodes.filter((node) => {
    const t = node?.['@type'];
    if (typeof t === 'string') return t === typeName;
    if (Array.isArray(t)) return t.includes(typeName);
    return false;
  });
}

function countValidFaqQuestions(nodes) {
  const faqPages = getEntitiesByType(nodes, 'FAQPage');
  let count = 0;
  for (const page of faqPages) {
    const list = Array.isArray(page.mainEntity) ? page.mainEntity : [];
    for (const item of list) {
      const qType = item?.['@type'];
      const isQ =
        qType === 'Question' || (Array.isArray(qType) && qType.includes('Question'));
      const qName = typeof item?.name === 'string' ? item.name.trim() : '';
      const ansText =
        typeof item?.acceptedAnswer?.text === 'string'
          ? item.acceptedAnswer.text.trim()
          : '';
      if (isQ && qName.length > 0 && ansText.length > 0) {
        count += 1;
      }
    }
  }
  return { hasFaqPage: faqPages.length > 0, count };
}

function extractRootInnerHtml(html) {
  const openRegex = /<div\b[^>]*\bid=["']root["'][^>]*>/i;
  const openMatch = openRegex.exec(html);
  if (!openMatch) return null;

  const startIdx = openMatch.index + openMatch[0].length;
  const divTokenRegex = /<(\/?)div\b[^>]*>/gi;
  divTokenRegex.lastIndex = startIdx;

  let depth = 1;
  let m;
  while ((m = divTokenRegex.exec(html)) !== null) {
    const isClose = m[1] === '/';
    const isSelfClose = !isClose && m[0].endsWith('/>');
    if (isClose) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(startIdx, m.index);
      }
    } else if (!isSelfClose) {
      depth += 1;
    }
  }
  return null;
}

function stripHtmlToText(fragment) {
  return decodeHtmlEntities(
    String(fragment ?? '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    return { valid: false, reason: 'file too small (<24 bytes)' };
  }
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i += 1) {
    if (buffer[i] !== sig[i]) {
      return { valid: false, reason: 'invalid PNG signature' };
    }
  }
  const ihdr = buffer.toString('ascii', 12, 16);
  if (ihdr !== 'IHDR') {
    return { valid: false, reason: `expected IHDR chunk, got ${ihdr}` };
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return { valid: true, width, height };
}

function parseSitemapXml(xml) {
  const trimmed = String(xml ?? '').trim();
  if (!trimmed) return { valid: false, reason: 'empty XML', locs: [] };
  if (/^<!doctype\s+html|^<html\b/i.test(trimmed)) {
    return { valid: false, reason: 'received HTML instead of XML', locs: [] };
  }
  if (
    !/<urlset\b[^>]*xmlns=["']https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9["'][^>]*>/i.test(
      trimmed,
    )
  ) {
    return { valid: false, reason: 'missing <urlset> with sitemaps.org namespace', locs: [] };
  }
  if (!/<\/urlset>\s*$/i.test(trimmed)) {
    return { valid: false, reason: 'missing closing </urlset>', locs: [] };
  }

  const openUrls = (trimmed.match(/<url\b[^>]*>/gi) || []).length;
  const closeUrls = (trimmed.match(/<\/url>/gi) || []).length;
  if (openUrls === 0 || openUrls !== closeUrls) {
    return {
      valid: false,
      reason: `unbalanced <url> tags (open=${openUrls}, close=${closeUrls})`,
      locs: [],
    };
  }

  const locs = [];
  const locRegex = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let m;
  while ((m = locRegex.exec(trimmed)) !== null) {
    const urlStr = decodeHtmlEntities(m[1]).trim();
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { valid: false, reason: `invalid URL protocol: ${urlStr}`, locs };
      }
      locs.push(urlStr);
    } catch {
      return { valid: false, reason: `malformed URL in <loc>: ${urlStr}`, locs };
    }
  }

  if (locs.length === 0) {
    return { valid: false, reason: 'no <loc> URLs found', locs };
  }
  return { valid: true, locs };
}

function validateRobotsTxt(content, expectedSitemap, reporter, labelPrefix) {
  const trimmed = String(content ?? '').trim();
  const isHtml = /^<!doctype\s+html|^<html\b/i.test(trimmed);
  reporter.check(
    trimmed.length > 0 && !isHtml,
    `${labelPrefix} non-empty plain text`,
    `${trimmed.length} bytes`,
    isHtml ? 'received HTML instead of robots.txt' : 'empty file',
  );
  reporter.check(
    /^User-agent:\s*\*/im.test(trimmed),
    `${labelPrefix} has User-agent: *`,
    'found',
    'missing User-agent: *',
  );
  const missingBots = REQUIRED_ROBOTS_BOTS.filter(
    (bot) => !new RegExp(`^User-agent:\\s*${bot}\\b`, 'im').test(trimmed),
  );
  reporter.check(
    missingBots.length === 0,
    `${labelPrefix} declares search & AI crawlers`,
    REQUIRED_ROBOTS_BOTS.join(', '),
    `missing: ${missingBots.join(', ')}`,
  );
  reporter.check(
    new RegExp(`^Sitemap:\\s*${escapeRegExp(expectedSitemap)}\\s*$`, 'im').test(trimmed),
    `${labelPrefix} Sitemap directive`,
    expectedSitemap,
    `expected Sitemap: ${expectedSitemap}`,
  );
}

function validateManifestJson(content, reporter, labelPrefix) {
  try {
    const data = JSON.parse(content);
    const hasName = typeof data.name === 'string' && data.name.trim().length > 0;
    const hasShort =
      typeof data.short_name === 'string' && data.short_name.trim().length > 0;
    const hasStart =
      typeof data.start_url === 'string' && data.start_url.trim().length > 0;
    const hasIcons = Array.isArray(data.icons) && data.icons.length > 0;
    reporter.check(
      hasName && hasShort && hasStart && hasIcons,
      `${labelPrefix} valid PWA manifest JSON`,
      `name="${data.name}", icons=${data.icons?.length ?? 0}`,
      `missing required fields (name=${hasName}, short_name=${hasShort}, start_url=${hasStart}, icons=${hasIcons})`,
    );
  } catch (err) {
    reporter.fail(
      `${labelPrefix} valid PWA manifest JSON`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

function validateOgAndTwitter(meta, expectedUrl, expectedImage, reporter, labelPrefix) {
  const missingOg = REQUIRED_OG_KEYS.filter((k) => !meta.getAny(k));
  reporter.check(
    missingOg.length === 0,
    `${labelPrefix} Open Graph meta tags`,
    `${REQUIRED_OG_KEYS.length} required og:* tags present`,
    `missing: ${missingOg.join(', ')}`,
  );

  const ogUrl = meta.getAny('og:url');
  reporter.check(
    ogUrl === expectedUrl,
    `${labelPrefix} og:url matches canonical`,
    ogUrl,
    `expected "${expectedUrl}", got "${ogUrl}"`,
  );

  const ogImage = meta.getAny('og:image');
  const ogWidth = meta.getAny('og:image:width');
  const ogHeight = meta.getAny('og:image:height');
  reporter.check(
    ogImage === expectedImage && ogWidth === '1200' && ogHeight === '630',
    `${labelPrefix} og:image 1200x630 card`,
    `${ogImage} (${ogWidth}x${ogHeight})`,
    `expected ${expectedImage} (1200x630), got ${ogImage} (${ogWidth}x${ogHeight})`,
  );

  const missingTwitter = REQUIRED_TWITTER_KEYS.filter((k) => !meta.getAny(k));
  const twitterCard = meta.getAny('twitter:card');
  const twitterImage = meta.getAny('twitter:image');
  reporter.check(
    missingTwitter.length === 0 &&
      twitterCard === 'summary_large_image' &&
      twitterImage === expectedImage,
    `${labelPrefix} Twitter Card meta tags`,
    `card=${twitterCard}`,
    `missing=[${missingTwitter.join(', ')}], card="${twitterCard}", image="${twitterImage}"`,
  );
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readTextIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

const MANGLED_CJK_AUTOLINK_REGEX =
  /\bhref=(["'])(https?:\/\/[^"']*(?:%E[0-9A-F]|%EF%BC)[^"']*)\1/gi;

function findMangledCjkAutolinks(html) {
  const matches = [];
  MANGLED_CJK_AUTOLINK_REGEX.lastIndex = 0;
  let m;
  while ((m = MANGLED_CJK_AUTOLINK_REGEX.exec(html)) !== null) {
    matches.push(m[2]);
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Privacy Gate (Local)
// ---------------------------------------------------------------------------

const ALLOWED_EXACT_HOSTS = new Set([
  'auvtv.bbroot.com',
  'auvbox.bbroot.com',
  'auvtv.ccwu.cc',
  'tvbox-web-87r.pages.dev',
  'docs.auvtv.ccwu.cc',
  'tvbox-web-docs.pages.dev',
  'schema.org',
  'www.w3.org',
  'www.sitemaps.org',
  'ogp.me',
  'localhost',
  '127.0.0.1',
]);

const PLACEHOLDER_HOSTS = new Set(['example.com', 'example.org', 'example.net']);

function isUrlAllowedForPrivacyGate(rawUrl, relPath) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  // Never allow punycode IDN third-party domains or public bare IPv4 streams
  if (host.includes('xn--')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host !== '127.0.0.1') return false;

  if (ALLOWED_EXACT_HOSTS.has(host)) return true;

  for (const ph of PLACEHOLDER_HOSTS) {
    if (host === ph || host.endsWith(`.${ph}`)) return true;
  }

  if (
    (host === 'github.com' || host === 'www.github.com') &&
    /^\/a1245582339\/AUV-TV(\/|$)/i.test(pathname)
  ) {
    return true;
  }

  if (
    (host === 'ko-fi.com' || host === 'www.ko-fi.com') &&
    /^\/zhipeng0216(\/|$)/i.test(pathname)
  ) {
    return true;
  }

  if (
    (host === 'www.google.com' || host === 'google.com') &&
    pathname.startsWith('/schemas/')
  ) {
    return true;
  }

  // Official Quark Netdisk per-installer single-file shares (never the revoked whole-folder share)
  if (
    host === 'pan.quark.cn' &&
    /^\/s\/[A-Za-z0-9]+$/.test(pathname) &&
    pathname.toLowerCase() !== '/s/bb4fcb8535cc'
  ) {
    return true;
  }

  // PostHog analytics UI host in VitePress theme script only
  if (
    host === 'us.posthog.com' &&
    relPath.replace(/\\/g, '/') === 'docs/.vitepress/theme/posthogDocs.ts'
  ) {
    return true;
  }

  return false;
}

function collectFilesRecursive(dirPath, filterFn, acc = []) {
  if (!fs.existsSync(dirPath)) return acc;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'cache' ||
        entry.name === 'assets'
      ) {
        continue;
      }
      collectFilesRecursive(full, filterFn, acc);
    } else if (entry.isFile() && filterFn(full)) {
      acc.push(full);
    }
  }
  return acc;
}

function runPrivacyGate(reporter) {
  reporter.section('Privacy Gate (Zero Third-Party Source URLs)');

  const textExts = new Set([
    '.md',
    '.txt',
    '.html',
    '.xml',
    '.ts',
    '.mts',
    '.js',
    '.mjs',
    '.vue',
    '.css',
    '.json',
    '.webmanifest',
  ]);

  const targetFiles = new Set();

  // Scan docs/ source files (skip docs/.vitepress/dist HTML/JS bundles, but DO check generated .md & llms*.txt)
  const docsDir = path.join(ROOT_DIR, 'docs');
  const docsDistDir = path.join(ROOT_DIR, 'docs/.vitepress/dist');
  for (const file of collectFilesRecursive(docsDir, (f) => {
    const ext = path.extname(f).toLowerCase();
    if (!textExts.has(ext)) return false;
    if (f.startsWith(docsDistDir + path.sep)) {
      return ext === '.md' || path.basename(f).startsWith('llms');
    }
    return true;
  })) {
    targetFiles.add(file);
  }

  // Scan public/llms*.txt, public/index.md, and root index.html
  for (const rel of [
    'public/llms.txt',
    'public/llms-full.txt',
    'public/index.md',
    'index.html',
  ]) {
    const full = path.join(ROOT_DIR, rel);
    if (fs.existsSync(full)) targetFiles.add(full);
  }

  // Stop at ASCII delimiters, template interpolations (`${`), and CJK punctuation
  // while still capturing IDN hostnames like `http://中文域名.com/path`
  const urlRegex =
    /https?:\/\/[^\s"'<>`)\]{}$，。；！？、：（）【】《》「」『』“”‘’|]+/gi;
  const violations = [];

  for (const file of [...targetFiles].sort()) {
    const relPath = path.relative(ROOT_DIR, file);
    const content = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = urlRegex.exec(content)) !== null) {
      const cleaned = m[0].replace(/[.,;:!?\\]+$/, '');
      if (!isUrlAllowedForPrivacyGate(cleaned, relPath)) {
        violations.push(`${relPath}: ${cleaned}`);
      }
    }
  }

  reporter.check(
    violations.length === 0,
    'Zero disallowed / real third-party source URLs in docs/, public/llms*.txt, public/index.md, index.html',
    `scanned ${targetFiles.size} files cleanly`,
    `found ${violations.length} violation(s): ${violations.slice(0, 5).join(' | ')}`,
  );
}

// ---------------------------------------------------------------------------
// Local Audit Mode
// ---------------------------------------------------------------------------

function auditLocalMainApp(reporter) {
  reporter.section('Local Main App Build (dist/)');
  const distDir = path.join(ROOT_DIR, 'dist');
  const indexHtmlPath = path.join(distDir, 'index.html');
  const html = readTextIfExists(indexHtmlPath);

  if (!reporter.check(html !== null, 'dist/index.html exists', indexHtmlPath, 'missing dist/index.html (run npm run build:web)')) {
    return;
  }

  const title = getTitle(html);
  const meta = getMetaMap(html);

  reporter.check(title.length > 0, 'dist/index.html <title>', title, 'empty <title>');

  const desc = meta.getName('description');
  reporter.check(
    desc.length >= 20,
    'dist/index.html <meta name="description">',
    `${desc.length} chars`,
    desc ? `too short (${desc.length} chars)` : 'missing',
  );

  const keywords = meta.getName('keywords');
  reporter.check(
    keywords.length > 0,
    'dist/index.html <meta name="keywords">',
    `${keywords.split(/[,，]/).length} terms`,
    'missing',
  );

  const robots = meta.getName('robots').toLowerCase();
  reporter.check(
    robots.includes('index') && robots.includes('follow'),
    'dist/index.html <meta name="robots">',
    robots,
    `expected index, follow; got "${robots}"`,
  );

  const applicableDevice = meta.getName('applicable-device').toLowerCase();
  reporter.check(
    applicableDevice.includes('pc') && applicableDevice.includes('mobile'),
    'dist/index.html <meta name="applicable-device">',
    applicableDevice,
    `expected pc,mobile; got "${applicableDevice}"`,
  );

  const canonicalLinks = getLinksByRel(html, 'canonical');
  const canonicalHref = canonicalLinks[0]?.href ?? '';
  reporter.check(
    canonicalHref === `${MAIN_CANONICAL}/`,
    'dist/index.html <link rel="canonical">',
    canonicalHref,
    `expected "${MAIN_CANONICAL}/", got "${canonicalHref}"`,
  );

  const manifestLinks = getLinksByRel(html, 'manifest');
  reporter.check(
    manifestLinks.length > 0 && Boolean(manifestLinks[0].href),
    'dist/index.html <link rel="manifest">',
    manifestLinks[0]?.href || '',
    'missing <link rel="manifest">',
  );

  validateOgAndTwitter(
    meta,
    `${MAIN_CANONICAL}/`,
    `${MAIN_CANONICAL}/og-card.png`,
    reporter,
    'dist/index.html',
  );

  // JSON-LD @graph
  const ld = extractJsonLd(html);
  reporter.check(
    ld.blocks.length > 0 && ld.errors.length === 0 && ld.hasGraph,
    'dist/index.html valid JSON-LD @graph',
    `${ld.nodes.length} graph entities`,
    ld.errors.length > 0
      ? `JSON parse error: ${ld.errors.join('; ')}`
      : 'missing JSON-LD @graph',
  );

  const hasOrg = getEntitiesByType(ld.nodes, 'Organization').length > 0;
  const hasWebSite = getEntitiesByType(ld.nodes, 'WebSite').length > 0;
  const hasApp =
    getEntitiesByType(ld.nodes, 'SoftwareApplication').length > 0 ||
    getEntitiesByType(ld.nodes, 'WebApplication').length > 0;
  const faqInfo = countValidFaqQuestions(ld.nodes);

  reporter.check(
    hasOrg && hasWebSite && hasApp && faqInfo.hasFaqPage && faqInfo.count >= 1,
    'dist/index.html JSON-LD entities (Organization, WebSite, Software/WebApplication, FAQPage)',
    `FAQ questions=${faqInfo.count}`,
    `Org=${hasOrg}, WebSite=${hasWebSite}, App=${hasApp}, FAQPage=${faqInfo.hasFaqPage} (q=${faqInfo.count})`,
  );

  // Non-empty crawlable semantic content inside #root with <h1>
  const rootInner = extractRootInnerHtml(html);
  const rootText = stripHtmlToText(rootInner || '');
  const h1Match = rootInner ? rootInner.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) : null;
  const h1Text = h1Match ? stripHtmlToText(h1Match[1]) : '';
  reporter.check(
    rootInner !== null && rootText.length >= 40 && h1Text.length > 0,
    'dist/index.html crawlable semantic content inside #root with <h1>',
    `h1="${h1Text}", text=${rootText.length} chars`,
    rootInner === null
      ? 'missing <div id="root">'
      : `h1="${h1Text}", textLen=${rootText.length}`,
  );

  // Static files in dist/
  const robotsTxt = readTextIfExists(path.join(distDir, 'robots.txt'));
  if (reporter.check(robotsTxt !== null, 'dist/robots.txt exists')) {
    validateRobotsTxt(robotsTxt, `${MAIN_CANONICAL}/sitemap.xml`, reporter, 'dist/robots.txt');
  }

  const sitemapXml = readTextIfExists(path.join(distDir, 'sitemap.xml'));
  if (reporter.check(sitemapXml !== null, 'dist/sitemap.xml exists')) {
    const sm = parseSitemapXml(sitemapXml);
    reporter.check(
      sm.valid && sm.locs.includes(`${MAIN_CANONICAL}/`),
      'dist/sitemap.xml valid XML containing main canonical',
      `${sm.locs.length} URL(s)`,
      sm.valid ? `missing ${MAIN_CANONICAL}/` : sm.reason,
    );
  }

  for (const [rel, minLen] of [
    ['llms.txt', 80],
    ['llms-full.txt', 200],
    ['index.md', 80],
  ]) {
    const content = readTextIfExists(path.join(distDir, rel));
    reporter.check(
      content !== null && content.trim().length >= minLen,
      `dist/${rel} exists & non-empty`,
      content ? `${content.trim().length} chars` : '',
      content === null ? 'missing' : `too short (${content.trim().length} chars)`,
    );
  }

  const ogPngPath = path.join(distDir, 'og-card.png');
  if (reporter.check(fs.existsSync(ogPngPath), 'dist/og-card.png exists')) {
    const dim = parsePngDimensions(fs.readFileSync(ogPngPath));
    reporter.check(
      dim.valid && dim.width === 1200 && dim.height === 630,
      'dist/og-card.png valid PNG 1200x630',
      dim.valid ? `${dim.width}x${dim.height}` : '',
      dim.valid ? `got ${dim.width}x${dim.height}` : dim.reason,
    );
  }

  const manifestTxt = readTextIfExists(path.join(distDir, 'site.webmanifest'));
  if (reporter.check(manifestTxt !== null, 'dist/site.webmanifest exists')) {
    validateManifestJson(manifestTxt, reporter, 'dist/site.webmanifest');
  }

  const keyFile = readTextIfExists(path.join(distDir, `${INDEXNOW_KEY}.txt`));
  reporter.check(
    keyFile !== null && keyFile.trim() === INDEXNOW_KEY,
    `dist/${INDEXNOW_KEY}.txt IndexNow verification file`,
    'exact key match',
    keyFile === null ? 'missing' : `unexpected content "${keyFile.trim()}"`,
  );

  const headersTxt = readTextIfExists(path.join(distDir, '_headers'));
  reporter.check(
    headersTxt !== null &&
      headersTxt.includes('immutable') &&
      /Content-Signal/i.test(headersTxt),
    'dist/_headers exists with immutable cache & Content-Signal',
    headersTxt ? `${headersTxt.trim().length} bytes` : '',
    headersTxt === null
      ? 'missing'
      : 'missing immutable caching or Content-Signal header rule',
  );
}

function auditLocalDocs(reporter) {
  reporter.section('Local Docs Build (docs/.vitepress/dist/)');
  const docsDist = path.join(ROOT_DIR, 'docs/.vitepress/dist');

  if (
    !reporter.check(
      fs.existsSync(docsDist),
      'docs/.vitepress/dist/ directory exists',
      docsDist,
      'missing docs/.vitepress/dist/ (run npm run docs:build)',
    )
  ) {
    return;
  }

  const seenTitles = new Map();
  const seenDescs = new Map();

  for (const page of DOCS_PAGES) {
    const htmlPath = path.join(docsDist, page.file);
    const html = readTextIfExists(htmlPath);
    if (!reporter.check(html !== null, `docs page ${page.file} exists`)) {
      continue;
    }

    const title = getTitle(html);
    const meta = getMetaMap(html);
    const desc = meta.getName('description');

    reporter.check(
      title.length > 0,
      `docs ${page.file} <title>`,
      title,
      'empty <title>',
    );
    if (title) {
      if (!seenTitles.has(title)) seenTitles.set(title, []);
      seenTitles.get(title).push(page.file);
    }

    reporter.check(
      desc.length >= 20,
      `docs ${page.file} <meta name="description">`,
      `${desc.length} chars`,
      desc ? `too short (${desc.length} chars)` : 'missing description',
    );
    if (desc) {
      if (!seenDescs.has(desc)) seenDescs.set(desc, []);
      seenDescs.get(desc).push(page.file);
    }

    const canonicalHref = getLinksByRel(html, 'canonical')[0]?.href ?? '';
    reporter.check(
      canonicalHref === page.canonical,
      `docs ${page.file} self-referencing canonical`,
      canonicalHref,
      `expected "${page.canonical}", got "${canonicalHref}"`,
    );

    const applicableDevice = meta.getName('applicable-device').toLowerCase();
    const keywords = meta.getName('keywords');
    const robots = meta.getName('robots').toLowerCase();
    reporter.check(
      applicableDevice.includes('pc') &&
        applicableDevice.includes('mobile') &&
        keywords.length > 0 &&
        robots.includes('index') &&
        robots.includes('follow'),
      `docs ${page.file} applicable-device + keywords + robots`,
      `device=${applicableDevice}, keywords=${keywords.split(/[,，]/).length} terms`,
      `device="${applicableDevice}", keywordsLen=${keywords.length}, robots="${robots}"`,
    );

    validateOgAndTwitter(
      meta,
      page.canonical,
      `${DOCS_CANONICAL}/og-card.png`,
      reporter,
      `docs ${page.file}`,
    );

    const ld = extractJsonLd(html);
    reporter.check(
      ld.blocks.length > 0 && ld.errors.length === 0 && ld.hasGraph,
      `docs ${page.file} valid JSON-LD @graph`,
      `${ld.nodes.length} entities`,
      ld.errors.length > 0
        ? `JSON parse error: ${ld.errors.join('; ')}`
        : 'missing JSON-LD @graph',
    );

    const hasOrg = getEntitiesByType(ld.nodes, 'Organization').length > 0;
    const hasWebSite = getEntitiesByType(ld.nodes, 'WebSite').length > 0;
    reporter.check(
      hasOrg && hasWebSite,
      `docs ${page.file} JSON-LD Organization + WebSite`,
      'ok',
      `Org=${hasOrg}, WebSite=${hasWebSite}`,
    );

    if (page.productIntent) {
      const hasSoftApp =
        getEntitiesByType(ld.nodes, 'SoftwareApplication').length > 0 ||
        getEntitiesByType(ld.nodes, 'WebApplication').length > 0;
      reporter.check(
        hasSoftApp,
        `docs ${page.file} JSON-LD SoftwareApplication (product-intent)`,
        'present',
        'missing SoftwareApplication',
      );
    }

    if (page.subpage) {
      const hasBreadcrumb = getEntitiesByType(ld.nodes, 'BreadcrumbList').length > 0;
      reporter.check(
        hasBreadcrumb,
        `docs ${page.file} JSON-LD BreadcrumbList (subpage)`,
        'present',
        'missing BreadcrumbList',
      );
    }

    if (page.minFaqCount > 0) {
      const faqInfo = countValidFaqQuestions(ld.nodes);
      reporter.check(
        faqInfo.hasFaqPage && faqInfo.count >= page.minFaqCount,
        `docs ${page.file} JSON-LD FAQPage (>= ${page.minFaqCount} questions)`,
        `${faqInfo.count} questions`,
        `hasFaqPage=${faqInfo.hasFaqPage}, count=${faqInfo.count}`,
      );
    }
  }

  // Uniqueness checks across indexable docs pages
  const dupTitles = [...seenTitles.entries()].filter(([, files]) => files.length > 1);
  reporter.check(
    dupTitles.length === 0 && seenTitles.size === DOCS_PAGES.length,
    'docs unique <title> across all 7 indexable pages',
    `${seenTitles.size} unique titles`,
    dupTitles.length > 0
      ? `duplicate titles: ${dupTitles.map(([t, fs]) => `"${t}" in [${fs.join(', ')}]`).join('; ')}`
      : `expected ${DOCS_PAGES.length} titles, found ${seenTitles.size}`,
  );

  const dupDescs = [...seenDescs.entries()].filter(([, files]) => files.length > 1);
  reporter.check(
    dupDescs.length === 0 && seenDescs.size === DOCS_PAGES.length,
    'docs unique <meta name="description"> across all 7 indexable pages',
    `${seenDescs.size} unique descriptions`,
    dupDescs.length > 0
      ? `duplicate descriptions in: ${dupDescs.map(([, fs]) => `[${fs.join(', ')}]`).join('; ')}`
      : `expected ${DOCS_PAGES.length} descriptions, found ${seenDescs.size}`,
  );

  // Regression guard: zero mangled CJK autolinks across every built HTML file in docs/.vitepress/dist/
  const allDocsHtmlFiles = collectFilesRecursive(
    docsDist,
    (f) => path.extname(f).toLowerCase() === '.html',
  ).sort();
  const mangledAutolinks = [];
  for (const htmlFile of allDocsHtmlFiles) {
    const rel = path.relative(docsDist, htmlFile).replace(/\\/g, '/');
    const html = readTextIfExists(htmlFile) || '';
    for (const href of findMangledCjkAutolinks(html)) {
      mangledAutolinks.push(`${rel}: ${href.slice(0, 120)}`);
    }
  }
  reporter.check(
    allDocsHtmlFiles.length > 0 && mangledAutolinks.length === 0,
    'docs zero mangled CJK autolinks across all built HTML files',
    `scanned ${allDocsHtmlFiles.length} HTML files cleanly`,
    allDocsHtmlFiles.length === 0
      ? 'no HTML files found in docs/.vitepress/dist/'
      : `found ${mangledAutolinks.length} mangled href(s): ${mangledAutolinks.slice(0, 5).join(' | ')}`,
  );

  // 404.html check
  const html404 = readTextIfExists(path.join(docsDist, '404.html'));
  if (reporter.check(html404 !== null, 'docs 404.html exists')) {
    const robots404 = getMetaMap(html404).getAllNames('robots').join(',').toLowerCase();
    reporter.check(
      robots404.includes('noindex'),
      'docs 404.html has <meta name="robots" content="noindex...">',
      robots404,
      `got "${robots404 || '(missing)'}"`,
    );
  }

  // Docs sitemap.xml
  const sitemapXml = readTextIfExists(path.join(docsDist, 'sitemap.xml'));
  if (reporter.check(sitemapXml !== null, 'docs sitemap.xml exists')) {
    const sm = parseSitemapXml(sitemapXml);
    const missingUrls = DOCS_PAGES.map((p) => p.canonical).filter(
      (u) => !sm.locs.includes(u),
    );
    const has404InSitemap = sm.locs.some((u) => /\/404(\.html)?$/i.test(u));
    reporter.check(
      sm.valid && missingUrls.length === 0 && !has404InSitemap,
      'docs sitemap.xml valid XML covering all 7 pages (excluding 404)',
      `${sm.locs.length} URLs`,
      !sm.valid
        ? sm.reason
        : `missing=[${missingUrls.join(', ')}], has404=${has404InSitemap}`,
    );
  }

  // Docs robots.txt
  const robotsTxt = readTextIfExists(path.join(docsDist, 'robots.txt'));
  if (reporter.check(robotsTxt !== null, 'docs robots.txt exists')) {
    validateRobotsTxt(robotsTxt, `${DOCS_CANONICAL}/sitemap.xml`, reporter, 'docs robots.txt');
  }

  // Docs llms.txt & llms-full.txt
  const llmsTxt = readTextIfExists(path.join(docsDist, 'llms.txt'));
  reporter.check(
    llmsTxt !== null &&
      llmsTxt.trim().length >= 100 &&
      llmsTxt.includes('docs.auvtv.ccwu.cc'),
    'docs llms.txt exists & non-empty',
    llmsTxt ? `${llmsTxt.trim().length} chars` : '',
    llmsTxt === null ? 'missing' : 'too short or missing docs domain',
  );

  const llmsFull = readTextIfExists(path.join(docsDist, 'llms-full.txt'));
  reporter.check(
    llmsFull !== null && llmsFull.trim().length >= 500,
    'docs llms-full.txt exists & non-empty',
    llmsFull ? `${llmsFull.trim().length} chars` : '',
    llmsFull === null ? 'missing' : `too short (${llmsFull.trim().length} chars)`,
  );

  // Per-page .md shadow files
  for (const page of DOCS_PAGES) {
    const mdContent = readTextIfExists(path.join(docsDist, page.mdFile));
    const hasRawVue = mdContent ? /<SupportSection\b/i.test(mdContent) : false;
    reporter.check(
      mdContent !== null && mdContent.trim().length >= 50 && !hasRawVue,
      `docs shadow Markdown ${page.mdFile}`,
      mdContent ? `${mdContent.trim().length} chars` : '',
      mdContent === null
        ? 'missing'
        : hasRawVue
          ? 'contains unstripped <SupportSection> Vue tag'
          : `too short (${mdContent.trim().length} chars)`,
    );
  }

  // Docs og-card.png (1200x630)
  const ogPngPath = path.join(docsDist, 'og-card.png');
  if (reporter.check(fs.existsSync(ogPngPath), 'docs og-card.png exists')) {
    const dim = parsePngDimensions(fs.readFileSync(ogPngPath));
    reporter.check(
      dim.valid && dim.width === 1200 && dim.height === 630,
      'docs og-card.png valid PNG 1200x630',
      dim.valid ? `${dim.width}x${dim.height}` : '',
      dim.valid ? `got ${dim.width}x${dim.height}` : dim.reason,
    );
  }

  // Docs site.webmanifest
  const manifestTxt = readTextIfExists(path.join(docsDist, 'site.webmanifest'));
  if (reporter.check(manifestTxt !== null, 'docs site.webmanifest exists')) {
    validateManifestJson(manifestTxt, reporter, 'docs site.webmanifest');
  }

  // Docs IndexNow key file
  const keyTxt = readTextIfExists(path.join(docsDist, `${INDEXNOW_KEY}.txt`));
  reporter.check(
    keyTxt !== null && keyTxt.trim() === INDEXNOW_KEY,
    `docs ${INDEXNOW_KEY}.txt IndexNow verification file`,
    'exact key match',
    keyTxt === null ? 'missing' : `unexpected content "${keyTxt.trim()}"`,
  );

  // Docs _worker.js
  const workerJs = readTextIfExists(path.join(docsDist, '_worker.js'));
  reporter.check(
    workerJs !== null &&
      workerJs.trim().length >= 100 &&
      workerJs.includes('tvbox-web-docs.pages.dev') &&
      workerJs.includes('text/markdown'),
    'docs _worker.js exists with pages.dev redirect & markdown negotiation',
    workerJs ? `${workerJs.trim().length} bytes` : '',
    workerJs === null
      ? 'missing'
      : 'missing expected redirect or text/markdown negotiation logic',
  );
}

// ---------------------------------------------------------------------------
// Live Production Audit Mode (--live)
// ---------------------------------------------------------------------------

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      ...options,
      headers: {
        'User-Agent': USER_AGENT,
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    return {
      ok: true,
      status: res.status,
      headers: res.headers,
      buffer,
      text: buffer.toString('utf8'),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function auditLiveMainApp(reporter, timeoutMs) {
  reporter.section(`Live Main App (${MAIN_CANONICAL})`);

  // 1. Primary landing HTML
  const home = await fetchWithTimeout(`${MAIN_CANONICAL}/`, {
    headers: { Accept: 'text/html,application/xhtml+xml,*/*' },
  }, timeoutMs);
  if (
    reporter.check(
      home.ok && home.status === 200 && (home.headers.get('content-type') || '').includes('text/html'),
      `GET ${MAIN_CANONICAL}/ -> HTTP 200 text/html`,
      home.ok ? `status=${home.status}, ${home.buffer.length}B` : '',
      home.ok
        ? `status=${home.status}, content-type=${home.headers.get('content-type')}`
        : home.error,
    )
  ) {
    const html = home.text;
    const title = getTitle(html);
    const meta = getMetaMap(html);
    const canonicalHref = getLinksByRel(html, 'canonical')[0]?.href ?? '';
    const ld = extractJsonLd(html);
    const rootInner = extractRootInnerHtml(html);
    const rootText = stripHtmlToText(rootInner || '');
    const hasH1 = Boolean(rootInner && /<h1\b[^>]*>[\s\S]*?<\/h1>/i.test(rootInner));
    const contentSignal = home.headers.get('content-signal') || '';

    reporter.check(
      title.length > 0 && meta.getName('description').length >= 20,
      'Live main / title + description',
      title,
      `title="${title}", descLen=${meta.getName('description').length}`,
    );
    reporter.check(
      canonicalHref === `${MAIN_CANONICAL}/`,
      'Live main / canonical link',
      canonicalHref,
      `expected "${MAIN_CANONICAL}/", got "${canonicalHref}"`,
    );
    reporter.check(
      contentSignal.includes('search=yes') && contentSignal.includes('ai-input=yes'),
      'Live main / Content-Signal header',
      contentSignal,
      `got "${contentSignal || '(missing)'}"`,
    );
    validateOgAndTwitter(
      meta,
      `${MAIN_CANONICAL}/`,
      `${MAIN_CANONICAL}/og-card.png`,
      reporter,
      'Live main /',
    );

    const hasOrg = getEntitiesByType(ld.nodes, 'Organization').length > 0;
    const hasWebSite = getEntitiesByType(ld.nodes, 'WebSite').length > 0;
    const hasApp =
      getEntitiesByType(ld.nodes, 'SoftwareApplication').length > 0 ||
      getEntitiesByType(ld.nodes, 'WebApplication').length > 0;
    const faqInfo = countValidFaqQuestions(ld.nodes);
    reporter.check(
      ld.errors.length === 0 && ld.hasGraph && hasOrg && hasWebSite && hasApp && faqInfo.hasFaqPage,
      'Live main / JSON-LD @graph (Organization, WebSite, App, FAQPage)',
      `${ld.nodes.length} entities, ${faqInfo.count} FAQ(s)`,
      `errors=${ld.errors.length}, graph=${ld.hasGraph}, Org=${hasOrg}, WebSite=${hasWebSite}, App=${hasApp}, FAQ=${faqInfo.hasFaqPage}`,
    );
    reporter.check(
      rootText.length >= 40 && hasH1,
      'Live main / crawlable #root semantic shell with <h1>',
      `${rootText.length} chars`,
      `textLen=${rootText.length}, hasH1=${hasH1}`,
    );

    // Probe hashed /assets/*.js immutable cache
    const assetMatch = html.match(/(?:src|href)=["'](\/assets\/[^"']+\.js)["']/i);
    if (assetMatch) {
      const assetUrl = `${MAIN_CANONICAL}${assetMatch[1]}`;
      let assetRes = await fetchWithTimeout(assetUrl, { method: 'HEAD' }, timeoutMs);
      if (assetRes.ok && assetRes.status === 405) {
        assetRes = await fetchWithTimeout(
          assetUrl,
          { headers: { Range: 'bytes=0-0' } },
          timeoutMs,
        );
      }
      const cc = assetRes.ok ? assetRes.headers.get('cache-control') || '' : '';
      reporter.check(
        assetRes.ok &&
          (assetRes.status === 200 || assetRes.status === 206) &&
          /immutable/i.test(cc),
        `Live main ${assetMatch[1]} immutable Cache-Control`,
        cc,
        assetRes.ok ? `status=${assetRes.status}, cache-control="${cc}"` : assetRes.error,
      );
    } else {
      reporter.fail('Live main /assets/*.js discovery', 'no /assets/*.js found in HTML');
    }
  }

  // 2. Static SEO & GEO endpoints on primary main domain
  const robotsRes = await fetchWithTimeout(`${MAIN_CANONICAL}/robots.txt`, {}, timeoutMs);
  if (
    reporter.check(
      robotsRes.ok &&
        robotsRes.status === 200 &&
        (robotsRes.headers.get('content-type') || '').includes('text/plain'),
      `GET ${MAIN_CANONICAL}/robots.txt -> 200 text/plain`,
      robotsRes.ok ? robotsRes.headers.get('content-type') || '' : '',
      robotsRes.ok
        ? `status=${robotsRes.status}, ct=${robotsRes.headers.get('content-type')}`
        : robotsRes.error,
    )
  ) {
    validateRobotsTxt(
      robotsRes.text,
      `${MAIN_CANONICAL}/sitemap.xml`,
      reporter,
      'Live main /robots.txt',
    );
  }

  const smRes = await fetchWithTimeout(`${MAIN_CANONICAL}/sitemap.xml`, {}, timeoutMs);
  if (
    reporter.check(
      smRes.ok && smRes.status === 200,
      `GET ${MAIN_CANONICAL}/sitemap.xml -> 200`,
      smRes.ok ? `${smRes.buffer.length}B` : '',
      smRes.ok ? `status=${smRes.status}` : smRes.error,
    )
  ) {
    const sm = parseSitemapXml(smRes.text);
    reporter.check(
      sm.valid && sm.locs.includes(`${MAIN_CANONICAL}/`),
      'Live main /sitemap.xml valid XML',
      `${sm.locs.length} URL(s)`,
      sm.valid ? `missing ${MAIN_CANONICAL}/` : sm.reason,
    );
  }

  for (const mdPath of ['/llms.txt', '/llms-full.txt']) {
    const res = await fetchWithTimeout(`${MAIN_CANONICAL}${mdPath}`, {}, timeoutMs);
    const ct = res.ok ? res.headers.get('content-type') || '' : '';
    const isHtml = res.ok && /^<!doctype\s+html|^<html\b/i.test(res.text.trim());
    reporter.check(
      res.ok && res.status === 200 && ct.includes('text/markdown') && !isHtml && res.text.trim().length > 80,
      `GET ${MAIN_CANONICAL}${mdPath} -> 200 text/markdown`,
      res.ok ? `${ct}, ${res.text.trim().length} chars` : '',
      res.ok ? `status=${res.status}, ct="${ct}", isHtml=${isHtml}` : res.error,
    );
  }

  const ogRes = await fetchWithTimeout(`${MAIN_CANONICAL}/og-card.png`, {}, timeoutMs);
  if (
    reporter.check(
      ogRes.ok &&
        ogRes.status === 200 &&
        (ogRes.headers.get('content-type') || '').includes('image/png'),
      `GET ${MAIN_CANONICAL}/og-card.png -> 200 image/png`,
      ogRes.ok ? `${ogRes.buffer.length}B` : '',
      ogRes.ok
        ? `status=${ogRes.status}, ct=${ogRes.headers.get('content-type')}`
        : ogRes.error,
    )
  ) {
    const dim = parsePngDimensions(ogRes.buffer);
    reporter.check(
      dim.valid && dim.width === 1200 && dim.height === 630,
      'Live main /og-card.png dimensions 1200x630',
      dim.valid ? `${dim.width}x${dim.height}` : '',
      dim.valid ? `got ${dim.width}x${dim.height}` : dim.reason,
    );
  }

  const manifestRes = await fetchWithTimeout(`${MAIN_CANONICAL}/site.webmanifest`, {}, timeoutMs);
  if (
    reporter.check(
      manifestRes.ok && manifestRes.status === 200,
      `GET ${MAIN_CANONICAL}/site.webmanifest -> 200`,
      manifestRes.ok ? manifestRes.headers.get('content-type') || '' : '',
      manifestRes.ok ? `status=${manifestRes.status}` : manifestRes.error,
    )
  ) {
    validateManifestJson(manifestRes.text, reporter, 'Live main /site.webmanifest');
  }

  const keyRes = await fetchWithTimeout(`${MAIN_CANONICAL}/${INDEXNOW_KEY}.txt`, {}, timeoutMs);
  reporter.check(
    keyRes.ok && keyRes.status === 200 && keyRes.text.trim() === INDEXNOW_KEY,
    `GET ${MAIN_CANONICAL}/${INDEXNOW_KEY}.txt -> exact IndexNow key`,
    'matched',
    keyRes.ok ? `status=${keyRes.status}, body="${keyRes.text.trim().slice(0, 60)}"` : keyRes.error,
  );

  // 3. Accept: text/markdown negotiation on /
  const mdNeg = await fetchWithTimeout(
    `${MAIN_CANONICAL}/`,
    { headers: { Accept: 'text/markdown, text/plain;q=0.9, */*;q=0.1' } },
    timeoutMs,
  );
  const mdNegCt = mdNeg.ok ? mdNeg.headers.get('content-type') || '' : '';
  const mdNegVary = mdNeg.ok ? mdNeg.headers.get('vary') || '' : '';
  const mdNegIsHtml = mdNeg.ok && /^<!doctype\s+html|^<html\b/i.test(mdNeg.text.trim());
  reporter.check(
    mdNeg.ok &&
      mdNeg.status === 200 &&
      mdNegCt.includes('text/markdown') &&
      /\bAccept\b/i.test(mdNegVary) &&
      !mdNegIsHtml &&
      mdNeg.text.trim().length > 80,
    `GET ${MAIN_CANONICAL}/ (Accept: text/markdown) -> Markdown + Vary: Accept`,
    mdNeg.ok ? `ct="${mdNegCt}", vary="${mdNegVary}", ${mdNeg.text.trim().length} chars` : '',
    mdNeg.ok
      ? `status=${mdNeg.status}, ct="${mdNegCt}", vary="${mdNegVary}", isHtml=${mdNegIsHtml}`
      : mdNeg.error,
  );

  // 4. /admin noindex
  const adminRes = await fetchWithTimeout(`${MAIN_CANONICAL}/admin`, {}, timeoutMs);
  const adminXRobots = adminRes.ok
    ? (adminRes.headers.get('x-robots-tag') || '').toLowerCase()
    : '';
  reporter.check(
    adminRes.ok && adminRes.status === 200 && adminXRobots.includes('noindex'),
    `GET ${MAIN_CANONICAL}/admin -> 200 + X-Robots-Tag: noindex`,
    adminXRobots,
    adminRes.ok ? `status=${adminRes.status}, x-robots-tag="${adminXRobots}"` : adminRes.error,
  );

  // 5. Real 404 + noindex on nonexistent probe
  const probeRes = await fetchWithTimeout(
    `${MAIN_CANONICAL}/nonexistent-seo-404-probe`,
    {},
    timeoutMs,
  );
  const probeXRobots = probeRes.ok
    ? (probeRes.headers.get('x-robots-tag') || '').toLowerCase()
    : '';
  const probeMetaRobots = probeRes.ok
    ? getMetaMap(probeRes.text).getAllNames('robots').join(',').toLowerCase()
    : '';
  reporter.check(
    probeRes.ok &&
      probeRes.status === 404 &&
      (probeXRobots.includes('noindex') || probeMetaRobots.includes('noindex')),
    `GET ${MAIN_CANONICAL}/nonexistent-seo-404-probe -> HTTP 404 + noindex`,
    `x-robots-tag="${probeXRobots}"`,
    probeRes.ok
      ? `status=${probeRes.status}, x-robots-tag="${probeXRobots}", meta-robots="${probeMetaRobots}"`
      : probeRes.error,
  );
}

async function auditLiveBackupMirrors(reporter, timeoutMs) {
  reporter.section('Live Backup Mirrors (200 Working + noindex + Canonical Link Header)');

  for (const mirror of BACKUP_MIRRORS) {
    const res = await fetchWithTimeout(`${mirror}/`, {
      headers: { Accept: 'text/html,application/xhtml+xml,*/*' },
    }, timeoutMs);
    if (!res.ok) {
      reporter.fail(`GET ${mirror}/`, res.error);
      continue;
    }

    const xRobots = (res.headers.get('x-robots-tag') || '').toLowerCase();
    const linkHeader = res.headers.get('link') || '';
    const hasCanonicalLink =
      linkHeader.includes(`<${MAIN_CANONICAL}/>`) &&
      /rel=["']?canonical["']?/i.test(linkHeader);

    reporter.check(
      res.status === 200,
      `${mirror}/ returns HTTP 200 (no redirect, working for users)`,
      `status=${res.status}`,
      `expected 200, got ${res.status} (location=${res.headers.get('location') || 'none'})`,
    );
    reporter.check(
      xRobots.includes('noindex'),
      `${mirror}/ X-Robots-Tag includes noindex`,
      xRobots,
      `got "${xRobots || '(missing)'}"`,
    );
    reporter.check(
      hasCanonicalLink,
      `${mirror}/ Link header canonical -> ${MAIN_CANONICAL}/`,
      linkHeader,
      `got "${linkHeader || '(missing)'}"`,
    );
  }
}

async function auditLiveDocs(reporter, timeoutMs) {
  reporter.section(`Live Docs Site (${DOCS_CANONICAL} & ${DOCS_PAGES_DEV})`);

  // 1. robots.txt
  const robotsRes = await fetchWithTimeout(`${DOCS_CANONICAL}/robots.txt`, {}, timeoutMs);
  if (
    reporter.check(
      robotsRes.ok &&
        robotsRes.status === 200 &&
        (robotsRes.headers.get('content-type') || '').includes('text/plain'),
      `GET ${DOCS_CANONICAL}/robots.txt -> 200 text/plain`,
      robotsRes.ok ? robotsRes.headers.get('content-type') || '' : '',
      robotsRes.ok
        ? `status=${robotsRes.status}, ct=${robotsRes.headers.get('content-type')}`
        : robotsRes.error,
    )
  ) {
    validateRobotsTxt(
      robotsRes.text,
      `${DOCS_CANONICAL}/sitemap.xml`,
      reporter,
      'Live docs /robots.txt',
    );
  }

  // 2. sitemap.xml & crawl EVERY <loc> URL
  const smRes = await fetchWithTimeout(`${DOCS_CANONICAL}/sitemap.xml`, {}, timeoutMs);
  let sitemapUrls = [];
  if (
    reporter.check(
      smRes.ok && smRes.status === 200,
      `GET ${DOCS_CANONICAL}/sitemap.xml -> 200`,
      smRes.ok ? `${smRes.buffer.length}B` : '',
      smRes.ok ? `status=${smRes.status}` : smRes.error,
    )
  ) {
    const sm = parseSitemapXml(smRes.text);
    reporter.check(
      sm.valid && sm.locs.length >= DOCS_PAGES.length,
      'Live docs /sitemap.xml valid XML',
      `${sm.locs.length} URL(s)`,
      sm.valid ? `expected >= ${DOCS_PAGES.length} URLs, got ${sm.locs.length}` : sm.reason,
    );
    if (sm.valid) sitemapUrls = sm.locs;
  }

  // Ensure home `/` is checked even if sitemap failed
  const urlsToAudit = sitemapUrls.length > 0 ? sitemapUrls : [`${DOCS_CANONICAL}/`];
  const seenTitles = new Map();
  const seenDescs = new Map();

  for (const url of urlsToAudit) {
    const res = await fetchWithTimeout(
      url,
      { headers: { Accept: 'text/html,application/xhtml+xml,*/*' } },
      timeoutMs,
    );
    if (!res.ok) {
      reporter.fail(`GET ${url}`, res.error);
      continue;
    }
    const ct = res.headers.get('content-type') || '';
    const cs = res.headers.get('content-signal') || '';
    if (
      !reporter.check(
        res.status === 200 && ct.includes('text/html'),
        `GET ${url} -> 200 text/html`,
        `${res.buffer.length}B`,
        `status=${res.status}, ct="${ct}"`,
      )
    ) {
      continue;
    }

    const html = res.text;
    const title = getTitle(html);
    const meta = getMetaMap(html);
    const desc = meta.getName('description');
    const canonical = getLinksByRel(html, 'canonical')[0]?.href ?? '';
    const ld = extractJsonLd(html);

    if (title) {
      if (!seenTitles.has(title)) seenTitles.set(title, []);
      seenTitles.get(title).push(url);
    }
    if (desc) {
      if (!seenDescs.has(desc)) seenDescs.set(desc, []);
      seenDescs.get(desc).push(url);
    }

    reporter.check(
      canonical === url,
      `Live docs ${url} canonical`,
      canonical,
      `expected "${url}", got "${canonical}"`,
    );
    reporter.check(
      cs.includes('search=yes') && cs.includes('ai-input=yes'),
      `Live docs ${url} Content-Signal header`,
      cs,
      `got "${cs || '(missing)'}"`,
    );
    validateOgAndTwitter(
      meta,
      url,
      `${DOCS_CANONICAL}/og-card.png`,
      reporter,
      `Live docs ${url}`,
    );

    const hasOrg = getEntitiesByType(ld.nodes, 'Organization').length > 0;
    const hasWebSite = getEntitiesByType(ld.nodes, 'WebSite').length > 0;
    const isSubpage = new URL(url).pathname !== '/';
    const hasBreadcrumb = getEntitiesByType(ld.nodes, 'BreadcrumbList').length > 0;
    const isProductIntent = PRODUCT_INTENT_DOCS_URLS.has(url);
    const hasApp =
      getEntitiesByType(ld.nodes, 'SoftwareApplication').length > 0 ||
      getEntitiesByType(ld.nodes, 'WebApplication').length > 0;
    const isFaq = new URL(url).pathname === '/guide/faq';
    const faqInfo = countValidFaqQuestions(ld.nodes);

    const ldOk =
      ld.errors.length === 0 &&
      ld.hasGraph &&
      hasOrg &&
      hasWebSite &&
      (!isSubpage || hasBreadcrumb) &&
      (!isProductIntent || hasApp) &&
      (!isFaq || (faqInfo.hasFaqPage && faqInfo.count >= 8));

    reporter.check(
      ldOk,
      `Live docs ${url} JSON-LD @graph`,
      `${ld.nodes.length} entities${isFaq ? `, ${faqInfo.count} FAQ(s)` : ''}`,
      `errors=${ld.errors.length}, graph=${ld.hasGraph}, Org=${hasOrg}, WebSite=${hasWebSite}, Breadcrumb=${hasBreadcrumb}, App=${hasApp}, FAQ=${faqInfo.count}`,
    );

    const mangledLiveHrefs = findMangledCjkAutolinks(html);
    reporter.check(
      mangledLiveHrefs.length === 0,
      `Live docs ${url} zero mangled CJK autolinks`,
      'clean',
      `found ${mangledLiveHrefs.length} mangled href(s): ${mangledLiveHrefs.slice(0, 3).map((h) => h.slice(0, 120)).join(' | ')}`,
    );
  }

  if (urlsToAudit.length > 1) {
    const dupDescs = [...seenDescs.entries()].filter(([, us]) => us.length > 1);
    reporter.check(
      dupDescs.length === 0 && seenDescs.size === urlsToAudit.length,
      'Live docs unique meta descriptions across all sitemap URLs',
      `${seenDescs.size} unique`,
      `duplicates: ${dupDescs.map(([, us]) => `[${us.join(', ')}]`).join('; ')}`,
    );
  }

  // 3. Docs llms.txt, llms-full.txt, og-card.png, site.webmanifest, IndexNow key
  for (const mdPath of ['/llms.txt', '/llms-full.txt']) {
    const res = await fetchWithTimeout(`${DOCS_CANONICAL}${mdPath}`, {}, timeoutMs);
    const ct = res.ok ? res.headers.get('content-type') || '' : '';
    const isHtml = res.ok && /^<!doctype\s+html|^<html\b/i.test(res.text.trim());
    reporter.check(
      res.ok && res.status === 200 && ct.includes('text/markdown') && !isHtml && res.text.trim().length > 100,
      `GET ${DOCS_CANONICAL}${mdPath} -> 200 text/markdown`,
      res.ok ? `${ct}, ${res.text.trim().length} chars` : '',
      res.ok ? `status=${res.status}, ct="${ct}", isHtml=${isHtml}` : res.error,
    );
  }

  const ogRes = await fetchWithTimeout(`${DOCS_CANONICAL}/og-card.png`, {}, timeoutMs);
  if (
    reporter.check(
      ogRes.ok &&
        ogRes.status === 200 &&
        (ogRes.headers.get('content-type') || '').includes('image/png'),
      `GET ${DOCS_CANONICAL}/og-card.png -> 200 image/png`,
      ogRes.ok ? `${ogRes.buffer.length}B` : '',
      ogRes.ok
        ? `status=${ogRes.status}, ct=${ogRes.headers.get('content-type')}`
        : ogRes.error,
    )
  ) {
    const dim = parsePngDimensions(ogRes.buffer);
    reporter.check(
      dim.valid && dim.width === 1200 && dim.height === 630,
      'Live docs /og-card.png dimensions 1200x630',
      dim.valid ? `${dim.width}x${dim.height}` : '',
      dim.valid ? `got ${dim.width}x${dim.height}` : dim.reason,
    );
  }

  const manifestRes = await fetchWithTimeout(`${DOCS_CANONICAL}/site.webmanifest`, {}, timeoutMs);
  if (
    reporter.check(
      manifestRes.ok && manifestRes.status === 200,
      `GET ${DOCS_CANONICAL}/site.webmanifest -> 200`,
      manifestRes.ok ? manifestRes.headers.get('content-type') || '' : '',
      manifestRes.ok ? `status=${manifestRes.status}` : manifestRes.error,
    )
  ) {
    validateManifestJson(manifestRes.text, reporter, 'Live docs /site.webmanifest');
  }

  const keyRes = await fetchWithTimeout(`${DOCS_CANONICAL}/${INDEXNOW_KEY}.txt`, {}, timeoutMs);
  reporter.check(
    keyRes.ok && keyRes.status === 200 && keyRes.text.trim() === INDEXNOW_KEY,
    `GET ${DOCS_CANONICAL}/${INDEXNOW_KEY}.txt -> exact IndexNow key`,
    'matched',
    keyRes.ok ? `status=${keyRes.status}, body="${keyRes.text.trim().slice(0, 60)}"` : keyRes.error,
  );

  // 4. Accept: text/markdown negotiation on / and /guide/faq
  for (const mdRoute of ['/', '/guide/faq']) {
    const res = await fetchWithTimeout(
      `${DOCS_CANONICAL}${mdRoute}`,
      { headers: { Accept: 'text/markdown, text/plain;q=0.9, */*;q=0.1' } },
      timeoutMs,
    );
    const ct = res.ok ? res.headers.get('content-type') || '' : '';
    const vary = res.ok ? res.headers.get('vary') || '' : '';
    const isHtml = res.ok && /^<!doctype\s+html|^<html\b/i.test(res.text.trim());
    reporter.check(
      res.ok &&
        res.status === 200 &&
        ct.includes('text/markdown') &&
        /\bAccept\b/i.test(vary) &&
        !isHtml &&
        res.text.trim().length > 80,
      `GET ${DOCS_CANONICAL}${mdRoute} (Accept: text/markdown) -> text/markdown + Vary: Accept`,
      res.ok ? `ct="${ct}", vary="${vary}", ${res.text.trim().length} chars` : '',
      res.ok
        ? `status=${res.status}, ct="${ct}", vary="${vary}", isHtml=${isHtml}`
        : res.error,
    );
  }

  // 5. Real 404 + noindex on nonexistent probe
  const probeRes = await fetchWithTimeout(
    `${DOCS_CANONICAL}/nonexistent-seo-404-probe`,
    {},
    timeoutMs,
  );
  const probeXRobots = probeRes.ok
    ? (probeRes.headers.get('x-robots-tag') || '').toLowerCase()
    : '';
  const probeMetaRobots = probeRes.ok
    ? getMetaMap(probeRes.text).getAllNames('robots').join(',').toLowerCase()
    : '';
  reporter.check(
    probeRes.ok &&
      probeRes.status === 404 &&
      (probeXRobots.includes('noindex') || probeMetaRobots.includes('noindex')),
    `GET ${DOCS_CANONICAL}/nonexistent-seo-404-probe -> HTTP 404 + noindex`,
    `x-robots-tag="${probeXRobots}", meta-robots="${probeMetaRobots}"`,
    probeRes.ok
      ? `status=${probeRes.status}, x-robots-tag="${probeXRobots}", meta-robots="${probeMetaRobots}"`
      : probeRes.error,
  );

  // 6. tvbox-web-docs.pages.dev -> 301 redirect to https://docs.auvtv.ccwu.cc/ with X-Robots-Tag: noindex
  const pagesDevRes = await fetchWithTimeout(`${DOCS_PAGES_DEV}/`, {}, timeoutMs);
  if (pagesDevRes.ok) {
    const loc = pagesDevRes.headers.get('location') || '';
    const xRobots = (pagesDevRes.headers.get('x-robots-tag') || '').toLowerCase();
    reporter.check(
      pagesDevRes.status === 301 && loc === `${DOCS_CANONICAL}/`,
      `GET ${DOCS_PAGES_DEV}/ -> 301 redirect to ${DOCS_CANONICAL}/`,
      `status=${pagesDevRes.status}, location=${loc}`,
      `status=${pagesDevRes.status}, location="${loc}"`,
    );
    reporter.check(
      xRobots.includes('noindex'),
      `GET ${DOCS_PAGES_DEV}/ X-Robots-Tag includes noindex`,
      xRobots,
      `got "${xRobots || '(missing)'}"`,
    );
  } else {
    reporter.fail(`GET ${DOCS_PAGES_DEV}/`, pagesDevRes.error);
  }
}

// ---------------------------------------------------------------------------
// CLI Entry Point
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  let live = false;
  let timeoutMs = 15000;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--live') {
      live = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--timeout' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
      i += 1;
    } else if (arg.startsWith('--timeout=')) {
      const parsed = Number(arg.slice('--timeout='.length));
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    }
  }
  return { live, timeoutMs, help };
}

async function main() {
  const { live, timeoutMs, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(`Usage: node scripts/verify-seo-geo.mjs [--live] [--timeout <ms>]`);
    process.exit(0);
  }

  const reporter = new AuditReporter();

  if (live) {
    console.log(`Running LIVE SEO & GEO Audit across all 6 production domains (timeout=${timeoutMs}ms)...`);
    await auditLiveMainApp(reporter, timeoutMs);
    await auditLiveBackupMirrors(reporter, timeoutMs);
    await auditLiveDocs(reporter, timeoutMs);
  } else {
    console.log('Running LOCAL SEO & GEO Build Audit (dist/ + docs/.vitepress/dist/ + Privacy Gate)...');
    auditLocalMainApp(reporter);
    auditLocalDocs(reporter);
    runPrivacyGate(reporter);
  }

  const ok = reporter.summary();
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('[FATAL] verify-seo-geo failed unexpectedly:', err);
  process.exit(1);
});
