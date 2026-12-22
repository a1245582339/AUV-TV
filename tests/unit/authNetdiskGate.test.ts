import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { onRequest as cfProxyOnRequest } from '../../functions/api/proxy';
import {
  type AuthRuntimeEnv,
  handleAccessStatusRequest,
  handleAdminApiRequest,
  handleBetterAuthRequest,
  type NodeSqliteDatabaseLike,
} from '../../shared/authEdgeCore';
import {
  isNetdiskProxyHost,
  isNetdiskProxyRequest,
  NETDISK_CLIENT_ONLY_CODE,
} from '../../shared/netdiskPolicy';
import { openNodeSqliteDatabase, setLocalAuthDbForTest } from '../../server/localAuthDb';
import { handleProxyRequest, setUpstreamOpenerForTest } from '../../server/proxyCore';
import {
  getWebAccessState,
  isWebNetdiskAllowed,
  refreshWebAccessStatus,
  setWebAccessStateForTest,
} from '../../src/auth/webAccess';
import {
  aggregateSearchAcrossSites,
  fetchSiteHome,
  resolveEpisodePlayback,
} from '../../src/engine/spiderRouter';
import type { TvBoxSite } from '../../src/types/tvbox';

function extractCookieHeader(res: Response): string {
  const anyH = res.headers as Headers & { getSetCookie?: () => string[] };
  const list = typeof anyH.getSetCookie === 'function' ? anyH.getSetCookie() : [];
  const rawList = list.length > 0 ? list : [res.headers.get('set-cookie') || ''].filter(Boolean);
  return rawList
    .map((line) => line.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');
}

function makeFakeNodeRes() {
  let statusCode = 200;
  const headers: Record<string, string | string[]> = {};
  const chunks: Buffer[] = [];
  let finishedResolve!: () => void;
  const finished = new Promise<void>((r) => {
    finishedResolve = r;
  });

  const fakeObj = {
    writableEnded: false,
    headersSent: false,
    socket: { setNoDelay: () => {} },
    setHeader(k: string, v: string | string[]) {
      headers[k.toLowerCase()] = v;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      statusCode = code;
      fakeObj.headersSent = true;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = v;
        }
      }
      return fakeObj;
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: Buffer | string) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      fakeObj.writableEnded = true;
      finishedResolve();
    },
    on: () => fakeObj,
    once: () => fakeObj,
    off: () => fakeObj,
  };
  const res = fakeObj as unknown as ServerResponse;

  return {
    res,
    finished,
    getStatus: () => statusCode,
    getHeaders: () => headers,
    getBodyText: () => Buffer.concat(chunks).toString('utf-8'),
  };
}

describe('Netdisk Proxy Host Policy', () => {
  it('blocks all major netdisk APIs, CDNs, PanSou, share portals, and netdisk-Referer OSS streams', () => {
    const blockedUrls = [
      'https://drive-pc.quark.cn/1/clouddrive/file/sort',
      'https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin',
      'https://pc-api.uc.cn/1/clouddrive/file/download',
      'https://pan.baidu.com/rest/2.0/xpan/multimedia',
      'https://d.pcs.baidu.com/file/abc',
      'https://passport.baidu.com/v2/api/getqrcode',
      'https://api.aliyundrive.com/adrive/v2/file/list',
      'https://api.alipan.com/v2/file/get_download_url',
      'https://www.123pan.com/b/api/share/get',
      'https://so.252035.xyz/api/search?kw=庆余年',
      'https://woog.nxog.eu.org/vodsearch/-------------.html',
      'http://103.40.14.172:12512/index.php',
      'http://38.76.197.172:16969/index.php',
    ];
    for (const u of blockedUrls) {
      expect(isNetdiskProxyHost(u), `expected netdisk host blocked: ${u}`).toBe(true);
      expect(isNetdiskProxyRequest(u), `expected netdisk request blocked: ${u}`).toBe(true);
    }

    // Redirected OSS video stream carrying a Quark Referer MUST also be classified as netdisk
    expect(
      isNetdiskProxyRequest('https://cn-shanghai.oss-cdn.example.com/video/4k.mp4', {
        referer: 'https://pan.quark.cn/',
      })
    ).toBe(true);

    // Explicit netdisk header/flag catches dynamically discovered share portals
    expect(
      isNetdiskProxyRequest('https://brand-new-portal.example.org/share/123', {
        netdiskFlag: '1',
      })
    ).toBe(true);
  });

  it('allows normal online MacCMS VOD stations, Douban, Bilibili, and TVBox subscriptions', () => {
    const allowedUrls = [
      'https://api.apibdzy.com/api.php/provide/vod/?ac=list',
      'https://www.hongniuzy2.com/api.php/provide/vod/?ac=detail',
      'https://jyzyapi.com/provide/vod/from/jinyingm3u8/at/json',
      'https://movie.douban.com/j/search_subjects?type=movie',
      'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p123.jpg',
      'https://api.bilibili.com/x/web-interface/search/all/v2',
      'https://cdn.example-vod.com/2026/index.m3u8',
    ];
    for (const u of allowedUrls) {
      expect(isNetdiskProxyHost(u), `expected online VOD allowed: ${u}`).toBe(false);
      expect(isNetdiskProxyRequest(u), `expected online VOD request allowed: ${u}`).toBe(false);
    }
  });
});

