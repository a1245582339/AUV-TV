// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  onRequest as downloadOnRequest,
  resetDownloadMirrorCacheForTests,
  validateReleaseAsset,
  validateReleaseTag,
} from '../../functions/api/desktop/download/[tag]/[asset]';
import {
  onRequest as latestOnRequest,
  resetManifestCacheForTests,
  rewritePlatformAssetUrl,
} from '../../functions/api/desktop/latest.json';

type FetchMock = ReturnType<typeof vi.fn>;

function installFetchMock(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): FetchMock {
  const mock = vi.fn(impl);
  vi.stubGlobal('fetch', mock);
  return mock;
}

function getHeader(init: RequestInit | undefined, name: string): string | null {
  if (!init?.headers) return null;
  return new Headers(init.headers).get(name);
}

afterEach(() => {
  resetManifestCacheForTests();
  resetDownloadMirrorCacheForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Cloudflare Pages Desktop Updater Feed (/api/desktop/latest.json)', () => {
  it('fetches latest.json directly from a public repo without hitting api.github.com, rewrites GitHub asset URLs to request host, and preserves non-GitHub URLs', async () => {
    const manifestPayload = {
      version: '1.2.0',
      notes: '地道影视 v1.2.0 更新内容：\n- 正式更名为「地道影视」',
      pub_date: '2026-12-23T07:17:29Z',
      platforms: {
        'darwin-aarch64': {
          signature: 'SIG_MAC_ARM64',
          url: 'https://github.com/a1245582339/auv-releases/releases/download/v1.2.0/AUV-v1.2.0-macOS-AppleSilicon-M1-M4.app.tar.gz',
        },
        'darwin-x86_64': {
          signature: 'SIG_MAC_INTEL',
          url: 'https://github.com/a1245582339/auv-releases/releases/latest/download/AUV-v1.2.0-macOS-Intel.app.tar.gz',
        },
        'windows-x86_64-msi': {
          signature: 'SIG_WIN_MSI',
          url: 'https://cdn.example.com/auv/AUV-v1.2.0-Windows-64bit-MSI.msi',
        },
      },
    };

    const fetchMock = installFetchMock(async (input, init) => {
      const url = String(input);
      if (url === 'https://raw.githubusercontent.com/a1245582339/auv-releases/main/versions.json') {
        return new Response('Not Found', { status: 404 });
      }
      if (url === 'https://github.com/a1245582339/auv-releases/releases/latest/download/latest.json') {
        expect(getHeader(init, 'User-Agent')).toBe('AUV-Desktop-Updater');
        expect(getHeader(init, 'Authorization')).toBeNull();
        return new Response(null, {
          status: 302,
          headers: {
            Location: 'https://github.com/a1245582339/auv-releases/releases/download/v1.2.0/latest.json',
          },
        });
      }

      if (url === 'https://github.com/a1245582339/auv-releases/releases/download/v1.2.0/latest.json') {
        return new Response(JSON.stringify(manifestPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const res = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: { DESKTOP_RELEASE_REPO: 'a1245582339/auv-releases' },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(res.headers.get('X-Updater-Cache')).toBe('MISS');
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const body = await res.json();
    expect(body.version).toBe('1.2.0');
    expect(body.notes).toBe(manifestPayload.notes);
    expect(body.pub_date).toBe('2026-12-23T07:17:29Z');
    expect(body.platforms['darwin-aarch64']).toEqual({
      signature: 'SIG_MAC_ARM64',
      url: 'https://auvtv.bbroot.com/api/desktop/download/v1.2.0/AUV-v1.2.0-macOS-AppleSilicon-M1-M4.app.tar.gz',
    });
    expect(body.platforms['darwin-x86_64']).toEqual({
      signature: 'SIG_MAC_INTEL',
      url: 'https://auvtv.bbroot.com/api/desktop/download/v1.2.0/AUV-v1.2.0-macOS-Intel.app.tar.gz',
    });
    // Non-GitHub CDN URL must be preserved verbatim
    expect(body.platforms['windows-x86_64-msi']).toEqual({
      signature: 'SIG_WIN_MSI',
      url: 'https://cdn.example.com/auv/AUV-v1.2.0-Windows-64bit-MSI.msi',
    });
  });

  it('fetches latest.json from private repo using GITHUB_RELEASE_TOKEN and strips Authorization on 302 redirect', async () => {
    const fetchMock = installFetchMock(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/a1245582339/AUV-TV/releases/latest') {
        expect(getHeader(init, 'Authorization')).toBe('Bearer ghp_test_secret_token');
        return new Response(
          JSON.stringify({
            tag_name: 'v1.1.2',
            assets: [
              {
                id: 777,
                name: 'latest.json',
                url: 'https://api.github.com/repos/a1245582339/AUV-TV/releases/assets/777',
                browser_download_url:
                  'https://github.com/a1245582339/AUV-TV/releases/download/v1.1.2/latest.json',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url === 'https://api.github.com/repos/a1245582339/AUV-TV/releases/assets/777') {
        expect(getHeader(init, 'Authorization')).toBe('Bearer ghp_test_secret_token');
        expect(getHeader(init, 'Accept')).toBe('application/octet-stream');
        return new Response(null, {
          status: 302,
          headers: {
            Location: 'https://objects.githubusercontent.com/github-production-release-asset/signed-manifest',
          },
        });
      }

      if (url === 'https://objects.githubusercontent.com/github-production-release-asset/signed-manifest') {
        // Must NOT leak GitHub Bearer token to cross-origin blob storage
        expect(getHeader(init, 'Authorization')).toBeNull();
        return new Response(
          JSON.stringify({
            version: '1.1.2',
            platforms: {
              'windows-x86_64': {
                signature: 'SIG_WIN',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/v1.1.2/AUV-v1.1.2-Windows-64bit-Setup.exe',
              },
            },
          }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const res = await latestOnRequest({
      request: new Request('https://auvtv.ccwu.cc/api/desktop/latest.json'),
      env: { GITHUB_RELEASE_TOKEN: 'ghp_test_secret_token' },
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const body = await res.json();
    expect(body.platforms['windows-x86_64'].url).toBe(
      'https://auvtv.ccwu.cc/api/desktop/download/v1.1.2/AUV-v1.1.2-Windows-64bit-Setup.exe'
    );
  });

  it('returns graceful 204 No Content when release has no latest.json asset yet (e.g. v1.1.1)', async () => {
    installFetchMock(async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v1.1.1',
          assets: [
            {
              name: 'AUV-v1.1.1-macOS-AppleSilicon-M1-M4.dmg',
              browser_download_url:
                'https://github.com/a1245582339/AUV-TV/releases/download/v1.1.1/AUV-v1.1.1-macOS-AppleSilicon-M1-M4.dmg',
            },
          ],
        }),
        { status: 200 }
      )
    );

    const res = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: { GITHUB_RELEASE_TOKEN: 'ghp_test_token' },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('X-Updater-Status')).toBe('no-manifest');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(await res.text()).toBe('');
  });

  it('returns graceful 204 No Content when direct release URL returns 404 (no releases or no latest.json)', async () => {
    installFetchMock(async () => new Response('Not Found', { status: 404 }));

    const res = await latestOnRequest({
      request: new Request('https://auvbox.bbroot.com/api/desktop/latest.json'),
      env: {},
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('X-Updater-Status')).toBe('no-manifest');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
  });

  it('returns graceful 204 No Content when latest.json is missing version or platforms', async () => {
    installFetchMock(async () => new Response(JSON.stringify({ version: '1.1.2' }), { status: 200 }));

    const res = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: {},
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('X-Updater-Status')).toBe('no-manifest');
  });

  it('preserves non-GitHub URLs directly in rewritePlatformAssetUrl', () => {
    expect(
      rewritePlatformAssetUrl('https://r2.auvtv.ccwu.cc/releases/AUV.dmg', 'auvtv.bbroot.com', 'v1.1.2')
    ).toBe('https://r2.auvtv.ccwu.cc/releases/AUV.dmg');
    expect(
      rewritePlatformAssetUrl(
        'https://github.com/a1245582339/AUV-TV/releases/download/v1.1.2/AUV-v1.1.2-macOS-Intel.app.tar.gz',
        'auvbox.bbroot.com',
        'v1.1.2'
      )
    ).toBe('https://auvbox.bbroot.com/api/desktop/download/v1.1.2/AUV-v1.1.2-macOS-Intel.app.tar.gz');
  });

  it('supports HEAD requests and rejects POST with 405', async () => {
    installFetchMock(async () => new Response(null, { status: 404 }));
    const headRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json', { method: 'HEAD' }),
    });
    expect(headRes.status).toBe(204);

    const postRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json', { method: 'POST' }),
    });
    expect(postRes.status).toBe(405);
  });

  it('serves subsequent requests from cache (HIT) without calling GitHub again and falls back to stale cache on upstream error', async () => {
    let manifestCallCount = 0;
    installFetchMock(async (input) => {
      const url = String(input);
      if (url.endsWith('/versions.json')) {
        return new Response('Not Found', { status: 404 });
      }
      manifestCallCount++;
      if (manifestCallCount === 1) {
        return new Response(
          JSON.stringify({
            version: '1.5.1',
            notes: 'v1.5.1',
            platforms: {
              'darwin-aarch64': {
                signature: 'SIG',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.1/AUV-v1.5.1-macOS-AppleSilicon-M1-M4.app.tar.gz',
              },
            },
          }),
          { status: 200 }
        );
      }
      throw new Error('Upstream GitHub down');
    });

    const first = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: {},
    });
    expect(first.status).toBe(200);
    expect(first.headers.get('X-Updater-Cache')).toBe('MISS');
    expect(manifestCallCount).toBe(1);

    const second = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: {},
    });
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Updater-Cache')).toBe('HIT');
    expect(manifestCallCount).toBe(1);

    // Forced refresh with upstream failure falls back to stale cached manifest instead of 502
    const third = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?refresh=1'),
      env: {},
    });
    expect(third.status).toBe(200);
    expect(third.headers.get('X-Updater-Cache')).toBe('STALE-FALLBACK');
    const body = await third.json();
    expect(body.version).toBe('1.5.1');
    expect(manifestCallCount).toBe(2);
  });

  it('synchronously fetches the newest release on the FIRST click after fresh TTL expires (no double-click stale response) and merges bundled Pages versions.json', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-29T06:00:00Z'));
      let releaseStep = 1;

      installFetchMock(async (input) => {
        const url = String(input);
        if (url === 'https://raw.githubusercontent.com/a1245582339/AUV-TV/main/versions.json') {
          // Simulate raw.githubusercontent.com 5-min Fastly cache still holding 1.5.24 on step 2
          return new Response(
            JSON.stringify({ android: { version: '1.5.24', tag: 'android-v1.5.24' } }),
            { status: 200 }
          );
        }
        if (url.includes('/android-v1.5.24/android-latest.json')) {
          return new Response(
            JSON.stringify({
              version: '1.5.24',
              tag: 'android-v1.5.24',
              android: {
                'mobile-arm64': {
                  url: 'https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.24/AUV-v1.5.24-Android-Phone-Tablet-arm64.apk',
                },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('/android-v1.5.25/android-latest.json')) {
          return new Response(
            JSON.stringify({
              version: '1.5.25',
              tag: 'android-v1.5.25',
              android: {
                'mobile-arm64': {
                  url: 'https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.25/AUV-v1.5.25-Android-Phone-Tablet-arm64.apk',
                },
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const envWithAssets = {
        ASSETS: {
          fetch: async () =>
            new Response(
              JSON.stringify({
                android:
                  releaseStep === 1
                    ? { version: '1.5.24', tag: 'android-v1.5.24' }
                    : { version: '1.5.25', tag: 'android-v1.5.25' },
              }),
              { status: 200 }
            ),
        },
      };

      const first = await latestOnRequest({
        request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?target=android'),
        env: envWithAssets,
      });
      expect(first.status).toBe(200);
      expect(first.headers.get('Cache-Control')).toContain('no-store');
      expect((await first.json()).version).toBe('1.5.24');

      // Advance past 30s fresh TTL after new release v1.5.25 deploys
      releaseStep = 2;
      vi.advanceTimersByTime(35_000);

      // Single click (no ?refresh=1) must return v1.5.25 immediately on the FIRST try!
      const afterRelease = await latestOnRequest({
        request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?target=android'),
        env: envWithAssets,
      });
      expect(afterRelease.status).toBe(200);
      expect(afterRelease.headers.get('X-Updater-Cache')).toBe('MISS');
      expect((await afterRelease.json()).version).toBe('1.5.25');
    } finally {
      vi.useRealTimers();
    }
  });

  it('routes independent per-platform tags via versions.json (?target=android|darwin|windows|linux & legacy okhttp UA)', async () => {
    const versionsJson = {
      android: { version: '1.5.6', tag: 'android-v1.5.6' },
      macos: { version: '1.5.7', tag: 'macos-v1.5.7' },
      windows: { version: '1.5.5', tag: 'v1.5.5' },
      linux: { version: '1.5.5', tag: 'v1.5.5' },
      web: '1.5.5',
    };

    installFetchMock(async (input) => {
      const url = String(input);
      if (url === 'https://raw.githubusercontent.com/a1245582339/AUV-TV/main/versions.json') {
        return new Response(JSON.stringify(versionsJson), { status: 200 });
      }
      if (
        url ===
        'https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.6/android-latest.json'
      ) {
        return new Response(
          JSON.stringify({
            version: '1.5.6',
            tag: 'android-v1.5.6',
            notes: '安卓独立更新 v1.5.6',
            android: {
              'mobile-arm64': {
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk',
              },
            },
          }),
          { status: 200 }
        );
      }
      if (
        url ===
        'https://github.com/a1245582339/AUV-TV/releases/download/macos-v1.5.7/latest.json'
      ) {
        return new Response(
          JSON.stringify({
            version: '1.5.7',
            tag: 'macos-v1.5.7',
            notes: 'macOS 独立更新 v1.5.7',
            platforms: {
              'darwin-aarch64': {
                signature: 'SIG_MAC_157',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/macos-v1.5.7/AUV-v1.5.7-macOS-AppleSilicon-M1-M4.app.tar.gz',
              },
            },
          }),
          { status: 200 }
        );
      }
      if (
        url ===
        'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.5/latest.json'
      ) {
        return new Response(
          JSON.stringify({
            version: '1.5.5',
            notes: '统一版 v1.5.5',
            platforms: {
              'darwin-aarch64': {
                signature: 'SIG_MAC_155',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.5/AUV-v1.5.5-macOS-AppleSilicon-M1-M4.app.tar.gz',
              },
              'windows-x86_64': {
                signature: 'SIG_WIN_155',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.5/AUV-v1.5.5-Windows-64bit-Setup.exe',
              },
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    // 1. Explicit Android target
    const androidRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?target=android'),
    });
    expect(androidRes.status).toBe(200);
    expect(androidRes.headers.get('X-Updater-Target')).toBe('android');
    const androidBody = await androidRes.json();
    expect(androidBody.version).toBe('1.5.6');
    expect(androidBody.tag).toBe('android-v1.5.6');
    expect(androidBody.android['mobile-arm64'].url).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk'
    );
    expect(androidBody.android['mobile-arm64'].mirrors[0]).toBe(
      'https://wget.la/https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk'
    );

    // 2. Legacy Android client (no ?target=, OkHttp UA) auto-routes to android channel
    const legacyAndroidRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json', {
        headers: { 'User-Agent': 'okhttp/4.12.0' },
      }),
    });
    expect(legacyAndroidRes.status).toBe(200);
    expect(legacyAndroidRes.headers.get('X-Updater-Target')).toBe('android');
    expect((await legacyAndroidRes.json()).version).toBe('1.5.6');

    // 3. macOS target gets macOS v1.5.7 only
    const macRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?target=darwin&arch=aarch64'),
    });
    expect(macRes.status).toBe(200);
    const macBody = await macRes.json();
    expect(macBody.version).toBe('1.5.7');
    expect(macBody.tag).toBe('macos-v1.5.7');
    expect(Object.keys(macBody.platforms)).toEqual(['darwin-aarch64']);
    expect(macBody.platforms['darwin-aarch64'].url).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/macos-v1.5.7/AUV-v1.5.7-macOS-AppleSilicon-M1-M4.app.tar.gz'
    );

    // 4. Windows target stays on Windows v1.5.5 and only sees windows-* platform entries
    const winRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?target=windows&arch=x86_64'),
    });
    expect(winRes.status).toBe(200);
    const winBody = await winRes.json();
    expect(winBody.version).toBe('1.5.5');
    expect(Object.keys(winBody.platforms)).toEqual(['windows-x86_64']);
    expect(winBody.downloads['android-mobile-arm64']).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk'
    );
    expect(winBody.downloads['macos-arm64']).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/macos-v1.5.7/AUV-v1.5.7-macOS-AppleSilicon-M1-M4.dmg'
    );

    // 5. Linux target returns graceful 204 No Content
    const linuxRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json?target=linux'),
    });
    expect(linuxRes.status).toBe(204);
  });
});

describe('Cloudflare Pages Desktop Release Proxy (/api/desktop/download/[tag]/[asset])', () => {
  it('validates tag and asset patterns strictly', () => {
    expect(validateReleaseTag('v1.1.2')).toBe('v1.1.2');
    expect(validateReleaseTag('v2.0.0-beta.1')).toBe('v2.0.0-beta.1');
    expect(validateReleaseTag('android-v1.5.6')).toBe('android-v1.5.6');
    expect(validateReleaseTag('macos-v1.5.6')).toBe('macos-v1.5.6');
    expect(validateReleaseTag('windows-v1.5.6')).toBe('windows-v1.5.6');
    expect(validateReleaseTag('linux-v1.5.6')).toBe('linux-v1.5.6');
    expect(validateReleaseTag('desktop-v1.5.6')).toBe('desktop-v1.5.6');
    expect(validateReleaseTag('ios-v1.5.6')).toBeNull();
    expect(validateReleaseTag('1.1.2')).toBeNull();
    expect(validateReleaseTag('v1.1')).toBeNull();
    expect(validateReleaseTag('v1.1.2-..')).toBeNull();
    expect(validateReleaseTag('../v1.1.2')).toBeNull();

    expect(validateReleaseAsset('AUV-v1.1.2-macOS-AppleSilicon-M1-M4.app.tar.gz')).toBe(
      'AUV-v1.1.2-macOS-AppleSilicon-M1-M4.app.tar.gz'
    );
    expect(validateReleaseAsset('AUV-v1.1.2-macOS-Intel.dmg')).toBe('AUV-v1.1.2-macOS-Intel.dmg');
    expect(validateReleaseAsset('AUV-v1.1.2-Windows-64bit-Setup.exe')).toBe(
      'AUV-v1.1.2-Windows-64bit-Setup.exe'
    );
    expect(validateReleaseAsset('AUV-v1.1.2-Windows-64bit-MSI.msi')).toBe(
      'AUV-v1.1.2-Windows-64bit-MSI.msi'
    );
    expect(validateReleaseAsset('AUV-v1.1.2-Linux-64bit.AppImage')).toBe(
      'AUV-v1.1.2-Linux-64bit.AppImage'
    );
    expect(validateReleaseAsset('AUV-v1.1.2-Linux-64bit-Ubuntu-Debian.deb')).toBe(
      'AUV-v1.1.2-Linux-64bit-Ubuntu-Debian.deb'
    );

    // Rejected filenames
    expect(validateReleaseAsset('../AUV-v1.1.2.dmg')).toBeNull();
    expect(validateReleaseAsset('AUV-..evil.dmg')).toBeNull();
    expect(validateReleaseAsset('AUV-v1.1.2.app.tar.gz.sig')).toBeNull();
    expect(validateReleaseAsset('AUV-v1.1.2.zip')).toBeNull();
    expect(validateReleaseAsset('latest.json')).toBeNull();
    expect(validateReleaseAsset('other-v1.1.2.dmg')).toBeNull();
  });

  it('streams matching release asset with caching headers and strips token on redirect', async () => {
    const binaryPayload = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xaa, 0xbb, 0xcc, 0xdd]);
    const fetchMock = installFetchMock(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/a1245582339/AUV-TV/releases/tags/v1.1.2') {
        expect(getHeader(init, 'Authorization')).toBe('Bearer ghp_private_key');
        return new Response(
          JSON.stringify({
            tag_name: 'v1.1.2',
            assets: [
              {
                name: 'AUV-v1.1.2-macOS-AppleSilicon-M1-M4.app.tar.gz',
                url: 'https://api.github.com/repos/a1245582339/AUV-TV/releases/assets/555',
                browser_download_url:
                  'https://github.com/a1245582339/AUV-TV/releases/download/v1.1.2/AUV-v1.1.2-macOS-AppleSilicon-M1-M4.app.tar.gz',
                content_type: 'application/gzip',
                size: binaryPayload.byteLength,
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url === 'https://api.github.com/repos/a1245582339/AUV-TV/releases/assets/555') {
        expect(getHeader(init, 'Accept')).toBe('application/octet-stream');
        expect(getHeader(init, 'Authorization')).toBe('Bearer ghp_private_key');
        return new Response(null, {
          status: 302,
          headers: {
            Location: 'https://objects.githubusercontent.com/release-blob/auv-arm64.tar.gz?sig=abc',
          },
        });
      }

      if (url === 'https://objects.githubusercontent.com/release-blob/auv-arm64.tar.gz?sig=abc') {
        expect(getHeader(init, 'Authorization')).toBeNull();
        return new Response(binaryPayload, {
          status: 200,
          headers: {
            'Content-Type': 'application/gzip',
            'Content-Length': String(binaryPayload.byteLength),
          },
        });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const asset = 'AUV-v1.1.2-macOS-AppleSilicon-M1-M4.app.tar.gz';
    const res = await downloadOnRequest({
      request: new Request(`https://auvtv.bbroot.com/api/desktop/download/v1.1.2/${asset}`),
      params: { tag: 'v1.1.2', asset },
      env: { GITHUB_RELEASE_TOKEN: 'ghp_private_key' },
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.headers.get('Content-Type')).toBe('application/gzip');
    expect(res.headers.get('Content-Length')).toBe(String(binaryPayload.byteLength));
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename="${asset}"`);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');

    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes)).toEqual(Array.from(binaryPayload));
  });

  it('returns 400 on invalid tag, path traversal, encoded slashes, or disallowed extension without calling upstream', async () => {
    const fetchMock = installFetchMock(async () => {
      throw new Error('Upstream fetch must not be called for invalid input');
    });

    const invalidCases: Array<{ url: string; params: { tag: string; asset: string } }> = [
      {
        url: 'https://auvtv.bbroot.com/api/desktop/download/1.1.2/AUV-v1.1.2-macOS-Intel.dmg',
        params: { tag: '1.1.2', asset: 'AUV-v1.1.2-macOS-Intel.dmg' },
      },
      {
        url: 'https://auvtv.bbroot.com/api/desktop/download/v1.1.2/..%2Fsecret.dmg',
        params: { tag: 'v1.1.2', asset: '../secret.dmg' },
      },
      {
        url: 'https://auvtv.bbroot.com/api/desktop/download/v1.1.2/AUV-..traversal.dmg',
        params: { tag: 'v1.1.2', asset: 'AUV-..traversal.dmg' },
      },
      {
        url: 'https://auvtv.bbroot.com/api/desktop/download/v1.1.2/AUV-v1.1.2-script.sh',
        params: { tag: 'v1.1.2', asset: 'AUV-v1.1.2-script.sh' },
      },
      {
        url: 'https://auvtv.bbroot.com/api/desktop/download/v1.1.2/latest.json',
        params: { tag: 'v1.1.2', asset: 'latest.json' },
      },
      {
        url: 'https://auvtv.bbroot.com/api/desktop/download/v1.1.2/AUV-v1.1.2-Windows-64bit-Setup.exe.sig',
        params: { tag: 'v1.1.2', asset: 'AUV-v1.1.2-Windows-64bit-Setup.exe.sig' },
      },
    ];

    for (const testCase of invalidCases) {
      const res = await downloadOnRequest({
        request: new Request(testCase.url),
        params: testCase.params,
        env: {},
      });
      expect(res.status).toBe(400);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 404 when the requested release tag or asset does not exist', async () => {
    installFetchMock(async (input) => {
      const url = String(input);
      if (url.endsWith('/releases/tags/v9.9.9')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      if (url.endsWith('/releases/tags/v1.1.2')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.1.2',
            assets: [
              {
                name: 'AUV-v1.1.2-macOS-Intel.dmg',
                browser_download_url:
                  'https://github.com/a1245582339/AUV-TV/releases/download/v1.1.2/AUV-v1.1.2-macOS-Intel.dmg',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/releases/download/v9.9.9/')) {
        return new Response('Not Found', { status: 404 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const missingTagRes = await downloadOnRequest({
      request: new Request(
        'https://auvtv.bbroot.com/api/desktop/download/v9.9.9/AUV-v9.9.9-macOS-Intel.dmg'
      ),
      params: { tag: 'v9.9.9', asset: 'AUV-v9.9.9-macOS-Intel.dmg' },
    });
    expect(missingTagRes.status).toBe(404);

    const missingAssetRes = await downloadOnRequest({
      request: new Request(
        'https://auvtv.bbroot.com/api/desktop/download/v1.1.2/AUV-v1.1.2-Windows-64bit-Setup.exe'
      ),
      params: { tag: 'v1.1.2', asset: 'AUV-v1.1.2-Windows-64bit-Setup.exe' },
      env: { GITHUB_RELEASE_TOKEN: 'ghp_test_token' },
    });
    expect(missingAssetRes.status).toBe(404);
  });

  it('supports public repo direct download without api.github.com, Range 206 streaming, HEAD, and 405', async () => {
    const partialChunk = new Uint8Array([1, 2, 3, 4]);
    installFetchMock(async (input, init) => {
      const url = String(input);
      if (
        url ===
        'https://github.com/a1245582339/auv-releases/releases/download/v1.1.2/AUV-v1.1.2-Windows-64bit-Setup.exe'
      ) {
        expect(getHeader(init, 'Authorization')).toBeNull();
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': '1024',
              'Accept-Ranges': 'bytes',
            },
          });
        }
        const range = getHeader(init, 'Range');
        if (range === 'bytes=0-3') {
          return new Response(partialChunk, {
            status: 206,
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': '4',
              'Content-Range': 'bytes 0-3/1024',
              'Accept-Ranges': 'bytes',
            },
          });
        }
        return new Response(partialChunk, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': '1024',
          },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    const asset = 'AUV-v1.1.2-Windows-64bit-Setup.exe';
    const rangeRes = await downloadOnRequest({
      request: new Request(`https://auvtv.bbroot.com/api/desktop/download/v1.1.2/${asset}`, {
        headers: { Range: 'bytes=0-3' },
      }),
      params: { tag: 'v1.1.2', asset },
      env: { DESKTOP_RELEASE_REPO: 'a1245582339/auv-releases' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('Content-Range')).toBe('bytes 0-3/1024');
    expect(rangeRes.headers.get('Accept-Ranges')).toBe('bytes');
    expect(Array.from(new Uint8Array(await rangeRes.arrayBuffer()))).toEqual([1, 2, 3, 4]);

    const headRes = await downloadOnRequest({
      request: new Request(`https://auvtv.bbroot.com/api/desktop/download/v1.1.2/${asset}`, {
        method: 'HEAD',
      }),
      params: { tag: 'v1.1.2', asset },
      env: { DESKTOP_RELEASE_REPO: 'a1245582339/auv-releases' },
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Content-Length')).toBe('1024');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const postRes = await downloadOnRequest({
      request: new Request(`https://auvtv.bbroot.com/api/desktop/download/v1.1.2/${asset}`, {
        method: 'POST',
      }),
      params: { tag: 'v1.1.2', asset },
    });
    expect(postRes.status).toBe(405);
  });

  it('populates proxied Android APK update & download URLs in latest.json and streams .apk with latest tag support', async () => {
    expect(validateReleaseTag('latest')).toBe('latest');
    expect(validateReleaseAsset('AUV-v1.5.0-Android-Phone-Tablet-arm64.apk')).toBe(
      'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk'
    );
    expect(validateReleaseAsset('AUV-v1.5.0-AndroidTV-32bit-armv7.apk')).toBe(
      'AUV-v1.5.0-AndroidTV-32bit-armv7.apk'
    );

    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22]);
    installFetchMock(async (input) => {
      const url = String(input);
      if (url === 'https://raw.githubusercontent.com/a1245582339/AUV-TV/main/versions.json') {
        return new Response('Not Found', { status: 404 });
      }
      if (url === 'https://github.com/a1245582339/AUV-TV/releases/latest/download/latest.json') {
        return new Response(
          JSON.stringify({
            version: '1.5.0',
            notes: 'v1.5.0',
            pub_date: '2026-12-26T02:14:34Z',
            platforms: {
              'darwin-aarch64': {
                signature: 'SIG_MAC',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.0/AUV-v1.5.0-macOS-AppleSilicon-M1-M4.app.tar.gz',
              },
            },
          }),
          { status: 200 }
        );
      }
      if (
        url ===
        'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.0/AUV-v1.5.0-Android-Phone-Tablet-arm64.apk'
      ) {
        return new Response(apkBytes, {
          status: 200,
          headers: { 'Content-Length': String(apkBytes.byteLength) },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const feedRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: {},
    });
    expect(feedRes.status).toBe(200);
    const manifest = await feedRes.json();
    expect(manifest.tag).toBe('v1.5.0');
    expect(manifest.android['mobile-arm64'].url).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/v1.5.0/AUV-v1.5.0-Android-Phone-Tablet-arm64.apk'
    );
    expect(manifest.android['tv-arm64'].url).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/v1.5.0/AUV-v1.5.0-AndroidTV-64bit-arm64.apk'
    );
    expect(manifest.android['tv-armv7'].url).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/v1.5.0/AUV-v1.5.0-AndroidTV-32bit-armv7.apk'
    );
    expect(manifest.downloads['macos-arm64']).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/v1.5.0/AUV-v1.5.0-macOS-AppleSilicon-M1-M4.dmg'
    );

    const apkRes = await downloadOnRequest({
      request: new Request(
        'https://auvtv.bbroot.com/api/release/download/v1.5.0/AUV-v1.5.0-Android-Phone-Tablet-arm64.apk'
      ),
      params: { tag: 'v1.5.0', asset: 'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk' },
      env: {},
    });
    expect(apkRes.status).toBe(200);
    expect(apkRes.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
    expect(Array.from(new Uint8Array(await apkRes.arrayBuffer()))).toEqual(Array.from(apkBytes));
  });

  it('populates refreshed mirror list + mirror_prefixes in latest.json, races Tier-1 mirrors by Range speed, rejects HTML pages, and honors ?proxy=1', async () => {
    const apkBytes = new Uint8Array(64 * 1024);
    apkBytes.set([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb], 0);
    const ghAssetUrl =
      'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk';
    const wgetMirrorUrl = `https://wget.la/${ghAssetUrl}`;
    const edgeoneMirrorUrl = `https://edgeone.gh-proxy.org/${ghAssetUrl}`;
    const hkMirrorUrl = `https://hk.gh-proxy.org/${ghAssetUrl}`;
    const ghProxyOrgUrl = `https://gh-proxy.org/${ghAssetUrl}`;
    const ghProxyIoUrl = `https://ghproxy.io/${ghAssetUrl}`;

    installFetchMock(async (input, init) => {
      const url = String(input);
      if (url === 'https://raw.githubusercontent.com/a1245582339/AUV-TV/main/versions.json') {
        return new Response('Not Found', { status: 404 });
      }
      if (url === 'https://github.com/a1245582339/AUV-TV/releases/latest/download/latest.json') {
        return new Response(
          JSON.stringify({
            version: '1.5.3',
            notes: 'v1.5.3',
            platforms: {
              'darwin-aarch64': {
                signature: 'SIG',
                url: 'https://github.com/a1245582339/AUV-TV/releases/download/v1.5.3/AUV-v1.5.3-macOS-AppleSilicon-M1-M4.app.tar.gz',
              },
            },
          }),
          { status: 200 }
        );
      }
      // Simulate wget.la returning an HTML interstitial (must be rejected despite HTTP 200!)
      if (url === wgetMirrorUrl && getHeader(init, 'Range')) {
        return new Response('<!DOCTYPE html><html>blocked</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      // Simulate edgeone.gh-proxy.org returning fast valid APK 206 Range sample
      if (url === edgeoneMirrorUrl && getHeader(init, 'Range')) {
        return new Response(apkBytes, {
          status: 206,
          headers: {
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Length': String(apkBytes.byteLength),
            'Content-Range': `bytes 0-${apkBytes.byteLength - 1}/22307140`,
          },
        });
      }
      if (url === hkMirrorUrl || url === ghProxyOrgUrl || url === ghProxyIoUrl) {
        return new Response('Upstream Timeout', { status: 504 });
      }
      if (url === ghAssetUrl) {
        return new Response(apkBytes.subarray(0, 6), {
          status: 200,
          headers: { 'Content-Length': '6' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const feedRes = await latestOnRequest({
      request: new Request('https://auvtv.bbroot.com/api/desktop/latest.json'),
      env: {},
    });
    const manifest = await feedRes.json();
    expect(manifest.mirror_prefixes[0]).toBe('https://wget.la/');
    expect(manifest.android['mobile-arm64'].mirrors[0]).toBe(wgetMirrorUrl);
    expect(manifest.android['mobile-arm64'].mirrors).toContain(edgeoneMirrorUrl);
    expect(manifest.android['mobile-arm64'].mirrors).toContain(ghProxyIoUrl);
    expect(manifest.android['mobile-arm64'].mirrors).toContain(ghAssetUrl);
    expect(manifest.android['mobile-arm64'].mirrors.at(-1)).toBe(
      'https://auvtv.bbroot.com/api/desktop/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk?proxy=1'
    );

    const redirectRes = await downloadOnRequest({
      request: new Request(
        'https://auvtv.bbroot.com/api/desktop/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk'
      ),
      params: { tag: 'v1.5.3', asset: 'AUV-v1.5.3-Android-Phone-Tablet-arm64.apk' },
      env: {},
    });
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('Location')).toBe(edgeoneMirrorUrl);
    expect(redirectRes.headers.get('X-Download-Mode')).toBe('mirror-redirect');

    // Explicit ?proxy=1 must bypass redirect and stream bytes directly
    const forcedProxyRes = await downloadOnRequest({
      request: new Request(
        'https://auvtv.bbroot.com/api/desktop/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk?proxy=1'
      ),
      params: { tag: 'v1.5.3', asset: 'AUV-v1.5.3-Android-Phone-Tablet-arm64.apk' },
      env: {},
    });
    expect(forcedProxyRes.status).toBe(200);
    expect(Array.from(new Uint8Array(await forcedProxyRes.arrayBuffer()))).toEqual([
      0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb,
    ]);
  });
});
