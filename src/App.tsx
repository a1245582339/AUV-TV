import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  classifyAnalyticsErrorKind,
  initPostHog,
  trackEvent,
} from './analytics/posthog';
import {
  isWebNetdiskAllowed,
  refreshWebAccessStatus,
  signOutWebAccount,
  useWebAccess,
} from './auth/webAccess';
import { AdminBackdoorView } from './components/AdminBackdoorView';
import { AggregatePanView } from './components/AggregatePanView';
import { AppDownloadGateModal } from './components/AppDownloadGateModal';
import { CloudSettingsView } from './components/CloudSettingsView';
import { ConfigModal } from './components/ConfigModal';
import { DetailModalView, type PendingPlayAfterLogin } from './components/DetailModalView';
import { HistoryView } from './components/HistoryView';
import { HomeVodView } from './components/HomeVodView';
import { LiveTvView } from './components/LiveTvView';
import { QrLoginModal } from './components/QrLoginModal';
import { SearchView } from './components/SearchView';
import { SourcePickerModal } from './components/SourcePickerModal';
import { TopNavBar, type TvTab } from './components/TopNavBar';
import { UpdateModal } from './components/UpdateModal';
import { registerSubscriptionVodSites } from './engine/adapters/cspVodAdapter';
import { setActiveSubscriptionSpider } from './engine/javaSpiderBridge';
import {
  buildStrictNetdiskShareVodId,
  isAggregatePanSite,
  parseAggregatePanFolderId,
  registerSubscriptionNetdiskSites,
} from './engine/adapters/netdiskAdapter';
import { loadSubscriptionFromUrl } from './engine/configLoader';
import { orderLiveSourcesForDefault, resolveCustomLiveUrl } from './engine/liveEngine';
import {
  fetchSiteCategory,
  fetchSiteDetail,
  fetchSiteHome,
} from './engine/spiderRouter';
import { DualCorePlayer } from './player/DualCorePlayer';
import { useAppRouter } from './router/appRouter';
import {
  cacheCustomLiveSources,
  cacheSubscriptionPayload,
  clearWatchHistory,
  findWatchHistory,
  getActiveLiveUrl,
  getActiveSiteKey,
  getActiveSubUrl,
  getCachedCustomLiveSources,
  getCachedSubscriptionPayload,
  getSavedLiveUrls,
  getSavedSubscriptions,
  getWatchHistory,
  removeSavedLiveUrl,
  removeSavedSubscription,
  setActiveLiveUrl,
  setActiveSiteKey,
  setActiveSubUrl,
  upsertSavedLiveUrl,
  upsertSavedSubscription,
} from './storage/localStore';
import {
  formatPosterUrl,
  resolveProxyBase,
  setActiveSubscriptionHosts,
} from './transport/proxyClient';
import type {
  CloudProviderKey,
  MultiRepoEntry,
  SavedSubRecord,
  TvBoxLiveSource,
  TvBoxSite,
  TvBoxSubscription,
  VodCategory,
  VodDetail,
  VodItem,
  WatchHistoryItem,
} from './types/tvbox';
import { ensureCoreWasm, toError } from './wasm/coreBridge';
import { getBuildAppVersion, useDesktopUpdater } from './updater/desktopUpdater';
import { syncDocumentTitle } from './utils/seoMeta';

interface QrLoginRequestState {
  provider: CloudProviderKey;
  pendingPlay?: PendingPlayAfterLogin;
}

const DEFAULT_DOUBAN_HOME_SITE: TvBoxSite = {
  key: '__douban_home__',
  name: '豆瓣热播',
  type: 3,
  api: 'csp_DouDouGuard',
  searchable: 0,
  quickSearch: 0,
  filterable: 1,
  capability: 'ready',
};

export function cleanTitleForAggregateSearch(rawTitle: string): string {
  const trimmed = (rawTitle || '').trim();
  if (!trimmed) return '';
  const cleaned = trimmed
    .replace(/^(?:【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\))\s*/g, '')
    .replace(/\s*(?:【[^】]*】|\[[^\]]*\])\s*$/g, '')
    .replace(/\s*[（(]\d{4}[)）]\s*$/, '')
    .replace(
      /\s+(?:4K.*|2160[pP].*|1080[pP].*|HDR.*|SDR.*|DV.*|杜比.*|臻彩.*|高码.*|原盘.*|REMUX.*|WEB-DL.*|BluRay.*|全\d+集.*|更新至.*)$/i,
      ''
    )
    .trim();
  return cleaned || trimmed;
}

