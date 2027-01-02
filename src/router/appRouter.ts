import { useCallback, useEffect, useState } from 'react';
import type { TvTab } from '../components/TopNavBar';
import type { NetdiskCloudType } from '../types/tvbox';

export type AppRouteView = TvTab | 'pan' | 'detail' | 'play' | 'admin';

export interface AppRoute {
  view: AppRouteView;
  tab: TvTab;
  searchOriginTab?: TvTab;
  siteKey?: string;
  vodId?: string;
  panProvider?: NetdiskCloudType;
  titleHint?: string;
  picHint?: string;
  searchQuery?: string;
  lineIndex: number;
  episodeIndex: number;
  resumeSec: number;
}

const VALID_PAN_PROVIDERS = new Set<NetdiskCloudType>([
  'quark',
  'uc',
  'baidu',
  'ali',
  'pan123',
]);

const VALID_TABS = new Set<TvTab>([
  'vod',
  'live',
  'search',
  'ai',
  'history',
  'settings',
]);

export function parseLocationToRoute(pathname: string, search: string, stateObj?: unknown): AppRoute {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  const st = (stateObj && typeof stateObj === 'object' ? stateObj : {}) as Record<string, unknown>;
  const prevTab = VALID_TABS.has(st.fromTab as TvTab) ? (st.fromTab as TvTab) : 'vod';

  const parts = cleanPath.split('/').filter(Boolean);

  if (parts[0] === 'cloud') {
    return {
      view: 'settings',
      tab: 'settings',
      lineIndex: 0,
      episodeIndex: 0,
      resumeSec: 0,
    };
  }

  if (parts[0] === 'admin') {
    return {
      view: 'admin',
      tab: 'settings',
      lineIndex: 0,
      episodeIndex: 0,
      resumeSec: 0,
    };
  }

  if (parts[0] === 'pan' && parts[1] && parts[2]) {
    const maybeProv = parts[3] ? decodeURIComponent(parts[3]) : '';
    const kw = decodeURIComponent(parts[2]);
    return {
      view: 'pan',
      tab: prevTab,
      siteKey: decodeURIComponent(parts[1]),
      searchQuery: kw,
      panProvider: VALID_PAN_PROVIDERS.has(maybeProv as NetdiskCloudType)
        ? (maybeProv as NetdiskCloudType)
        : undefined,
      titleHint:
        params.get('title') || (typeof st.titleHint === 'string' ? st.titleHint : kw),
      picHint: typeof st.picHint === 'string' ? st.picHint : undefined,
      lineIndex: 0,
      episodeIndex: 0,
      resumeSec: 0,
    };
  }

  if (parts[0] === 'detail' && parts[1] && parts[2]) {
    return {
      view: 'detail',
      tab: prevTab,
      siteKey: decodeURIComponent(parts[1]),
      vodId: decodeURIComponent(parts.slice(2).join('/')),
      titleHint: params.get('title') || (typeof st.titleHint === 'string' ? st.titleHint : undefined),
      picHint: typeof st.picHint === 'string' ? st.picHint : undefined,
      lineIndex: 0,
      episodeIndex: 0,
      resumeSec: 0,
    };
  }

  if (parts[0] === 'play' && parts[1] && parts[2]) {
    return {
      view: 'play',
      tab: prevTab,
      siteKey: decodeURIComponent(parts[1]),
      vodId: decodeURIComponent(parts.slice(2).join('/')),
      titleHint: params.get('title') || (typeof st.titleHint === 'string' ? st.titleHint : undefined),
      lineIndex: Math.max(0, Number(params.get('line') || 0) || 0),
      episodeIndex: Math.max(0, Number(params.get('ep') || 0) || 0),
      resumeSec: Math.max(0, Number(params.get('t') || 0) || 0),
    };
  }

  const maybeTab = (parts[0] || 'vod') as TvTab;
  const tab: TvTab = VALID_TABS.has(maybeTab) ? maybeTab : 'vod';
  const rawSearchOrigin = (st.searchOriginTab ?? st.fromTab) as TvTab | undefined;
  const searchOriginTab: TvTab | undefined =
    tab === 'search' &&
    rawSearchOrigin &&
    rawSearchOrigin !== 'search' &&
    VALID_TABS.has(rawSearchOrigin)
      ? rawSearchOrigin
      : undefined;

  return {
    view: tab,
    tab,
    searchOriginTab,
    siteKey: params.get('site') || undefined,
    searchQuery: params.get('q') || undefined,
    lineIndex: 0,
    episodeIndex: 0,
    resumeSec: 0,
  };
}

