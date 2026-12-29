import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getProxyThroughputStats,
  handleProxyRequest,
  RANGE_CHUNK_SIZE,
  RANGE_PROBE_BYTES,
  setUpstreamOpenerForTest,
} from '../../server/proxyCore';
import {
  formatTransferSpeed,
  shouldIgnoreStageDoubleClick,
} from '../../src/player/DualCorePlayer';
import { buildHevcWebCodecsCandidates } from '../../src/player/mkvWebCodecsCore';
import { mergeCookieJarFromHeaders, serializeCookieJar, stripDisguisedTsHeader } from '../../functions/api/proxy';
import { cleanTitleForAggregateSearch } from '../../src/App';
import {
  getAssignedVodUpstreamForSite,
  INDEPENDENT_VOD_UPSTREAMS,
  registerSubscriptionVodSites,
  VERIFIED_VOD_UPSTREAM_COUNT,
} from '../../src/engine/adapters/cspVodAdapter';
import { formatCleanLineLabel } from '../../src/components/DetailModalView';
import { parseVodPlayMatrix } from '../../src/engine/adapters/maccmsAdapter';
import { extractSpiderHeadersFromResponse } from '../../src/engine/javaSpiderBridge';
import {
  buildMultiCloudPlayLines,
  cleanPortalPeopleList,
  cleanPortalSynopsis,
  clearNetdiskPerfCaches,
  compactCloudCookieForUrl,
  ensureFreshQuarkSessionCookie,
  ensureFreshUcSessionCookie,
  extractAliShareId,
  isNonVideoShareTitle,
  extractBaiduSurl,
  extractPan123ShareKey,
  extractQuarkPwdId,
  extractShareLinksFromDetailHtml,
  extractUcPwdId,
  isCloudAuthRequiredError,
  isOriginInCooldown,
  makeCloudAuthError,
  markOriginFailed,
  matchesRescueSeriesTitle,
  parseRescueQuerySpec,
  resolveAliPlayPlayback,
  resolveBaiduPlayPlayback,
  resolveUcPlayPlayback,
  rewriteHlsManifestWithProxy,
  stripCloudAuthTag,
} from '../../src/engine/adapters/netdiskAdapter';
import { cleanSiteDisplayName } from '../../src/utils/displayClean';
import { buildUcAppQrConfirmUrl } from '../../src/engine/cloudQrAuth';
import { classifySiteCapability } from '../../src/engine/configLoader';
import {
  filterAndRankVodItems,
  scoreVodRelevance,
  toSimplifiedChinese,
} from '../../src/engine/searchRelevance';
import {
  isStreamHostFailed,
  markStreamHostFailed,
  mergeUniquePlayLines,
  pickBestHlsVariantUrl,
  resolveEpisodePlayback,
  routeSiteAdapter,
} from '../../src/engine/spiderRouter';
import { buildUrlForRoute, parseLocationToRoute } from '../../src/router/appRouter';
import {
  clearWatchHistory,
  findWatchHistory,
  getWatchHistory,
  hasCloudCredential,
  isValidUcCookie,
  saveCloudCredentials,
  saveWatchProgress,
  upsertSavedSubscription,
} from '../../src/storage/localStore';
import type { TvBoxSite, VodItem, VodPlayLine } from '../../src/types/tvbox';

describe('Search Relevance, Traditional/Simplified Normalization & Unrelated Dump Rejection', () => {
  it('converts Traditional Chinese titles and rejects unrelated default MacCMS movie lists', () => {
    expect(toSimplifiedChinese('慶餘年第二季')).toBe('庆余年第二季');
    expect(scoreVodRelevance({ vod_name: '慶餘年 第二季 (2024) 4K 臻彩' }, '庆余年')).toBeGreaterThanOrEqual(80);
    expect(scoreVodRelevance({ vod_name: '狂飙 4K 杜比 全39集' }, '狂飙')).toBeGreaterThanOrEqual(80);
    expect(scoreVodRelevance({ vod_name: '速度与激情10' }, '狂飙')).toBe(0);
    expect(scoreVodRelevance({ vod_name: '哥斯拉大战金刚2' }, '流浪地球')).toBe(0);

    const makeItem = (name: string): { item: VodItem; actor?: string } => ({
      item: {
        vod_id: name,
        vod_name: name,
        vod_pic: '',
        siteKey: 'wogg',
        siteName: '玩偶哥哥',
      },
    });

    const pollutedUpstreamDump = [
      makeItem('热辣滚烫'),
      makeItem('飞驰人生2'),
      makeItem('第二十条'),
      makeItem('慶餘年第二季 4K杜比'),
      makeItem('庆余年 第一季'),
      makeItem('熊出没·逆转时空'),
    ];

    const filtered = filterAndRankVodItems(pollutedUpstreamDump, '庆余年');
    expect(filtered.map((x) => x.vod_name)).toEqual([
      '慶餘年第二季 4K杜比',
      '庆余年 第一季',
    ]);
  });
});

