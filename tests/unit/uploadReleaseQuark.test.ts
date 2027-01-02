import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCompleteMultipartXml,
  buildQuarkShareUrl,
  compareSemVerTags,
  createQuarkClient,
  extractQuarkPwdId,
  isReleaseVersionTag,
  isUserFacingReleaseAsset,
  mergeSetCookies,
  normalizeDirSegments,
  parseInstallerSlot,
  selectOldReleaseEntriesToPrune,
  selectStaleSlotFilesToPrune,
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

  it('prunes strictly older release folders and stray older installers while preserving current and newer versions', async () => {
    expect(isReleaseVersionTag('v1.5.4')).toBe(true);
    expect(isReleaseVersionTag('v1.5.4-beta.1')).toBe(true);
    expect(isReleaseVersionTag('说明文档')).toBe(false);
    expect(compareSemVerTags('v1.5.3', 'v1.5.4')).toBeLessThan(0);
    expect(compareSemVerTags('v1.5.4', 'v1.5.3')).toBeGreaterThan(0);
    expect(compareSemVerTags('v1.5.4', 'v1.5.4')).toBe(0);

    const dirEntries = [
      { fid: 'fid_150', file_name: 'v1.5.0', dir: true },
      { fid: 'fid_152', file_name: 'v1.5.2', dir: true },
      { fid: 'fid_153', file_name: 'v1.5.3', dir: true },
      { fid: 'fid_154', file_name: 'v1.5.4', dir: true },
      { fid: 'fid_154_dup', file_name: 'v1.5.4', dir: true },
      { fid: 'fid_160', file_name: 'v1.6.0', dir: true },
      { fid: 'fid_notes', file_name: '使用说明', dir: true },
      { fid: 'fid_old_apk', file_name: 'AUV-v1.5.2-Android-Phone-Tablet-arm64.apk', dir: false },
      { fid: 'fid_cur_apk', file_name: 'AUV-v1.5.4-Android-Phone-Tablet-arm64.apk', dir: false },
      { fid: 'fid_readme', file_name: 'README.txt', dir: false },
    ];

    const selected = selectOldReleaseEntriesToPrune(dirEntries, 'v1.5.4', 'fid_154');
    expect(selected.map((s: { fid: string }) => s.fid)).toEqual([
      'fid_150',
      'fid_152',
      'fid_153',
      'fid_154_dup',
      'fid_old_apk',
    ]);

    let deletedFilelist: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      const mkJsonRes = (data: unknown) => ({
        ok: true,
        status: 200,
        headers: { get: () => null, getSetCookie: () => [] },
        json: async () => data,
        text: async () => JSON.stringify(data),
      });
      if (u.includes('auth/pc/flush')) return mkJsonRes({ code: 0 });
      if (u.includes('file/sort')) return mkJsonRes({ code: 0, data: { list: dirEntries } });
      if (u.includes('file/delete')) {
        deletedFilelist = (JSON.parse(String(init.body)) as { filelist: string[] }).filelist;
        return mkJsonRes({ code: 0 });
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    });

    const client = createQuarkClient('__pus=master; __puus=ok', { fetchImpl: mockFetch });
    const pruned = await client.pruneOldReleases('parent_fid', 'v1.5.4', 'fid_154');
    expect(pruned).toHaveLength(5);
    expect(deletedFilelist).toEqual([
      'fid_150',
      'fid_152',
      'fid_153',
      'fid_154_dup',
      'fid_old_apk',
    ]);
  });

  it('replaces only updated platform slots in flat folder and migrates other platforms out of legacy version folders', async () => {
    expect(isReleaseVersionTag('android-v1.5.6')).toBe(true);
    expect(isReleaseVersionTag('macos-v1.5.6')).toBe(true);
    expect(parseInstallerSlot('AUV-v1.5.6-Android-Phone-Tablet-arm64.apk')).toEqual({
      versionTag: 'v1.5.6',
      slotKey: 'android-phone-tablet-arm64.apk',
    });

    const staleInFlat = selectStaleSlotFilesToPrune(
      [
        { fid: 'apk_155', file_name: 'AUV-v1.5.5-Android-Phone-Tablet-arm64.apk', dir: false },
        { fid: 'apk_156', file_name: 'AUV-v1.5.6-Android-Phone-Tablet-arm64.apk', dir: false },
        { fid: 'mac_155', file_name: 'AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg', dir: false },
        { fid: 'win_155', file_name: 'AUV-v1.5.5-Windows-64bit-Setup.exe', dir: false },
      ],
      [{ fid: 'apk_156', fileName: 'AUV-v1.5.6-Android-Phone-Tablet-arm64.apk' }]
    );
    // Only old Android APK is deleted; macOS and Windows v1.5.5 stay untouched!
    expect(staleInFlat.map((s: { fid: string }) => s.fid)).toEqual(['apk_155']);

    // Simulate first independent android-v1.5.6 sync when legacy v1.5.5/ folder still holds Desktop installers
    let rootListCalls = 0;
    const movedFilelists: string[][] = [];
    const deletedFilelists: string[][] = [];

    const mockFetch = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      const mkJsonRes = (data: unknown) => ({
        ok: true,
        status: 200,
        headers: { get: () => null, getSetCookie: () => [] },
        json: async () => data,
        text: async () => JSON.stringify(data),
      });
      if (u.includes('auth/pc/flush')) return mkJsonRes({ code: 0 });
      if (u.includes('file/sort') && u.includes('pdir_fid=parent_fid')) {
        rootListCalls += 1;
        if (rootListCalls === 1) {
          return mkJsonRes({
            code: 0,
            data: {
              list: [
                { fid: 'apk_156', file_name: 'AUV-v1.5.6-Android-Phone-Tablet-arm64.apk', dir: false },
                { fid: 'dir_155', file_name: 'v1.5.5', dir: true },
              ],
            },
          });
        }
        return mkJsonRes({
          code: 0,
          data: {
            list: [
              { fid: 'apk_156', file_name: 'AUV-v1.5.6-Android-Phone-Tablet-arm64.apk', dir: false },
              { fid: 'mac_155', file_name: 'AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg', dir: false },
              { fid: 'win_155', file_name: 'AUV-v1.5.5-Windows-64bit-Setup.exe', dir: false },
            ],
          },
        });
      }
      if (u.includes('file/sort') && u.includes('pdir_fid=dir_155')) {
        return mkJsonRes({
          code: 0,
          data: {
            list: [
              { fid: 'apk_155_legacy', file_name: 'AUV-v1.5.5-Android-Phone-Tablet-arm64.apk', dir: false },
              { fid: 'mac_155', file_name: 'AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg', dir: false },
              { fid: 'win_155', file_name: 'AUV-v1.5.5-Windows-64bit-Setup.exe', dir: false },
            ],
          },
        });
      }
      if (u.includes('file/move')) {
        const parsed = JSON.parse(String(init.body)) as { filelist: string[]; to_pdir_fid: string };
        expect(parsed.to_pdir_fid).toBe('parent_fid');
        movedFilelists.push(parsed.filelist);
        return mkJsonRes({ code: 0 });
      }
      if (u.includes('file/delete')) {
        const parsed = JSON.parse(String(init.body)) as { filelist: string[] };
        deletedFilelists.push(parsed.filelist);
        return mkJsonRes({ code: 0 });
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    });

    const client = createQuarkClient('__pus=master; __puus=ok', { fetchImpl: mockFetch });
    const summary = await client.reconcileFlatLatestFolder('parent_fid', [
      { fid: 'apk_156', fileName: 'AUV-v1.5.6-Android-Phone-Tablet-arm64.apk' },
    ]);
    // macOS & Windows v1.5.5 were promoted to root (old Android v1.5.5 left inside dir_155 and pruned with dir_155)
    expect(movedFilelists).toEqual([['mac_155', 'win_155']]);
    expect(summary.migratedFiles).toEqual([
      'AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg',
      'AUV-v1.5.5-Windows-64bit-Setup.exe',
    ]);
    expect(deletedFilelists).toEqual([['dir_155']]);
    expect(summary.prunedFiles).toEqual([]);
  });

  it('creates individual password-free single-file shares per slot, reuses untouched slots, revokes folder & old shares, and never touches personal shares', async () => {
    expect(extractQuarkPwdId('https://pan.quark.cn/s/ab12CD34ef56')).toBe('ab12CD34ef56');
    expect(buildQuarkShareUrl('ab12CD34ef56')).toBe('https://pan.quark.cn/s/ab12CD34ef56');

    const createdShares: Array<{ fid_list: string[]; title: string; url_type: number }> = [];
    const deletedShareBatches: string[][] = [];

    const mockFetch = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      const mkJsonRes = (data: unknown) => ({
        ok: true,
        status: 200,
        headers: { get: () => null, getSetCookie: () => [] },
        json: async () => data,
        text: async () => JSON.stringify(data),
      });

      if (u.includes('auth/pc/flush')) return mkJsonRes({ code: 0 });
      if (u.includes('file/sort') && u.includes('pdir_fid=folder_release')) {
        return mkJsonRes({
          code: 0,
          data: {
            list: [
              {
                fid: 'fid_apk_1545',
                file_name: 'AUV-v1.5.45-Android-Phone-Tablet-arm64.apk',
                dir: false,
                size: 42_000_000,
              },
              {
                fid: 'fid_mac_1545',
                file_name: 'AUV-v1.5.45-macOS-AppleSilicon-M1-M4.dmg',
                dir: false,
                size: 75_000_000,
              },
            ],
          },
        });
      }
      if (u.includes('share/mypage/detail')) {
        return mkJsonRes({
          code: 0,
          data: {
            list: [
              // 1. Legacy whole-folder share -> MUST be revoked!
              {
                share_id: 'sh_legacy_folder',
                first_fid: 'folder_release',
                title: '地道影视下载',
                pwd_id: 'bb4fcb8535cc',
                share_url: 'https://pan.quark.cn/s/bb4fcb8535cc',
                url_type: 1,
                expired_type: 1,
                status: 1,
              },
              // 2. Old superseded v1.5.44 Android APK share -> MUST be revoked!
              {
                share_id: 'sh_old_apk_1544',
                first_fid: 'fid_apk_1544',
                title: 'AUV-v1.5.44-Android-Phone-Tablet-arm64.apk',
                pwd_id: 'oldapk1544xx',
                share_url: 'https://pan.quark.cn/s/oldapk1544xx',
                url_type: 1,
                expired_type: 1,
                status: 1,
                file_num: 1,
              },
              // 3. Existing valid v1.5.45 macOS DMG single-file share -> MUST be reused!
              {
                share_id: 'sh_mac_1545',
                first_fid: 'fid_mac_1545',
                title: 'AUV-v1.5.45-macOS-AppleSilicon-M1-M4.dmg',
                pwd_id: 'macarm1545ok',
                share_url: 'https://pan.quark.cn/s/macarm1545ok',
                url_type: 1,
                expired_type: 1,
                status: 1,
                file_num: 1,
              },
              // 4. Unrelated personal share -> MUST NEVER be touched!
              {
                share_id: 'sh_personal_photos',
                first_fid: 'fid_family_album',
                title: '家庭旅行相册',
                pwd_id: 'personal9999',
                share_url: 'https://pan.quark.cn/s/personal9999',
                url_type: 2,
                expired_type: 1,
                status: 1,
              },
            ],
          },
        });
      }
      if (u.includes('/clouddrive/share?') && init.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          fid_list: string[];
          title: string;
          url_type: number;
        };
        createdShares.push(body);
        return mkJsonRes({
          code: 0,
          data: { task_id: 'task_share_apk_1545' },
        });
      }
      if (u.includes('/clouddrive/task?')) {
        return mkJsonRes({
          code: 0,
          data: { status: 2, share_id: 'sh_new_apk_1545' },
        });
      }
      if (u.includes('share/password')) {
        const body = JSON.parse(String(init.body)) as { share_id: string };
        expect(body.share_id).toBe('sh_new_apk_1545');
        return mkJsonRes({
          code: 0,
          data: {
            pwd_id: 'newapk1545zz',
            share_url: 'https://pan.quark.cn/s/newapk1545zz',
          },
        });
      }
      if (u.includes('share/delete')) {
        const body = JSON.parse(String(init.body)) as { share_ids: string[] };
        deletedShareBatches.push(body.share_ids);
        return mkJsonRes({ code: 0 });
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    });

    const client = createQuarkClient('__pus=master; __puus=ok', { fetchImpl: mockFetch });
    const res = await client.reconcilePerFileShares('folder_release');

    expect(res.createdCount).toBe(1);
    expect(res.reusedCount).toBe(1);
    expect(createdShares).toEqual([
      {
        fid_list: ['fid_apk_1545'],
        title: 'AUV-v1.5.45-Android-Phone-Tablet-arm64.apk',
        url_type: 1,
        expired_type: 1,
      },
    ]);
    // Revoked ONLY the legacy whole-folder share + superseded v1.5.44 APK share; personal share untouched!
    expect(deletedShareBatches).toEqual([['sh_legacy_folder', 'sh_old_apk_1544']]);
    expect(res.slots).toEqual({
      'android-phone-tablet-arm64.apk': {
        slot: 'android-phone-tablet-arm64.apk',
        fileName: 'AUV-v1.5.45-Android-Phone-Tablet-arm64.apk',
        version: '1.5.45',
        size: 42_000_000,
        pwdId: 'newapk1545zz',
        shareUrl: 'https://pan.quark.cn/s/newapk1545zz',
      },
      'macos-applesilicon-m1-m4.dmg': {
        slot: 'macos-applesilicon-m1-m4.dmg',
        fileName: 'AUV-v1.5.45-macOS-AppleSilicon-M1-M4.dmg',
        version: '1.5.45',
        size: 75_000_000,
        pwdId: 'macarm1545ok',
        shareUrl: 'https://pan.quark.cn/s/macarm1545ok',
      },
    });
  });

  it('resolves per-slot Cloudflare redirect & manifest endpoints and strictly rejects legacy folder share bb4fcb8535cc', async () => {
    const {
      mergeQuarkSharesManifests,
      onRequest: onQuarkSharesJsonRequest,
      parseQuarkSharesManifest,
      resetQuarkSharesCacheForTests,
      resolveCanonicalQuarkSlot,
    } = await import('../../functions/api/release/quark-shares.json');
    const { onRequest: onQuarkSlotRedirect } = await import(
      '../../functions/api/release/quark/[slot]'
    );

    resetQuarkSharesCacheForTests();
    expect(resolveCanonicalQuarkSlot('macos-arm64')?.slot).toBe('macos-applesilicon-m1-m4.dmg');
    expect(
      resolveCanonicalQuarkSlot('AUV-v1.5.45-AndroidTV-32bit-armv7.apk')?.slot
    ).toBe('androidtv-32bit-armv7.apk');

    // Legacy whole-folder share `bb4fcb8535cc` must be rejected even if present in raw JSON
    const parsedWithRevoked = parseQuarkSharesManifest({
      updatedAt: '2027-01-02T03:00:00Z',
      slots: {
        'macos-applesilicon-m1-m4.dmg': {
          slot: 'macos-applesilicon-m1-m4.dmg',
          fileName: 'AUV-v1.5.45-macOS-AppleSilicon-M1-M4.dmg',
          version: '1.5.45',
          shareUrl: 'https://pan.quark.cn/s/bb4fcb8535cc',
        },
        'windows-64bit-setup.exe': {
          slot: 'windows-64bit-setup.exe',
          fileName: 'AUV-v1.5.45-Windows-64bit-Setup.exe',
          version: '1.5.45',
          shareUrl: 'https://pan.quark.cn/s/winexe1545aa',
        },
      },
    });
    expect(parsedWithRevoked?.slots['macos-applesilicon-m1-m4.dmg']).toBeUndefined();
    expect(parsedWithRevoked?.slots['windows-64bit-setup.exe']?.shareUrl).toBe(
      'https://pan.quark.cn/s/winexe1545aa'
    );

    // Multi-tag merge picks newer semver per slot across independent platform releases
    const merged = mergeQuarkSharesManifests([
      parseQuarkSharesManifest({
        updatedAt: '2027-01-02T01:00:00Z',
        slots: {
          'android-phone-tablet-arm64.apk': {
            fileName: 'AUV-v1.5.45-Android-Phone-Tablet-arm64.apk',
            version: '1.5.45',
            shareUrl: 'https://pan.quark.cn/s/apk1545aaaaa',
          },
          'macos-applesilicon-m1-m4.dmg': {
            fileName: 'AUV-v1.5.45-macOS-AppleSilicon-M1-M4.dmg',
            version: '1.5.45',
            shareUrl: 'https://pan.quark.cn/s/mac1545bbbbb',
          },
        },
      }),
      parseQuarkSharesManifest({
        updatedAt: '2027-01-02T02:00:00Z',
        slots: {
          'android-phone-tablet-arm64.apk': {
            fileName: 'AUV-v1.5.46-Android-Phone-Tablet-arm64.apk',
            version: '1.5.46',
            shareUrl: 'https://pan.quark.cn/s/apk1546ccccc',
          },
        },
      }),
    ]);
    expect(merged.slots['android-phone-tablet-arm64.apk']?.shareUrl).toBe(
      'https://pan.quark.cn/s/apk1546ccccc'
    );
    expect(merged.slots['macos-applesilicon-m1-m4.dmg']?.shareUrl).toBe(
      'https://pan.quark.cn/s/mac1545bbbbb'
    );

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith('/main/versions.json')) {
        return new Response(
          JSON.stringify({
            android: { version: '1.5.45', tag: 'android-v1.5.45' },
            macos: { version: '1.5.45', tag: 'desktop-v1.5.45' },
            windows: { version: '1.5.45', tag: 'desktop-v1.5.45' },
            linux: { version: '1.5.45', tag: 'desktop-v1.5.45' },
          }),
          { status: 200 }
        );
      }
      if (u.includes('/releases/download/desktop-v1.5.45/quark-shares.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            updatedAt: '2027-01-02T03:10:00Z',
            slots: {
              'macos-applesilicon-m1-m4.dmg': {
                fileName: 'AUV-v1.5.45-macOS-AppleSilicon-M1-M4.dmg',
                version: '1.5.45',
                shareUrl: 'https://pan.quark.cn/s/macarm1545ok',
              },
              'android-phone-tablet-arm64.apk': {
                fileName: 'AUV-v1.5.45-Android-Phone-Tablet-arm64.apk',
                version: '1.5.45',
                shareUrl: 'https://pan.quark.cn/s/andmob1545ok',
              },
            },
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    try {
      resetQuarkSharesCacheForTests();
      const jsonRes = await onQuarkSharesJsonRequest({
        request: new Request('https://auvtv.bbroot.com/api/release/quark-shares.json'),
      });
      expect(jsonRes.status).toBe(200);
      const payload = (await jsonRes.json()) as {
        slots: Record<string, { shareUrl: string }>;
      };
      expect(payload.slots['macos-applesilicon-m1-m4.dmg']?.shareUrl).toBe(
        'https://pan.quark.cn/s/macarm1545ok'
      );

      const redirectRes = await onQuarkSlotRedirect({
        request: new Request(
          'https://auvtv.bbroot.com/api/release/quark/macos-applesilicon-m1-m4.dmg'
        ),
        params: { slot: 'macos-applesilicon-m1-m4.dmg' },
      });
      expect(redirectRes.status).toBe(302);
      expect(redirectRes.headers.get('Location')).toBe('https://pan.quark.cn/s/macarm1545ok');
    } finally {
      globalThis.fetch = origFetch;
      resetQuarkSharesCacheForTests();
    }
  });
});
