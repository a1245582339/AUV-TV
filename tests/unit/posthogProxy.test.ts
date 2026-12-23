// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  onRequest,
  resolveAllowedOrigin,
  resolveUpstreamTarget,
} from '../../functions/api/e/[[path]]';

type FetchMock = ReturnType<typeof vi.fn>;

function installFetchMock(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): FetchMock {
  const mock = vi.fn(impl);
  vi.stubGlobal('fetch', mock);
  return mock;
}

function getHeader(init: RequestInit | undefined, name: string): string | null {
  if (!init?.headers) return null;
  return new Headers(init.headers).get(name);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Cloudflare Pages PostHog Reverse Proxy (/api/e/*)', () => {
  it('proxies POST /api/e/e/?ip=1 to us.i.posthog.com with header hygiene, raw compressed bytes, and Geo-IP forwarding', async () => {
    // Simulated gzip-compressed PostHog batch payload (starts with gzip magic bytes 1f 8b 08)
    const compressedPayload = new Uint8Array([
      0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0xab, 0x56, 0x4a, 0x2d, 0x4b,
      0xcd, 0x2b, 0x51, 0xb2, 0x52, 0x2a, 0x2e, 0x29, 0xca, 0x4c, 0x51, 0xaa, 0x05, 0x00, 0x11,
      0x22, 0x33, 0x44,
    ]);

    let capturedBodyBytes: number[] = [];

    const fetchMock = installFetchMock(async (input, init) => {
      expect(String(input)).toBe('https://us.i.posthog.com/e/?ip=1');
      expect(init?.method).toBe('POST');

      // Sensitive & host-bound headers MUST be stripped
      expect(getHeader(init, 'Cookie')).toBeNull();
      expect(getHeader(init, 'Authorization')).toBeNull();
      expect(getHeader(init, 'Host')).toBeNull();
      expect(getHeader(init, 'Origin')).toBeNull();
      expect(getHeader(init, 'Referer')).toBeNull();

      // Safe transport headers MUST be preserved
      expect(getHeader(init, 'Content-Type')).toBe('application/json');
      expect(getHeader(init, 'Content-Encoding')).toBe('gzip');
      expect(getHeader(init, 'Accept')).toBe('application/json');
      expect(getHeader(init, 'User-Agent')).toBe('AUV-Web/1.1.1');

      // CF-Connecting-IP MUST be forwarded as X-Forwarded-For (overriding spoofed client XFF)
      expect(getHeader(init, 'X-Forwarded-For')).toBe('203.0.113.42');

      expect(init?.body).toBeInstanceOf(ArrayBuffer);
      capturedBodyBytes = Array.from(new Uint8Array(init?.body as ArrayBuffer));

      return new Response(JSON.stringify({ status: 1 }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': 'ph_session=upstream_secret; Path=/; HttpOnly',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': 'X-Upstream-Leak',
        },
      });
    });

    const req = new Request('https://auvtv.bbroot.com/api/e/e/?ip=1', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        Accept: 'application/json',
        'User-Agent': 'AUV-Web/1.1.1',
        Cookie: 'better-auth.session_token=super-secret-session',
        Authorization: 'Bearer super-secret-jwt',
        Origin: 'https://auvtv.bbroot.com',
        Referer: 'https://auvtv.bbroot.com/watch/123',
        'CF-Connecting-IP': '203.0.113.42',
        'X-Forwarded-For': '198.51.100.99',
      },
      body: compressedPayload,
    });

    const res = await onRequest({
      request: req,
      params: { path: ['e'] },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedBodyBytes).toEqual(Array.from(compressedPayload));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 1 });
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://auvtv.bbroot.com');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(res.headers.get('Access-Control-Expose-Headers')).toBeNull();
    expect(res.headers.get('Vary')).toBe('Origin');
  });

  it('proxies GET /api/e/static/recorder.js to us-assets.i.posthog.com with content-type and sensible cache headers', async () => {
    const jsBody = '/* posthog recorder bundle */ window.__phRecorder = true;';

    const fetchMock = installFetchMock(async (input, init) => {
      const url = String(input);
      if (url === 'https://us-assets.i.posthog.com/static/recorder.js') {
        expect(init?.method).toBe('GET');
        expect(getHeader(init, 'Cookie')).toBeNull();
        expect(getHeader(init, 'Authorization')).toBeNull();
        return new Response(jsBody, {
          status: 200,
          headers: {
            'Content-Type': 'application/javascript; charset=utf-8',
          },
        });
      }
      if (url === 'https://us-assets.i.posthog.com/static/array.js?v=1.200.0') {
        return new Response(jsBody, {
          status: 200,
          headers: {
            'Content-Type': 'application/javascript',
            'Cache-Control': 'public, max-age=86400',
          },
        });
      }
      throw new Error(`Unexpected upstream URL: ${url}`);
    });

    // Upstream omits Cache-Control -> proxy sets default `public, max-age=3600`
    const resWithoutCache = await onRequest({
      request: new Request('https://auvtv.bbroot.com/api/e/static/recorder.js', {
        method: 'GET',
        headers: {
          Cookie: 'better-auth.session_token=secret',
          Authorization: 'Bearer secret',
        },
      }),
      params: { path: ['static', 'recorder.js'] },
    });

    expect(resWithoutCache.status).toBe(200);
    expect(resWithoutCache.headers.get('Content-Type')).toBe(
      'application/javascript; charset=utf-8'
    );
    expect(resWithoutCache.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(await resWithoutCache.text()).toBe(jsBody);

    // Upstream provides Cache-Control -> proxy preserves it and forwards query string
    const resWithCache = await onRequest({
      request: new Request('https://auvtv.bbroot.com/api/e/static/array.js?v=1.200.0', {
        method: 'GET',
      }),
      params: { path: ['static', 'array.js'] },
    });

    expect(resWithCache.status).toBe(200);
    expect(resWithCache.headers.get('Content-Type')).toBe('application/javascript');
    expect(resWithCache.headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles CORS preflight OPTIONS and POST allowlist strictly for docs, Tauri, previews, localhost, and untrusted origins', async () => {
    const fetchMock = installFetchMock(async () => {
      return new Response(JSON.stringify({ status: 1 }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        },
      });
    });

    const trustedOrigins = [
      'https://docs.auvtv.ccwu.cc',
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
      'https://auvtv.bbroot.com',
      'https://auvbox.bbroot.com',
      'https://auvtv.ccwu.cc',
      'https://tvbox-web-87r.pages.dev',
      'https://tvbox-web-docs.pages.dev',
      'https://abc12345.tvbox-web-87r.pages.dev',
      'https://pr-42.tvbox-web-docs.pages.dev',
      'http://localhost:5173',
      'http://127.0.0.1:4173',
    ];

    for (const origin of trustedOrigins) {
      const optRes = await onRequest({
        request: new Request('https://auvtv.bbroot.com/api/e/e/?ip=1', {
          method: 'OPTIONS',
          headers: { Origin: origin },
        }),
      });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      expect(optRes.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, HEAD, OPTIONS');
      expect(optRes.headers.get('Access-Control-Allow-Headers')).toBe(
        'Content-Type, Content-Encoding, Accept, X-Requested-With'
      );
      expect(optRes.headers.get('Access-Control-Max-Age')).toBe('86400');
      expect(optRes.headers.get('Vary')).toBe('Origin');
    }

    // OPTIONS must not hit upstream
    expect(fetchMock).not.toHaveBeenCalled();

    // POST from trusted docs & Tauri origins receives matching Access-Control-Allow-Origin
    for (const origin of ['https://docs.auvtv.ccwu.cc', 'tauri://localhost']) {
      const postRes = await onRequest({
        request: new Request('https://auvtv.bbroot.com/api/e/e/?ip=1', {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ event: '$pageview' }),
        }),
      });
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      expect(postRes.headers.get('Vary')).toBe('Origin');
    }

    // Untrusted origins MUST NOT receive Access-Control-Allow-Origin on OPTIONS or POST
    const untrustedOrigins = [
      'https://evil.example',
      'https://auvtv.bbroot.com.evil.example',
      'https://abc.tvbox-web-87r.pages.dev.evil.example',
      'https://a.b.tvbox-web-87r.pages.dev',
      'http://auvtv.bbroot.com',
      'http://localhost:99999',
      'null',
    ];

    for (const origin of untrustedOrigins) {
      const optRes = await onRequest({
        request: new Request('https://auvtv.bbroot.com/api/e/e/?ip=1', {
          method: 'OPTIONS',
          headers: { Origin: origin },
        }),
      });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(optRes.headers.get('Vary')).toBe('Origin');

      const postRes = await onRequest({
        request: new Request('https://auvtv.bbroot.com/api/e/e/?ip=1', {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ event: '$pageview' }),
        }),
      });
      expect(postRes.status).toBe(200);
      // Even though upstream returned `Access-Control-Allow-Origin: *`, proxy must strip it!
      expect(postRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(postRes.headers.get('Vary')).toBe('Origin');
    }
  });

  it('rejects path traversal (..), backslashes, and null bytes with 400 and unsupported methods (DELETE) with 405 without calling upstream', async () => {
    const fetchMock = installFetchMock(async () => {
      throw new Error('Upstream fetch must not be called for invalid requests');
    });

    const invalidRequests: Array<{ request: Request; params?: { path?: string | string[] } }> = [
      {
        request: new Request('https://auvtv.bbroot.com/api/e/../secret'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/..%2Fsecret'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/%2e%2e/secret'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/%252e%252e/secret'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/static/..%2F..%2Fetc/passwd'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/static/recorder.js%00.txt'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/static/foo%5cbar'),
      },
      {
        request: new Request('https://auvtv.bbroot.com/api/e/static/recorder.js'),
        params: { path: ['..', 'secret'] },
      },
    ];

    for (const ctx of invalidRequests) {
      const res = await onRequest(ctx);
      expect(res.status).toBe(400);
      expect(res.headers.get('Content-Type')).toContain('application/json');
    }

    for (const method of ['DELETE', 'PUT', 'PATCH']) {
      const res = await onRequest({
        request: new Request('https://auvtv.bbroot.com/api/e/e/', { method }),
      });
      expect(res.status).toBe(405);
      expect(res.headers.get('Allow')).toBe('GET, POST, HEAD, OPTIONS');
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 502 JSON cleanly when upstream fetch throws and handles HEAD / 204 responses safely', async () => {
    installFetchMock(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/fail')) {
        throw new Error('network timeout');
      }
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'Content-Type': 'application/javascript' },
        });
      }
      return new Response(null, { status: 204 });
    });

    const errRes = await onRequest({
      request: new Request('https://auvtv.bbroot.com/api/e/fail', {
        method: 'POST',
        headers: { Origin: 'https://docs.auvtv.ccwu.cc' },
        body: '{}',
      }),
    });
    expect(errRes.status).toBe(502);
    expect(errRes.headers.get('Content-Type')).toContain('application/json');
    expect(errRes.headers.get('Access-Control-Allow-Origin')).toBe('https://docs.auvtv.ccwu.cc');
    expect(await errRes.json()).toEqual({ error: 'Failed to reach upstream analytics service' });

    const headRes = await onRequest({
      request: new Request('https://auvtv.bbroot.com/api/e/static/recorder.js', {
        method: 'HEAD',
      }),
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const noContentRes = await onRequest({
      request: new Request('https://auvtv.bbroot.com/api/e/e/?ip=1', {
        method: 'POST',
        body: '{}',
      }),
    });
    expect(noContentRes.status).toBe(204);
  });

  it('validates helper routing and origin allowlist invariants', () => {
    expect(resolveUpstreamTarget('https://auvtv.bbroot.com/api/e/e/?ip=1')).toEqual({
      url: 'https://us.i.posthog.com/e/?ip=1',
      subPath: 'e/',
      isStaticAsset: false,
    });
    expect(resolveUpstreamTarget('https://auvtv.bbroot.com/api/e/static/recorder.js')).toEqual({
      url: 'https://us-assets.i.posthog.com/static/recorder.js',
      subPath: 'static/recorder.js',
      isStaticAsset: true,
    });
    expect(resolveUpstreamTarget('https://auvtv.bbroot.com/api/e//evil.example/x')).toEqual({
      url: 'https://us.i.posthog.com/evil.example/x',
      subPath: 'evil.example/x',
      isStaticAsset: false,
    });
    expect(resolveUpstreamTarget('https://auvtv.bbroot.com/api/e/static/..%2fsecret')).toBeNull();

    expect(resolveAllowedOrigin('https://docs.auvtv.ccwu.cc')).toBe('https://docs.auvtv.ccwu.cc');
    expect(resolveAllowedOrigin('tauri://localhost')).toBe('tauri://localhost');
    expect(resolveAllowedOrigin('https://evil.example')).toBeNull();
  });
});
