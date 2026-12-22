import { proxyFetch, setActiveSubscriptionHosts } from '../transport/proxyClient';
import { registerSubscriptionVodSites } from './adapters/cspVodAdapter';
import { registerSubscriptionNetdiskSites } from './adapters/netdiskAdapter';
import type {
  MultiRepoEntry,
  SiteCapability,
  TvBoxLiveSource,
  TvBoxParseItem,
  TvBoxSite,
  TvBoxSubscription,
} from '../types/tvbox';
import {
  coreNormalizeUrl,
  coreResolveRelativeUrl,
  coreUnwrapSubscription,
} from '../wasm/coreBridge';

export type LoadedConfigResult =
  | { kind: 'single'; subscription: TvBoxSubscription }
  | { kind: 'multi'; repos: MultiRepoEntry[]; sourceUrl: string; unwrapLayers: string[] };

export function classifySiteCapability(site: TvBoxSite): SiteCapability {
  const api = (site.api || '').trim();
  const apiLower = api.toLowerCase();
  const key = (site.key || '').toLowerCase();
  const name = site.name || '';
  const combinedLower = `${key} ${name} ${api}`.toLowerCase();

  if (
    apiLower.includes('mydrive') ||
    apiLower.includes('config') ||
    apiLower.includes('wexconfig') ||
    key === 'mdrive'
  ) {
    return 'config';
  }

  if (
    apiLower === 'csp_pushguard' ||
    apiLower === 'csp_pushagent' ||
    apiLower === 'csp_push' ||
    apiLower === 'csp_localfile' ||
    (api.startsWith('csp_XPath') && !site.ext) ||
    name.includes('请勿信') ||
    name.includes('请勿相信')
  ) {
    return 'notice';
  }

  const isNativeCms = site.type === 0 || site.type === 1 || site.type === 4;
  const isSportsDuoduo = /球|体育|赛事/.test(name);
  if (
    !isNativeCms &&
    !isSportsDuoduo &&
    (/(?:wogg|muou|labi|duoduo|zhizhen|mihdr|ouge|erxiao|huban|shandian|huajuan|panwebshare|pansou|ypanso|bpanso|kkss|uuss|seedhub|yiso|xzso|s_zps|mipan|qupanso|kkpan|aipan|123pan|alist)/i.test(
      apiLower
    ) ||
      /玩偶|木偶|蜡笔|多多|至臻|欧哥|讴歌|二小|虎斑|花卷|盘搜|易搜|四盘|盘她|盘他|优汐|夸父|嘟嘟|阿狸|觅盘|趣盘|网盘|云盘/.test(
        combinedLower
      ))
  ) {
    return 'netdisk';
  }

  if (
    isNativeCms ||
    api.endsWith('.js') ||
    apiLower.includes('drpy') ||
    api.includes('DouDou') ||
    api.includes('Bili')
  ) {
    return 'ready';
  }

  return 'bridge';
}

