import { proxyFetch, setActiveSubscriptionHosts } from '../transport/proxyClient';
import { registerSubscriptionVodSites } from './adapters/cspVodAdapter';
import { registerSubscriptionNetdiskSites } from './adapters/netdiskAdapter';
import { setActiveSubscriptionSpider } from './javaSpiderBridge';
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
  toError,
  type UnwrapOutcome,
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
    (/(?:wogg|muou|labi|duoduo|zhizhen|mihdr|ouge|erxiao|huban|shandian|huajuan|panwebshare|panwebsearch|pansearch|pansou|ypanso|bpanso|kkss|uuss|seedhub|yiso|xzso|s_zps|mipan|qupanso|kkpan|aipan|123pan|alist|juhepan|jhpan)/i.test(
      apiLower
    ) ||
      /玩偶|木偶|蜡笔|多多|至臻|欧哥|讴歌|二小|虎斑|花卷|聚合盘|聚合网盘|全盘|盘搜|易搜|四盘|盘她|盘他|优汐|夸父|嘟嘟|阿狸|觅盘|趣盘|网盘|云盘/.test(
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

export const SUBSCRIPTION_UA_CANDIDATES = [
  'okhttp/3.15',
  'okhttp/4.12.0',
  'okhttp/5.0.0-alpha.14',
] as const;

export function isDifferentRedirectDomain(requestedUrl: string, finalUrl: string | null): boolean {
  if (!finalUrl) return false;
  try {
    const reqHost = new URL(requestedUrl).hostname.toLowerCase().replace(/^www\./, '');
    const finHost = new URL(finalUrl).hostname.toLowerCase().replace(/^www\./, '');
    return Boolean(reqHost && finHost && reqHost !== finHost);
  } catch {
    return false;
  }
}

async function fetchAndUnwrapSubscription(normalizedUrl: string): Promise<{
  unwrapped: UnwrapOutcome;
  finalUrl: string;
}> {
  // Multi-UA strategy matching FongMi TVBox / OK影视:
  // retry subsequent UAs not only on non-2xx HTTP status, but also when an upstream returns
  // an HTTP 200 HTML decoy or non-config body for an older okhttp User-Agent.
  let lastHttpErr: string | null = null;
  let lastUnwrapErr: string | null = null;
  let lastWasHtml = false;
  let lastFinalUrl: string | null = null;

  for (const ua of SUBSCRIPTION_UA_CANDIDATES) {
    try {
      const res = await proxyFetch(normalizedUrl, { ua });
      const headerFinalUrl = res.headers.get('X-Final-Url') || res.headers.get('x-final-url');
      if (headerFinalUrl) {
        lastFinalUrl = headerFinalUrl;
      }

      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('application/json')) {
            const payload = (await res.json()) as { error?: string };
            if (payload?.error) detail = `${detail}: ${payload.error}`;
          }
        } catch {
          // ignore body parse failure
        }
        lastHttpErr = detail;
        continue;
      }

      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length === 0) {
        lastUnwrapErr = '订阅响应内容为空';
        continue;
      }

      try {
        const unwrapped = await coreUnwrapSubscription(buf);
        return {
          unwrapped,
          finalUrl: headerFinalUrl || normalizedUrl,
        };
      } catch (unwrapErr) {
        const msg = toError(unwrapErr, '订阅配置解析失败').message;
        lastUnwrapErr = msg;
        if (/HTML\s*网页/i.test(msg)) {
          lastWasHtml = true;
        }
      }
    } catch (err) {
      lastHttpErr = toError(err, '网络请求异常').message;
    }
  }

  if (lastFinalUrl && isDifferentRedirectDomain(normalizedUrl, lastFinalUrl)) {
    if (lastWasHtml) {
      throw new Error(
        `订阅地址已重定向至 ${lastFinalUrl} 并返回网页内容，原域名可能已停用或更换，请更换最新有效地址`
      );
    }
    throw new Error(
      `订阅地址已重定向至 ${lastFinalUrl}，且目标内容不是有效的 TVBox 配置（${lastUnwrapErr || lastHttpErr || '解析失败'}）`
    );
  }

  if (lastUnwrapErr) {
    throw new Error(lastUnwrapErr);
  }

  throw new Error(`订阅地址请求失败 (${lastHttpErr || '无法拉取订阅地址'})`);
}

/**
 * Real-time subscription loader:
 * 1. Normalizes Chinese IDN Punycode URL via Rust Wasm
 * 2. Fetches raw payload via isomorphic `/api/proxy` with multi-UA okhttp fallback
 * 3. Unwraps Gzip / Image Steganography (`**`+Base64) / `2423` Hex-AES / loose JSON comments via Rust Wasm
 * 4. Resolves relative `./jar/...`, `./FTY/*.js`, and `./live.txt` paths against the final post-redirect URL
 */