export const App: React.FC = () => {
  const { route, navigate, goBack } = useAppRouter();
  const activeTab: TvTab = route.tab;

  const [subscription, setSubscription] = useState<TvBoxSubscription | null>(null);
  const [savedSubs, setSavedSubs] = useState<SavedSubRecord[]>(getSavedSubscriptions);
  const [activeLiveUrl, setActiveLiveUrlState] = useState<string>(getActiveLiveUrl);
  const [customLiveSources, setCustomLiveSources] = useState<TvBoxLiveSource[] | null>(() =>
    getCachedCustomLiveSources(getActiveLiveUrl())
  );
  const [savedLiveUrls, setSavedLiveUrls] = useState<SavedSubRecord[]>(getSavedLiveUrls);
  const [multiRepos, setMultiRepos] = useState<MultiRepoEntry[] | null>(null);

  const webAccess = useWebAccess();
  const updater = useDesktopUpdater({ isDesktopClient: webAccess.isDesktopClient });
  const [appGateContext, setAppGateContext] = useState<{ open: boolean; label?: string }>({
    open: false,
  });

  useEffect(() => {
    let appVersion = '';
    try {
      appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__.trim() : '';
    } catch {
      appVersion = '';
    }
    initPostHog({
      isDesktopClient: webAccess.isDesktopClient,
      appVersion: appVersion || getBuildAppVersion(),
    });
  }, [webAccess.isDesktopClient]);

  // Never auto-open ConfigModal on cold start — show Douban trending home immediately
  const [configModalOpen, setConfigModalOpen] = useState<boolean>(false);
  const [configModalMode, setConfigModalMode] = useState<'vod' | 'live'>('vod');
  const [configModalHint, setConfigModalHint] = useState<string | null>(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [qrLoginReq, setQrLoginReq] = useState<QrLoginRequestState | null>(null);
  const [playerAuthRetryNonce, setPlayerAuthRetryNonce] = useState(0);

  const [currentSite, setCurrentSite] = useState<TvBoxSite | null>(DEFAULT_DOUBAN_HOME_SITE);
  const [categories, setCategories] = useState<VodCategory[]>([]);
  const [recommendCache, setRecommendCache] = useState<VodItem[]>([]);
  const [activeCategoryId, setActiveCategoryId] = useState<string>('__recommend__');
  const [vodItems, setVodItems] = useState<VodItem[]>([]);
  const [vodPage, setVodPage] = useState(1);
  const [vodPageCount, setVodPageCount] = useState(1);
  const [vodLoading, setVodLoading] = useState(false);
  const [vodLoadingMore, setVodLoadingMore] = useState(false);
  const [vodError, setVodError] = useState<string | null>(null);

  const [activeDetail, setActiveDetail] = useState<VodDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailReloadNonce, setDetailReloadNonce] = useState(0);
  const directDetailCacheRef = useRef<Map<string, VodDetail>>(new Map());
  const loadedDetailKeyRef = useRef<string>('');
  const visitedPanDrivesRef = useRef<Set<string>>(new Set());

  const [historyList, setHistoryList] = useState<WatchHistoryItem[]>(getWatchHistory);

  const openVodConfigModal = useCallback((hint?: string) => {
    setConfigModalMode('vod');
    setConfigModalHint(hint || null);
    setConfigError(null);
    setMultiRepos(null);
    setConfigModalOpen(true);
  }, []);

  const openLiveConfigModal = useCallback((hint?: string) => {
    setConfigModalMode('live');
    setConfigModalHint(hint || null);
    setConfigError(null);
    setMultiRepos(null);
    setConfigModalOpen(true);
  }, []);

  const openAppDownloadGate = useCallback((label?: string) => {
    setAppGateContext({ open: true, label });
  }, []);

  const handleWebSignOut = useCallback(async () => {
    await signOutWebAccount();
    setQrLoginReq(null);
  }, []);

  const openOnDemandQrLogin = useCallback(
    (provider: CloudProviderKey, pendingPlay?: PendingPlayAfterLogin) => {
      if (provider !== 'bili' && !isWebNetdiskAllowed()) {
        setAppGateContext({ open: true });
        return;
      }
      setQrLoginReq({ provider, pendingPlay });
    },
    []
  );

  const pickDefaultSite = useCallback(
    (sites: TvBoxSite[], preferredKey?: string): TvBoxSite | null => {
      const allowNetdisk = isWebNetdiskAllowed();
      const usable = sites.filter((s) => s.capability !== 'notice');
      if (usable.length === 0) return sites[0] || null;
      if (preferredKey) {
        const found = usable.find((s) => s.key === preferredKey);
        if (found && (allowNetdisk || found.capability !== 'netdisk')) return found;
      }
      const doubanHome = usable.find(
        (s) => s.capability !== 'config' && (s.api.includes('DouDou') || s.indexs === 1)
      );
      if (doubanHome) return doubanHome;
      const nonConfig = usable.find(
        (s) => s.capability !== 'config' && (allowNetdisk || s.capability !== 'netdisk')
      );
      return nonConfig || usable[0];
    },
    []
  );

  const applySubscription = useCallback(
    (sub: TvBoxSubscription, preferredSiteKey?: string) => {
      setSubscription(sub);
      setActiveSubscriptionHosts(sub.hosts);
      setActiveSubscriptionSpider(sub.spider);
      registerSubscriptionNetdiskSites(sub.sites);
      registerSubscriptionVodSites(sub.sites);
      const nextSite = pickDefaultSite(sub.sites, preferredSiteKey || getActiveSiteKey());
      setCurrentSite(nextSite || DEFAULT_DOUBAN_HOME_SITE);
      if (nextSite) setActiveSiteKey(nextSite.key);
    },
    [pickDefaultSite]
  );

  useEffect(() => {
    void refreshWebAccessStatus();
    void Promise.all([resolveProxyBase(), ensureCoreWasm()]).then(() => {
      const savedLive = getActiveLiveUrl();
      if (savedLive && !getCachedCustomLiveSources(savedLive)) {
        void resolveCustomLiveUrl(savedLive)
          .then(({ sources }) => {
            cacheCustomLiveSources(savedLive, sources);
            setCustomLiveSources(sources);
          })
          .catch(() => {
            // Invalid legacy live URL (e.g. broken URL) -> clear so it doesn't pollute live sources
            setActiveLiveUrl('');
            setActiveLiveUrlState('');
            setCustomLiveSources(null);
          });
      }

      const savedUrl = getActiveSubUrl();
      if (!savedUrl) {
        setCurrentSite(DEFAULT_DOUBAN_HOME_SITE);
        return;
      }
      const cached = getCachedSubscriptionPayload(savedUrl);
      if (cached) {
        applySubscription(cached);
      } else {
        void handleLoadConfigUrl(savedUrl, { track: false });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoadConfigUrl = async (rawUrl: string, options: { track?: boolean } = {}) => {
    const shouldTrack = options.track !== false;
    setConfigLoading(true);
    setConfigError(null);
    setMultiRepos(null);

    try {
      const res = await loadSubscriptionFromUrl(rawUrl);
      if (res.kind === 'multi') {
        setMultiRepos(res.repos);
        setSavedSubs(upsertSavedSubscription(rawUrl));
        setConfigLoading(false);
        return;
      }

      const sub = res.subscription;
      setActiveSubUrl(rawUrl);
      cacheSubscriptionPayload(rawUrl, sub);
      setSavedSubs(upsertSavedSubscription(rawUrl));
      applySubscription(sub);
      setConfigModalOpen(false);
      setConfigModalHint(null);
      if (shouldTrack) {
        trackEvent('vod_source_configured', {
          status: 'success',
          site_count: sub.sites.length,
        });
      }
      navigate({ view: 'vod' });
    } catch (err) {
      if (shouldTrack) {
        trackEvent('vod_source_configured', {
          status: 'error',
          error_kind: classifyAnalyticsErrorKind(err),
        });
      }
      setConfigError(toError(err, '加载失败').message);
    } finally {
      setConfigLoading(false);
    }
  };

  const handleSaveLiveUrl = async (rawUrl: string) => {
    const clean = rawUrl.trim();
    if (!clean) return;
    setConfigLoading(true);
    setConfigError(null);
    try {
      const { sources } = await resolveCustomLiveUrl(clean);
      cacheCustomLiveSources(clean, sources);
      setCustomLiveSources(sources);
      setActiveLiveUrl(clean);
      setActiveLiveUrlState(clean);
      setSavedLiveUrls(upsertSavedLiveUrl(clean));
      setConfigModalOpen(false);
      setConfigModalHint(null);
      trackEvent('live_source_configured', {
        status: 'success',
        mode: 'custom',
      });
      if (route.view !== 'live') {
        navigate({ view: 'live' }, { fromTab: 'live' });
      }
    } catch (err) {
      trackEvent('live_source_configured', {
        status: 'error',
        mode: 'custom',
        error_kind: classifyAnalyticsErrorKind(err),
      });
      setConfigError(toError(err, '直播源解析失败').message);
    } finally {
      setConfigLoading(false);
    }
  };

  const handleClearCustomLiveUrl = () => {
    setActiveLiveUrl('');
    setActiveLiveUrlState('');
    setCustomLiveSources(null);
    trackEvent('live_source_configured', {
      status: 'success',
      mode: 'cleared',
    });
  };

  // Use resolved custom live sources when configured; otherwise follow VOD subscription's lives.
  // Never fabricate a broken "自定义 · tv" entry when a TVBox JSON config URL is entered!
  const effectiveLiveSources = useMemo<TvBoxLiveSource[]>(() => {
    const rawList =
      activeLiveUrl.trim() && customLiveSources && customLiveSources.length > 0
        ? customLiveSources
        : subscription?.lives || [];
    const deduped: TvBoxLiveSource[] = [];
    const seen = new Set<string>();
    for (const lv of rawList) {
      if (!lv.url || seen.has(lv.url)) continue;
      seen.add(lv.url);
      deduped.push(lv);
    }
    return orderLiveSourcesForDefault(deduped);
  }, [activeLiveUrl, customLiveSources, subscription?.lives]);

  useEffect(() => {
    if (!currentSite) return;
    if (currentSite.capability === 'netdisk') {
      if (!webAccess.loaded && !webAccess.isDesktopClient) return;
      if (!webAccess.canUseWebNetdisk) {
        setVodLoading(false);
        setVodError(null);
        setCategories([]);
        setVodItems([]);
        return;
      }
    }
    let cancelled = false;
    setVodLoading(true);
    setVodError(null);
    setActiveCategoryId('__recommend__');
    setCategories([]);
    setVodItems([]);
    setVodPage(1);
    setVodPageCount(1);

    fetchSiteHome(currentSite)
      .then((payload) => {
        if (cancelled) return;
        setCategories(payload.categories);
        setRecommendCache(payload.recommend);
        if (payload.recommend.length > 0) {
          setVodItems(payload.recommend);
          setVodLoading(false);
        } else if (payload.categories.length > 0 && currentSite.capability !== 'config') {
          const firstCat = payload.categories[0].type_id;
          setActiveCategoryId(firstCat);
          return fetchSiteCategory(currentSite, firstCat, 1).then((catPage) => {
            if (cancelled) return;
            setVodItems(catPage.list);
            setVodPage(catPage.page);
            setVodPageCount(catPage.pageCount);
            setVodLoading(false);
          });
        } else {
          setVodLoading(false);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setVodLoading(false);
        setVodError(toError(err, '加载失败').message);
      });

    return () => {
      cancelled = true;
    };
  }, [currentSite, webAccess.canUseWebNetdisk, webAccess.isDesktopClient, webAccess.loaded]);

  const handleSelectCategory = async (catId: string) => {
    if (!currentSite) return;
    setActiveCategoryId(catId);
    setVodError(null);
    if (catId === '__recommend__') {
      setVodItems(recommendCache);
      setVodPage(1);
      setVodPageCount(1);
      return;
    }

    setVodLoading(true);
    try {
      const pageData = await fetchSiteCategory(currentSite, catId, 1);
      setVodItems(pageData.list);
      setVodPage(pageData.page);
      setVodPageCount(pageData.pageCount);
    } catch (err) {
      setVodError(toError(err, '加载失败').message);
    } finally {
      setVodLoading(false);
    }
  };

  const handleLoadMore = async () => {
    if (!currentSite || activeCategoryId === '__recommend__' || vodLoadingMore) return;
    const nextPg = vodPage + 1;
    setVodLoadingMore(true);
    try {
      const pageData = await fetchSiteCategory(currentSite, activeCategoryId, nextPg);
      if (pageData.list.length > 0) {
        setVodItems((prev) => [...prev, ...pageData.list]);
        setVodPage(nextPg);
        setVodPageCount(pageData.pageCount);
      } else {
        setVodPageCount(vodPage);
      }
    } finally {
      setVodLoadingMore(false);
    }
  };

  useEffect(() => {
    if (route.view !== 'detail' && route.view !== 'play') {
      return;
    }

    const siteKey = route.siteKey || '';
    const vodId = route.vodId || '';
    if (!siteKey || !vodId) return;

    if (vodId.startsWith('msearch::')) {
      const kw = cleanTitleForAggregateSearch(
        route.titleHint || vodId.slice('msearch::'.length)
      );
      navigate({ view: 'search', searchQuery: kw }, { replace: true, fromTab: 'vod' });
      return;
    }

    if (vodId.startsWith('ndpan::')) {
      const panKw = parseAggregatePanFolderId(vodId) || route.titleHint || '';
      if (panKw) {
        navigate(
          { view: 'pan', siteKey, searchQuery: panKw, titleHint: panKw },
          { replace: true, fromTab: route.tab }
        );
        return;
      }
    }

    const compoundKey = `${siteKey}::${vodId}`;
    if (loadedDetailKeyRef.current === compoundKey && activeDetail) {
      return;
    }

    const cachedDirect = directDetailCacheRef.current.get(compoundKey);
    if (cachedDirect) {
      loadedDetailKeyRef.current = compoundKey;
      setActiveDetail(cachedDirect);
      setDetailLoading(false);
      return;
    }

    const isSelfContainedNetdiskId =
      vodId.startsWith('ndshare::') ||
      vodId.startsWith('ndmulti::') ||
      vodId.startsWith('ndhtml::');

    let targetSite = subscription?.sites.find((s) => s.key === siteKey);
    if (!targetSite && isSelfContainedNetdiskId) {
      targetSite = {
        key: siteKey,
        name: siteKey,
        type: 3,
        api: 'csp_PanSou',
        capability: 'netdisk',
      };
    }
    if (!targetSite) return;

    if (targetSite.capability === 'netdisk') {
      if (!webAccess.loaded && !webAccess.isDesktopClient) return;
      if (!webAccess.canUseWebNetdisk) {
        setDetailLoading(false);
        setAppGateContext({ open: true, label: route.titleHint || targetSite.name });
        goBack('vod');
        return;
      }
    }

    let cancelled = false;
    const controller = new AbortController();
    loadedDetailKeyRef.current = compoundKey;
    setDetailLoading(true);

    fetchSiteDetail(targetSite, vodId, controller.signal)
      .then((detail) => {
        if (cancelled) return;
        const resolvedDetail: VodDetail = detail
          ? {
              ...detail,
              vod_id: vodId,
              siteKey: targetSite.key,
              siteName: targetSite.name,
            }
          : {
              vod_id: vodId,
              vod_name: route.titleHint || vodId,
              vod_pic: route.picHint || '',
              siteKey: targetSite.key,
              siteName: targetSite.name,
              playLines: [],
            };
        if (!resolvedDetail.vod_pic && route.picHint) {
          resolvedDetail.vod_pic = route.picHint;
        }
        setActiveDetail(resolvedDetail);
        setDetailLoading(false);
      })
      .catch(() => {
        if (cancelled || controller.signal.aborted) return;
        const fallbackName = route.titleHint || vodId;
        setActiveDetail({
          vod_id: vodId,
          vod_name: fallbackName,
          vod_pic: route.picHint || '',
          siteKey: targetSite.key,
          siteName: targetSite.name,
          playLines: [],
        });
        setDetailLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    detailReloadNonce,
    route.picHint,
    route.siteKey,
    route.titleHint,
    route.view,
    route.vodId,
    subscription,
    webAccess.canUseWebNetdisk,
    webAccess.isDesktopClient,
    webAccess.loaded,
  ]);

  const openAggregatePanFolder = useCallback(
    (siteKey: string, keyword: string, fromTab: TvTab, titleHint?: string, picHint?: string) => {
      const cleanKw = cleanTitleForAggregateSearch(keyword) || keyword.trim();
      if (!cleanKw) return;
      if (!webAccess.canUseWebNetdisk && !webAccess.isDesktopClient) {
        openAppDownloadGate(cleanKw);
        return;
      }
      visitedPanDrivesRef.current.add(`${siteKey}::${cleanKw}`);
      navigate(
        {
          view: 'pan',
          siteKey,
          searchQuery: cleanKw,
          titleHint: titleHint || cleanKw,
          picHint,
        },
        { fromTab }
      );
    },
    [navigate, openAppDownloadGate, webAccess.canUseWebNetdisk, webAccess.isDesktopClient]
  );

  const handleSelectHomePoster = (item: VodItem) => {
    const cleanKw = cleanTitleForAggregateSearch(item.vod_name);
    if (!cleanKw) return;
    if (!subscription) {
      openVodConfigModal(`配置点播源后即可全站搜索并播放「${cleanKw}」`);
      return;
    }
    if (
      item.vod_id.startsWith('ndpan::') ||
      item.vod_tag === 'folder' ||
      isAggregatePanSite(currentSite)
    ) {
      const panKw = parseAggregatePanFolderId(item.vod_id) || cleanKw;
      openAggregatePanFolder(
        item.siteKey || currentSite?.key || 'pan',
        panKw,
        'vod',
        item.vod_name,
        item.vod_pic
      );
      return;
    }
    navigate(
      {
        view: 'search',
        searchQuery: cleanKw,
      },
      { fromTab: 'vod' }
    );
  };

  const handleOpenVodDetail = (item: VodItem) => {
    if (item.vod_id.startsWith('msearch::')) {
      handleSelectHomePoster(item);
      return;
    }
    const sourceTab: TvTab =
      route.view === 'pan' ||
      route.view === 'detail' ||
      route.view === 'play' ||
      route.view === 'admin'
        ? route.tab
        : (route.view as TvTab);
    if (item.vod_id.startsWith('ndpan::') || item.vod_tag === 'folder') {
      const panKw = parseAggregatePanFolderId(item.vod_id) || item.vod_name;
      openAggregatePanFolder(item.siteKey, panKw, sourceTab, item.vod_name, item.vod_pic);
      return;
    }
    navigate(
      {
        view: 'detail',
        siteKey: item.siteKey,
        vodId: item.vod_id,
        titleHint: item.vod_name,
        picHint: item.vod_pic,
      },
      { fromTab: sourceTab }
    );
  };

  const handleOpenDirectDetail = (detail: VodDetail) => {
    const compoundKey = `${detail.siteKey}::${detail.vod_id}`;
    directDetailCacheRef.current.set(compoundKey, detail);
    loadedDetailKeyRef.current = compoundKey;
    setActiveDetail(detail);
    setDetailLoading(false);
    navigate(
      {
        view: 'detail',
        siteKey: detail.siteKey,
        vodId: detail.vod_id,
        titleHint: detail.vod_name,
      },
      { fromTab: 'cloud' }
    );
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (updater.state.modalOpen) return;
      if (appGateContext.open) {
        setAppGateContext({ open: false });
      } else if (qrLoginReq) {
        setQrLoginReq(null);
      } else if (sourcePickerOpen) {
        setSourcePickerOpen(false);
      } else if (configModalOpen) {
        setConfigModalOpen(false);
      } else if (route.view === 'play') {
        setHistoryList(getWatchHistory());
        goBack('vod');
      } else if (route.view === 'detail') {
        goBack(route.tab || 'search');
      } else if (route.view === 'pan') {
        if (route.panProvider && route.siteKey && route.searchQuery) {
          const panKey = `${route.siteKey}::${route.searchQuery}`;
          if (
            visitedPanDrivesRef.current.has(panKey) &&
            typeof window.history.state?.__tvboxIdx === 'number' &&
            window.history.state.__tvboxIdx > 0
          ) {
            goBack(route.tab || 'search');
          } else {
            navigate(
              { view: 'pan', siteKey: route.siteKey, searchQuery: route.searchQuery },
              { replace: true, fromTab: route.tab }
            );
          }
        } else {
          goBack(route.tab || 'search');
        }
      } else if (route.view === 'admin') {
        navigate({ view: 'settings' }, { fromTab: 'settings' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    appGateContext.open,
    configModalOpen,
    goBack,
    navigate,
    qrLoginReq,
    route.panProvider,
    route.searchQuery,
    route.siteKey,
    route.tab,
    route.view,
    sourcePickerOpen,
    updater.state.modalOpen,
  ]);

  const wallpaperBg = subscription?.wallpaper ? formatPosterUrl(subscription.wallpaper) : '';
  const routeDetailCompoundKey =
    (route.view === 'detail' || route.view === 'play') && route.siteKey && route.vodId
      ? `${route.siteKey}::${route.vodId}`
      : '';
  const isActiveDetailMatched = Boolean(
    routeDetailCompoundKey &&
      activeDetail &&
      `${activeDetail.siteKey}::${activeDetail.vod_id}` === routeDetailCompoundKey
  );
  const effectiveDetail = isActiveDetailMatched ? activeDetail : null;
  const effectiveDetailLoading =
    detailLoading || (Boolean(routeDetailCompoundKey) && !isActiveDetailMatched);

  useEffect(() => {
    syncDocumentTitle(route.view, {
      searchQuery: route.searchQuery,
      detailTitle: effectiveDetail?.vod_name || route.titleHint,
    });
  }, [route.view, route.searchQuery, route.titleHint, effectiveDetail?.vod_name]);

  return (
    <div className="tv-app-shell">
      {wallpaperBg && (
        <div
          className="tv-wallpaper-layer"
          style={{ backgroundImage: `url("${wallpaperBg}")` }}
        />
      )}

      <TopNavBar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          if (tab !== route.view) {
            trackEvent('tab_switched', { tab });
          }
          navigate({ view: tab }, { fromTab: tab });
        }}
        currentSite={currentSite}
        totalSites={subscription?.sites.length || 0}
        onOpenSourcePicker={() => setSourcePickerOpen(true)}
        onOpenConfigModal={() => openVodConfigModal()}
        logoUrl={subscription?.logo}
        isDesktopClient={webAccess.isDesktopClient}
        hasAvailableUpdate={updater.hasAvailableUpdate}
        onOpenExternalUrl={(url) => void updater.openExternalUrl(url)}
      />

      <main className="tv-main-viewport">
        {route.view === 'vod' && (
          <HomeVodView
            site={currentSite}
            hasSubscription={Boolean(subscription)}
            categories={categories}
            activeCategoryId={activeCategoryId}
            items={vodItems}
            loading={vodLoading}
            loadingMore={vodLoadingMore}
            hasMore={vodPage < vodPageCount}
            errorMsg={vodError}
            webAccess={webAccess}
            onSelectCategory={(id) => void handleSelectCategory(id)}
            onLoadMore={() => void handleLoadMore()}
            onSelectVod={handleSelectHomePoster}
            onSearchAggregatePan={(kw) => {
              if (!currentSite) return;
              openAggregatePanFolder(currentSite.key, kw, 'vod');
            }}
            onOpenConfig={() => openVodConfigModal()}
            onOpenLiveConfig={() => openLiveConfigModal()}
            onOpenCloudConfig={() => {
              trackEvent('tab_switched', { tab: 'cloud' });
              navigate({ view: 'cloud' }, { fromTab: 'cloud' });
            }}
            onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
          />
        )}

        {route.view === 'live' && (
          <LiveTvView
            liveSources={effectiveLiveSources}
            customLiveUrl={activeLiveUrl}
            onOpenLiveConfig={() => openLiveConfigModal()}
          />
        )}

        {route.view === 'search' && (
          <SearchView
            sites={subscription?.sites || []}
            hasSubscription={Boolean(subscription)}
            initialQuery={route.searchQuery || ''}
            canGoBack={route.tab === 'vod'}
            canUseNetdisk={webAccess.canUseWebNetdisk}
            onBack={() => goBack('vod')}
            onQueryChange={(q) =>
              navigate(
                { view: 'search', searchQuery: q || undefined },
                { replace: true, fromTab: 'search' }
              )
            }
            onSelectVod={handleOpenVodDetail}
            onOpenAppDownloadGate={() => openAppDownloadGate()}
          />
        )}

        {route.view === 'history' && (
          <HistoryView
            historyList={historyList}
            onSelectVod={handleOpenVodDetail}
            onClearHistory={() => {
              clearWatchHistory();
              setHistoryList([]);
            }}
          />
        )}

        {(route.view === 'cloud' || route.view === 'settings') && (
          <CloudSettingsView
            mode={route.view}
            subscription={subscription}
            activeLiveUrl={activeLiveUrl}
            webAccess={webAccess}
            onOpenConfigModal={() => openVodConfigModal()}
            onOpenLiveConfigModal={() => openLiveConfigModal()}
            onClearCustomLiveUrl={handleClearCustomLiveUrl}
            onReloadSubscription={() => {
              if (subscription?.sourceUrl) {
                void handleLoadConfigUrl(subscription.sourceUrl);
              }
            }}
            onClearWatchHistory={() => {
              clearWatchHistory();
              setHistoryList([]);
            }}
            onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
            onOpenDirectDetail={handleOpenDirectDetail}
            onOpenAdminBackdoor={() => navigate({ view: 'admin' }, { fromTab: 'settings' })}
            onSignOut={() => void handleWebSignOut()}
            onRefreshWebAccess={() => void refreshWebAccessStatus()}
            updaterState={updater.state}
            onToggleAutoCheckUpdates={updater.setAutoCheckUpdates}
            onCheckForUpdates={() => void updater.checkForUpdates({ manual: true })}
            onOpenUpdateModal={updater.openModal}
            onOpenAppDataDir={() => void updater.openAppDataDir()}
            onOpenExternalUrl={(url) => void updater.openExternalUrl(url)}
          />
        )}

        {route.view === 'admin' && (
          <AdminBackdoorView
            webAccess={webAccess}
            onSignOut={() => void handleWebSignOut()}
            onBackToSettings={() => navigate({ view: 'settings' }, { fromTab: 'settings' })}
          />
        )}

        {route.view === 'pan' && route.siteKey && route.searchQuery && (
          <AggregatePanView
            siteKey={route.siteKey}
            siteName={
              subscription?.sites.find((s) => s.key === route.siteKey)?.name ||
              (currentSite?.key === route.siteKey ? currentSite.name : route.siteKey)
            }
            keyword={route.searchQuery}
            activeProvider={route.panProvider}
            canUseNetdisk={webAccess.canUseWebNetdisk}
            webAccess={webAccess}
            onSelectDrive={(provider) => {
              visitedPanDrivesRef.current.add(`${route.siteKey}::${route.searchQuery}`);
              navigate(
                {
                  view: 'pan',
                  siteKey: route.siteKey,
                  searchQuery: route.searchQuery,
                  panProvider: provider,
                  titleHint: route.searchQuery,
                },
                { fromTab: route.tab }
              );
            }}
            onSelectResource={(item) => {
              const strictShareId = buildStrictNetdiskShareVodId({
                title: item.title,
                url: item.url,
                provider: item.provider,
              });
              navigate(
                {
                  view: 'detail',
                  siteKey: route.siteKey,
                  vodId: strictShareId,
                  titleHint: item.title,
                  picHint: item.pic,
                },
                { fromTab: route.tab }
              );
            }}
            onBackToDrives={() => {
              const panKey = `${route.siteKey}::${route.searchQuery}`;
              if (
                visitedPanDrivesRef.current.has(panKey) &&
                typeof window.history.state?.__tvboxIdx === 'number' &&
                window.history.state.__tvboxIdx > 0
              ) {
                goBack(route.tab || 'search');
              } else {
                navigate(
                  {
                    view: 'pan',
                    siteKey: route.siteKey,
                    searchQuery: route.searchQuery,
                    titleHint: route.searchQuery,
                  },
                  { replace: true, fromTab: route.tab }
                );
              }
            }}
            onBackExit={() => goBack(route.tab || 'search')}
            onSearchKeyword={(nextKw) => {
              const cleanNext = nextKw.trim();
              if (!cleanNext) return;
              visitedPanDrivesRef.current.add(`${route.siteKey}::${cleanNext}`);
              navigate(
                {
                  view: 'pan',
                  siteKey: route.siteKey,
                  searchQuery: cleanNext,
                  titleHint: cleanNext,
                },
                { replace: true, fromTab: route.tab }
              );
            }}
            onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
          />
        )}

        {route.view === 'detail' && (
          <DetailModalView
            detail={effectiveDetail}
            loading={effectiveDetailLoading}
            canUseNetdisk={webAccess.canUseWebNetdisk}
            historyRecord={
              effectiveDetail
                ? findWatchHistory(
                    effectiveDetail.siteKey,
                    effectiveDetail.vod_id,
                    effectiveDetail.vod_name
                  )
                : undefined
            }
            onPlayEpisode={(lineIndex, episodeIndex, resumeSec = 0) => {
              if (!effectiveDetail) return;
              navigate(
                {
                  view: 'play',
                  siteKey: effectiveDetail.siteKey,
                  vodId: effectiveDetail.vod_id,
                  titleHint: effectiveDetail.vod_name,
                  lineIndex,
                  episodeIndex,
                  resumeSec,
                },
                { fromTab: route.tab }
              );
            }}
            onSearchOtherSites={() => {
              if (!effectiveDetail) return;
              const kw = cleanTitleForAggregateSearch(effectiveDetail.vod_name);
              navigate({ view: 'search', searchQuery: kw }, { fromTab: 'search' });
            }}
            onOpenQrLogin={(provider, pendingPlay) => openOnDemandQrLogin(provider, pendingPlay)}
            onOpenAppDownloadGate={(label) => openAppDownloadGate(label)}
            onBack={() => {
              goBack(route.tab || 'search');
            }}
          />
        )}
      </main>

      {sourcePickerOpen && subscription && (
        <SourcePickerModal
          sites={subscription.sites}
          activeSiteKey={currentSite?.key || ''}
          canUseNetdisk={webAccess.canUseWebNetdisk}
          onSelectSite={(site) => {
            setCurrentSite(site);
            setActiveSiteKey(site.key);
            setSourcePickerOpen(false);
            navigate({ view: 'vod' }, { fromTab: 'vod' });
          }}
          onBlockedNetdisk={(siteName) => {
            setSourcePickerOpen(false);
            openAppDownloadGate(siteName);
          }}
          onOpenConfigModal={() => {
            setSourcePickerOpen(false);
            openVodConfigModal();
          }}
          onClose={() => setSourcePickerOpen(false)}
        />
      )}

      {route.view === 'play' && effectiveDetail && (
        <DualCorePlayer
          detail={effectiveDetail}
          initialLineIndex={route.lineIndex}
          initialEpisodeIndex={route.episodeIndex}
          initialPositionSec={route.resumeSec}
          authRetryNonce={playerAuthRetryNonce}
          subscription={subscription}
          onRouteSelectionChange={(lineIndex, episodeIndex) => {
            navigate(
              {
                view: 'play',
                siteKey: effectiveDetail.siteKey,
                vodId: effectiveDetail.vod_id,
                titleHint: effectiveDetail.vod_name,
                lineIndex,
                episodeIndex,
              },
              { replace: true, fromTab: route.tab }
            );
          }}
          onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
          onOpenAppDownloadGate={(label) => openAppDownloadGate(label)}
          onClose={() => {
            setHistoryList(getWatchHistory());
            goBack('vod');
          }}
          onProgressSaved={() => setHistoryList(getWatchHistory())}
        />
      )}

      {appGateContext.open && (
        <AppDownloadGateModal
          webAccess={webAccess}
          contextLabel={appGateContext.label}
          onClose={() => setAppGateContext({ open: false })}
        />
      )}

      {qrLoginReq && (
        <QrLoginModal
          initialProvider={qrLoginReq.provider}
          singleProvider={true}
          onSuccess={(loggedProvider) => {
            const pending = qrLoginReq.pendingPlay;
            setQrLoginReq(null);

            if (pending && activeDetail) {
              navigate(
                {
                  view: 'play',
                  siteKey: activeDetail.siteKey,
                  vodId: activeDetail.vod_id,
                  titleHint: activeDetail.vod_name,
                  lineIndex: pending.lineIndex,
                  episodeIndex: pending.episodeIndex,
                  resumeSec: pending.resumeSec || 0,
                },
                { fromTab: route.tab }
              );
              return;
            }

            if (route.view === 'play') {
              setPlayerAuthRetryNonce((n) => n + 1);
              return;
            }

            if (route.view === 'detail' && loggedProvider === 'baidu') {
              loadedDetailKeyRef.current = '';
              setDetailReloadNonce((n) => n + 1);
            }
          }}
          onClose={() => setQrLoginReq(null)}
        />
      )}

      {updater.state.modalOpen && (
        <UpdateModal
          state={updater.state}
          onClose={updater.closeModal}
          onCancel={updater.cancelActiveOperation}
          onSkipVersion={updater.skipCurrentUpdate}
          onRemindLater={updater.remindLater}
          onInstallUpdate={() => void updater.installAvailableUpdate()}
          onRelaunchNow={() => void updater.relaunchNow()}
          onOpenDownloadPage={() => void updater.openDownloadPage()}
        />
      )}

      {configModalOpen && (
        <ConfigModal
          mode={configModalMode}
          initialUrl={
            configModalMode === 'live'
              ? activeLiveUrl
              : subscription?.sourceUrl || getActiveSubUrl()
          }
          savedSubs={configModalMode === 'live' ? savedLiveUrls : savedSubs}
          multiRepos={configModalMode === 'live' ? null : multiRepos}
          loading={configLoading}
          errorMsg={configError}
          hintText={configModalHint}
          canClose={true}
          onSubmitUrl={(url) => {
            if (configModalMode === 'live') {
              void handleSaveLiveUrl(url);
            } else {
              void handleLoadConfigUrl(url);
            }
          }}
          onDeleteSaved={(url) => {
            if (configModalMode === 'live') {
              setSavedLiveUrls(removeSavedLiveUrl(url));
              if (activeLiveUrl === url) {
                setActiveLiveUrlState('');
                setCustomLiveSources(null);
              }
            } else {
              setSavedSubs(removeSavedSubscription(url));
            }
          }}
          onClearActive={
            configModalMode === 'live'
              ? () => {
                  handleClearCustomLiveUrl();
                  setConfigModalOpen(false);
                }
              : undefined
          }
          onClose={() => {
            setConfigModalOpen(false);
            setConfigModalHint(null);
          }}
        />
      )}
    </div>
  );
};
