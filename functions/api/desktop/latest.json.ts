/**
 * Cloudflare Pages Function — Per-Platform & Desktop Auto-Updater Manifest Feed
 * (`GET /api/desktop/latest.json[?target=android|darwin|windows|linux]`)
 *
 * Supports independent per-platform releases (`android-v*`, `macos-v*`, `windows-v*`, `linux-v*`,
 * `desktop-v*`, and unified `v*`) by reading `versions.json` from the repository's default branch
 * and fetching each platform's own GitHub Release manifest (`android-latest.json` or `latest.json`).
 * Falls back transparently to `/releases/latest/download/latest.json` when `versions.json` is absent
 * or when using authenticated private-repo mode.
 *
 * Also auto-routes legacy Android `v1.5.0–v1.5.5` clients (which omit `?target` and send
 * `User-Agent: okhttp/...`) to the `android` release channel so Android and Desktop releases
 * never interfere with each other.
 *
 * Returns `204 No Content` (`X-Updater-Status: no-manifest`) when no signed manifest exists yet
 * so `tauri-plugin-updater` treats it as "already up to date" rather than an error.
 */

export interface DesktopReleaseEnv {
  DESKTOP_RELEASE_REPO?: string;
  GITHUB_RELEASE_TOKEN?: string;
  ASSETS?: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  };
}

