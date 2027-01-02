/**
 * Cloudflare Pages Function — Per-File Quark Netdisk Share Manifest
 * (`GET /api/release/quark-shares.json`)
 *
 * Aggregates individual single-file Quark Netdisk share links (`https://pan.quark.cn/s/<pwdId>`)
 * published per release tag by `scripts/upload-release-quark.mjs` (`quark-shares.json` release asset
 * + repo `quark-shares.json`), ensuring every platform download button jumps directly to THAT
 * specific installer file's Quark share page rather than exposing a whole-folder share.
 */

import bundledQuarkShares from '../../../quark-shares.json';
import bundledVersions from '../../../versions.json';
import {
  DEFAULT_DESKTOP_RELEASE_REPO,
  type DesktopReleaseEnv,
  resolveDesktopReleaseRepo,
  type VersionsIndex,
} from '../desktop/latest.json';

interface PagesContext {
  request: Request;
  env?: DesktopReleaseEnv;
}

export interface QuarkSlotShareEntry {
  slot: string;
  fileName: string;
  version: string;
  size?: number;
  pwdId: string;
  shareUrl: string;
}

export interface QuarkSharesManifest {
  schemaVersion: 1;
  updatedAt: string;
  slots: Record<string, QuarkSlotShareEntry>;
}

export interface CanonicalSlotSpec {
  slot: string;
  platform: 'android' | 'macos' | 'windows' | 'linux';
  buildFileName: (versionTag: string) => string;
  aliases: readonly string[];
}

export const CANONICAL_QUARK_SLOTS: readonly CanonicalSlotSpec[] = [
  {
    slot: 'android-phone-tablet-arm64.apk',
    platform: 'android',
    buildFileName: (vTag) => `AUV-${vTag}-Android-Phone-Tablet-arm64.apk`,
    aliases: ['android-mobile-arm64', 'android', 'mobile-arm64'],
  },
  {
    slot: 'androidtv-64bit-arm64.apk',
    platform: 'android',
    buildFileName: (vTag) => `AUV-${vTag}-AndroidTV-64bit-arm64.apk`,
    aliases: ['android-tv-arm64', 'android-tv', 'tv-arm64'],
  },
  {
    slot: 'androidtv-32bit-armv7.apk',
    platform: 'android',
    buildFileName: (vTag) => `AUV-${vTag}-AndroidTV-32bit-armv7.apk`,
    aliases: ['android-tv-armv7', 'tv-armv7'],
  },
  {
    slot: 'macos-applesilicon-m1-m4.dmg',
    platform: 'macos',
    buildFileName: (vTag) => `AUV-${vTag}-macOS-AppleSilicon-M1-M4.dmg`,
    aliases: ['macos-arm64', 'macos', 'darwin-aarch64'],
  },
  {
    slot: 'macos-intel.dmg',
    platform: 'macos',
    buildFileName: (vTag) => `AUV-${vTag}-macOS-Intel.dmg`,
    aliases: ['macos-intel', 'macos-x64', 'darwin-x86_64'],
  },
  {
    slot: 'windows-64bit-setup.exe',
    platform: 'windows',
    buildFileName: (vTag) => `AUV-${vTag}-Windows-64bit-Setup.exe`,
    aliases: ['windows-x64-exe', 'windows', 'windows-x86_64'],
  },
  {
    slot: 'windows-64bit-msi.msi',
    platform: 'windows',
    buildFileName: (vTag) => `AUV-${vTag}-Windows-64bit-MSI.msi`,
    aliases: ['windows-x64-msi'],
  },
  {
    slot: 'linux-64bit.appimage',
    platform: 'linux',
    buildFileName: (vTag) => `AUV-${vTag}-Linux-64bit.AppImage`,
    aliases: ['linux-x64-appimage', 'linux', 'linux-x86_64'],
  },
  {
    slot: 'linux-64bit-ubuntu-debian.deb',
    platform: 'linux',
    buildFileName: (vTag) => `AUV-${vTag}-Linux-64bit-Ubuntu-Debian.deb`,
    aliases: ['linux-x64-deb'],
  },
];

const REVOKED_FOLDER_SHARE_PWD_IDS = new Set(['bb4fcb8535cc']);
const QUARK_SHARE_URL_REGEX = /^https:\/\/pan\.quark\.cn\/s\/([A-Za-z0-9]+)$/;
const ASSET_SLOT_EXTRACT_REGEX =
  /^auv-(?:(?:android|macos|windows|linux|desktop)-)?v\d+\.\d+\.\d+-(.+)$/i;
