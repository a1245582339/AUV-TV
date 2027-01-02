/**
 * Cloudflare Pages Function — Per-Installer Quark Single-File Share Redirector
 * (`GET /api/release/quark/:slot`)
 *
 * Redirects (`302 Found`) directly to the requested installer file's individual Quark Netdisk
 * single-file share link (`https://pan.quark.cn/s/<pwdId>`). Never redirects to a whole-folder
 * Quark share; if a brand-new slot's share is still propagating, falls back cleanly to that
 * single file's direct binary download endpoint (`/api/release/download/:tag/:asset`).
 */

import type { DesktopReleaseEnv } from '../../desktop/latest.json';
import {
  resolveCanonicalQuarkSlot,
  resolveLatestQuarkShares,
} from '../quark-shares.json';

interface PagesContext {
  request: Request;
  env?: DesktopReleaseEnv;
  params?: {
    slot?: string | string[];
  };
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, User-Agent',
};

function extractRawSlot(context: PagesContext): string {
  const paramSlot = context.params?.slot;
  if (typeof paramSlot === 'string' && paramSlot.trim()) {
    return paramSlot.trim();
  }
  if (Array.isArray(paramSlot) && paramSlot.length > 0) {
    return paramSlot.join('/');
  }
  const pathname = new URL(context.request.url).pathname;
  const match = pathname.match(/^\/api\/release\/quark\/([^/]+)$/);
  return match?.[1] || '';
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  const method = context.request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS_HEADERS,
        Allow: 'GET, HEAD, OPTIONS',
      },
    });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        Allow: 'GET, HEAD, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  }

  const rawSlot = extractRawSlot(context);
  const spec = resolveCanonicalQuarkSlot(rawSlot);
  if (!spec) {
    return new Response(JSON.stringify({ error: 'Unknown installer slot' }), {
      status: 404,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const { manifest, versions } = await resolveLatestQuarkShares(context.env);
  const hit = manifest.slots[spec.slot];
  if (hit?.shareUrl) {
    return new Response(null, {
      status: 302,
      headers: {
        ...CORS_HEADERS,
        Location: hit.shareUrl,
        'Cache-Control': 'public, max-age=60',
        'X-Quark-Slot': spec.slot,
      },
    });
  }

  // Fallback to single-file binary download (never a whole-folder share)
  const verEntry = versions[spec.platform];
  if (verEntry?.tag && verEntry?.version) {
    const cleanVer = verEntry.version.replace(/^v/i, '');
    const assetName = spec.buildFileName(`v${cleanVer}`);
    const reqOrigin = new URL(context.request.url).origin;
    return new Response(null, {
      status: 302,
      headers: {
        ...CORS_HEADERS,
        Location: `${reqOrigin}/api/release/download/${encodeURIComponent(verEntry.tag)}/${encodeURIComponent(assetName)}`,
        'Cache-Control': 'no-store',
        'X-Quark-Slot': spec.slot,
      },
    });
  }

  return new Response(JSON.stringify({ error: 'Installer share temporarily unavailable' }), {
    status: 404,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
};