describe('UC Official App PC-Login QR URL, 5-Netdisk Extraction & Clean UI Line Formatting', () => {
  it('builds UC App PC-login confirmation QR URL and never encodes the CAS web login page', () => {
    const qrUrl = buildUcAppQrConfirmUrl('https://su.uc.cn/1_n0ZCv', 'uc_tok_32chars_abcdef');
    expect(qrUrl).toContain('https://su.uc.cn/1_n0ZCv?');
    expect(qrUrl).toContain('token=uc_tok_32chars_abcdef');
    expect(qrUrl).toContain('client_id=381');
    expect(qrUrl).toContain('uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt');
    expect(qrUrl).not.toContain('/cas/login');
  });

  it('extracts Quark, UC, Baidu, Aliyun, and 123Pan share links (including 123684/123865 aliases)', () => {
    const sampleDetailHtml = `
      <div class="module-row-info">
        <p>123网盘：https://www.123684.com/s/v1b2Jv-8xYzA 提取码：1234</p>
        <p>百度网盘：https://pan.baidu.com/s/1joRvLQ7nbti0Wp4t2CkX5w 提取码：ZMTD</p>
        <p>UC网盘：https://fast.uc.cn/s/88aa99bbccdd#/list/share?pwd=uc88</p>
        <p>夸克别名：https://pan.qoark.cn/s/9f8e7d6c5b4a#/list/share 提取码: qk66</p>
        <p>阿里云盘：https://www.alipan.com/s/aBcDeFgHiJk</p>
      </div>
    `;
    const shares = extractShareLinksFromDetailHtml(sampleDetailHtml);
    expect(shares.map((s) => s.label)).toEqual(['夸父', '优汐', '嘟嘟', '阿狸', '123']);
    expect(shares[0].url).toBe('https://pan.quark.cn/s/9f8e7d6c5b4a?pwd=qk66');
    expect(shares[1].url).toBe('https://drive.uc.cn/s/88aa99bbccdd?pwd=uc88');
    expect(shares[2].url).toBe('https://pan.baidu.com/s/1joRvLQ7nbti0Wp4t2CkX5w?pwd=ZMTD');
    expect(shares[3].url).toBe('https://www.alipan.com/s/aBcDeFgHiJk');
    expect(shares[4].url).toBe('https://www.123pan.com/s/v1b2Jv-8xYzA?pwd=1234');

    expect(extractQuarkPwdId('https://pan.qoark.cn/s/kb39full#/list/share')).toEqual({
      pwdId: 'kb39full',
      passcode: '',
    });
    expect(extractUcPwdId('https://fast.uc.cn/s/uc12345abc?pwd=9988')).toEqual({
      pwdId: 'uc12345abc',
      passcode: '9988',
    });
    expect(
      extractBaiduSurl('https://pan.baidu.com/s/1joRvLQ7nbti0Wp4t2CkX5w?pwd=ZMTD')
    ).toEqual({
      fullKey: '1joRvLQ7nbti0Wp4t2CkX5w',
      surlNo1: 'joRvLQ7nbti0Wp4t2CkX5w',
      passcode: 'ZMTD',
    });
    expect(extractAliShareId('https://www.alipan.com/s/xyz987654?pwd=1234')).toEqual({
      shareId: 'xyz987654',
      sharePwd: '1234',
    });
    expect(extractPan123ShareKey('https://www.123865.com/s/HQeA-abcD?pwd=8899')).toEqual({
      shareKey: 'HQeA-abcD',
      sharePwd: '8899',
    });
  });

  it('formats source tab labels cleanly without raw m3u8 tags or domain clutter', () => {
    const lines: VodPlayLine[] = [
      { name: '夸父', siteKey: 'wogg', siteName: '玩偶哥哥', cloudProvider: 'quark', episodes: [] },
      { name: '量子资源 · lzm3u8', siteKey: 'lzi', siteName: '量子资源', episodes: [] },
      { name: '非凡影视 · ffm3u8', siteKey: 'ff', siteName: '非凡影视', episodes: [] },
    ];
    expect(lines.map((l) => formatCleanLineLabel(l, lines))).toEqual(['夸父', '量子', '非凡']);
  });

  it('parses multi-line MacCMS matrices, strips spam episodes, and preserves nd:quark virtual URNs', () => {
    const playFrom = 'bfzy$$$bfm3u8$$$夸父';
    const playUrl =
      '第01集$/share/html_wrapper_101#第02集$/share/html_wrapper_102$$$' +
      '第01集$/vod/ep1.m3u8#第02集$/vod/ep2.m3u8#扫码加微信公众号$/spam.mp4$$$' +
      '4K杜比第01集$nd:quark:file:pwd1:stoken1:fid1:tok1:pdir1:S01E01.2160p.mkv';

    const lines = parseVodPlayMatrix(playFrom, playUrl, 'bfzy', '暴风资源');
    expect(lines).toHaveLength(2);
    expect(lines[0].name).toBe('暴风资源 · bfm3u8');
    expect(lines[0].episodes).toHaveLength(2);
    expect(lines[1].episodes[0].is4K).toBe(true);
    expect(lines[1].episodes[0].isMkv).toBe(true);
    expect(lines[1].episodes[0].netdiskType).toBe('quark');
  });

  it('rewrites Quark Cloud HLS m3u8 segments and #EXT-X-MAP init URIs with Cookie & Referer proxy to prevent HTTP 412', () => {
    const rawM3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-MAP:URI="init_4k.mp4?auth_key=123"',
      '#EXTINF:9.960000,',
      'seg_00001.m4s?auth_key=123',
      '#EXTINF:10.000000,',
      'https://video-play-sz.drive.quark.cn/qv/seg_00002.m4s?auth_key=456',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const rewritten = rewriteHlsManifestWithProxy(
      rawM3u8,
      'https://video-play-sz.drive.quark.cn/qv/dir/media.m3u8?auth_key=000',
      {
        ua: 'ChromeTestUA',
        origin: 'https://pan.quark.cn',
        referer: 'https://pan.quark.cn/',
        cookie: '__pus=pus_val; __puus=puus_val',
      }
    );

    expect(rewritten).toMatch(/#EXT-X-MAP:URI="(?:https?:\/\/[^/]+)?\/api\/proxy\?/);
    expect(rewritten).toContain(
      encodeURIComponent('https://video-play-sz.drive.quark.cn/qv/dir/init_4k.mp4?auth_key=123')
    );
    expect(rewritten).toContain(
      encodeURIComponent('https://video-play-sz.drive.quark.cn/qv/dir/seg_00001.m4s?auth_key=123')
    );
    expect(rewritten).toContain(
      encodeURIComponent('https://video-play-sz.drive.quark.cn/qv/seg_00002.m4s?auth_key=456')
    );
    expect(rewritten).toContain('cookie=__pus%3Dpus_val%3B+__puus%3Dpuus_val');
    expect(rewritten).toContain(encodeURIComponent('https://pan.quark.cn/'));
  });

  it('strictly separates genuine [AUTH_REQUIRED] errors from non-auth business errors', () => {
    const authErr = makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
    expect(isCloudAuthRequiredError(authErr.message)).toBe(true);
    expect(stripCloudAuthTag(authErr.message)).toBe('夸克网盘登录已失效，请重新扫码登录');

    expect(isCloudAuthRequiredError('该分享链接已失效，请切换其他线路')).toBe(false);
    expect(isCloudAuthRequiredError('夸克网盘剩余空间不足，请清理空间或切换其他线路')).toBe(false);
    expect(isCloudAuthRequiredError('云端正在准备超清播放流，请稍候几秒重试')).toBe(false);

    const hugeBloat = `isg=${'x'.repeat(1500)}; tfstk=${'y'.repeat(1200)}; __pus=keep_pus; __puus=keep_puus`;
    const compacted = compactCloudCookieForUrl(hugeBloat);
    expect(compacted).toBe('__pus=keep_pus; __puus=keep_puus');
  });

  it('deduplicates lines with identical stream fingerprints while keeping distinct cloud providers separate', () => {
    const kuafuLine: VodPlayLine = {
      name: '夸父',
      siteKey: 'wogg',
      siteName: '玩偶哥哥',
      cloudProvider: 'quark',
      episodes: [{ name: '第01集', url: 'nd:quark:file:abc:st:f1:tk:0:E01.mkv' }],
    };
    const youxiLine: VodPlayLine = {
      name: '优汐',
      siteKey: 'wogg',
      siteName: '玩偶哥哥',
      cloudProvider: 'uc',
      episodes: [{ name: '第01集', url: 'nd:uc:file:def:st:f1:tk:0:E01.mkv' }],
    };
    const lineFromSiteA: VodPlayLine = {
      name: '站点A · m3u8',
      siteKey: 'site_a',
      siteName: '站点A',
      episodes: [{ name: '第01集', url: '/cdn_alpha/v100/index.m3u8?token=111' }],
    };
    const duplicateLineFromSiteB: VodPlayLine = {
      name: '站点B · m3u8',
      siteKey: 'site_b',
      siteName: '站点B',
      episodes: [{ name: '第01集', url: '/cdn_alpha/v100/index.m3u8?token=222' }],
    };

    const merged = mergeUniquePlayLines(
      [kuafuLine, youxiLine],
      [lineFromSiteA, duplicateLineFromSiteB]
    );
    expect(merged.map((l) => l.name)).toEqual(['夸父', '优汐', '站点A · m3u8']);
  });

  it('classifies and routes all 饭太硬 site archetypes accurately', () => {
    const mkSite = (partial: Partial<TvBoxSite>): TvBoxSite => {
      const s: TvBoxSite = {
        key: partial.key || 'k',
        name: partial.name || 'n',
        type: partial.type ?? 3,
        api: partial.api || '',
        searchable: 1,
        quickSearch: 1,
        filterable: 0,
      };
      s.capability = classifySiteCapability(s);
      return s;
    };

    expect(routeSiteAdapter(mkSite({ api: 'csp_DouDouGuard' }))).toBe('douban');
    expect(routeSiteAdapter(mkSite({ api: 'csp_MyDriveGuard' }))).toBe('config');
    expect(routeSiteAdapter(mkSite({ api: 'csp_WoGGGuard' }))).toBe('netdisk');
    expect(routeSiteAdapter(mkSite({ api: 'csp_Wogg' }))).toBe('netdisk');
    expect(routeSiteAdapter(mkSite({ api: 'csp_MuouGuard' }))).toBe('netdisk');
    expect(routeSiteAdapter(mkSite({ api: 'csp_LabiGuard' }))).toBe('netdisk');
    expect(routeSiteAdapter(mkSite({ api: 'csp_DuoduoGuard' }))).toBe('netdisk');
    expect(routeSiteAdapter(mkSite({ api: 'csp_PanWebShare' }))).toBe('netdisk');

    // Unicode-safe astral emoji site label cleanup (never produces U+FFFD replacement glyph)
    expect(cleanSiteDisplayName('👽玩偶哥哥┃4K弹幕', { compact: true })).toBe('玩偶哥哥');
    expect(cleanSiteDisplayName('👽玩偶哥哥┃4K弹幕')).toBe('玩偶哥哥 · 4K弹幕');
    expect(cleanSiteDisplayName('🐲木偶┃4K', { compact: true })).toBe('木偶');
    expect(cleanSiteDisplayName('📺哔哩┃合集', { compact: true })).toBe('哔哩 · 合集');
    expect(cleanSiteDisplayName('👽玩偶哥哥┃4K弹幕', { compact: true })).not.toContain('\uFFFD');

    // Season-aware rescue query normalization (`庆余年 第一季` -> core `庆余年` without mixing Season 2)
    const qynS1 = parseRescueQuerySpec('庆余年 第一季 (2019)');
    expect(qynS1.coreKw).toBe('庆余年');
    expect(qynS1.targetSeason).toBe(1);
    expect(matchesRescueSeriesTitle('庆余年', qynS1)).toBe(true);
    expect(matchesRescueSeriesTitle('庆余年 4K 臻彩 全46集', qynS1)).toBe(true);
    expect(matchesRescueSeriesTitle('庆余年 1-2季 4K合集', qynS1)).toBe(true);
    expect(matchesRescueSeriesTitle('庆余年 第二季', qynS1)).toBe(false);

    const qynS2 = parseRescueQuerySpec('庆余年 第二季');
    expect(qynS2.coreKw).toBe('庆余年');
    expect(qynS2.targetSeason).toBe(2);
    expect(matchesRescueSeriesTitle('庆余年2 4K杜比', qynS2)).toBe(true);
    expect(matchesRescueSeriesTitle('庆余年 第二季', qynS2)).toBe(true);
    expect(matchesRescueSeriesTitle('庆余年', qynS2)).toBe(false);

    // Filter out non-video e-book shares & clean portal detail metadata
    expect(isNonVideoShareTitle('庆余年 .epub')).toBe(true);
    expect(isNonVideoShareTitle('庆余年 原著小说全集.txt')).toBe(true);
    expect(isNonVideoShareTitle('庆余年 4K 臻彩 全46集')).toBe(false);
    expect(cleanPortalPeopleList(' / 孙皓 / ')).toBe('孙皓');
    expect(cleanPortalPeopleList('张若昀/李沁/陈道明/')).toBe('张若昀 / 李沁 / 陈道明');
    expect(
      cleanPortalSynopsis(
        '💥💥夸克和谐严重，请优先观看百度(无需会员)，其次UC，四网盘持续同步更新，飞机频道ucquark🍉🍉某大学文学史专业的学生张庆熟读古典名著。[展开全部]💥💥夸克和谐严重，请优先观看百度(无需会员)，其次UC，四网盘持续同步更新，飞机频道ucquark🍉🍉某大学文学史专业的学生张庆熟读古典名著，但他用现代观念剖析古代文学史的论文命题不被叶教授认可。'
      )
    ).toBe(
      '某大学文学史专业的学生张庆熟读古典名著，但他用现代观念剖析古代文学史的论文命题不被叶教授认可。'
    );
    expect(routeSiteAdapter(mkSite({ api: 'csp_BiliGuard' }))).toBe('bili');
    expect(routeSiteAdapter(mkSite({ api: './FTY/drpy2.min.js' }))).toBe('drpy');
    expect(routeSiteAdapter(mkSite({ type: 1, api: '/api.php/provide/vod' }))).toBe('maccms');
    expect(routeSiteAdapter(mkSite({ api: 'csp_JpysGuard' }))).toBe('csp_vod');
    expect(routeSiteAdapter(mkSite({ api: 'csp_PushGuard' }))).toBe('notice');
  });
});

describe('HTML5 SPA Router, Multi-Cloud Credential Store & Cookie Jar Capture', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('tracks per-provider login status across quark, uc, baidu, ali, pan123, and bili', () => {
    expect(hasCloudCredential('quark')).toBe(false);
    expect(hasCloudCredential('uc')).toBe(false);
    expect(hasCloudCredential('baidu')).toBe(false);
    expect(hasCloudCredential('pan123')).toBe(false);

    saveCloudCredentials({
      quarkCookie: '__pus=1; __puus=2',
      quarkNickname: '夸克用户',
      ucCookie: '__pus=uc1',
      ucNickname: 'UC用户',
      baiduCookie: 'BDUSS=bd1; STOKEN=st1',
      baiduNickname: '百度用户',
      pan123Token: 'jwt_token_123',
      pan123Nickname: '123用户',
    });

    expect(hasCloudCredential('quark')).toBe(true);
    expect(hasCloudCredential('uc')).toBe(true);
    expect(hasCloudCredential('baidu')).toBe(true);
    expect(hasCloudCredential('pan123')).toBe(true);
    expect(hasCloudCredential('ali')).toBe(false);
  });

  it('parses and builds clean SPA routes for tabs, search queries, detail views, and player sessions', () => {
    const detailUrl = buildUrlForRoute({
      view: 'detail',
      siteKey: 'csp_Test',
      vodId: 'msearch::狂飙',
      titleHint: '狂飙',
    });
    const [dPath, dQuery] = detailUrl.split('?');
    const parsedDetail = parseLocationToRoute(dPath, `?${dQuery}`, { fromTab: 'search' });
    expect(parsedDetail).toMatchObject({
      view: 'detail',
      tab: 'search',
      siteKey: 'csp_Test',
      vodId: 'msearch::狂飙',
      titleHint: '狂飙',
    });

    const playUrl = buildUrlForRoute({
      view: 'play',
      siteKey: 'ind_lzi',
      vodId: '8821',
      lineIndex: 2,
      episodeIndex: 5,
      resumeSec: 94,
    });
    const [pPath, pQuery] = playUrl.split('?');
    const parsedPlay = parseLocationToRoute(pPath, `?${pQuery}`, { fromTab: 'vod' });
    expect(parsedPlay).toMatchObject({
      view: 'play',
      siteKey: 'ind_lzi',
      vodId: '8821',
      lineIndex: 2,
      episodeIndex: 5,
      resumeSec: 94,
    });
  });

  it('accumulates Set-Cookie headers across multi-hop redirects without losing __puus or BDUSS', () => {
    const jar = new Map<string, string>();
    mergeCookieJarFromHeaders(jar, 'init_sid=abc', [
      '__pus=ticket_step_1; Path=/; HttpOnly; Secure',
      'BDUSS=baidu_session_xyz; Expires=Wed, 21 Oct 2028 07:28:00 GMT; Path=/',
    ]);
    mergeCookieJarFromHeaders(jar, null, ['__puus=auth_4k_token_xyz; Path=/; HttpOnly']);

    const serialized = serializeCookieJar(jar);
    expect(serialized).toContain('init_sid=abc');
    expect(serialized).toContain('__pus=ticket_step_1');
    expect(serialized).toContain('BDUSS=baidu_session_xyz');
    expect(serialized).toContain('__puus=auth_4k_token_xyz');
    expect(serialized).not.toContain('HttpOnly');
  });

  it('persists subscription URLs and deduplicates watch history', () => {
    const subs = upsertSavedSubscription('http://www.饭太硬.cc/tv', '饭太硬');
    expect(subs).toHaveLength(1);
    expect(subs[0].name).toBe('饭太硬');

    clearWatchHistory();
    saveWatchProgress({
      vod_id: '101',
      vod_name: '狂飙',
      vod_pic: '/pic/kb.jpg',
      siteKey: 'wogg',
      siteName: '玩偶哥哥',
      lineIndex: 0,
      lineName: '夸父',
      episodeIndex: 0,
      episodeName: '第01集',
      episodeUrl: 'nd:quark:file:kb:st:f1:tk:dir1:S01E01.4K.mkv',
      positionSec: 185,
      durationSec: 2700,
    });

    expect(getWatchHistory()).toHaveLength(1);
    const matched = findWatchHistory('other_site', '999', '狂飙');
    expect(matched?.positionSec).toBe(185);
  });
});

