import { describe, expect, it } from 'vitest';
import {
  cleanSuggestKeyword,
  mergeSearchSuggestions,
  parseDoubanSuggestJson,
  parseIqiyiSuggestJson,
} from '../../src/engine/searchSuggest';

describe('searchSuggest', () => {
  it('cleans SEO spam suffixes while preserving real titles and season labels', () => {
    expect(cleanSuggestKeyword('庆余年第二季')).toBe('庆余年第二季');
    expect(cleanSuggestKeyword('庆余年第3季免费全集')).toBe('庆余年第3季');
    expect(cleanSuggestKeyword('<em>哈利波特</em>免费观看')).toBe('哈利波特');
  });

  it('parses iQiyi mobile suggest JSON, drops untagged SEO spam, and ranks tagged entries first', () => {
    const items = parseIqiyiSuggestJson({
      code: 'A00000',
      data: [
        { name: '庆余年第3季免费全集' },
        { name: '庆余年第二季', presentation_element: { tags: [{ name: '电视剧' }] } },
        { name: '庆余年', presentation_element: { tags: [{ name: '电视剧' }] } },
        { name: '庆余年三季' },
      ],
    });
    expect(items.map((x) => x.keyword)).toEqual(['庆余年第二季', '庆余年', '庆余年三季']);
    expect(items[0].tag).toBe('电视剧');
  });

  it('parses Douban suggestion cards keeping only movies and TV shows', () => {
    const items = parseDoubanSuggestJson({
      cards: [
        { target_type: 'book', target: { title: '哈利波特原著小说', year: '1997' } },
        { target_type: 'movie', target: { title: '哈利·波特与魔法石', year: '2001' } },
        { target_type: 'tv', target: { title: '哈利·波特剧版', year: '2026' } },
      ],
    });
    expect(items).toEqual([
      { keyword: '哈利·波特与魔法石', tag: '电影 · 2001', source: 'douban' },
      { keyword: '哈利·波特剧版', tag: '剧集 · 2026', source: 'douban' },
    ]);
  });

  it('merges matching history, iQiyi, and Douban suggestions with punctuation-insensitive deduplication', () => {
    const merged = mergeSearchSuggestions(
      '哈利',
      ['哈利波特与火焰杯', '狂飙'],
      [
        { keyword: '哈利波特', tag: '电影', source: 'iqiyi' },
        { keyword: '哈利·波特与魔法石', tag: '电影', source: 'iqiyi' },
      ],
      [
        { keyword: '哈利波特与魔法石', tag: '电影 · 2001', source: 'douban' },
        { keyword: '哈利·波特与阿兹卡班的囚徒', tag: '电影 · 2004', source: 'douban' },
      ],
      8
    );
    expect(merged.map((x) => x.keyword)).toEqual([
      '哈利波特与火焰杯',
      '哈利波特',
      '哈利·波特与魔法石',
      '哈利·波特与阿兹卡班的囚徒',
    ]);
    expect(merged[0].tag).toBe('历史');
  });
});
