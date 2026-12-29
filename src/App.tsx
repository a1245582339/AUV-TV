import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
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
import { CategoryHubView } from './components/CategoryHubView';
import { CloudSettingsView } from './components/CloudSettingsView';
import { ConfigModal } from './components/ConfigModal';
import {
  DetailModalView,
  type DetailSavedSelection,
  type PendingPlayAfterLogin,
} from './components/DetailModalView';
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
  cleanupNetdiskTempCache,
  isAggregatePanSite,
  parseAggregatePanFolderId,
  registerSubscriptionNetdiskSites,
} from './engine/adapters/netdiskAdapter';
import {
  loadSubscriptionFromUrl,
  resolveAutoSubscriptionFromUrl,
} from './engine/configLoader';
import { orderLiveSourcesForDefault, resolveCustomLiveUrl } from './engine/liveEngine';
import {
  checkFollowedSeriesUpdates,
  type FollowUpdateNotice,
} from './engine/followChecker';
import {
  appendCategoryPageItems,
  buildCategorySiteEntries,
  CATEGORY_FALLBACK_RECOMMEND_ID,
  normalizeSiteCategories,
  pickDefaultCategorySite,
  pickInitialCategoryId,
} from './engine/categoryCatalog';
import {
  buildOfflinePlaybackDetail,
  desktopOfflineCacheManager,
  type OfflineCacheEntry,
} from './engine/desktopOfflineCache';
import {
  fetchSiteCategory,
  fetchSiteDetail,
  fetchSiteHome,
  matchRelayEpisodeIndex,
  matchRelayLineIndex,
  resolveCrossSourceRelayPlayback,
} from './engine/spiderRouter';
import { DualCorePlayer } from './player/DualCorePlayer';
import { useAppRouter } from './router/appRouter';
import {
  type FollowSeriesItem,
  getFollowedSeries,
  markFollowUpdateRead,
} from './storage/followStore';
import {
  addSearchKeyword,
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
  removeWatchHistoryItem,
  saveWatchProgress,
  setActiveLiveUrl,
  setActiveSiteKey,
  setActiveSubUrl,
  upsertSavedLiveUrl,
  upsertSavedSubscription,
} from './storage/localStore';
import {
  type AppliedSyncDiff,
  type ClassifiedNetdiskSyncError,
  disconnectSync,
  hasLinkedOtherDevices,
  installE2eeSyncLifecycle,
  normalizeSyncSourceUrl,
  SYNC_ERROR_EVENT,
} from './sync/e2eeSync';
import {
  clearAllPageCaches,
  getRouteScroll,
  isSubscriptionCacheFresh,
  markSubscriptionCacheFresh,
  readSiteCategoryCache,
  readSiteHomeCache,
  readVodDetailCache,
  readVodDetailCacheByTitle,
  saveRouteScroll,
  writeSiteCategoryCache,
  writeSiteHomeCache,
  writeVodDetailCache,
} from './storage/pageCache';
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
import { normalizeMediaTitle } from './utils/mediaTitle';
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

function pickDefaultSiteFromList(sites: TvBoxSite[], preferredKey?: string): TvBoxSite | null {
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
}

interface InitialBootHydration {
  subscription: TvBoxSubscription | null;
  site: TvBoxSite;
  categories: VodCategory[];
  recommend: VodItem[];
  activeCategoryId: string;
  vodItems: VodItem[];
  vodPage: number;
  vodPageCount: number;
}

function hydrateInitialBootState(): InitialBootHydration {
  const savedUrl = getActiveSubUrl();
  const cachedSub = savedUrl ? getCachedSubscriptionPayload(savedUrl) : null;
  let bootSite: TvBoxSite = DEFAULT_DOUBAN_HOME_SITE;

  if (cachedSub) {
    setActiveSubscriptionHosts(cachedSub.hosts);
    setActiveSubscriptionSpider(cachedSub.spider);
    registerSubscriptionNetdiskSites(cachedSub.sites);
    registerSubscriptionVodSites(cachedSub.sites);
    bootSite =
      pickDefaultSiteFromList(cachedSub.sites, getActiveSiteKey()) || DEFAULT_DOUBAN_HOME_SITE;
  }

  const subScope = cachedSub?.sourceUrl || savedUrl || '';
  const cachedHome = readSiteHomeCache(subScope, bootSite.key);
  if (cachedHome) {
    const targetCat = cachedHome.data.activeCategoryId || '__recommend__';
    if (targetCat !== '__recommend__') {
      const cachedCat = readSiteCategoryCache(subScope, bootSite.key, targetCat);
      if (cachedCat && cachedCat.data.list.length > 0) {
        return {
          subscription: cachedSub,
          site: bootSite,
          categories: cachedHome.data.categories,
          recommend: cachedHome.data.recommend,
          activeCategoryId: targetCat,
          vodItems: cachedCat.data.list,
          vodPage: cachedCat.data.page,
          vodPageCount: cachedCat.data.pageCount,
        };
      }
    }
    return {
      subscription: cachedSub,
      site: bootSite,
      categories: cachedHome.data.categories,
      recommend: cachedHome.data.recommend,
      activeCategoryId: '__recommend__',
      vodItems: cachedHome.data.recommend,
      vodPage: 1,
      vodPageCount: 1,
    };
  }

  return {
    subscription: cachedSub,
    site: bootSite,
    categories: [],
    recommend: [],
    activeCategoryId: '__recommend__',
    vodItems: [],
    vodPage: 1,
    vodPageCount: 1,
  };
}

