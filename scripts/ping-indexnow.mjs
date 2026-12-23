#!/usr/bin/env node
/**
 * IndexNow Submission Script for 地道影视 · AUV
 *
 * Submits two clean IndexNow batches to https://api.indexnow.org/indexnow:
 *   1. Host `auvtv.bbroot.com` (main web app canonical)
 *   2. Host `docs.auvtv.ccwu.cc` (docs hub canonical)
 *
 * Usage:
 *   node scripts/ping-indexnow.mjs              # submit batches (uses built or live sitemap.xml)
 *   node scripts/ping-indexnow.mjs --dry-run    # print exact payloads without POSTing
 *   node scripts/ping-indexnow.mjs --live       # prefer live sitemap.xml over local dist
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
const INDEXNOW_KEY =
  (process.env.INDEXNOW_KEY || '').trim() || 'e7b4c91a3f084d2ea51c8d7f29b06e41';
const USER_AGENT = 'AUV-IndexNow-Submitter/1.2 (+https://auvtv.bbroot.com)';

const TARGETS = [
  {
    name: 'Main Web App',
    host: 'auvtv.bbroot.com',
    keyLocation: `https://auvtv.bbroot.com/${INDEXNOW_KEY}.txt`,
    liveSitemapUrl: 'https://auvtv.bbroot.com/sitemap.xml',
    localSitemapCandidates: [
      path.join(ROOT_DIR, 'dist/sitemap.xml'),
      path.join(ROOT_DIR, 'public/sitemap.xml'),
    ],
    fallbackUrls: ['https://auvtv.bbroot.com/'],
  },
  {
    name: 'Docs Hub',
    host: 'docs.auvtv.ccwu.cc',
    keyLocation: `https://docs.auvtv.ccwu.cc/${INDEXNOW_KEY}.txt`,
    liveSitemapUrl: 'https://docs.auvtv.ccwu.cc/sitemap.xml',
    localSitemapCandidates: [
      path.join(ROOT_DIR, 'docs/.vitepress/dist/sitemap.xml'),
      path.join(ROOT_DIR, 'docs/public/sitemap.xml'),
    ],
    fallbackUrls: [
      'https://docs.auvtv.ccwu.cc/',
      'https://docs.auvtv.ccwu.cc/download',
      'https://docs.auvtv.ccwu.cc/guide/getting-started',
      'https://docs.auvtv.ccwu.cc/guide/web-vs-desktop',
      'https://docs.auvtv.ccwu.cc/guide/comparison',
      'https://docs.auvtv.ccwu.cc/guide/faq',
      'https://docs.auvtv.ccwu.cc/guide/changelog',
    ],
  },
];

function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractUrlsFromSitemapXml(xml, expectedHost) {
  const trimmed = String(xml ?? '').trim();
  if (!trimmed || /^<!doctype\s+html|^<html\b/i.test(trimmed)) return [];
  if (!/<urlset\b/i.test(trimmed)) return [];

  const urls = [];
  const seen = new Set();
  const locRegex = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let m;
  while ((m = locRegex.exec(trimmed)) !== null) {
    const raw = decodeXmlEntities(m[1]).trim();
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.toLowerCase() !== expectedHost.toLowerCase()) continue;
      if (!seen.has(raw)) {
        seen.add(raw);
        urls.push(raw);
      }
    } catch {
      // ignore malformed URL
    }
  }
  return urls;
}

async function fetchLiveSitemapUrls(target, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(target.liveSitemapUrl, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    const urls = extractUrlsFromSitemapXml(text, target.host);
    return urls.length > 0 ? { source: target.liveSitemapUrl, urls } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readLocalSitemapUrls(target) {
  for (const candidate of target.localSitemapCandidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const xml = fs.readFileSync(candidate, 'utf8');
      const urls = extractUrlsFromSitemapXml(xml, target.host);
      if (urls.length > 0) {
        return { source: path.relative(ROOT_DIR, candidate), urls };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function resolveTargetUrls(target, preferLive) {
  if (preferLive) {
    const live = await fetchLiveSitemapUrls(target);
    if (live) return live;
    const local = readLocalSitemapUrls(target);
    if (local) return local;
  } else {
    const local = readLocalSitemapUrls(target);
    if (local) return local;
    const live = await fetchLiveSitemapUrls(target);
    if (live) return live;
  }

  return {
    source: 'canonical-fallback (no built or live sitemap.xml available yet)',
    urls: [...target.fallbackUrls],
  };
}

async function submitBatch(payload, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = (await res.text()).trim();
    return {
      ok: res.status === 200 || res.status === 202,
      status: res.status,
      statusText: res.statusText,
      body,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      statusText: 'NETWORK_ERROR',
      body: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseArgs(argv) {
  return {
    dryRun: argv.includes('--dry-run'),
    preferLive: argv.includes('--live'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

async function main() {
  const { dryRun, preferLive, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log('Usage: node scripts/ping-indexnow.mjs [--dry-run] [--live]');
    process.exit(0);
  }

  console.log(
    `IndexNow ${dryRun ? '[DRY-RUN] ' : ''}submission (key=${INDEXNOW_KEY}, endpoint=${INDEXNOW_ENDPOINT})`,
  );

  let failures = 0;

  for (const target of TARGETS) {
    const resolved = await resolveTargetUrls(target, preferLive);
    const payload = {
      host: target.host,
      key: INDEXNOW_KEY,
      keyLocation: target.keyLocation,
      urlList: resolved.urls,
    };

    console.log(`\n--- ${target.name} (${target.host}) ---`);
    console.log(`URL source : ${resolved.source}`);
    console.log(`URL count  : ${payload.urlList.length}`);

    if (dryRun) {
      console.log('Payload    :');
      console.log(JSON.stringify(payload, null, 2));
      continue;
    }

    const result = await submitBatch(payload);
    if (result.ok) {
      console.log(
        `[ACCEPTED] HTTP ${result.status} ${result.statusText}${result.body ? ` — ${result.body}` : ''}`,
      );
    } else {
      failures += 1;
      console.error(
        `[FAILED] HTTP ${result.status} ${result.statusText}${result.body ? ` — ${result.body}` : ''}`,
      );
    }
  }

  console.log('');
  if (dryRun) {
    console.log('Dry-run complete. No requests were sent to api.indexnow.org.');
    process.exit(0);
  }

  if (failures > 0) {
    console.error(`IndexNow submission finished with ${failures} failed batch(es).`);
    process.exit(1);
  }

  console.log('All IndexNow batches accepted (HTTP 200/202).');
  process.exit(0);
}

main().catch((err) => {
  console.error('[FATAL] ping-indexnow failed unexpectedly:', err);
  process.exit(1);
});