describe('Better Auth Dual-Runtime & Netdisk Proxy Guard', () => {
  const ORIGIN = 'http://localhost:5175';
  let db: NodeSqliteDatabaseLike;
  let env: AuthRuntimeEnv;

  beforeEach(() => {
    db = openNodeSqliteDatabase(':memory:');
    env = {
      BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
      BETTER_AUTH_URL: ORIGIN,
    };
    setLocalAuthDbForTest(db);
    process.env.BETTER_AUTH_SECRET = env.BETTER_AUTH_SECRET;
    process.env.TVBOX_ALLOW_LOCAL_FIXTURE = '1';
    process.env.TVBOX_ENFORCE_NETDISK_AUTH_IN_TEST = '1';
  });

  afterEach(() => {
    setLocalAuthDbForTest(null);
    setUpstreamOpenerForTest(null);
    setWebAccessStateForTest(null);
    delete process.env.TVBOX_ENFORCE_NETDISK_AUTH_IN_TEST;
    delete process.env.TVBOX_ALLOW_LOCAL_FIXTURE;
    delete process.env.BETTER_AUTH_SECRET;
  });

  it('supports one-time admin bootstrap, blocks public sign-up, manages designated users, and enforces HTTP 403 on netdisk proxy', async () => {
    // 1. Fresh DB reports needsBootstrap = true and guest cannot use netdisk
    const guestStatusRes = await handleAccessStatusRequest(
      new Request(`${ORIGIN}/api/access/status`),
      db,
      env
    );
    expect(guestStatusRes.status).toBe(200);
    const guestStatus = (await guestStatusRes.json()) as {
      authenticated: boolean;
      needsBootstrap: boolean;
      canUseWebNetdisk: boolean;
    };
    expect(guestStatus.authenticated).toBe(false);
    expect(guestStatus.needsBootstrap).toBe(true);
    expect(guestStatus.canUseWebNetdisk).toBe(false);

    // 2. Public self sign-up via Better Auth MUST be disabled
    const publicSignUpRes = await handleBetterAuthRequest(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          name: 'Random Guest',
          email: 'random@example.com',
          password: 'Password123!',
        }),
      }),
      db,
      env
    );
    expect(publicSignUpRes.status).toBe(400);

    // 3. One-time Admin bootstrap succeeds and returns valid Better Auth session cookies
    const bootRes = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          name: '站长管理员',
          email: 'admin@tvbox.local',
          password: 'AdminPassword123!',
        }),
      }),
      db,
      env
    );
    expect(bootRes.status).toBe(200);
    const adminCookie = extractCookieHeader(bootRes);
    expect(adminCookie).toContain('better-auth.session_token=');

    // Second bootstrap attempt is permanently locked (HTTP 403)
    const bootAgainRes = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          name: 'Attacker',
          email: 'hacker@tvbox.local',
          password: 'HackerPassword123!',
        }),
      }),
      db,
      env
    );
    expect(bootAgainRes.status).toBe(403);

    // 4. Admin creates two users: one designated (netdiskAllowed=true) and one regular (netdiskAllowed=false)
    const createVipRes = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          name: '指定VIP用户',
          email: 'vip@tvbox.local',
          password: 'VipPassword123!',
          role: 'user',
          netdiskAllowed: true,
        }),
      }),
      db,
      env
    );
    expect(createVipRes.status).toBe(201);

    const createBasicRes = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          name: '受限普通用户',
          email: 'basic@tvbox.local',
          password: 'BasicPassword123!',
          role: 'user',
          netdiskAllowed: false,
        }),
      }),
      db,
      env
    );
    expect(createBasicRes.status).toBe(201);
    const basicCreated = (await createBasicRes.json()) as { user: { id: string } };

    // Admin saves runtime App Download URL
    const saveUrlRes = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/settings`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          appDownloadUrl: 'https://github.com/example/tvbox-desktop/releases/latest',
        }),
      }),
      db,
      env
    );
    expect(saveUrlRes.status).toBe(200);

    // Guest sees updated App Download URL via /api/access/status
    const statusWithUrlRes = await handleAccessStatusRequest(
      new Request(`${ORIGIN}/api/access/status`),
      db,
      env
    );
    const statusWithUrl = (await statusWithUrlRes.json()) as {
      needsBootstrap: boolean;
      appDownloadUrl: string;
    };
    expect(statusWithUrl.needsBootstrap).toBe(false);
    expect(statusWithUrl.appDownloadUrl).toBe(
      'https://github.com/example/tvbox-desktop/releases/latest'
    );

    // 5. Sign in as VIP user and Basic user via Better Auth
    const vipSignIn = await handleBetterAuthRequest(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ email: 'vip@tvbox.local', password: 'VipPassword123!' }),
      }),
      db,
      env
    );
    expect(vipSignIn.status).toBe(200);
    const vipCookie = extractCookieHeader(vipSignIn);

    const basicSignIn = await handleBetterAuthRequest(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ email: 'basic@tvbox.local', password: 'BasicPassword123!' }),
      }),
      db,
      env
    );
    expect(basicSignIn.status).toBe(200);
    const basicCookie = extractCookieHeader(basicSignIn);

    // Non-admin CANNOT access /api/admin/users
    const vipAdminAttempt = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'GET',
        headers: { Cookie: vipCookie },
      }),
      db,
      env
    );
    expect(vipAdminAttempt.status).toBe(403);

    // 6. Test Node /api/proxy netdisk guard with fake upstream stream
    const sampleBytes = Buffer.from('0123456789abcdef'.repeat(4));
    setUpstreamOpenerForTest(async (targetUrl) => ({
      status: 206,
      finalUrl: targetUrl,
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes 0-${sampleBytes.length - 1}/${sampleBytes.length}`,
      },
      stream: Readable.from([sampleBytes]),
      destroy: () => {},
    }));

    const callNodeProxy = async (target: string, cookie?: string) => {
      const req = {
        method: 'GET',
        url: `/api/proxy?media=1&url=${encodeURIComponent(target)}`,
        headers: {
          host: 'localhost:5175',
          ...(cookie ? { cookie } : {}),
        },
        on: () => req,
        off: () => req,
      } as unknown as IncomingMessage;
      const fake = makeFakeNodeRes();
      await handleProxyRequest(req, fake.res);
      await fake.finished;
      return fake;
    };

    // Guest -> Quark netdisk URL MUST be rejected with HTTP 403 NETDISK_CLIENT_ONLY
    const guestQuark = await callNodeProxy('https://pan.quark.cn/4k_movie.mp4');
    expect(guestQuark.getStatus()).toBe(403);
    expect(guestQuark.getBodyText()).toContain(NETDISK_CLIENT_ONLY_CODE);

    // Basic user (netdiskAllowed=false) -> Quark netdisk URL MUST be rejected with HTTP 403
    const basicQuark = await callNodeProxy('https://pan.quark.cn/4k_movie.mp4', basicCookie);
    expect(basicQuark.getStatus()).toBe(403);
    expect(basicQuark.getBodyText()).toContain(NETDISK_CLIENT_ONLY_CODE);

    // Guest -> Normal online VOD URL MUST still succeed (HTTP 200)
    const guestVod = await callNodeProxy('https://cdn.example-vod.com/movie.mp4');
    expect(guestVod.getStatus()).toBe(200);

    // VIP user (netdiskAllowed=true) -> Quark netdisk URL MUST succeed (HTTP 200)
    const vipQuark = await callNodeProxy('https://pan.quark.cn/4k_movie.mp4', vipCookie);
    expect(vipQuark.getStatus()).toBe(200);

    // Admin -> Baidu netdisk URL MUST succeed (HTTP 200)
    const adminBaidu = await callNodeProxy('https://pan.baidu.com/video.mp4', adminCookie);
    expect(adminBaidu.getStatus()).toBe(200);

    // 7. Cloudflare Pages Function (`functions/api/proxy.ts`) fails closed on netdisk for unauthenticated guests
    const cfGuestQuark = await cfProxyOnRequest({
      request: new Request(
        'https://tvbox.pages.dev/api/proxy?url=https%3A%2F%2Fdrive-pc.quark.cn%2F1%2Fclouddrive%2Ffile%2Fsort'
      ),
      env: {}, // even without DB bound, must fail-closed with 403!
    });
    expect(cfGuestQuark.status).toBe(403);
    const cfBody = (await cfGuestQuark.json()) as { code?: string };
    expect(cfBody.code).toBe(NETDISK_CLIENT_ONLY_CODE);

    // 8. Admin enables netdiskAllowed on basic user -> status immediately reflects true
    const promoteBasic = await handleAdminApiRequest(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Cookie: adminCookie,
        },
        body: JSON.stringify({ userId: basicCreated.user.id, netdiskAllowed: true }),
      }),
      db,
      env
    );
    expect(promoteBasic.status).toBe(200);

    const basicStatusAfter = await handleAccessStatusRequest(
      new Request(`${ORIGIN}/api/access/status`, {
        headers: { Cookie: basicCookie },
      }),
      db,
      env
    );
    const basicStatusJson = (await basicStatusAfter.json()) as { canUseWebNetdisk: boolean };
    expect(basicStatusJson.canUseWebNetdisk).toBe(true);
  });

  it('blocks netdisk site home, search, and nd:* episode playback in frontend router when web netdisk is disabled', async () => {
    setWebAccessStateForTest({
      loaded: true,
      isDesktopClient: false,
      authenticated: false,
      canUseWebNetdisk: false,
    });

    const netdiskSite: TvBoxSite = {
      key: 'wogg',
      name: '玩偶哥哥',
      type: 3,
      api: 'csp_Wogg',
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      capability: 'netdisk',
    };

    await expect(fetchSiteHome(netdiskSite)).rejects.toThrow(/NETDISK_CLIENT_ONLY/);
    await expect(
      resolveEpisodePlayback({ name: '第1集', url: 'nd:quark:direct:123:movie.mkv' })
    ).rejects.toThrow(/NETDISK_CLIENT_ONLY/);

    const searchedSites: string[] = [];
    const results = await aggregateSearchAcrossSites(
      [netdiskSite],
      '庆余年',
      (_items, siteKey) => searchedSites.push(siteKey)
    );
    expect(results).toEqual([]);
    expect(searchedSites).toEqual([]);
  });

  it('completely bypasses web auth, skips /api/access/status, and unlocks netdisk in Tauri desktop runtime', async () => {
    const prevTauri = window.__TAURI_INTERNALS__;
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Desktop client must not call web auth endpoints');
    }) as typeof fetch;

    try {
      window.__TAURI_INTERNALS__ = {};
      setWebAccessStateForTest(null);

      const status = await refreshWebAccessStatus();
      expect(fetchCalls).toBe(0);
      expect(status.isDesktopClient).toBe(true);
      expect(status.canUseWebNetdisk).toBe(true);
      expect(status.authenticated).toBe(false);
      expect(status.isAdmin).toBe(false);
      expect(getWebAccessState().isDesktopClient).toBe(true);
      expect(isWebNetdiskAllowed()).toBe(true);
    } finally {
      window.__TAURI_INTERNALS__ = prevTauri;
      globalThis.fetch = origFetch;
      setWebAccessStateForTest(null);
    }
  });
});

// Keep http import referenced for TS type sanity
void http;
