import { toSimplifiedChinese } from '../engine/searchRelevance';
import type { VodEpisode, VodPlayLine } from '../types/tvbox';

const SEASON_KEEP_RE =
  /(?:第[一二三四五六七八九十百零\d]+[季部篇辑]|season\s*\d+|\bs\d{1,2}\b|前传|后传|续集|剧场版|特别篇)/i;

const BRACKET_BLOCK_RE = /[【\[（(]([^】\]）)]*)[】\]）)]/g;

const QUALITY_AND_STATUS_NOISE_RE =
  /(?:臻彩视界|臻彩|杜比视界|杜比全景声|杜比|蓝光原盘|蓝光|原盘|未删减版|未删减|导演剪辑版|加长版|完整版|超清|高清|标清|高码率|高码|60帧|60fps|remux|bluray|blu-ray|web-dl|webrip|hdtv|2160p|1080p|720p|4k|uhd|hdr10\+?|hdr|dovi|dolby|hevc|h\.?265|x265|h\.?264|x264|hd中字|bd中字|tc中字|中英双字|中文字幕|双语字幕|中字|国粤双语|国粤|中英双语|双语|国语配音|粤语配音|国语版|粤语版|国语|粤语|英语|日语|韩语|全\d+集|更新至第?\d+[集期话]|完结)/gi;

const STRIP_PUNCT_AND_SPACE_RE =
  /[\s《》【】\[\]（）()<>「」『』·.\-_:：|/,，。！!？?'"“”‘’~、+]+/g;

/**
 * Normalizes a film/series title across heterogeneous VOD sites and platforms.
 * - Converts Traditional -> Simplified Chinese, NFKC full-width -> half-width, lowercases
 * - Removes resolution tags ([4K], 1080P, HDR), release years ((2026)), language/sub tags (HD中字, 国语)
 * - Strictly preserves season / part identifiers (第二季, 2, S2, 剧场版)
 * - Idempotent: normalizeMediaTitle(normalizeMediaTitle(x)) === normalizeMediaTitle(x)
 */
export function normalizeMediaTitle(raw: string): string {
  const nfkc = String(raw || '').normalize('NFKC').trim();
  if (!nfkc) return '';

  let s = toSimplifiedChinese(nfkc).toLowerCase();

  // Strip bracketed annotations (e.g. [4K], (2026), 【HD中字】) UNLESS they carry season/part info
  s = s.replace(BRACKET_BLOCK_RE, (_full, inner: string) => {
    const trimmedInner = (inner || '').trim();
    if (!trimmedInner) return ' ';
    if (SEASON_KEEP_RE.test(trimmedInner)) {
      return ` ${trimmedInner} `;
    }
    if (/^(?:19|20)\d{2}$/.test(trimmedInner)) {
      return ' ';
    }
    const strippedNoise = trimmedInner
      .replace(QUALITY_AND_STATUS_NOISE_RE, '')
      .replace(STRIP_PUNCT_AND_SPACE_RE, '');
    // If bracket only contained quality/year/language noise, drop it
    if (!strippedNoise) return ' ';
    // Common leading/trailing site watermarks like [电影天堂], 【极速云】
    if (/资源|影视|电影|影院|云播|专线|采集|更新|连载|首播|独播|官方/.test(trimmedInner)) {
      return ' ';
    }
    return ` ${trimmedInner} `;
  });

  // Strip quality, language, and episode update status noise tokens first (so trailing year after e.g. "2023 REMUX" becomes trailing)
  s = s.replace(QUALITY_AND_STATUS_NOISE_RE, ' ');

  // Remove trailing standalone 4-digit release year when preceded by whitespace/punctuation (e.g. "流浪地球2 2023")
  s = s.replace(/(?:[\s·.\-_/:：]+)(?:19|20)\d{2}\s*$/g, '');

  // Strip punctuation and whitespace
  const cleaned = s.replace(STRIP_PUNCT_AND_SPACE_RE, '');
  if (cleaned) return cleaned;

  // Fallback for titles made entirely of stripped tokens (e.g. a movie literally named "2046" or "4K")
  return toSimplifiedChinese(nfkc).toLowerCase().replace(STRIP_PUNCT_AND_SPACE_RE, '');
}

const FAKE_OR_BONUS_EPISODE_RE =
  /(?:预告|先导|花絮|彩蛋|抢先|片花|特辑|采访|专访|幕后|看点|直播|陪看|精编|速看|解说|(?:^|[^a-z0-9])pv(?:\d*|$|[^a-z0-9])|(?:^|[^a-z0-9])trailer(?:$|\d|[^a-z0-9]))/i;

/**
 * Returns true if an episode title represents a trailer, teaser, behind-the-scenes clip,
 * bonus feature, preview, PV, interview, or livestream placeholder rather than a real episode.
 */
export function isBonusOrPreviewEpisodeName(rawName: string): boolean {
  const clean = toSimplifiedChinese(String(rawName || '').normalize('NFKC').trim());
  if (!clean) return true;
  return FAKE_OR_BONUS_EPISODE_RE.test(clean);
}

function extractEpisodeNumber(name: string): number | null {
  const clean = String(name || '').normalize('NFKC').trim();
  // Match patterns like "第15集", "第08期", "EP12", "E09", or pure number "15"
  const explicit =
    clean.match(/第\s*0*(\d+)\s*[集期话篇回]/i) ||
    clean.match(/(?:^|\b)(?:ep?|episode)\s*0*(\d+)(?:\b|$)/i) ||
    clean.match(/^0*(\d+)(?:\s|$|[._\-])/);
  if (explicit?.[1]) {
    const n = Number(explicit[1]);
    if (Number.isFinite(n) && n > 0 && n < 10000) return n;
  }
  return null;
}

export interface RealEpisodeStats {
  realCount: number;
  latestEpisodeName: string;
  latestEpisodeIndex: number;
}

/**
 * Counts genuine main-feature episodes within a single line's episode array,
 * excluding trailers, previews, behind-the-scenes, PVs, interviews, and bonus clips.
 */
export function countRealEpisodesFromEpisodes(
  episodes: Array<Pick<VodEpisode, 'name'> & { url?: string }>
): RealEpisodeStats {
  if (!Array.isArray(episodes) || episodes.length === 0) {
    return { realCount: 0, latestEpisodeName: '', latestEpisodeIndex: -1 };
  }

  const realEntries: Array<{ name: string; originalIndex: number; epNum: number | null }> = [];
  for (let idx = 0; idx < episodes.length; idx++) {
    const ep = episodes[idx];
    const name = String(ep?.name || '').trim();
    if (!name) continue;
    if (ep.url !== undefined && !String(ep.url).trim()) continue;
    if (isBonusOrPreviewEpisodeName(name)) continue;
    realEntries.push({
      name,
      originalIndex: idx,
      epNum: extractEpisodeNumber(name),
    });
  }

  if (realEntries.length === 0) {
    return { realCount: 0, latestEpisodeName: '', latestEpisodeIndex: -1 };
  }

  // Determine the latest real episode (handles both ascending 1..N and descending N..1 lists)
  const firstNum = realEntries[0].epNum;
  const lastNum = realEntries[realEntries.length - 1].epNum;
  let latest = realEntries[realEntries.length - 1];
  if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
    latest = realEntries[0];
  } else {
    for (const entry of realEntries) {
      if (
        entry.epNum !== null &&
        (latest.epNum === null || entry.epNum >= latest.epNum) &&
        entry.epNum <= realEntries.length + 5
      ) {
        latest = entry;
      }
    }
  }

  return {
    realCount: realEntries.length,
    latestEpisodeName: latest.name,
    latestEpisodeIndex: latest.originalIndex,
  };
}