export const App: React.FC = () => {
  const { route, navigate, goBack } = useAppRouter();
  const activeTab: TvTab = route.tab;

  const [bootHydration] = useState<InitialBootHydration>(hydrateInitialBootState);
  const [runtimeReady, setRuntimeReady] = useState(false);

  const [subscription, setSubscription] = useState<TvBoxSubscription | null>(
    bootHydration.subscription
  );
  const [savedSubs, setSavedSubs] = useState<SavedSubRecord[]>(getSavedSubscriptions);
  const [activeLiveUrl, setActiveLiveUrlState] = useState<string>(getActiveLiveUrl);
  const [customLiveSources, setCustomLiveSources] = useState<TvBoxLiveSource[] | null>(() =>
    getCachedCustomLiveSources(getActiveLiveUrl())
  );
  const [savedLiveUrls, setSavedLiveUrls] = useState<SavedSubRecord[]>(getSavedLiveUrls);
  const [multiRepos, setMultiRepos] = useState<MultiRepoEntry[] | null>(null);

  const webAccess = useWebAccess();
  const updater = useDesktopUpdater({ isDesktopClient: webAccess.isDesktopClient });
  const [offlinePlayback, setOfflinePlayback] = useState<{
    detail: VodDetail;
    entryId: string;
    episodeIndex: number;
    startSec: number;
  } | null>(null);

  useEffect(() => {
    desktopOfflineCacheManager.setSubscription(subscription);
  }, [subscription]);

  const handleOpenOfflineEpisode = useCallback((entry: OfflineCacheEntry) => {
    const snap = desktopOfflineCacheManager.getSnapshot();
    const { detail: offlineDetail, episodeIndex } = buildOfflinePlaybackDetail(entry, snap.entries);
    setOfflinePlayback({
      detail: offlineDetail,
      entryId: entry.entryId,
      episodeIndex,
      startSec: entry.lastPositionMs > 2000 ? entry.lastPositionMs / 1000 : 0,
    });
  }, []);

  const handleOpenOfflineSeriesDetail = useCallback(
    (entry: OfflineCacheEntry) => {
      setOfflinePlayback(null);
      const siteKey = (entry.siteKey || '').trim();
      const vodId = (entry.vodId || '').trim();
      const siteExists =
        Boolean(siteKey) &&
        (vodId.startsWith('ndshare::') ||
          Boolean(subscription?.sites.some((s) => s.key === siteKey)));
      if (siteExists && vodId && !vodId.startsWith('offline::')) {
        navigate(
          {
            view: 'detail',
            siteKey,
            vodId,
            titleHint: entry.vodName,
            picHint: entry.vodPic || undefined,
          },
          { fromTab: 'settings' }
        );
        return;
      }
      const kw = cleanTitleForAggregateSearch(entry.vodName || '').trim() || entry.vodName.trim();
      if (kw) {
        addSearchKeyword(kw);
        navigate({ view: 'search', searchQuery: kw }, { fromTab: 'search', searchOriginTab: 'settings' });
      }
    },
    [navigate, subscription]
  );
  const [appGateContext, setAppGateContext] = useState<{ open: boolean; label?: string }>({
    open: false,
  });
  const [syncErrorToast, setSyncErrorToast] = useState<ClassifiedNetdiskSyncError | null>(null);
  const syncErrorToastTimerRef = useRef<number | null>(null);
  const appOpenedTrackedRef = useRef(false);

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
    if (!appOpenedTrackedRef.current) {
      appOpenedTrackedRef.current = true;
      trackEvent('app_opened', {
        has_subscription: Boolean(bootHydration.subscription || getActiveSubUrl()),
      });
    }
  }, [bootHydration.subscription, webAccess.isDesktopClient]);

  // Never auto-open ConfigModal on cold start — show cached content or Douban trending home immediately
  const [configModalOpen, setConfigModalOpen] = useState<boolean>(false);
  const [configModalMode, setConfigModalMode] = useState<'vod' | 'live'>('vod');
  const [configModalHint, setConfigModalHint] = useState<string | null>(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [pendingSourceDisconnectAction, setPendingSourceDisconnectAction] = useState<
    (() => void) | null
  >(null);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [sourcePickerTarget, setSourcePickerTarget] = useState<'vod' | 'category'>('vod');
  const [siteHealthVersion, setSiteHealthVersion] = useState(0);
  const [qrLoginReq, setQrLoginReq] = useState<QrLoginRequestState | null>(null);
  const [playerAuthRetryNonce, setPlayerAuthRetryNonce] = useState(0);

  const [currentSite, setCurrentSite] = useState<TvBoxSite | null>(bootHydration.site);
  const [categories, setCategories] = useState<VodCategory[]>(bootHydration.categories);
  const [recommendCache, setRecommendCache] = useState<VodItem[]>(bootHydration.recommend);
  const [activeCategoryId, setActiveCategoryId] = useState<string>(bootHydration.activeCategoryId);
  const [vodItems, setVodItems] = useState<VodItem[]>(bootHydration.vodItems);
  const [vodPage, setVodPage] = useState(bootHydration.vodPage);
  const [vodPageCount, setVodPageCount] = useState(bootHydration.vodPageCount);
  const [vodLoading, setVodLoading] = useState<boolean>(
    () => bootHydration.vodItems.length === 0 && bootHydration.site.capability !== 'config'
  );
  const [vodRefreshing, setVodRefreshing] = useState(false);
  const [vodLoadingMore, setVodLoadingMore] = useState(false);
  const [vodError, setVodError] = useState<string | null>(null);
  const [homeRefreshNonce, setHomeRefreshNonce] = useState(0);
  const lastHandledHomeRefreshRef = useRef(0);
  const categoryReqSeqRef = useRef(0);
  const mainViewportRef = useRef<HTMLElement | null>(null);

  // Dedicated "分类" (Category Hub) state — independent from Home's hero/recommend state
  const [catSiteKey, setCatSiteKey] = useState<string>('');
  const [catCategories, setCatCategories] = useState<VodCategory[]>([]);
  const [catRecommendCache, setCatRecommendCache] = useState<VodItem[]>([]);
  const [catActiveId, setCatActiveId] = useState<string>('');
  const [catItems, setCatItems] = useState<VodItem[]>([]);
  const [catPage, setCatPage] = useState(1);
  const [catPageCount, setCatPageCount] = useState(1);
  const [catLoading, setCatLoading] = useState(false);
  const [catRefreshing, setCatRefreshing] = useState(false);
  const [catLoadingMore, setCatLoadingMore] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [catRefreshNonce, setCatRefreshNonce] = useState(0);
  const lastHandledCatRefreshRef = useRef(0);
  const catActiveIdRef = useRef('');
  catActiveIdRef.current = catActiveId;
  const catHubReqSeqRef = useRef(0);

  const [activeDetail, setActiveDetail] = useState<VodDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailReloadNonce, setDetailReloadNonce] = useState(0);
  const directDetailCacheRef = useRef<Map<string, VodDetail>>(new Map());
  const detailSelectionMapRef = useRef<Map<string, DetailSavedSelection>>(new Map());
  const rememberDetailSelection = useCallback(
    (siteKey: string, vodId: string, lineIndex: number, episodeIndex: number | null) => {
      if (!siteKey || !vodId) return;
      const key = `${siteKey}::${vodId}`;
      const map = detailSelectionMapRef.current;
      if (map.size >= 64 && !map.has(key)) {
        const oldest = map.keys().next().value;
        if (oldest) map.delete(oldest);
      }
      map.set(key, { lineIndex, episodeIndex });
    },
    []
  );
  const loadedDetailKeyRef = useRef<string>('');
  const visitedPanDrivesRef = useRef<Set<string>>(new Set());

  const [historyList, setHistoryList] = useState<WatchHistoryItem[]>(getWatchHistory);
  const [followedList, setFollowedList] = useState<FollowSeriesItem[]>(getFollowedSeries);
  const [followBannerNotice, setFollowBannerNotice] = useState<FollowUpdateNotice | null>(null);
  const [dismissedFollowKeys, setDismissedFollowKeys] = useState<Set<string>>(() => new Set());
  const [playerRelayState, setPlayerRelayState] = useState<{
    resolving: boolean;
    error: string | null;
    item: WatchHistoryItem;
  } | null>(null);
  const relayAbortRef = useRef<AbortController | null>(null);
  const startupNetdiskCleanupRanRef = useRef(false);
  const subCacheScope = subscription?.sourceUrl || getActiveSubUrl() || '';
  const availableSiteKeys = useMemo(
    () => new Set((subscription?.sites || []).map((s) => s.key)),
    [subscription?.sites]
  );

  useEffect(() => {
    const onHealthUpdated = () => setSiteHealthVersion((v) => v + 1);
    window.addEventListener('tvbox-site-health-updated', onHealthUpdated);
    return () => window.removeEventListener('tvbox-site-health-updated', onHealthUpdated);
  }, []);

  const categorySiteCatalog = useMemo(
    () =>
      buildCategorySiteEntries(subscription?.sites || [], DEFAULT_DOUBAN_HOME_SITE, {
        canUseNetdisk: webAccess.canUseWebNetdisk,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [subscription?.sites, webAccess.canUseWebNetdisk, siteHealthVersion]
  );

  const activeCategorySite = useMemo(
    () =>
      pickDefaultCategorySite({
        orderedSites: categorySiteCatalog.sites,
        preferredSiteKey: catSiteKey,
        homeSiteKey: currentSite?.key,
        canUseNetdisk: webAccess.canUseWebNetdisk,
        fallbackDoubanSite: DEFAULT_DOUBAN_HOME_SITE,
      }),
    [categorySiteCatalog.sites, catSiteKey, currentSite?.key, webAccess.canUseWebNetdisk]
  );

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
    (sites: TvBoxSite[], preferredKey?: string): TvBoxSite | null =>
      pickDefaultSiteFromList(sites, preferredKey),
    []
  );

  const applySubscription = useCallback(
    (sub: TvBoxSubscription, preferredSiteKey?: string, options: { silent?: boolean } = {}) => {
      setSubscription(sub);
      setActiveSubscriptionHosts(sub.hosts);
      setActiveSubscriptionSpider(sub.spider);
      registerSubscriptionNetdiskSites(sub.sites);
      registerSubscriptionVodSites(sub.sites);
      const desiredKey = preferredSiteKey || getActiveSiteKey();
      const nextSite = pickDefaultSite(sub.sites, desiredKey) || DEFAULT_DOUBAN_HOME_SITE;
      if (options.silent) {
        setCurrentSite((prev) => {
          if (prev && prev.key === nextSite.key && prev.api === nextSite.api) {
            return prev;
          }
          return nextSite;
        });
      } else {
        setCurrentSite(nextSite);
        setCatSiteKey('');
        setCatActiveId('');
        setCatCategories([]);
        setCatItems([]);
      }
      if (nextSite.key !== DEFAULT_DOUBAN_HOME_SITE.key) {
        setActiveSiteKey(nextSite.key);
      }
    },
    [pickDefaultSite]
  );

  useEffect(() => {
    void refreshWebAccessStatus();
    void Promise.all([resolveProxyBase(), ensureCoreWasm()]).then(() => {
      setRuntimeReady(true);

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
      if (!savedUrl) return;

      const cached = getCachedSubscriptionPayload(savedUrl);
      if (!cached) {
        void resolveAutoSubscriptionFromUrl(savedUrl)
          .then((resolved) => {
            if (!resolved) return;
            cacheSubscriptionPayload(savedUrl, resolved.subscription);
            markSubscriptionCacheFresh(savedUrl);
            if (resolved.activeUrl !== savedUrl) {
              cacheSubscriptionPayload(resolved.activeUrl, resolved.subscription);
              markSubscriptionCacheFresh(resolved.activeUrl);
              setActiveSubUrl(resolved.activeUrl, { fromSync: true });
              setSavedSubs(upsertSavedSubscription(resolved.activeUrl, resolved.repoName));
            }
            applySubscription(resolved.subscription);
          })
          .catch(() => {});
      } else if (!isSubscriptionCacheFresh(savedUrl)) {
        // Stale-while-revalidate: refresh subscription config silently in the background
        void resolveAutoSubscriptionFromUrl(savedUrl)
          .then((resolved) => {
            if (!resolved) return;
            cacheSubscriptionPayload(savedUrl, resolved.subscription);
            markSubscriptionCacheFresh(savedUrl);
            if (resolved.activeUrl !== savedUrl) {
              cacheSubscriptionPayload(resolved.activeUrl, resolved.subscription);
              markSubscriptionCacheFresh(resolved.activeUrl);
            }
            applySubscription(resolved.subscription, undefined, { silent: true });
          })
          .catch(() => {
            // Keep cached subscription silently when offline/unreachable
          });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Install Local-First E2EE sync lifecycle & reactively apply synced subscriptions/history/follows
  useEffect(() => {
    const uninstall = installE2eeSyncLifecycle();
    const refreshHistory = () => setHistoryList(getWatchHistory());
    const refreshFollows = () => setFollowedList(getFollowedSeries());
    const onSyncApplied = (ev: Event) => {
      const diff = (ev as CustomEvent<AppliedSyncDiff>).detail;
      setHistoryList(getWatchHistory());
      setFollowedList(getFollowedSeries());
      setSavedSubs(getSavedSubscriptions());
      setSavedLiveUrls(getSavedLiveUrls());

      if (diff?.vodUrlChangedTo !== undefined) {
        const syncedVodUrl = diff.vodUrlChangedTo.trim();
        if (!syncedVodUrl) {
          setSubscription(null);
          setActiveSubscriptionHosts([]);
          setActiveSubscriptionSpider(undefined);
          registerSubscriptionNetdiskSites([]);
          registerSubscriptionVodSites([]);
          setCurrentSite(DEFAULT_DOUBAN_HOME_SITE);
        } else {
          void resolveAutoSubscriptionFromUrl(syncedVodUrl)
            .then((resolved) => {
              if (!resolved) return;
              cacheSubscriptionPayload(syncedVodUrl, resolved.subscription);
              markSubscriptionCacheFresh(syncedVodUrl);
              if (resolved.activeUrl !== syncedVodUrl) {
                cacheSubscriptionPayload(resolved.activeUrl, resolved.subscription);
                markSubscriptionCacheFresh(resolved.activeUrl);
                setSavedSubs(upsertSavedSubscription(resolved.activeUrl, resolved.repoName));
              }
              applySubscription(resolved.subscription);
            })
            .catch(() => {});
        }
      }
      if (diff?.liveUrlChangedTo !== undefined) {
        const nextLive = diff.liveUrlChangedTo;
        setActiveLiveUrlState(nextLive);
        if (!nextLive) {
          setCustomLiveSources(null);
        } else {
          void resolveCustomLiveUrl(nextLive)
            .then(({ sources }) => {
              cacheCustomLiveSources(nextLive, sources);
              setCustomLiveSources(sources);
            })
            .catch(() => {});
        }
      }
    };

    const onSyncError = (ev: Event) => {
      const detail = (ev as CustomEvent<ClassifiedNetdiskSyncError>).detail;
      if (!detail?.message) return;
      setSyncErrorToast(detail);
      if (syncErrorToastTimerRef.current !== null) {
        window.clearTimeout(syncErrorToastTimerRef.current);
      }
      syncErrorToastTimerRef.current = window.setTimeout(() => {
        setSyncErrorToast(null);
        syncErrorToastTimerRef.current = null;
      }, 5000);
    };

    window.addEventListener('tvbox-history-updated', refreshHistory);
    window.addEventListener('tvbox-follows-updated', refreshFollows);
    window.addEventListener('tvbox-sync-state-applied', onSyncApplied);
    window.addEventListener(SYNC_ERROR_EVENT, onSyncError);
    return () => {
      uninstall();
      if (syncErrorToastTimerRef.current !== null) {
        window.clearTimeout(syncErrorToastTimerRef.current);
        syncErrorToastTimerRef.current = null;
      }
      window.removeEventListener('tvbox-history-updated', refreshHistory);
      window.removeEventListener('tvbox-follows-updated', refreshFollows);
      window.removeEventListener('tvbox-sync-state-applied', onSyncApplied);
      window.removeEventListener(SYNC_ERROR_EVENT, onSyncError);
    };
  }, [applySubscription]);

  useEffect(() => {
    if (!runtimeReady || startupNetdiskCleanupRanRef.current) return;
    if (!webAccess.canUseWebNetdisk && !webAccess.isDesktopClient) return;
    startupNetdiskCleanupRanRef.current = true;
    void cleanupNetdiskTempCache({ keepActive: true }).catch(() => {});
  }, [runtimeReady, webAccess.canUseWebNetdisk, webAccess.isDesktopClient]);

  // Delay 2s after boot, then quietly check followed series for genuine new episodes in background (max 4 healthy sites)
  useEffect(() => {
    if (!runtimeReady || !subscription || subscription.sites.length === 0) {
      return;
    }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      void checkFollowedSeriesUpdates(subscription.sites, {
        maxSitesPerItem: 4,
        signal: ac.signal,
      }).then((notices) => {
        if (ac.signal.aborted || notices.length === 0) return;
        setFollowedList(getFollowedSeries());
        const firstVisible = notices.find(
          (n) => !dismissedFollowKeys.has(`${n.normKey}:${n.latestEpisodeCount}`)
        );
        if (firstVisible) {
          setFollowBannerNotice(firstVisible);
        }
      });
    }, 2000);

    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtimeReady, subscription?.sourceUrl, subscription?.sites.length]);

  const handleRelayHistoryItem = useCallback(
    async (item: WatchHistoryItem) => {
      relayAbortRef.current?.abort();
      setPlayerRelayState(null);

      const sites = subscription?.sites || [];
      const fromTab: TvTab = route.view === 'history' ? 'history' : 'vod';
      const resumeSec = Math.max(0, Math.floor(item.positionSec || 0));
      const compoundKey = item.siteKey && item.vod_id ? `${item.siteKey}::${item.vod_id}` : '';

      // Tier 0 (0 ms): Instant open from in-memory or persisted detail cache (exact key OR normalized title)
      const cachedDetail =
        (compoundKey
          ? directDetailCacheRef.current.get(compoundKey) ||
            readVodDetailCache(item.siteKey, item.vod_id)?.data
          : null) ||
        readVodDetailCacheByTitle(item.vod_name)?.data ||
        null;
      if (cachedDetail && cachedDetail.playLines.length > 0) {
        const matchedLineIdx = matchRelayLineIndex(
          cachedDetail.playLines,
          item.lineIndex,
          item.lineName
        );
        const chosenLine = cachedDetail.playLines[matchedLineIdx];
        if (chosenLine && chosenLine.episodes.length > 0) {
          const detailWithPic: VodDetail = {
            ...cachedDetail,
            vod_pic: cachedDetail.vod_pic || item.vod_pic || '',
          };
          const epIdx = matchRelayEpisodeIndex(
            chosenLine.episodes,
            item.episodeIndex,
            item.episodeName
          );
          const resolvedCompoundKey = `${detailWithPic.siteKey}::${detailWithPic.vod_id}`;
          directDetailCacheRef.current.set(resolvedCompoundKey, detailWithPic);
          loadedDetailKeyRef.current = resolvedCompoundKey;
          setActiveDetail(detailWithPic);
          setDetailLoading(false);
          navigate(
            {
              view: 'play',
              siteKey: detailWithPic.siteKey,
              vodId: detailWithPic.vod_id,
              titleHint: detailWithPic.vod_name,
              lineIndex: matchedLineIdx,
              episodeIndex: epIdx,
              resumeSec,
            },
            { fromTab, replace: route.view === 'play' }
          );
          return;
        }
      }

      // Tier 1 (0 ms): Instant direct play from saved/synced `episodeUrl` + silent background detail hydration
      const savedEpisodeUrl = (item.episodeUrl || '').trim();
      if (savedEpisodeUrl) {
        const inferredCloud: 'quark' | 'uc' | 'baidu' | 'ali' | 'pan123' | undefined =
          savedEpisodeUrl.startsWith('nd:quark:') || savedEpisodeUrl.startsWith('quark')
            ? 'quark'
            : savedEpisodeUrl.startsWith('nd:uc:')
              ? 'uc'
              : savedEpisodeUrl.startsWith('nd:baidu:')
                ? 'baidu'
                : savedEpisodeUrl.startsWith('nd:ali:')
                  ? 'ali'
                  : savedEpisodeUrl.startsWith('nd:pan123:')
                    ? 'pan123'
                    : undefined;
        const effectiveLineSiteKey = (item.lineSiteKey || item.siteKey || '').trim();
        const syntheticDetail: VodDetail = {
          vod_id: item.vod_id,
          vod_name: item.vod_name,
          vod_pic: item.vod_pic || '',
          siteKey: item.siteKey,
          siteName: item.siteName,
          playLines: [
            {
              name: item.lineName || '默认线路',
              siteKey: effectiveLineSiteKey || item.siteKey,
              siteName: item.siteName,
              cloudProvider: inferredCloud,
              episodes: [
                {
                  name: item.episodeName || `第${item.episodeIndex + 1}集`,
                  url: savedEpisodeUrl,
                  netdiskType: inferredCloud,
                },
              ],
            },
          ],
        };
        if (compoundKey) {
          directDetailCacheRef.current.set(compoundKey, syntheticDetail);
          loadedDetailKeyRef.current = compoundKey;
        }
        setActiveDetail(syntheticDetail);
        setDetailLoading(false);
        navigate(
          {
            view: 'play',
            siteKey: syntheticDetail.siteKey,
            vodId: syntheticDetail.vod_id,
            titleHint: syntheticDetail.vod_name,
            lineIndex: 0,
            episodeIndex: 0,
            resumeSec,
          },
          { fromTab, replace: route.view === 'play' }
        );

        // Silently hydrate full episode list & alternate lines in background without interrupting playback
        const isSelfContainedNetdiskId =
          item.vod_id.startsWith('ndshare::') ||
          item.vod_id.startsWith('ndmulti::') ||
          item.vod_id.startsWith('ndhtml::');
        const bgSite =
          sites.find((s) => s.key === item.siteKey && s.capability !== 'config' && s.capability !== 'notice') ||
          (isSelfContainedNetdiskId
            ? ({
                key: item.siteKey || 'pansou',
                name: item.siteName || item.siteKey || '网盘资源',
                type: 3,
                api: 'csp_PanSou',
                capability: 'netdisk',
              } as TvBoxSite)
            : undefined);
        if (bgSite && item.vod_id) {
          const bgCtrl = new AbortController();
          const bgTimer = window.setTimeout(() => bgCtrl.abort(), 10_000);
          void fetchSiteDetail(bgSite, item.vod_id, bgCtrl.signal)
            .then((fullDetail) => {
              window.clearTimeout(bgTimer);
              if (!fullDetail || fullDetail.playLines.length === 0) return;
              const hydrated: VodDetail = {
                ...fullDetail,
                vod_id: item.vod_id,
                vod_pic: fullDetail.vod_pic || item.vod_pic || '',
                siteKey: bgSite.key,
                siteName: bgSite.name,
              };
              const hydratedLineIdx = matchRelayLineIndex(
                hydrated.playLines,
                item.lineIndex,
                item.lineName
              );
              const hydratedLine = hydrated.playLines[hydratedLineIdx];
              const hydratedEpIdx = hydratedLine
                ? matchRelayEpisodeIndex(hydratedLine.episodes, item.episodeIndex, item.episodeName)
                : 0;
              directDetailCacheRef.current.set(compoundKey, hydrated);
              writeVodDetailCache(bgSite.key, item.vod_id, hydrated);
              if (loadedDetailKeyRef.current === compoundKey) {
                setActiveDetail(hydrated);
                // Keep route line/episode indices synced if the exact episode URL matches (zero player restart)
                if (hydratedLine?.episodes[hydratedEpIdx]?.url === savedEpisodeUrl) {
                  navigate(
                    {
                      view: 'play',
                      siteKey: hydrated.siteKey,
                      vodId: hydrated.vod_id,
                      titleHint: hydrated.vod_name,
                      lineIndex: hydratedLineIdx,
                      episodeIndex: hydratedEpIdx,
                      resumeSec,
                    },
                    { replace: true, fromTab }
                  );
                }
              }
            })
            .catch(() => {
              window.clearTimeout(bgTimer);
            });
        }
        return;
      }

      if (sites.length === 0) {
        openVodConfigModal(`配置点播源后即可继续观看《${item.vod_name}》`);
        return;
      }

      // Tier 2 (0 ms navigation — ZERO blocking "正在打开..." popup on Home!):
      // Jump straight into DualCorePlayer with title/episode metadata and resolve the source in-place.
      const placeholderSiteKey = item.siteKey || '__relay__';
      const placeholderVodId =
        item.vod_id || `relay::${normalizeMediaTitle(item.vod_name) || 'item'}`;
      const placeholderKey = `${placeholderSiteKey}::${placeholderVodId}`;
      const placeholderDetail: VodDetail = {
        vod_id: placeholderVodId,
        vod_name: item.vod_name,
        vod_pic: item.vod_pic || '',
        siteKey: placeholderSiteKey,
        siteName: item.siteName || '',
        playLines: [],
      };
      const ac = new AbortController();
      relayAbortRef.current = ac;
      loadedDetailKeyRef.current = placeholderKey;
      setActiveDetail(placeholderDetail);
      setDetailLoading(false);
      setPlayerRelayState({ resolving: true, error: null, item });
      navigate(
        {
          view: 'play',
          siteKey: placeholderSiteKey,
          vodId: placeholderVodId,
          titleHint: item.vod_name,
          lineIndex: 0,
          episodeIndex: 0,
          resumeSec,
        },
        { fromTab, replace: route.view === 'play' }
      );

      try {
        const resolved = await resolveCrossSourceRelayPlayback({
          title: item.vod_name,
          siteKey: item.siteKey,
          vodId: item.vod_id,
          lineIndex: item.lineIndex,
          lineName: item.lineName,
          episodeIndex: item.episodeIndex,
          episodeName: item.episodeName,
          positionSec: item.positionSec,
          poster: item.vod_pic,
          sites,
          allowNetdisk: webAccess.canUseWebNetdisk,
          signal: ac.signal,
        });
        if (ac.signal.aborted) return;

        if (resolved) {
          const resolvedKey = `${resolved.detail.siteKey}::${resolved.detail.vod_id}`;
          directDetailCacheRef.current.set(resolvedKey, resolved.detail);
          writeVodDetailCache(resolved.detail.siteKey, resolved.detail.vod_id, resolved.detail);
          const resolvedLine = resolved.detail.playLines[resolved.lineIndex];
          const resolvedEp = resolvedLine?.episodes[resolved.episodeIndex];
          if (resolvedLine && resolvedEp?.url) {
            // Persist resolved episodeUrl back to local history (keeping exact positionSec) so next open is 0ms Tier 0/1
            saveWatchProgress({
              vod_id: resolved.detail.vod_id,
              vod_name: resolved.detail.vod_name,
              vod_pic: resolved.detail.vod_pic || item.vod_pic || '',
              siteKey: resolved.detail.siteKey,
              siteName: resolved.detail.siteName,
              lineSiteKey: resolvedLine.siteKey || resolved.detail.siteKey,
              lineIndex: resolved.lineIndex,
              lineName: resolvedLine.name,
              episodeIndex: resolved.episodeIndex,
              episodeName: resolvedEp.name,
              episodeUrl: resolvedEp.url,
              positionSec: resumeSec,
              durationSec: Math.max(0, Math.floor(item.durationSec || 0)),
            });
            setHistoryList(getWatchHistory());
          }
          loadedDetailKeyRef.current = resolvedKey;
          setActiveDetail(resolved.detail);
          setDetailLoading(false);
          setPlayerRelayState(null);
          navigate(
            {
              view: 'play',
              siteKey: resolved.detail.siteKey,
              vodId: resolved.detail.vod_id,
              titleHint: resolved.detail.vod_name,
              lineIndex: resolved.lineIndex,
              episodeIndex: resolved.episodeIndex,
              resumeSec: resolved.resumeSec,
            },
            { replace: true, fromTab }
          );
          return;
        }

        setPlayerRelayState({
          resolving: false,
          error: '未找到可用的续播片源，可重试或搜索其他源继续观看',
          item,
        });
      } catch {
        if (!ac.signal.aborted) {
          setPlayerRelayState({
            resolving: false,
            error: '续播片源定位失败，可重试或搜索其他源继续观看',
            item,
          });
        }
      }
    },
    [navigate, openVodConfigModal, route.view, subscription?.sites, webAccess.canUseWebNetdisk]
  );

  const handleOpenFollowedSeries = useCallback(
    (item: FollowSeriesItem) => {
      markFollowUpdateRead(item.normKey);
      setFollowedList(getFollowedSeries());
      if (followBannerNotice?.normKey === item.normKey) {
        setFollowBannerNotice(null);
      }
      if (
        item.lastBestSiteKey &&
        item.lastBestVodId &&
        availableSiteKeys.has(item.lastBestSiteKey)
      ) {
        navigate(
          {
            view: 'detail',
            siteKey: item.lastBestSiteKey,
            vodId: item.lastBestVodId,
            titleHint: item.title,
            picHint: item.poster,
          },
          { fromTab: 'vod' }
        );
        return;
      }
      navigate(
        {
          view: 'search',
          searchQuery: cleanTitleForAggregateSearch(item.title),
        },
        { fromTab: 'vod' }
      );
    },
    [availableSiteKeys, followBannerNotice?.normKey, navigate]
  );

  const handleClickFollowBanner = () => {
    if (!followBannerNotice) return;
    const notice = followBannerNotice;
    markFollowUpdateRead(notice.normKey, notice.latestEpisodeCount);
    setFollowedList(getFollowedSeries());
    setFollowBannerNotice(null);

    if (notice.bestSiteKey && notice.bestVodId && availableSiteKeys.has(notice.bestSiteKey)) {
      navigate(
        {
          view: 'play',
          siteKey: notice.bestSiteKey,
          vodId: notice.bestVodId,
          titleHint: notice.title,
          picHint: notice.poster,
          lineIndex: notice.bestLineIndex,
          episodeIndex: notice.bestEpisodeIndex,
          resumeSec: 0,
        },
        { fromTab: route.tab }
      );
      return;
    }

    navigate(
      {
        view: 'search',
        searchQuery: cleanTitleForAggregateSearch(notice.title),
      },
      { fromTab: route.tab }
    );
  };

  const executeLoadConfigUrl = async (
    rawUrl: string,
    options: { track?: boolean } = {}
  ) => {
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
      markSubscriptionCacheFresh(rawUrl);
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

  const handleLoadConfigUrl = (
    rawUrl: string,
    options: { track?: boolean; isReload?: boolean } = {}
  ) => {
    const normNext = normalizeSyncSourceUrl(rawUrl);
    const normCurSub = normalizeSyncSourceUrl(subscription?.sourceUrl);
    const normCurStored = normalizeSyncSourceUrl(getActiveSubUrl());
    const isSameSource =
      Boolean(options.isReload) ||
      (Boolean(normNext) && (normNext === normCurSub || normNext === normCurStored));

    if (!isSameSource && hasLinkedOtherDevices()) {
      setPendingSourceDisconnectAction(() => () => {
        void executeLoadConfigUrl(rawUrl, options);
      });
      return;
    }

    void executeLoadConfigUrl(rawUrl, options);
  };

  const executeSaveLiveUrl = async (rawUrl: string) => {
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

  const handleSaveLiveUrl = (rawUrl: string) => {
    const clean = rawUrl.trim();
    if (!clean) return;
    const normNext = normalizeSyncSourceUrl(clean);
    const normCurLive = normalizeSyncSourceUrl(activeLiveUrl || getActiveLiveUrl());

    if (normNext !== normCurLive && hasLinkedOtherDevices()) {
      setPendingSourceDisconnectAction(() => () => {
        void executeSaveLiveUrl(clean);
      });
      return;
    }

    void executeSaveLiveUrl(clean);
  };

  const executeClearCustomLiveUrl = (afterClear?: () => void) => {
    setActiveLiveUrl('');
    setActiveLiveUrlState('');
    setCustomLiveSources(null);
    trackEvent('live_source_configured', {
      status: 'success',
      mode: 'cleared',
    });
    afterClear?.();
  };

  const handleClearCustomLiveUrl = (afterClear?: () => void) => {
    const normCurLive = normalizeSyncSourceUrl(activeLiveUrl || getActiveLiveUrl());
    if (normCurLive && hasLinkedOtherDevices()) {
      setPendingSourceDisconnectAction(() => () => {
        executeClearCustomLiveUrl(afterClear);
      });
      return;
    }
    executeClearCustomLiveUrl(afterClear);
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
        setVodRefreshing(false);
        setVodError(null);
        setCategories([]);
        setVodItems([]);
        return;
      }
    }

    const forceRefresh = homeRefreshNonce > lastHandledHomeRefreshRef.current;
    const cachedHome = readSiteHomeCache(subCacheScope, currentSite.key);
    const cachedCatId = cachedHome?.data.activeCategoryId || '__recommend__';
    const cachedCat =
      cachedHome && cachedCatId !== '__recommend__'
        ? readSiteCategoryCache(subCacheScope, currentSite.key, cachedCatId)
        : null;

    let hasPaintedCache = false;
    if (cachedHome) {
      setCategories(cachedHome.data.categories);
      setRecommendCache(cachedHome.data.recommend);
      setVodError(null);
      if (cachedCatId !== '__recommend__' && cachedCat && cachedCat.data.list.length > 0) {
        setActiveCategoryId(cachedCatId);
        setVodItems(cachedCat.data.list);
        setVodPage(cachedCat.data.page);
        setVodPageCount(cachedCat.data.pageCount);
        hasPaintedCache = true;
      } else if (cachedHome.data.recommend.length > 0) {
        setActiveCategoryId('__recommend__');
        setVodItems(cachedHome.data.recommend);
        setVodPage(1);
        setVodPageCount(1);
        hasPaintedCache = true;
      } else if (cachedHome.data.categories.length > 0) {
        setActiveCategoryId(cachedHome.data.categories[0].type_id);
        setVodItems([]);
        setVodPage(1);
        setVodPageCount(1);
      }
      if (hasPaintedCache) {
        setVodLoading(false);
      }
    }

    // If cached data is still fresh and user didn't request a manual refresh, skip network completely
    const catIsFresh = cachedCatId === '__recommend__' || Boolean(cachedCat?.isFresh);
    if (hasPaintedCache && cachedHome?.isFresh && catIsFresh && !forceRefresh) {
      setVodRefreshing(false);
      return;
    }

    // Wait for proxy base & core runtime before hitting network (cached content is already painted above)
    if (!runtimeReady) {
      return;
    }

    if (forceRefresh) {
      lastHandledHomeRefreshRef.current = homeRefreshNonce;
    }

    let cancelled = false;
    if (hasPaintedCache) {
      setVodRefreshing(true);
    } else {
      setVodLoading(true);
      setVodError(null);
      setActiveCategoryId('__recommend__');
      setCategories([]);
      setVodItems([]);
      setVodPage(1);
      setVodPageCount(1);
    }

    const activeCatBeforeRefresh = hasPaintedCache ? cachedCatId : '__recommend__';

    fetchSiteHome(currentSite)
      .then((payload) => {
        if (cancelled) return;
        setCategories(payload.categories);
        setRecommendCache(payload.recommend);

        const targetCatStillValid =
          activeCatBeforeRefresh !== '__recommend__' &&
          payload.categories.some((c) => c.type_id === activeCatBeforeRefresh);

        if (targetCatStillValid) {
          return fetchSiteCategory(currentSite, activeCatBeforeRefresh, 1).then((catPage) => {
            if (cancelled) return;
            setActiveCategoryId(activeCatBeforeRefresh);
            setVodItems(catPage.list);
            setVodPage(catPage.page);
            setVodPageCount(catPage.pageCount);
            writeSiteHomeCache(subCacheScope, currentSite.key, {
              categories: payload.categories,
              recommend: payload.recommend,
              activeCategoryId: activeCatBeforeRefresh,
            });
            writeSiteCategoryCache(subCacheScope, currentSite.key, activeCatBeforeRefresh, catPage);
            setVodLoading(false);
            setVodRefreshing(false);
          });
        }

        if (payload.recommend.length > 0) {
          setActiveCategoryId('__recommend__');
          setVodItems(payload.recommend);
          setVodPage(1);
          setVodPageCount(1);
          writeSiteHomeCache(subCacheScope, currentSite.key, {
            categories: payload.categories,
            recommend: payload.recommend,
            activeCategoryId: '__recommend__',
          });
          setVodLoading(false);
          setVodRefreshing(false);
        } else if (payload.categories.length > 0 && currentSite.capability !== 'config') {
          const firstCat = payload.categories[0].type_id;
          setActiveCategoryId(firstCat);
          return fetchSiteCategory(currentSite, firstCat, 1).then((catPage) => {
            if (cancelled) return;
            setVodItems(catPage.list);
            setVodPage(catPage.page);
            setVodPageCount(catPage.pageCount);
            writeSiteHomeCache(subCacheScope, currentSite.key, {
              categories: payload.categories,
              recommend: payload.recommend,
              activeCategoryId: firstCat,
            });
            writeSiteCategoryCache(subCacheScope, currentSite.key, firstCat, catPage);
            setVodLoading(false);
            setVodRefreshing(false);
          });
        } else {
          setVodLoading(false);
          setVodRefreshing(false);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setVodLoading(false);
        setVodRefreshing(false);
        // Never wipe cached posters on transient background refresh error
        if (!hasPaintedCache) {
          setVodError(toError(err, '加载失败').message);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    currentSite,
    homeRefreshNonce,
    runtimeReady,
    subCacheScope,
    webAccess.canUseWebNetdisk,
    webAccess.isDesktopClient,
    webAccess.loaded,
  ]);

  const handleSelectCategory = async (catId: string, forceRefresh = false) => {
    if (!currentSite) return;
    const reqSeq = ++categoryReqSeqRef.current;
    setActiveCategoryId(catId);
    setVodError(null);

    // Persist selected category for this site so reopening restores the exact tab
    if (categories.length > 0 || recommendCache.length > 0) {
      writeSiteHomeCache(subCacheScope, currentSite.key, {
        categories,
        recommend: recommendCache,
        activeCategoryId: catId,
      });
    }

    if (catId === '__recommend__') {
      if (recommendCache.length > 0 && !forceRefresh) {
        setVodItems(recommendCache);
        setVodPage(1);
        setVodPageCount(1);
        setVodLoading(false);
        setVodRefreshing(false);
        return;
      }
      setHomeRefreshNonce((n) => n + 1);
      return;
    }

    const cachedCat = readSiteCategoryCache(subCacheScope, currentSite.key, catId);
    const hasCached = Boolean(cachedCat && cachedCat.data.list.length > 0);
    if (hasCached && cachedCat) {
      setVodItems(cachedCat.data.list);
      setVodPage(cachedCat.data.page);
      setVodPageCount(cachedCat.data.pageCount);
      setVodLoading(false);
      if (cachedCat.isFresh && !forceRefresh) {
        setVodRefreshing(false);
        return;
      }
      setVodRefreshing(true);
    } else {
      setVodItems([]);
      setVodPage(1);
      setVodPageCount(1);
      setVodLoading(true);
      setVodRefreshing(false);
    }

    try {
      const pageData = await fetchSiteCategory(currentSite, catId, 1);
      if (categoryReqSeqRef.current !== reqSeq) return;
      setVodItems(pageData.list);
      setVodPage(pageData.page);
      setVodPageCount(pageData.pageCount);
      writeSiteCategoryCache(subCacheScope, currentSite.key, catId, pageData);
    } catch (err) {
      if (categoryReqSeqRef.current !== reqSeq) return;
      if (!hasCached) {
        setVodError(toError(err, '加载失败').message);
      }
    } finally {
      if (categoryReqSeqRef.current === reqSeq) {
        setVodLoading(false);
        setVodRefreshing(false);
      }
    }
  };

  const handleForceRefreshVod = () => {
    if (!currentSite) return;
    if (activeCategoryId === '__recommend__') {
      setHomeRefreshNonce((n) => n + 1);
    } else {
      void handleSelectCategory(activeCategoryId, true);
    }
  };

  const handleLoadMore = async () => {
    if (!currentSite || activeCategoryId === '__recommend__' || vodLoadingMore) return;
    const nextPg = vodPage + 1;
    setVodLoadingMore(true);
    try {
      const pageData = await fetchSiteCategory(currentSite, activeCategoryId, nextPg);
      if (pageData.list.length > 0) {
        setVodItems((prev) => {
          const merged = [...prev, ...pageData.list];
          writeSiteCategoryCache(subCacheScope, currentSite.key, activeCategoryId, {
            list: merged,
            page: nextPg,
            pageCount: pageData.pageCount,
          });
          return merged;
        });
        setVodPage(nextPg);
        setVodPageCount(pageData.pageCount);
      } else {
        setVodPageCount(vodPage);
      }
    } finally {
      setVodLoadingMore(false);
    }
  };

  // Dedicated "分类" (Category Hub) SWR loading lifecycle
  useEffect(() => {
    if (route.view !== 'category') return;
    const targetSite = activeCategorySite;
    if (!targetSite) return;

    if (targetSite.capability === 'netdisk') {
      if (!webAccess.loaded && !webAccess.isDesktopClient) return;
      if (!webAccess.canUseWebNetdisk) {
        setCatLoading(false);
        setCatRefreshing(false);
        setCatError(null);
        setCatCategories([]);
        setCatItems([]);
        return;
      }
    }

    const forceRefresh = catRefreshNonce > lastHandledCatRefreshRef.current;
    const cachedHome = readSiteHomeCache(subCacheScope, targetSite.key);
    const cachedCats = cachedHome
      ? normalizeSiteCategories(cachedHome.data.categories, cachedHome.data.recommend.length > 0)
      : [];
    const preferredTid =
      catActiveIdRef.current && cachedCats.some((c) => c.type_id === catActiveIdRef.current)
        ? catActiveIdRef.current
        : cachedHome?.data.activeCategoryId &&
            cachedHome.data.activeCategoryId !== '__recommend__' &&
            cachedCats.some((c) => c.type_id === cachedHome.data.activeCategoryId)
          ? cachedHome.data.activeCategoryId
          : pickInitialCategoryId(cachedCats);

    const cachedCatPage =
      preferredTid && preferredTid !== CATEGORY_FALLBACK_RECOMMEND_ID
        ? readSiteCategoryCache(subCacheScope, targetSite.key, preferredTid)
        : null;

    let hasPaintedCache = false;
    if (cachedHome && cachedCats.length > 0) {
      setCatCategories(cachedCats);
      setCatRecommendCache(cachedHome.data.recommend);
      setCatError(null);
      if (preferredTid === CATEGORY_FALLBACK_RECOMMEND_ID) {
        setCatActiveId(preferredTid);
        setCatItems(cachedHome.data.recommend);
        setCatPage(1);
        setCatPageCount(1);
        hasPaintedCache = cachedHome.data.recommend.length > 0;
      } else if (preferredTid) {
        setCatActiveId(preferredTid);
        if (cachedCatPage && cachedCatPage.data.list.length > 0) {
          setCatItems(cachedCatPage.data.list);
          setCatPage(cachedCatPage.data.page);
          setCatPageCount(cachedCatPage.data.pageCount);
          hasPaintedCache = true;
        } else {
          setCatItems([]);
          setCatPage(1);
          setCatPageCount(1);
        }
      }
      if (hasPaintedCache) {
        setCatLoading(false);
      }
    }

    const catIsFresh =
      preferredTid === CATEGORY_FALLBACK_RECOMMEND_ID || Boolean(cachedCatPage?.isFresh);
    if (hasPaintedCache && cachedHome?.isFresh && catIsFresh && !forceRefresh) {
      setCatRefreshing(false);
      return;
    }

    if (!runtimeReady) {
      return;
    }

    if (forceRefresh) {
      lastHandledCatRefreshRef.current = catRefreshNonce;
    }

    let cancelled = false;
    const reqSeq = ++catHubReqSeqRef.current;

    if (hasPaintedCache) {
      setCatRefreshing(true);
    } else {
      setCatLoading(true);
      setCatError(null);
      if (cachedCats.length === 0) {
        setCatCategories([]);
        setCatActiveId('');
        setCatItems([]);
        setCatPage(1);
        setCatPageCount(1);
      }
    }

    fetchSiteHome(targetSite)
      .then(async (payload) => {
        if (cancelled || catHubReqSeqRef.current !== reqSeq) return;
        const normalized = normalizeSiteCategories(
          payload.categories,
          payload.recommend.length > 0
        );
        setCatCategories(normalized);
        setCatRecommendCache(payload.recommend);

        const nextTid = pickInitialCategoryId(normalized, preferredTid || catActiveIdRef.current);
        setCatActiveId(nextTid);

        writeSiteHomeCache(subCacheScope, targetSite.key, {
          categories: payload.categories,
          recommend: payload.recommend,
          activeCategoryId:
            nextTid && nextTid !== CATEGORY_FALLBACK_RECOMMEND_ID
              ? nextTid
              : '__recommend__',
        });

        if (!nextTid) {
          setCatItems([]);
          setCatPage(1);
          setCatPageCount(1);
          setCatLoading(false);
          setCatRefreshing(false);
          return;
        }

        if (nextTid === CATEGORY_FALLBACK_RECOMMEND_ID) {
          setCatItems(payload.recommend);
          setCatPage(1);
          setCatPageCount(1);
          setCatLoading(false);
          setCatRefreshing(false);
          return;
        }

        const pageData = await fetchSiteCategory(targetSite, nextTid, 1);
        if (cancelled || catHubReqSeqRef.current !== reqSeq) return;
        setCatItems(pageData.list);
        setCatPage(pageData.page);
        setCatPageCount(pageData.pageCount);
        writeSiteCategoryCache(subCacheScope, targetSite.key, nextTid, pageData);
        setCatLoading(false);
        setCatRefreshing(false);
      })
      .catch((err) => {
        if (cancelled || catHubReqSeqRef.current !== reqSeq) return;
        setCatLoading(false);
        setCatRefreshing(false);
        if (!hasPaintedCache) {
          setCatError(toError(err, '分类加载失败').message);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeCategorySite,
    catRefreshNonce,
    route.view,
    runtimeReady,
    subCacheScope,
    webAccess.canUseWebNetdisk,
    webAccess.isDesktopClient,
    webAccess.loaded,
  ]);

  const handleSelectCatHubSite = (site: TvBoxSite) => {
    if (!webAccess.canUseWebNetdisk && !webAccess.isDesktopClient && site.capability === 'netdisk') {
      openAppDownloadGate(site.name);
      return;
    }
    if (site.key === activeCategorySite.key) return;
    catHubReqSeqRef.current += 1;
    setCatSiteKey(site.key);
    setCatActiveId('');
    setCatError(null);
    setCatLoadingMore(false);
  };

  const handleSelectCatHubCategory = async (catId: string, forceRefresh = false) => {
    const targetSite = activeCategorySite;
    if (!targetSite || !catId) return;
    const reqSeq = ++catHubReqSeqRef.current;
    setCatActiveId(catId);
    setCatError(null);
    setCatLoadingMore(false);

    if (catId === CATEGORY_FALLBACK_RECOMMEND_ID) {
      if (catRecommendCache.length > 0 && !forceRefresh) {
        setCatItems(catRecommendCache);
        setCatPage(1);
        setCatPageCount(1);
        setCatLoading(false);
        setCatRefreshing(false);
        return;
      }
      setCatRefreshNonce((n) => n + 1);
      return;
    }

    const cachedCat = readSiteCategoryCache(subCacheScope, targetSite.key, catId);
    const hasCached = Boolean(cachedCat && cachedCat.data.list.length > 0);
    if (hasCached && cachedCat) {
      setCatItems(cachedCat.data.list);
      setCatPage(cachedCat.data.page);
      setCatPageCount(cachedCat.data.pageCount);
      setCatLoading(false);
      if (cachedCat.isFresh && !forceRefresh) {
        setCatRefreshing(false);
        return;
      }
      setCatRefreshing(true);
    } else {
      setCatItems([]);
      setCatPage(1);
      setCatPageCount(1);
      setCatLoading(true);
      setCatRefreshing(false);
    }

    try {
      const pageData = await fetchSiteCategory(targetSite, catId, 1);
      if (catHubReqSeqRef.current !== reqSeq) return;
      setCatItems(pageData.list);
      setCatPage(pageData.page);
      setCatPageCount(pageData.pageCount);
      writeSiteCategoryCache(subCacheScope, targetSite.key, catId, pageData);
    } catch (err) {
      if (catHubReqSeqRef.current !== reqSeq) return;
      if (!hasCached) {
        setCatError(toError(err, '分类加载失败').message);
      }
    } finally {
      if (catHubReqSeqRef.current === reqSeq) {
        setCatLoading(false);
        setCatRefreshing(false);
      }
    }
  };

  const handleForceRefreshCatHub = () => {
    if (!activeCategorySite) return;
    if (!catActiveId || catActiveId === CATEGORY_FALLBACK_RECOMMEND_ID || catCategories.length === 0) {
      setCatRefreshNonce((n) => n + 1);
    } else {
      void handleSelectCatHubCategory(catActiveId, true);
    }
  };

  const handleLoadMoreCatHub = async () => {
    const targetSite = activeCategorySite;
    if (
      !targetSite ||
      !catActiveId ||
      catActiveId === CATEGORY_FALLBACK_RECOMMEND_ID ||
      catLoadingMore
    ) {
      return;
    }
    const reqSeq = catHubReqSeqRef.current;
    const nextPg = catPage + 1;
    setCatLoadingMore(true);
    try {
      const pageData = await fetchSiteCategory(targetSite, catActiveId, nextPg);
      if (catHubReqSeqRef.current !== reqSeq) return;
      if (pageData.list.length > 0) {
        setCatItems((prev) => {
          const merged = appendCategoryPageItems(prev, pageData.list);
          writeSiteCategoryCache(subCacheScope, targetSite.key, catActiveId, {
            list: merged,
            page: nextPg,
            pageCount: pageData.pageCount,
          });
          return merged;
        });
        setCatPage(nextPg);
        setCatPageCount(pageData.pageCount);
      } else {
        setCatPageCount(catPage);
      }
    } finally {
      setCatLoadingMore(false);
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
      if (kw) addSearchKeyword(kw);
      const originTab: TvTab = route.tab === 'category' ? 'category' : 'vod';
      navigate(
        { view: 'search', searchQuery: kw },
        { replace: true, fromTab: originTab, searchOriginTab: originTab }
      );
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
    if (loadedDetailKeyRef.current === compoundKey && activeDetail && detailReloadNonce === 0) {
      return;
    }

    const cachedDirect = directDetailCacheRef.current.get(compoundKey);
    if (cachedDirect) {
      loadedDetailKeyRef.current = compoundKey;
      setActiveDetail(cachedDirect);
      setDetailLoading(false);
      return;
    }

    const persistedDetail = readVodDetailCache(siteKey, vodId);
    const hasPersistedDetail = Boolean(persistedDetail && persistedDetail.data);
    if (hasPersistedDetail && persistedDetail) {
      loadedDetailKeyRef.current = compoundKey;
      setActiveDetail(persistedDetail.data);
      setDetailLoading(false);
      if (persistedDetail.isFresh && detailReloadNonce === 0) {
        return;
      }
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

    if (!runtimeReady) return;

    let cancelled = false;
    const controller = new AbortController();
    loadedDetailKeyRef.current = compoundKey;
    if (!hasPersistedDetail) {
      setDetailLoading(true);
    }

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
        // Only overwrite cached detail if fresh fetch returned valid lines (or there was no cache)
        if (!hasPersistedDetail || resolvedDetail.playLines.length > 0) {
          setActiveDetail(resolvedDetail);
          if (resolvedDetail.playLines.length > 0) {
            writeVodDetailCache(siteKey, vodId, resolvedDetail);
          }
        }
        setDetailLoading(false);
      })
      .catch(() => {
        if (cancelled || controller.signal.aborted) return;
        if (!hasPersistedDetail) {
          const fallbackName = route.titleHint || vodId;
          setActiveDetail({
            vod_id: vodId,
            vod_name: fallbackName,
            vod_pic: route.picHint || '',
            siteKey: targetSite.key,
            siteName: targetSite.name,
            playLines: [],
          });
        }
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
    runtimeReady,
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
    addSearchKeyword(cleanKw);
    navigate(
      {
        view: 'search',
        searchQuery: cleanKw,
      },
      { fromTab: 'vod', searchOriginTab: 'vod' }
    );
  };

  const handleSelectCategoryPoster = (item: VodItem) => {
    if (item.vod_id.startsWith('msearch::')) {
      const cleanKw = cleanTitleForAggregateSearch(item.vod_name);
      if (!cleanKw) return;
      if (!subscription) {
        openVodConfigModal(`配置点播源后即可全站搜索并播放「${cleanKw}」`);
        return;
      }
      addSearchKeyword(cleanKw);
      navigate(
        { view: 'search', searchQuery: cleanKw },
        { fromTab: 'category', searchOriginTab: 'category' }
      );
      return;
    }
    if (
      item.vod_id.startsWith('ndpan::') ||
      item.vod_tag === 'folder' ||
      isAggregatePanSite(activeCategorySite)
    ) {
      const cleanKw = cleanTitleForAggregateSearch(item.vod_name);
      const panKw = parseAggregatePanFolderId(item.vod_id) || cleanKw;
      if (!panKw) return;
      openAggregatePanFolder(
        item.siteKey || activeCategorySite.key,
        panKw,
        'category',
        item.vod_name,
        item.vod_pic
      );
      return;
    }
    handleOpenVodDetail(item);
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
      { fromTab: 'settings' }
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
      } else if (route.view === 'search' && route.searchOriginTab) {
        goBack(route.searchOriginTab);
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
    route.searchOriginTab,
    route.searchQuery,
    route.siteKey,
    route.tab,
    route.view,
    sourcePickerOpen,
    updater.state.modalOpen,
  ]);

  const trendingSearchTitles = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const addTitle = (raw?: string) => {
      const t = (raw || '').trim();
      if (!t || seen.has(t)) return;
      seen.add(t);
      out.push(t);
    };
    for (const item of recommendCache) addTitle(item.vod_name);
    for (const item of vodItems) addTitle(item.vod_name);
    for (const item of catRecommendCache) addTitle(item.vod_name);
    for (const item of catItems) addTitle(item.vod_name);
    return out.slice(0, 24);
  }, [recommendCache, vodItems, catRecommendCache, catItems]);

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
  const syncCachedDetail =
    !isActiveDetailMatched && routeDetailCompoundKey && route.siteKey && route.vodId
      ? directDetailCacheRef.current.get(routeDetailCompoundKey) ||
        readVodDetailCache(route.siteKey, route.vodId)?.data ||
        null
      : null;
  const effectiveDetail = isActiveDetailMatched ? activeDetail : syncCachedDetail;
  const effectiveDetailLoading =
    !effectiveDetail && (detailLoading || Boolean(routeDetailCompoundKey));

  const scrollRouteKey = useMemo(() => {
    switch (route.view) {
      case 'vod':
        return `vod::${currentSite?.key || ''}::${activeCategoryId}`;
      case 'category':
        return `category::${activeCategorySite.key}::${catActiveId}`;
      case 'search':
        return `search::${route.searchQuery || ''}`;
      case 'pan':
        return `pan::${route.siteKey || ''}::${route.searchQuery || ''}::${route.panProvider || 'drives'}`;
      case 'history':
        return 'history';
      case 'detail':
        return `detail::${route.siteKey || ''}::${route.vodId || ''}`;
      default:
        return route.view;
    }
  }, [
    activeCategoryId,
    activeCategorySite.key,
    catActiveId,
    currentSite?.key,
    route.panProvider,
    route.searchQuery,
    route.siteKey,
    route.view,
    route.vodId,
  ]);

  const isRestoringScrollRef = useRef(false);

  useEffect(() => {
    const el = mainViewportRef.current;
    if (!el) return;
    const savedY = getRouteScroll(scrollRouteKey);
    isRestoringScrollRef.current = true;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      if (mainViewportRef.current) {
        mainViewportRef.current.scrollTop = savedY;
      }
      raf2 = window.requestAnimationFrame(() => {
        if (mainViewportRef.current) {
          mainViewportRef.current.scrollTop = savedY;
        }
        isRestoringScrollRef.current = false;
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      isRestoringScrollRef.current = false;
    };
  }, [scrollRouteKey]);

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
        currentSite={route.view === 'category' ? activeCategorySite : currentSite}
        totalSites={subscription?.sites.length || 0}
        onOpenSourcePicker={() => {
          setSourcePickerTarget(route.view === 'category' ? 'category' : 'vod');
          setSourcePickerOpen(true);
        }}
        onOpenConfigModal={() => openVodConfigModal()}
        logoUrl={subscription?.logo}
        isDesktopClient={webAccess.isDesktopClient}
        hasAvailableUpdate={updater.hasAvailableUpdate}
        onOpenExternalUrl={(url) => void updater.openExternalUrl(url)}
      />

      {followBannerNotice && route.view !== 'play' && (
        <div className="tv-follow-floating-wrap" data-testid="follow-update-banner">
          <div className="tv-follow-floating-capsule">
            <button
              type="button"
              className="tv-follow-capsule-main"
              data-testid="follow-update-watch-btn"
              onClick={handleClickFollowBanner}
            >
              <span>
                🔔 你追的《{followBannerNotice.title}》已更新至第{' '}
                {followBannerNotice.latestEpisodeCount} 集 · 立即观看
              </span>
            </button>
            <button
              type="button"
              className="tv-follow-capsule-close"
              data-testid="follow-update-dismiss-btn"
              aria-label="关闭提醒"
              onClick={() => {
                setDismissedFollowKeys((prev) => {
                  const next = new Set(prev);
                  next.add(
                    `${followBannerNotice.normKey}:${followBannerNotice.latestEpisodeCount}`
                  );
                  return next;
                });
                setFollowBannerNotice(null);
              }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <main
        ref={mainViewportRef}
        className="tv-main-viewport"
        onScroll={(e) => {
          if (isRestoringScrollRef.current) return;
          saveRouteScroll(scrollRouteKey, e.currentTarget.scrollTop);
        }}
      >
        {route.view === 'vod' && (
          <HomeVodView
            site={currentSite}
            hasSubscription={Boolean(subscription)}
            categories={categories}
            activeCategoryId={activeCategoryId}
            items={vodItems}
            loading={vodLoading}
            refreshing={vodRefreshing}
            loadingMore={vodLoadingMore}
            hasMore={vodPage < vodPageCount}
            errorMsg={vodError}
            webAccess={webAccess}
            relayHistoryList={historyList}
            followedList={followedList}
            availableSiteKeys={availableSiteKeys}
            onSelectCategory={(id) => void handleSelectCategory(id)}
            onRefresh={handleForceRefreshVod}
            onLoadMore={() => void handleLoadMore()}
            onSelectVod={handleSelectHomePoster}
            onRelayHistoryItem={(item) => void handleRelayHistoryItem(item)}
            onSelectFollowedItem={handleOpenFollowedSeries}
            onSearchAggregatePan={(kw) => {
              if (!currentSite) return;
              openAggregatePanFolder(currentSite.key, kw, 'vod');
            }}
            onOpenConfig={() => openVodConfigModal()}
            onOpenLiveConfig={() => openLiveConfigModal()}
            onOpenSourcePicker={() => {
              setSourcePickerTarget('vod');
              setSourcePickerOpen(true);
            }}
            onOpenCloudConfig={() => {
              trackEvent('tab_switched', { tab: 'settings' });
              navigate({ view: 'settings' }, { fromTab: 'settings' });
            }}
            onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
          />
        )}

        {route.view === 'category' && (
          <CategoryHubView
            site={activeCategorySite}
            siteOptions={categorySiteCatalog.sites}
            hiddenDeadCount={categorySiteCatalog.hiddenDeadCount}
            hasSubscription={Boolean(subscription)}
            categories={catCategories}
            activeCategoryId={catActiveId}
            items={catItems}
            loading={catLoading}
            refreshing={catRefreshing}
            loadingMore={catLoadingMore}
            hasMore={
              Boolean(catActiveId) &&
              catActiveId !== CATEGORY_FALLBACK_RECOMMEND_ID &&
              catPage < catPageCount
            }
            errorMsg={catError}
            webAccess={webAccess}
            onSelectSite={handleSelectCatHubSite}
            onSelectCategory={(id) => void handleSelectCatHubCategory(id)}
            onRefresh={handleForceRefreshCatHub}
            onLoadMore={() => void handleLoadMoreCatHub()}
            onSelectVod={handleSelectCategoryPoster}
            onOpenSourcePicker={() => {
              setSourcePickerTarget('category');
              setSourcePickerOpen(true);
            }}
            onOpenConfig={() => openVodConfigModal()}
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
            subscriptionScope={subCacheScope}
            hasSubscription={Boolean(subscription)}
            initialQuery={route.searchQuery || ''}
            trendingTitles={trendingSearchTitles}
            canGoBack={Boolean(route.searchOriginTab)}
            canUseNetdisk={webAccess.canUseWebNetdisk}
            onBack={() => goBack(route.searchOriginTab || 'vod')}
            onQueryChange={(q) =>
              navigate(
                { view: 'search', searchQuery: q || undefined },
                {
                  replace: true,
                  fromTab: route.searchOriginTab || 'search',
                  searchOriginTab: route.searchOriginTab,
                }
              )
            }
            onSelectVod={handleOpenVodDetail}
            onOpenConfig={() => openVodConfigModal()}
            onOpenAppDownloadGate={() => openAppDownloadGate()}
          />
        )}

        {route.view === 'history' && (
          <HistoryView
            historyList={historyList}
            availableSiteKeys={availableSiteKeys}
            onSelectVod={handleOpenVodDetail}
            onRelayHistoryItem={(item) => void handleRelayHistoryItem(item)}
            onRemoveHistoryItem={(id) => {
              setHistoryList(removeWatchHistoryItem(id));
            }}
            onClearHistory={() => {
              clearWatchHistory();
              setHistoryList([]);
            }}
          />
        )}

        {route.view === 'settings' && (
          <CloudSettingsView
            subscription={subscription}
            activeLiveUrl={activeLiveUrl}
            webAccess={webAccess}
            onOpenConfigModal={() => openVodConfigModal()}
            onOpenLiveConfigModal={() => openLiveConfigModal()}
            onClearCustomLiveUrl={() => handleClearCustomLiveUrl()}
            onReloadSubscription={() => {
              if (subscription?.sourceUrl) {
                clearAllPageCaches();
                handleLoadConfigUrl(subscription.sourceUrl, { isReload: true });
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
            onPlayOfflineEpisode={handleOpenOfflineEpisode}
            onOpenOfflineSeriesDetail={handleOpenOfflineSeriesDetail}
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
            sites={subscription?.sites}
            historyRecord={
              effectiveDetail
                ? findWatchHistory(
                    effectiveDetail.siteKey,
                    effectiveDetail.vod_id,
                    effectiveDetail.vod_name
                  )
                : undefined
            }
            savedSelection={
              effectiveDetail
                ? detailSelectionMapRef.current.get(
                    `${effectiveDetail.siteKey}::${effectiveDetail.vod_id}`
                  )
                : undefined
            }
            onSelectedLineChange={(lineIndex) => {
              if (!effectiveDetail) return;
              const existing = detailSelectionMapRef.current.get(
                `${effectiveDetail.siteKey}::${effectiveDetail.vod_id}`
              );
              rememberDetailSelection(
                effectiveDetail.siteKey,
                effectiveDetail.vod_id,
                lineIndex,
                existing?.lineIndex === lineIndex ? existing.episodeIndex : null
              );
            }}
            onDetailLinesMerged={(mergedDetail) => {
              setActiveDetail(mergedDetail);
              writeVodDetailCache(mergedDetail.siteKey, mergedDetail.vod_id, mergedDetail);
            }}
            onPlayEpisode={(lineIndex, episodeIndex, resumeSec = 0) => {
              if (!effectiveDetail) return;
              rememberDetailSelection(
                effectiveDetail.siteKey,
                effectiveDetail.vod_id,
                lineIndex,
                episodeIndex
              );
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
          activeSiteKey={
            sourcePickerTarget === 'category'
              ? activeCategorySite.key
              : currentSite?.key || ''
          }
          canUseNetdisk={webAccess.canUseWebNetdisk}
          onSelectSite={(site) => {
            setSourcePickerOpen(false);
            if (sourcePickerTarget === 'category') {
              handleSelectCatHubSite(site);
              if (route.view !== 'category') {
                navigate({ view: 'category' }, { fromTab: 'category' });
              }
              return;
            }
            setHomeRefreshNonce(0);
            setCurrentSite(site);
            setActiveSiteKey(site.key);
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
          relayResolving={Boolean(playerRelayState?.resolving)}
          relayError={playerRelayState?.error ?? null}
          pendingEpisodeName={playerRelayState?.item.episodeName}
          subscription={subscription}
          onRouteSelectionChange={(lineIndex, episodeIndex) => {
            rememberDetailSelection(
              effectiveDetail.siteKey,
              effectiveDetail.vod_id,
              lineIndex,
              episodeIndex
            );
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
          onRefreshStaleDetail={async () => {
            if (!effectiveDetail.siteKey || !effectiveDetail.vod_id) return null;
            const targetSite = subscription?.sites.find((s) => s.key === effectiveDetail.siteKey);
            if (!targetSite) return null;
            const cKey = `${effectiveDetail.siteKey}::${effectiveDetail.vod_id}`;
            directDetailCacheRef.current.delete(cKey);
            const fresh = await fetchSiteDetail(targetSite, effectiveDetail.vod_id);
            if (fresh && fresh.playLines.length > 0) {
              if (!fresh.vod_pic && effectiveDetail.vod_pic) {
                fresh.vod_pic = effectiveDetail.vod_pic;
              }
              loadedDetailKeyRef.current = cKey;
              setActiveDetail(fresh);
              writeVodDetailCache(effectiveDetail.siteKey, effectiveDetail.vod_id, fresh);
              return fresh;
            }
            return null;
          }}
          onRetryRelay={
            playerRelayState?.item
              ? () => void handleRelayHistoryItem(playerRelayState.item)
              : undefined
          }
          onSearchOtherSites={(title) => {
            relayAbortRef.current?.abort();
            setPlayerRelayState(null);
            const kw = cleanTitleForAggregateSearch(title);
            if (kw) addSearchKeyword(kw);
            navigate(
              { view: 'search', searchQuery: kw },
              { replace: true, fromTab: route.tab, searchOriginTab: route.tab }
            );
          }}
          onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
          onOpenAppDownloadGate={(label) => openAppDownloadGate(label)}
          onOpenOfflineCacheManager={() => {
            relayAbortRef.current?.abort();
            setPlayerRelayState(null);
            navigate({ view: 'settings' }, { fromTab: 'settings' });
          }}
          onClose={() => {
            relayAbortRef.current?.abort();
            setPlayerRelayState(null);
            setHistoryList(getWatchHistory());
            desktopOfflineCacheManager.setActivePlayerEpisodeUrl(null);
            goBack('vod');
          }}
          onProgressSaved={() => setHistoryList(getWatchHistory())}
        />
      )}

      {offlinePlayback && (
        <DualCorePlayer
          detail={offlinePlayback.detail}
          initialLineIndex={0}
          initialEpisodeIndex={offlinePlayback.episodeIndex}
          initialPositionSec={offlinePlayback.startSec}
          offlineEntryId={offlinePlayback.entryId}
          subscription={null}
          onOpenOfflineDetail={(targetEntryId) => {
            const snap = desktopOfflineCacheManager.getSnapshot();
            const entry =
              snap.entries.find((e) => e.entryId === targetEntryId) ||
              snap.entries.find((e) => e.entryId === offlinePlayback.entryId);
            if (entry) {
              handleOpenOfflineSeriesDetail(entry);
            }
          }}
          onClose={() => {
            setOfflinePlayback(null);
            void desktopOfflineCacheManager.refresh();
          }}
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
            trackEvent('netdisk_login_completed', { provider: loggedProvider });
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

            if (route.view === 'detail' && loggedProvider !== 'bili') {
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
              handleSaveLiveUrl(url);
            } else {
              handleLoadConfigUrl(url);
            }
          }}
          onDeleteSaved={(url) => {
            const applyDelete = () => {
              if (configModalMode === 'live') {
                setSavedLiveUrls(removeSavedLiveUrl(url));
                if (normalizeSyncSourceUrl(activeLiveUrl) === normalizeSyncSourceUrl(url)) {
                  setActiveLiveUrlState('');
                  setCustomLiveSources(null);
                }
              } else {
                setSavedSubs(removeSavedSubscription(url));
              }
            };

            const isActiveTarget =
              configModalMode === 'live'
                ? normalizeSyncSourceUrl(url) ===
                  normalizeSyncSourceUrl(activeLiveUrl || getActiveLiveUrl())
                : normalizeSyncSourceUrl(url) ===
                    normalizeSyncSourceUrl(subscription?.sourceUrl) ||
                  normalizeSyncSourceUrl(url) === normalizeSyncSourceUrl(getActiveSubUrl());

            if (isActiveTarget && hasLinkedOtherDevices()) {
              setPendingSourceDisconnectAction(() => applyDelete);
              return;
            }
            applyDelete();
          }}
          onClearActive={
            configModalMode === 'live'
              ? () => {
                  handleClearCustomLiveUrl(() => setConfigModalOpen(false));
                }
              : undefined
          }
          onClose={() => {
            setConfigModalOpen(false);
            setConfigModalHint(null);
          }}
        />
      )}

      {pendingSourceDisconnectAction && (
        <div
          className="tv-modal-backdrop"
          data-testid="source-change-disconnect-modal"
          onClick={() => setPendingSourceDisconnectAction(null)}
        >
          <div
            className="tv-modal-card tv-sync-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-modal-header">
              <h2 className="tv-modal-title">更换片源将断开本机关联</h2>
              <button
                type="button"
                className="tv-icon-close-btn"
                aria-label="关闭"
                onClick={() => setPendingSourceDisconnectAction(null)}
              >
                ✕
              </button>
            </div>

            <p className="tv-sync-conflict-desc">
              当前设备已与其他设备关联同步。更换片源后，本机将自动断开关联并从网盘设备列表中移除（其他已关联设备的数据不受影响；如需同步新片源，换源后重新关联即可）。
            </p>

            <div className="tv-sync-conflict-actions">
              <button
                type="button"
                className="tv-pill-btn"
                data-testid="source-change-cancel-btn"
                onClick={() => setPendingSourceDisconnectAction(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="source-change-confirm-btn"
                onClick={() => {
                  const action = pendingSourceDisconnectAction;
                  setPendingSourceDisconnectAction(null);
                  void disconnectSync();
                  action();
                }}
              >
                断开关联并换源
              </button>
            </div>
          </div>
        </div>
      )}

      {syncErrorToast && (
        <div
          className={`tv-global-toast is-${syncErrorToast.kind}`}
          role="alert"
          aria-live="assertive"
          data-testid="sync-error-toast"
          onClick={() => {
            if (syncErrorToastTimerRef.current !== null) {
              window.clearTimeout(syncErrorToastTimerRef.current);
              syncErrorToastTimerRef.current = null;
            }
            setSyncErrorToast(null);
          }}
        >
          <span className="tv-global-toast-dot" aria-hidden="true" />
          <span className="tv-global-toast-text">{syncErrorToast.message}</span>
        </div>
      )}
    </div>
  );
};
