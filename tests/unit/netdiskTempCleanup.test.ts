// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupNetdiskTempCache,
  clearNetdiskPerfCaches,
  getActiveNetdiskTempEntry,
  releaseActiveNetdiskTempForPlayback,
  resolveAliPlayPlayback,
  resolveBaiduPlayPlayback,
  resolveQuarkPlayPlayback,
  resolveUcPlayPlayback,
} from '../../src/engine/adapters/netdiskAdapter';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import { saveCloudCredentials } from '../../src/storage/localStore';
import type { VodDetail } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function extractTargetUrl(input: RequestInfo | URL): string {
  const reqStr = typeof input === 'string' ? input : input.toString();
  const qPos = reqStr.indexOf('?');
  if (qPos >= 0) {
    const sp = new URLSearchParams(reqStr.slice(qPos + 1));
    const u = sp.get('url');
    if (u) return u;
  }
  return reqStr;
}

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe('Netdisk TVBox缓存 temp auto-cleanup & recycle bin purge', () => {
  beforeEach(() => {
    localStorage.clear();
    clearNetdiskPerfCaches();
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('Quark: tracks active temp file, cleans stale leftovers without touching active/sync/user files, purges matching recycle entries, and deletes active on release', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=q_pus; __puus=q_puus' });

    const deletedFidBatches: string[][] = [];
    const recycleRemovedBatches: Array<{ select_mode?: number; record_list?: string[] }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = extractTargetUrl(input);
        const bodyText = typeof init?.body === 'string' ? init.body : '';

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=q_puus_fresh' },
          });
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=0')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: [
                  { fid: 'sync_dir_fid', file_name: '地道影视同步', dir: true },
                  { fid: 'temp_dir_fid', file_name: 'TVBox缓存', dir: true },
                  { fid: 'user_movie_fid', file_name: '我的收藏.mkv', dir: false },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=temp_dir_fid')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: [
                  { fid: 'active_fid_1', file_name: 'ep01.mp4', dir: false },
                  { fid: 'stale_fid_2', file_name: 'old_ep.mp4', dir: false },
                  { fid: 'sync_guard_fid', file_name: 'auv_sync_state.json', dir: false },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl-pc.quark.cn/ep01.mp4' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl-pc.quark.cn/ep01.mp4') {
          return new Response('video-bytes', { status: 206 });
        }
        if (target.includes('file/delete')) {
          const parsed = JSON.parse(bodyText) as { filelist?: string[] };
          deletedFidBatches.push(parsed.filelist || []);
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('file/recycle/list')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: [
                  { record_id: 'rec_stale', fid: 'stale_fid_2', pdir_fid: 'temp_dir_fid', file_name: 'old_ep.mp4' },
                  { record_id: 'rec_active', fid: 'active_fid_1', pdir_fid: 'temp_dir_fid', file_name: 'ep01.mp4' },
                  { record_id: 'rec_user', fid: 'user_doc_99', pdir_fid: 'user_dir_9', file_name: 'important.pdf' },
                  { record_id: 'rec_sync', fid: 'sync_99', pdir_fid: 'sync_dir_fid', file_name: 'auv_sync_state.json' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/recycle/remove')) {
          recycleRemovedBatches.push(JSON.parse(bodyText));
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    // Resolve playback -> hits active_fid_1 inside TVBox缓存 and tracks it
    const stream = await resolveQuarkPlayPlayback('nd:quark:raw:pwd1:st1:orig_fid:tk1:0:ep01.mp4');
    expect(stream.format).toBe('mp4');
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('active_fid_1');

    // Startup/background cleanup with keepActive: true must delete ONLY stale_fid_2 and purge ONLY rec_stale
    const cleanupRes = await cleanupNetdiskTempCache({ provider: 'quark', keepActive: true });
    expect(cleanupRes.deletedCount).toBe(1);
    expect(deletedFidBatches).toEqual([['stale_fid_2']]);
    expect(recycleRemovedBatches).toEqual([{ select_mode: 2, record_list: ['rec_stale'] }]);

    // Leaving player releases active_fid_1 + purges rec_active (never user_doc_99 or rec_sync)
    const released = await releaseActiveNetdiskTempForPlayback();
    expect(released).toBe(true);
    expect(getActiveNetdiskTempEntry()).toBeNull();
    expect(deletedFidBatches[1]).toEqual(['active_fid_1']);
    expect(recycleRemovedBatches[1]?.select_mode).toBe(2);
    expect(recycleRemovedBatches[1]?.record_list).toContain('rec_active');
    expect(recycleRemovedBatches[1]?.record_list).not.toContain('rec_user');
    expect(recycleRemovedBatches[1]?.record_list).not.toContain('rec_sync');

    // Idempotent second call does nothing
    expect(await releaseActiveNetdiskTempForPlayback()).toBe(false);
    expect(deletedFidBatches).toHaveLength(2);
  });

  it('Quark: auto-purges TVBox缓存 + recycle bin and retries once on quota-full transfer error', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=q_pus; __puus=q_puus' });

    let saveAttempts = 0;
    let recycleRemoved = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const target = extractTargetUrl(input);
        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=q_puus_fresh' },
          });
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=0')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'temp_dir_q', file_name: 'TVBox缓存', dir: true }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=temp_dir_q')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'old_big_fid', file_name: 'huge_old.mkv', dir: false }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/save')) {
          saveAttempts += 1;
          if (saveAttempts === 1) {
            return new Response(
              JSON.stringify({ status: 400, code: 32003, message: '空间不足' }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ status: 200, code: 0, data: { task_id: 'q_task_2' } }), {
            status: 200,
          });
        }
        if (target.includes('/task')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: ['saved_new_fid'] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/recycle/list')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ record_id: 'rec_big', fid: 'old_big_fid', pdir_fid: 'temp_dir_q' }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/recycle/remove')) {
          recycleRemoved = true;
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl-pc.quark.cn/new.mkv' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl-pc.quark.cn/new.mkv') {
          return new Response('bytes', { status: 206 });
        }
        return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
      })
    );

    const res = await resolveQuarkPlayPlayback('nd:quark:raw:pwd1:st1:orig:tk1:0:new.mkv');
    expect(res.format).toBe('mkv');
    expect(saveAttempts).toBe(2);
    expect(recycleRemoved).toBe(true);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('saved_new_fid');
  });

  it('UC: purges UC TVBox缓存 + recycle bin on release and retries once on quota-full', async () => {
    saveCloudCredentials({ ucCookie: '__pus=uc_pus; __puus=uc_puus' });

    let ucSaveAttempts = 0;
    const ucDeletedFids: string[][] = [];
    const ucRecycleRemoved: string[][] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = extractTargetUrl(input);
        const bodyText = typeof init?.body === 'string' ? init.body : '';
        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=uc_puus_fresh' },
          });
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=0')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'uc_temp_dir', file_name: 'TVBox缓存', dir: true }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=uc_temp_dir')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'uc_old_1', file_name: 'old.mp4', dir: false }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/save')) {
          ucSaveAttempts += 1;
          if (ucSaveAttempts === 1) {
            return new Response(
              JSON.stringify({ status: 400, code: 32003, message: '容量不足' }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ status: 200, code: 0, data: { task_id: 'uc_t2' } }), {
            status: 200,
          });
        }
        if (target.includes('/1/clouddrive/task')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: ['uc_new_fid'] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/delete')) {
          const parsed = JSON.parse(bodyText) as { filelist?: string[] };
          ucDeletedFids.push(parsed.filelist || []);
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('file/recycle/list')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: [
                  { record_id: 'uc_rec_old', fid: 'uc_old_1', pdir_fid: 'uc_temp_dir' },
                  { record_id: 'uc_rec_new', fid: 'uc_new_fid', pdir_fid: 'uc_temp_dir' },
                  { record_id: 'uc_rec_other', fid: 'other_9', pdir_fid: 'other_dir' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/recycle/remove')) {
          const parsed = JSON.parse(bodyText) as { record_list?: string[] };
          ucRecycleRemoved.push(parsed.record_list || []);
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl.uc.cn/uc_new.mp4' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl.uc.cn/uc_new.mp4') {
          return new Response('bytes', { status: 206 });
        }
        return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
      })
    );

    const stream = await resolveUcPlayPlayback('nd:uc:raw:pwd1:st1:f1:tk1:0:ep_uc.mp4');
    expect(stream.format).toBe('mp4');
    expect(ucSaveAttempts).toBe(2);
    expect(ucDeletedFids[0]).toEqual(['uc_old_1']);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('uc_new_fid');

    await releaseActiveNetdiskTempForPlayback();
    expect(ucDeletedFids[1]).toEqual(['uc_new_fid']);
    expect(ucRecycleRemoved.flat()).not.toContain('uc_rec_other');
  });

  it('Baidu: deletes only /TVBox缓存 files & recycle entries (never /地道影视同步), retries on quota-full, and cleans active on release', async () => {
    saveCloudCredentials({ baiduCookie: 'BDUSS=bd_ok; STOKEN=st_ok' });

    let transferCalls = 0;
    const deletedPaths: string[][] = [];
    const recycleDeletedFids: Array<Array<number | string>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = extractTargetUrl(input);
        const bodyText = typeof init?.body === 'string' ? init.body : '';

        if (target.includes('pan.baidu.com/s/')) {
          return new Response('<script>locals.mset({"shareid":111,"share_uk":222});</script>', {
            status: 200,
          });
        }
        if (target.includes('/api/shorturlinfo')) {
          return new Response(JSON.stringify({ errno: 0, shareid: 111, uk: 222 }), { status: 200 });
        }
        if (target.includes('/api/gettemplatevariable')) {
          return new Response(JSON.stringify({ errno: 0, result: { bdstoken: 'bds_tok' } }), {
            status: 200,
          });
        }
        if (target.includes('/api/create')) {
          return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
        }
        if (target.includes('/api/list')) {
          return new Response(
            JSON.stringify({
              errno: 0,
              list: [
                { fs_id: 501, server_filename: 'stale.mp4', path: '/TVBox缓存/stale.mp4', isdir: 0 },
                { fs_id: 502, server_filename: 'auv_sync_state.json', path: '/地道影视同步/auv_sync_state.json', isdir: 0 },
              ],
            }),
            { status: 200 }
          );
        }
        if (target.includes('/share/transfer')) {
          transferCalls += 1;
          if (transferCalls === 1) {
            return new Response(JSON.stringify({ errno: -10, show_msg: '网盘容量不足' }), {
              status: 200,
            });
          }
          return new Response(
            JSON.stringify({ errno: 0, extra: { list: [{ to: '/TVBox缓存/ep02.mp4' }] } }),
            { status: 200 }
          );
        }
        if (target.includes('/api/filemanager')) {
          const sp = new URLSearchParams(bodyText);
          deletedPaths.push(JSON.parse(sp.get('filelist') || '[]'));
          return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
        }
        if (target.includes('/api/recycle/list')) {
          return new Response(
            JSON.stringify({
              errno: 0,
              list: [
                { fs_id: 501, path: '/TVBox缓存/stale.mp4', server_filename: 'stale.mp4' },
                { fs_id: 503, path: '/TVBox缓存/ep02.mp4', server_filename: 'ep02.mp4' },
                { fs_id: 999, path: '/地道影视同步/auv_sync_state.json', server_filename: 'auv_sync_state.json' },
                { fs_id: 888, path: '/我的文档/report.pdf', server_filename: 'report.pdf' },
              ],
            }),
            { status: 200 }
          );
        }
        if (target.includes('/api/recycle/delete')) {
          const sp = new URLSearchParams(bodyText);
          recycleDeletedFids.push(JSON.parse(sp.get('fidlist') || '[]'));
          return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
        }
        if (target.includes('/api/filemetas')) {
          return new Response(
            JSON.stringify({ errno: 0, info: [{ dlink: 'https://d.pcs.baidu.com/file/ep02.mp4' }] }),
            { status: 200 }
          );
        }
        if (target === 'https://d.pcs.baidu.com/file/ep02.mp4') {
          return new Response('bytes', { status: 206 });
        }
        return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
      })
    );

    const stream = await resolveBaiduPlayPlayback(
      `nd:baidu:raw:${encodeURIComponent('https://pan.baidu.com/s/1abcDEF')}:77:ep02.mp4`
    );
    expect(stream.format).toBe('mp4');
    expect(transferCalls).toBe(2);
    expect(deletedPaths[0]).toEqual(['/TVBox缓存/stale.mp4']);
    expect(recycleDeletedFids[0]).not.toContain(999);
    expect(recycleDeletedFids[0]).not.toContain(888);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('/TVBox缓存/ep02.mp4');

    // Startup cleanup with keepActive: true must preserve active /TVBox缓存/ep02.mp4
    await cleanupNetdiskTempCache({ provider: 'baidu', keepActive: true });
    expect(deletedPaths[1]).toEqual(['/TVBox缓存/stale.mp4']);
    expect(recycleDeletedFids[1]).toEqual([501]);

    // Release active playback file deletes /TVBox缓存/ep02.mp4 + purges recycle bin
    await releaseActiveNetdiskTempForPlayback();
    expect(deletedPaths[2]).toEqual(['/TVBox缓存/ep02.mp4']);
    expect(recycleDeletedFids[2]).toContain(503);
    expect(recycleDeletedFids[2]).not.toContain(999);
    expect(recycleDeletedFids[2]).not.toContain(888);
  });

  it('Ali: permanently deletes via /v3/file/delete with /v2/recyclebin/trash fallback and retries on QuotaExhausted', async () => {
    saveCloudCredentials({ aliRefreshToken: 'ali_refresh_tok_valid_1234567890' });

    let copyAttempts = 0;
    let permDeleteCalls = 0;
    let trashFallbackCalls = 0;
    let failPermDeleteNext = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = extractTargetUrl(input);
        const bodyText = typeof init?.body === 'string' ? init.body : '';

        if (target.includes('auth.aliyundrive.com/v2/account/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'ali_access_1',
              default_drive_id: 'drv_main',
              resource_drive_id: 'drv_res',
            }),
            { status: 200 }
          );
        }
        if (target.includes('get_share_link_video_preview_play_info')) {
          return new Response(JSON.stringify({}), { status: 403 });
        }
        if (target.includes('/adrive/v3/file/list')) {
          const parsed = JSON.parse(bodyText) as { parent_file_id?: string };
          if (parsed.parent_file_id === 'root') {
            return new Response(
              JSON.stringify({
                items: [
                  { file_id: 'ali_temp_dir', name: 'TVBox缓存', type: 'folder' },
                  { file_id: 'ali_sync_dir', name: '地道影视同步', type: 'folder' },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              items: [{ file_id: 'ali_stale_1', name: 'stale.mp4', type: 'file' }],
            }),
            { status: 200 }
          );
        }
        if (target.includes('/adrive/v2/file/copy')) {
          copyAttempts += 1;
          if (copyAttempts === 1) {
            return new Response(
              JSON.stringify({ code: 'QuotaExhausted', message: 'space not enough' }),
              { status: 400 }
            );
          }
          return new Response(JSON.stringify({ file_id: 'ali_copied_active' }), { status: 200 });
        }
        if (target.includes('/v3/file/delete')) {
          permDeleteCalls += 1;
          if (failPermDeleteNext) {
            return new Response(JSON.stringify({ code: 'NotFound' }), { status: 404 });
          }
          return new Response(null, { status: 204 });
        }
        if (target.includes('/v2/recyclebin/trash')) {
          trashFallbackCalls += 1;
          return new Response(null, { status: 204 });
        }
        if (target.includes('/v2/file/get_video_preview_play_info')) {
          return new Response(
            JSON.stringify({
              video_preview_play_info: {
                live_transcoding_task_list: [
                  {
                    template_id: 'FHD',
                    status: 'finished',
                    url: 'https://video.alipan.com/live/fhd.m3u8',
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target === 'https://video.alipan.com/live/fhd.m3u8') {
          return new Response('#EXTM3U\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST', { status: 200 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    const stream = await resolveAliPlayPlayback('nd:ali:file:sid1:stok1:src_fid:movie.mp4');
    expect(stream.format).toBe('hls');
    expect(copyAttempts).toBe(2);
    expect(permDeleteCalls).toBeGreaterThanOrEqual(1);
    expect(trashFallbackCalls).toBe(0);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('ali_copied_active');

    // Now test /v3/file/delete failure -> /v2/recyclebin/trash fallback on release
    failPermDeleteNext = true;
    const released = await releaseActiveNetdiskTempForPlayback();
    expect(released).toBe(true);
    expect(trashFallbackCalls).toBe(1);
  });

  it('DualCorePlayer releases active netdisk temp file immediately on Back / unmount / pagehide', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=q_pus; __puus=q_puus' });
    const deletedFids: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = extractTargetUrl(input);
        const bodyText = typeof init?.body === 'string' ? init.body : '';
        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=q_puus_fresh' },
          });
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=0')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'temp_dir_p', file_name: 'TVBox缓存', dir: true }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=temp_dir_p')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'player_active_fid', file_name: 'ep1.mp4', dir: false }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl-pc.quark.cn/ep1.mp4' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl-pc.quark.cn/ep1.mp4') {
          return new Response('bytes', { status: 206 });
        }
        if (target.includes('file/delete')) {
          const parsed = JSON.parse(bodyText) as { filelist?: string[] };
          deletedFids.push(...(parsed.filelist || []));
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('file/recycle/list')) {
          return new Response(JSON.stringify({ status: 200, code: 0, data: { list: [] } }), {
            status: 200,
          });
        }
        return new Response('{}', { status: 200 });
      })
    );

    const detail: VodDetail = {
      vod_id: 'nd_1',
      vod_name: '测试剧集',
      vod_pic: '',
      siteKey: 'wogg',
      siteName: '玩偶',
      playLines: [
        {
          name: '夸父原画',
          siteKey: 'wogg',
          siteName: '玩偶',
          cloudProvider: 'quark',
          episodes: [
            {
              name: '第01集',
              url: 'nd:quark:raw:pwd1:st1:orig:tk1:0:ep1.mp4',
              netdiskType: 'quark',
            },
          ],
        },
      ],
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const onClose = vi.fn();
    let root: Root | null = createRoot(container);

    act(() => {
      root?.render(
        React.createElement(DualCorePlayer, {
          detail,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onClose,
        })
      );
    });

    await flushAsync(8);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('player_active_fid');

    // Click Back button -> triggers immediate releaseActiveNetdiskTempForPlayback()
    const backBtn = container.querySelector('[data-testid="player-back-btn"]') as HTMLButtonElement;
    expect(backBtn).not.toBeNull();
    act(() => backBtn.click());
    await flushAsync(4);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(deletedFids).toEqual(['player_active_fid']);
    expect(getActiveNetdiskTempEntry()).toBeNull();

    act(() => root?.unmount());
    root = null;
    container.remove();
  });

  it('Quark: rapid exit + re-enter skips recently deleted ghost fid, polls delete task_id, and falls back to fresh save on file not found', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=q_pus; __puus=q_puus' });
    let saveCount = 0;
    let deleteTaskPolled = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = extractTargetUrl(input);
        const bodyText = typeof init?.body === 'string' ? init.body : '';
        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=q_puus_fresh' },
          });
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=0')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'temp_dir_race', file_name: 'TVBox缓存', dir: true }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort') && target.includes('pdir_fid=temp_dir_race')) {
          const ghostFid =
            saveCount === 0
              ? 'd1642f6dff254454a94cea21db0c1d00'
              : 'd1642f6dff254454a94cea21db0c1d01';
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: ghostFid, file_name: 'ep01_4k.mkv', dir: false }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/delete')) {
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { task_id: 'del_task_99' } }),
            { status: 200 }
          );
        }
        if (target.includes('/task') && target.includes('del_task_99')) {
          deleteTaskPolled += 1;
          return new Response(JSON.stringify({ status: 200, code: 0, data: { status: 2 } }), {
            status: 200,
          });
        }
        if (target.includes('share/sharepage/save')) {
          saveCount += 1;
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { task_id: `save_t_${saveCount}` } }),
            { status: 200 }
          );
        }
        if (target.includes('/task') && target.includes('save_t_')) {
          const saved = target.includes('save_t_1')
            ? 'd1642f6dff254454a94cea21db0c1d01'
            : 'd1642f6dff254454a94cea21db0c1d02';
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: [saved] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/download')) {
          if (bodyText.includes('d1642f6dff254454a94cea21db0c1d00')) {
            return new Response(
              JSON.stringify({
                status: 404,
                code: 404,
                message: 'file not found [d1642f6dff254454a94cea21db0c1d00]',
              }),
              { status: 200 }
            );
          }
          const dl = bodyText.includes('d1642f6dff254454a94cea21db0c1d02')
            ? 'https://dl-pc.quark.cn/fresh_2.mkv'
            : 'https://dl-pc.quark.cn/fresh_1.mkv';
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: [{ download_url: dl }] }),
            { status: 200 }
          );
        }
        if (target.startsWith('https://dl-pc.quark.cn/')) {
          return new Response('bytes', { status: 206 });
        }
        if (target.includes('file/recycle/list')) {
          return new Response(JSON.stringify({ status: 200, code: 0, data: { list: [] } }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
      })
    );

    const epUrl = 'nd:quark:raw:pwd1:st1:orig:tk1:0:ep01_4k.mkv';
    const s1 = await resolveQuarkPlayPlayback(epUrl);
    expect(s1.rawUrl).toBe('https://dl-pc.quark.cn/fresh_1.mkv');
    expect(saveCount).toBe(1);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('d1642f6dff254454a94cea21db0c1d01');

    // Concurrent exit + immediate re-enter
    const [released, s2] = await Promise.all([
      releaseActiveNetdiskTempForPlayback(),
      new Promise((r) => setTimeout(r, 10)).then(() => resolveQuarkPlayPlayback(epUrl)),
    ]);
    expect(released).toBe(true);
    expect(deleteTaskPolled).toBeGreaterThanOrEqual(1);
    expect(s2.rawUrl).toBe('https://dl-pc.quark.cn/fresh_2.mkv');
    expect(saveCount).toBe(2);
    expect(getActiveNetdiskTempEntry()?.itemId).toBe('d1642f6dff254454a94cea21db0c1d02');
  });
});
