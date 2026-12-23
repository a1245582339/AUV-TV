import { describe, expect, it } from 'vitest';
import {
  createChunkedDecodedStream,
  findHttpHeaderBoundary,
  isRawIpv4Host,
  parseRawHttpResponseHead,
} from '../../functions/api/proxy';
import {
  isPlayableWebLiveUrl,
  orderLiveSourcesForDefault,
  pickBestInitialGroupIndex,
  sanitizeLiveGroups,
} from '../../src/engine/liveEngine';
import type { LiveGroup, TvBoxLiveSource } from '../../src/types/tvbox';

describe('Cloudflare Raw-IPv4 HTTP/1.1 Socket Helpers', () => {
  it('detects raw IPv4 hosts vs domain hostnames', () => {
    expect(isRawIpv4Host('101.35.240.114')).toBe(true);
    expect(isRawIpv4Host('138.113.183.3')).toBe(true);
    expect(isRawIpv4Host('gslbmgsplive.miguvideo.com')).toBe(false);
    expect(isRawIpv4Host('sub.ottiptv.cc')).toBe(false);
  });

  it('parses HTTP/1.1 302 redirect response headers accurately', () => {
    const raw = new TextEncoder().encode(
      'HTTP/1.1 302 Found\r\nContent-Type: text/html\r\nLocation: http://gslbmgsplive.miguvideo.com/cctv1/index.m3u8\r\n\r\nbody'
    );
    const boundary = findHttpHeaderBoundary(raw);
    expect(boundary).toBeGreaterThan(0);
    const head = parseRawHttpResponseHead(raw.subarray(0, boundary));
    expect(head.status).toBe(302);
    expect(head.headers.get('location')).toBe(
      'http://gslbmgsplive.miguvideo.com/cctv1/index.m3u8'
    );
  });

  it('decodes fragmented HTTP/1.1 chunked transfer-encoding streams cleanly', async () => {
    const chunks = [
      new TextEncoder().encode('7\r\n#EXTM'),
      new TextEncoder().encode('3U\r\n'),
      new TextEncoder().encode('a;ext=1\r\n#EXTINF:6,\r\n0\r\n\r\n'),
    ];
    let idx = 1;
    const source = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (idx < chunks.length) {
          ctrl.enqueue(chunks[idx++]);
        } else {
          ctrl.close();
        }
      },
    });
    const decoded = createChunkedDecodedStream(chunks[0], source.getReader());
    const text = await new Response(decoded).text();
    expect(text).toBe('#EXTM3U#EXTINF:6,');
  });
});

describe('Live TV Engine Sanitization & OK影视-Style Priority Ordering', () => {
  it('filters out junk groups, spam channels, test videos, multicast, and private LAN URLs', () => {
    expect(isPlayableWebLiveUrl('http://101.35.240.114:88/live.php?id=CCTV1')).toBe(true);
    expect(isPlayableWebLiveUrl('http://192.168.1.10:8080/live.ts')).toBe(false);
    expect(isPlayableWebLiveUrl('rtp://239.0.0.1:5000')).toBe(false);
    expect(
      isPlayableWebLiveUrl('https://cdn.jsdelivr.net/gh/feiyang666999/testvideo/time/time.mp4')
    ).toBe(false);

    const raw: LiveGroup[] = [
      {
        name: '列表更新时间',
        channels: [
          {
            id: 'ts',
            name: '2026-12-23 08:00:00',
            group: '列表更新时间',
            lines: [
              {
                label: '线路 1',
                url: 'https://cdn.jsdelivr.net/gh/feiyang666999/testvideo/time/time.mp4',
              },
            ],
          },
        ],
      },
      {
        name: '🇨🇳组播线路',
        channels: [
          {
            id: 'm1',
            name: 'CCTV1综合',
            group: '🇨🇳组播线路',
            lines: [{ label: '线路 1', url: 'http://example.com/1.m3u8' }],
          },
        ],
      },
      {
        name: '🇨🇳影音剧场',
        channels: [
          {
            id: 's1',
            name: '免费分享',
            group: '🇨🇳影音剧场',
            lines: [{ label: '线路 1', url: 'https://example.com/ad' }],
          },
        ],
      },
      {
        name: '央视IPV4',
        channels: [
          {
            id: 'c1',
            name: 'CCTV1',
            group: '央视IPV4',
            lines: [
              { label: '局域网', url: 'http://192.168.1.1/cctv1.m3u8' },
              { label: '公网', url: 'http://101.35.240.114:88/live.php?id=CCTV1' },
            ],
          },
        ],
      },
    ];

    const clean = sanitizeLiveGroups(raw);
    expect(clean.map((g) => g.name)).toEqual(['央视IPV4']);
    expect(clean[0].channels[0].lines).toHaveLength(1);
    expect(clean[0].channels[0].lines[0].url).toBe('http://101.35.240.114:88/live.php?id=CCTV1');
  });

  it('orders mainstream IPTV M3U source (Kimentanm) ahead of regional TXT and picks 央视 first', () => {
    const sources: TvBoxLiveSource[] = [
      {
        name: 'Supprise',
        type: 0,
        url: 'http://gh-proxy.org/raw.githubusercontent.com/Supprise0901/TVBox_live/main/live.txt',
      },
      {
        name: 'Kimentanm',
        type: 0,
        url: 'https://ghproxy.net/https://raw.githubusercontent.com/Kimentanm/aptv/master/m3u/iptv.m3u',
      },
      { name: '虎牙一起看', type: 0, url: 'https://sub.ottiptv.cc/huyayqk.m3u' },
    ];
    const ordered = orderLiveSourcesForDefault(sources);
    expect(ordered[0].name).toBe('Kimentanm');

    const groupIdx = pickBestInitialGroupIndex([
      { name: '河南地方', channels: [] },
      { name: '央视IPV4', channels: [] },
      { name: '卫视IPV4', channels: [] },
    ]);
    expect(groupIdx).toBe(1);
  });
});
