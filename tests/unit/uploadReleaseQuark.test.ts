import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCompleteMultipartXml,
  createQuarkClient,
  isUserFacingReleaseAsset,
  mergeSetCookies,
  normalizeDirSegments,
  selectUserFacingAssets,
  stripCookieKey,
  // @ts-expect-error ESM helper script without .d.ts
} from '../../scripts/upload-release-quark.mjs';

describe('upload-release-quark helpers', () => {
  it('filters only user-facing installers and excludes updater/signature artifacts', () => {
    const assets = [
      'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk',
      'AUV-v1.5.0-AndroidTV-64bit-arm64.apk',
      'AUV-v1.5.0-AndroidTV-32bit-armv7.apk',
      'AUV-v1.5.0-macOS-AppleSilicon-M1-M4.dmg',
      'AUV-v1.5.0-macOS-AppleSilicon-M1-M4.app.tar.gz',
      'AUV-v1.5.0-macOS-AppleSilicon-M1-M4.app.tar.gz.sig',
      'AUV-v1.5.0-Windows-64bit-Setup.exe',
      'AUV-v1.5.0-Windows-64bit-Setup.exe.sig',
      'AUV-v1.5.0-Windows-64bit-MSI.msi',
      'AUV-v1.5.0-Linux-64bit.AppImage',
      'AUV-v1.5.0-Linux-64bit-Ubuntu-Debian.deb',
      'latest.json',
    ];

    expect(selectUserFacingAssets(assets)).toEqual([
      'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk',
      'AUV-v1.5.0-AndroidTV-32bit-armv7.apk',
      'AUV-v1.5.0-AndroidTV-64bit-arm64.apk',
      'AUV-v1.5.0-Linux-64bit-Ubuntu-Debian.deb',
      'AUV-v1.5.0-Linux-64bit.AppImage',
      'AUV-v1.5.0-macOS-AppleSilicon-M1-M4.dmg',
      'AUV-v1.5.0-Windows-64bit-MSI.msi',
      'AUV-v1.5.0-Windows-64bit-Setup.exe',
    ]);
    expect(isUserFacingReleaseAsset('latest.json')).toBe(false);
    expect(isUserFacingReleaseAsset('foo.exe.sig')).toBe(false);
    expect(isUserFacingReleaseAsset('foo.app.tar.gz')).toBe(false);
  });

  it('normalizes directory paths and merges rotated cookies cleanly', () => {
    expect(normalizeDirSegments('/地道影视下载/客户端/')).toEqual(['地道影视下载', '客户端']);
    expect(normalizeDirSegments('')).toEqual(['地道影视下载']);

    expect(stripCookieKey('__pus=master; __puus=stale; ctoken=abc', '__puus')).toBe(
      '__pus=master; ctoken=abc'
    );
    expect(
      mergeSetCookies('__pus=master; __puus=old', [
        '__puus=fresh123; Path=/; HttpOnly',
        'kps=xyz; Domain=.quark.cn',
      ])
    ).toBe('__pus=master; __puus=fresh123; kps=xyz');

    expect(
      buildCompleteMultipartXml([
        { partNumber: 1, etag: '"AAA"' },
        { partNumber: 2, etag: '"BBB"' },
      ])
    ).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>' +
        '<Part><PartNumber>1</PartNumber><ETag>"AAA"</ETag></Part>' +
        '<Part><PartNumber>2</PartNumber><ETag>"BBB"</ETag></Part>' +
        '</CompleteMultipartUpload>'
    );
  });

  it('uploads multi-part file via OSS and deletes duplicate old fid after completion', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auv-quark-test-'));
    const filePath = path.join(tmpDir, 'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk');
    // 1.2 MiB file -> forces 2 parts when part_size = 1 MiB
    await fs.writeFile(filePath, Buffer.alloc(1_200_000, 0x41));

    const calls: Array<{ url: string; method: string }> = [];
    const mockFetch = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      calls.push({ url: u, method: init.method || 'GET' });

      const mkJsonRes = (
        data: unknown,
        extraHeaders: Record<string, string | string[]> = {}
      ) => ({
        ok: true,
        status: 200,
        headers: {
          get: (k: string) => {
            const v = extraHeaders[k.toLowerCase()];
            return Array.isArray(v) ? v[0] ?? null : v ?? null;
          },
          getSetCookie: () => {
            const v = extraHeaders['set-cookie'];
            return Array.isArray(v) ? v : v ? [v] : [];
          },
        },
        json: async () => data,
        text: async () => JSON.stringify(data),
      });

      if (u.includes('auth/pc/flush')) {
        return mkJsonRes({ code: 0 }, { 'set-cookie': ['__puus=fresh_puus; Path=/'] });
      }
      if (u.includes('file/sort')) {
        return mkJsonRes({
          code: 0,
          data: {
            list: [
              {
                fid: 'old_fid_1',
                file_name: 'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk',
                dir: false,
                size: 123, // different size -> triggers upload
              },
            ],
          },
        });
      }
      if (u.includes('file/upload/pre')) {
        return mkJsonRes({
          code: 0,
          metadata: { part_size: 1024 * 1024 },
          data: {
            task_id: 'task_1',
            finish: false,
            upload_id: 'uid_1',
            obj_key: 'obj/apk1',
            upload_url: 'https://oss-cn-shanghai.aliyuncs.com',
            bucket: 'quark-bucket',
            auth_info: 'auth_info_1',
            callback: { callbackUrl: 'https://cb.example' },
          },
        });
      }
      if (u.includes('file/update/hash')) {
        return mkJsonRes({ code: 0, data: { finish: false } });
      }
      if (u.includes('file/upload/auth')) {
        return mkJsonRes({ code: 0, data: { auth_key: 'OSS key:sig' } });
      }
      if (u.includes('oss-cn-shanghai.aliyuncs.com') && init.method === 'PUT') {
        const partMatch = u.match(/partNumber=(\d+)/);
        return mkJsonRes({}, { etag: `"ETAG_${partMatch?.[1] || '0'}"` });
      }
      if (u.includes('oss-cn-shanghai.aliyuncs.com') && init.method === 'POST') {
        const xml = Buffer.from(init.body as Uint8Array).toString('utf8');
        expect(xml).toContain('<PartNumber>1</PartNumber><ETag>"ETAG_1"</ETag>');
        expect(xml).toContain('<PartNumber>2</PartNumber><ETag>"ETAG_2"</ETag>');
        return mkJsonRes({ ok: true });
      }
      if (u.includes('file/upload/finish')) {
        return mkJsonRes({ code: 0, data: { fid: 'new_fid_2' } });
      }
      if (u.includes('file/delete')) {
        const parsed = JSON.parse(String(init.body));
        expect(parsed.filelist).toEqual(['old_fid_1']);
        return mkJsonRes({ code: 0 });
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    });

    try {
      const client = createQuarkClient('__pus=master_token; __puus=stale', {
        fetchImpl: mockFetch,
      });
      const result = await client.uploadFile('folder_v150', filePath);
      expect(result).toEqual({
        fileName: 'AUV-v1.5.0-Android-Phone-Tablet-arm64.apk',
        size: 1_200_000,
        fid: 'new_fid_2',
        status: 'uploaded',
      });
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
      expect(calls.some((c) => c.url.includes('file/delete'))).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
