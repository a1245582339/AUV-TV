/**
 * Cloudflare Pages Function — Desktop Release Asset Download Proxy
 * (`GET /api/desktop/download/:tag/:asset`)
 *
 * Strictly validates the release tag and installer/updater filename, fetches the matching
 * asset from GitHub Releases (supporting private repos via `GITHUB_RELEASE_TOKEN` without
 * leaking credentials to blob redirect targets), and streams the binary response back with
 * caching headers so downloads remain fast and reliable in mainland China.
 */

export interface DesktopDownloadEnv {
  DESKTOP_RELEASE_REPO?: string;
  GITHUB_RELEASE_TOKEN?: string;
}

interface PagesContext {
  request: Request;
  env?: DesktopDownloadEnv;
  params?: {
    tag?: string | string[];
    asset?: string | string[];
  };
}

interface GitHubReleaseAsset {
  name?: string;
  url?: string;
  browser_download_url?: string;
  content_type?: string;
  size?: number;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  assets?: GitHubReleaseAsset[];
}

export const DEFAULT_DESKTOP_RELEASE_REPO = 'a1245582339/AUV-TV';
export const RELEASE_TAG_REGEX =
  /^(?:latest|(?:(?:android|macos|windows|linux|desktop)-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
export const RELEASE_ASSET_REGEX =
  /^AUV-[0-9A-Za-z._-]+\.(?:app\.tar\.gz|dmg|exe|msi|AppImage|deb|apk)$/;

const UPDATER_USER_AGENT = 'AUV-Desktop-Updater';
const GITHUB_API_VERSION = '2022-11-28';
const REPO_SLUG_REGEX = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const MAX_REDIRECT_HOPS = 5;
const MIRROR_PROBE_TIMEOUT_MS = 2_500;
const MIRROR_CACHE_TTL_MS = 5 * 60 * 1000;

export const FAST_REDIRECT_MIRROR_PREFIXES: readonly string[] = [
  'https://ghproxy.io/',
  'https://edgeone.gh-proxy.org/',
];

interface CachedMirrorHit {
  url: string;
  cachedAt: number;
}

const healthyMirrorCache = new Map<string, CachedMirrorHit>();

export function resetDownloadMirrorCacheForTests(): void {
  healthyMirrorCache.clear();
}

function createProbeTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

async function resolveFastMirrorRedirect(
  repo: string,
  tag: string,
  asset: string
): Promise<string | null> {
  const cacheKey = `${repo}::${tag}::${asset}`;
  const cached = healthyMirrorCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < MIRROR_CACHE_TTL_MS) {
    return cached.url;
  }

  const githubUrl =
    tag === 'latest'
      ? `https://github.com/${repo}/releases/latest/download/${encodeURIComponent(asset)}`
      : `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;

  for (const prefix of FAST_REDIRECT_MIRROR_PREFIXES) {
    const candidate = `${prefix}${githubUrl}`;
    try {
      const res = await fetch(candidate, {
        method: 'HEAD',
        headers: { 'User-Agent': UPDATER_USER_AGENT },
        redirect: 'follow',
        signal: createProbeTimeoutSignal(MIRROR_PROBE_TIMEOUT_MS),
      });
      await res.body?.cancel?.();
      const contentLen = Number(res.headers.get('Content-Length') || '0');
      const contentType = (res.headers.get('Content-Type') || '').toLowerCase();
      const looksLikeHtml = contentType.includes('text/html');
      if (res.ok && !looksLikeHtml && (contentLen === 0 || contentLen > 1024)) {
        healthyMirrorCache.set(cacheKey, { url: candidate, cachedAt: Date.now() });
        return candidate;
      }
    } catch {
      // Mirror unreachable or timed out; try next mirror or fall back to CF proxy stream.
    }
  }

  return null;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Accept, User-Agent',
  'Access-Control-Expose-Headers':
    'Content-Length, Content-Range, Accept-Ranges, Content-Type, Content-Disposition',
};

function resolveDesktopReleaseRepo(rawRepo?: string): string {
  const trimmed = (rawRepo || '').trim();
  if (trimmed && REPO_SLUG_REGEX.test(trimmed) && !trimmed.includes('..')) {
    return trimmed;
  }
  return DEFAULT_DESKTOP_RELEASE_REPO;
}

function resolveGitHubToken(rawToken?: string): string | undefined {
  const trimmed = (rawToken || '').trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function decodeStrictParam(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  if (/%2f|%5c|%00/i.test(raw)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.includes('..') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('\0')
  ) {
    return null;
  }
  return decoded;
}

export function validateReleaseTag(rawTag: unknown): string | null {
  const decoded = decodeStrictParam(rawTag);
  if (!decoded || !RELEASE_TAG_REGEX.test(decoded)) {
    return null;
  }
  return decoded;
}

export function validateReleaseAsset(rawAsset: unknown): string | null {
  const decoded = decodeStrictParam(rawAsset);
  if (!decoded || !RELEASE_ASSET_REGEX.test(decoded)) {
    return null;
  }
  return decoded;
}

function extractParams(context: PagesContext): {
  rawTag: unknown;
  rawAsset: unknown;
  hasUnsafePath: boolean;
} {
  const pathname = new URL(context.request.url).pathname;
  const hasUnsafePath =
    /%2f|%5c|%00/i.test(pathname) ||
    pathname.split('/').some((seg) => seg === '..' || seg.includes('..'));

  if (
    context.params &&
    (context.params.tag !== undefined || context.params.asset !== undefined)
  ) {
    return {
      rawTag: context.params.tag,
      rawAsset: context.params.asset,
      hasUnsafePath,
    };
  }

  const match = pathname.match(/^\/api\/(?:desktop|release)\/download\/([^/]+)\/([^/]+)$/);
  if (!match) {
    return { rawTag: undefined, rawAsset: undefined, hasUnsafePath: true };
  }
  return { rawTag: match[1], rawAsset: match[2], hasUnsafePath };
}

function inferContentType(asset: string): string {
  if (asset.endsWith('.apk')) return 'application/vnd.android.package-archive';
  if (asset.endsWith('.app.tar.gz')) return 'application/gzip';
  if (asset.endsWith('.dmg')) return 'application/x-apple-diskimage';
  if (asset.endsWith('.msi')) return 'application/x-msi';
  if (asset.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable';
  if (asset.endsWith('.deb')) return 'application/vnd.debian.binary-package';
  return 'application/octet-stream';
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function fetchBinaryFollowingRedirects(
  initialUrl: string,
  token: string | undefined,
  useApiAccept: boolean,
  rangeHeader: string | null,
  requestMethod: 'GET' | 'HEAD' = 'GET'
): Promise<Response> {
  let currentUrl = initialUrl;
  const initialOrigin = new URL(initialUrl).origin;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const headers: Record<string, string> = {
      'User-Agent': UPDATER_USER_AGENT,
    };
    const sameOrigin = new URL(currentUrl).origin === initialOrigin;
    if (sameOrigin && useApiAccept) {
      headers.Accept = 'application/octet-stream';
      headers['X-GitHub-Api-Version'] = GITHUB_API_VERSION;
    }
    if (sameOrigin && token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (rangeHeader && requestMethod === 'GET' && (!sameOrigin || !useApiAccept)) {
      headers.Range = rangeHeader;
    }

    const res = await fetch(currentUrl, {
      method: requestMethod,
      headers,
      redirect: 'manual',
    });

    if (
      res.status === 301 ||
      res.status === 302 ||
      res.status === 303 ||
      res.status === 307 ||
      res.status === 308
    ) {
      const location = res.headers.get('Location');
      if (!location) {
        return res;
      }
      await res.body?.cancel?.();
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return res;
  }

  return jsonError(502, 'Too many redirects while downloading release asset');
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  const { request, env } = context;
  const method = request.method.toUpperCase();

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
        'Cache-Control': 'no-store',
      },
    });
  }

  const { rawTag, rawAsset, hasUnsafePath } = extractParams(context);
  if (hasUnsafePath) {
    return jsonError(400, 'Invalid release path');
  }

  const tag = validateReleaseTag(rawTag);
  const asset = validateReleaseAsset(rawAsset);
  if (!tag || !asset) {
    return jsonError(400, 'Invalid release tag or asset filename');
  }

  const repo = resolveDesktopReleaseRepo(env?.DESKTOP_RELEASE_REPO);
  const token = resolveGitHubToken(env?.GITHUB_RELEASE_TOKEN);
  const requestUrl = new URL(request.url);
  const forceProxy = requestUrl.searchParams.get('proxy') === '1';
  const rangeHeader = request.headers.get('Range');

  // For public repo full-file GET downloads (e.g. browser downloads, Tauri updater, and older Android clients),
  // redirect directly to a verified fast mainland-accessible GitHub mirror so large binaries (20–100MB)
  // bypass Cloudflare Free Tier's ~30 KB/s China egress bottleneck. If all mirrors fail the quick HEAD
  // probe, fall through seamlessly to streaming via Cloudflare.
  if (!token && method === 'GET' && !forceProxy && !rangeHeader) {
    const mirrorUrl = await resolveFastMirrorRedirect(repo, tag, asset);
    if (mirrorUrl) {
      return new Response(null, {
        status: 302,
        headers: {
          ...CORS_HEADERS,
          Location: mirrorUrl,
          'Cache-Control': 'public, max-age=300',
          'X-Download-Mode': 'mirror-redirect',
        },
      });
    }
  }

  let matched: GitHubReleaseAsset | undefined;
  let useApiAssetEndpoint = false;
  let downloadUrl: string | undefined;

  if (token) {
    // Private repo or authenticated mode: query GitHub Releases API for asset URL.
    const releaseHeaders = new Headers({
      Accept: 'application/vnd.github+json',
      'User-Agent': UPDATER_USER_AGENT,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      Authorization: `Bearer ${token}`,
    });

    const apiReleaseUrl =
      tag === 'latest'
        ? `https://api.github.com/repos/${repo}/releases/latest`
        : `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;

    let releaseRes: Response;
    try {
      releaseRes = await fetch(apiReleaseUrl, {
        method: 'GET',
        headers: releaseHeaders,
      });
    } catch {
      return jsonError(502, 'Failed to reach GitHub Releases API');
    }

    if (releaseRes.status === 404) {
      await releaseRes.body?.cancel?.();
      return jsonError(404, 'Release tag not found');
    }

    if (releaseRes.status === 403 || releaseRes.status === 429) {
      // Fall back to direct public release download URL on API rate-limit.
      await releaseRes.body?.cancel?.();
      downloadUrl =
        tag === 'latest'
          ? `https://github.com/${repo}/releases/latest/download/${encodeURIComponent(asset)}`
          : `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;
    } else if (!releaseRes.ok) {
      await releaseRes.body?.cancel?.();
      return jsonError(502, `GitHub Releases API error (${releaseRes.status})`);
    } else {
      let releaseData: GitHubReleaseResponse;
      try {
        releaseData = (await releaseRes.json()) as GitHubReleaseResponse;
      } catch {
        return jsonError(502, 'Invalid release metadata response');
      }

      const assets = Array.isArray(releaseData.assets) ? releaseData.assets : [];
      matched = assets.find((item) => item && item.name === asset);
      if (!matched) {
        return jsonError(404, 'Release asset not found');
      }

      useApiAssetEndpoint = Boolean(matched.url);
      downloadUrl = useApiAssetEndpoint
        ? matched.url!
        : matched.browser_download_url || matched.url;
      if (!downloadUrl) {
        return jsonError(404, 'Release asset download URL unavailable');
      }
    }
  } else {
    // Public repo mode: stream directly from github.com release download URL to avoid
    // GitHub's 60 req/hr unauthenticated api.github.com rate limit on shared Cloudflare egress IPs.
    downloadUrl =
      tag === 'latest'
        ? `https://github.com/${repo}/releases/latest/download/${encodeURIComponent(asset)}`
        : `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;
  }

  const upstreamMethod: 'GET' | 'HEAD' = method === 'HEAD' && !useApiAssetEndpoint ? 'HEAD' : 'GET';
  let binaryRes: Response;
  try {
    binaryRes = await fetchBinaryFollowingRedirects(
      downloadUrl,
      useApiAssetEndpoint ? token : undefined,
      useApiAssetEndpoint,
      rangeHeader,
      upstreamMethod
    );
    if (upstreamMethod === 'HEAD' && binaryRes.status === 405) {
      await binaryRes.body?.cancel?.();
      binaryRes = await fetchBinaryFollowingRedirects(
        downloadUrl,
        undefined,
        false,
        rangeHeader,
        'GET'
      );
    }
  } catch {
    return jsonError(502, 'Failed to download release asset from upstream');
  }

  if (binaryRes.status === 404) {
    await binaryRes.body?.cancel?.();
    return jsonError(404, 'Release asset binary not found');
  }

  if (binaryRes.status !== 200 && binaryRes.status !== 206) {
    await binaryRes.body?.cancel?.();
    return jsonError(502, `Upstream asset download error (${binaryRes.status})`);
  }

  const headers = new Headers({
    ...CORS_HEADERS,
    'Content-Type':
      binaryRes.headers.get('Content-Type') || matched?.content_type || inferContentType(asset),
    'Content-Disposition': `attachment; filename="${asset}"`,
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });

  const contentLength = binaryRes.headers.get('Content-Length');
  if (contentLength) {
    headers.set('Content-Length', contentLength);
  } else if (binaryRes.status === 200 && typeof matched?.size === 'number' && matched.size > 0) {
    headers.set('Content-Length', String(matched.size));
  }

  const acceptRanges = binaryRes.headers.get('Accept-Ranges');
  if (acceptRanges) {
    headers.set('Accept-Ranges', acceptRanges);
  }
  const contentRange = binaryRes.headers.get('Content-Range');
  if (binaryRes.status === 206 && contentRange) {
    headers.set('Content-Range', contentRange);
  }
  const etag = binaryRes.headers.get('ETag');
  if (etag) {
    headers.set('ETag', etag);
  }

  if (method === 'HEAD') {
    await binaryRes.body?.cancel?.();
    return new Response(null, {
      status: binaryRes.status,
      headers,
    });
  }

  return new Response(binaryRes.body, {
    status: binaryRes.status,
    headers,
  });
};
