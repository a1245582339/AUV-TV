import { describe, expect, it } from 'vitest';
import {
  decodeSubtitleBytes,
  findActiveSubtitleText,
  parseSubtitleText,
} from '../../src/player/subtitleParser';
import { parseSpiderSubtitles } from '../../src/engine/javaSpiderBridge';
import {
  extractAliPreviewSubtitles,
  matchSubtitlesForVideo,
  rewriteHlsManifestWithProxy,
  type ShareSubtitleEntry,
} from '../../src/engine/adapters/netdiskAdapter';
import { pickBestHlsVariantUrl } from '../../src/engine/spiderRouter';
import { rewriteProxiedM3u8Manifest } from '../../functions/api/proxy';
import { formatMpvTrackLabel } from '../../src/player/nativeMpvBridge';

describe('subtitleParser', () => {
  it('parses SRT with multi-line bilingual cues and strips HTML tags', () => {
    const srt = [
      '1',
      '00:00:01,500 --> 00:00:04,200',
      '<i>你好，世界</i>',
      'Hello, World',
      '',
      '2',
      '00:00:05,000 --> 00:00:07,500',
      '第二行字幕 &amp; 测试',
    ].join('\n');

    const cues = parseSubtitleText(srt, 'srt');
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({
      startSec: 1.5,
      endSec: 4.2,
      text: '你好，世界\nHello, World',
    });
    expect(cues[1].text).toBe('第二行字幕 & 测试');

    expect(findActiveSubtitleText(cues, 1.0)).toBe('');
    expect(findActiveSubtitleText(cues, 2.0)).toBe('你好，世界\nHello, World');
    expect(findActiveSubtitleText(cues, 4.2)).toBe('');
    expect(findActiveSubtitleText(cues, 6.0)).toBe('第二行字幕 & 测试');
  });

  it('parses WebVTT including MM:SS.mmm timestamps and skips NOTE blocks', () => {
    const vtt = [
      'WEBVTT',
      '',
      'NOTE This is a comment',
      '',
      '01:02.250 --> 01:05.750 align:middle',
      '<c.yellow>欢迎收看</c>',
    ].join('\n');

    const cues = parseSubtitleText(vtt, 'vtt');
    expect(cues).toHaveLength(1);
    expect(cues[0].startSec).toBeCloseTo(62.25, 3);
    expect(cues[0].endSec).toBeCloseTo(65.75, 3);
    expect(cues[0].text).toBe('欢迎收看');
  });

  it('parses ASS/SSA with override tags, commas in dialogue, and ignores vector drawings', () => {
    const ass = [
      '[Script Info]',
      'Title: Sample',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:10.00,0:00:13.50,Default,,0,0,0,,{\\an8\\fs22}第一句，带逗号\\NSecond line',
      'Dialogue: 0,0:00:11.00,0:00:12.50,Top,,0,0,0,,同时出现的上方注释',
      'Dialogue: 0,0:00:14.00,0:00:16.00,Sign,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}',
    ].join('\n');

    const cues = parseSubtitleText(ass, 'ass');
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toBe('第一句，带逗号\nSecond line');
    // Overlapping bilingual/comment cues both display at t=11.5s
    expect(findActiveSubtitleText(cues, 11.5)).toBe(
      '第一句，带逗号\nSecond line\n同时出现的上方注释'
    );
    // Drawing command was ignored
    expect(findActiveSubtitleText(cues, 15.0)).toBe('');
  });

  it('decodes UTF-8 BOM, UTF-16LE BOM, and legacy GB18030 Chinese subtitle bytes', () => {
    // UTF-8 with BOM
    const utf8Bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('你好UTF8')]);
    expect(decodeSubtitleBytes(utf8Bytes)).toBe('你好UTF8');

    // UTF-16LE BOM for "Hi"
    const utf16Le = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]);
    expect(decodeSubtitleBytes(utf16Le)).toBe('Hi');

    // GB18030 / GBK bytes for "中文" (0xD6 0xD0 0xCE 0xC4)
    const gbkChinese = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
    expect(decodeSubtitleBytes(gbkChinese)).toBe('中文');
  });
});