export async function loadSubscriptionFromUrl(rawInputUrl: string): Promise<LoadedConfigResult> {
  const normalizedUrl = await coreNormalizeUrl(rawInputUrl);
  const { unwrapped, finalUrl } = await fetchAndUnwrapSubscription(normalizedUrl);
  const effectiveBaseUrl = finalUrl || normalizedUrl;
  const parsed = JSON.parse(unwrapped.clean_json) as Record<string, unknown>;

  if (unwrapped.kind === 'multi') {
    const rawList = (parsed.urls || parsed.storeHouse || []) as Array<Record<string, unknown>>;
    const repos: MultiRepoEntry[] = [];
    for (const item of rawList) {
      const u = String(item.url || '').trim();
      const n = String(item.name || u).trim();
      if (u) {
        const resolved = await coreResolveRelativeUrl(effectiveBaseUrl, u);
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
      api = await coreResolveRelativeUrl(effectiveBaseUrl, api);
    }

    let ext = s.ext;
    if (typeof ext === 'string') {
      const trimmedExt = ext.trim();
      if (trimmedExt.startsWith('./') || trimmedExt.startsWith('../')) {
        ext = await coreResolveRelativeUrl(effectiveBaseUrl, trimmedExt);
      }
    }

    let jar = typeof s.jar === 'string' ? s.jar.trim() : undefined;
    if (jar) {
      jar = await coreResolveRelativeUrl(effectiveBaseUrl, jar);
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
      const resolvedLiveUrl = await coreResolveRelativeUrl(effectiveBaseUrl, lv.url.trim());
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
            const resolvedLiveUrl = await coreResolveRelativeUrl(effectiveBaseUrl, candidate);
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
      ? await coreResolveRelativeUrl(effectiveBaseUrl, parsed.spider.trim())
      : undefined;

  const wallpaper =
    typeof parsed.wallpaper === 'string' && parsed.wallpaper.trim()
      ? await coreNormalizeUrl(parsed.wallpaper.trim()).catch(() => String(parsed.wallpaper))
      : undefined;

  const logo =
    typeof parsed.logo === 'string' && parsed.logo.trim()
      ? await coreResolveRelativeUrl(effectiveBaseUrl, parsed.logo.trim())
      : undefined;

  const hosts = Array.isArray(parsed.hosts) ? parsed.hosts.map(String).filter(Boolean) : [];
  const ads = Array.isArray(parsed.ads) ? parsed.ads.map(String).filter(Boolean) : [];
  const flags = Array.isArray(parsed.flags) ? parsed.flags.map(String).filter(Boolean) : [];
  const parses = Array.isArray(parsed.parses) ? (parsed.parses as TvBoxParseItem[]) : [];

  setActiveSubscriptionHosts(hosts);
  setActiveSubscriptionSpider(spider);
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

export interface AutoResolvedSubscription {
  subscription: TvBoxSubscription;
  activeUrl: string;
  repoName?: string;
  multiRepos?: MultiRepoEntry[];
}

/**
 * Loads a VOD subscription URL automatically without requiring manual sub-repo selection:
 * - If `rawInputUrl` is a single repository (`kind === 'single'`), returns it directly.
 * - If `rawInputUrl` is a multi-repo index (`kind === 'multi'`), automatically tries the
 *   first available child repositories in order and returns the first working `TvBoxSubscription`.
 */
export async function resolveAutoSubscriptionFromUrl(
  rawInputUrl: string,
  maxRepoCandidates = 5
): Promise<AutoResolvedSubscription | null> {
  const cleanUrl = (rawInputUrl || '').trim();
  if (!cleanUrl) return null;

  const top = await loadSubscriptionFromUrl(cleanUrl);
  if (top.kind === 'single') {
    return {
      subscription: top.subscription,
      activeUrl: cleanUrl,
    };
  }

  const candidates = top.repos.filter((r) => Boolean(r?.url?.trim())).slice(0, maxRepoCandidates);
  for (const repo of candidates) {
    const childUrl = repo.url.trim();
    try {
      const childRes = await loadSubscriptionFromUrl(childUrl);
      if (childRes.kind === 'single' && childRes.subscription.sites.length > 0) {
        return {
          subscription: childRes.subscription,
          activeUrl: childUrl,
          repoName: repo.name,
          multiRepos: top.repos,
        };
      }
    } catch {
      // Try next sub-repository in multi-repo index
    }
  }

  return null;
}
