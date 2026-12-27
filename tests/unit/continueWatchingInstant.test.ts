import { describe, expect, it } from 'vitest';
import {
  matchRelayEpisodeIndex,
  matchRelayLineIndex,
} from '../../src/engine/spiderRouter';
import type { VodEpisode, VodPlayLine } from '../../src/types/tvbox';

describe('Continue Watching instant line & episode matching', () => {
  const sampleLines: VodPlayLine[] = [
    {
      name: '普通线路',
      siteKey: 'site1',
      siteName: '站点1',
      episodes: [
        { name: '第01集', url: 'https://cdn.example.com/1.m3u8' },
        { name: '第02集', url: 'https://cdn.example.com/2.m3u8' },
      ],
    },
    {
      name: '夸父原画',
      siteKey: 'site1',
      siteName: '站点1',
      cloudProvider: 'quark',
      episodes: [
        { name: 'S02E01', url: 'nd:quark:raw:p1:s1:f1:t1:0:ep1.mkv' },
        { name: 'S02E02', url: 'nd:quark:raw:p1:s1:f2:t2:0:ep2.mkv' },
      ],
    },
    {
      name: '空线路',
      siteKey: 'site1',
      siteName: '站点1',
      episodes: [],
    },
  ];

  it('matches exact saved lineName ahead of fallback lineIndex', () => {
    expect(matchRelayLineIndex(sampleLines, 0, '夸父原画')).toBe(1);
    expect(matchRelayLineIndex(sampleLines, 1, '不存在的线路')).toBe(1);
  });

  it('skips empty lines and falls back to first playable line', () => {
    expect(matchRelayLineIndex(sampleLines, 2, '空线路')).toBe(0);
    expect(matchRelayLineIndex(sampleLines, 99, '')).toBe(0);
  });

  it('matches episode by exact name, numeric index, or clamped fallback index', () => {
    const eps: VodEpisode[] = [
      { name: '第01集', url: 'u1' },
      { name: '第02集', url: 'u2' },
      { name: '第03集', url: 'u3' },
    ];
    expect(matchRelayEpisodeIndex(eps, 0, '第02集')).toBe(1);
    expect(matchRelayEpisodeIndex(eps, 0, 'EP3')).toBe(2);
    expect(matchRelayEpisodeIndex(eps, 99, '')).toBe(2);
  });
});