describe('spider & netdisk external subtitle discovery', () => {
  it('parses Java spider subs array, stringified JSON, and subt with inline headers', () => {
    const subs = parseSpiderSubtitles(
      [
        {
          name: '简英双语',
          lang: 'zh-Hans',
          format: 'text/x-ssa',
          url: 'https://cdn.example.com/ep01.ass|Referer=https://site.example.com/',
        },
        'https://cdn.example.com/ep01.vtt',
      ],
      '繁中$https://cdn.example.com/ep01.cht.srt'
    );

    expect(subs).toHaveLength(3);
    expect(subs[0]).toMatchObject({
      url: 'https://cdn.example.com/ep01.ass',
      name: '简英双语',
      lang: 'zh-Hans',
      format: 'ssa',
      headers: { Referer: 'https://site.example.com/' },
    });
    expect(subs[1].format).toBe('vtt');
    expect(subs[2]).toMatchObject({
      url: 'https://cdn.example.com/ep01.cht.srt',
      name: '繁中',
      format: 'srt',
    });
  });

  it('matches sibling netdisk subtitle files by stem, episode token, or single-movie folder', () => {
    const entries: ShareSubtitleEntry[] = [
      { fileId: '1', fileName: 'Dune.2024.2160p.eng.srt' },
      { fileId: '2', fileName: 'Dune.2024.2160p.chs.ass' },
      { fileId: '3', fileName: 'Severance.S02E03.chs.srt' },
    ];

    const matchedMovie = matchSubtitlesForVideo(entries, 'Dune.2024.2160p.mkv', 3);
    expect(matchedMovie.map((e) => e.fileId)).toEqual(['2', '1']);

    const matchedEp = matchSubtitlesForVideo(entries, '人生切割术.S02E03.4K.mkv', 8);
    expect(matchedEp.map((e) => e.fileId)).toEqual(['3']);

    const singleFolder = matchSubtitlesForVideo(
      [{ fileId: '9', fileName: '中英特效.ass' }],
      'Interstellar.Remux.mkv',
      1
    );
    expect(singleFolder.map((e) => e.fileId)).toEqual(['9']);
  });

  it('extracts finished Aliyun live_transcoding_subtitle_task_list entries', () => {
    const subs = extractAliPreviewSubtitles([
      { language: 'chi', status: 'finished', url: 'https://ali-sub.example.com/zh.vtt' },
      { language: 'eng', status: 'running', url: 'https://ali-sub.example.com/en.vtt' },
    ]);
    expect(subs).toHaveLength(1);
    expect(subs[0].name).toBe('中文 (VTT)');
    expect(subs[0].lang).toBe('chi');
    expect(subs[0].format).toBe('vtt');
    expect(subs[0].url).toContain('ali-sub.example.com');
  });

  it('formats mpv external subtitle and friendly audio track labels cleanly', () => {
    expect(
      formatMpvTrackLabel(
        {
          id: 3,
          trackType: 'sub',
          title: '中英双语',
          lang: 'zh-Hans',
          codec: 'ass',
          selected: true,
          external: true,
        },
        '字幕'
      )
    ).toBe('外挂 · 中英双语 (ZH-HANS · ASS)');

    expect(
      formatMpvTrackLabel(
        {
          id: 2,
          trackType: 'audio',
          title: '',
          lang: 'eng',
          codec: 'eac3',
          selected: false,
          external: false,
        },
        '音轨'
      )
    ).toBe('ENG (EAC3)');
  });

  it('preserves HLS master playlists with alternate AUDIO/SUBTITLES renditions while selecting best plain bitrate variant', () => {
    const multiAudioMaster = [
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="国语配音",LANGUAGE="zh-CN",DEFAULT=YES,AUTOSELECT=YES,URI="audio_zh.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="audio_en.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,AUDIO="aud"',
      'video.m3u8',
    ].join('\n');

    expect(pickBestHlsVariantUrl(multiAudioMaster, 'https://cdn.example.com/hls/master.m3u8')).toBeNull();

    const plainMaster = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001f"',
      'low.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080,CODECS="avc1.640028"',
      'hd.m3u8',
    ].join('\n');

    expect(pickBestHlsVariantUrl(plainMaster, 'https://cdn.example.com/hls/master.m3u8')).toBe(
      'https://cdn.example.com/hls/hd.m3u8'
    );
  });

  it('rewrites multi-audio master playlists with rewrite_m3u8=1 and recursively rewrites child playlists', () => {
    const multiAudioMaster = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="国语",LANGUAGE="zh",URI="audio_zh.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2400000,AUDIO="aud"',
      'video.m3u8',
    ].join('\n');

    const rewrittenMaster = rewriteHlsManifestWithProxy(
      multiAudioMaster,
      'https://cdn.example.com/hls/master.m3u8',
      { stripTs: true, enablePrefetchPlan: true }
    );
    expect(rewrittenMaster).toContain('audio_zh.m3u8');
    expect(rewrittenMaster).toContain('rewrite_m3u8=1');
    expect(rewrittenMaster).not.toContain('strip_ts=1');
    expect(rewrittenMaster).not.toContain('hls_plan=');

    const childPlaylist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:4',
      '#EXTINF:4.0,',
      'seg_000.ts',
      '#EXTINF:4.0,',
      'sub_000.vtt',
    ].join('\n');
    const rewrittenChild = rewriteProxiedM3u8Manifest(
      childPlaylist,
      'https://cdn.example.com/hls/video.m3u8',
      'https://auvtv.bbroot.com'
    );
    expect(rewrittenChild).toContain(
      'https://auvtv.bbroot.com/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fseg_000.ts&media=1&strip_ts=1'
    );
    expect(rewrittenChild).toContain(
      'https://auvtv.bbroot.com/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fsub_000.vtt&media=1'
    );
    expect(rewrittenChild).not.toContain('sub_000.vtt&media=1&strip_ts=1');
  });
});
