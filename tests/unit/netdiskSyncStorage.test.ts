// @vitest-environment jsdom
import http from 'node:http';
import nodeCrypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequest as cfProxyOnRequest, PROXY_CORS_HEADERS } from '../../functions/api/proxy';
import { handleProxyRequest } from '../../server/proxyCore';
import {
  classifyNetdiskSyncError,
  clearNetdiskSyncStorageCaches,
  createDefaultNetdiskSyncStorageAdapter,
  md5Hex,
  NETDISK_SYNC_TIMEOUT_ERROR,
  NETDISK_SYNC_TIMEOUT_MS,
  setNetdiskSyncStorageAdapterForTest,
  sha1Hex,
  SYNC_FOLDER_NAME,
  SYNC_FOLDER_PATH,
  SYNC_PAIR_FILE_NAME,
  SYNC_README_CONTENT,
  SYNC_README_FILE_NAME,
  SYNC_STATE_FILE_NAME,
  isSyncAbortError,
} from '../../src/sync/netdiskSyncStorage';
import {
  createPairingCode,
  resetSyncErrorToastThrottle,
  SYNC_ERROR_EVENT,
  syncNow,
  type ClassifiedNetdiskSyncError,
} from '../../src/sync/e2eeSync';
import { saveCloudCredentials } from '../../src/storage/localStore';
import { proxyFetch, type ProxyFetchOptions } from '../../src/transport/proxyClient';
import type { CloudDriveCredentials } from '../../src/types/tvbox';

function makeFullCreds(): CloudDriveCredentials {
  return {
    quarkCookie: '__pus=quark_master; __puus=quark_fresh',
    quarkNickname: '夸克测试',
    ucCookie: '__pus=uc_master; __puus=uc_fresh',
    ucNickname: 'UC测试',
    aliRefreshToken: 'ali_refresh_v1',
    aliNickname: '阿里测试',
    baiduCookie: 'BDUSS=baidu_bduss_123; STOKEN=baidu_stoken_456',
    baiduNickname: '百度测试',
    pan123Token: 'pan123_bearer_tok',
    pan123Nickname: '123测试',
    biliCookie: '',
    biliNickname: '',
    alistBaseUrl: '',
    alistToken: '',
  };
}