interface PagesContext {
  request: Request;
  env?: DesktopReleaseEnv;
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface GitHubReleaseAsset {
  id?: number;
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

export interface PlatformVersionEntry {
  version: string;
  tag: string;
}

export interface VersionsIndex {
  android?: PlatformVersionEntry;
  macos?: PlatformVersionEntry;
  windows?: PlatformVersionEntry;
  linux?: PlatformVersionEntry;
  web?: string;
}

export type UpdaterTarget = 'default' | 'android' | 'darwin' | 'windows' | 'linux';

export interface TauriUpdaterPlatformEntry {
  url: string;
  signature: string;
  [key: string]: unknown;
}

export interface AndroidUpdateArtifact {
  url: string;
  sha256?: string;
  mirrors?: string[];
}

export interface TauriUpdaterManifest {
  version: string;
  tag?: string;
  notes?: string;
  pub_date?: string;
  platforms: Record<string, TauriUpdaterPlatformEntry>;
  android?: Record<string, AndroidUpdateArtifact>;
  downloads?: Record<string, string>;
  releases?: VersionsIndex;
  [key: string]: unknown;
}

const VALID_TAG_REGEX =
  /^(?:(?:android|macos|windows|linux|desktop)-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)/;

const ANDROID_ASSET_TEMPLATES: ReadonlyArray<readonly [string, (assetTag: string) => string]> = [
  ['mobile-arm64', (assetTag) => `AUV-${assetTag}-Android-Phone-Tablet-arm64.apk`],
  ['tv-arm64', (assetTag) => `AUV-${assetTag}-AndroidTV-64bit-arm64.apk`],
  ['tv-armv7', (assetTag) => `AUV-${assetTag}-AndroidTV-32bit-armv7.apk`],
];

const USER_DOWNLOAD_TEMPLATES: ReadonlyArray<
  readonly [string, 'android' | 'macos' | 'windows' | 'linux', (assetTag: string) => string]
> = [
  ['android-mobile-arm64', 'android', (assetTag) => `AUV-${assetTag}-Android-Phone-Tablet-arm64.apk`],
  ['android-tv-arm64', 'android', (assetTag) => `AUV-${assetTag}-AndroidTV-64bit-arm64.apk`],
  ['android-tv-armv7', 'android', (assetTag) => `AUV-${assetTag}-AndroidTV-32bit-armv7.apk`],
  ['macos-arm64', 'macos', (assetTag) => `AUV-${assetTag}-macOS-AppleSilicon-M1-M4.dmg`],
  ['macos-intel', 'macos', (assetTag) => `AUV-${assetTag}-macOS-Intel.dmg`],
  ['windows-x64-exe', 'windows', (assetTag) => `AUV-${assetTag}-Windows-64bit-Setup.exe`],
  ['windows-x64-msi', 'windows', (assetTag) => `AUV-${assetTag}-Windows-64bit-MSI.msi`],
  ['linux-x64-appimage', 'linux', (assetTag) => `AUV-${assetTag}-Linux-64bit.AppImage`],
  ['linux-x64-deb', 'linux', (assetTag) => `AUV-${assetTag}-Linux-64bit-Ubuntu-Debian.deb`],
];

function extractSemVerFromTagOrVersion(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^(?:(?:android|macos|windows|linux|desktop)-)?v/i, '');
}

function compareSemVer(a: string, b: string): number {
  const mA = extractSemVerFromTagOrVersion(a).match(SEMVER_REGEX);
  const mB = extractSemVerFromTagOrVersion(b).match(SEMVER_REGEX);
  if (!mA || !mB) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(mA[i]) - Number(mB[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

function normalizeReleaseTagFromVersion(version: string, releaseTag?: string): string {
  const cleanTag = (releaseTag || '').trim();
  if (VALID_TAG_REGEX.test(cleanTag)) {
    return cleanTag;
  }
  const cleanVer = extractSemVerFromTagOrVersion(version);
  return cleanVer ? `v${cleanVer}` : '';
}

function toAssetVersionTag(version: string, releaseTag?: string): string {
  const cleanVer = extractSemVerFromTagOrVersion(version) || extractSemVerFromTagOrVersion(releaseTag || '');
  return cleanVer ? `v${cleanVer}` : '';
}

export function resolveUpdaterTarget(requestUrl: URL, userAgent: string | null): UpdaterTarget {
  const raw = (requestUrl.searchParams.get('target') || '').trim().toLowerCase();
  if (raw === 'android' || raw === 'mobile' || raw === 'tv' || raw === 'android-mobile' || raw === 'android-tv') {
    return 'android';
  }
  if (raw === 'darwin' || raw === 'macos' || raw === 'mac' || raw === 'osx') {
    return 'darwin';
  }
  if (raw === 'windows' || raw === 'win' || raw === 'win32' || raw === 'win64') {
    return 'windows';
  }
  if (raw === 'linux') {
    return 'linux';
  }
  if (!raw && userAgent && /okhttp/i.test(userAgent)) {
    return 'android';
  }
  return 'default';
}

export const CHINA_GITHUB_MIRROR_PREFIXES: readonly string[] = [
  'https://wget.la/',
  'https://edgeone.gh-proxy.org/',
  'https://hk.gh-proxy.org/',
  'https://gh-proxy.org/',
  'https://ghproxy.io/',
];

function buildProxiedDownloadUrl(requestHost: string, tag: string, assetName: string): string {
  return `https://${requestHost}/api/desktop/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
}

export function buildReleaseMirrorUrls(
  repo: string,
  requestHost: string,
  tag: string,
  assetName: string
): string[] {
  const encodedTag = encodeURIComponent(tag);
  const encodedAsset = encodeURIComponent(assetName);
  const githubRaw = `https://github.com/${repo}/releases/download/${encodedTag}/${encodedAsset}`;
  return [
    ...CHINA_GITHUB_MIRROR_PREFIXES.map((prefix) => `${prefix}${githubRaw}`),
    githubRaw,
    `https://${requestHost}/api/desktop/download/${encodedTag}/${encodedAsset}?proxy=1`,
  ];
}

export const DEFAULT_DESKTOP_RELEASE_REPO = 'a1245582339/AUV-TV';
const UPDATER_USER_AGENT = 'AUV-Desktop-Updater';
const GITHUB_API_VERSION = '2022-11-28';
const REPO_SLUG_REGEX = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const MAX_REDIRECT_HOPS = 5;
const UPSTREAM_FETCH_TIMEOUT_MS = 4_500;
const VERSIONS_FETCH_TIMEOUT_MS = 3_000;
const MANIFEST_FRESH_TTL_MS = 30_000;
const MANIFEST_STALE_TTL_MS = 24 * 60 * 60 * 1000;

interface CachedManifestRecord {
  payloadJson: string;
  cachedAt: number;
}

const memoryManifestCache = new Map<string, CachedManifestRecord>();
const inFlightManifestFetches = new Map<string, Promise<UpstreamFetchOutcome>>();

export function resetManifestCacheForTests(): void {
  memoryManifestCache.clear();
  inFlightManifestFetches.clear();
}

function getEdgeCache(): Cache | null {
  const g = globalThis as unknown as { caches?: { default?: Cache } };
  return g.caches?.default ?? null;
}

function createTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, User-Agent',
};

export function resolveDesktopReleaseRepo(rawRepo?: string): string {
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (
      !decoded ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('..') ||
      decoded.includes('\0')
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function extractTagAndAssetFromUrl(rawUrl: string): { tag: string; asset: string } | null {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const host = parsed.hostname.toLowerCase();
    if (
      (host === 'github.com' || host === 'www.github.com') &&
      segments.length === 6 &&
      segments[2] === 'releases' &&
      segments[3] === 'download'
    ) {
      const tag = safeDecodeSegment(segments[4]);
      const asset = safeDecodeSegment(segments[5]);
      if (tag && asset) return { tag, asset };
    }
    if (
      segments.length === 5 &&
      segments[0] === 'api' &&
      (segments[1] === 'desktop' || segments[1] === 'release') &&
      segments[2] === 'download'
    ) {
      const tag = safeDecodeSegment(segments[3]);
      const asset = safeDecodeSegment(segments[4]);
      if (tag && asset) return { tag, asset };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Rewrites a GitHub release asset URL into our Cloudflare Pages proxy download URL.
 * Non-GitHub URLs (e.g., custom CDN / R2 mirrors) are preserved verbatim.
 */
export function rewritePlatformAssetUrl(
  rawUrl: string,
  requestHost: string,
  releaseTag?: string,
  releaseAssets?: GitHubReleaseAsset[]
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return rawUrl;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);

  // Pattern 1: https://github.com/<owner>/<repo>/releases/download/<tag>/<asset>
  if (
    (host === 'github.com' || host === 'www.github.com') &&
    segments.length === 6 &&
    segments[2] === 'releases' &&
    segments[3] === 'download'
  ) {
    const tag = safeDecodeSegment(segments[4]);
    const assetName = safeDecodeSegment(segments[5]);
    if (tag && assetName) {
      return `https://${requestHost}/api/desktop/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
    }
  }

  // Pattern 2: https://github.com/<owner>/<repo>/releases/latest/download/<asset>
  if (
    (host === 'github.com' || host === 'www.github.com') &&
    segments.length === 6 &&
    segments[2] === 'releases' &&
    segments[3] === 'latest' &&
    segments[4] === 'download' &&
    releaseTag
  ) {
    const tag = safeDecodeSegment(releaseTag);
    const assetName = safeDecodeSegment(segments[5]);
    if (tag && assetName) {
      return `https://${requestHost}/api/desktop/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
    }
  }

  // Pattern 3: https://api.github.com/repos/<owner>/<repo>/releases/assets/<id>
  if (
    host === 'api.github.com' &&
    segments.length === 6 &&
    segments[0] === 'repos' &&
    segments[3] === 'releases' &&
    segments[4] === 'assets' &&
    releaseTag &&
    Array.isArray(releaseAssets)
  ) {
    const assetId = Number(segments[5]);
    const matched = releaseAssets.find(
      (item) => (Number.isFinite(assetId) && item.id === assetId) || item.url === rawUrl
    );
    const tag = safeDecodeSegment(releaseTag);
    const assetName = matched?.name ? safeDecodeSegment(matched.name) : null;
    if (tag && assetName) {
      return `https://${requestHost}/api/desktop/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
    }
  }

  return rawUrl;
}

function buildDownloadsFromVersions(
  requestHost: string,
  versions: VersionsIndex | undefined,
  fallbackTag: string,
  fallbackAssetTag: string
): Record<string, string> {
  const downloads: Record<string, string> = {};
  for (const [dlKey, platformKey, buildName] of USER_DOWNLOAD_TEMPLATES) {
    const entry = versions?.[platformKey];
    const tag = entry?.tag && VALID_TAG_REGEX.test(entry.tag) ? entry.tag : fallbackTag;
    const assetTag = entry?.version ? toAssetVersionTag(entry.version, tag) : fallbackAssetTag;
    if (tag && assetTag) {
      downloads[dlKey] = buildProxiedDownloadUrl(requestHost, tag, buildName(assetTag));
    }
  }
  return downloads;
}

function buildAndroidArtifacts(
  requestHost: string,
  repo: string,
  androidTag: string,
  androidAssetTag: string,
  existingAndroid: Record<string, unknown>,
  releaseAssets?: GitHubReleaseAsset[]
): Record<string, AndroidUpdateArtifact> {
  const rewrittenAndroid: Record<string, AndroidUpdateArtifact> = {};

  for (const [variantKey, entry] of Object.entries(existingAndroid)) {
    if (!isPlainObject(entry) || typeof entry.url !== 'string' || !entry.url.trim()) continue;
    const rewrittenUrl = rewritePlatformAssetUrl(
      entry.url.trim(),
      requestHost,
      androidTag,
      releaseAssets
    );
    const extracted = extractTagAndAssetFromUrl(entry.url.trim()) || extractTagAndAssetFromUrl(rewrittenUrl);
    const mirrors =
      Array.isArray(entry.mirrors) && entry.mirrors.length > 0
        ? (entry.mirrors as string[])
        : extracted
          ? buildReleaseMirrorUrls(repo, requestHost, extracted.tag, extracted.asset)
          : undefined;
    rewrittenAndroid[variantKey] = {
      ...entry,
      url: rewrittenUrl,
      ...(mirrors ? { mirrors } : {}),
    } as AndroidUpdateArtifact;
  }

  if (androidTag && androidAssetTag) {
    for (const [variantKey, buildName] of ANDROID_ASSET_TEMPLATES) {
      const assetName = buildName(androidAssetTag);
      const mirrors = buildReleaseMirrorUrls(repo, requestHost, androidTag, assetName);
      if (!rewrittenAndroid[variantKey]) {
        rewrittenAndroid[variantKey] = {
          url: buildProxiedDownloadUrl(requestHost, androidTag, assetName),
          mirrors,
        };
      } else if (!Array.isArray(rewrittenAndroid[variantKey].mirrors) || rewrittenAndroid[variantKey].mirrors!.length === 0) {
        rewrittenAndroid[variantKey] = {
          ...rewrittenAndroid[variantKey],
          mirrors,
        };
      }
    }
  }

  return rewrittenAndroid;
}

export function validateAndRewriteManifest(
  rawManifest: unknown,
  requestHost: string,
  releaseTag?: string,
  releaseAssets?: GitHubReleaseAsset[],
  repo: string = DEFAULT_DESKTOP_RELEASE_REPO,
  options: {
    target?: UpdaterTarget;
    versionsIndex?: VersionsIndex;
  } = {}
): TauriUpdaterManifest | null {
  if (!isPlainObject(rawManifest)) {
    return null;
  }

  const version = rawManifest.version;
  if (typeof version !== 'string' || version.trim().length === 0) {
    return null;
  }

  const target = options.target || 'default';
  const hasPlatforms = isPlainObject(rawManifest.platforms);
  const hasAndroid = isPlainObject(rawManifest.android);

  if (target === 'android') {
    if (!hasAndroid && !hasPlatforms) return null;
  } else if (!hasPlatforms) {
    return null;
  }

  const rawTagFromManifest = typeof rawManifest.tag === 'string' ? rawManifest.tag.trim() : '';
  const resolvedTag = normalizeReleaseTagFromVersion(version, releaseTag || rawTagFromManifest);
  const assetTag = toAssetVersionTag(version, resolvedTag);

  const rewrittenPlatforms: Record<string, TauriUpdaterPlatformEntry> = {};
  if (hasPlatforms) {
    for (const [platformKey, entry] of Object.entries(rawManifest.platforms as Record<string, unknown>)) {
      if (!isPlainObject(entry)) {
        continue;
      }
      if (target === 'darwin' && !platformKey.startsWith('darwin-')) {
        continue;
      }
      if (target === 'windows' && !platformKey.startsWith('windows-')) {
        continue;
      }
      const nextEntry: Record<string, unknown> = { ...entry };
      if (typeof entry.url === 'string' && entry.url.trim().length > 0) {
        nextEntry.url = rewritePlatformAssetUrl(
          entry.url.trim(),
          requestHost,
          resolvedTag,
          releaseAssets
        );
      }
      rewrittenPlatforms[platformKey] = nextEntry as TauriUpdaterPlatformEntry;
    }
  }

  if ((target === 'darwin' || target === 'windows') && Object.keys(rewrittenPlatforms).length === 0) {
    return null;
  }

  const existingAndroid = hasAndroid ? (rawManifest.android as Record<string, unknown>) : {};
  const androidVersionEntry = options.versionsIndex?.android;
  const androidTag =
    target === 'android'
      ? resolvedTag
      : androidVersionEntry?.tag && VALID_TAG_REGEX.test(androidVersionEntry.tag)
        ? androidVersionEntry.tag
        : resolvedTag;
  const androidAssetTag =
    target === 'android'
      ? assetTag
      : androidVersionEntry?.version
        ? toAssetVersionTag(androidVersionEntry.version, androidTag)
        : assetTag;

  // For platform-scoped desktop manifests (darwin/windows) without versionsIndex, avoid fabricating
  // nonexistent Android APKs under a macos-v* or windows-v* release tag.
  const canEmitAndroid =
    target === 'android' ||
    hasAndroid ||
    Boolean(androidVersionEntry?.tag) ||
    resolvedTag.startsWith('v');

  const rewrittenAndroid = canEmitAndroid
    ? buildAndroidArtifacts(
        requestHost,
        repo,
        androidTag,
        androidAssetTag,
        target === 'android' || androidTag === resolvedTag ? existingAndroid : {},
        releaseAssets
      )
    : {};

  const downloads = buildDownloadsFromVersions(
    requestHost,
    options.versionsIndex,
    resolvedTag,
    assetTag
  );

  return {
    ...rawManifest,
    version: version.trim(),
    ...(resolvedTag ? { tag: resolvedTag } : {}),
    platforms: target === 'android' ? {} : rewrittenPlatforms,
    ...(Object.keys(rewrittenAndroid).length > 0 ? { android: rewrittenAndroid } : {}),
    ...(Object.keys(downloads).length > 0 ? { downloads } : {}),
    ...(options.versionsIndex ? { releases: options.versionsIndex } : {}),
    mirror_prefixes: [...CHINA_GITHUB_MIRROR_PREFIXES],
  };
}

interface RedirectFetchResult {
  response: Response;
  resolvedTag?: string;
}

function extractTagFromReleaseUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      return undefined;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 6 && segments[2] === 'releases' && segments[3] === 'download') {
      return safeDecodeSegment(segments[4]) ?? undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function fetchAssetFollowingRedirects(
  initialUrl: string,
  token: string | undefined,
  useApiAccept: boolean
): Promise<RedirectFetchResult> {
  let currentUrl = initialUrl;
  let resolvedTag = extractTagFromReleaseUrl(initialUrl);
  const initialOrigin = new URL(initialUrl).origin;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const headers = new Headers({
      'User-Agent': UPDATER_USER_AGENT,
    });
    const sameOrigin = new URL(currentUrl).origin === initialOrigin;
    if (sameOrigin && useApiAccept) {
      headers.set('Accept', 'application/octet-stream');
      headers.set('X-GitHub-Api-Version', GITHUB_API_VERSION);
    }
    if (sameOrigin && token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const res = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: createTimeoutSignal(UPSTREAM_FETCH_TIMEOUT_MS),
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
        return { response: res, resolvedTag };
      }
      await res.body?.cancel?.();
      currentUrl = new URL(location, currentUrl).toString();
      if (!resolvedTag) {
        resolvedTag = extractTagFromReleaseUrl(currentUrl);
      }
      continue;
    }

    return { response: res, resolvedTag };
  }

  return {
    response: new Response(JSON.stringify({ error: 'Too many redirects while fetching manifest' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
    resolvedTag,
  };
}

function parseVersionsIndex(raw: unknown): VersionsIndex | null {
  if (!isPlainObject(raw)) return null;
  const out: VersionsIndex = {};
  let hasAny = false;
  for (const key of ['android', 'macos', 'windows', 'linux'] as const) {
    const entry = raw[key];
    if (
      isPlainObject(entry) &&
      typeof entry.version === 'string' &&
      SEMVER_REGEX.test(entry.version.trim()) &&
      typeof entry.tag === 'string' &&
      VALID_TAG_REGEX.test(entry.tag.trim())
    ) {
      out[key] = {
        version: entry.version.trim(),
        tag: entry.tag.trim(),
      };
      hasAny = true;
    }
  }
  if (typeof raw.web === 'string' && raw.web.trim()) {
    out.web = raw.web.trim();
  }
  return hasAny ? out : null;
}

function mergeVersionsIndex(
  primary: VersionsIndex | null,
  secondary: VersionsIndex | null
): VersionsIndex | null {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const out: VersionsIndex = {};
  for (const key of ['android', 'macos', 'windows', 'linux'] as const) {
    const a = primary[key];
    const b = secondary[key];
    if (a && b) {
      out[key] = compareSemVer(a.version, b.version) >= 0 ? a : b;
    } else if (a || b) {
      out[key] = a || b;
    }
  }
  if (primary.web && secondary.web) {
    out.web = compareSemVer(primary.web, secondary.web) >= 0 ? primary.web : secondary.web;
  } else if (primary.web || secondary.web) {
    out.web = primary.web || secondary.web;
  }
  return out;
}

async function fetchBundledVersionsIndex(
  repo: string,
  env: DesktopReleaseEnv | undefined,
  requestOrigin: string | undefined
): Promise<VersionsIndex | null> {
  if (repo !== DEFAULT_DESKTOP_RELEASE_REPO || !env?.ASSETS?.fetch || !requestOrigin) {
    return null;
  }
  try {
    const res = await env.ASSETS.fetch(new Request(`${requestOrigin}/versions.json`, { method: 'GET' }));
    if (!res.ok) {
      await res.body?.cancel?.();
      return null;
    }
    const text = await res.text();
    return parseVersionsIndex(JSON.parse(text));
  } catch {
    return null;
  }
}

async function fetchVersionsIndex(
  repo: string,
  token: string | undefined,
  env?: DesktopReleaseEnv,
  requestOrigin?: string
): Promise<VersionsIndex | null> {
  // Keep private-repo authenticated mode purely on GitHub API unless versions.json is publicly readable.
  if (token) {
    return null;
  }
  const url = `https://raw.githubusercontent.com/${repo}/main/versions.json`;
  const [remote, bundled] = await Promise.all([
    (async (): Promise<VersionsIndex | null> => {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            'User-Agent': UPDATER_USER_AGENT,
            Accept: 'application/json',
            'Cache-Control': 'no-cache',
          },
          signal: createTimeoutSignal(VERSIONS_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) {
          await res.body?.cancel?.();
          return null;
        }
        const text = await res.text();
        return parseVersionsIndex(JSON.parse(text));
      } catch {
        return null;
      }
    })(),
    fetchBundledVersionsIndex(repo, env, requestOrigin),
  ]);
  return mergeVersionsIndex(remote, bundled);
}

async function fetchManifestAssetForTag(
  repo: string,
  tag: string,
  assetNames: readonly string[],
  token: string | undefined
): Promise<
  | { kind: 'ok'; parsed: unknown; tag: string }
  | { kind: 'not-found' }
  | { kind: 'error'; message: string; upstreamStatus?: number }
> {
  for (const assetName of assetNames) {
    const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
    let res: Response;
    let redirectTag: string | undefined;
    try {
      const result = await fetchAssetFollowingRedirects(url, token, false);
      res = result.response;
      redirectTag = result.resolvedTag;
    } catch {
      return { kind: 'error', message: `Failed to fetch ${assetName} for ${tag}` };
    }

    if (res.status === 404 || res.status === 401 || res.status === 403) {
      await res.body?.cancel?.();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel?.();
      return {
        kind: 'error',
        message: `Failed to download ${assetName} for ${tag}`,
        upstreamStatus: res.status,
      };
    }

    try {
      const rawText = await res.text();
      return {
        kind: 'ok',
        parsed: JSON.parse(rawText),
        tag: redirectTag || tag,
      };
    } catch {
      continue;
    }
  }
  return { kind: 'not-found' };
}

function noManifestResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      'X-Updater-Status': 'no-manifest',
      'Cache-Control': 'public, max-age=60',
    },
  });
}

function upstreamErrorResponse(message: string, upstreamStatus?: number): Response {
  return new Response(
    JSON.stringify({
      error: message,
      ...(typeof upstreamStatus === 'number' ? { upstreamStatus } : {}),
    }),
    {
      status: 502,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    }
  );
}

type UpstreamFetchOutcome =
  | { kind: 'ok'; payloadJson: string }
  | { kind: 'no-manifest' }
  | { kind: 'error'; message: string; upstreamStatus?: number };

async function fetchManifestViaVersionsIndex(
  repo: string,
  token: string | undefined,
  requestHost: string,
  target: UpdaterTarget,
  versions: VersionsIndex
): Promise<UpstreamFetchOutcome> {
  if (target === 'linux') {
    return { kind: 'no-manifest' };
  }

  if (target === 'android') {
    const entry = versions.android;
    if (!entry) return { kind: 'no-manifest' };
    const fetched = await fetchManifestAssetForTag(
      repo,
      entry.tag,
      ['android-latest.json', 'latest.json'],
      token
    );
    if (fetched.kind === 'not-found') return { kind: 'no-manifest' };
    if (fetched.kind === 'error') return fetched;
    const rewritten = validateAndRewriteManifest(
      fetched.parsed,
      requestHost,
      fetched.tag,
      undefined,
      repo,
      { target: 'android', versionsIndex: versions }
    );
    return rewritten
      ? { kind: 'ok', payloadJson: JSON.stringify(rewritten) }
      : { kind: 'no-manifest' };
  }

  if (target === 'darwin' || target === 'windows') {
    const entry = target === 'darwin' ? versions.macos : versions.windows;
    if (!entry) return { kind: 'no-manifest' };
    const fetched = await fetchManifestAssetForTag(repo, entry.tag, ['latest.json'], token);
    if (fetched.kind === 'not-found') return { kind: 'no-manifest' };
    if (fetched.kind === 'error') return fetched;
    const rewritten = validateAndRewriteManifest(
      fetched.parsed,
      requestHost,
      fetched.tag,
      undefined,
      repo,
      { target, versionsIndex: versions }
    );
    return rewritten
      ? { kind: 'ok', payloadJson: JSON.stringify(rewritten) }
      : { kind: 'no-manifest' };
  }

  // target === 'default': resolve desktop manifest without being broken by Android-only releases
  const macEntry = versions.macos;
  const winEntry = versions.windows;
  let primaryDesktopEntry: PlatformVersionEntry | undefined;
  if (macEntry && winEntry) {
    primaryDesktopEntry =
      compareSemVer(macEntry.version, winEntry.version) >= 0 ? macEntry : winEntry;
  } else {
    primaryDesktopEntry = macEntry || winEntry;
  }

  if (!primaryDesktopEntry) {
    return { kind: 'no-manifest' };
  }

  const fetched = await fetchManifestAssetForTag(
    repo,
    primaryDesktopEntry.tag,
    ['latest.json'],
    token
  );
  if (fetched.kind === 'not-found') return { kind: 'no-manifest' };
  if (fetched.kind === 'error') return fetched;

  const rewritten = validateAndRewriteManifest(
    fetched.parsed,
    requestHost,
    fetched.tag,
    undefined,
    repo,
    { target: 'default', versionsIndex: versions }
  );
  if (!rewritten) return { kind: 'no-manifest' };

  // If macOS and Windows are on identical versions via separate tags (rare), merge both platform sets.
  if (
    macEntry &&
    winEntry &&
    macEntry.tag !== winEntry.tag &&
    compareSemVer(macEntry.version, winEntry.version) === 0
  ) {
    const secondaryEntry = primaryDesktopEntry === macEntry ? winEntry : macEntry;
    const secondaryFetched = await fetchManifestAssetForTag(
      repo,
      secondaryEntry.tag,
      ['latest.json'],
      token
    );
    if (secondaryFetched.kind === 'ok') {
      const secondaryRewritten = validateAndRewriteManifest(
        secondaryFetched.parsed,
        requestHost,
        secondaryFetched.tag,
        undefined,
        repo,
        { target: 'default', versionsIndex: versions }
      );
      if (secondaryRewritten) {
        rewritten.platforms = {
          ...secondaryRewritten.platforms,
          ...rewritten.platforms,
        };
      }
    }
  }

  return { kind: 'ok', payloadJson: JSON.stringify(rewritten) };
}

async function fetchUpstreamManifest(
  repo: string,
  token: string | undefined,
  requestHost: string,
  target: UpdaterTarget,
  env?: DesktopReleaseEnv,
  requestOrigin?: string
): Promise<UpstreamFetchOutcome> {
  // 1. Try per-platform versions.json first so independent releases (android-v*, macos-v*,
  //    windows-v*, linux-v*, desktop-v*) resolve cleanly to their own release tag.
  const versions = await fetchVersionsIndex(repo, token, env, requestOrigin);
  if (versions) {
    return fetchManifestViaVersionsIndex(repo, token, requestHost, target, versions);
  }

  if (target === 'linux') {
    return { kind: 'no-manifest' };
  }

  // 2. Legacy fallback: single unified GitHub Latest Release (`latest.json`).
  let releaseTag: string | undefined;
  let assets: GitHubReleaseAsset[] | undefined;
  let manifestUrl: string | undefined;
  let useApiAssetEndpoint = false;

  if (token) {
    const releaseHeaders = new Headers({
      Accept: 'application/vnd.github+json',
      'User-Agent': UPDATER_USER_AGENT,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      Authorization: `Bearer ${token}`,
    });

    let releaseRes: Response;
    try {
      releaseRes = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        method: 'GET',
        headers: releaseHeaders,
        signal: createTimeoutSignal(UPSTREAM_FETCH_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'error', message: 'Failed to reach GitHub Releases API' };
    }

    if (releaseRes.status === 404 || releaseRes.status === 401) {
      await releaseRes.body?.cancel?.();
      return { kind: 'no-manifest' };
    }

    if (releaseRes.status === 403 || releaseRes.status === 429) {
      await releaseRes.body?.cancel?.();
      manifestUrl = `https://github.com/${repo}/releases/latest/download/latest.json`;
    } else if (!releaseRes.ok) {
      await releaseRes.body?.cancel?.();
      return {
        kind: 'error',
        message: 'GitHub Releases API returned an error',
        upstreamStatus: releaseRes.status,
      };
    } else {
      let releaseData: GitHubReleaseResponse;
      try {
        releaseData = (await releaseRes.json()) as GitHubReleaseResponse;
      } catch {
        return { kind: 'no-manifest' };
      }

      releaseTag = releaseData.tag_name;
      assets = Array.isArray(releaseData.assets) ? releaseData.assets : [];
      const manifestAsset = assets.find((item) => item && item.name === 'latest.json');
      if (!manifestAsset) {
        return { kind: 'no-manifest' };
      }

      useApiAssetEndpoint = Boolean(manifestAsset.url);
      manifestUrl = useApiAssetEndpoint
        ? manifestAsset.url!
        : manifestAsset.browser_download_url || manifestAsset.url;
      if (!manifestUrl) {
        return { kind: 'no-manifest' };
      }
    }
  } else {
    manifestUrl = `https://github.com/${repo}/releases/latest/download/latest.json`;
  }

  let manifestRes: Response;
  let redirectResolvedTag: string | undefined;
  try {
    const result = await fetchAssetFollowingRedirects(
      manifestUrl,
      useApiAssetEndpoint ? token : undefined,
      useApiAssetEndpoint
    );
    manifestRes = result.response;
    redirectResolvedTag = result.resolvedTag;
  } catch {
    return { kind: 'error', message: 'Failed to fetch latest.json asset' };
  }

  if (manifestRes.status === 404 || manifestRes.status === 401 || manifestRes.status === 403) {
    await manifestRes.body?.cancel?.();
    return { kind: 'no-manifest' };
  }

  if (!manifestRes.ok) {
    await manifestRes.body?.cancel?.();
    return {
      kind: 'error',
      message: 'Failed to download latest.json asset',
      upstreamStatus: manifestRes.status,
    };
  }

  let parsedManifest: unknown;
  try {
    const rawText = await manifestRes.text();
    parsedManifest = JSON.parse(rawText);
  } catch {
    return { kind: 'no-manifest' };
  }

  const rewritten = validateAndRewriteManifest(
    parsedManifest,
    requestHost,
    releaseTag || redirectResolvedTag,
    assets,
    repo,
    { target }
  );
  if (!rewritten) {
    return { kind: 'no-manifest' };
  }

  return { kind: 'ok', payloadJson: JSON.stringify(rewritten) };
}

function buildManifestResponse(
  method: string,
  payloadJson: string,
  cacheStatus: 'HIT' | 'STALE-FALLBACK' | 'MISS',
  target: UpdaterTarget
): Response {
  const body = method === 'HEAD' ? null : payloadJson;
  return new Response(body, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'CDN-Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Updater-Status': 'ok',
      'X-Updater-Cache': cacheStatus,
      'X-Updater-Target': target,
    },
  });
}