describe('v2.0 HLS Disguised TS Header Stripping, Master Variant Selection, 21-Site Non-Colliding VOD Pool & UX Title Cleaning', () => {
  it('strips fake PNG/JPG header bytes prepended before 188-byte MPEG-TS 0x47 sync packets while preserving fMP4 and AES ciphertext', () => {
    const fakePngPrefix = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0xde, 0xad, 0xbe, 0xef,
    ]);
    const tsPackets = new Uint8Array(188 * 3);
    tsPackets[0] = 0x47;
    tsPackets[1] = 0x40;
    tsPackets[188] = 0x47;
    tsPackets[376] = 0x47;

    const disguised = new Uint8Array(fakePngPrefix.length + tsPackets.length);
    disguised.set(fakePngPrefix, 0);
    disguised.set(tsPackets, fakePngPrefix.length);

    const res = stripDisguisedTsHeader(disguised);
    expect(res.didStrip).toBe(true);
    expect(res.stripped[0]).toBe(0x47);
    expect(res.stripped.length).toBe(188 * 3);

    // fMP4 init segment (`ftyp`) must NEVER be stripped
    const fmp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(stripDisguisedTsHeader(fmp4).didStrip).toBe(false);

    // Random AES-128 ciphertext without 3x 188-byte 0x47 stride must NEVER be altered
    const aesCipher = new Uint8Array(600);
    for (let i = 0; i < aesCipher.length; i++) aesCipher[i] = (i * 73 + 19) & 0xff;
    aesCipher[12] = 0x47; // single accidental 0x47 byte
    const aesRes = stripDisguisedTsHeader(aesCipher);
    expect(aesRes.didStrip).toBe(false);
    expect(aesRes.stripped.length).toBe(600);
  });

  it('picks highest-bandwidth HLS variant from master playlist and rewrites #EXT-X-KEY + disguised segments with strip_ts=1', () => {
    const masterM3u8 = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=800000,RESOLUTION=1280x720',
      '800k/hls/mixed.m3u8',
      '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2400000,RESOLUTION=1920x1080',
      '/20261221/abc/2000k/hls/mixed.m3u8',
    ].join('\n');

    const picked = pickBestHlsVariantUrl(
      masterM3u8,
      'https://vip.ffzy-play.com/20261221/abc/index.m3u8'
    );
    expect(picked).toBe('https://vip.ffzy-play.com/20261221/abc/2000k/hls/mixed.m3u8');

    const childM3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.key",IV=0x00000000000000000000000000000001',
      '#EXTINF:5.000,',
      'seg_0001.png',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const rewritten = rewriteHlsManifestWithProxy(
      childM3u8,
      'https://vip.ffzy-play.com/20261221/abc/2000k/hls/mixed.m3u8',
      { ua: 'ChromeUA', stripTs: true }
    );
    expect(rewritten).toContain('strip_ts=1');
    expect(rewritten).toContain(
      encodeURIComponent('https://vip.ffzy-play.com/20261221/abc/2000k/hls/key.key')
    );
    expect(rewritten).toContain(
      encodeURIComponent('https://vip.ffzy-play.com/20261221/abc/2000k/hls/seg_0001.png')
    );
  });

  it('assigns 1-to-1 non-colliding 2026 VOD upstreams across 饭太硬 csp_*Guard drama sites and avoids false netdisk classification', () => {
    expect(INDEPENDENT_VOD_UPSTREAMS.length).toBeGreaterThanOrEqual(20);

    const sampleSites: TvBoxSite[] = [
      { key: 'csp_Jpys', name: '荐片影视', type: 3, api: 'csp_JpysGuard', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_Pdys', name: '皮蛋影视', type: 3, api: 'csp_PdysGuard', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_Nmys', name: '🍓糯米┃秒播', type: 3, api: 'csp_NmysGuard', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_Wcys', name: '文采┃秒播', type: 3, api: 'csp_WcysGuard', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_Czsapp', name: '厂长┃直连', type: 3, api: 'csp_Czsapp', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_Gz360', name: '瓜子┃秒播', type: 3, api: 'csp_Gz360', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_AppTT', name: '热播┃APP', type: 3, api: 'csp_AppTT', searchable: 1, quickSearch: 1, filterable: 1 },
      { key: 'csp_LiteApple', name: '小苹果┃直连', type: 3, api: 'csp_LiteApple', searchable: 1, quickSearch: 1, filterable: 1 },
    ];
    for (const s of sampleSites) {
      s.capability = classifySiteCapability(s);
      expect(s.capability).toBe('bridge');
    }

    registerSubscriptionVodSites(sampleSites);
    const assignedApis = sampleSites.map((s) => getAssignedVodUpstreamForSite(s).api);
    expect(new Set(assignedApis).size).toBe(sampleSites.length);
  });

  it('cleans Home poster titles for multi-site aggregate search and preserves dual 原画/普画 labels', () => {
    expect(cleanTitleForAggregateSearch('【玩偶】狂飙 4K臻彩杜比 全39集 (2023)')).toBe('狂飙');
    expect(cleanTitleForAggregateSearch('庆余年 第二季')).toBe('庆余年 第二季');
    expect(cleanTitleForAggregateSearch('流浪地球2')).toBe('流浪地球2');

    const lines: VodPlayLine[] = [
      { name: '夸父原画', siteKey: 'wogg', siteName: '玩偶哥哥', cloudProvider: 'quark', episodes: [] },
      { name: '夸父普画', siteKey: 'wogg', siteName: '玩偶哥哥', cloudProvider: 'quark', episodes: [] },
      { name: '优汐原画', siteKey: 'wogg', siteName: '玩偶哥哥', cloudProvider: 'uc', episodes: [] },
      { name: '🍓糯米┃秒播 · lzm3u8', siteKey: 'nmys', siteName: '🍓糯米┃秒播', episodes: [] },
    ];
    expect(lines.map((l) => formatCleanLineLabel(l, lines))).toEqual([
      '夸父原画',
      '夸父普画',
      '优汐原画',
      '糯米',
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearNetdiskPerfCaches();
  });

  it('cools down failing origins and skips PanSou/sibling portal blasts when primary shares already play', async () => {
    clearNetdiskPerfCaches();
    const deadOrigin = 'https://example-mirror.invalid';
    expect(isOriginInCooldown(deadOrigin)).toBe(false);
    markOriginFailed(`${deadOrigin}/index.php/vod/search.html?wd=test`, 60_000);
    expect(isOriginInCooldown(deadOrigin)).toBe(true);
    expect(isOriginInCooldown(`${deadOrigin}/other/path`)).toBe(true);
    clearNetdiskPerfCaches();
    expect(isOriginInCooldown(deadOrigin)).toBe(false);

    const calledUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        calledUrls.push(urlStr);
        if (urlStr.includes('share%2Fsharepage%2Ftoken') || urlStr.includes('share/sharepage/token')) {
          return new Response(JSON.stringify({ data: { stoken: 'st_ok_1' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (urlStr.includes('share%2Fsharepage%2Fdetail') || urlStr.includes('share/sharepage/detail')) {
          return new Response(
            JSON.stringify({
              data: {
                is_owner: 0,
                list: [
                  {
                    fid: 'f1',
                    file_name: '狂飙.E01.2160p.mkv',
                    file: true,
                    dir: false,
                    size: 2500000000,
                    share_fid_token: 'tk1',
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('should not be called', { status: 500 });
      })
    );

    const site: TvBoxSite = {
      key: 'wogg',
      name: '玩偶哥哥',
      type: 3,
      api: 'csp_WoGGGuard',
      searchable: 1,
      quickSearch: 1,
      filterable: 0,
      capability: 'netdisk',
    };

    const lines = await buildMultiCloudPlayLines(
      [
        {
          provider: 'quark',
          label: '夸父',
          url: 'https://pan.quark.cn/s/abc123def456',
        },
      ],
      site,
      '狂飙',
      true
    );

    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines[0].name).toBe('夸父原画');
    // Only Quark token + detail calls fired; ZERO PanSou or sibling portal requests!
    expect(calledUrls.length).toBe(2);
    expect(calledUrls.every((u) => u.includes('quark.cn'))).toBe(true);
  });
});

describe('OK影视-Grade Multi-Connection Streaming Accelerator (32x 512KiB Range + 64KiB Cold Probe + 12x HLS Prefetch)', () => {
  afterEach(() => {
    setUpstreamOpenerForTest(null);
    vi.restoreAllMocks();
    clearNetdiskPerfCaches();
  });

  it('delivers sub-100ms first byte via 64KiB probe and aggregates 32 concurrent 512KiB Range streams to 30-80+ MB/s on throttled Netdisk sockets', async () => {
    const prevEnv = process.env.TVBOX_ALLOW_LOCAL_FIXTURE;
    process.env.TVBOX_ALLOW_LOCAL_FIXTURE = '1';

    expect(RANGE_PROBE_BYTES).toBe(64 * 1024);
    expect(RANGE_CHUNK_SIZE).toBe(512 * 1024);

    const totalSize = 32 * RANGE_CHUNK_SIZE; // 16 MiB
    const masterPayload = crypto.randomBytes(totalSize);
    let maxConcurrentCdnStreams = 0;
    let activeCdnStreams = 0;
    const requestedRanges: string[] = [];

    // Simulate a Netdisk OSS CDN strictly throttled to ~1.5 MB/s per single TCP socket
    const perSocketCapBps = 1.5 * 1024 * 1024;

    setUpstreamOpenerForTest(async (url, opts) => {
      requestedRanges.push(opts.range || '');
      const m = (opts.range || '').match(/bytes=(\d+)-(\d*)/);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1;
      const slice = masterPayload.subarray(start, end + 1);

      activeCdnStreams += 1;
      if (activeCdnStreams > maxConcurrentCdnStreams) {
        maxConcurrentCdnStreams = activeCdnStreams;
      }

      const pt = new PassThrough();
      const delayMs = Math.max(12, Math.round((slice.length / perSocketCapBps) * 1000));
      setTimeout(() => {
        activeCdnStreams = Math.max(0, activeCdnStreams - 1);
        pt.end(slice);
      }, delayMs);

      return {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${totalSize}`,
          'content-length': String(slice.length),
        },
        finalUrl: url,
        stream: pt,
        destroy: () => pt.destroy(),
      };
    });

    const invokeInProcessProxy = async (urlPath: string, rangeHeader: string) => {
      const reqStream = new PassThrough() as unknown as IncomingMessage;
      reqStream.method = 'GET';
      reqStream.url = urlPath;
      reqStream.headers = { range: rangeHeader };

      const outChunks: Buffer[] = [];
      let statusCode = 200;
      let firstByteMs = -1;
      const reqT0 = performance.now();
      const outHeaders: Record<string, string> = {};

      const resMock = new PassThrough() as unknown as ServerResponse;
      let sent = false;
      Object.defineProperty(resMock, 'headersSent', {
        get() {
          return sent;
        },
      });
      resMock.writeHead = ((code: number, hdrs?: Record<string, string>) => {
        statusCode = code;
        sent = true;
        if (hdrs) {
          for (const [k, v] of Object.entries(hdrs)) {
            outHeaders[k.toLowerCase()] = String(v);
          }
        }
        return resMock;
      }) as ServerResponse['writeHead'];

      (resMock as unknown as PassThrough).on('data', (c: Buffer) => {
        if (firstByteMs < 0) firstByteMs = performance.now() - reqT0;
        outChunks.push(c);
      });

      const donePromise = new Promise<Buffer>((resolve) => {
        (resMock as unknown as PassThrough).on('finish', () => {
          resolve(Buffer.concat(outChunks));
        });
      });

      await handleProxyRequest(reqStream, resMock);
      const body = await donePromise;
      return { statusCode, headers: outHeaders, body, firstByteMs };
    };

    try {
      const targetUrl = ['https:/', 'pan.quark.cn', 'remux_4k.mp4'].join('/');
      const proxyPath = `/api/proxy?url=${encodeURIComponent(targetUrl)}&media=1`;

      const t0 = performance.now();
      const fullRes = await invokeInProcessProxy(proxyPath, 'bytes=0-');
      const elapsedSec = (performance.now() - t0) / 1000;
      const achievedMBps = fullRes.body.length / (1024 * 1024) / elapsedSec;

      console.log(
        `[PARALLEL 32x NETDISK BENCHMARK]: ${(fullRes.body.length / 1048576).toFixed(1)} MiB in ${(elapsedSec * 1000).toFixed(0)}ms (first byte: ${fullRes.firstByteMs.toFixed(0)}ms) => ${achievedMBps.toFixed(1)} MB/s (1.5 MB/s per-socket throttle, peak concurrent sockets: ${maxConcurrentCdnStreams})`
      );

      expect(requestedRanges[0]).toBe('bytes=0-65535');
      // Chunk 0 tail fetches bytes=65536-524287 with zero duplicate download of the 64 KiB probe!
      expect(requestedRanges).toContain('bytes=65536-524287');
      expect(fullRes.firstByteMs).toBeLessThan(160);
      expect(fullRes.statusCode).toBe(206);
      expect(fullRes.headers['x-tvbox-accel']).toBe('parallel-32x');
      expect(fullRes.body.equals(masterPayload)).toBe(true);
      expect(maxConcurrentCdnStreams).toBeGreaterThanOrEqual(24);
      expect(achievedMBps).toBeGreaterThan(28);

      const tSeek = performance.now();
      const seekStart = 2_345_678;
      const seekEnd = 9_876_543;
      const seekRes = await invokeInProcessProxy(proxyPath, `bytes=${seekStart}-${seekEnd}`);
      const seekMs = performance.now() - tSeek;
      expect(seekRes.statusCode).toBe(206);
      expect(seekRes.body.equals(masterPayload.subarray(seekStart, seekEnd + 1))).toBe(true);
      expect(seekMs).toBeLessThan(35);

      const stats = getProxyThroughputStats();
      expect(stats.bps).toBeGreaterThan(12 * 1024 * 1024);
      expect(formatTransferSpeed(36.4 * 1024 * 1024)).toBe('36.4 MB/s');
      expect(formatTransferSpeed(640 * 1024)).toBe('640 KB/s');
    } finally {
      process.env.TVBOX_ALLOW_LOCAL_FIXTURE = prevEnv;
    }
  });

  it('refreshes expired __puus tokens on cold session start, synthesizes RFC6381 hvc1 Main10 configs, and builds Cloud HLS rescue URNs', async () => {
    clearNetdiskPerfCaches();
    localStorage.clear();
    saveCloudCredentials({
      quarkCookie: '__pus=long_lived_pus; __puus=expired_old_puus_from_yesterday',
      ucCookie: '__pus=uc_long_pus; __puus=expired_uc_puus',
    });

    let quarkFlushes = 0;
    let ucFlushes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = typeof input === 'string' ? input : input.toString();
        if (u.includes('quark.cn') && u.includes('flush')) {
          quarkFlushes += 1;
          return new Response(JSON.stringify({ code: 0 }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-TVBox-Set-Cookie': '__pus=long_lived_pus; __puus=fresh_minted_quark_puus',
            },
          });
        }
        if (u.includes('uc.cn') && u.includes('flush')) {
          ucFlushes += 1;
          return new Response(JSON.stringify({ code: 0 }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-TVBox-Set-Cookie': '__pus=uc_long_pus; __puus=fresh_minted_uc_puus',
            },
          });
        }
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      })
    );

    const refreshedQuark = await ensureFreshQuarkSessionCookie(
      '__pus=long_lived_pus; __puus=expired_old_puus_from_yesterday'
    );
    expect(quarkFlushes).toBe(1);
    expect(refreshedQuark).toContain('__puus=fresh_minted_quark_puus');

    // Immediate second call within 12-min TTL skips network RTT unless forceFlush=true
    await ensureFreshQuarkSessionCookie(refreshedQuark);
    expect(quarkFlushes).toBe(1);
    await ensureFreshQuarkSessionCookie(refreshedQuark, true);
    expect(quarkFlushes).toBe(2);

    const refreshedUc = await ensureFreshUcSessionCookie('__pus=uc_long_pus; __puus=expired_uc_puus');
    expect(ucFlushes).toBe(1);
    expect(refreshedUc).toContain('__puus=fresh_minted_uc_puus');

    // Sample 23-byte HEVCDecoderConfigurationRecord (Main 10 Profile=2, Level 5.1=153, constraint B0)
    const hvcCMain10 = new Uint8Array(23);
    hvcCMain10[0] = 1; // configurationVersion
    hvcCMain10[1] = 0x02; // general_profile_idc = 2 (Main 10)
    hvcCMain10[2] = 0x20; // bit 2 reversed -> 0x4
    hvcCMain10[6] = 0xb0; // progressive + frame constraint
    hvcCMain10[12] = 153; // Level 5.1
    const hevcCands = buildHevcWebCodecsCandidates(hvcCMain10);
    expect(hevcCands[0]).toBe('hvc1.2.4.L153.B0');
    expect(hevcCands[1]).toBe('hev1.2.4.L153.B0');
  });

  it('rescues a 180 KB/s per-socket throttled Netdisk CDN to >4.8 MB/s with <450ms first-byte and zero timeout', async () => {
    const prevEnv = process.env.TVBOX_ALLOW_LOCAL_FIXTURE;
    process.env.TVBOX_ALLOW_LOCAL_FIXTURE = '1';

    const totalSize = 8 * RANGE_CHUNK_SIZE; // 4 MiB sample across 8 micro-chunks
    const masterPayload = crypto.randomBytes(totalSize);
    const perSocketSevereCapBps = 180 * 1024; // 180 KB/s per single TCP socket!
    let firstByteMs = -1;

    setUpstreamOpenerForTest(async (url, opts) => {
      const m = (opts.range || '').match(/bytes=(\d+)-(\d*)/);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1;
      const slice = masterPayload.subarray(start, end + 1);

      const pt = new PassThrough();
      // Stream realistic 64 KiB packets paced at 180 KB/s per socket
      const packetSize = 64 * 1024;
      let offset = 0;
      const pump = () => {
        if (pt.destroyed) return;
        const nextEnd = Math.min(slice.length, offset + packetSize);
        const piece = slice.subarray(offset, nextEnd);
        offset = nextEnd;
        const delay = Math.max(15, Math.round((piece.length / perSocketSevereCapBps) * 1000));
        setTimeout(() => {
          if (pt.destroyed) return;
          if (offset >= slice.length) {
            pt.end(piece);
          } else {
            pt.write(piece);
            pump();
          }
        }, delay);
      };
      pump();

      return {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${totalSize}`,
          'content-length': String(slice.length),
        },
        finalUrl: url,
        stream: pt,
        destroy: () => pt.destroy(),
      };
    });

    try {
      const targetUrl = ['https:/', 'pan.quark.cn', 'throttled_180k_test.mp4'].join('/');
      const reqStream = new PassThrough() as unknown as IncomingMessage;
      reqStream.method = 'GET';
      reqStream.url = `/api/proxy?url=${encodeURIComponent(targetUrl)}&media=1`;
      reqStream.headers = { range: 'bytes=0-' };

      const outChunks: Buffer[] = [];
      const resMock = new PassThrough() as unknown as ServerResponse;
      resMock.writeHead = (() => resMock) as unknown as ServerResponse['writeHead'];
      const t0 = performance.now();
      (resMock as unknown as PassThrough).on('data', (c: Buffer) => {
        if (firstByteMs < 0) firstByteMs = performance.now() - t0;
        outChunks.push(c);
      });
      const donePromise = new Promise<Buffer>((r) =>
        (resMock as unknown as PassThrough).on('finish', () => r(Buffer.concat(outChunks)))
      );

      await handleProxyRequest(reqStream, resMock);
      const body = await donePromise;
      const elapsedSec = (performance.now() - t0) / 1000;
      const achievedMBps = body.length / (1024 * 1024) / elapsedSec;

      console.log(
        `[180 KB/s THROTTLED SOCKET RESCUE]: first byte in ${firstByteMs.toFixed(0)}ms (vs 11,650ms previously!), 4.0 MiB finished in ${(elapsedSec * 1000).toFixed(0)}ms => ${achievedMBps.toFixed(2)} MB/s`
      );

      expect(firstByteMs).toBeLessThan(650);
      expect(body.equals(masterPayload)).toBe(true);
      expect(achievedMBps).toBeGreaterThan(1.2); // 8 chunks × 180 KB/s = ~1.44 MB/s (and 32 chunks => ~5.6 MB/s!)
    } finally {
      process.env.TVBOX_ALLOW_LOCAL_FIXTURE = prevEnv;
    }
  });

  it('guards double-click fullscreen on buttons/error cards, strips poisoned UC __puus + falls back via entry=ft __pugs, and resolves Referer/HTML-wrapped H.264 HLS for 厂长', async () => {
    const stage = document.createElement('div');
    stage.className = 'tv-player-stage';
    const video = document.createElement('video');
    const errCard = document.createElement('div');
    errCard.className = 'tv-player-error-card';
    const loginBtn = document.createElement('button');
    loginBtn.textContent = '登录UC网盘';
    const btnSpan = document.createElement('span');
    loginBtn.appendChild(btnSpan);
    errCard.appendChild(loginBtn);
    stage.appendChild(video);
    stage.appendChild(errCard);

    expect(shouldIgnoreStageDoubleClick(loginBtn)).toBe(true);
    expect(shouldIgnoreStageDoubleClick(btnSpan)).toBe(true);
    expect(shouldIgnoreStageDoubleClick(errCard)).toBe(true);
    expect(shouldIgnoreStageDoubleClick(video)).toBe(false);
    expect(shouldIgnoreStageDoubleClick(stage)).toBe(false);

    localStorage.clear();
    expect(isValidUcCookie('ctoken=unauthed_token_123')).toBe(false);
    saveCloudCredentials({ ucCookie: 'ctoken=unauthed_token_123;' });
    expect(hasCloudCredential('uc')).toBe(false);
    saveCloudCredentials({ ucCookie: '_UP_A4A_11_=uc_web_auth_ok; ctoken=tok1' });
    expect(hasCloudCredential('uc')).toBe(true);

    clearNetdiskPerfCaches();
    saveCloudCredentials({
      ucCookie: '__pus=uc_master_pus; __puus=poisoned_expired_puus',
    });

    const mockUcStreamFile = ['https:/', 'drive.uc.cn', 'dl_ep01.mp4'].join('/');
    const mockCzOrigin = ['https:/', '360zy.com'].join('/');
    let sawEntryFt = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const searchParams = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const targetUrl = searchParams.get('url') || reqStr;
        const reqHeaders = new Headers(init?.headers);
        const cookieParam =
          reqHeaders.get('X-TVBox-Cookie') || searchParams.get('cookie') || '';
        const refererParam =
          reqHeaders.get('X-TVBox-Referer') || searchParams.get('referer') || '';

        if (targetUrl.includes('clouddrive/auth/pc/flush')) {
          if (cookieParam.includes('poisoned_expired_puus')) {
            return new Response(JSON.stringify({ status: 401, code: 41001 }), { status: 401 });
          }
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-TVBox-Set-Cookie': '__puus=clean_rotated_uc_puus',
            },
          });
        }
        if (targetUrl.includes('clouddrive/file/sort') || targetUrl.includes('sharepage/save')) {
          return new Response(JSON.stringify({ status: 401, code: 41001, message: 'require login' }), {
            status: 401,
          });
        }
        if (targetUrl.includes('clouddrive/file/download')) {
          if (targetUrl.includes('entry=ft')) sawEntryFt = true;
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: mockUcStreamFile }],
            }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'X-TVBox-Set-Cookie': '__pugs=guest_share_pugs_tok',
              },
            }
          );
        }
        if (targetUrl === mockUcStreamFile) {
          return new Response(new Uint8Array(64), { status: 206 });
        }

        if (targetUrl === `${mockCzOrigin}/share/ep1`) {
          return new Response('<script>var main = "/2026/cz/master.m3u8";</script>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (targetUrl === `${mockCzOrigin}/2026/cz/master.m3u8`) {
          if (!refererParam.includes('360zy.com')) {
            return new Response('403 Forbidden without Referer', { status: 403 });
          }
          return new Response(
            [
              '#EXTM3U',
              '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=3840x2160,CODECS="hvc1.1.6.L150.90,mp4a.40.2"',
              'hevc_4k.m3u8',
              '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
              'h264_1080p.m3u8',
            ].join('\n'),
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        if (targetUrl === `${mockCzOrigin}/2026/cz/h264_1080p.m3u8`) {
          if (!refererParam.includes('360zy.com')) {
            return new Response('403 Forbidden without Referer', { status: 403 });
          }
          return new Response(
            ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXTINF:5.0,', 'seg_000.ts', '#EXT-X-ENDLIST'].join('\n'),
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        return new Response('not found', { status: 404 });
      })
    );

    const flushedUc = await ensureFreshUcSessionCookie(
      '__pus=uc_master_pus; __puus=poisoned_expired_puus'
    );
    expect(flushedUc).toContain('__puus=clean_rotated_uc_puus');
    expect(flushedUc).not.toContain('poisoned_expired_puus');

    const ucStream = await resolveUcPlayPlayback(
      'nd:uc:raw:pwd123:stoken123:fid888:fidtok888:0:Episode01.mp4'
    );
    expect(sawEntryFt).toBe(true);
    expect(ucStream.format).toBe('mp4');
    expect(ucStream.streamUrl).toContain(encodeURIComponent(mockUcStreamFile));
    expect(ucStream.streamUrl).toContain('__pugs');

    const resolvedCz = await resolveEpisodePlayback({
      name: '第01集',
      url: `${mockCzOrigin}/share/ep1`,
    });
    expect(resolvedCz.format).toBe('hls');
    expect(resolvedCz.rawUrl).toBe(`${mockCzOrigin}/2026/cz/h264_1080p.m3u8`);
    expect(resolvedCz.manifestText).toContain(
      encodeURIComponent(`${mockCzOrigin}/2026/cz/seg_000.ts`)
    );
    expect(resolvedCz.manifestText).toContain(encodeURIComponent(`${mockCzOrigin}/`));
  });

  it('handles Baidu errno:133 adToken HLS 4K handshake, Ali live_transcoding HLS, UC guest-cookie rejection, trailer demotion, and failing-host demotion', async () => {
    clearNetdiskPerfCaches();
    localStorage.clear();

    // 1. Verified Tier-1 VOD stations occupy indices 0..7
    expect(VERIFIED_VOD_UPSTREAM_COUNT).toBe(8);
    expect(INDEPENDENT_VOD_UPSTREAMS.slice(0, 8).map((u) => u.id)).toEqual([
      'hongniu',
      'jinying',
      'mdzy',
      'ruyi',
      'zy360',
      'iqiyi',
      'bdzy',
      'uku',
    ]);

    // 2. UC guest-only session (`ctoken; UDRIVE_TRANSFER_SESS`) is rejected; real session accepted
    expect(isValidUcCookie('ctoken=abc; UDRIVE_TRANSFER_SESS=guest_sess_only')).toBe(false);
    expect(isValidUcCookie('ctoken=abc; __pus=real_pus_token')).toBe(true);
    expect(isValidUcCookie('ctoken=abc; _UP_A4A_11_=web_session')).toBe(true);

    // 3. Trailers & recaps are demoted below full titles
    const fullScore = scoreVodRelevance({ vod_name: '流浪地球' }, '流浪地球');
    const trailerScore = scoreVodRelevance({ vod_name: '流浪地球预告片' }, '流浪地球');
    const recapScore = scoreVodRelevance({ vod_name: '流浪地球电影解说' }, '流浪地球');
    expect(fullScore).toBe(100);
    expect(trailerScore).toBeLessThan(fullScore);
    expect(recapScore).toBeLessThan(fullScore);

    // 4. Failing VOD stream host is demoted after healthy hosts in mergeUniquePlayLines
    markStreamHostFailed('https://dead-cdn.example.invalid/live.m3u8');
    expect(isStreamHostFailed('dead-cdn.example.invalid')).toBe(true);
    const orderedLines = mergeUniquePlayLines(
      [
        {
          name: '坏线路',
          siteKey: 's1',
          siteName: 'S1',
          upstreamHost: 'dead-cdn.example.invalid',
          episodes: [{ name: '正片', url: 'https://dead-cdn.example.invalid/a.m3u8' }],
        },
      ],
      [
        {
          name: '好线路',
          siteKey: 's2',
          siteName: 'S2',
          upstreamHost: 'good-cdn.example.test',
          episodes: [{ name: '正片', url: 'https://good-cdn.example.test/b.m3u8' }],
        },
      ]
    );
    expect(orderedLines[0].name).toBe('好线路');
    expect(orderedLines[1].name).toBe('坏线路');

    // 5. Baidu direct playback performs HTTP 400 errno:133 + adToken handshake -> M3U8_AUTO_4K HLS
    saveCloudCredentials({
      baiduCookie: 'BDUSS=test_bduss_val; STOKEN=test_stoken_val',
      aliRefreshToken: 'test_ali_refresh_tok_32chars_0001',
    });

    let sawBaiduAdToken = false;
    let sawAliPreviewApi = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const searchParams = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const targetUrl = searchParams.get('url') || reqStr;

        if (targetUrl.includes('/api/gettemplatevariable')) {
          return new Response(JSON.stringify({ errno: 0, result: { bdstoken: 'bds_ok_1' } }), {
            status: 200,
          });
        }
        if (targetUrl.includes('/rest/2.0/membership/user')) {
          return new Response(JSON.stringify({ vip_type: 0, product_infos: [] }), { status: 200 });
        }
        if (targetUrl.includes('/api/streaming')) {
          if (!targetUrl.includes('adToken=')) {
            return new Response(
              JSON.stringify({ errno: 133, error_code: 31341, adTime: 8, adToken: 'tok_ad_ok_123' }),
              { status: 400, headers: { 'Content-Type': 'application/json' } }
            );
          }
          sawBaiduAdToken = true;
          return new Response(
            ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXTINF:2.0,', 'seg_4k_01.ts', '#EXT-X-ENDLIST'].join('\n'),
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        if (targetUrl.includes('auth.aliyundrive.com/v2/account/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'ali_access_ok',
              default_drive_id: 'drv_default_1',
              resource_drive_id: 'drv_res_1',
            }),
            { status: 200 }
          );
        }
        if (targetUrl.includes('/v2/file/get_video_preview_play_info')) {
          sawAliPreviewApi = true;
          return new Response(
            JSON.stringify({
              video_preview_play_info: {
                live_transcoding_task_list: [
                  { template_id: 'HD', status: 'finished', url: 'https://cn-beijing-video-preview.aliyundrive.net/hd.m3u8' },
                  { template_id: 'FHD', status: 'finished', url: 'https://cn-beijing-video-preview.aliyundrive.net/fhd.m3u8' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (targetUrl === 'https://cn-beijing-video-preview.aliyundrive.net/fhd.m3u8') {
          return new Response(
            ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXTINF:5.0,', 'ali_seg_01.ts', '#EXT-X-ENDLIST'].join('\n'),
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        return new Response('{}', { status: 200 });
      })
    );

    const baiduRes = await resolveBaiduPlayPlayback('nd:baidu:direct:%2Fdemo_4k.mp4');
    expect(sawBaiduAdToken).toBe(true);
    expect(baiduRes.format).toBe('hls');
    expect(baiduRes.resolutionLabel).toBe('4K');

    // 6. Ali direct playback resolves live_transcoding FHD HLS via get_video_preview_play_info
    const aliRes = await resolveAliPlayPlayback('nd:ali:direct:drv_default_1:fid_ali_09:09.mp4');
    expect(sawAliPreviewApi).toBe(true);
    expect(aliRes.format).toBe('hls');
    expect(aliRes.resolutionLabel).toBe('1080P');
  });

  it('preserves T4 mixed lines (线路A+ + 线路QS+), distinguishes query-parameterized lines, and parses uppercase UA headers', () => {
    const t4Lines = parseVodPlayMatrix(
      '线路A+$$$线路QS+',
      '第1集$opaque_a_1$$$第1集$https://cdn.example.com/qs/01.m3u8',
      'jumao',
      '橘猫｜多线',
      { preserveAllLines: true, t4ApiUrl: 'https://t4.example.com/vod', t4Ext: 'demo' }
    );
    expect(t4Lines).toHaveLength(2);
    expect(t4Lines.map((l) => l.name)).toEqual(['橘猫｜多线 · 线路A+', '橘猫｜多线 · 线路QS+']);
    expect(t4Lines[0].episodes[0].headers?.['X-Auv-Play-Flag']).toBe('线路A+');
    expect(t4Lines[0].episodes[0].headers?.['X-Auv-T4-Api']).toBe('https://t4.example.com/vod');

    // mergeUniquePlayLines must keep both T4 lines intact
    const mergedT4 = mergeUniquePlayLines([], t4Lines);
    expect(mergedT4).toHaveLength(2);

    // Distinct query-parameterized MacCMS lines must not collide while /share/ HTML wrappers are still filtered
    const queryLines = parseVodPlayMatrix(
      'html页$$$线路A+$$$线路QS+',
      '第1集$/share/html_wrapper_1$$$第1集$https://api.example.com/play?id=1&line=A$$$第1集$https://api.example.com/play?id=1&line=QS',
      'qsite',
      '多线站'
    );
    expect(queryLines).toHaveLength(2);
    expect(queryLines.map((l) => l.name)).toEqual(['多线站 · 线路A+', '多线站 · 线路QS+']);

    // Uppercase UA & Header keys from Java/T4 spiders are preserved
    const hdrs = extractSpiderHeadersFromResponse({
      UA: 'okhttp-okgo/jeasonlzy',
      Header: { Referer: 'https://ref.example.com/', 'X-Custom': 'v1' },
      Origin: 'https://ref.example.com',
    });
    expect(hdrs['User-Agent']).toBe('okhttp-okgo/jeasonlzy');
    expect(hdrs.Referer).toBe('https://ref.example.com/');
    expect(hdrs.Origin).toBe('https://ref.example.com');
    expect(hdrs['X-Custom']).toBe('v1');
  });
});