describe('Netdisk Sync Storage — Hashes, Proxy PUT/ETag, All 5 Drives & Zero CF Dependency', () => {
  beforeEach(() => {
    localStorage.clear();
    clearNetdiskSyncStorageCaches();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('matches node:crypto MD5 and SHA-1 byte-for-byte across empty, boundary, and Chinese UTF-8 inputs', () => {
    const samples = [
      '',
      'a',
      'hello world',
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(130),
      JSON.stringify({ folder: SYNC_FOLDER_NAME, title: '庆余年 第二季', code: '087309' }),
    ];

    for (const s of samples) {
      const bytes = new TextEncoder().encode(s);
      const expectedMd5 = nodeCrypto.createHash('md5').update(bytes).digest('hex');
      const expectedSha1 = nodeCrypto.createHash('sha1').update(bytes).digest('hex');
      expect(md5Hex(bytes)).toBe(expectedMd5);
      expect(sha1Hex(bytes)).toBe(expectedSha1);
    }
  });

  it('has zero references to Cloudflare sync.auvtv.ccwu.cc in sync source files', () => {
    const syncDir = path.resolve(process.cwd(), 'src/sync');
    for (const fname of fs.readdirSync(syncDir)) {
      const content = fs.readFileSync(path.join(syncDir, fname), 'utf8');
      expect(content).not.toContain('sync.auvtv.ccwu.cc');
      expect(content).not.toContain('/v1/pair/');
      expect(content).not.toContain('/v1/box/');
    }
    const cardContent = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/MultiDeviceSyncCard.tsx'),
      'utf8'
    );
    expect(cardContent).not.toContain('sync.auvtv.ccwu.cc');
  });

  it('supports HTTP PUT body forwarding and ETag exposure in Cloudflare proxy, Node proxy, and proxyFetch while preserving NETDISK_CLIENT_ONLY guard', async () => {
    expect(PROXY_CORS_HEADERS['Access-Control-Allow-Methods']).toContain('PUT');
    expect(PROXY_CORS_HEADERS['Access-Control-Expose-Headers']).toContain('ETag');

    // 1. Verify Cloudflare Pages Function proxy relays PUT body & ETag header on non-netdisk upstream
    let seenUpstreamMethod = '';
    let seenUpstreamBody = '';
    let seenUpstreamCt = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oss-upload.example.com/part1') {
        seenUpstreamMethod = init?.method || '';
        seenUpstreamCt = new Headers(init?.headers).get('content-type') || '';
        if (init?.body instanceof ArrayBuffer) {
          seenUpstreamBody = new TextDecoder().decode(new Uint8Array(init.body));
        } else if (ArrayBuffer.isView(init?.body)) {
          seenUpstreamBody = new TextDecoder().decode(init.body);
        } else {
          seenUpstreamBody = String(init?.body || '');
        }
        return new Response('', {
          status: 200,
          headers: { ETag: '"ABC123ETAG"' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const putReq = new Request(
      'https://auvtv.bbroot.com/api/proxy?url=' +
        encodeURIComponent('https://oss-upload.example.com/part1'),
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '{"hello":"put"}',
      }
    );
    const cfRes = await cfProxyOnRequest({ request: putReq });
    expect(cfRes.status).toBe(200);
    expect(seenUpstreamMethod).toBe('PUT');
    expect(seenUpstreamBody).toBe('{"hello":"put"}');
    expect(seenUpstreamCt).toBe('application/json');
    expect(cfRes.headers.get('etag')).toBe('"ABC123ETAG"');
    expect(cfRes.headers.get('Access-Control-Expose-Headers')).toContain('ETag');

    // Verify NETDISK_CLIENT_ONLY guard remains enforced on PUT to a netdisk host without auth
    const blockedPutReq = new Request(
      'https://auvtv.bbroot.com/api/proxy?url=' +
        encodeURIComponent('https://drive-pc.quark.cn/1/clouddrive/file/upload/pre'),
      {
        method: 'PUT',
        headers: { 'X-TVBox-Netdisk': '1' },
        body: '{}',
      }
    );
    const blockedRes = await cfProxyOnRequest({ request: blockedPutReq });
    expect(blockedRes.status).toBe(403);
    const blockedJson = (await blockedRes.json()) as { code?: string };
    expect(blockedJson.code).toBe('NETDISK_CLIENT_ONLY');

    // 2. Verify proxyFetch passes PUT method cleanly
    let capturedProxyMethod = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      capturedProxyMethod = init?.method || '';
      return new Response('ok', { status: 200, headers: { ETag: '"PF_ETAG"' } });
    });
    const pfRes = await proxyFetch('https://oss.example.com/obj', {
      method: 'PUT',
      contentType: 'application/json',
      body: '{"ok":1}',
    });
    expect(capturedProxyMethod).toBe('PUT');
    expect(pfRes.headers.get('etag')).toBe('"PF_ETAG"');

    // 3. Verify Node proxyCore relays PUT body & ETag response header end-to-end
    vi.restoreAllMocks();
    let nodeUpstreamBody = '';
    const upstreamServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        nodeUpstreamBody = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { ETag: '"NODE_ETAG_99"', 'Content-Type': 'text/plain' });
        res.end(`method=${req.method}`);
      });
    });
    const prevLocalFixture = process.env.TVBOX_ALLOW_LOCAL_FIXTURE;
    process.env.TVBOX_ALLOW_LOCAL_FIXTURE = '1';
    const proxyServer = http.createServer((req, res) => {
      void handleProxyRequest(req, res);
    });

    await new Promise<void>((r) => upstreamServer.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', r));
    const upPort = (upstreamServer.address() as { port: number }).port;
    const proxyPort = (proxyServer.address() as { port: number }).port;

    try {
      const nodeRes = await fetch(
        `http://127.0.0.1:${proxyPort}/api/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upPort}/upload`)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: '{"sync":true}',
        }
      );
      expect(nodeRes.status).toBe(200);
      expect(nodeRes.headers.get('etag')).toBe('"NODE_ETAG_99"');
      expect(nodeRes.headers.get('access-control-expose-headers')).toContain('ETag');
      expect(await nodeRes.text()).toBe('method=PUT');
      expect(nodeUpstreamBody).toBe('{"sync":true}');
    } finally {
      if (prevLocalFixture === undefined) {
        delete process.env.TVBOX_ALLOW_LOCAL_FIXTURE;
      } else {
        process.env.TVBOX_ALLOW_LOCAL_FIXTURE = prevLocalFixture;
      }
      upstreamServer.close();
      proxyServer.close();
    }
  });

  it('Quark & UC: handles folder create, OSS PUT + ETag + CompleteMultipartUpload XML + finish + old-fid cleanup, rapid-hash upload, and download read', async () => {
    for (const provider of ['quark', 'uc'] as const) {
      clearNetdiskSyncStorageCaches();
      const expectedHost = provider === 'quark' ? 'drive-pc.quark.cn' : 'pc-api.uc.cn';
      const expectedPr = provider === 'quark' ? 'ucpro' : 'UCBrowser';
      const expectedReferer = provider === 'quark' ? 'https://pan.quark.cn/' : 'https://drive.uc.cn/';

      const calls: Array<{ method: string; url: string; body?: unknown; headers?: Record<string, string> }> = [];
      let folderCreated = false;
      const storedFiles = new Map<string, { fid: string; content: string }>();
      let pendingFileName = SYNC_STATE_FILE_NAME;
      let pendingContent = '';
      let rapidMode = false;
      const deletedFids: string[] = [];

      const mockProxyFetch = vi.fn(async (targetUrl: string, opts: ProxyFetchOptions = {}) => {
        const u = new URL(targetUrl);
        const method = opts.method || 'GET';
        calls.push({ method, url: targetUrl, body: opts.body, headers: opts.extraHeaders });

        if (u.hostname === expectedHost) {
          expect(u.searchParams.get('pr')).toBe(expectedPr);
          expect(opts.referer).toBe(expectedReferer);

          if (u.pathname.endsWith('/file/sort')) {
            const pdir = u.searchParams.get('pdir_fid');
            if (pdir === '0') {
              return new Response(
                JSON.stringify({
                  code: 0,
                  data: {
                    list: folderCreated
                      ? [{ fid: 'sync_dir_fid', file_name: SYNC_FOLDER_NAME, dir: true }]
                      : [],
                  },
                }),
                { status: 200 }
              );
            }
            return new Response(
              JSON.stringify({
                code: 0,
                data: {
                  list: Array.from(storedFiles.entries()).map(([name, entry]) => ({
                    fid: entry.fid,
                    file_name: name,
                    dir: false,
                    updated_at: 2000,
                  })),
                },
              }),
              { status: 200 }
            );
          }

          if (u.pathname.endsWith('/file') && method === 'POST') {
            folderCreated = true;
            return new Response(JSON.stringify({ code: 0, data: { fid: 'sync_dir_fid' } }), {
              status: 200,
            });
          }

          if (u.pathname.endsWith('/file/upload/pre')) {
            const preBody = JSON.parse(String(opts.body || '{}')) as { file_name?: string };
            pendingFileName = preBody.file_name || SYNC_STATE_FILE_NAME;
            return new Response(
              JSON.stringify({
                code: 0,
                data: {
                  task_id: `task_${pendingFileName}`,
                  finish: false,
                  upload_id: 'up_123',
                  obj_key: `obj/${pendingFileName}`,
                  upload_url: 'https://pds-oss.example.com',
                  bucket: 'sync-bucket',
                  callback: { callbackUrl: 'https://cb.example.com' },
                  auth_info: 'auth_info_xyz',
                },
              }),
              { status: 200 }
            );
          }

          if (u.pathname.endsWith('/file/update/hash')) {
            if (rapidMode) {
              const rapidFid = `rapid_fid_${pendingFileName}`;
              storedFiles.set(pendingFileName, { fid: rapidFid, content: pendingContent });
              return new Response(
                JSON.stringify({ code: 0, data: { finish: true, fid: rapidFid } }),
                { status: 200 }
              );
            }
            return new Response(JSON.stringify({ code: 0, data: { finish: false } }), {
              status: 200,
            });
          }

          if (u.pathname.endsWith('/file/upload/auth')) {
            return new Response(
              JSON.stringify({ code: 0, data: { auth_key: 'OSS key:sig' } }),
              { status: 200 }
            );
          }

          if (u.pathname.endsWith('/file/upload/finish')) {
            const newFid =
              pendingFileName === SYNC_STATE_FILE_NAME ? 'new_fid_2' : `fid_${pendingFileName}`;
            storedFiles.set(pendingFileName, { fid: newFid, content: pendingContent });
            return new Response(
              JSON.stringify({
                code: 0,
                data: { fid: newFid, file_name: pendingFileName },
              }),
              { status: 200 }
            );
          }

          if (u.pathname.endsWith('/file/delete')) {
            const parsed = JSON.parse(String(opts.body || '{}')) as { filelist?: string[] };
            deletedFids.push(...(parsed.filelist || []));
            return new Response(JSON.stringify({ code: 0 }), { status: 200 });
          }

          if (u.pathname.endsWith('/file/download')) {
            const parsed = JSON.parse(String(opts.body || '{}')) as { fids?: string[] };
            const fid = parsed.fids?.[0] || 'new_fid_2';
            return new Response(
              JSON.stringify({
                code: 0,
                data: [{ download_url: `https://dl-cdn.example.com/${encodeURIComponent(fid)}` }],
              }),
              { status: 200 }
            );
          }
        }

        if (u.hostname === 'sync-bucket.pds-oss.example.com') {
          if (method === 'PUT') {
            pendingContent = new TextDecoder().decode(opts.body as Uint8Array);
            return new Response('', { status: 200, headers: { ETag: '"OSS_ETAG_1"' } });
          }
          if (method === 'POST') {
            const xml = String(opts.body || '');
            expect(xml).toContain('<CompleteMultipartUpload>');
            expect(xml).toContain('<ETag>"OSS_ETAG_1"</ETag>');
            expect(opts.extraHeaders?.['Content-MD5']).toBeTruthy();
            expect(opts.extraHeaders?.['x-oss-callback']).toBeTruthy();
            return new Response('<CompleteMultipartUploadResult/>', { status: 200 });
          }
        }

        if (targetUrl.startsWith('https://dl-cdn.example.com/')) {
          const fid = decodeURIComponent(targetUrl.slice('https://dl-cdn.example.com/'.length));
          const hit = Array.from(storedFiles.values()).find((e) => e.fid === fid);
          return new Response(hit?.content || '', { status: 200 });
        }

        return new Response('Not Found', { status: 404 });
      });

      const creds = makeFullCreds();
      const adapter = createDefaultNetdiskSyncStorageAdapter({
        proxyFetchImpl: mockProxyFetch,
        getCredentials: () => creds,
        ensureQuarkCookie: async (c) => c,
        ensureUcCookie: async (c) => c,
      });

      // Read when folder does not exist -> null
      expect(await adapter.readJsonFile(provider, SYNC_STATE_FILE_NAME)).toBeNull();

      // First write creates state JSON AND auto-generates the Chinese README doc inside /地道影视同步
      folderCreated = false;
      const payload1 = JSON.stringify({ schemaVersion: 2, version: 1, provider });
      await adapter.writeJsonFile(provider, SYNC_STATE_FILE_NAME, payload1);
      expect(storedFiles.get(SYNC_STATE_FILE_NAME)?.content).toBe(payload1);
      expect(storedFiles.get(SYNC_README_FILE_NAME)?.content).toBe(SYNC_README_CONTENT);
      expect(await adapter.readJsonFile(provider, SYNC_STATE_FILE_NAME)).toBe(payload1);

      // Write again -> deletes previous fid ('new_fid_2') after rapid upload, skips OSS, and does NOT re-upload README
      rapidMode = true;
      calls.length = 0;
      const payload2 = JSON.stringify({ schemaVersion: 2, version: 2, provider });
      await adapter.writeJsonFile(provider, SYNC_STATE_FILE_NAME, payload2);
      // Rapid hash upload skips OSS PUT & CompleteMultipartUpload POST!
      expect(calls.some((c) => c.url.includes('pds-oss.example.com'))).toBe(false);
      expect(deletedFids).toContain('new_fid_2');
      // Even after clearing caches, README already exists in folder so it is NOT uploaded again!
      clearNetdiskSyncStorageCaches();
      calls.length = 0;
      await adapter.writeJsonFile(provider, SYNC_STATE_FILE_NAME, payload2);
      const readmeUploads = calls.filter(
        (c) =>
          c.url.includes('/file/upload/pre') &&
          String(c.body || '').includes(SYNC_README_FILE_NAME)
      );
      expect(readmeUploads).toHaveLength(0);
    }
  });

  it('Aliyun Drive: refreshes token, creates folder, overwrites via createWithFolders + PUT + complete, and downloads via get_download_url', async () => {
    const creds = makeFullCreds();
    let rotatedToken = '';
    let folderExists = false;
    const storedFiles = new Map<string, string>();

    const mockProxyFetch = vi.fn(async (targetUrl: string, opts: ProxyFetchOptions = {}) => {
      if (targetUrl === 'https://auth.aliyundrive.com/v2/account/token') {
        return new Response(
          JSON.stringify({
            access_token: 'ali_access_tok',
            refresh_token: 'ali_refresh_v2',
            default_drive_id: 'drive_999',
          }),
          { status: 200 }
        );
      }
      if (targetUrl === 'https://api.alipan.com/adrive/v2/file/list') {
        const body = JSON.parse(String(opts.body || '{}')) as { parent_file_id?: string };
        if (body.parent_file_id === 'root') {
          return new Response(
            JSON.stringify({
              items: folderExists
                ? [{ file_id: 'ali_dir_1', name: SYNC_FOLDER_NAME, type: 'folder' }]
                : [],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            items: Array.from(storedFiles.keys()).map((name) => ({
              file_id: `ali_fid_${name}`,
              name,
              type: 'file',
            })),
          }),
          { status: 200 }
        );
      }
      if (targetUrl === 'https://api.alipan.com/adrive/v2/file/createWithFolders') {
        const body = JSON.parse(String(opts.body || '{}')) as {
          name?: string;
          type?: string;
          check_name_mode?: string;
        };
        if (body.type === 'folder') {
          folderExists = true;
          return new Response(JSON.stringify({ file_id: 'ali_dir_1' }), { status: 200 });
        }
        expect(body.check_name_mode).toBe('overwrite');
        const fname = body.name || SYNC_STATE_FILE_NAME;
        return new Response(
          JSON.stringify({
            file_id: `ali_fid_${fname}`,
            upload_id: 'ali_up_1',
            rapid_upload: false,
            part_info_list: [
              { part_number: 1, upload_url: `https://ali-oss.example.com/${encodeURIComponent(fname)}` },
            ],
          }),
          { status: 200 }
        );
      }
      if (targetUrl.startsWith('https://ali-oss.example.com/') && opts.method === 'PUT') {
        const fname = decodeURIComponent(targetUrl.slice('https://ali-oss.example.com/'.length));
        storedFiles.set(fname, new TextDecoder().decode(opts.body as Uint8Array));
        return new Response('', { status: 200 });
      }
      if (targetUrl === 'https://api.alipan.com/v2/file/complete') {
        return new Response(JSON.stringify({ file_id: 'ali_file_1' }), { status: 200 });
      }
      if (targetUrl === 'https://api.alipan.com/v2/file/get_download_url') {
        const body = JSON.parse(String(opts.body || '{}')) as { file_id?: string };
        const fname = (body.file_id || '').replace(/^ali_fid_/, '');
        return new Response(
          JSON.stringify({ url: `https://ali-dl.example.com/${encodeURIComponent(fname)}` }),
          { status: 200 }
        );
      }
      if (targetUrl.startsWith('https://ali-dl.example.com/')) {
        const fname = decodeURIComponent(targetUrl.slice('https://ali-dl.example.com/'.length));
        return new Response(storedFiles.get(fname) || '', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const adapter = createDefaultNetdiskSyncStorageAdapter({
      proxyFetchImpl: mockProxyFetch,
      getCredentials: () => creds,
      saveCredentials: (patch) => {
        if (patch.aliRefreshToken) {
          rotatedToken = patch.aliRefreshToken;
          creds.aliRefreshToken = patch.aliRefreshToken;
        }
      },
    });

    expect(await adapter.readJsonFile('ali', SYNC_STATE_FILE_NAME)).toBeNull();
    const expected = JSON.stringify({ schemaVersion: 2, groupId: 'g-ali' });
    await adapter.writeJsonFile('ali', SYNC_STATE_FILE_NAME, expected);
    expect(rotatedToken).toBe('ali_refresh_v2');
    expect(storedFiles.get(SYNC_README_FILE_NAME)).toBe(SYNC_README_CONTENT);
    expect(await adapter.readJsonFile('ali', SYNC_STATE_FILE_NAME)).toBe(expected);
  });

  it('Baidu Netdisk: writes via PCS multipart overwrite, falls back to precreate/superfile2/create, and reads with dlink fallback', async () => {
    const creds = makeFullCreds();
    const storedFiles = new Map<string, string>();
    let failDirectUpload = false;
    let failDirectDownload = false;
    const hitSteps: string[] = [];

    const mockProxyFetch = vi.fn(async (targetUrl: string, opts: ProxyFetchOptions = {}) => {
      if (targetUrl.startsWith('https://pan.baidu.com/api/create')) {
        hitSteps.push('create');
        return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
      }
      if (targetUrl.startsWith('https://c.pcs.baidu.com/rest/2.0/pcs/file')) {
        const u = new URL(targetUrl);
        const pathParam = u.searchParams.get('path') || '';
        const fname = pathParam.split('/').pop() || SYNC_PAIR_FILE_NAME;
        if (fname === SYNC_PAIR_FILE_NAME) {
          hitSteps.push('pcs_upload');
        }
        expect(targetUrl).toContain('ondup=overwrite');
        if (failDirectUpload && fname === SYNC_PAIR_FILE_NAME) {
          return new Response(JSON.stringify({ error_code: 31045 }), { status: 500 });
        }
        const rawText = new TextDecoder().decode(opts.body as Uint8Array);
        const match = rawText.match(/\r\n\r\n([\s\S]*?)\r\n-+AuvNetdiskSync/);
        storedFiles.set(fname, match?.[1] || '');
        return new Response(JSON.stringify({ path: pathParam }), { status: 200 });
      }
      if (targetUrl.startsWith('https://pan.baidu.com/api/precreate')) {
        hitSteps.push('precreate');
        return new Response(JSON.stringify({ errno: 0, uploadid: 'bd_up_1' }), { status: 200 });
      }
      if (targetUrl.startsWith('https://c.pcs.baidu.com/rest/2.0/pcs/superfile2')) {
        hitSteps.push('superfile2');
        const u = new URL(targetUrl);
        const fname = (u.searchParams.get('path') || '').split('/').pop() || SYNC_PAIR_FILE_NAME;
        const rawText = new TextDecoder().decode(opts.body as Uint8Array);
        const match = rawText.match(/\r\n\r\n([\s\S]*?)\r\n-+AuvNetdiskSync/);
        storedFiles.set(fname, match?.[1] || '');
        return new Response(JSON.stringify({ md5: 'ok' }), { status: 200 });
      }
      if (targetUrl.startsWith('https://d.pcs.baidu.com/rest/2.0/pcs/file')) {
        const u = new URL(targetUrl);
        const fname = (u.searchParams.get('path') || '').split('/').pop() || SYNC_PAIR_FILE_NAME;
        const val = storedFiles.get(fname);
        if (!val) return new Response(JSON.stringify({ error_code: 31066 }), { status: 404 });
        if (failDirectDownload) return new Response('Forbidden', { status: 403 });
        return new Response(val, { status: 200 });
      }
      if (targetUrl.startsWith('https://pan.baidu.com/api/list')) {
        hitSteps.push('list');
        return new Response(
          JSON.stringify({
            errno: 0,
            list: Array.from(storedFiles.keys()).map((name, i) => ({
              fs_id: 123456 + i,
              server_filename: name,
              isdir: 0,
            })),
          }),
          { status: 200 }
        );
      }
      if (targetUrl.startsWith('https://pan.baidu.com/api/filemetas')) {
        hitSteps.push('filemetas');
        return new Response(
          JSON.stringify({ errno: 0, info: [{ dlink: 'https://d.pcs.baidu.com/dlink/123456' }] }),
          { status: 200 }
        );
      }
      if (targetUrl === 'https://d.pcs.baidu.com/dlink/123456') {
        hitSteps.push('dlink');
        return new Response(storedFiles.get(SYNC_PAIR_FILE_NAME) || '', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const adapter = createDefaultNetdiskSyncStorageAdapter({
      proxyFetchImpl: mockProxyFetch,
      getCredentials: () => creds,
    });

    expect(await adapter.readJsonFile('baidu', SYNC_PAIR_FILE_NAME)).toBeNull();

    const p1 = JSON.stringify({ code: '087309', groupId: 'g-baidu' });
    await adapter.writeJsonFile('baidu', SYNC_PAIR_FILE_NAME, p1);
    expect(storedFiles.get(SYNC_README_FILE_NAME)).toBe(SYNC_README_CONTENT);
    expect(await adapter.readJsonFile('baidu', SYNC_PAIR_FILE_NAME)).toBe(p1);

    // Trigger upload fallback (precreate -> superfile2 -> create) & download fallback (list -> filemetas -> dlink)
    failDirectUpload = true;
    failDirectDownload = true;
    hitSteps.length = 0;
    const p2 = JSON.stringify({ code: '094128', groupId: 'g-baidu' });
    await adapter.writeJsonFile('baidu', SYNC_PAIR_FILE_NAME, p2);
    expect(hitSteps).toEqual(['pcs_upload', 'precreate', 'superfile2', 'create']);

    hitSteps.length = 0;
    expect(await adapter.readJsonFile('baidu', SYNC_PAIR_FILE_NAME)).toBe(p2);
    expect(hitSteps).toEqual(['list', 'filemetas', 'dlink']);
  });

  it('123Pan: authenticates with Bearer token, creates folder, uploads via s3 presigned PUT + complete, and downloads with params unwrap', async () => {
    const creds = makeFullCreds();
    let folderCreated = false;
    const storedFiles = new Map<string, string>();
    let reuseUpload = false;

    const mockProxyFetch = vi.fn(async (targetUrl: string, opts: ProxyFetchOptions = {}) => {
      if (targetUrl.startsWith('https://www.123pan.com/b/api/file/list/new')) {
        expect(opts.extraHeaders?.Authorization).toBe(`Bearer ${creds.pan123Token}`);
        if (targetUrl.includes('parentFileId=0')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                InfoList: folderCreated
                  ? [{ FileId: 8800, FileName: SYNC_FOLDER_NAME, Type: 1 }]
                  : [],
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              InfoList: Array.from(storedFiles.entries()).map(([name, content], idx) => ({
                FileId: 8801 + idx,
                FileName: name,
                Type: 0,
                Size: content.length,
                Etag: 'etag123',
                S3KeyFlag: 's3flag',
              })),
            },
          }),
          { status: 200 }
        );
      }

      if (targetUrl === 'https://www.123pan.com/b/api/file/upload_request') {
        const body = JSON.parse(String(opts.body || '{}')) as {
          fileName?: string;
          type?: number;
          duplicate?: number;
        };
        if (body.type === 1) {
          folderCreated = true;
          return new Response(JSON.stringify({ code: 0, data: { Info: { FileId: 8800 } } }), {
            status: 200,
          });
        }
        expect(body.duplicate).toBe(2);
        const fname = body.fileName || SYNC_STATE_FILE_NAME;
        if (reuseUpload) {
          return new Response(JSON.stringify({ code: 0, data: { Reuse: true, FileId: 8802 } }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              Reuse: false,
              Bucket: 'b123',
              Key: fname,
              UploadId: 'u123',
              StorageNode: 'node1',
              FileId: 8801,
            },
          }),
          { status: 200 }
        );
      }

      if (targetUrl === 'https://www.123pan.com/b/api/file/s3_repare_upload_parts_batch') {
        const body = JSON.parse(String(opts.body || '{}')) as { key?: string };
        const fname = body.key || SYNC_STATE_FILE_NAME;
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              presignedUrls: {
                '1': `https://s3.123pan.example.com/${encodeURIComponent(fname)}`,
              },
            },
          }),
          { status: 200 }
        );
      }

      if (targetUrl.startsWith('https://s3.123pan.example.com/') && opts.method === 'PUT') {
        const fname = decodeURIComponent(targetUrl.slice('https://s3.123pan.example.com/'.length));
        storedFiles.set(fname, new TextDecoder().decode(opts.body as Uint8Array));
        return new Response('', { status: 200 });
      }

      if (
        targetUrl === 'https://www.123pan.com/b/api/file/s3_complete_multipart_upload' ||
        targetUrl === 'https://www.123pan.com/b/api/file/upload_complete'
      ) {
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      }

      if (targetUrl === 'https://www.123pan.com/b/api/file/download_info') {
        const body = JSON.parse(String(opts.body || '{}')) as { fileName?: string };
        const fname = body.fileName || SYNC_STATE_FILE_NAME;
        const realTarget = `https://cdn.123pan.example.com/${encodeURIComponent(fname)}`;
        const b64 = Buffer.from(realTarget, 'utf8').toString('base64');
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              DownloadUrl: `https://download.123pan.com/redirect?params=${encodeURIComponent(b64)}`,
            },
          }),
          { status: 200 }
        );
      }

      if (targetUrl.startsWith('https://cdn.123pan.example.com/')) {
        const fname = decodeURIComponent(targetUrl.slice('https://cdn.123pan.example.com/'.length));
        return new Response(storedFiles.get(fname) || '', { status: 200 });
      }

      return new Response('Not Found', { status: 404 });
    });

    const adapter = createDefaultNetdiskSyncStorageAdapter({
      proxyFetchImpl: mockProxyFetch,
      getCredentials: () => creds,
    });

    expect(await adapter.readJsonFile('pan123', SYNC_STATE_FILE_NAME)).toBeNull();
    const payload = JSON.stringify({ schemaVersion: 2, groupId: 'g-123' });
    await adapter.writeJsonFile('pan123', SYNC_STATE_FILE_NAME, payload);
    expect(storedFiles.get(SYNC_README_FILE_NAME)).toBe(SYNC_README_CONTENT);
    expect(await adapter.readJsonFile('pan123', SYNC_STATE_FILE_NAME)).toBe(payload);

    // Reuse fast path skips s3 PUT
    reuseUpload = true;
    await adapter.writeJsonFile('pan123', SYNC_STATE_FILE_NAME, payload);
  });

  it('detects netdisk storage quota full across drives and emits throttled sync-error toast event', async () => {
    resetSyncErrorToastThrottle();
    const q1 = classifyNetdiskSyncError(new Error('[QUOTA_EXCEEDED:quark] 夸克网盘空间不足'), 'quark');
    expect(q1.kind).toBe('quota_exceeded');
    expect(q1.message).toContain('夸克网盘空间不足');
    expect(q1.message).toContain('观看历史同步已不可用');

    const q2 = classifyNetdiskSyncError(new Error('QuotaExhausted.Drive: space not enough'), 'ali');
    expect(q2.kind).toBe('quota_exceeded');
    expect(q2.message).toContain('阿里云盘空间不足');

    const a1 = classifyNetdiskSyncError(new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期'), 'baidu');
    expect(a1.kind).toBe('auth_expired');
    expect(a1.message).toContain('百度网盘登录已失效');

    const c1 = classifyNetdiskSyncError(new Error('[SYNC_CORRUPTED] 网盘同步状态文件解析失败'), 'uc');
    expect(c1.kind).toBe('corrupted');
    expect(c1.message).toContain('已损坏');

    // Verify Baidu errno=-10 surfaces [QUOTA_EXCEEDED:baidu]
    const creds = makeFullCreds();
    const quotaBaiduAdapter = createDefaultNetdiskSyncStorageAdapter({
      getCredentials: () => creds,
      proxyFetchImpl: vi.fn(async (url: string) => {
        if (url.includes('pan.baidu.com/api/create')) {
          return new Response(JSON.stringify({ errno: -10, errmsg: '容量不足' }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }),
    });
    await expect(
      quotaBaiduAdapter.writeJsonFile('baidu', SYNC_STATE_FILE_NAME, '{"schemaVersion":2}')
    ).rejects.toThrow(/QUOTA_EXCEEDED:baidu/);

    // Verify syncNow emits global tvbox-sync-error toast event on quota failure and deduplicates rapid repeats
    const seenEvents: ClassifiedNetdiskSyncError[] = [];
    const listener = (ev: Event) => {
      seenEvents.push((ev as CustomEvent<ClassifiedNetdiskSyncError>).detail);
    };
    window.addEventListener(SYNC_ERROR_EVENT, listener);

    const backing = new Map<string, string>();
    let failWritesWithQuota = false;
    setNetdiskSyncStorageAdapterForTest({
      async readJsonFile(p, f) {
        return backing.get(`${p}:${f}`) ?? null;
      },
      async writeJsonFile(p, f, c) {
        if (failWritesWithQuota) {
          throw new Error('[QUOTA_EXCEEDED:quark] 夸克网盘空间不足');
        }
        backing.set(`${p}:${f}`, c);
      },
    });

    try {
      saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok' });
      await createPairingCode({ provider: 'quark' });
      failWritesWithQuota = true;

      const r1 = await syncNow({ provider: 'quark', pushIfDirtyOrChanged: true });
      expect(r1.ok).toBe(false);
      expect(r1.errorKind).toBe('quota_exceeded');
      expect(seenEvents).toHaveLength(1);
      expect(seenEvents[0].message).toContain('夸克网盘空间不足');

      // Immediate second background sync failure of same kind is throttled (no spam)
      const r2 = await syncNow({ provider: 'quark', pushIfDirtyOrChanged: true });
      expect(r2.ok).toBe(false);
      expect(seenEvents).toHaveLength(1);

      // Manual forceErrorToast bypasses throttle
      await syncNow({ provider: 'quark', pushIfDirtyOrChanged: true, forceErrorToast: true });
      expect(seenEvents).toHaveLength(2);
    } finally {
      window.removeEventListener(SYNC_ERROR_EVENT, listener);
      setNetdiskSyncStorageAdapterForTest(null);
      resetSyncErrorToastThrottle();
    }
  });

  it('enforces 10-second timeout and external AbortSignal cancellation on netdisk sync operations', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    expect(NETDISK_SYNC_TIMEOUT_MS).toBe(10_000);

    const creds = makeFullCreds();
    let seenSignal: AbortSignal | undefined;
    const hangingProxyFetch = vi.fn((_url: string, opts: ProxyFetchOptions = {}) => {
      seenSignal = opts.signal;
      return new Promise<Response>(() => {});
    });

    const adapter = createDefaultNetdiskSyncStorageAdapter({
      proxyFetchImpl: hangingProxyFetch,
      getCredentials: () => creds,
      ensureQuarkCookie: async (c) => c,
    });

    // 1. 10-second timeout fires cleanly
    const timeoutPromise = adapter.readJsonFile('quark', SYNC_STATE_FILE_NAME);
    const timeoutAssert = expect(timeoutPromise).rejects.toThrow(NETDISK_SYNC_TIMEOUT_ERROR);
    await vi.waitFor(() => expect(hangingProxyFetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(NETDISK_SYNC_TIMEOUT_MS);
    await timeoutAssert;
    expect(seenSignal?.aborted).toBe(true);

    // 2. External AbortSignal cancels immediately
    const ac = new AbortController();
    const cancelPromise = adapter.readJsonFile('baidu', SYNC_STATE_FILE_NAME, {
      signal: ac.signal,
    });
    await vi.waitFor(() => expect(hangingProxyFetch).toHaveBeenCalledTimes(2));
    ac.abort();
    await expect(cancelPromise).rejects.toSatisfy((err: unknown) => isSyncAbortError(err));
    expect(seenSignal?.aborted).toBe(true);
  });
});
