import { describe, expect, it } from 'vitest';
import { applyHostsOverride, isBlockedSsrfHost } from '../../functions/api/proxy';
import { readEbmlVint } from '../../src/player/mkvWebCodecsCore';
import {
  coreNormalizeUrl,
  coreParseLive,
  corePurifyM3u8,
  coreResolveRelativeUrl,
  coreUnwrapSubscription,
  sanitizeLooseJsonFallback,
} from '../../src/wasm/coreBridge';

describe('Isomorphic Proxy Security & Hosts Override', () => {
  it('blocks private IPv4, loopback, link-local, and internal hostnames against SSRF', () => {
    expect(isBlockedSsrfHost('localhost')).toBe(true);
    expect(isBlockedSsrfHost('127.0.0.1')).toBe(true);
    expect(isBlockedSsrfHost('10.0.0.8')).toBe(true);
    expect(isBlockedSsrfHost('172.20.1.4')).toBe(true);
    expect(isBlockedSsrfHost('192.168.1.254')).toBe(true);
    expect(isBlockedSsrfHost('169.254.169.254')).toBe(true);
    expect(isBlockedSsrfHost('::1')).toBe(true);
    expect(isBlockedSsrfHost('bfzyapi.com')).toBe(false);
  });

  it('applies TVBox hosts domain mappings on HTTP while preserving HTTPS TLS SNI', () => {
    const httpRes = applyHostsOverride(
      'http://bfzyapi.com/api.php/provide/vod',
      'fiizvfck.top=cmcc.vvvv.ee,bfzyapi.com=cmcc.vvvv.ee'
    );
    expect(httpRes.connectUrl).toContain('cmcc.vvvv.ee/api.php/provide/vod');
    expect(httpRes.originalHostHeader).toBe('bfzyapi.com');

    // HTTPS must NOT rewrite hostname to preferred IP/CDN host (breaks TLS SNI -> HTTP 403 on Cloudflare)
    const httpsRes = applyHostsOverride(
      'https://sub.ottiptv.cc/huyayqk.m3u',
      'sub.ottiptv.cc=cmcc.vvvv.ee'
    );
    expect(httpsRes.connectUrl).toBe('https://sub.ottiptv.cc/huyayqk.m3u');
    expect(httpsRes.originalHostHeader).toBeNull();
  });

  it('refuses hosts override pointing to an internal SSRF address', () => {
    const res = applyHostsOverride(
      'http://bfzyapi.com/api.php/provide/vod',
      'bfzyapi.com=127.0.0.1'
    );
    expect(res.connectUrl).toBe('http://bfzyapi.com/api.php/provide/vod');
    expect(res.originalHostHeader).toBeNull();
  });
});

describe('TVBox Subscription Unwrapping & URL Normalization', () => {
  it('normalizes Chinese IDN URL to Punycode', async () => {
    const norm = await coreNormalizeUrl('http://www.饭太硬.cc/tv');
    expect(norm).toContain('xn--sss604efuw.cc/tv');
  });

  it('resolves relative ./jar paths while preserving ;md5 checksum suffixes', async () => {
    const resolvedJar = await coreResolveRelativeUrl(
      'http://www.饭太硬.cc/tv',
      './jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb'
    );
    expect(resolvedJar).toContain('xn--sss604efuw.cc/jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb');
  });

  it('strips comments and trailing commas from non-strict TVBox JSON', () => {
    const loose = `
      // 头部注释
      {
        "spider": "./jar/fan.txt", /* inline block comment */
        "sites": [
          { "key": "douban", "name": "豆瓣", "type": 3, "api": "csp_DouDouGuard", },
        ],
      }
    `;
    const clean = sanitizeLooseJsonFallback(loose);
    const parsed = JSON.parse(clean) as { sites: Array<{ key: string }> };
    expect(parsed.sites).toHaveLength(1);
    expect(parsed.sites[0].key).toBe('douban');
  });

  it('unwraps PNG image binary + ** + Base64 steganography payload', async () => {
    const innerConfig = `
      // stego config
      {
        "sites": [
          { "key": "bfzy", "name": "暴风资源", "type": 1, "api": "https://bfzyapi.com/api.php/provide/vod", }
        ],
        "lives": [
          { "name": "测试直播", "type": 0, "url": "./live.txt" }
        ],
      }
    `;
    const b64 = Buffer.from(innerConfig, 'utf-8').toString('base64');
    const fakePngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x11]);
    const sep = Buffer.from('**', 'utf-8');
    const combined = new Uint8Array(Buffer.concat([fakePngHeader, sep, Buffer.from(b64, 'utf-8')]));

    const outcome = await coreUnwrapSubscription(combined);
    expect(outcome.kind).toBe('single');
    expect(outcome.layers).toContain('image_stego_base64');
    const parsed = JSON.parse(outcome.clean_json) as { sites: Array<{ key: string }> };
    expect(parsed.sites[0].key).toBe('bfzy');
  });

  it('parses both M3U and #genre# TXT live channel playlists', async () => {
    const txtSample = [
      '央视频道,#genre#',
      'CCTV-1综合,/live/cctv1_a.m3u8$主线#/live/cctv1_b.m3u8$备线',
      '卫视频道,#genre#',
      '湖南卫视,/live/hunan.m3u8',
    ].join('\n');
    const groups = await coreParseLive(txtSample, 'okhttp/3.15');
    expect(groups).toHaveLength(2);
    expect(groups[0].name).toBe('央视频道');
    expect(groups[0].channels[0].lines).toHaveLength(2);
    expect(groups[0].channels[0].lines[0].label).toBe('主线');

    const m3uSample = [
      '#EXTM3U',
      '#EXTINF:-1 group-title="纪录频道",CCTV-9纪录',
      '/live/cctv9.m3u8',
    ].join('\n');
    const m3uGroups = await coreParseLive(m3uSample);
    expect(m3uGroups).toHaveLength(1);
    expect(m3uGroups[0].name).toBe('纪录频道');
    expect(m3uGroups[0].channels[0].name).toBe('CCTV-9纪录');
  });

  it('rewrites relative HLS segment URLs against manifest base URL', async () => {
    const rawM3u8 = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:5.0,',
      'seg_001.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const res = await corePurifyM3u8(rawM3u8, 'https://bfzyapi.com/api.php/provide/vod');
    expect(res.manifest).toContain('/api.php/provide/seg_001.ts');
    expect(res.is_live).toBe(false);
  });
});

describe('Matroska / EBML VINT Parser (4K MKV Demuxer Core)', () => {
  it('decodes 1-byte and 4-byte EBML variable-size integers accurately', () => {
    const buf1 = new Uint8Array([0xa3]);
    expect(readEbmlVint(buf1, 0, true)).toEqual({ value: 0xa3, length: 1 });
    expect(readEbmlVint(buf1, 0, false)).toEqual({ value: 0x23, length: 1 });

    const segId = new Uint8Array([0x18, 0x53, 0x80, 0x67]);
    expect(readEbmlVint(segId, 0, true)).toEqual({ value: 0x18538067, length: 4 });
  });
});
