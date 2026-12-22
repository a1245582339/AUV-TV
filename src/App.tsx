import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  isWebNetdiskAllowed,
  refreshWebAccessStatus,
  signOutWebAccount,
  useWebAccess,
} from './auth/webAccess';
import { AdminAuthModal } from './components/AdminAuthModal';
import { AppDownloadGateModal } from './components/AppDownloadGateModal';
import { CloudSettingsView } from './components/CloudSettingsView';
import { ConfigModal } from './components/ConfigModal';
import { DetailModalView, type PendingPlayAfterLogin } from './components/DetailModalView';
import { HistoryFavView } from './components/HistoryFavView';
import { HomeVodView } from './components/HomeVodView';
import { LiveTvView } from './components/LiveTvView';
import { QrLoginModal } from './components/QrLoginModal';
import { SearchView } from './components/SearchView';
import { SourcePickerModal } from './components/SourcePickerModal';
import { TopNavBar, type TvTab } from './components/TopNavBar';
import { registerSubscriptionVodSites } from './engine/adapters/cspVodAdapter';
import { registerSubscriptionNetdiskSites } from './engine/adapters/netdiskAdapter';
import { loadSubscriptionFromUrl } from './engine/configLoader';
import {
  fetchSiteCategory,
  fetchSiteDetail,
  fetchSiteHome,
} from './engine/spiderRouter';
import { DualCorePlayer } from './player/DualCorePlayer';
import { useAppRouter } from './router/appRouter';
import {
  cacheSubscriptionPayload,
  clearWatchHistory,
  findWatchHistory,
  getActiveSiteKey,
  getActiveSubUrl,
  getCachedSubscriptionPayload,
  getFavorites,
  getSavedSubscriptions,
  getWatchHistory,
  isFavorited,
  removeSavedSubscription,
  setActiveSiteKey,
  setActiveSubUrl,
  toggleFavorite,
  upsertSavedSubscription,
} from './storage/localStore';
import {
  formatPosterUrl,
  resolveProxyBase,
  setActiveSubscriptionHosts,
} from './transport/proxyClient';
import type {
  CloudProviderKey,
  FavoriteItem,
  MultiRepoEntry,
  SavedSubRecord,
  TvBoxSite,
  TvBoxSubscription,
  VodCategory,
  VodDetail,
  VodItem,
  WatchHistoryItem,
} from './types/tvbox';
import { ensureCoreWasm } from './wasm/coreBridge';