export function buildUrlForRoute(route: Partial<AppRoute> & { view: AppRouteView }): string {
  if (route.view === 'pan' && route.siteKey && route.searchQuery) {
    const base = `/pan/${encodeURIComponent(route.siteKey)}/${encodeURIComponent(route.searchQuery)}`;
    return route.panProvider ? `${base}/${encodeURIComponent(route.panProvider)}` : base;
  }

  if (route.view === 'detail' && route.siteKey && route.vodId) {
    const qs = new URLSearchParams();
    if (route.titleHint) qs.set('title', route.titleHint);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return `/detail/${encodeURIComponent(route.siteKey)}/${encodeURIComponent(route.vodId)}${suffix}`;
  }

  if (route.view === 'play' && route.siteKey && route.vodId) {
    const qs = new URLSearchParams();
    qs.set('line', String(route.lineIndex ?? 0));
    qs.set('ep', String(route.episodeIndex ?? 0));
    if (route.resumeSec && route.resumeSec > 0) {
      qs.set('t', String(Math.floor(route.resumeSec)));
    }
    if (route.titleHint) qs.set('title', route.titleHint);
    return `/play/${encodeURIComponent(route.siteKey)}/${encodeURIComponent(route.vodId)}?${qs.toString()}`;
  }

  if (route.view === 'search') {
    const qs = new URLSearchParams();
    if (route.searchQuery) qs.set('q', route.searchQuery);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return `/search${suffix}`;
  }

  if (route.view === 'ai') {
    const qs = new URLSearchParams();
    if (route.searchQuery) qs.set('q', route.searchQuery);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return `/ai${suffix}`;
  }

  if (route.view === 'admin') {
    return '/admin';
  }

  if (route.view === 'vod' || route.view === 'pan' || route.view === 'detail' || route.view === 'play') {
    return '/';
  }

  return `/${route.view}`;
}

export function useAppRouter() {
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== 'undefined'
      ? parseLocationToRoute(window.location.pathname, window.location.search, window.history.state)
      : { view: 'vod', tab: 'vod', lineIndex: 0, episodeIndex: 0, resumeSec: 0 }
  );

  useEffect(() => {
    // Stamp initial entry so back-button knows whether previous entry belongs to our SPA session
    if (!window.history.state || typeof window.history.state.__tvboxIdx !== 'number') {
      window.history.replaceState(
        { ...(window.history.state || {}), __tvboxIdx: 0 },
        '',
        window.location.pathname + window.location.search
      );
    }

    const handlePopState = (e: PopStateEvent) => {
      setRoute(parseLocationToRoute(window.location.pathname, window.location.search, e.state));
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback(
    (
      next: Partial<AppRoute> & { view: AppRouteView },
      options: { replace?: boolean; fromTab?: TvTab; searchOriginTab?: TvTab } = {}
    ) => {
      const targetUrl = buildUrlForRoute(next);
      const currentUrl = window.location.pathname + window.location.search;
      const curIdx =
        typeof window.history.state?.__tvboxIdx === 'number'
          ? (window.history.state.__tvboxIdx as number)
          : 0;

      const resolvedFromTab = options.fromTab ?? route.tab;
      const resolvedSearchOrigin =
        next.view === 'search'
          ? options.searchOriginTab ??
            (options.fromTab && options.fromTab !== 'search' ? options.fromTab : undefined)
          : undefined;

      const statePayload = {
        __tvboxIdx: options.replace ? curIdx : curIdx + 1,
        fromTab: resolvedFromTab,
        searchOriginTab: resolvedSearchOrigin,
        titleHint: next.titleHint,
        picHint: next.picHint,
      };

      if (options.replace || targetUrl === currentUrl) {
        window.history.replaceState(statePayload, '', targetUrl);
      } else {
        window.history.pushState(statePayload, '', targetUrl);
      }

      setRoute(parseLocationToRoute(window.location.pathname, window.location.search, statePayload));
    },
    [route.tab]
  );

  const goBack = useCallback(
    (fallbackView: AppRouteView = 'vod') => {
      const curIdx =
        typeof window.history.state?.__tvboxIdx === 'number'
          ? (window.history.state.__tvboxIdx as number)
          : 0;
      if (curIdx > 0) {
        window.history.back();
        return;
      }
      navigate({ view: fallbackView }, { replace: true });
    },
    [navigate]
  );

  return { route, navigate, goBack };
}