export interface MultiLineRealEpisodeStats extends RealEpisodeStats {
  bestLineIndex: number;
}

/**
 * Evaluates all play lines of a VOD detail and returns the maximum genuine episode count
 * along with the latest real episode title and line/episode index.
 */
export function countRealEpisodesFromLines(playLines: VodPlayLine[]): MultiLineRealEpisodeStats {
  if (!Array.isArray(playLines) || playLines.length === 0) {
    return {
      realCount: 0,
      latestEpisodeName: '',
      latestEpisodeIndex: -1,
      bestLineIndex: -1,
    };
  }

  let best: MultiLineRealEpisodeStats = {
    realCount: 0,
    latestEpisodeName: '',
    latestEpisodeIndex: -1,
    bestLineIndex: -1,
  };

  for (let lineIdx = 0; lineIdx < playLines.length; lineIdx++) {
    const line = playLines[lineIdx];
    const stats = countRealEpisodesFromEpisodes(line?.episodes || []);
    if (stats.realCount > best.realCount) {
      best = {
        ...stats,
        bestLineIndex: lineIdx,
      };
    }
  }

  return best;
}

/**
 * Parses a raw MacCMS `vod_play_url` string (`$$$` between lines, `#` between episodes, `$` between title & URL)
 * and returns the genuine episode count and latest real episode title.
 */
export function countRealEpisodesFromRawPlayUrl(vodPlayUrl: string): {
  realCount: number;
  latestEpisodeName: string;
} {
  const raw = String(vodPlayUrl || '').trim();
  if (!raw) return { realCount: 0, latestEpisodeName: '' };

  const rawLines = raw.split('$$$');
  let bestCount = 0;
  let bestName = '';

  for (const rawLine of rawLines) {
    const chunks = rawLine
      .split('#')
      .map((c) => c.trim())
      .filter(Boolean);
    const parsedEps: Array<{ name: string; url: string }> = [];
    for (let i = 0; i < chunks.length; i++) {
      const seg = chunks[i];
      const dollarIdx = seg.indexOf('$');
      if (dollarIdx >= 0) {
        const name = seg.slice(0, dollarIdx).trim() || `第${i + 1}集`;
        const url = seg.slice(dollarIdx + 1).trim();
        if (url) parsedEps.push({ name, url });
      } else if (/^https?:\/\//i.test(seg)) {
        parsedEps.push({ name: `第${i + 1}集`, url: seg });
      }
    }
    const stats = countRealEpisodesFromEpisodes(parsedEps);
    if (stats.realCount > bestCount) {
      bestCount = stats.realCount;
      bestName = stats.latestEpisodeName;
    }
  }

  return { realCount: bestCount, latestEpisodeName: bestName };
}