const VALID_TAG_REGEX =
  /^(?:(?:android|macos|windows|linux|desktop)-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)/;
const FETCH_TIMEOUT_MS = 3_500;
const CACHE_TTL_MS = 30_000;

const SLOT_LOOKUP_MAP: ReadonlyMap<string, CanonicalSlotSpec> = (() => {
  const map = new Map<string, CanonicalSlotSpec>();
  for (const spec of CANONICAL_QUARK_SLOTS) {
    map.set(spec.slot.toLowerCase(), spec);
    for (const alias of spec.aliases) {
      map.set(alias.toLowerCase(), spec);
    }
  }
  return map;
})();

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, User-Agent',
};

interface CachedQuarkShares {
  manifest: QuarkSharesManifest;
  cachedAt: number;
}

const memoryCache = new Map<string, CachedQuarkShares>();

export function resetQuarkSharesCacheForTests(): void {
  memoryCache.clear();
}

export function resolveCanonicalQuarkSlot(rawInput: string): CanonicalSlotSpec | null {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return null;
  }
  const lower = decoded.trim().toLowerCase();
  const direct = SLOT_LOOKUP_MAP.get(lower);
  if (direct) return direct;

  const assetMatch = lower.match(ASSET_SLOT_EXTRACT_REGEX);
  if (assetMatch?.[1]) {
    return SLOT_LOOKUP_MAP.get(assetMatch[1]) ?? null;
  }
  return null;
}