async function readCachedManifest(
  cacheKey: string,
  edgeCacheRequest: Request
): Promise<CachedManifestRecord | null> {
  const mem = memoryManifestCache.get(cacheKey);
  if (mem) {
    return mem;
  }

  const edgeCache = getEdgeCache();
  if (!edgeCache) {
    return null;
  }

  try {
    const cachedRes = await edgeCache.match(edgeCacheRequest);
    if (!cachedRes || !cachedRes.ok) {
      return null;
    }
    const payloadJson = await cachedRes.text();
    if (!payloadJson) {
      return null;
    }
    const cachedAtHeader = Number(cachedRes.headers.get('X-Cached-At') || '0');
    const cachedAt = Number.isFinite(cachedAtHeader) && cachedAtHeader > 0 ? cachedAtHeader : Date.now();
    const record: CachedManifestRecord = { payloadJson, cachedAt };
    memoryManifestCache.set(cacheKey, record);
    return record;
  } catch {
    return null;
  }
}

async function writeCachedManifest(
  cacheKey: string,
  edgeCacheRequest: Request,
  payloadJson: string
): Promise<void> {
  const now = Date.now();
  memoryManifestCache.set(cacheKey, { payloadJson, cachedAt: now });

  const edgeCache = getEdgeCache();
  if (!edgeCache) {
    return;
  }

  try {
    const cacheResp = new Response(payloadJson, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        'X-Cached-At': String(now),
      },
    });
    await edgeCache.put(edgeCacheRequest, cacheResp);
  } catch {
    // Best-effort edge cache write
  }
}

