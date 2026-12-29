import Hls from 'hls.js';
import {
  ChevronDown,
  ListVideo,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Radio,
  RectangleHorizontal,
  RefreshCw,
  Settings2,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import mpegts from 'mpegts.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { classifyAnalyticsErrorKind, trackEvent } from '../analytics/posthog';
import {
  getCachedLiveSourceGroups,
  loadLiveSourceGroups,
  pickBestInitialGroupIndex,
} from '../engine/liveEngine';
import { getLastLiveChannel, setLastLiveChannel } from '../storage/localStore';
import { buildProxiedUrl, proxyFetch, toAbsoluteProxyUrl } from '../transport/proxyClient';
import type { LiveChannel, LiveGroup, TvBoxLiveSource } from '../types/tvbox';
import {
  enterWebFullscreen,
  exitWebFullscreen,
  isDocumentFullscreen,
  isNativeFullscreenActive,
  isPortraitViewportNow,
  isVideoNativeFullscreen,
  shouldUseRotatedLandscape,
  syncDocumentFullscreenClass,
  tryUnlockOrientation,
  type FullscreenCapableDocument,
  type FullscreenCapableElement,
  type FullscreenCapableVideo,
} from '../player/fullscreenController';
import { isMobilePlaybackDevice } from '../utils/deviceEnv';

interface LiveTvViewProps {
  liveSources: TvBoxLiveSource[];
  customLiveUrl?: string;
  onOpenLiveConfig: () => void;
}

type ProbedLiveFormat = 'hls' | 'flv' | 'mpegts' | 'mp4';

const RATIO_OPTIONS: Array<{ key: 'contain' | 'cover' | 'fill'; label: string }> = [
  { key: 'contain', label: '适应' },
  { key: 'cover', label: '铺满' },
  { key: 'fill', label: '拉伸' },
];

/**
 * Custom hls.js loader that tunnels live HLS manifest & segment requests through `/api/proxy?live=1`
 * while reporting the upstream `X-Final-Url` back to hls.js so relative variant playlists
 * (e.g. `01.m3u8?msisdn=...`) and sliding-window `.ts` live chunks resolve against the real CDN URL.
 */
function createLiveProxyHlsLoader(ua: string, referer?: string): typeof Hls.DefaultConfig.loader {
  const BaseLoader = Hls.DefaultConfig.loader;

  return class LiveProxyHlsLoader extends BaseLoader {
    load(
      context: Parameters<InstanceType<typeof BaseLoader>['load']>[0],
      config: Parameters<InstanceType<typeof BaseLoader>['load']>[1],
      callbacks: Parameters<InstanceType<typeof BaseLoader>['load']>[2]
    ) {
      const originalUrl = context.url;
      const ctxType = String((context as { type?: string }).type || '');
      const isSegment =
        ctxType === 'fragment' ||
        ctxType === 'initSegment' ||
        /\.(?:ts|m4s|aac|mp4)(?:\?|$)/i.test(originalUrl);

      const proxiedUrl = toAbsoluteProxyUrl(
        buildProxiedUrl(originalUrl, {
          ua,
          referer,
          isLiveStream: true,
          stripTs: isSegment,
        })
      );

      const wrappedCallbacks = {
        ...callbacks,
        onSuccess: (
          response: Parameters<typeof callbacks.onSuccess>[0],
          stats: Parameters<typeof callbacks.onSuccess>[1],
          ctx: Parameters<typeof callbacks.onSuccess>[2],
          networkDetails: Parameters<typeof callbacks.onSuccess>[3]
        ) => {
          let finalUrl = originalUrl;
          try {
            const xhr = networkDetails as XMLHttpRequest | undefined;
            const headerFinal = xhr?.getResponseHeader?.('X-Final-Url');
            if (headerFinal && /^https?:\/\//i.test(headerFinal)) {
              finalUrl = headerFinal;
            }
          } catch {
            // keep originalUrl
          }
          callbacks.onSuccess({ ...response, url: finalUrl }, stats, { ...ctx, url: originalUrl }, networkDetails);
        },
      };

      super.load({ ...context, url: proxiedUrl }, config, wrappedCallbacks);
    }
  } as unknown as typeof Hls.DefaultConfig.loader;
}

/**
 * Probes a live stream URL safely without calling `res.text()` on infinite HTTP-FLV / MPEG-TS streams.
 * Peeks at headers and at most the first bytes of the stream to classify HLS vs FLV vs MPEG-TS vs MP4,
 * and immediately cancels the probe stream before handing off to hls.js / mpegts.js.
 */
async function probeLiveStreamFormat(
  rawUrl: string,
  ua: string,
  referer: string | undefined,
  signal: AbortSignal
): Promise<{ format: ProbedLiveFormat; finalUrl: string }> {
  const lower = rawUrl.toLowerCase();
  if (/\.m3u8?(?:\?|$)/i.test(lower)) {
    return { format: 'hls', finalUrl: rawUrl };
  }
  if (/\.flv(?:\?|$)/i.test(lower)) {
    return { format: 'flv', finalUrl: rawUrl };
  }
  if (/\.mp4(?:\?|$)/i.test(lower)) {
    return { format: 'mp4', finalUrl: rawUrl };
  }

  const probeAc = new AbortController();
  const onParentAbort = () => probeAc.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timeout = window.setTimeout(() => probeAc.abort('timeout'), 15000);

  try {
    const res = await proxyFetch(rawUrl, {
      ua,
      referer,
      isLiveStream: true,
      signal: probeAc.signal,
    });
    const finalUrl = res.headers.get('X-Final-Url') || rawUrl;
    const ct = (res.headers.get('content-type') || '').toLowerCase();

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new Error(`频道连接失败 (HTTP ${res.status})`);
    }

    const cancelBody = () => {
      try {
        void res.body?.cancel();
      } catch {
        // ignore
      }
    };

    if (ct.includes('mpegurl') || /\.m3u8?(?:\?|$)/i.test(finalUrl)) {
      cancelBody();
      return { format: 'hls', finalUrl };
    }
    if (ct.includes('x-flv') || ct.includes('flv') || /\.flv(?:\?|$)/i.test(finalUrl)) {
      cancelBody();
      return { format: 'flv', finalUrl };
    }
    if (ct.includes('mp2t') || /\.ts(?:\?|$)/i.test(finalUrl)) {
      cancelBody();
      return { format: 'mpegts', finalUrl };
    }
    if (ct.includes('video/mp4') || /\.mp4(?:\?|$)/i.test(finalUrl)) {
      cancelBody();
      return { format: 'mp4', finalUrl };
    }

    // Peek at the very first chunk only (<= 512 bytes) to detect binary magic bytes or #EXTM3U
    const reader = res.body?.getReader();
    let head = new Uint8Array(0);
    if (reader) {
      try {
        const { value } = await reader.read();
        if (value) head = value.subarray(0, Math.min(value.length, 512));
      } finally {
        void reader.cancel().catch(() => {});
      }
    }

    // FLV magic bytes: "FLV" (0x46 0x4C 0x56)
    if (head.length >= 3 && head[0] === 0x46 && head[1] === 0x4c && head[2] === 0x56) {
      return { format: 'flv', finalUrl };
    }
    // MPEG-TS sync byte: 0x47
    if (head.length >= 1 && head[0] === 0x47 && (head.length < 189 || head[188] === 0x47)) {
      return { format: 'mpegts', finalUrl };
    }
    // ISO BMFF / MP4 "ftyp"
    if (
      head.length >= 8 &&
      head[4] === 0x66 &&
      head[5] === 0x74 &&
      head[6] === 0x79 &&
      head[7] === 0x70
    ) {
      return { format: 'mp4', finalUrl };
    }

    const textHead = new TextDecoder('utf-8', { fatal: false }).decode(head).trim();
    if (textHead.includes('#EXTM3U')) {
      return { format: 'hls', finalUrl };
    }
    if (/^<!doctype|^<html/i.test(textHead) || ct.includes('text/html')) {
      throw new Error('该频道信号已失效或返回网页');
    }

    return { format: 'hls', finalUrl };
  } catch (err) {
    if (signal.aborted) {
      throw err;
    }
    if (probeAc.signal.aborted || (err instanceof Error && /abort/i.test(err.name + err.message))) {
      throw new Error('频道连接超时，请重试或切换其他频道');
    }
    throw err;
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', onParentAbort);
  }
}