interface QrLoginRequestState {
  provider: CloudProviderKey;
  pendingPlay?: PendingPlayAfterLogin;
}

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
  const [multiRepos, setMultiRepos] = useState<MultiRepoEntry[] | null>(null);

  const webAccess = useWebAccess();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [appGateContext, setAppGateContext] = useState<{ open: boolean; label?: string }>({
    open: false,
  });

  const [configModalOpen, setConfigModalOpen] = useState<boolean>(
    () => !getActiveSubUrl() && route.view !== 'cloud' && route.view !== 'settings'
  );
  const [configLoading, setConfigLoading] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [qrLoginReq, setQrLoginReq] = useState<QrLoginRequestState | null>(null);
  const [playerAuthRetryNonce, setPlayerAuthRetryNonce] = useState(0);

  const [currentSite, setCurrentSite] = useState<TvBoxSite | null>(null);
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

  const [historyList, setHistoryList] = useState<WatchHistoryItem[]>(getWatchHistory);
  const [favoritesList, setFavoritesList] = useState<FavoriteItem[]>(getFavorites);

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
      registerSubscriptionNetdiskSites(sub.sites);
      registerSubscriptionVodSites(sub.sites);
      const nextSite = pickDefaultSite(sub.sites, preferredSiteKey || getActiveSiteKey());
      setCurrentSite(nextSite);
      if (nextSite) setActiveSiteKey(nextSite.key);
    },
    [pickDefaultSite]
  );

  useEffect(() => {
    void refreshWebAccessStatus();
    void Promise.all([resolveProxyBase(), ensureCoreWasm()]).then(() => {
      const savedUrl = getActiveSubUrl();
      if (!savedUrl) {
        if (route.view !== 'cloud' && route.view !== 'settings') {
          setConfigModalOpen(true);
        }
        return;
      }
      const cached = getCachedSubscriptionPayload(savedUrl);
      if (cached) {
        applySubscription(cached);
        setConfigModalOpen(false);
      } else {
        void handleLoadConfigUrl(savedUrl);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoadConfigUrl = async (rawUrl: string) => {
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
      navigate({ view: 'vod' });
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setConfigLoading(false);
    }
  };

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
        setVodError(err instanceof Error ? err.message : '加载失败');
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
      setVodError(err instanceof Error ? err.message : '加载失败');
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

    // Douban meta cards have no playable stream themselves — route directly to Aggregate Search
    if (vodId.startsWith('msearch::')) {
      const kw = cleanTitleForAggregateSearch(
        route.titleHint || vodId.slice('msearch::'.length)
      );
      navigate({ view: 'search', searchQuery: kw }, { replace: true, fromTab: 'vod' });
      return;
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

    if (!subscription) return;

    const targetSite = subscription.sites.find((s) => s.key === siteKey);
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

  /**
   * 影视仓 / OK影视 / TVBox Standard Flow:
   * Clicking ANY poster on Home (`首页`) opens the Multi-Site Aggregate Search Page (`CollectActivity`)
   * for that title so the user can choose among all resource stations returning hits!
   */
  const handleSelectHomePoster = (item: VodItem) => {
    const cleanKw = cleanTitleForAggregateSearch(item.vod_name);
    if (!cleanKw) return;
    navigate(
      {
        view: 'search',
        searchQuery: cleanKw,
      },
      { fromTab: 'vod' }
    );
  };

  /**
   * Clicking a specific resource card in Aggregate Search, Watch History, or Favorites
   * opens THAT specific resource station's own Detail Page (`(siteKey, vod_id)`).
   */
  const handleOpenVodDetail = (item: VodItem) => {
    if (item.vod_id.startsWith('msearch::')) {
      handleSelectHomePoster(item);
      return;
    }
    const sourceTab: TvTab =
      route.view === 'detail' || route.view === 'play' ? route.tab : (route.view as TvTab);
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
      if (authModalOpen) {
        setAuthModalOpen(false);
      } else if (appGateContext.open) {
        setAppGateContext({ open: false });
      } else if (qrLoginReq) {
        setQrLoginReq(null);
      } else if (sourcePickerOpen) {
        setSourcePickerOpen(false);
      } else if (configModalOpen && subscription) {
        setConfigModalOpen(false);
      } else if (route.view === 'play') {
        setHistoryList(getWatchHistory());
        goBack('vod');
      } else if (route.view === 'detail') {
        goBack(route.tab || 'search');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    appGateContext.open,
    authModalOpen,
    configModalOpen,
    goBack,
    qrLoginReq,
    route.tab,
    route.view,
    sourcePickerOpen,
    subscription,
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
          navigate({ view: tab }, { fromTab: tab });
        }}
        currentSite={currentSite}
        totalSites={subscription?.sites.length || 0}
        onOpenSourcePicker={() => setSourcePickerOpen(true)}
        onOpenConfigModal={() => setConfigModalOpen(true)}
        webAccess={webAccess}
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onSignOut={() => void handleWebSignOut()}
        logoUrl={subscription?.logo}
      />

      <main className="tv-main-viewport">
        {route.view === 'vod' && (
          <HomeVodView
            site={currentSite}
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
            onOpenConfig={() => setConfigModalOpen(true)}
            onOpenCloudConfig={() => navigate({ view: 'cloud' }, { fromTab: 'cloud' })}
            onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
            onOpenAuthModal={() => setAuthModalOpen(true)}
            onSignOut={() => void handleWebSignOut()}
          />
        )}

        {route.view === 'live' && (
          <LiveTvView
            liveSources={subscription?.lives || []}
            onOpenConfig={() => setConfigModalOpen(true)}
          />
        )}

        {route.view === 'search' && (
          <SearchView
            sites={subscription?.sites || []}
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

        {(route.view === 'history' || route.view === 'favorites') && (
          <HistoryFavView
            mode={route.view}
            historyList={historyList}
            favoritesList={favoritesList}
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
            webAccess={webAccess}
            onOpenConfigModal={() => setConfigModalOpen(true)}
            onReloadSubscription={() => {
              if (subscription?.sourceUrl) {
                void handleLoadConfigUrl(subscription.sourceUrl);
              }
            }}
            onOpenQrLogin={(provider) => openOnDemandQrLogin(provider)}
            onOpenDirectDetail={handleOpenDirectDetail}
            onOpenAuthModal={() => setAuthModalOpen(true)}
            onOpenAppDownloadGate={() => openAppDownloadGate()}
            onSignOut={() => void handleWebSignOut()}
          />
        )}

        {route.view === 'detail' && (
          <DetailModalView
            detail={effectiveDetail}
            loading={effectiveDetailLoading}
            favorited={
              effectiveDetail
                ? isFavorited(effectiveDetail.siteKey, effectiveDetail.vod_id)
                : false
            }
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
            onToggleFavorite={() => {
              if (!effectiveDetail) return;
              const res = toggleFavorite({
                vod_id: effectiveDetail.vod_id,
                vod_name: effectiveDetail.vod_name,
                vod_pic: effectiveDetail.vod_pic,
                vod_remarks: effectiveDetail.vod_remarks,
                siteKey: effectiveDetail.siteKey,
                siteName: effectiveDetail.siteName,
              });
              setFavoritesList(res.list);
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
            setConfigModalOpen(true);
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
          onOpenLogin={() => {
            setAppGateContext({ open: false });
            setAuthModalOpen(true);
          }}
          onSignOut={() => {
            setAppGateContext({ open: false });
            void handleWebSignOut().then(() => setAuthModalOpen(true));
          }}
          onClose={() => setAppGateContext({ open: false })}
        />
      )}

      {authModalOpen && (
        <AdminAuthModal
          webAccess={webAccess}
          onSuccess={() => {
            setAuthModalOpen(false);
            setAppGateContext({ open: false });
          }}
          onClose={() => setAuthModalOpen(false)}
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

      {configModalOpen && (
        <ConfigModal
          initialUrl={subscription?.sourceUrl || getActiveSubUrl()}
          savedSubs={savedSubs}
          multiRepos={multiRepos}
          loading={configLoading}
          errorMsg={configError}
          canClose={Boolean(subscription)}
          onSubmitUrl={(url) => void handleLoadConfigUrl(url)}
          onDeleteSaved={(url) => {
            const next = removeSavedSubscription(url);
            setSavedSubs(next);
          }}
          onClose={() => setConfigModalOpen(false)}
        />
      )}
    </div>
  );
};