function compareSemVer(a: string, b: string): number {
  const cleanA = String(a || '').trim().replace(/^v/i, '');
  const cleanB = String(b || '').trim().replace(/^v/i, '');
  const mA = cleanA.match(SEMVER_REGEX);
  const mB = cleanB.match(SEMVER_REGEX);
  if (!mA || !mB) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(mA[i]) - Number(mB[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

function createTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

export function parseQuarkSharesManifest(raw: unknown): QuarkSharesManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawSlots = obj.slots;
  if (!rawSlots || typeof rawSlots !== 'object' || Array.isArray(rawSlots)) return null;

  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : '1970-01-01T00:00:00.000Z';

  const slots: Record<string, QuarkSlotShareEntry> = {};
  for (const [rawKey, val] of Object.entries(rawSlots as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const item = val as Record<string, unknown>;
    const spec =
      resolveCanonicalQuarkSlot(typeof item.slot === 'string' ? item.slot : rawKey) ||
      resolveCanonicalQuarkSlot(rawKey) ||
      (typeof item.fileName === 'string' ? resolveCanonicalQuarkSlot(item.fileName) : null);
    if (!spec) continue;

    const rawUrl = typeof item.shareUrl === 'string' ? item.shareUrl.trim() : '';
    const rawPwd = typeof item.pwdId === 'string' ? item.pwdId.trim() : '';
    const urlMatch = rawUrl.match(QUARK_SHARE_URL_REGEX);
    const pwdId = urlMatch?.[1] || (/^[A-Za-z0-9]+$/.test(rawPwd) ? rawPwd : '');
    if (!pwdId || REVOKED_FOLDER_SHARE_PWD_IDS.has(pwdId.toLowerCase())) {
      continue;
    }

    const shareUrl = `https://pan.quark.cn/s/${pwdId}`;
    const fileName = typeof item.fileName === 'string' ? item.fileName.trim() : '';
    const versionFromFile = fileName.match(/v(\d+\.\d+\.\d+)/i)?.[1] || '';
    const version =
      (typeof item.version === 'string' && SEMVER_REGEX.test(item.version.trim())
        ? item.version.trim()
        : versionFromFile) || '0.0.0';
    const size = typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : undefined;

    slots[spec.slot] = {
      slot: spec.slot,
      fileName: fileName || spec.buildFileName(`v${version}`),
      version,
      ...(size && size > 0 ? { size } : {}),
      pwdId,
      shareUrl,
    };
  }

  return {
    schemaVersion: 1,
    updatedAt,
    slots,
  };
}

export function mergeQuarkSharesManifests(
  manifests: ReadonlyArray<QuarkSharesManifest | null | undefined>
): QuarkSharesManifest {
  const mergedSlots: Record<string, QuarkSlotShareEntry & { _updatedAt: string }> = {};
  let latestUpdatedAt = '1970-01-01T00:00:00.000Z';

  for (const m of manifests) {
    if (!m) continue;
    if (m.updatedAt > latestUpdatedAt) {
      latestUpdatedAt = m.updatedAt;
    }
    for (const [slotKey, entry] of Object.entries(m.slots)) {
      const prev = mergedSlots[slotKey];
      if (!prev) {
        mergedSlots[slotKey] = { ...entry, _updatedAt: m.updatedAt };
        continue;
      }
      const verCmp = compareSemVer(entry.version, prev.version);
      if (verCmp > 0 || (verCmp === 0 && m.updatedAt >= prev._updatedAt)) {
        mergedSlots[slotKey] = { ...entry, _updatedAt: m.updatedAt };
      }
    }
  }

  const cleanSlots: Record<string, QuarkSlotShareEntry> = {};
  for (const [slotKey, { _updatedAt: _, ...rest }] of Object.entries(mergedSlots)) {
    cleanSlots[slotKey] = rest;
  }

  return {
    schemaVersion: 1,
    updatedAt: latestUpdatedAt,
    slots: cleanSlots,
  };
}

async function fetchJsonSafe(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'AUV-Release-Quark-Resolver',
        Accept: 'application/json',
        'Cache-Control': 'no-cache',
      },
      redirect: 'follow',
      signal: createTimeoutSignal(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}

function parseVersionsTags(raw: unknown): VersionsIndex {
  const out: VersionsIndex = {};
  if (!raw || typeof raw !== 'object') return out;
  const obj = raw as Record<string, unknown>;
  for (const key of ['android', 'macos', 'windows', 'linux'] as const) {
    const entry = obj[key] as { version?: unknown; tag?: unknown } | undefined;
    if (
      entry &&
      typeof entry === 'object' &&
      typeof entry.version === 'string' &&
      typeof entry.tag === 'string' &&
      VALID_TAG_REGEX.test(entry.tag.trim())
    ) {
      out[key] = { version: entry.version.trim(), tag: entry.tag.trim() };
    }
  }
  return out;
}

export async function resolveLatestQuarkShares(
  env?: DesktopReleaseEnv
): Promise<{ manifest: QuarkSharesManifest; versions: VersionsIndex }> {
  const repo = resolveDesktopReleaseRepo(env?.DESKTOP_RELEASE_REPO);
  const cached = memoryCache.get(repo);
  const bundledVer = parseVersionsTags(bundledVersions);

  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return { manifest: cached.manifest, versions: bundledVer };
  }

  const [remoteVerRaw, remoteRepoSharesRaw] = await Promise.all([
    repo === DEFAULT_DESKTOP_RELEASE_REPO
      ? fetchJsonSafe(`https://raw.githubusercontent.com/${repo}/main/versions.json`)
      : Promise.resolve(null),
    repo === DEFAULT_DESKTOP_RELEASE_REPO
      ? fetchJsonSafe(`https://raw.githubusercontent.com/${repo}/main/quark-shares.json`)
      : Promise.resolve(null),
  ]);

  const remoteVer = parseVersionsTags(remoteVerRaw);
  const effectiveVersions: VersionsIndex = {
    android: remoteVer.android || bundledVer.android,
    macos: remoteVer.macos || bundledVer.macos,
    windows: remoteVer.windows || bundledVer.windows,
    linux: remoteVer.linux || bundledVer.linux,
  };

  const uniqueTags = Array.from(
    new Set(
      [
        effectiveVersions.android?.tag,
        effectiveVersions.macos?.tag,
        effectiveVersions.windows?.tag,
        effectiveVersions.linux?.tag,
      ].filter((t): t is string => Boolean(t && VALID_TAG_REGEX.test(t)))
    )
  );

  const releaseManifests = await Promise.all(
    uniqueTags.map(async (tag) => {
      const raw = await fetchJsonSafe(
        `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/quark-shares.json`
      );
      return parseQuarkSharesManifest(raw);
    })
  );

  const merged = mergeQuarkSharesManifests([
    parseQuarkSharesManifest(bundledQuarkShares),
    parseQuarkSharesManifest(remoteRepoSharesRaw),
    ...releaseManifests,
  ]);

  if (Object.keys(merged.slots).length > 0) {
    memoryCache.set(repo, { manifest: merged, cachedAt: Date.now() });
  }

  return { manifest: merged, versions: effectiveVersions };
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

  const { manifest } = await resolveLatestQuarkShares(context.env);
  const body = JSON.stringify(manifest);
  const headers: Record<string, string> = {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=30, stale-while-revalidate=300',
  };

  return new Response(method === 'HEAD' ? null : body, {
    status: 200,
    headers,
  });
};