async function fetchSubscriptionRawBytes(normalizedUrl: string): Promise<Uint8Array> {
  // Dual-UA strategy matching FongMi TVBox: primary okhttp/3.15, fallback okhttp/4.12.0
  const uas = ['okhttp/3.15', 'okhttp/4.12.0'];
  let lastErr = '无法拉取订阅地址';

  for (const ua of uas) {
    try {
      const res = await proxyFetch(normalizedUrl, { ua });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > 0) {
        return buf;
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(`订阅地址请求失败 (${lastErr})`);
}

/**
 * Real-time subscription loader:
 * 1. Normalizes Chinese IDN Punycode URL via Rust Wasm (`http://www.饭太硬.cc/tv` -> `http://www.xn--sss604efuw.cc/tv`)
 * 2. Fetches raw payload via isomorphic `/api/proxy` with `User-Agent: okhttp/3.15`
 * 3. Unwraps Gzip / Image Steganography (`**`+Base64) / `2423` Hex-AES / loose JSON comments via Rust Wasm
 * 4. Resolves relative `./jar/...`, `./FTY/*.js`, and `./live.txt` paths against the subscription base URL
 */
export async function loadSubscriptionFromUrl(rawInputUrl: string): Promise<LoadedConfigResult> {
  const normalizedUrl = await coreNormalizeUrl(rawInputUrl);
  const rawBytes = await fetchSubscriptionRawBytes(normalizedUrl);
  const unwrapped = await coreUnwrapSubscription(rawBytes);
  const parsed = JSON.parse(unwrapped.clean_json) as Record<string, unknown>;

  if (unwrapped.kind === 'multi') {
    const rawList = (parsed.urls || parsed.storeHouse || []) as Array<Record<string, unknown>>;
    const repos: MultiRepoEntry[] = [];
    for (const item of rawList) {
      const u = String(item.url || '').trim();
      const n = String(item.name || u).trim();
      if (u) {
        const resolved = await coreResolveRelativeUrl(normalizedUrl, u);
        repos.push({ name: n, url: resolved });
      }
    }
    if (repos.length === 0) {
      throw new Error('多仓订阅中未找到有效的子仓库链接');
    }
    return {
      kind: 'multi',
      repos,
      sourceUrl: rawInputUrl.trim(),
      unwrapLayers: unwrapped.layers,
    };
  }

  const rawSites = Array.isArray(parsed.sites) ? (parsed.sites as Array<Record<string, unknown>>) : [];
  const sites: TvBoxSite[] = [];

  for (const s of rawSites) {
    const key = String(s.key ?? s.name ?? '').trim();
    const name = String(s.name ?? key).trim();
    if (!key || !name) continue;

    let api = String(s.api ?? '').trim();
    if (api && !api.startsWith('csp_')) {
      api = await coreResolveRelativeUrl(normalizedUrl, api);
    }

    let ext = s.ext;
    if (typeof ext === 'string') {
      const trimmedExt = ext.trim();
      if (trimmedExt.startsWith('./') || trimmedExt.startsWith('../')) {
        ext = await coreResolveRelativeUrl(normalizedUrl, trimmedExt);
      }
    }

    let jar = typeof s.jar === 'string' ? s.jar.trim() : undefined;
    if (jar) {
      jar = await coreResolveRelativeUrl(normalizedUrl, jar);
    }

    const rawType = Number(s.type ?? (api.startsWith('csp_') ? 3 : 1));
    const siteObj: TvBoxSite = {
      key,
      name,
      type: Number.isFinite(rawType) ? rawType : 3,
      api,
      searchable: s.searchable === undefined ? 1 : Number(s.searchable),
      quickSearch: s.quickSearch === undefined ? 1 : Number(s.quickSearch),
      filterable: s.filterable === undefined ? 0 : Number(s.filterable),
      changeable: s.changeable === undefined ? 1 : Number(s.changeable),
      indexs: s.indexs === undefined ? 0 : Number(s.indexs),
      ext,
      jar,
      playUrl: typeof s.playUrl === 'string' ? s.playUrl : undefined,
      playerType: s.playerType as number | string | undefined,
      timeout: typeof s.timeout === 'number' ? s.timeout : 15,
      categories: Array.isArray(s.categories) ? s.categories.map(String) : undefined,
      style: typeof s.style === 'object' && s.style !== null ? (s.style as TvBoxSite['style']) : undefined,
    };
    siteObj.capability = classifySiteCapability(siteObj);
    sites.push(siteObj);
  }

  const rawLives = Array.isArray(parsed.lives) ? (parsed.lives as Array<Record<string, unknown>>) : [];
  const lives: TvBoxLiveSource[] = [];
  for (const lv of rawLives) {
    if (typeof lv.url === 'string' && lv.url.trim()) {
      const resolvedLiveUrl = await coreResolveRelativeUrl(normalizedUrl, lv.url.trim());
      lives.push({
        name: String(lv.name || '电视直播').trim(),
        type: Number(lv.type ?? 0),
        url: resolvedLiveUrl,
        ua: typeof lv.ua === 'string' ? lv.ua : undefined,
        epg: typeof lv.epg === 'string' ? lv.epg : undefined,
        logo: typeof lv.logo === 'string' ? lv.logo : undefined,
        playerType: lv.playerType as number | string | undefined,
        timeout: typeof lv.timeout === 'number' ? lv.timeout : 12,
      });
    } else if (Array.isArray(lv.channels)) {
      for (const ch of lv.channels as Array<Record<string, unknown>>) {
        const urls = Array.isArray(ch.urls) ? ch.urls.map(String) : [];
        for (const rawChUrl of urls) {
          let candidate = rawChUrl.trim();
          const extIdx = candidate.indexOf('ext=');
          if (candidate.startsWith('proxy://') && extIdx >= 0) {
            const extToken = candidate.slice(extIdx + 4).split('&')[0];
            try {
              const pad =
                extToken.length % 4 === 0
                  ? extToken
                  : extToken + '='.repeat(4 - (extToken.length % 4));
              candidate = atob(pad.replace(/-/g, '+').replace(/_/g, '/')).trim();
            } catch {
              candidate = extToken;
            }
          }
          if (candidate && !candidate.startsWith('proxy://')) {
            const resolvedLiveUrl = await coreResolveRelativeUrl(normalizedUrl, candidate);
            lives.push({
              name: String(ch.name || lv.group || '电视直播').trim(),
              type: 0,
              url: resolvedLiveUrl,
              ua: typeof lv.ua === 'string' ? lv.ua : undefined,
            });
          }
        }
      }
    }
  }

  const spider =
    typeof parsed.spider === 'string' && parsed.spider.trim()
      ? await coreResolveRelativeUrl(normalizedUrl, parsed.spider.trim())
      : undefined;

  const wallpaper =
    typeof parsed.wallpaper === 'string' && parsed.wallpaper.trim()
      ? await coreNormalizeUrl(parsed.wallpaper.trim()).catch(() => String(parsed.wallpaper))
      : undefined;

  const logo =
    typeof parsed.logo === 'string' && parsed.logo.trim()
      ? await coreResolveRelativeUrl(normalizedUrl, parsed.logo.trim())
      : undefined;

  const hosts = Array.isArray(parsed.hosts) ? parsed.hosts.map(String).filter(Boolean) : [];
  const ads = Array.isArray(parsed.ads) ? parsed.ads.map(String).filter(Boolean) : [];
  const flags = Array.isArray(parsed.flags) ? parsed.flags.map(String).filter(Boolean) : [];
  const parses = Array.isArray(parsed.parses) ? (parsed.parses as TvBoxParseItem[]) : [];

  setActiveSubscriptionHosts(hosts);
  registerSubscriptionNetdiskSites(sites);
  registerSubscriptionVodSites(sites);

  return {
    kind: 'single',
    subscription: {
      sourceUrl: rawInputUrl.trim(),
      normalizedUrl,
      spider,
      wallpaper,
      logo,
      sites,
      lives,
      parses,
      flags,
      hosts,
      ads,
      unwrapLayers: unwrapped.layers,
      loadedAt: Date.now(),
    },
  };
}