function fetchAndUpdateCacheDeduplicated(
  cacheKey: string,
  edgeCacheRequest: Request,
  repo: string,
  token: string | undefined,
  requestHost: string,
  target: UpdaterTarget,
  env?: DesktopReleaseEnv,
  requestOrigin?: string
): Promise<UpstreamFetchOutcome> {
  const existing = inFlightManifestFetches.get(cacheKey);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<UpstreamFetchOutcome> => {
    const outcome = await fetchUpstreamManifest(repo, token, requestHost, target, env, requestOrigin);
    if (outcome.kind === 'ok') {
      await writeCachedManifest(cacheKey, edgeCacheRequest, outcome.payloadJson);
    }
    return outcome;
  })().finally(() => {
    inFlightManifestFetches.delete(cacheKey);
  });

  inFlightManifestFetches.set(cacheKey, promise);
  return promise;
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

  const requestUrl = new URL(request.url);
  const repo = resolveDesktopReleaseRepo(env?.DESKTOP_RELEASE_REPO);
  const token = resolveGitHubToken(env?.GITHUB_RELEASE_TOKEN);
  const target = resolveUpdaterTarget(requestUrl, request.headers.get('User-Agent'));
  const forceRefresh = requestUrl.searchParams.get('refresh') === '1';
  const cacheKey = `${requestUrl.host}::${repo}::${target}`;
  const edgeCacheRequest = new Request(
    `https://${requestUrl.host}/__auv_updater_cache/v2/${target}/${repo}`,
    { method: 'GET' }
  );

  let cached: CachedManifestRecord | null = null;
  if (!forceRefresh) {
    cached = await readCachedManifest(cacheKey, edgeCacheRequest);
    if (cached) {
      const ageMs = Date.now() - cached.cachedAt;
      if (ageMs < MANIFEST_FRESH_TTL_MS) {
        return buildManifestResponse(method, cached.payloadJson, 'HIT', target);
      }
      // Once past the short fresh window, synchronously fetch the latest release instead of
      // serving stale-while-revalidate on the first click (which forced users to click twice).
      // Keep `cached` only as an error fallback if GitHub is unreachable.
    }
  }

  const outcome = await fetchAndUpdateCacheDeduplicated(
    cacheKey,
    edgeCacheRequest,
    repo,
    token,
    requestUrl.host,
    target,
    env,
    requestUrl.origin
  );

  if (outcome.kind === 'ok') {
    return buildManifestResponse(method, outcome.payloadJson, 'MISS', target);
  }

  if (outcome.kind === 'no-manifest') {
    return noManifestResponse();
  }

  // Upstream hiccup (timeout / 5xx / GitHub rate limit): fall back to last good cached manifest if still within 24h
  const fallback = cached || (await readCachedManifest(cacheKey, edgeCacheRequest));
  if (fallback && Date.now() - fallback.cachedAt < MANIFEST_STALE_TTL_MS) {
    return buildManifestResponse(method, fallback.payloadJson, 'STALE-FALLBACK', target);
  }

  return upstreamErrorResponse(outcome.message, outcome.upstreamStatus);
};