function formatChannelNumber(index: number): string {
  return String(index + 1).padStart(3, '0');
}

export const LiveTvView: React.FC<LiveTvViewProps> = ({
  liveSources,
  customLiveUrl,
  onOpenLiveConfig,
}) => {
  const stageRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);

  const osdTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const singleTapTimerRef = useRef<number | null>(null);

  // Auto-bootstrap tries next channel/source silently on first open so user always lands on live video
  const autoBootstrapRef = useRef<boolean>(true);
  const autoFailoverCountRef = useRef<number>(0);
  const probedStreamKindRef = useRef<string>('unknown');
  const livePlaybackTrackedRef = useRef<'none' | 'played' | 'failed'>('none');

  const [isMobilePlayback, setIsMobilePlayback] = useState<boolean>(() => isMobilePlaybackDevice());
  const initialSourceIdx = useMemo(() => {
    const last = getLastLiveChannel();
    if (last && liveSources.length > 0) {
      const idx = liveSources.findIndex((s) => s.url === last.sourceUrl);
      if (idx >= 0) return idx;
    }
    return 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const initialCachedLive = useMemo(() => {
    const src = liveSources[initialSourceIdx];
    const hit = getCachedLiveSourceGroups(src);
    if (!src || !hit || hit.groups.length === 0) {
      return { groups: [] as LiveGroup[], groupIdx: 0, channel: null as LiveChannel | null };
    }
    const last = getLastLiveChannel();
    if (last && last.sourceUrl === src.url) {
      const gIdx = hit.groups.findIndex((g) => g.name === last.groupName);
      if (gIdx >= 0) {
        const ch = hit.groups[gIdx].channels.find((c) => c.name === last.channelName);
        if (ch) return { groups: hit.groups, groupIdx: gIdx, channel: ch };
      }
    }
    const bestGrpIdx = pickBestInitialGroupIndex(hit.groups);
    const firstCh = hit.groups[bestGrpIdx]?.channels[0] || hit.groups[0]?.channels[0] || null;
    return { groups: hit.groups, groupIdx: bestGrpIdx, channel: firstCh };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [sourceIdx, setSourceIdx] = useState<number>(initialSourceIdx);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);

  const [groups, setGroups] = useState<LiveGroup[]>(initialCachedLive.groups);
  const [groupIdx, setGroupIdx] = useState(initialCachedLive.groupIdx);
  const [currentChannel, setCurrentChannel] = useState<LiveChannel | null>(initialCachedLive.channel);
  const [lineIdx, setLineIdx] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const [drawerOpen, setDrawerOpen] = useState<boolean>(() => !isMobilePlaybackDevice());
  const [osdVisible, setOsdVisible] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [isNativeVideoFs, setIsNativeVideoFs] = useState(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState<boolean>(() =>
    isPortraitViewportNow()
  );
  const [ratioIdx, setRatioIdx] = useState(0);
  const [resolutionBadge, setResolutionBadge] = useState('');

  const [loadingList, setLoadingList] = useState(false);
  const [loadingStream, setLoadingStream] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);

  const safeSourceIdx = sourceIdx < liveSources.length ? sourceIdx : 0;
  const activeSource = liveSources[safeSourceIdx];
  const activeGroup = groups[groupIdx];
  const activeLine = currentChannel?.lines[lineIdx];

  const currentChannelIndexInGroup = useMemo(() => {
    if (!activeGroup || !currentChannel) return -1;
    return activeGroup.channels.findIndex((c) => c.id === currentChannel.id);
  }, [activeGroup, currentChannel]);

  useEffect(() => {
    const syncDeviceMode = () => {
      setIsMobilePlayback(isMobilePlaybackDevice());
      setIsPortraitViewport(isPortraitViewportNow());
    };
    window.addEventListener('resize', syncDeviceMode);
    window.addEventListener('orientationchange', syncDeviceMode);
    return () => {
      window.removeEventListener('resize', syncDeviceMode);
      window.removeEventListener('orientationchange', syncDeviceMode);
    };
  }, []);

  useEffect(() => {
    const handleFsChange = () => {
      const doc = document as FullscreenCapableDocument;
      const vid = videoRef.current as FullscreenCapableVideo | null;
      const videoNative = isVideoNativeFullscreen(vid);
      const docFs = isDocumentFullscreen(doc);
      setIsNativeVideoFs(videoNative);
      const active = docFs || videoNative;
      setIsFullscreen(active);
      if (!active) {
        setPseudoFullscreen(false);
        tryUnlockOrientation();
      }
      setIsPortraitViewport(isPortraitViewportNow());
    };
    const onVideoBeginFs = () => {
      setIsNativeVideoFs(true);
      setIsFullscreen(true);
      setPseudoFullscreen(false);
    };
    const onVideoEndFs = () => {
      setIsNativeVideoFs(false);
      const docFs = isDocumentFullscreen(document as FullscreenCapableDocument);
      setIsFullscreen(docFs);
      if (!docFs) {
        setPseudoFullscreen(false);
        tryUnlockOrientation();
      }
      setIsPortraitViewport(isPortraitViewportNow());
    };
    const vidEl = videoRef.current;
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    vidEl?.addEventListener('webkitbeginfullscreen', onVideoBeginFs as EventListener);
    vidEl?.addEventListener('webkitendfullscreen', onVideoEndFs as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
      vidEl?.removeEventListener('webkitbeginfullscreen', onVideoBeginFs as EventListener);
      vidEl?.removeEventListener('webkitendfullscreen', onVideoEndFs as EventListener);
      syncDocumentFullscreenClass(false);
      tryUnlockOrientation();
    };
  }, []);

  // Reset source index only when source list identity changes
  const sourcesSignature = useMemo(
    () => liveSources.map((s) => s.url).join('|'),
    [liveSources]
  );

  useEffect(() => {
    autoBootstrapRef.current = true;
    autoFailoverCountRef.current = 0;
    const last = getLastLiveChannel();
    if (last) {
      const idx = liveSources.findIndex((s) => s.url === last.sourceUrl);
      if (idx >= 0) {
        setSourceIdx(idx);
        return;
      }
    }
    setSourceIdx(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customLiveUrl, sourcesSignature]);

  const revealOsd = useCallback(() => {
    setOsdVisible(true);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      setOsdVisible(false);
    }, 4200);
  }, []);

  useEffect(() => {
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
      if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
      if (singleTapTimerRef.current) window.clearTimeout(singleTapTimerRef.current);
    };
  }, []);

  const destroyLivePlayers = useCallback(() => {
    if (stallTimerRef.current) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.pause();
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // ignore teardown error
      }
      mpegtsRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
  }, []);

  const attemptVideoPlay = useCallback(async (video: HTMLVideoElement) => {
    try {
      video.muted = false;
      await video.play();
      setIsMuted(false);
    } catch {
      // Browser autoplay policy blocked unmuted autoplay on initial load — fall back to muted live playback
      try {
        video.muted = true;
        await video.play();
        setIsMuted(true);
      } catch {
        // User will tap play manually
      }
    }
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
    if (!v.muted && v.paused) {
      void v.play().catch(() => {});
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current as FullscreenCapableElement | null;
    const videoEl = videoRef.current as FullscreenCapableVideo | null;
    const doc = document as FullscreenCapableDocument;

    if (isNativeFullscreenActive(doc, videoEl) || pseudoFullscreen) {
      void exitWebFullscreen({
        videoEl,
        doc,
        onExitPseudo: () => setPseudoFullscreen(false),
      });
      return;
    }

    void enterWebFullscreen({
      stageEl: el,
      videoEl,
      isMobile: isMobilePlayback,
      canUseVideoNative: true,
      doc,
      onEnterPseudo: () => setPseudoFullscreen(true),
    });
  }, [isMobilePlayback, pseudoFullscreen]);

  const effectiveFullscreen = isFullscreen || pseudoFullscreen;
  const isRotatedLandscape = shouldUseRotatedLandscape({
    effectiveFullscreen,
    isMobile: isMobilePlayback,
    isPortraitViewport,
    isNativeVideoFullscreen: isNativeVideoFs,
  });

  useEffect(() => {
    syncDocumentFullscreenClass(effectiveFullscreen);
  }, [effectiveFullscreen]);

  const stepChannel = useCallback(
    (delta: number) => {
      if (!activeGroup || activeGroup.channels.length === 0) return;
      autoBootstrapRef.current = false;
      const cur = currentChannelIndexInGroup >= 0 ? currentChannelIndexInGroup : 0;
      const nextIdx = (cur + delta + activeGroup.channels.length) % activeGroup.channels.length;
      setCurrentChannel(activeGroup.channels[nextIdx]);
      setLineIdx(0);
      revealOsd();
    },
    [activeGroup, currentChannelIndexInGroup, revealOsd]
  );

  // Load selected live source playlist with instant persistent SWR cache
  useEffect(() => {
    if (!activeSource) {
      setGroups([]);
      setCurrentChannel(null);
      return;
    }
    let cancelled = false;

    const selectInitialChannel = (loadedGroups: LiveGroup[]) => {
      const last = getLastLiveChannel();
      if (last && last.sourceUrl === activeSource.url) {
        const gIdx = loadedGroups.findIndex((g) => g.name === last.groupName);
        if (gIdx >= 0) {
          const ch = loadedGroups[gIdx].channels.find((c) => c.name === last.channelName);
          if (ch) {
            setGroupIdx(gIdx);
            setCurrentChannel(ch);
            setLineIdx(0);
            return;
          }
        }
      }
      const initialGrpIdx = pickBestInitialGroupIndex(loadedGroups);
      setGroupIdx(initialGrpIdx);
      const firstCh =
        loadedGroups[initialGrpIdx]?.channels[0] || loadedGroups[0]?.channels[0] || null;
      setCurrentChannel(firstCh);
      setLineIdx(0);
    };

    const cached = getCachedLiveSourceGroups(activeSource);
    if (cached && cached.groups.length > 0) {
      setListError(null);
      setGroups(cached.groups);
      selectInitialChannel(cached.groups);
      setLoadingList(false);
      if (cached.isFresh) {
        return;
      }
      // Stale-while-revalidate: refresh playlist silently in background without interrupting playback
      void loadLiveSourceGroups(activeSource, true)
        .then((freshGroups) => {
          if (cancelled || freshGroups.length === 0) return;
          setGroups(freshGroups);
        })
        .catch(() => {
          // Keep cached channel list silently on background refresh failure
        });
      return () => {
        cancelled = true;
      };
    }

    setLoadingList(true);
    setListError(null);

    loadLiveSourceGroups(activeSource)
      .then((loadedGroups) => {
        if (cancelled) return;
        setGroups(loadedGroups);
        selectInitialChannel(loadedGroups);
        setLoadingList(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setGroups([]);
        setLoadingList(false);
        // During initial open, silently try next live source if current playlist is down
        if (
          autoBootstrapRef.current &&
          liveSources.length > 1 &&
          autoFailoverCountRef.current < liveSources.length
        ) {
          autoFailoverCountRef.current += 1;
          setSourceIdx((prev) => (prev + 1) % liveSources.length);
          return;
        }
        setListError(err instanceof Error ? err.message : '直播源列表加载失败');
      });

    return () => {
      cancelled = true;
    };
  }, [activeSource, liveSources.length]);

  // Play selected channel line with smart initial auto-failover
  useEffect(() => {
    if (!activeLine || !videoRef.current) return;
    let cancelled = false;
    const ac = new AbortController();
    destroyLivePlayers();
    probedStreamKindRef.current = 'unknown';
    livePlaybackTrackedRef.current = 'none';
    setLoadingStream(true);
    setStreamError(null);
    setResolutionBadge('');

    const video = videoRef.current;
    const ua = activeLine.ua || activeSource?.ua || 'okhttp/3.15';
    const referer = activeLine.referer || undefined;

    const handleFatalFailover = (msg: string) => {
      if (cancelled) return;
      if (stallTimerRef.current) {
        window.clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }

      // 1. Always try backup lines on the same channel first
      if (currentChannel && lineIdx + 1 < currentChannel.lines.length) {
        setLineIdx((prev) => prev + 1);
        return;
      }

      // 2. During initial cold open, auto-advance to a playable channel or next live source (OK影视 style)
      if (autoBootstrapRef.current && autoFailoverCountRef.current < 8) {
        autoFailoverCountRef.current += 1;
        const chList = activeGroup?.channels || [];
        const curIdx = currentChannel ? chList.findIndex((c) => c.id === currentChannel.id) : -1;
        const triedInThisSource = autoFailoverCountRef.current % 3;
        if (curIdx >= 0 && curIdx + 1 < chList.length && triedInThisSource !== 0) {
          setCurrentChannel(chList[curIdx + 1]);
          setLineIdx(0);
          return;
        }
        if (liveSources.length > 1) {
          setSourceIdx((prev) => (prev + 1) % liveSources.length);
          return;
        }
      }

      setLoadingStream(false);
      setStreamError(msg);
      if (livePlaybackTrackedRef.current !== 'failed') {
        livePlaybackTrackedRef.current = 'failed';
        trackEvent('live_channel_failed', {
          stream_kind: probedStreamKindRef.current,
          error_kind: classifyAnalyticsErrorKind(msg),
        });
      }
    };

    // Guard against silent hanging streams during auto-bootstrap
    if (autoBootstrapRef.current) {
      stallTimerRef.current = window.setTimeout(() => {
        if (cancelled) return;
        const v = videoRef.current;
        if (v && v.readyState < 2 && v.videoWidth === 0) {
          handleFatalFailover('当前频道连接超时，正在切换可用频道');
        }
      }, 14500);
    }

    const startLive = async () => {
      try {
        const probed = await probeLiveStreamFormat(activeLine.url, ua, referer, ac.signal);
        if (cancelled) return;
        probedStreamKindRef.current = probed.format;

        if ((probed.format === 'flv' || probed.format === 'mpegts') && mpegts.isSupported()) {
          const proxiedLive = toAbsoluteProxyUrl(
            buildProxiedUrl(probed.finalUrl, {
              ua,
              referer,
              isLiveStream: true,
            })
          );
          const player = mpegts.createPlayer(
            {
              type: probed.format === 'flv' ? 'flv' : 'mpegts',
              isLive: true,
              url: proxiedLive,
              cors: true,
            },
            {
              enableWorker: true,
              enableStashBuffer: false,
              liveBufferLatencyChasing: true,
              liveBufferLatencyMaxLatency: 3.5,
              liveBufferLatencyMinRemain: 0.6,
            }
          );
          mpegtsRef.current = player;
          player.on(mpegts.Events.ERROR, () => {
            handleFatalFailover('当前直播信号中断，请切换其他频道或线路');
          });
          player.attachMediaElement(video);
          player.load();
          await attemptVideoPlay(video);
          return;
        }

        if (probed.format === 'hls' && Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            liveSyncDurationCount: 2,
            liveMaxLatencyDurationCount: 6,
            manifestLoadingTimeOut: 15000,
            levelLoadingTimeOut: 15000,
            fragLoadingTimeOut: 15000,
            loader: createLiveProxyHlsLoader(ua, referer),
          });
          hlsRef.current = hls;
          hls.loadSource(probed.finalUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!cancelled) void attemptVideoPlay(video);
          });
          hls.on(Hls.Events.ERROR, (_e, data) => {
            if (!data.fatal || cancelled) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
              return;
            }
            handleFatalFailover('当前频道信号暂不可用，请切换其他频道或线路');
          });
          return;
        }

        // Native <video> fallback (MP4 or Safari native HLS)
        video.src = toAbsoluteProxyUrl(
          buildProxiedUrl(probed.finalUrl, {
            ua,
            referer,
            isMediaStream: probed.format === 'mp4',
            isLiveStream: probed.format !== 'mp4',
          })
        );
        await attemptVideoPlay(video);
      } catch (err) {
        if (cancelled) return;
        const rawMsg = err instanceof Error ? err.message : '';
        const friendly =
          !rawMsg || /signal is aborted/i.test(rawMsg)
            ? '频道连接超时，请重试或切换其他频道'
            : rawMsg;
        handleFatalFailover(friendly);
      }
    };

    void startLive();
    revealOsd();

    return () => {
      cancelled = true;
      ac.abort();
      destroyLivePlayers();
    };
  }, [
    activeGroup?.channels,
    activeLine,
    activeSource?.ua,
    attemptVideoPlay,
    currentChannel,
    destroyLivePlayers,
    lineIdx,
    liveSources.length,
    retryNonce,
    revealOsd,
  ]);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) {
        return;
      }
      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
        revealOsd();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        stepChannel(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        stepChannel(1);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
        revealOsd();
      } else if (e.key === 'Escape' && pseudoFullscreen) {
        setPseudoFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pseudoFullscreen, revealOsd, stepChannel, toggleFullscreen, toggleMute, togglePlay]);

  const handleVideoSurfaceClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSourcePickerOpen(false);
    if (isMobilePlayback) {
      const now = Date.now();
      const delta = now - lastTapAtRef.current;
      if (delta > 0 && delta < 280) {
        // Mobile double tap -> play/pause & show controls
        if (singleTapTimerRef.current) {
          window.clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        lastTapAtRef.current = 0;
        revealOsd();
        togglePlay();
      } else {
        // Mobile single tap -> NEVER pause; toggle playback controls visibility
        lastTapAtRef.current = now;
        if (singleTapTimerRef.current) window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = window.setTimeout(() => {
          singleTapTimerRef.current = null;
          if (osdVisible) {
            if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
            setOsdVisible(false);
          } else {
            revealOsd();
          }
        }, 260);
      }
      return;
    }

    // PC (including Windows & macOS clients): single click pauses/resumes & shows controls
    revealOsd();
    togglePlay();
  };

  if (liveSources.length === 0) {
    return (
      <section className="tv-empty-stage" data-testid="live-empty">
        <div className="tv-empty-box">
          <h2>暂未配置电视直播源</h2>
          <p>支持填入 M3U / TXT 直播源地址，或含直播列表的 TVBox 订阅地址</p>
          <button
            type="button"
            className="tv-pill-btn is-primary"
            data-testid="live-empty-config-btn"
            onClick={onOpenLiveConfig}
          >
            配置直播源
          </button>
        </div>
      </section>
    );
  }

  const showOverlayDrawer = drawerOpen && (!isMobilePlayback || effectiveFullscreen);
  const showPortraitChannelPanel = !effectiveFullscreen && isMobilePlayback;

  return (
    <section
      ref={stageRef}
      className={`tv-live-stage ${effectiveFullscreen ? 'is-fullscreen' : ''} ${isRotatedLandscape ? 'is-rotated-landscape' : ''} ${showOverlayDrawer ? 'has-overlay-drawer' : ''}`}
      data-testid="live-tv-view"
      data-input-mode={isMobilePlayback ? 'mobile' : 'pc'}
      data-fullscreen={effectiveFullscreen ? 'true' : 'false'}
      data-rotated-landscape={isRotatedLandscape ? 'true' : 'false'}
    >
      <div
        className="tv-live-video-wrap ph-no-capture"
        data-ph-no-capture="true"
        onMouseMove={!isMobilePlayback ? revealOsd : undefined}
        onDoubleClick={(e) => {
          if (isMobilePlayback) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, select, .tv-live-drawer, .tv-player-error-card')) {
            return;
          }
          toggleFullscreen();
        }}
      >
        <video
          ref={videoRef}
          data-testid="live-video-element"
          data-ph-no-capture="true"
          className="tv-live-video ph-no-capture"
          style={{ objectFit: RATIO_OPTIONS[ratioIdx].key }}
          playsInline
          onClick={handleVideoSurfaceClick}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth > 0) {
              const badge =
                v.videoWidth >= 3600
                  ? '4K'
                  : v.videoWidth >= 1900
                    ? '1080P'
                    : v.videoWidth >= 1200
                      ? '720P'
                      : '';
              setResolutionBadge(badge);
            }
          }}
          onPlaying={() => {
            if (stallTimerRef.current) {
              window.clearTimeout(stallTimerRef.current);
              stallTimerRef.current = null;
            }
            autoBootstrapRef.current = false;
            autoFailoverCountRef.current = 0;
            setIsPlaying(true);
            setLoadingStream(false);
            setStreamError(null);
            if (livePlaybackTrackedRef.current === 'none') {
              livePlaybackTrackedRef.current = 'played';
              trackEvent('live_channel_played', {
                stream_kind: probedStreamKindRef.current,
              });
            }
            if (activeSource && activeGroup && currentChannel) {
              setLastLiveChannel({
                sourceUrl: activeSource.url,
                groupName: activeGroup.name,
                channelName: currentChannel.name,
              });
            }
          }}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onCanPlay={() => setLoadingStream(false)}
          onWaiting={() => setLoadingStream(true)}
          onError={() => {
            if (!hlsRef.current && !mpegtsRef.current) {
              setLoadingStream(false);
              setStreamError('当前频道无法解码播放，请切换其他频道');
              if (livePlaybackTrackedRef.current !== 'failed') {
                livePlaybackTrackedRef.current = 'failed';
                trackEvent('live_channel_failed', {
                  stream_kind: probedStreamKindRef.current,
                  error_kind: 'media_error',
                });
              }
            }
          }}
        />

        {loadingStream && !streamError && (
          <div className="tv-player-center-status" data-testid="live-loading-indicator">
            <div className="tv-spinner" />
            <span>正在连接 {currentChannel?.name || '直播频道'} …</span>
          </div>
        )}

        {streamError && (
          <div
            className="tv-player-error-card"
            data-testid="live-error-card"
            onClick={(e) => e.stopPropagation()}
          >
            <p>{streamError}</p>
            <div className="tv-error-actions">
              <button
                type="button"
                className="tv-pill-btn is-primary"
                onClick={() => setRetryNonce((n) => n + 1)}
              >
                <RefreshCw size={14} /> 重试
              </button>
              {currentChannel && currentChannel.lines.length > 1 && (
                <button
                  type="button"
                  className="tv-pill-btn"
                  onClick={() => setLineIdx((lineIdx + 1) % currentChannel.lines.length)}
                >
                  <Radio size={14} /> 换线路
                </button>
              )}
              <button
                type="button"
                className="tv-pill-btn"
                onClick={() => stepChannel(1)}
              >
                <SkipForward size={14} /> 下一台
              </button>
            </div>
          </div>
        )}

        {/* Top Live OSD Info Bar */}
        {osdVisible && (
          <div
            className="tv-live-osd-top"
            data-testid="live-current-channel-hud"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-live-osd-title-group">
              <span className="tv-live-dot">LIVE</span>
              {currentChannelIndexInGroup >= 0 && (
                <span className="tv-live-ch-num">
                  {formatChannelNumber(currentChannelIndexInGroup)}
                </span>
              )}
              <strong className="tv-live-ch-name">{currentChannel?.name || '电视直播'}</strong>
              {resolutionBadge && <span className="tv-spec-badge">{resolutionBadge}</span>}
              {activeSource && (
                <span className="tv-spec-badge is-accent tv-hide-xs">{activeSource.name}</span>
              )}
            </div>

            {isMuted && (
              <button
                type="button"
                className="tv-pill-btn is-primary is-subtle"
                data-testid="live-unmute-btn"
                onClick={toggleMute}
              >
                <VolumeX size={14} /> 取消静音
              </button>
            )}
          </div>
        )}

        {/* Bottom Live Player Control Bar (Full Lucide Controls + Fullscreen) */}
        {osdVisible && (
          <div
            className="tv-live-osd-bottom"
            data-testid="live-player-controls"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-osd-controls-left">
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-play-toggle-btn"
                onClick={togglePlay}
                aria-label={isPlaying ? '暂停' : '播放'}
                title={isPlaying ? '暂停' : '播放'}
              >
                {isPlaying ? <Pause size={17} /> : <Play size={17} />}
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-prev-ch-btn"
                onClick={() => stepChannel(-1)}
                aria-label="上一台"
                title="上一台"
              >
                <SkipBack size={16} />
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-next-ch-btn"
                onClick={() => stepChannel(1)}
                aria-label="下一台"
                title="下一台"
              >
                <SkipForward size={16} />
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-mute-btn"
                onClick={toggleMute}
                aria-label={isMuted ? '取消静音' : '静音'}
                title={isMuted ? '取消静音' : '静音'}
              >
                {isMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-refresh-btn"
                onClick={() => setRetryNonce((n) => n + 1)}
                aria-label="刷新信号"
                title="刷新信号"
              >
                <RefreshCw size={15} />
              </button>
            </div>

            <div className="tv-osd-controls-right">
              {(!isMobilePlayback || effectiveFullscreen) && (
                <button
                  type="button"
                  className={`tv-pill-btn tv-player-ctrl-btn ${drawerOpen ? 'is-active' : ''}`}
                  data-testid="live-drawer-toggle-btn"
                  onClick={() => setDrawerOpen((prev) => !prev)}
                  aria-label="频道列表"
                  title="频道列表"
                >
                  <ListVideo size={16} />
                  <span className="tv-hide-xs">频道</span>
                </button>
              )}
              {currentChannel && currentChannel.lines.length > 1 && (
                <button
                  type="button"
                  className="tv-pill-btn tv-player-ctrl-btn"
                  data-testid="live-line-switch-btn"
                  onClick={() => setLineIdx((lineIdx + 1) % currentChannel.lines.length)}
                  aria-label="切换线路"
                  title="切换线路"
                >
                  <Radio size={15} />
                  <span>
                    {lineIdx + 1}/{currentChannel.lines.length}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn"
                data-testid="live-ratio-btn"
                onClick={() => setRatioIdx((prev) => (prev + 1) % RATIO_OPTIONS.length)}
                aria-label="画面比例"
                title={`画面比例：${RATIO_OPTIONS[ratioIdx].label}`}
              >
                <RectangleHorizontal size={15} />
                <span className="tv-hide-xs">{RATIO_OPTIONS[ratioIdx].label}</span>
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-open-config-btn"
                onClick={onOpenLiveConfig}
                aria-label="配置直播源"
                title="配置直播源"
              >
                <Settings2 size={15} />
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                data-testid="live-fullscreen-btn"
                onClick={toggleFullscreen}
                aria-label={effectiveFullscreen ? '退出全屏' : '全屏'}
                title={effectiveFullscreen ? '退出全屏' : '全屏'}
              >
                {effectiveFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
            </div>
          </div>
        )}

        {/* OK影视-Style Translucent 2-Column Overlay Drawer (Desktop + Fullscreen) */}
        {showOverlayDrawer && (
          <aside
            className="tv-live-drawer tv-live-drawer-overlay"
            data-testid="live-channel-drawer"
            onClick={(e) => e.stopPropagation()}
          >
            {liveSources.length > 1 && (
              <div className="tv-live-drawer-sourcebar">
                <button
                  type="button"
                  className="tv-live-source-trigger"
                  data-testid="live-source-switcher-btn"
                  onClick={() => setSourcePickerOpen((v) => !v)}
                >
                  <span>{activeSource?.name || '直播源'}</span>
                  <ChevronDown size={14} />
                </button>
                {sourcePickerOpen && (
                  <div className="tv-live-source-popover" data-testid="live-source-popover">
                    {liveSources.map((src, idx) => (
                      <button
                        key={`${src.name}-${src.url}-${idx}`}
                        type="button"
                        data-testid={`live-source-${idx}`}
                        className={`tv-live-item ${idx === safeSourceIdx ? 'is-active' : ''}`}
                        onClick={() => {
                          autoBootstrapRef.current = false;
                          setSourceIdx(idx);
                          setSourcePickerOpen(false);
                        }}
                      >
                        <span>{src.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="tv-live-drawer-cols">
              <div className="tv-live-col tv-live-groups-col">
                {loadingList ? (
                  <div className="tv-live-placeholder">加载中…</div>
                ) : listError ? (
                  <div className="tv-live-placeholder">{listError}</div>
                ) : (
                  groups.map((grp, idx) => (
                    <button
                      key={`${grp.name}-${idx}`}
                      type="button"
                      data-testid={`live-group-${idx}`}
                      className={`tv-live-item tv-live-group-item ${idx === groupIdx ? 'is-active' : ''}`}
                      onClick={() => setGroupIdx(idx)}
                    >
                      <span>{grp.name}</span>
                    </button>
                  ))
                )}
              </div>

              <div className="tv-live-col tv-live-channels-col">
                {(activeGroup?.channels || []).map((ch, idx) => {
                  const selected = currentChannel?.id === ch.id;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      data-testid={`live-channel-item-${idx}`}
                      className={`tv-live-item tv-live-ch-item ${selected ? 'is-active' : ''}`}
                      onClick={() => {
                        autoBootstrapRef.current = false;
                        setCurrentChannel(ch);
                        setLineIdx(0);
                        if (isMobilePlayback) setDrawerOpen(false);
                      }}
                    >
                      <span className="tv-live-ch-idx">{formatChannelNumber(idx)}</span>
                      <span className="tv-ch-title">{ch.name}</span>
                      {ch.lines.length > 1 && <small>{ch.lines.length}线</small>}
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Portrait Mobile Clean 2-Column OK影视 Channel Panel Below 16:9 Video */}
      {showPortraitChannelPanel && (
        <aside className="tv-live-drawer tv-live-drawer-mobile" data-testid="live-channel-drawer">
          {liveSources.length > 1 && (
            <div className="tv-live-drawer-sourcebar">
              <button
                type="button"
                className="tv-live-source-trigger"
                data-testid="live-source-switcher-btn"
                onClick={() => setSourcePickerOpen((v) => !v)}
              >
                <span>直播源：{activeSource?.name}</span>
                <ChevronDown size={14} />
              </button>
              <span className="tv-live-count-hint">{activeGroup?.channels.length || 0} 个频道</span>
              {sourcePickerOpen && (
                <div className="tv-live-source-popover" data-testid="live-source-popover">
                  {liveSources.map((src, idx) => (
                    <button
                      key={`${src.name}-${src.url}-${idx}`}
                      type="button"
                      data-testid={`live-source-${idx}`}
                      className={`tv-live-item ${idx === safeSourceIdx ? 'is-active' : ''}`}
                      onClick={() => {
                        autoBootstrapRef.current = false;
                        setSourceIdx(idx);
                        setSourcePickerOpen(false);
                      }}
                    >
                      <span>{src.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="tv-live-drawer-cols">
            <div className="tv-live-col tv-live-groups-col">
              {loadingList ? (
                <div className="tv-live-placeholder">加载中…</div>
              ) : listError ? (
                <div className="tv-live-placeholder">{listError}</div>
              ) : (
                groups.map((grp, idx) => (
                  <button
                    key={`${grp.name}-${idx}`}
                    type="button"
                    data-testid={`live-group-${idx}`}
                    className={`tv-live-item tv-live-group-item ${idx === groupIdx ? 'is-active' : ''}`}
                    onClick={() => setGroupIdx(idx)}
                  >
                    <span>{grp.name}</span>
                  </button>
                ))
              )}
            </div>

            <div className="tv-live-col tv-live-channels-col">
              {(activeGroup?.channels || []).map((ch, idx) => {
                const selected = currentChannel?.id === ch.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    data-testid={`live-channel-item-${idx}`}
                    className={`tv-live-item tv-live-ch-item ${selected ? 'is-active' : ''}`}
                    onClick={() => {
                      autoBootstrapRef.current = false;
                      setCurrentChannel(ch);
                      setLineIdx(0);
                    }}
                  >
                    <span className="tv-live-ch-idx">{formatChannelNumber(idx)}</span>
                    <span className="tv-ch-title">{ch.name}</span>
                    {ch.lines.length > 1 && <small>{ch.lines.length}线</small>}
                  </button>
                );
              })}
            </div>
          </div>
        </aside>
      )}
    </section>
  );
};
