import { describe, expect, it } from 'vitest';
import { POSTER_FALLBACK_LABELS, resolvePosterFallbackKind } from '../../src/utils/posterFallback';

describe('resolvePosterFallbackKind', () => {
  it('detects specific netdisk brands from site, remarks, vodId, or play lines', () => {
    expect(
      resolvePosterFallbackKind({
        siteKey: 'wogg',
        siteName: '玩偶哥哥',
        vodRemarks: '夸克原画 4K',
        vodName: '洛基',
      })
    ).toBe('quark');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'ucpan',
        siteName: 'UC网盘分享',
        vodName: '沙丘2',
      })
    ).toBe('uc');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'bd',
        siteName: '百度网盘资源',
        vodName: '庆余年',
      })
    ).toBe('baidu');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'ali_paper',
        siteName: '小纸条',
        vodName: '漫长的季节',
      })
    ).toBe('ali');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'pan123_site',
        siteName: '123云盘合集',
        vodName: '流浪地球',
      })
    ).toBe('pan123');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'share',
        vodId: 'ndshare::xunlei:https://pan.xunlei.com/s/abc',
        vodName: '测试电影',
      })
    ).toBe('xunlei');
  });

  it('detects multi-pan / generic netdisk sites cleanly without false positives on regular VOD sites', () => {
    expect(
      resolvePosterFallbackKind({
        siteKey: 'juju',
        siteName: '💡聚剧┃四盘',
        vodName: '黑神话',
      })
    ).toBe('generic-netdisk');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'custom_pan',
        siteName: '资源站',
        siteCapability: 'netdisk',
        vodName: '某部剧',
      })
    ).toBe('generic-netdisk');

    expect(
      resolvePosterFallbackKind({
        siteKey: 'changzhang',
        siteName: '📔厂长┃不卡',
        vodName: '庆余年 第二季',
        vodRemarks: '更新至24集',
      })
    ).toBe('auv-app');

    expect(POSTER_FALLBACK_LABELS['quark']).toBe('夸克网盘');
    expect(POSTER_FALLBACK_LABELS['auv-app']).toBe('地道影视');
  });
});
