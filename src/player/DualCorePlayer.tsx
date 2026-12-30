import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Bell,
  BellRing,
  ChevronLeft,
  Download,
  ExternalLink,
  FastForward,
  Gauge,
  ListVideo,
  Maximize2,
  MessageSquareOff,
  MessageSquareText,
  Minimize2,
  MoreVertical,
  Pause,
  Play,
  Radio,
  RectangleHorizontal,
  Rewind,
  SkipForward,
  SlidersHorizontal,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import mpegts from 'mpegts.js';
import { classifyAnalyticsErrorKind, trackEvent } from '../analytics/posthog';
import {
  isWebNetdiskClientOnlyError,
  stripWebNetdiskClientOnlyTag,
} from '../auth/webAccess';
import { formatCleanLineLabel } from '../components/DetailModalView';
import { OfflineCachePickerModal } from '../components/OfflineCacheManager';
import {
  extractCloudAuthProvider,
  inferCloudProviderFromHint,
  isCloudAuthRequiredError,
  isCloudShareExpiredOrDeadError,
  releaseActiveNetdiskTempForPlayback,
  stripCloudAuthTag,
} from '../engine/adapters/netdiskAdapter';
import { CLOUD_PROVIDER_META } from '../engine/cloudQrAuth';
import {
  type DanmakuComment,
  type DanmakuEpisodeSession,
  resolveDanmakuSession,
} from '../engine/danmaku';
import {
  matchRelayEpisodeIndex,
  resolveEpisodePlayback,
} from '../engine/spiderRouter';
import { desktopOfflineCacheManager } from '../engine/desktopOfflineCache';
import {
  getFollowRecordByTitle,
  markFollowUpdateRead,
  toggleFollowSeries,
} from '../storage/followStore';
import {
  getPlayerSettings,
  getVodSkipConfig,
  hasCloudCredential,
  resolveIntroStartSec,
  savePlayerSettings,
  saveVodSkipConfig,
  saveWatchProgress,
  shouldTriggerOutroSkip,
  VOD_SKIP_MAX_SEC,
} from '../storage/localStore';
import { scheduleSyncPush } from '../sync/e2eeSync';
import {
  awaitPendingHlsPrefetchPlan,
  buildProxiedUrl,
  fetchProxyThroughputStats,
  isTauriRuntime,
  resolveProxyBase,
  toAbsoluteProxyUrl,
} from '../transport/proxyClient';
import type {
  CloudProviderKey,
  ExternalSubtitle,
  TvBoxSubscription,
  VodDetail,
  VodEpisode,
  VodPlayLine,
  VodSkipConfig,
} from '../types/tvbox';
import { isMobilePlaybackDevice } from '../utils/deviceEnv';
import { countRealEpisodesFromEpisodes } from '../utils/mediaTitle';
import { DanmakuCanvas } from './DanmakuCanvas';
import {
  canUseVideoWebkitFullscreen,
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
} from './fullscreenController';
import {
  classifySlideGesture,
  computeSeekTargetSec,
  computeVerticalFraction,
  isInEdgeExclusionZone,
  type PlayerSlideGestureMode,
} from './playerGestureMath';
import { MkvWebCodecsSession, type MkvTrackInfo } from './mkvWebCodecsCore';
import {
  decodeSubtitleBytes,
  findActiveSubtitleText,
  parseSubtitleText,
  type SubtitleCue,
} from './subtitleParser';
import {
  createWebPrefetchHlsLoader,
  WebHlsPrefetchPool,
} from './webHlsAccelerator';
import {
  addNativeMpvSubContent,
  checkNativeMpvAvailability,
  formatMpvTrackLabel,
  getDesktopWindowFullscreen,
  getNativeMpvState,
  openNativeMpv,
  openNativeMpvPlaylist,
  seekNativeMpv,
  selectNativeMpvAudioTrack,
  selectNativeMpvSubTrack,
  setDesktopWindowFullscreen,
  setNativeMpvAspectMode,
  setNativeMpvHdrPassthrough,
  setNativeMpvMuted,
  setNativeMpvSpeed,
  setNativeMpvVolume,
  stopNativeMpv,
  toggleNativeMpvPause,
  type MpvExternalSubtitle,
  type MpvMediaTrack,
} from './nativeMpvBridge';

interface WebTrackItem {
  id: number;
  label: string;
  selected: boolean;
  source: 'hls' | 'mkv' | 'native';
}

interface ExternalSubTrackItem {
  id: string;
  url: string;
  name: string;
  lang?: string;
  format?: string;
  localCues?: SubtitleCue[];
}

function formatFriendlyWebLang(raw?: string): string {
  const code = (raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (!code || code === 'und' || code === 'unknown') return '';
  if (code === 'zh-hans' || code === 'zh-cn' || code === 'chs' || code === 'cmn') return '简体中文';
  if (code === 'zh-hant' || code === 'zh-tw' || code === 'zh-hk' || code === 'cht') return '繁体中文';
  if (code === 'yue' || code === 'zh-yue') return '粤语';
  if (code === 'zh' || code === 'chi' || code === 'zho') return '中文';
  if (code === 'en' || code === 'eng' || code.startsWith('en-')) return '英语';
  if (code === 'ja' || code === 'jpn') return '日语';
  if (code === 'ko' || code === 'kor') return '韩语';
  return code.toUpperCase();
}

function formatWebTrackLabel(
  name: string | undefined,
  lang: string | undefined,
  codec: string | undefined,
  fallbackPrefix: string,
  index: number
): string {
  const cleanName = (name || '').trim();
  const langLabel = formatFriendlyWebLang(lang);
  const base =
    cleanName && cleanName.toLowerCase() !== 'und'
      ? cleanName
      : langLabel || `${fallbackPrefix} ${index + 1}`;
  const meta: string[] = [];
  if (
    langLabel &&
    cleanName &&
    !cleanName.toLowerCase().includes(langLabel.toLowerCase()) &&
    !(lang && cleanName.toLowerCase().includes(lang.toLowerCase()))
  ) {
    meta.push(langLabel);
  }
  if (codec) {
    const rawCodec = codec
      .replace(/^A_/, '')
      .replace(/^S_TEXT\//, '')
      .replace(/^UTF8$/i, 'SRT')
      .trim();
    const cleanCodec = /^mp4a\.40\./i.test(rawCodec)
      ? 'AAC'
      : /^ec-?3$/i.test(rawCodec)
        ? 'EAC3'
        : /^ac-?3$/i.test(rawCodec)
          ? 'AC3'
          : /^dts[cehl]?$/i.test(rawCodec)
            ? 'DTS'
            : rawCodec.toUpperCase();
    if (cleanCodec && !base.toUpperCase().includes(cleanCodec)) {
      meta.push(cleanCodec);
    }
  }
  return meta.length > 0 ? `${base} (${meta.join(' · ')})` : base;
}

interface DualCorePlayerProps {
  detail: VodDetail;
  initialLineIndex: number;
  initialEpisodeIndex: number;
  initialPositionSec?: number;
  authRetryNonce?: number;
  relayResolving?: boolean;
  relayError?: string | null;
  pendingEpisodeName?: string;
  offlineEntryId?: string | null;
  subscription: TvBoxSubscription | null;
  onRouteSelectionChange?: (lineIndex: number, episodeIndex: number) => void;
  onRefreshStaleDetail?: () => Promise<VodDetail | null>;
  onRetryRelay?: () => void;
  onSearchOtherSites?: (title: string) => void;
  onOpenQrLogin?: (provider: CloudProviderKey) => void;
  onOpenAppDownloadGate?: (contextLabel?: string) => void;
  onOpenOfflineCacheManager?: () => void;
  onOpenOfflineDetail?: (entryId: string) => void;
  onClose: () => void;
  onProgressSaved?: () => void;
}

const SPEED_OPTIONS = [0.75, 1.0, 1.25, 1.5, 2.0, 3.0];
const RATIO_OPTIONS: Array<{ key: 'contain' | 'cover' | 'fill'; label: string }> = [
  { key: 'contain', label: '适应' },
  { key: 'cover', label: '铺满' },
  { key: 'fill', label: '拉伸' },
];

const SKIP_PRESET_OPTIONS = [0, 30, 60, 90, 120] as const;

function formatSkipBadgeLabel(sec: number): string {
  if (sec <= 0) return '关闭';
  if (sec < 60 || (SKIP_PRESET_OPTIONS as readonly number[]).includes(sec)) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTransferSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps < 32 * 1024) return '';
  const mb = bps / (1024 * 1024);
  if (mb >= 1) return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)} MB/s`;
  return `${Math.round(bps / 1024)} KB/s`;
}

export function formatDurationClock(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function isNetdiskEpisodeUrl(rawEpUrl: string | undefined): boolean {
  const url = (rawEpUrl || '').trim();
  return (
    url.startsWith('nd:') ||
    url.startsWith('quark:') ||
    url.startsWith('quark-direct:') ||
    url.startsWith('quark-share:')
  );
}

export function shouldIgnoreStageDoubleClick(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  return Boolean(
    el.closest(
      'button, a, input, select, textarea, label, summary, details, [role="button"], .tv-osd-top, .tv-osd-bottom, .tv-osd-drawer, .tv-player-error-card'
    )
  );
}

function findBestMatchingEpisodeIndex(
  currentEpName: string | undefined,
  targetEpisodes: VodEpisode[],
  fallbackIdx: number
): number {
  if (targetEpisodes.length === 0) return 0;
  if (currentEpName) {
    const exact = targetEpisodes.findIndex((e) => e.name === currentEpName);
    if (exact >= 0) return exact;
    const numMatch = currentEpName.match(/(\d+)/);
    if (numMatch) {
      const targetNum = Number(numMatch[1]);
      const byNum = targetEpisodes.findIndex((e) => {
        const m = e.name.match(/(\d+)/);
        return m && Number(m[1]) === targetNum;
      });
      if (byNum >= 0) return byNum;
    }
  }
  return Math.min(fallbackIdx, targetEpisodes.length - 1);
}

export const DualCorePlayer: React.FC<DualCorePlayerProps> = ({
  detail,
  initialLineIndex,
  initialEpisodeIndex,
  initialPositionSec = 0,
  authRetryNonce = 0,
  relayResolving = false,
  relayError = null,
  pendingEpisodeName,
  offlineEntryId = null,
  subscription,
  onRouteSelectionChange,
  onRefreshStaleDetail,
  onRetryRelay,
  onSearchOtherSites,
  onOpenQrLogin,
  onOpenAppDownloadGate,
  onOpenOfflineCacheManager,
  onOpenOfflineDetail,
  onClose,
  onProgressSaved,
}) => {
  const isOfflineMode = Boolean(offlineEntryId);
  const [cachePickerOpen, setCachePickerOpen] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const webPrefetchPoolRef = useRef<WebHlsPrefetchPool | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);
  const mkvSessionRef = useRef<MkvWebCodecsSession | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const noVideoTrackTimerRef = useRef<number | null>(null);
  const initialStallTimerRef = useRef<number | null>(null);
  const midPlayStallTimerRef = useRef<number | null>(null);
  const pendingSeekSecRef = useRef<number>(initialPositionSec);
  const mp4ProxyRetriedRef = useRef<boolean>(false);
  const mkvFallbackTriedRef = useRef<boolean>(false);
  const staleDetailRefreshedUrlRef = useRef<string>('');
  const triedOnlineLinesRef = useRef<Set<number>>(new Set());
  const resolvedStreamUrlRef = useRef<string>('');
  const resolvedFormatRef = useRef<'hls' | 'mp4' | 'mkv' | 'flv' | 'magnet'>('hls');
  const resolvedSkipProxyRef = useRef<boolean>(false);
  const resolvedGeoBlockedRef = useRef<boolean>(false);
  const playbackTrackedRef = useRef<'none' | 'started' | 'failed'>('none');
  const activeCoreKindRef = useRef<'hls-js' | 'mpegts' | 'wasm-webcodecs' | 'native' | 'native-mpv'>('native');
  const mpvLastPersistedAtRef = useRef<number>(0);
  const mpvAutoNextTriggeredRef = useRef<boolean>(false);
  const mpvErrorHandledRef = useRef<boolean>(false);

  const [lineIdx, setLineIdx] = useState(initialLineIndex);
  const [epIdx, setEpIdx] = useState(initialEpisodeIndex);
  const [manualRetryNonce, setManualRetryNonce] = useState(0);
  const detailHydrationKey = `${detail.siteKey}::${detail.vod_id}::${detail.playLines.length > 0 ? 1 : 0}`;
  const [prevPropSel, setPrevPropSel] = useState({
    line: initialLineIndex,
    ep: initialEpisodeIndex,
    detailKey: detailHydrationKey,
  });

  if (
    prevPropSel.line !== initialLineIndex ||
    prevPropSel.ep !== initialEpisodeIndex ||
    prevPropSel.detailKey !== detailHydrationKey
  ) {
    setPrevPropSel({
      line: initialLineIndex,
      ep: initialEpisodeIndex,
      detailKey: detailHydrationKey,
    });
    setLineIdx(initialLineIndex);
    setEpIdx(initialEpisodeIndex);
  }

  useEffect(() => {
    triedOnlineLinesRef.current.clear();
  }, [initialLineIndex, initialEpisodeIndex, detailHydrationKey]);

  const [settings, setSettings] = useState(getPlayerSettings);
  const [vodSkip, setVodSkip] = useState<VodSkipConfig>(() =>
    getVodSkipConfig(detail.siteKey, detail.vod_id, detail.vod_name)
  );
  const vodSkipRef = useRef<VodSkipConfig>(vodSkip);
  vodSkipRef.current = vodSkip;
  const outroTriggeredEpKeyRef = useRef<string>('');
  const outroSuppressedEpKeyRef = useRef<string>('');
  const danmakuEnabled = settings.danmakuEnabled !== false;
  const [danmakuComments, setDanmakuComments] = useState<DanmakuComment[]>([]);
  const danmakuSessionRef = useRef<DanmakuEpisodeSession | null>(null);
  const currentTimeRef = useRef<number>(0);
  const [activeCore, setActiveCore] = useState<'hls-native' | 'wasm-webcodecs' | 'native-mpv'>('hls-native');

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rawPlayUrl, setRawPlayUrl] = useState('');
  const [externalPlayUrl, setExternalPlayUrl] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [isNativeVideoFs, setIsNativeVideoFs] = useState(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState<boolean>(() =>
    isPortraitViewportNow()
  );
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [resolutionBadge, setResolutionBadge] = useState('');
  const [mpvHdrBadge, setMpvHdrBadge] = useState<'' | 'HDR' | '杜比视界'>('');
  const [mpvHdrActive, setMpvHdrActive] = useState(false);
  const [mpvHdrPassthrough, setMpvHdrPassthrough] = useState<boolean>(
    () => getPlayerSettings().hdrPassthrough !== false
  );
  const [mpvAudioTracks, setMpvAudioTracks] = useState<MpvMediaTrack[]>([]);
  const [mpvSubTracks, setMpvSubTracks] = useState<MpvMediaTrack[]>([]);
  const [webAudioTracks, setWebAudioTracks] = useState<WebTrackItem[]>([]);
  const [webSubTracks, setWebSubTracks] = useState<WebTrackItem[]>([]);
  const [externalSubTracks, setExternalSubTracks] = useState<ExternalSubTrackItem[]>([]);
  const [activeExternalSubId, setActiveExternalSubId] = useState<string | null>(null);
  const externalCueCacheRef = useRef<Map<string, SubtitleCue[]>>(new Map());
  const activeExternalCuesRef = useRef<SubtitleCue[]>([]);
  const localSubInputRef = useRef<HTMLInputElement | null>(null);
  const [mpvEngineBadge, setMpvEngineBadge] = useState('');
  const [mpvSurfaceAligned, setMpvSurfaceAligned] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [ratioIdx, setRatioIdx] = useState(0);
  const [osdVisible, setOsdVisible] = useState(true);
  const [isMobilePlayback, setIsMobilePlayback] = useState<boolean>(() => isMobilePlaybackDevice());
  const effectiveFullscreen = isFullscreen || pseudoFullscreen;
  const isRotatedLandscape = shouldUseRotatedLandscape({
    effectiveFullscreen,
    isMobile: isMobilePlayback,
    isPortraitViewport,
    isNativeVideoFullscreen: isNativeVideoFs,
  });
  const isRotatedLandscapeRef = useRef(isRotatedLandscape);
  isRotatedLandscapeRef.current = isRotatedLandscape;
  const mobileTapTimerRef = useRef<number | null>(null);
  const lastMobileTapAtRef = useRef<number>(0);
  const [stageBrightness, setStageBrightness] = useState<number>(1);
  const stageBrightnessRef = useRef<number>(1);
  stageBrightnessRef.current = stageBrightness;
  const mpvVolumeRef = useRef<number>(100);
  const suppressStageClickUntilRef = useRef<number>(0);
  const [slideGestureHud, setSlideGestureHud] = useState<{
    mode: PlayerSlideGestureMode;
    fraction: number;
    seekTargetSec: number;
    seekDeltaSec: number;
    durationSec: number;
  } | null>(null);
  const externalClockSampleRef = useRef<{
    posMs: number;
    sampledAtMs: number;
    speed: number;
    playing: boolean;
  }>({ posMs: 0, sampledAtMs: 0, speed: 1, playing: false });

  useEffect(() => {
    const syncViewport = () => {
      setIsMobilePlayback(isMobilePlaybackDevice());
      setIsPortraitViewport(isPortraitViewportNow());
    };
    const onFsChange = () => {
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
    const onVisChange = () => {
      if (!document.hidden) {
        webPrefetchPoolRef.current?.resume();
      }
    };
    const vidEl = videoRef.current;
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('visibilitychange', onVisChange);
    vidEl?.addEventListener('webkitbeginfullscreen', onVideoBeginFs as EventListener);
    vidEl?.addEventListener('webkitendfullscreen', onVideoEndFs as EventListener);
    if (isTauriRuntime()) {
      void getDesktopWindowFullscreen().then((fs) => setIsFullscreen(fs));
    }
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('visibilitychange', onVisChange);
      vidEl?.removeEventListener('webkitbeginfullscreen', onVideoBeginFs as EventListener);
      vidEl?.removeEventListener('webkitendfullscreen', onVideoEndFs as EventListener);
      syncDocumentFullscreenClass(false);
      tryUnlockOrientation();
      if (mobileTapTimerRef.current) {
        window.clearTimeout(mobileTapTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    syncDocumentFullscreenClass(effectiveFullscreen);
  }, [effectiveFullscreen]);

  useEffect(() => {
    const onPageExit = () => {
      void releaseActiveNetdiskTempForPlayback();
    };
    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);
    return () => {
      window.removeEventListener('pagehide', onPageExit);
      window.removeEventListener('beforeunload', onPageExit);
    };
  }, []);

  useEffect(() => {
    const revealNativeSurface = activeCore === 'native-mpv' && mpvSurfaceAligned;
    document.documentElement.classList.toggle('tv-native-mpv-active', revealNativeSurface);
    return () => {
      document.documentElement.classList.remove('tv-native-mpv-active');
    };
  }, [activeCore, mpvSurfaceAligned]);
  const [activeSubPanel, setActiveSubPanel] = useState<
    'none' | 'episodes' | 'lines' | 'more'
  >('none');
  const [subtitleCue, setSubtitleCue] = useState('');
  const [nowClock, setNowClock] = useState('');
  const [isFollowed, setIsFollowed] = useState(() => Boolean(getFollowRecordByTitle(detail.vod_name)));

  useEffect(() => {
    if (!detail.vod_name) {
      setIsFollowed(false);
      return;
    }
    const syncFollow = () => {
      const rec = getFollowRecordByTitle(detail.vod_name);
      setIsFollowed(Boolean(rec));
      if (rec?.hasUnreadUpdate) {
        markFollowUpdateRead(detail.vod_name);
      }
    };
    syncFollow();
    window.addEventListener('tvbox-follows-updated', syncFollow);
    return () => window.removeEventListener('tvbox-follows-updated', syncFollow);
  }, [detail.vod_name]);

  const handleToggleFollow = useCallback(() => {
    const res = toggleFollowSeries(detail);
    setIsFollowed(res.followed);
  }, [detail]);
  const [speedLabel, setSpeedLabel] = useState('');
  const clientBytesWindowRef = useRef<{ bytes: number; ts: number }>({
    bytes: 0,
    ts: Date.now(),
  });

  const recordClientStreamBytes = useCallback((deltaBytes: number) => {
    if (deltaBytes > 0) {
      clientBytesWindowRef.current.bytes += deltaBytes;
    }
  }, []);

  const safeLineIdx = lineIdx < detail.playLines.length ? lineIdx : 0;
  const currentLine: VodPlayLine | undefined = detail.playLines[safeLineIdx];
  const safeEpIdx =
    currentLine && epIdx < currentLine.episodes.length
      ? epIdx
      : Math.max(0, (currentLine?.episodes.length || 1) - 1);
  const currentEpisode = currentLine?.episodes[safeEpIdx];
  const effectiveEpisodeUrl = currentEpisode?.url || '';
  const currentEpKey = `${detail.siteKey}::${detail.vod_id}::${safeLineIdx}::${safeEpIdx}`;
  const hasNextEpisode = Boolean(currentLine && safeEpIdx + 1 < currentLine.episodes.length);
  currentTimeRef.current = currentTime;

  const danmakuEpisodeLabel = currentEpisode?.name || pendingEpisodeName || '';
  const danmakuTotalRealEps = currentLine
    ? countRealEpisodesFromEpisodes(currentLine.episodes).realCount
    : 0;

  useEffect(() => {
    const syncSettings = () => setSettings(getPlayerSettings());
    window.addEventListener('tvbox-player-settings-updated', syncSettings);
    return () => window.removeEventListener('tvbox-player-settings-updated', syncSettings);
  }, []);

  useEffect(() => {
    const syncVodSkip = () => {
      const next = getVodSkipConfig(detail.siteKey, detail.vod_id, detail.vod_name);
      vodSkipRef.current = next;
      setVodSkip(next);
    };
    syncVodSkip();
    window.addEventListener('tvbox-vod-skip-updated', syncVodSkip);
    return () => window.removeEventListener('tvbox-vod-skip-updated', syncVodSkip);
  }, [detail.siteKey, detail.vod_id, detail.vod_name]);

  useEffect(() => {
    outroTriggeredEpKeyRef.current = '';
    outroSuppressedEpKeyRef.current = '';
  }, [currentEpKey]);

  useEffect(() => {
    danmakuSessionRef.current = null;
    setDanmakuComments([]);
    if (!danmakuEnabled) return;

    if (isOfflineMode) {
      const targetEntryId = currentEpisode?.url || offlineEntryId;
      if (!targetEntryId) return;
      let active = true;
      void desktopOfflineCacheManager.loadDanmaku(targetEntryId).then((list) => {
        if (active) setDanmakuComments(list);
      });
      return () => {
        active = false;
      };
    }

    if (!detail.vod_name) return;

    const controller = new AbortController();
    let active = true;
    const initPosMs = Math.max(0, Math.round((currentTimeRef.current || pendingSeekSecRef.current || 0) * 1000));

    void resolveDanmakuSession(
      {
        title: detail.vod_name,
        episodeName: danmakuEpisodeLabel,
        episodeIndex: safeEpIdx,
        totalRealEpisodes: danmakuTotalRealEps,
        year: detail.vod_year || '',
        durationSec: Math.round(duration || 0),
      },
      initPosMs,
      controller.signal
    ).then((session) => {
      if (!active || controller.signal.aborted || !session) return;
      danmakuSessionRef.current = session;
      setDanmakuComments(session.comments);
    });

    const timer = window.setInterval(() => {
      const s = danmakuSessionRef.current;
      if (!s || controller.signal.aborted) return;
      const liveMs = Math.max(
        0,
        Math.round((activeCore === 'native-mpv' ? currentTimeRef.current : videoRef.current?.currentTime || currentTimeRef.current) * 1000)
      );
      void s.ensureWindowLoaded(liveMs, controller.signal).then((updated) => {
        if (!active || controller.signal.aborted) return;
        setDanmakuComments((prev) =>
          prev === updated && prev.length === updated.length ? prev : updated
        );
      });
    }, 3500);

    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOfflineMode, offlineEntryId, currentEpisode?.url, danmakuEnabled, detail.vod_name, detail.vod_year, danmakuEpisodeLabel, safeEpIdx]);

  const getDanmakuTimeMs = useCallback(() => {
    if (activeCore === 'native-mpv' || activeCore === 'wasm-webcodecs') {
      const sample = externalClockSampleRef.current;
      if (sample.sampledAtMs > 0) {
        if (!sample.playing) return Math.max(0, sample.posMs);
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const elapsed = Math.min(800, Math.max(0, now - sample.sampledAtMs));
        return Math.max(0, sample.posMs + elapsed * sample.speed);
      }
      return Math.max(0, currentTimeRef.current * 1000);
    }
    return Math.max(0, (videoRef.current?.currentTime ?? currentTimeRef.current) * 1000);
  }, [activeCore]);

  const toggleDanmaku = useCallback(() => {
    const next = !(settings.danmakuEnabled !== false);
    const updated = { ...settings, danmakuEnabled: next };
    setSettings(updated);
    savePlayerSettings(updated);
  }, [settings]);

  useEffect(() => {
    if (!effectiveEpisodeUrl && initialPositionSec > 0) {
      pendingSeekSecRef.current = initialPositionSec;
    }
  }, [effectiveEpisodeUrl, initialPositionSec]);
  const isCurrentNetdiskLine = Boolean(
    currentLine?.cloudProvider ||
      currentEpisode?.netdiskType ||
      isNetdiskEpisodeUrl(effectiveEpisodeUrl) ||
      inferCloudProviderFromHint(currentLine?.name, effectiveEpisodeUrl)
  );

  const getVodSourceKind = useCallback((): string => {
    const cloudProvider = currentLine?.cloudProvider || currentEpisode?.netdiskType;
    if (cloudProvider) return `netdisk:${cloudProvider}`;
    return resolvedFormatRef.current || 'online';
  }, [currentEpisode?.netdiskType, currentLine?.cloudProvider]);

  const reportVodPlayStarted = useCallback(
    (coreOverride?: string) => {
      if (playbackTrackedRef.current !== 'none') return;
      playbackTrackedRef.current = 'started';
      trackEvent('vod_play_started', {
        source_kind: getVodSourceKind(),
        core_mode: coreOverride || activeCoreKindRef.current,
      });
    },
    [getVodSourceKind]
  );

  const reportVodPlayFailed = useCallback(
    (errOrMsg: unknown, coreOverride?: string) => {
      if (playbackTrackedRef.current === 'failed') return;
      playbackTrackedRef.current = 'failed';
      trackEvent('vod_play_failed', {
        source_kind: getVodSourceKind(),
        core_mode: coreOverride || activeCoreKindRef.current,
        error_kind: classifyAnalyticsErrorKind(errOrMsg),
      });
    },
    [getVodSourceKind]
  );

  // Strictly honor the user's selected resource/line: never auto-switch away on error or stall.
  const tryAutoOnlineLineFailover = useCallback((): boolean => false, []);

  useEffect(() => {
    const updateClock = () => {
      const d = new Date();
      setNowClock(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
    };
    updateClock();
    const id = window.setInterval(updateClock, 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let active = true;
    const pollSpeed = async () => {
      const now = Date.now();
      const elapsedSec = Math.max(0.25, (now - clientBytesWindowRef.current.ts) / 1000);
      const clientBps = clientBytesWindowRef.current.bytes / elapsedSec;
      clientBytesWindowRef.current = { bytes: 0, ts: now };

      const proxyStats = await fetchProxyThroughputStats();
      if (!active) return;
      const effectiveBps = Math.max(proxyStats?.bps || 0, clientBps);
      setSpeedLabel(formatTransferSpeed(effectiveBps));
    };
    const timer = window.setInterval(() => {
      void pollSpeed();
    }, 800);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const revealOsd = useCallback(() => {
    setOsdVisible(true);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      setActiveSubPanel((panel) => {
        if (panel === 'none') setOsdVisible(false);
        return panel;
      });
    }, 4500);
  }, []);

  const cleanupEnginesAndFlushBuffer = useCallback(() => {
    if (noVideoTrackTimerRef.current) {
      window.clearTimeout(noVideoTrackTimerRef.current);
      noVideoTrackTimerRef.current = null;
    }
    if (initialStallTimerRef.current) {
      window.clearTimeout(initialStallTimerRef.current);
      initialStallTimerRef.current = null;
    }
    if (midPlayStallTimerRef.current) {
      window.clearTimeout(midPlayStallTimerRef.current);
      midPlayStallTimerRef.current = null;
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (webPrefetchPoolRef.current) {
      webPrefetchPoolRef.current.destroy();
      webPrefetchPoolRef.current = null;
    }
    if (mpegtsRef.current) {
      mpegtsRef.current.destroy();
      mpegtsRef.current = null;
    }
    if (mkvSessionRef.current) {
      mkvSessionRef.current.destroy();
      mkvSessionRef.current = null;
    }
    if (activeCoreKindRef.current === 'native-mpv') {
      setMpvSurfaceAligned(false);
      void stopNativeMpv();
    }
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {
        // Ignore media reset errors in headless/test environments
      }
    }
  }, []);

  const persistProgress = useCallback(
    (pos: number, dur: number) => {
      if (!currentLine || !currentEpisode || pos <= 1 || pendingSeekSecRef.current > 3) return;
      if (isOfflineMode) {
        const targetId = currentEpisode.url || offlineEntryId;
        if (targetId) {
          void desktopOfflineCacheManager.updateProgress(targetId, pos * 1000, dur * 1000);
        }
        return;
      }
      saveWatchProgress({
        vod_id: detail.vod_id,
        vod_name: detail.vod_name,
        vod_pic: detail.vod_pic,
        siteKey: detail.siteKey || currentLine.siteKey,
        siteName: detail.siteName || currentLine.siteName,
        lineSiteKey: currentLine.siteKey || detail.siteKey,
        lineIndex: safeLineIdx,
        lineName: currentLine.name,
        episodeIndex: safeEpIdx,
        episodeName: currentEpisode.name,
        episodeUrl: currentEpisode.url,
        positionSec: Math.floor(pos),
        durationSec: Math.floor(dur || 0),
      });
      onProgressSaved?.();
    },
    [currentEpisode, currentLine, detail, onProgressSaved, safeEpIdx, safeLineIdx]
  );

  const launchMkvWebCodecsFallback = useCallback(
    (targetStreamUrl: string) => {
      if (!canvasRef.current) return false;
      if (noVideoTrackTimerRef.current) {
        window.clearTimeout(noVideoTrackTimerRef.current);
        noVideoTrackTimerRef.current = null;
      }
      if (initialStallTimerRef.current) {
        window.clearTimeout(initialStallTimerRef.current);
        initialStallTimerRef.current = null;
      }
      // Always stop <video> first so it does not compete with MkvWebCodecsSession for the same netdisk stream
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {
          // Ignore media reset errors in headless/test environments
        }
      }
      if (mkvSessionRef.current) {
        mkvSessionRef.current.destroy();
        mkvSessionRef.current = null;
      }
      mkvFallbackTriedRef.current = true;
      activeCoreKindRef.current = 'wasm-webcodecs';
      setActiveCore('wasm-webcodecs');
      const proxiedMkv =
        targetStreamUrl.startsWith('/api/proxy') || targetStreamUrl.includes('/api/proxy?')
          ? targetStreamUrl
          : buildProxiedUrl(targetStreamUrl, { isMediaStream: true });
      const session = new MkvWebCodecsSession(
        canvasRef.current,
        proxiedMkv,
        {
          onTracks: (tracks: MkvTrackInfo[]) => {
            const audioList = tracks.filter((t) => t.type === 'audio');
            const subList = tracks.filter((t) => t.type === 'subtitle');
            setWebAudioTracks(
              audioList.map((t, idx) => ({
                id: t.number,
                label: formatWebTrackLabel(t.name, t.language, t.codecId, '音轨', idx),
                selected: idx === 0,
                source: 'mkv',
              }))
            );
            setWebSubTracks(
              subList.map((t, idx) => ({
                id: t.number,
                label: formatWebTrackLabel(t.name, t.language, t.codecId, '字幕', idx),
                selected: idx === 0,
                source: 'mkv',
              }))
            );
            if (subList.length > 0) {
              setActiveExternalSubId(null);
              activeExternalCuesRef.current = [];
            }
          },
          onResolution: (w, h) => {
            setResolutionBadge(w >= 3600 ? '4K' : w >= 1900 ? '1080P' : `${w}×${h}`);
            setLoading(false);
            setIsPlaying(true);
            reportVodPlayStarted('wasm-webcodecs');
          },
          onTimeUpdate: (sec) => {
            setCurrentTime(sec);
            externalClockSampleRef.current = {
              posMs: Math.max(0, sec * 1000),
              sampledAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
              speed: SPEED_OPTIONS[speedIdx] || 1,
              playing: !mkvSessionRef.current?.paused,
            };
          },
          onSubtitleText: (txt) => {
            if (!activeExternalCuesRef.current.length) {
              setSubtitleCue(txt);
            }
          },
          onThroughputBytes: recordClientStreamBytes,
          onError: (msg) => {
            setLoading(false);
            setErrorMsg(msg);
            reportVodPlayFailed(msg, 'wasm-webcodecs');
          },
        },
        settings.dvToneMap
      );
      mkvSessionRef.current = session;
      void session.start();
      return true;
    },
    [
      recordClientStreamBytes,
      reportVodPlayFailed,
      reportVodPlayStarted,
      settings.dvToneMap,
    ]
  );

  useEffect(() => {
    if (!currentEpisode || !effectiveEpisodeUrl) return;
    let cancelled = false;
    cleanupEnginesAndFlushBuffer();
    mp4ProxyRetriedRef.current = false;
    mkvFallbackTriedRef.current = false;
    resolvedStreamUrlRef.current = '';
    resolvedFormatRef.current = 'hls';
    resolvedSkipProxyRef.current = false;
    resolvedGeoBlockedRef.current = false;
    playbackTrackedRef.current = 'none';
    activeCoreKindRef.current = 'native';
    setLoading(true);
    setErrorMsg(null);
    setRawPlayUrl('');
    setExternalPlayUrl('');
    setSubtitleCue('');
    setResolutionBadge('');
    setMpvHdrBadge('');
    setMpvHdrActive(false);
    setMpvAudioTracks([]);
    setMpvSubTracks([]);
    setWebAudioTracks([]);
    setWebSubTracks([]);
    setExternalSubTracks([]);
    setActiveExternalSubId(null);
    activeExternalCuesRef.current = [];
    externalCueCacheRef.current.clear();
    setMpvEngineBadge('');
    mpvAutoNextTriggeredRef.current = false;
    mpvErrorHandledRef.current = false;
    mpvLastPersistedAtRef.current = 0;

    const run = async () => {
      try {
        desktopOfflineCacheManager.setActivePlayerEpisodeUrl(
          isOfflineMode ? null : effectiveEpisodeUrl
        );
        let resolved: Awaited<ReturnType<typeof resolveEpisodePlayback>>;
        if (isOfflineMode) {
          const targetEntryId = currentEpisode.url || offlineEntryId || '';
          const offlineInfo = await desktopOfflineCacheManager.getPlayback(targetEntryId);
          if (cancelled) return;
          if (offlineInfo.lastPositionMs > 2000 && pendingSeekSecRef.current <= 0) {
            pendingSeekSecRef.current = offlineInfo.lastPositionMs / 1000;
          }
          resolved = {
            streamUrl: offlineInfo.playbackUrl,
            rawUrl: offlineInfo.playbackUrl,
            format:
              offlineInfo.streamKind === 'HLS'
                ? 'hls'
                : offlineInfo.mimeType.includes('matroska')
                  ? 'mkv'
                  : 'mp4',
            skipProxyRetry: true,
            subtitles: offlineInfo.subtitles.map((s) => ({
              url: s.url,
              name: s.name,
              lang: s.lang || undefined,
              format: s.format || undefined,
            })),
          };
        } else {
          const episodeToResolve: VodEpisode =
            effectiveEpisodeUrl === currentEpisode.url
              ? currentEpisode
              : { ...currentEpisode, url: effectiveEpisodeUrl };
          resolved = await resolveEpisodePlayback(episodeToResolve, subscription);
        }
        if (cancelled) return;
        if (resolved.streamUrl.startsWith('blob:')) {
          activeBlobUrlRef.current = resolved.streamUrl;
        }
        resolvedStreamUrlRef.current = resolved.streamUrl;
        resolvedFormatRef.current = resolved.format;
        resolvedSkipProxyRef.current = Boolean(resolved.skipProxyRetry);
        resolvedGeoBlockedRef.current = Boolean(resolved.geoBlockedOnProxy);
        setRawPlayUrl(resolved.rawUrl);
        if (
          isTauriRuntime() &&
          resolved.streamUrl &&
          !resolved.streamUrl.startsWith('blob:') &&
          (resolved.streamUrl.startsWith('http://127.0.0.1:') ||
            resolved.streamUrl.startsWith('http://localhost:'))
        ) {
          setExternalPlayUrl(resolved.streamUrl);
        } else {
          setExternalPlayUrl(resolved.rawUrl);
        }
        if (resolved.resolutionLabel) {
          setResolutionBadge(resolved.resolutionLabel);
        }

        const resolvedExternalSubs: ExternalSubTrackItem[] = (resolved.subtitles || [])
          .filter((s: ExternalSubtitle) => Boolean(s?.url?.trim()))
          .map((s, idx) => ({
            id: `ext-${idx}-${s.url}`,
            url: s.url.trim(),
            name: s.name?.trim() || `外挂字幕 ${idx + 1}`,
            lang: s.lang,
            format: s.format,
          }));
        setExternalSubTracks(resolvedExternalSubs);
        if (!isTauriRuntime() && resolvedExternalSubs.length > 0) {
          setActiveExternalSubId(resolvedExternalSubs[0].id);
        }

        if (resolved.format === 'magnet') {
          setLoading(false);
          setErrorMsg('该片源为磁力链接，可使用外部播放器打开或切换其他线路');
          reportVodPlayFailed('magnet', 'native');
          return;
        }

        // Desktop native libmpv + libplacebo HDR engine (unless user explicitly forces WebView compat mode)
        if (isTauriRuntime() && settings.preferredCore !== 'hls') {
          const avail = await checkNativeMpvAvailability();
          if (cancelled) return;
          if (avail.available) {
            try {
              const startSec = resolveIntroStartSec(
                pendingSeekSecRef.current,
                vodSkipRef.current.introSec
              );
              pendingSeekSecRef.current = 0;
              const mpvProxyBase =
                resolvedExternalSubs.some((s) => s.url.startsWith('/api/proxy'))
                  ? await resolveProxyBase(true)
                  : '';
              const mpvSubtitles: MpvExternalSubtitle[] = resolvedExternalSubs.map((s) => {
                let subUrl = s.url;
                if (subUrl.startsWith('/api/proxy') && mpvProxyBase) {
                  const qs = subUrl.includes('?') ? subUrl.slice(subUrl.indexOf('?')) : '';
                  subUrl = `${mpvProxyBase}${qs}`;
                }
                return {
                  url: subUrl,
                  title: s.name,
                  lang: s.lang,
                };
              });
              const openOpts = {
                hdrPassthrough: settings.hdrPassthrough !== false,
                startSec,
                speed: SPEED_OPTIONS[speedIdx],
                aspectMode: RATIO_OPTIONS[ratioIdx].key,
                subtitles: mpvSubtitles,
              };

              if (resolved.streamUrl.startsWith('blob:')) {
                const playlistRes = await fetch(resolved.streamUrl);
                const m3u8Text = await playlistRes.text();
                await awaitPendingHlsPrefetchPlan();
                if (cancelled) return;
                await openNativeMpvPlaylist(m3u8Text, openOpts);
              } else {
                let targetUrl = resolved.streamUrl;
                if (targetUrl.startsWith('/api/proxy')) {
                  const proxyBase = await resolveProxyBase(true);
                  const qs = targetUrl.includes('?') ? targetUrl.slice(targetUrl.indexOf('?')) : '';
                  targetUrl = `${proxyBase}${qs}`;
                } else if (
                  resolved.format === 'flv' &&
                  !targetUrl.includes('/api/proxy')
                ) {
                  targetUrl = toAbsoluteProxyUrl(
                    buildProxiedUrl(targetUrl, { isMediaStream: true })
                  );
                }
                if (cancelled) return;
                await openNativeMpv(targetUrl, openOpts);
              }

              if (cancelled) {
                void stopNativeMpv();
                return;
              }
              activeCoreKindRef.current = 'native-mpv';
              setActiveCore('native-mpv');
              setMpvHdrPassthrough(settings.hdrPassthrough !== false);
              setMpvEngineBadge('libmpv');
              return;
            } catch (mpvErr) {
              console.warn('[auv-mpv] Falling back to WebView player:', mpvErr);
              void stopNativeMpv();
            }
          }
        }

        if (settings.preferredCore === 'wasm4k' && resolved.format === 'mkv' && canvasRef.current) {
          launchMkvWebCodecsFallback(resolved.streamUrl);
          return;
        }

        setActiveCore('hls-native');
        const video = videoRef.current;
        if (!video) return;

        if (resolved.format === 'flv' && mpegts.isSupported()) {
          activeCoreKindRef.current = 'mpegts';
          const proxiedFlv = toAbsoluteProxyUrl(
            buildProxiedUrl(resolved.streamUrl, { isMediaStream: true })
          );
          const player = mpegts.createPlayer({
            type: 'flv',
            isLive: false,
            url: proxiedFlv,
          });
          mpegtsRef.current = player;
          player.attachMediaElement(video);
          player.load();
          await video.play().catch(() => {});
          return;
        }

        if (resolved.format === 'hls' && Hls.isSupported()) {
          activeCoreKindRef.current = 'hls-js';
          let retriedWithProxy = false;
          let triedMediaRecovery = false;
          const isPreRewrittenBlob = resolved.streamUrl.startsWith('blob:');
          const isMasterHlsManifest = Boolean(
            resolved.manifestText?.includes('#EXT-X-STREAM-INF')
          );
          const useWebConcurrentPrefetch = !isTauriRuntime() && !isMasterHlsManifest;

          const readBufferedAheadSec = (): number => {
            const v = videoRef.current;
            if (!v || !v.buffered || v.buffered.length === 0) return 0;
            const t = v.currentTime || 0;
            for (let i = 0; i < v.buffered.length; i++) {
              const start = v.buffered.start(i);
              const end = v.buffered.end(i);
              if (t >= start - 0.5 && t <= end + 0.5) {
                return Math.max(0, end - t);
              }
            }
            return 0;
          };

          const mountHls = (useSegmentProxy: boolean) => {
            if (cancelled || !videoRef.current) return;
            if (hlsRef.current) hlsRef.current.destroy();
            if (webPrefetchPoolRef.current) {
              webPrefetchPoolRef.current.destroy();
              webPrefetchPoolRef.current = null;
            }

            let customLoader: typeof Hls.DefaultConfig.loader | undefined;
            if (useWebConcurrentPrefetch) {
              const pool = new WebHlsPrefetchPool({
                manifestText: resolved.manifestText,
                directMode: Boolean(resolved.directWebHls) && !useSegmentProxy,
                proxyProfile: resolved.proxyProfile,
                getPlaybackGuard: () => ({
                  paused: Boolean(videoRef.current?.paused),
                  hidden: typeof document !== 'undefined' && Boolean(document.hidden),
                  bufferedAheadSec: readBufferedAheadSec(),
                }),
                onThroughputBytes: recordClientStreamBytes,
              });
              webPrefetchPoolRef.current = pool;
              customLoader = createWebPrefetchHlsLoader(pool);
            }

            const hlsStartPos =
              pendingSeekSecRef.current > 3
                ? pendingSeekSecRef.current
                : vodSkipRef.current.introSec > 0
                  ? vodSkipRef.current.introSec
                  : -1;
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              // CRITICAL: progressive:true breaks AES-128 encrypted HLS streams (`fragParsingError` /
              // `transmuxer-interface push error` on half-received ciphertext chunks). Keep false!
              progressive: false,
              startPosition: hlsStartPos,
              startFragPrefetch: true,
              maxBufferLength: 30,
              maxMaxBufferLength: 60,
              maxBufferSize: 60 * 1000 * 1000,
              backBufferLength: 15,
              abrEwmaDefaultEstimate: 80_000_000,
              fragLoadingTimeOut: 25000,
              fragLoadingMaxRetry: 4,
              manifestLoadingTimeOut: 15000,
              manifestLoadingMaxRetry: 3,
              levelLoadingMaxRetry: 3,
              ...(customLoader ? { loader: customLoader } : {}),
              xhrSetup: (xhr, url) => {
                if (
                  useSegmentProxy &&
                  !url.startsWith('blob:') &&
                  !url.includes('/api/proxy?')
                ) {
                  const absProxy = toAbsoluteProxyUrl(
                    buildProxiedUrl(url, { isMediaStream: true, stripTs: true })
                  );
                  xhr.open('GET', absProxy, true);
                }
              },
            });
            hlsRef.current = hls;
            const sourceUrl =
              !isPreRewrittenBlob && useSegmentProxy && !resolved.streamUrl.includes('/api/proxy?')
                ? toAbsoluteProxyUrl(
                    buildProxiedUrl(resolved.streamUrl, { isMediaStream: true })
                  )
                : resolved.streamUrl;
            hls.loadSource(sourceUrl);
            hls.attachMedia(videoRef.current);
            const syncHlsTracks = () => {
              if (cancelled) return;
              const aTracks = hls.audioTracks || [];
              if (aTracks.length > 0) {
                setWebAudioTracks(
                  aTracks.map((t, idx) => ({
                    id: idx,
                    label: formatWebTrackLabel(t.name, t.lang, t.audioCodec, '音轨', idx),
                    selected: hls.audioTrack === idx,
                    source: 'hls',
                  }))
                );
              }
              const sTracks = hls.subtitleTracks || [];
              if (sTracks.length > 0) {
                setWebSubTracks(
                  sTracks.map((t, idx) => ({
                    id: idx,
                    label: formatWebTrackLabel(t.name, t.lang, undefined, '字幕', idx),
                    selected: hls.subtitleTrack === idx,
                    source: 'hls',
                  }))
                );
                if (hls.subtitleTrack >= 0) {
                  setActiveExternalSubId(null);
                  activeExternalCuesRef.current = [];
                }
              }
            };
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (cancelled) return;
              syncHlsTracks();
              void videoRef.current?.play().catch(() => {});
            });
            hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsTracks);
            hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, syncHlsTracks);
            hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, syncHlsTracks);
            hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, syncHlsTracks);
            hls.on(Hls.Events.FRAG_LOADED, (_ev, data) => {
              if (webPrefetchPoolRef.current) return;
              const loaded = data.frag?.stats?.total || 0;
              if (loaded > 0) recordClientStreamBytes(loaded);
            });
            hls.on(Hls.Events.ERROR, (_ev, data) => {
              if (!data.fatal || cancelled) return;
              if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !triedMediaRecovery) {
                triedMediaRecovery = true;
                hls.recoverMediaError();
                return;
              }
              if (
                !isPreRewrittenBlob &&
                !retriedWithProxy &&
                !resolved.skipProxyRetry &&
                data.type === Hls.ErrorTypes.NETWORK_ERROR
              ) {
                retriedWithProxy = true;
                mountHls(true);
                return;
              }
              if (tryAutoOnlineLineFailover()) {
                return;
              }
              hls.destroy();
              hlsRef.current = null;
              setLoading(false);
              setErrorMsg(
                isCurrentNetdiskLine
                  ? '网盘视频流加载失败，请点击重试、使用外部播放器或手动切换线路'
                  : resolved.geoBlockedOnProxy
                    ? '该线路限制当前地区 IP 访问（如开启了代理请关闭或切换直连），请切换其他线路重试'
                    : '视频加载失败，请重试或切换其他线路'
              );
              reportVodPlayFailed('network_error', 'hls-js');
            });
          };

          mountHls(false);
          if (!isCurrentNetdiskLine && detail.playLines.length > 1) {
            if (initialStallTimerRef.current) window.clearTimeout(initialStallTimerRef.current);
            initialStallTimerRef.current = window.setTimeout(() => {
              if (cancelled) return;
              const v = videoRef.current;
              if (v && v.readyState < 2 && v.currentTime < 0.1) {
                tryAutoOnlineLineFailover();
              }
            }, 10_000);
          }
          return;
        }

        video.src = resolved.streamUrl;
        void video.play().catch(() => {});

        // Guard large direct MP4/MKV streams against spinning indefinitely at readyState < 2
        if (initialStallTimerRef.current) window.clearTimeout(initialStallTimerRef.current);
        initialStallTimerRef.current = window.setTimeout(() => {
          if (cancelled) return;
          const v = videoRef.current;
          if (!v || v.readyState >= 2 || v.currentTime >= 0.1) return;
          if (
            resolvedFormatRef.current === 'mkv' &&
            !mkvFallbackTriedRef.current &&
            typeof VideoDecoder !== 'undefined' &&
            canvasRef.current &&
            resolvedStreamUrlRef.current
          ) {
            launchMkvWebCodecsFallback(resolvedStreamUrlRef.current);
            return;
          }
          try {
            v.pause();
            v.removeAttribute('src');
            v.load();
          } catch {
            // ignore
          }
          setLoading(false);
          setErrorMsg(
            isCurrentNetdiskLine
              ? '当前原画视频加载超时或内置播放器不支持该封装/编码，请点击重试、使用外部播放器（IINA/VLC/PotPlayer）或手动切换线路'
              : '视频加载超时，请重试或切换其他线路'
          );
          reportVodPlayFailed('timeout', 'native');
        }, 25_000);
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '播放失败';
          // If a cached netdisk share link died or its stoken expired, silently force-refresh the
          // site detail ONCE to pick up any updated share link from the portal while strictly
          // preserving the user's chosen cloud provider & quality mode (NEVER downgrading 原画 -> 普画).
          if (
            isCurrentNetdiskLine &&
            onRefreshStaleDetail &&
            isCloudShareExpiredOrDeadError(msg) &&
            staleDetailRefreshedUrlRef.current !== effectiveEpisodeUrl
          ) {
            staleDetailRefreshedUrlRef.current = effectiveEpisodeUrl;
            try {
              const freshDetail = await onRefreshStaleDetail();
              if (cancelled) return;
              if (freshDetail && freshDetail.playLines.length > 0) {
                const curLineName = currentLine?.name || '';
                const curCloudProv =
                  currentLine?.cloudProvider ||
                  currentEpisode?.netdiskType ||
                  inferCloudProviderFromHint(curLineName, effectiveEpisodeUrl);
                const curIsHls =
                  /普画/.test(curLineName) || /:hls:|:directhls:/i.test(effectiveEpisodeUrl);
                let nextLineIdx = freshDetail.playLines.findIndex(
                  (ln) => ln.name === curLineName
                );
                if (nextLineIdx < 0 && curCloudProv) {
                  nextLineIdx = freshDetail.playLines.findIndex((ln) => {
                    const prov =
                      ln.cloudProvider ||
                      ln.episodes[0]?.netdiskType ||
                      inferCloudProviderFromHint(ln.name, ln.episodes[0]?.url);
                    if (prov !== curCloudProv) return false;
                    const lnIsHls =
                      /普画/.test(ln.name) ||
                      /:hls:|:directhls:/i.test(ln.episodes[0]?.url || '');
                    return lnIsHls === curIsHls;
                  });
                }
                if (nextLineIdx >= 0) {
                  const nextLine = freshDetail.playLines[nextLineIdx];
                  const nextEpIdx = matchRelayEpisodeIndex(
                    nextLine.episodes,
                    safeEpIdx,
                    currentEpisode?.name
                  );
                  const nextEp = nextLine.episodes[nextEpIdx];
                  if (nextEp?.url && nextEp.url !== effectiveEpisodeUrl) {
                    setLineIdx(nextLineIdx);
                    setEpIdx(nextEpIdx);
                    onRouteSelectionChange?.(nextLineIdx, nextEpIdx);
                    return;
                  }
                }
              }
            } catch {
              // Fall through to surface the original humanized error
            }
          }
          if (tryAutoOnlineLineFailover()) {
            return;
          }
          setLoading(false);
          setErrorMsg(msg);
          reportVodPlayFailed(err);
        }
      }
    };

    void run();
    revealOsd();

    return () => {
      cancelled = true;
      cleanupEnginesAndFlushBuffer();
      void releaseActiveNetdiskTempForPlayback();
    };
    // Intentionally keyed on `effectiveEpisodeUrl` (not `safeLineIdx`/`safeEpIdx`) so background
    // detail hydration during instant Continue Watching never tears down and restarts playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    authRetryNonce,
    cleanupEnginesAndFlushBuffer,
    effectiveEpisodeUrl,
    manualRetryNonce,
    settings.dvToneMap,
    settings.preferredCore,
  ]);

  // Fetch & parse selected Web external subtitle track (SRT / VTT / ASS / SSA)
  useEffect(() => {
    if (activeCore === 'native-mpv') return;
    if (!activeExternalSubId) {
      activeExternalCuesRef.current = [];
      return;
    }
    const target = externalSubTracks.find((t) => t.id === activeExternalSubId);
    if (!target) {
      activeExternalCuesRef.current = [];
      setSubtitleCue('');
      return;
    }
    if (target.localCues) {
      activeExternalCuesRef.current = target.localCues;
      setSubtitleCue(findActiveSubtitleText(target.localCues, currentTimeRef.current));
      return;
    }
    const cached = externalCueCacheRef.current.get(target.url);
    if (cached) {
      activeExternalCuesRef.current = cached;
      setSubtitleCue(findActiveSubtitleText(cached, currentTimeRef.current));
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(target.url);
        if (!alive || !res.ok) return;
        const buf = await res.arrayBuffer();
        if (!alive) return;
        const decoded = decodeSubtitleBytes(buf);
        const cues = parseSubtitleText(decoded, target.format);
        externalCueCacheRef.current.set(target.url, cues);
        if (!alive) return;
        activeExternalCuesRef.current = cues;
        setSubtitleCue(findActiveSubtitleText(cues, currentTimeRef.current));
      } catch {
        // Ignore broken external subtitle without disturbing video playback
      }
    })();
    return () => {
      alive = false;
    };
  }, [activeCore, activeExternalSubId, externalSubTracks]);

  // Keep active Web external subtitle cue synced with playback time
  useEffect(() => {
    if (activeCore === 'native-mpv' || !activeExternalSubId) return;
    const cues = activeExternalCuesRef.current;
    if (cues.length === 0) return;
    const nextText = findActiveSubtitleText(cues, currentTime);
    setSubtitleCue((prev) => (prev === nextText ? prev : nextText));
  }, [activeCore, activeExternalSubId, currentTime]);

  const handleSelectWebAudioTrack = useCallback((trk: WebTrackItem) => {
    if (trk.source === 'hls' && hlsRef.current) {
      hlsRef.current.audioTrack = trk.id;
      setWebAudioTracks((prev) => prev.map((x) => ({ ...x, selected: x.id === trk.id })));
      return;
    }
    if (trk.source === 'mkv' && mkvSessionRef.current) {
      void mkvSessionRef.current.selectAudioTrack(trk.id);
      setWebAudioTracks((prev) => prev.map((x) => ({ ...x, selected: x.id === trk.id })));
      return;
    }
    if (trk.source === 'native' && videoRef.current) {
      const nativeAudio = (
        videoRef.current as HTMLVideoElement & {
          audioTracks?: ArrayLike<{ enabled: boolean }>;
        }
      ).audioTracks;
      if (nativeAudio && nativeAudio.length > 0) {
        for (let i = 0; i < nativeAudio.length; i++) {
          nativeAudio[i].enabled = i === trk.id;
        }
        setWebAudioTracks((prev) => prev.map((x) => ({ ...x, selected: x.id === trk.id })));
      }
    }
  }, []);

  const handleDisableWebSubtitles = useCallback(() => {
    setActiveExternalSubId(null);
    activeExternalCuesRef.current = [];
    setSubtitleCue('');
    if (hlsRef.current) {
      hlsRef.current.subtitleTrack = -1;
    }
    if (mkvSessionRef.current) {
      mkvSessionRef.current.selectSubtitleTrack(null);
    }
    if (videoRef.current?.textTracks) {
      for (let i = 0; i < videoRef.current.textTracks.length; i++) {
        videoRef.current.textTracks[i].mode = 'disabled';
      }
    }
    setWebSubTracks((prev) => prev.map((x) => ({ ...x, selected: false })));
  }, []);

  const handleSelectWebEmbeddedSub = useCallback((trk: WebTrackItem) => {
    setActiveExternalSubId(null);
    activeExternalCuesRef.current = [];
    setSubtitleCue('');
    if (trk.source === 'hls' && hlsRef.current) {
      hlsRef.current.subtitleTrack = trk.id;
      hlsRef.current.subtitleDisplay = true;
    } else if (trk.source === 'mkv' && mkvSessionRef.current) {
      mkvSessionRef.current.selectSubtitleTrack(trk.id);
    } else if (trk.source === 'native' && videoRef.current?.textTracks) {
      for (let i = 0; i < videoRef.current.textTracks.length; i++) {
        videoRef.current.textTracks[i].mode = i === trk.id ? 'showing' : 'disabled';
      }
    }
    setWebSubTracks((prev) => prev.map((x) => ({ ...x, selected: x.id === trk.id })));
  }, []);

  const handleSelectWebExternalSub = useCallback((ext: ExternalSubTrackItem) => {
    if (hlsRef.current) {
      hlsRef.current.subtitleTrack = -1;
    }
    if (mkvSessionRef.current) {
      mkvSessionRef.current.selectSubtitleTrack(null);
    }
    if (videoRef.current?.textTracks) {
      for (let i = 0; i < videoRef.current.textTracks.length; i++) {
        videoRef.current.textTracks[i].mode = 'disabled';
      }
    }
    setWebSubTracks((prev) => prev.map((x) => ({ ...x, selected: false })));
    setActiveExternalSubId(ext.id);
  }, []);

  const handleLocalSubtitleFilePicked = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const buf = await file.arrayBuffer();
      if (activeCore === 'native-mpv') {
        await addNativeMpvSubContent(new Uint8Array(buf), file.name, file.name, true).catch(() => {});
        return;
      }
      const decoded = decodeSubtitleBytes(buf);
      const ext = file.name.split('.').pop()?.toLowerCase();
      const cues = parseSubtitleText(decoded, ext);
      const id = `local-${Date.now()}-${file.name}`;
      const newTrack: ExternalSubTrackItem = {
        id,
        url: `local://${file.name}`,
        name: file.name,
        format: ext,
        localCues: cues,
      };
      setExternalSubTracks((prev) => [newTrack, ...prev]);
      handleSelectWebExternalSub(newTrack);
    },
    [activeCore, handleSelectWebExternalSub]
  );

  useEffect(() => {
    if (activeCore !== 'native-mpv') return;
    let alive = true;
    const poll = async () => {
      const st = await getNativeMpvState();
      if (!alive || !st || !st.active) return;

      setCurrentTime(st.timePos || 0);
      mpvVolumeRef.current = Number.isFinite(st.volume) ? Math.max(0, Math.min(100, st.volume)) : 100;
      externalClockSampleRef.current = {
        posMs: Math.max(0, (st.timePos || 0) * 1000),
        sampledAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
        speed: st.speed > 0.1 ? st.speed : 1,
        playing: !st.paused && !st.eofReached && !st.buffering,
      };
      if (st.duration > 0) setDuration(st.duration);
      setIsPlaying(!st.paused && !st.eofReached);
      setIsMuted(st.muted);
      setMpvHdrPassthrough(st.hdrPassthrough);
      setMpvHdrActive(st.hdrActive);
      setMpvSurfaceAligned(st.videoSurfaceAligned !== false);
      setMpvAudioTracks(st.audioTracks || []);
      setMpvSubTracks(st.subTracks || []);

      if (st.isDolbyVision) {
        setMpvHdrBadge('杜比视界');
      } else if (st.isHdrSource) {
        setMpvHdrBadge('HDR');
      } else {
        setMpvHdrBadge('');
      }

      if (st.hwdecCurrent) {
        setMpvEngineBadge(`libmpv · ${st.hwdecCurrent}`);
      } else if (st.currentVo) {
        setMpvEngineBadge(`libmpv · ${st.currentVo}`);
      }

      if (st.width > 0) {
        setResolutionBadge(
          st.width >= 3600 ? '4K' : st.width >= 1900 ? '1080P' : st.width >= 1200 ? '720P' : `${st.width}×${st.height}`
        );
        setLoading(Boolean(st.buffering));
        reportVodPlayStarted('native-mpv');
      }

      const now = Date.now();
      if (!st.paused && st.timePos > 2 && now - mpvLastPersistedAtRef.current >= 10000) {
        mpvLastPersistedAtRef.current = now;
        persistProgress(st.timePos, st.duration);
      }

      // Auto-skip outro or advance next episode on EOF
      const hitOutro =
        outroSuppressedEpKeyRef.current !== currentEpKey &&
        shouldTriggerOutroSkip({
          outroSec: vodSkipRef.current.outroSec,
          introSec: vodSkipRef.current.introSec,
          currentSec: st.timePos,
          durationSec: st.duration,
          hasNextEpisode,
        });
      if ((st.eofReached || hitOutro) && !mpvAutoNextTriggeredRef.current) {
        mpvAutoNextTriggeredRef.current = true;
        outroTriggeredEpKeyRef.current = currentEpKey;
        if (currentLine && safeEpIdx + 1 < currentLine.episodes.length) {
          pendingSeekSecRef.current = 0;
          triedOnlineLinesRef.current.clear();
          const nextEp = safeEpIdx + 1;
          setEpIdx(nextEp);
          onRouteSelectionChange?.(safeLineIdx, nextEp);
        }
      }

      if (st.lastError && !mpvErrorHandledRef.current) {
        mpvErrorHandledRef.current = true;
        if (tryAutoOnlineLineFailover()) {
          return;
        }
        void stopNativeMpv();
        activeCoreKindRef.current = 'native';
        setActiveCore('hls-native');
        setLoading(false);
        setErrorMsg(
          isCurrentNetdiskLine
            ? `${st.lastError}，请点击重试、使用外部播放器（IINA/VLC/PotPlayer）或切换线路`
            : `${st.lastError}，请重试或切换线路`
        );
        reportVodPlayFailed(st.lastError, 'native-mpv');
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 300);
    void poll();
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [
    activeCore,
    currentEpKey,
    currentLine,
    hasNextEpisode,
    isCurrentNetdiskLine,
    onRouteSelectionChange,
    persistProgress,
    reportVodPlayFailed,
    reportVodPlayStarted,
    safeEpIdx,
    safeLineIdx,
    tryAutoOnlineLineFailover,
  ]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const v = videoRef.current;
      if (v && !v.paused && v.currentTime > 2) {
        persistProgress(v.currentTime, v.duration);
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [persistProgress]);

  const toggleFullscreen = () => {
    if (isTauriRuntime() && activeCore === 'native-mpv') {
      const target = !effectiveFullscreen;
      void setDesktopWindowFullscreen(target).then((actual) => setIsFullscreen(actual));
      return;
    }
    const el = stageRef.current as FullscreenCapableElement | null;
    const vid = videoRef.current as FullscreenCapableVideo | null;
    const doc = document as FullscreenCapableDocument;
    if (isNativeFullscreenActive(doc, vid) || pseudoFullscreen) {
      void exitWebFullscreen({
        videoEl: vid,
        doc,
        onExitPseudo: () => setPseudoFullscreen(false),
      });
      return;
    }
    // On iPhone Safari/WebKit where div.requestFullscreen is absent, video.webkitEnterFullscreen()
    // is the only API that hides browser top/bottom bars. Use it when <video> is active; otherwise
    // enter full-viewport rotated CSS fullscreen immediately.
    const canUseVideoNative =
      activeCore === 'hls-native' && canUseVideoWebkitFullscreen(vid);
    void enterWebFullscreen({
      stageEl: el,
      videoEl: vid,
      isMobile: isMobilePlayback,
      canUseVideoNative,
      doc,
      onEnterPseudo: () => setPseudoFullscreen(true),
    });
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (shouldIgnoreStageDoubleClick(e.target)) {
      return;
    }
    toggleFullscreen();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const v = videoRef.current;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const delta = e.key === 'ArrowRight' ? 10 : -10;
        if (activeCore === 'native-mpv') {
          e.preventDefault();
          revealOsd();
          const target = Math.max(0, Math.min(duration || 0, currentTime + delta));
          setCurrentTime(target);
          externalClockSampleRef.current = {
            ...externalClockSampleRef.current,
            posMs: target * 1000,
            sampledAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          };
          void seekNativeMpv(target);
        } else if (v) {
          e.preventDefault();
          revealOsd();
          v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta));
        }
      } else if (e.key === ' ' && tag !== 'BUTTON') {
        e.preventDefault();
        revealOsd();
        togglePlay();
      } else if (e.key === 'Escape' && effectiveFullscreen) {
        e.preventDefault();
        revealOsd();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const togglePlay = () => {
    if (activeCore === 'native-mpv') {
      setIsPlaying((prev) => {
        if (prev && currentTime > 2) {
          persistProgress(currentTime, duration);
          scheduleSyncPush('player_pause');
        }
        return !prev;
      });
      void toggleNativeMpvPause();
      return;
    }
    if (activeCore === 'wasm-webcodecs' && mkvSessionRef.current) {
      const nextPaused = !mkvSessionRef.current.paused;
      mkvSessionRef.current.paused = nextPaused;
      setIsPlaying(!nextPaused);
      if (nextPaused && currentTime > 2) {
        persistProgress(currentTime, duration);
        scheduleSyncPush('player_pause');
      }
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
    } else {
      v.pause();
    }
  };

  const handleSelectEpisode = (targetEpIdx: number) => {
    const livePos = activeCore === 'native-mpv' ? currentTime : videoRef.current?.currentTime || 0;
    const liveDur = activeCore === 'native-mpv' ? duration : videoRef.current?.duration || 0;
    if (livePos > 2) {
      persistProgress(livePos, liveDur);
    }
    scheduleSyncPush('episode_switch');
    pendingSeekSecRef.current = 0;
    triedOnlineLinesRef.current.clear();
    setEpIdx(targetEpIdx);
    onRouteSelectionChange?.(safeLineIdx, targetEpIdx);
    setActiveSubPanel('none');
  };

  const handleSwitchLine = (targetLineIdx: number) => {
    if (targetLineIdx === safeLineIdx) {
      setActiveSubPanel('none');
      return;
    }
    const targetLine = detail.playLines[targetLineIdx];
    if (!targetLine) return;

    const targetCloud =
      targetLine.cloudProvider ||
      targetLine.episodes[0]?.netdiskType ||
      inferCloudProviderFromHint(targetLine.name, targetLine.episodes[0]?.url);
    if (targetCloud && !hasCloudCredential(targetCloud) && onOpenQrLogin) {
      setActiveSubPanel('none');
      onOpenQrLogin(targetCloud);
    }

    const livePos = videoRef.current?.currentTime || currentTime || 0;
    pendingSeekSecRef.current = livePos > 3 ? Math.floor(livePos) : 0;

    const matchedEpIdx = findBestMatchingEpisodeIndex(
      currentEpisode?.name,
      targetLine.episodes,
      safeEpIdx
    );
    triedOnlineLinesRef.current.clear();
    setLineIdx(targetLineIdx);
    setEpIdx(matchedEpIdx);
    onRouteSelectionChange?.(targetLineIdx, matchedEpIdx);
    setActiveSubPanel('none');
  };

  const handleManualRetry = () => {
    staleDetailRefreshedUrlRef.current = '';
    setErrorMsg(null);
    setLoading(true);
    setManualRetryNonce((n) => n + 1);
  };

  const openSubPanelFromError = (panel: 'lines' | 'more') => {
    if (osdTimerRef.current) {
      window.clearTimeout(osdTimerRef.current);
      osdTimerRef.current = null;
    }
    setOsdVisible(true);
    setActiveSubPanel(panel);
  };

  const handleNextEpisode = () => {
    if (!currentLine) return;
    if (safeEpIdx + 1 < currentLine.episodes.length) {
      handleSelectEpisode(safeEpIdx + 1);
    }
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    if (activeCore === 'native-mpv') {
      void setNativeMpvSpeed(SPEED_OPTIONS[nextIdx]);
      return;
    }
    if (videoRef.current) {
      videoRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  const cycleRatio = () => {
    const nextIdx = (ratioIdx + 1) % RATIO_OPTIONS.length;
    setRatioIdx(nextIdx);
    if (activeCore === 'native-mpv') {
      void setNativeMpvAspectMode(RATIO_OPTIONS[nextIdx].key);
    }
  };

  const toggleHdrPassthrough = () => {
    const next = !mpvHdrPassthrough;
    setMpvHdrPassthrough(next);
    const updated = { ...settings, hdrPassthrough: next };
    setSettings(updated);
    savePlayerSettings(updated);
    void setNativeMpvHdrPassthrough(next);
  };

  const applySkipIntroSec = (sec: number, applyNow = false) => {
    const saved = saveVodSkipConfig(detail.siteKey, detail.vod_id, detail.vod_name, {
      introSec: sec,
    });
    vodSkipRef.current = saved;
    setVodSkip(saved);
    if (
      applyNow &&
      saved.introSec > 0 &&
      currentTime < saved.introSec &&
      (duration <= 0 || saved.introSec < duration - 10)
    ) {
      setCurrentTime(saved.introSec);
      if (activeCore === 'native-mpv') {
        void seekNativeMpv(saved.introSec);
      } else if (videoRef.current) {
        videoRef.current.currentTime = saved.introSec;
      }
    }
  };

  const applySkipOutroSec = (sec: number) => {
    const saved = saveVodSkipConfig(detail.siteKey, detail.vod_id, detail.vod_name, {
      outroSec: sec,
    });
    vodSkipRef.current = saved;
    setVodSkip(saved);
    if (saved.outroSec <= 0) {
      outroSuppressedEpKeyRef.current = '';
    } else if (duration > 60 && duration - currentTime <= saved.outroSec + 2) {
      outroSuppressedEpKeyRef.current = currentEpKey;
    }
  };

  const markIntroAtCurrent = () => {
    const sec = Math.floor(currentTime);
    if (sec < 1 || sec > VOD_SKIP_MAX_SEC) return;
    if (duration > 0 && sec >= duration - 15) return;
    applySkipIntroSec(sec, false);
  };

  const markOutroAtCurrent = () => {
    if (duration <= 60) return;
    const rem = Math.floor(duration - currentTime);
    if (rem < 1 || rem > VOD_SKIP_MAX_SEC || rem >= duration - 15) return;
    applySkipOutroSec(rem);
  };

  const toggleMute = () => {
    if (activeCore === 'native-mpv') {
      const next = !isMuted;
      setIsMuted(next);
      void setNativeMpvMuted(next);
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
  };

  const handleVideoSurfaceClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (Date.now() < suppressStageClickUntilRef.current) return;
    if (isMobilePlayback) {
      const now = Date.now();
      const delta = now - lastMobileTapAtRef.current;
      if (delta > 0 && delta < 280) {
        // Double tap on mobile -> toggle play/pause & show OSD
        if (mobileTapTimerRef.current) {
          window.clearTimeout(mobileTapTimerRef.current);
          mobileTapTimerRef.current = null;
        }
        lastMobileTapAtRef.current = 0;
        revealOsd();
        togglePlay();
      } else {
        // Single tap on mobile -> NEVER pause; toggle OSD playback controls visibility
        lastMobileTapAtRef.current = now;
        if (mobileTapTimerRef.current) {
          window.clearTimeout(mobileTapTimerRef.current);
        }
        mobileTapTimerRef.current = window.setTimeout(() => {
          mobileTapTimerRef.current = null;
          if (osdVisible) {
            if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
            setOsdVisible(false);
            setActiveSubPanel('none');
          } else {
            revealOsd();
          }
        }, 260);
      }
      return;
    }

    // Desktop PC (Windows / Mac / Tauri client): single click pauses/resumes & shows OSD
    revealOsd();
    togglePlay();
  };

  const targetQrProvider: CloudProviderKey =
    extractCloudAuthProvider(errorMsg) ||
    currentLine?.cloudProvider ||
    currentEpisode?.netdiskType ||
    inferCloudProviderFromHint(currentLine?.name, effectiveEpisodeUrl) ||
    'quark';

  useEffect(() => {
    const syncCloudCreds = () => {
      if (isCloudAuthRequiredError(errorMsg) && hasCloudCredential(targetQrProvider)) {
        setErrorMsg(null);
        setLoading(true);
        setManualRetryNonce((n) => n + 1);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === 'tvbox.cloud_creds.v1') {
        syncCloudCreds();
      }
    };
    window.addEventListener('tvbox-cloud-creds-updated', syncCloudCreds);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('tvbox-cloud-creds-updated', syncCloudCreds);
      window.removeEventListener('storage', onStorage);
    };
  }, [errorMsg, targetQrProvider]);

  // Touch slide gestures: horizontal -> seek, left vertical -> brightness, right vertical -> volume
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    let activeTouchId: number | null = null;
    let startX = 0;
    let startY = 0;
    let stageRect: DOMRect | null = null;
    let mode: PlayerSlideGestureMode = 'none';
    let startPlaybackSec = 0;
    let totalDurSec = 0;
    let startVolFrac = 1;
    let startBrightFrac = 1;
    let committedSeekSec: number | null = null;
    let lastMpvVolSent = -1;

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        activeTouchId = null;
        mode = 'none';
        setSlideGestureHud(null);
        return;
      }
      if (shouldIgnoreStageDoubleClick(e.target)) return;
      const touch = e.touches[0];
      const rect = stageEl.getBoundingClientRect();
      const rotated = isRotatedLandscapeRef.current;
      const relX = rotated ? touch.clientY - rect.top : touch.clientX - rect.left;
      const relY = rotated ? rect.right - touch.clientX : touch.clientY - rect.top;
      const logicalW = rotated ? rect.height : rect.width;
      const logicalH = rotated ? rect.width : rect.height;
      if (isInEdgeExclusionZone(relX, relY, logicalW, logicalH, 24)) return;

      activeTouchId = touch.identifier;
      startX = touch.clientX;
      startY = touch.clientY;
      stageRect = rect;
      mode = 'none';
      committedSeekSec = null;

      const v = videoRef.current;
      startPlaybackSec =
        activeCore === 'native-mpv' || activeCore === 'wasm-webcodecs'
          ? currentTimeRef.current
          : v?.currentTime ?? currentTimeRef.current;
      totalDurSec =
        activeCore === 'native-mpv' || activeCore === 'wasm-webcodecs'
          ? duration
          : Number.isFinite(v?.duration) && (v?.duration || 0) > 0
            ? v!.duration
            : duration;
      startVolFrac =
        activeCore === 'native-mpv'
          ? (mpvVolumeRef.current || 0) / 100
          : v
            ? v.muted
              ? 0
              : v.volume
            : 1;
      lastMpvVolSent = Math.round(startVolFrac * 100);
      startBrightFrac = stageBrightnessRef.current;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (activeTouchId === null || !stageRect) return;
      if (e.touches.length !== 1) {
        activeTouchId = null;
        mode = 'none';
        setSlideGestureHud(null);
        return;
      }
      const touch = findTouch(e.touches, activeTouchId);
      if (!touch) return;

      const rotated = isRotatedLandscapeRef.current;
      const logicalW = rotated ? stageRect.height : stageRect.width;
      const logicalH = rotated ? stageRect.width : stageRect.height;
      const startLocalX = rotated ? startY - stageRect.top : startX - stageRect.left;
      const totalDx = rotated ? touch.clientY - startY : touch.clientX - startX;
      const totalDy = rotated ? -(touch.clientX - startX) : touch.clientY - startY;
      if (mode === 'none') {
        const detected = classifySlideGesture(
          startLocalX,
          logicalW,
          totalDx,
          totalDy,
          14
        );
        if (detected === 'seek' && totalDurSec <= 0) return;
        if (detected !== 'none') {
          mode = detected;
        }
      }

      if (mode === 'none') return;
      if (e.cancelable) e.preventDefault();

      if (mode === 'seek') {
        const res = computeSeekTargetSec(startPlaybackSec, totalDurSec, totalDx, logicalW);
        committedSeekSec = res.targetSec;
        const frac = totalDurSec > 0 ? Math.min(1, Math.max(0, res.targetSec / totalDurSec)) : 0;
        setSlideGestureHud({
          mode: 'seek',
          fraction: frac,
          seekTargetSec: res.targetSec,
          seekDeltaSec: res.deltaSec,
          durationSec: totalDurSec,
        });
      } else if (mode === 'brightness') {
        const nextBright = computeVerticalFraction(startBrightFrac, totalDy, logicalH, 0.25, 1);
        setStageBrightness(nextBright);
        const displayFrac = (nextBright - 0.25) / 0.75;
        setSlideGestureHud({
          mode: 'brightness',
          fraction: Math.min(1, Math.max(0, displayFrac)),
          seekTargetSec: 0,
          seekDeltaSec: 0,
          durationSec: 0,
        });
      } else if (mode === 'volume') {
        const nextVol = computeVerticalFraction(startVolFrac, totalDy, logicalH, 0, 1);
        if (activeCore === 'native-mpv') {
          const pct = Math.round(nextVol * 100);
          mpvVolumeRef.current = pct;
          if (pct !== lastMpvVolSent) {
            lastMpvVolSent = pct;
            void setNativeMpvVolume(pct);
            if (pct === 0) {
              setIsMuted(true);
              void setNativeMpvMuted(true);
            } else {
              setIsMuted(false);
              void setNativeMpvMuted(false);
            }
          }
        } else if (videoRef.current) {
          try {
            videoRef.current.volume = nextVol;
          } catch {
            // Read-only on iOS Safari; still honor mute toggle
          }
          const mutedNow = nextVol <= 0.01;
          videoRef.current.muted = mutedNow;
          setIsMuted(mutedNow);
        }
        setSlideGestureHud({
          mode: 'volume',
          fraction: nextVol,
          seekTargetSec: 0,
          seekDeltaSec: 0,
          durationSec: 0,
        });
      }
    };

    const finishGesture = (cancelled: boolean) => {
      if (activeTouchId === null) return;
      const finishedMode = mode;
      const targetSeek = committedSeekSec;
      activeTouchId = null;
      mode = 'none';
      committedSeekSec = null;
      stageRect = null;

      if (finishedMode !== 'none') {
        suppressStageClickUntilRef.current = Date.now() + 360;
        setSlideGestureHud(null);
      }
      if (!cancelled && finishedMode === 'seek' && targetSeek !== null) {
        if (
          vodSkipRef.current.outroSec > 0 &&
          totalDurSec > 60 &&
          totalDurSec - targetSeek <= vodSkipRef.current.outroSec
        ) {
          outroSuppressedEpKeyRef.current = currentEpKey;
        }
        if (activeCore === 'native-mpv') {
          setCurrentTime(targetSeek);
          externalClockSampleRef.current = {
            ...externalClockSampleRef.current,
            posMs: targetSeek * 1000,
            sampledAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          };
          void seekNativeMpv(targetSeek);
        } else if (videoRef.current) {
          videoRef.current.currentTime = targetSeek;
          setCurrentTime(targetSeek);
        }
      }
    };

    const onTouchEnd = () => finishGesture(false);
    const onTouchCancel = () => finishGesture(true);

    stageEl.addEventListener('touchstart', onTouchStart, { passive: true });
    stageEl.addEventListener('touchmove', onTouchMove, { passive: false });
    stageEl.addEventListener('touchend', onTouchEnd, { passive: true });
    stageEl.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      stageEl.removeEventListener('touchstart', onTouchStart);
      stageEl.removeEventListener('touchmove', onTouchMove);
      stageEl.removeEventListener('touchend', onTouchEnd);
      stageEl.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [activeCore, currentEpKey, duration]);

  const handleExit = () => {
    const livePos = activeCore === 'native-mpv' ? currentTime : videoRef.current?.currentTime || 0;
    const liveDur = activeCore === 'native-mpv' ? duration : videoRef.current?.duration || 0;
    if (livePos > 2) {
      persistProgress(livePos, liveDur);
      scheduleSyncPush('player_exit');
    }
    if (activeCore === 'native-mpv' && isFullscreen && isTauriRuntime()) {
      void setDesktopWindowFullscreen(false);
    } else if (effectiveFullscreen) {
      void exitWebFullscreen({
        videoEl: videoRef.current as FullscreenCapableVideo | null,
        doc: document as FullscreenCapableDocument,
        onExitPseudo: () => setPseudoFullscreen(false),
      });
    }
    syncDocumentFullscreenClass(false);
    cleanupEnginesAndFlushBuffer();
    void releaseActiveNetdiskTempForPlayback();
    onClose();
  };

  const effectiveErrorMsg =
    detail.playLines.length === 0 ? relayError || errorMsg : errorMsg;
  const needsDesktopApp = isWebNetdiskClientOnlyError(effectiveErrorMsg);
  const needsCloudQr = !needsDesktopApp && isCloudAuthRequiredError(effectiveErrorMsg);
  const displayErrorMsg = effectiveErrorMsg
    ? stripWebNetdiskClientOnlyTag(stripCloudAuthTag(effectiveErrorMsg))
    : null;
  const isRelayFailure = Boolean(relayError && detail.playLines.length === 0);
  const activeLineCleanName = currentLine
    ? formatCleanLineLabel(currentLine, detail.playLines)
    : '';

  return (
    <div
      ref={stageRef}
      className={`tv-player-stage ph-no-capture ${effectiveFullscreen ? 'is-fullscreen' : ''} ${isRotatedLandscape ? 'is-rotated-landscape' : ''}`}
      data-ph-no-capture="true"
      data-testid="tv-player-stage"
      data-fullscreen={effectiveFullscreen ? 'true' : 'false'}
      data-rotated-landscape={isRotatedLandscape ? 'true' : 'false'}
      data-active-line={currentLine?.name || ''}
      data-active-stream-url={rawPlayUrl}
      data-input-mode={isMobilePlayback ? 'mobile' : 'pc'}
      onMouseMove={!isMobilePlayback ? revealOsd : undefined}
      onDoubleClick={(e) => {
        if (isMobilePlayback) return;
        handleStageDoubleClick(e);
      }}
      onClick={() => {
        if (Date.now() < suppressStageClickUntilRef.current) return;
        if (!osdVisible) revealOsd();
      }}
    >
      <video
        ref={videoRef}
        data-testid="tv-video-element"
        data-ph-no-capture="true"
        className={`tv-video-surface ph-no-capture ${activeCore !== 'hls-native' ? 'is-hidden' : ''}`}
        style={{ objectFit: RATIO_OPTIONS[ratioIdx].key }}
        preload="auto"
        playsInline
        onClick={handleVideoSurfaceClick}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration || 0);
          if (v.videoWidth > 0) {
            if (noVideoTrackTimerRef.current) {
              window.clearTimeout(noVideoTrackTimerRef.current);
              noVideoTrackTimerRef.current = null;
            }
            const label =
              v.videoWidth >= 3600
                ? '4K'
                : v.videoWidth >= 1900
                  ? '1080P'
                  : v.videoWidth >= 1200
                    ? '720P'
                    : '';
            if (label) setResolutionBadge(label);
          } else if (resolvedFormatRef.current !== 'hls') {
            // Detect audio-only black screen (e.g. Dolby Vision Profile 5/7 or unsupported HEVC in MP4/MKV)
            if (noVideoTrackTimerRef.current) window.clearTimeout(noVideoTrackTimerRef.current);
            noVideoTrackTimerRef.current = window.setTimeout(() => {
              const curV = videoRef.current;
              if (!curV || !curV.getAttribute('src') || curV.videoWidth > 0) return;
              if (
                resolvedFormatRef.current === 'mkv' &&
                !mkvFallbackTriedRef.current &&
                typeof VideoDecoder !== 'undefined' &&
                canvasRef.current &&
                resolvedStreamUrlRef.current
              ) {
                launchMkvWebCodecsFallback(resolvedStreamUrlRef.current);
                return;
              }
              try {
                curV.pause();
                curV.removeAttribute('src');
                curV.load();
              } catch {
                // ignore
              }
              setLoading(false);
              setErrorMsg(
                '当前原画视频编码暂不被内置播放器支持（仅音频无画面），请使用外部播放器（IINA/VLC/PotPlayer）或手动切换线路'
              );
              reportVodPlayFailed('decode_error');
            }, 1500);
          }
          const seekTarget = resolveIntroStartSec(
            pendingSeekSecRef.current,
            vodSkipRef.current.introSec,
            v.duration
          );
          if (seekTarget > 0) {
            if (!v.duration || seekTarget < v.duration - 5) {
              if (Math.abs(v.currentTime - seekTarget) > 2) {
                v.currentTime = seekTarget;
              }
            }
            pendingSeekSecRef.current = 0;
          }
          if (SPEED_OPTIONS[speedIdx] !== 1.0) {
            v.playbackRate = SPEED_OPTIONS[speedIdx];
          }
          // Inspect native <video> audioTracks (Safari / browsers exposing MediaTrackList) & textTracks
          if (!hlsRef.current) {
            const nativeAudio = (
              v as HTMLVideoElement & {
                audioTracks?: ArrayLike<{
                  id?: string;
                  label?: string;
                  language?: string;
                  enabled: boolean;
                }>;
              }
            ).audioTracks;
            if (nativeAudio && nativeAudio.length > 0) {
              const items: WebTrackItem[] = [];
              for (let i = 0; i < nativeAudio.length; i++) {
                const t = nativeAudio[i];
                items.push({
                  id: i,
                  label: formatWebTrackLabel(t.label, t.language, undefined, '音轨', i),
                  selected: Boolean(t.enabled),
                  source: 'native',
                });
              }
              setWebAudioTracks(items);
            }
            if (v.textTracks && v.textTracks.length > 0) {
              const tItems: WebTrackItem[] = [];
              for (let i = 0; i < v.textTracks.length; i++) {
                const t = v.textTracks[i];
                if (t.kind !== 'subtitles' && t.kind !== 'captions') continue;
                tItems.push({
                  id: i,
                  label: formatWebTrackLabel(t.label, t.language, undefined, '字幕', tItems.length),
                  selected: t.mode === 'showing',
                  source: 'native',
                });
              }
              if (tItems.length > 0) setWebSubTracks(tItems);
            }
          }
        }}
        onLoadedData={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth > 0 && noVideoTrackTimerRef.current) {
            window.clearTimeout(noVideoTrackTimerRef.current);
            noVideoTrackTimerRef.current = null;
          }
          if (initialStallTimerRef.current) {
            window.clearTimeout(initialStallTimerRef.current);
            initialStallTimerRef.current = null;
          }
        }}
        onCanPlay={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth > 0 && noVideoTrackTimerRef.current) {
            window.clearTimeout(noVideoTrackTimerRef.current);
            noVideoTrackTimerRef.current = null;
          }
          if (initialStallTimerRef.current) {
            window.clearTimeout(initialStallTimerRef.current);
            initialStallTimerRef.current = null;
          }
          setLoading(false);
        }}
        onPlay={() => {
          if (initialStallTimerRef.current) {
            window.clearTimeout(initialStallTimerRef.current);
            initialStallTimerRef.current = null;
          }
          setIsPlaying(true);
          setLoading(false);
          webPrefetchPoolRef.current?.resume();
        }}
        onPause={(e) => {
          setIsPlaying(false);
          if (midPlayStallTimerRef.current) {
            window.clearTimeout(midPlayStallTimerRef.current);
            midPlayStallTimerRef.current = null;
          }
          const v = e.currentTarget;
          if (v && v.currentTime > 2 && !v.ended) {
            persistProgress(v.currentTime, v.duration);
            scheduleSyncPush('player_pause');
          }
        }}
        onWaiting={(e) => {
          setLoading(true);
          if (!isCurrentNetdiskLine && detail.playLines.length > 1) {
            const stallPos = e.currentTarget.currentTime;
            if (midPlayStallTimerRef.current) {
              window.clearTimeout(midPlayStallTimerRef.current);
            }
            midPlayStallTimerRef.current = window.setTimeout(() => {
              midPlayStallTimerRef.current = null;
              const curV = videoRef.current;
              if (
                curV &&
                !curV.paused &&
                !curV.ended &&
                Math.abs(curV.currentTime - stallPos) < 0.25
              ) {
                tryAutoOnlineLineFailover();
              }
            }, 8500);
          }
        }}
        onPlaying={() => {
          if (midPlayStallTimerRef.current) {
            window.clearTimeout(midPlayStallTimerRef.current);
            midPlayStallTimerRef.current = null;
          }
          setLoading(false);
          reportVodPlayStarted();
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (midPlayStallTimerRef.current && v.readyState >= 3) {
            window.clearTimeout(midPlayStallTimerRef.current);
            midPlayStallTimerRef.current = null;
          }
          setCurrentTime(v.currentTime);
          if (
            outroTriggeredEpKeyRef.current !== currentEpKey &&
            outroSuppressedEpKeyRef.current !== currentEpKey &&
            shouldTriggerOutroSkip({
              outroSec: vodSkipRef.current.outroSec,
              introSec: vodSkipRef.current.introSec,
              currentSec: v.currentTime,
              durationSec: v.duration,
              hasNextEpisode,
            })
          ) {
            outroTriggeredEpKeyRef.current = currentEpKey;
            handleNextEpisode();
          }
        }}
        onEnded={handleNextEpisode}
        onError={() => {
          const v = videoRef.current;
          // Ignore reset errors triggered after intentionally unloading <video>
          if (!v || !v.getAttribute('src')) {
            return;
          }
          if (initialStallTimerRef.current) {
            window.clearTimeout(initialStallTimerRef.current);
            initialStallTimerRef.current = null;
          }
          if (noVideoTrackTimerRef.current) {
            window.clearTimeout(noVideoTrackTimerRef.current);
            noVideoTrackTimerRef.current = null;
          }
          if (
            !mp4ProxyRetriedRef.current &&
            !resolvedSkipProxyRef.current &&
            rawPlayUrl &&
            !v.src.includes('/api/proxy') &&
            !v.src.startsWith('blob:')
          ) {
            mp4ProxyRetriedRef.current = true;
            v.src = buildProxiedUrl(rawPlayUrl, { isMediaStream: true });
            void v.play().catch(() => {});
            return;
          }
          if (
            resolvedFormatRef.current === 'mkv' &&
            !mkvFallbackTriedRef.current &&
            typeof VideoDecoder !== 'undefined' &&
            canvasRef.current &&
            resolvedStreamUrlRef.current
          ) {
            launchMkvWebCodecsFallback(resolvedStreamUrlRef.current);
            return;
          }
          if (tryAutoOnlineLineFailover()) {
            return;
          }
          if (!hlsRef.current && !mpegtsRef.current && activeCore === 'hls-native') {
            try {
              v.pause();
              v.removeAttribute('src');
              v.load();
            } catch {
              // ignore
            }
            setLoading(false);
            setErrorMsg(
              isCurrentNetdiskLine
                ? '当前原画视频播放失败（可能编码不兼容或直链失效），请点击重试、使用外部播放器（IINA/VLC/PotPlayer）或手动切换线路'
                : resolvedGeoBlockedRef.current
                  ? '该线路限制当前地区 IP 访问（如开启了代理请关闭或切换直连），请切换其他线路重试'
                  : '无法播放该视频流，请点击重试或切换其他线路'
            );
            reportVodPlayFailed('decode_error');
          }
        }}
      />

      <canvas
        ref={canvasRef}
        data-testid="tv-wasm-canvas"
        data-ph-no-capture="true"
        className={`tv-video-surface ph-no-capture ${activeCore === 'wasm-webcodecs' ? '' : 'is-hidden'}`}
        onClick={handleVideoSurfaceClick}
      />

      {activeCore === 'native-mpv' && (
        <div
          className="tv-native-mpv-hit-surface"
          data-testid="tv-native-mpv-surface"
          onClick={handleVideoSurfaceClick}
        />
      )}

      <DanmakuCanvas
        enabled={danmakuEnabled}
        comments={danmakuComments}
        isPlaying={isPlaying}
        getCurrentTimeMs={getDanmakuTimeMs}
        resetKey={`${detail.vod_id}::${safeEpIdx}::${danmakuEpisodeLabel}`}
        playbackRate={SPEED_OPTIONS[speedIdx] || 1}
      />

      {stageBrightness < 0.995 && (
        <div
          className="tv-brightness-dimmer"
          data-testid="player-brightness-dimmer"
          style={{ opacity: Math.min(0.75, Math.max(0, 1 - stageBrightness)) }}
          aria-hidden="true"
        />
      )}

      {slideGestureHud && (
        <div className="tv-gesture-hud" data-testid="player-gesture-hud" role="status">
          <div className="tv-gesture-hud-row">
            {slideGestureHud.mode === 'seek' ? (
              slideGestureHud.seekDeltaSec >= 0 ? (
                <FastForward size={18} className="tv-gesture-hud-icon" />
              ) : (
                <Rewind size={18} className="tv-gesture-hud-icon" />
              )
            ) : slideGestureHud.mode === 'brightness' ? (
              <Sun size={18} className="tv-gesture-hud-icon" />
            ) : slideGestureHud.fraction <= 0.01 ? (
              <VolumeX size={18} className="tv-gesture-hud-icon" />
            ) : (
              <Volume2 size={18} className="tv-gesture-hud-icon" />
            )}
            <span className="tv-gesture-hud-label">
              {slideGestureHud.mode === 'seek'
                ? `${formatDurationClock(slideGestureHud.seekTargetSec)} / ${formatDurationClock(slideGestureHud.durationSec)} (${slideGestureHud.seekDeltaSec >= 0 ? '+' : '-'}${Math.round(Math.abs(slideGestureHud.seekDeltaSec))}s)`
                : slideGestureHud.mode === 'brightness'
                  ? `亮度 ${Math.round(slideGestureHud.fraction * 100)}%`
                  : `音量 ${Math.round(slideGestureHud.fraction * 100)}%`}
            </span>
          </div>
          <div className="tv-gesture-hud-track">
            <div
              className="tv-gesture-hud-fill"
              style={{ width: `${Math.round(Math.min(1, Math.max(0, slideGestureHud.fraction)) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {subtitleCue && (
        <div
          className={`tv-subtitle-overlay ${osdVisible ? (activeSubPanel !== 'none' ? 'is-drawer-open' : 'is-osd-visible') : ''}`}
        >
          <span className="tv-subtitle-overlay-text">{subtitleCue}</span>
        </div>
      )}

      {(loading || relayResolving) && !displayErrorMsg && (
        <div className="tv-player-center-status" data-testid="player-loading-indicator">
          <div className="tv-spinner" />
          {relayResolving ? (
            <span className="tv-speed-readout" data-testid="player-relay-status">
              正在定位续播片源…
            </span>
          ) : (
            speedLabel && <span className="tv-speed-readout">{speedLabel}</span>
          )}
        </div>
      )}

      {displayErrorMsg && (
        <div className="tv-player-error-card" data-testid="player-error-card">
          <p>{displayErrorMsg}</p>
          {needsCloudQr && !isTauriRuntime() && /请先登录/.test(displayErrorMsg) && (
            <p className="tv-player-error-hint">
              网盘登录态按当前访问域名独立保存在本机浏览器，首次切换到该域名时需重新扫码一次
            </p>
          )}
          <div className="tv-error-actions">
            {needsDesktopApp && onOpenAppDownloadGate && (
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="player-download-app-btn"
                onClick={() => onOpenAppDownloadGate(detail.vod_name)}
              >
                下载桌面客户端 App
              </button>
            )}
            {needsCloudQr && onOpenQrLogin && (
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="player-qr-login-btn"
                onClick={() => onOpenQrLogin(targetQrProvider)}
              >
                登录{CLOUD_PROVIDER_META[targetQrProvider].brandName}
              </button>
            )}
            {!needsDesktopApp && !needsCloudQr && (
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="player-retry-btn"
                onClick={() => {
                  if (isRelayFailure && onRetryRelay) {
                    onRetryRelay();
                  } else {
                    handleManualRetry();
                  }
                }}
              >
                重试
              </button>
            )}
            {isRelayFailure && onSearchOtherSites && detail.vod_name && (
              <button
                type="button"
                className="tv-pill-btn"
                data-testid="player-error-search-other-btn"
                onClick={() => onSearchOtherSites(detail.vod_name)}
              >
                搜索其他源
              </button>
            )}
            {detail.playLines.length > 1 && (
              <button
                type="button"
                className="tv-pill-btn"
                data-testid="player-error-switch-line-btn"
                onClick={() => openSubPanelFromError('lines')}
              >
                切换线路
              </button>
            )}
            {rawPlayUrl && (
              <button
                type="button"
                className="tv-pill-btn"
                data-testid="player-error-external-btn"
                onClick={() => openSubPanelFromError('more')}
              >
                外部播放
              </button>
            )}
            <button type="button" className="tv-pill-btn" onClick={handleExit}>
              返回
            </button>
          </div>
        </div>
      )}

      {osdVisible && (
        <div className="tv-osd-chrome">
          <div className="tv-osd-top">
            <div className="tv-osd-title-group">
              <button
                type="button"
                className="tv-pill-btn is-ghost tv-player-ctrl-btn"
                data-testid="player-back-btn"
                onClick={handleExit}
                aria-label="返回"
              >
                <ChevronLeft size={18} />
                <span className="tv-hide-xs">返回</span>
              </button>
              <h2 className="tv-osd-title">
                {detail.vod_name}
                {currentEpisode?.name || pendingEpisodeName
                  ? ` · ${currentEpisode?.name || pendingEpisodeName}`
                  : ''}
              </h2>
              {isOfflineMode ? (
                <span className="tv-spec-badge is-accent" data-testid="player-offline-badge">
                  本地离线
                </span>
              ) : (
                activeLineCleanName && (
                  <span className="tv-spec-badge is-accent" data-testid="player-active-line-badge">
                    {activeLineCleanName}
                  </span>
                )
              )}
              {resolutionBadge && <span className="tv-spec-badge">{resolutionBadge}</span>}
              {mpvHdrBadge && (
                <span
                  className={`tv-spec-badge ${mpvHdrActive ? 'is-hdr-crystal' : ''}`}
                  data-testid="player-hdr-badge"
                  title={
                    mpvHdrActive
                      ? 'libmpv + libplacebo 硬件真 HDR 直出已点亮'
                      : mpvHdrPassthrough
                        ? '已识别 HDR/杜比片源（当前屏幕自动色调映射）'
                        : '已手动切换至 SDR 对比模式'
                  }
                >
                  {mpvHdrActive ? `✦ ${mpvHdrBadge}` : mpvHdrBadge}
                </span>
              )}
              {mpvEngineBadge && (
                <span className="tv-spec-badge" data-testid="player-engine-badge">
                  {mpvEngineBadge}
                </span>
              )}
              {speedLabel && (
                <span className="tv-spec-badge" data-testid="player-speed-badge">
                  {speedLabel}
                </span>
              )}
            </div>
            <div className="tv-osd-top-right">
              {isOfflineMode && onOpenOfflineDetail && (
                <button
                  type="button"
                  className="tv-pill-btn tv-player-ctrl-btn"
                  data-testid="player-offline-detail-btn"
                  onClick={() => {
                    const targetId = currentEpisode?.url || offlineEntryId;
                    if (targetId) onOpenOfflineDetail(targetId);
                  }}
                  title="查看视频详情页（看全集 / 缓存更多 / 追更）"
                >
                  <ExternalLink size={14} />
                  <span>详情</span>
                </button>
              )}
              {!isOfflineMode && (
                <button
                  type="button"
                  className={`tv-pill-btn tv-follow-btn is-compact ${isFollowed ? 'is-active' : ''}`}
                  data-testid="player-follow-btn"
                  aria-pressed={isFollowed}
                  onClick={handleToggleFollow}
                  title={isFollowed ? '取消追更' : '加入追更列表'}
                >
                  {isFollowed && <span className="tv-follow-dot" aria-hidden="true" />}
                  <span className="tv-follow-icon" aria-hidden="true">
                    {isFollowed ? <BellRing size={14} /> : <Bell size={14} />}
                  </span>
                  <span>{isFollowed ? '已追更' : '追更'}</span>
                </button>
              )}
              {isMobilePlayback ? (
                <button
                  type="button"
                  className={`tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn ${activeSubPanel === 'more' ? 'is-active' : ''}`}
                  data-testid="player-top-more-btn"
                  onClick={() => setActiveSubPanel(activeSubPanel === 'more' ? 'none' : 'more')}
                  aria-label="更多"
                >
                  <MoreVertical size={17} />
                </button>
              ) : (
                <div className="tv-osd-clock">{nowClock}</div>
              )}
            </div>
          </div>

          <div className="tv-osd-bottom">
            <div className="tv-progress-row">
              <span className="tv-time-text">{formatDurationClock(currentTime)}</span>
              <input
                type="range"
                className="tv-seek-slider"
                style={{
                  ['--seek-pct' as string]: `${
                    duration > 0
                      ? Math.min(100, Math.max(0, (currentTime / duration) * 100))
                      : 0
                  }%`,
                }}
                min={0}
                max={Math.max(1, Math.floor(duration))}
                value={Math.floor(currentTime)}
                onChange={(e) => {
                  const target = Number(e.target.value);
                  if (
                    vodSkipRef.current.outroSec > 0 &&
                    duration > 60 &&
                    duration - target <= vodSkipRef.current.outroSec
                  ) {
                    outroSuppressedEpKeyRef.current = currentEpKey;
                  }
                  setCurrentTime(target);
                  if (activeCore === 'native-mpv') {
                    void seekNativeMpv(target);
                  } else if (videoRef.current) {
                    videoRef.current.currentTime = target;
                  }
                }}
              />
              <span className="tv-time-text">{formatDurationClock(duration)}</span>
            </div>

            <div className="tv-osd-controls-split">
              <div className="tv-osd-controls-left">
                <button
                  type="button"
                  className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                  data-testid="player-play-toggle-btn"
                  onClick={togglePlay}
                  aria-label={isPlaying ? '暂停' : '播放'}
                  title={isPlaying ? '暂停' : '播放'}
                >
                  {isPlaying ? <Pause size={18} /> : <Play size={18} />}
                </button>
                {currentLine && currentLine.episodes.length > 1 && (
                  <button
                    type="button"
                    className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                    data-testid="player-next-ep-btn"
                    onClick={handleNextEpisode}
                    disabled={safeEpIdx + 1 >= currentLine.episodes.length}
                    aria-label="下一集"
                    title="下一集"
                  >
                    <SkipForward size={17} />
                  </button>
                )}
                <button
                  type="button"
                  className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                  data-testid="player-mute-btn"
                  onClick={toggleMute}
                  aria-label={isMuted ? '取消静音' : '静音'}
                  title={isMuted ? '取消静音' : '静音'}
                >
                  {isMuted ? <VolumeX size={17} /> : <Volume2 size={17} />}
                </button>
              </div>

              <div className="tv-osd-controls-right">
                <button
                  type="button"
                  className={`tv-pill-btn tv-player-ctrl-btn ${danmakuEnabled ? 'is-active' : ''}`}
                  data-testid="player-danmaku-toggle"
                  aria-pressed={danmakuEnabled}
                  aria-label="弹幕"
                  onClick={toggleDanmaku}
                >
                  {danmakuEnabled ? <MessageSquareText size={15} /> : <MessageSquareOff size={15} />}
                  <span>弹幕</span>
                </button>
                {currentLine && currentLine.episodes.length > 1 && (!isMobilePlayback || effectiveFullscreen) && (
                  <button
                    type="button"
                    className={`tv-pill-btn tv-player-ctrl-btn ${activeSubPanel === 'episodes' ? 'is-active' : ''}`}
                    data-testid="player-episodes-btn"
                    onClick={() =>
                      setActiveSubPanel(activeSubPanel === 'episodes' ? 'none' : 'episodes')
                    }
                    aria-label="选集"
                    title="选集"
                  >
                    <ListVideo size={16} />
                    <span className="tv-hide-xs">选集</span>
                  </button>
                )}
                {!isOfflineMode &&
                  desktopOfflineCacheManager.isAvailable() &&
                  currentLine &&
                  currentLine.episodes.length > 0 && (
                    <button
                      type="button"
                      className={`tv-pill-btn tv-player-ctrl-btn ${cachePickerOpen ? 'is-active' : ''}`}
                      data-testid="player-offline-cache-btn"
                      onClick={() => setCachePickerOpen(true)}
                      aria-label="缓存视频"
                      title="缓存剧集到本机，断网可看"
                    >
                      <Download size={15} />
                      <span>缓存</span>
                    </button>
                  )}
                {!isOfflineMode && (!isMobilePlayback || effectiveFullscreen) && (
                  <button
                    type="button"
                    data-testid="player-lines-drawer-btn"
                    className={`tv-pill-btn tv-player-ctrl-btn ${activeSubPanel === 'lines' ? 'is-active' : ''}`}
                    onClick={() => setActiveSubPanel(activeSubPanel === 'lines' ? 'none' : 'lines')}
                    aria-label="切换线路"
                    title="切换线路"
                  >
                    <Radio size={15} />
                    <span>{activeLineCleanName || '线路'}</span>
                  </button>
                )}
                {(!isMobilePlayback || effectiveFullscreen) && (
                  <button
                    type="button"
                    className="tv-pill-btn tv-player-ctrl-btn"
                    data-testid="player-speed-btn"
                    onClick={cycleSpeed}
                    aria-label="倍速"
                    title="切换倍速"
                  >
                    <Gauge size={15} />
                    <span>{SPEED_OPTIONS[speedIdx]}x</span>
                  </button>
                )}
                {!isMobilePlayback && (
                  <button
                    type="button"
                    className="tv-pill-btn tv-player-ctrl-btn"
                    data-testid="player-ratio-btn"
                    onClick={cycleRatio}
                    aria-label="画面比例"
                    title={`画面比例：${RATIO_OPTIONS[ratioIdx].label}`}
                  >
                    <RectangleHorizontal size={16} />
                    <span className="tv-hide-xs">{RATIO_OPTIONS[ratioIdx].label}</span>
                  </button>
                )}
                {!isMobilePlayback && (
                  <button
                    type="button"
                    className={`tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn ${activeSubPanel === 'more' ? 'is-active' : ''}`}
                    data-testid="player-more-btn"
                    onClick={() => setActiveSubPanel(activeSubPanel === 'more' ? 'none' : 'more')}
                    aria-label="更多"
                    title="更多设置与外部播放"
                  >
                    <SlidersHorizontal size={16} />
                  </button>
                )}
                <button
                  type="button"
                  className="tv-pill-btn tv-player-ctrl-btn tv-icon-only-btn"
                  data-testid="player-fullscreen-btn"
                  onClick={toggleFullscreen}
                  aria-label={effectiveFullscreen ? '退出全屏' : '全屏'}
                  title={effectiveFullscreen ? '退出全屏' : '全屏'}
                >
                  {effectiveFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                </button>
              </div>
            </div>

            {activeSubPanel === 'episodes' && currentLine && (
              <div className="tv-osd-drawer" data-testid="player-episodes-drawer">
                {currentLine.episodes.map((ep, idx) => (
                  <button
                    key={`${ep.name}-${idx}`}
                    type="button"
                    className={`tv-ep-chip ${idx === safeEpIdx ? 'is-active' : ''}`}
                    onClick={() => handleSelectEpisode(idx)}
                  >
                    <span className="tv-ep-main-text">{ep.name}</span>
                  </button>
                ))}
              </div>
            )}

            {activeSubPanel === 'lines' && (
              <div className="tv-osd-drawer" data-testid="player-lines-drawer">
                {detail.playLines.map((ln, idx) => (
                  <button
                    key={`${ln.streamFingerprint || ln.name}-${idx}`}
                    type="button"
                    data-testid={`player-line-option-${idx}`}
                    className={`tv-pill-btn ${idx === safeLineIdx ? 'is-active' : ''}`}
                    onClick={() => handleSwitchLine(idx)}
                  >
                    {formatCleanLineLabel(ln, detail.playLines)}
                  </button>
                ))}
              </div>
            )}

            {activeSubPanel === 'more' && (
              <div className="tv-osd-drawer tv-osd-drawer-stack" data-testid="player-more-drawer">
                {isMobilePlayback && (
                  <div className="tv-osd-drawer-row">
                    <span className="tv-osd-drawer-label">画面</span>
                    {RATIO_OPTIONS.map((opt, idx) => (
                      <button
                        key={opt.key}
                        type="button"
                        className={`tv-pill-btn ${ratioIdx === idx ? 'is-active' : ''}`}
                        onClick={() => {
                          setRatioIdx(idx);
                          if (activeCore === 'native-mpv') void setNativeMpvAspectMode(opt.key);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
                {isMobilePlayback && !effectiveFullscreen && (
                  <div className="tv-osd-drawer-row">
                    <span className="tv-osd-drawer-label">倍速</span>
                    {SPEED_OPTIONS.map((spd, idx) => (
                      <button
                        key={spd}
                        type="button"
                        className={`tv-pill-btn ${speedIdx === idx ? 'is-active' : ''}`}
                        onClick={() => {
                          setSpeedIdx(idx);
                          if (activeCore === 'native-mpv') {
                            void setNativeMpvSpeed(spd);
                          } else if (videoRef.current) {
                            videoRef.current.playbackRate = spd;
                          }
                        }}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                )}
                {isMobilePlayback && !effectiveFullscreen && (
                  <div className="tv-osd-drawer-row">
                    {currentLine && currentLine.episodes.length > 1 && (
                      <button
                        type="button"
                        className="tv-pill-btn"
                        onClick={() => setActiveSubPanel('episodes')}
                      >
                        选集 ({currentLine.episodes.length})
                      </button>
                    )}
                    {detail.playLines.length > 1 && (
                      <button
                        type="button"
                        className="tv-pill-btn"
                        onClick={() => setActiveSubPanel('lines')}
                      >
                        切换线路 ({activeLineCleanName || '线路'})
                      </button>
                    )}
                  </div>
                )}
                <div className="tv-osd-drawer-row" data-testid="player-skip-intro-row">
                  <span className="tv-osd-drawer-label">跳过片头</span>
                  {SKIP_PRESET_OPTIONS.map((sec) => (
                    <button
                      key={`intro-${sec}`}
                      type="button"
                      data-testid={`player-skip-intro-${sec}`}
                      className={`tv-pill-btn ${vodSkip.introSec === sec ? 'is-active' : ''}`}
                      onClick={() => applySkipIntroSec(sec, sec > 0)}
                    >
                      {sec === 0 ? '关闭' : `${sec}秒`}
                    </button>
                  ))}
                  {vodSkip.introSec > 0 &&
                    !(SKIP_PRESET_OPTIONS as readonly number[]).includes(vodSkip.introSec) && (
                      <span
                        className="tv-pill-btn is-active"
                        data-testid="player-skip-intro-custom"
                      >
                        {formatSkipBadgeLabel(vodSkip.introSec)}
                      </span>
                    )}
                  <button
                    type="button"
                    className="tv-pill-btn"
                    data-testid="player-skip-intro-current-btn"
                    disabled={
                      Math.floor(currentTime) < 1 ||
                      Math.floor(currentTime) > VOD_SKIP_MAX_SEC ||
                      (duration > 0 && Math.floor(currentTime) >= duration - 15)
                    }
                    onClick={markIntroAtCurrent}
                  >
                    设为当前
                  </button>
                </div>
                <div className="tv-osd-drawer-row" data-testid="player-skip-outro-row">
                  <span className="tv-osd-drawer-label">跳过片尾</span>
                  {SKIP_PRESET_OPTIONS.map((sec) => (
                    <button
                      key={`outro-${sec}`}
                      type="button"
                      data-testid={`player-skip-outro-${sec}`}
                      className={`tv-pill-btn ${vodSkip.outroSec === sec ? 'is-active' : ''}`}
                      onClick={() => applySkipOutroSec(sec)}
                    >
                      {sec === 0 ? '关闭' : `${sec}秒`}
                    </button>
                  ))}
                  {vodSkip.outroSec > 0 &&
                    !(SKIP_PRESET_OPTIONS as readonly number[]).includes(vodSkip.outroSec) && (
                      <span
                        className="tv-pill-btn is-active"
                        data-testid="player-skip-outro-custom"
                      >
                        {formatSkipBadgeLabel(vodSkip.outroSec)}
                      </span>
                    )}
                  <button
                    type="button"
                    className="tv-pill-btn"
                    data-testid="player-skip-outro-current-btn"
                    disabled={
                      duration <= 60 ||
                      Math.floor(duration - currentTime) < 1 ||
                      Math.floor(duration - currentTime) > VOD_SKIP_MAX_SEC ||
                      Math.floor(duration - currentTime) >= duration - 15
                    }
                    onClick={markOutroAtCurrent}
                  >
                    设为当前
                  </button>
                </div>
                <div className="tv-osd-drawer-row">
                  {activeCore === 'native-mpv' && (
                    <button
                      type="button"
                      className={`tv-pill-btn ${mpvHdrPassthrough ? 'is-active' : ''}`}
                      data-testid="player-hdr-passthrough-btn"
                      onClick={toggleHdrPassthrough}
                    >
                      {mpvHdrPassthrough ? 'HDR 直出：开启' : 'HDR 直出：关闭（强制 SDR）'}
                    </button>
                  )}
                  {(externalPlayUrl || rawPlayUrl) && (
                    <>
                      <a
                        className="tv-pill-btn"
                        href={`iina://weblink?url=${encodeURIComponent(externalPlayUrl || rawPlayUrl)}`}
                      >
                        IINA 播放
                      </a>
                      <a className="tv-pill-btn" href={`vlc://${externalPlayUrl || rawPlayUrl}`}>
                        VLC 播放
                      </a>
                      <a className="tv-pill-btn" href={`potplayer://${externalPlayUrl || rawPlayUrl}`}>
                        PotPlayer 播放
                      </a>
                      <button
                        type="button"
                        className="tv-pill-btn"
                        onClick={() => {
                          void navigator.clipboard?.writeText(externalPlayUrl || rawPlayUrl);
                        }}
                      >
                        复制流地址
                      </button>
                    </>
                  )}
                </div>

                <input
                  ref={localSubInputRef}
                  type="file"
                  accept=".srt,.ass,.ssa,.vtt"
                  style={{ display: 'none' }}
                  onChange={(ev) => void handleLocalSubtitleFilePicked(ev)}
                />

                {((activeCore === 'native-mpv' && mpvAudioTracks.length > 1) ||
                  (activeCore !== 'native-mpv' && webAudioTracks.length > 1)) && (
                  <div className="tv-osd-drawer-row" data-testid="player-audio-tracks">
                    <span className="tv-osd-drawer-label">音轨</span>
                    {activeCore === 'native-mpv'
                      ? mpvAudioTracks.map((trk) => (
                          <button
                            key={`aid-${trk.id}`}
                            type="button"
                            className={`tv-pill-btn ${trk.selected ? 'is-active' : ''}`}
                            onClick={() => void selectNativeMpvAudioTrack(trk.id)}
                          >
                            {formatMpvTrackLabel(trk, '音轨')}
                          </button>
                        ))
                      : webAudioTracks.map((trk) => (
                          <button
                            key={`web-aid-${trk.source}-${trk.id}`}
                            type="button"
                            className={`tv-pill-btn ${trk.selected ? 'is-active' : ''}`}
                            onClick={() => handleSelectWebAudioTrack(trk)}
                          >
                            {trk.label}
                          </button>
                        ))}
                  </div>
                )}

                <div className="tv-osd-drawer-row" data-testid="player-sub-tracks">
                  <span className="tv-osd-drawer-label">字幕</span>
                  {activeCore === 'native-mpv' ? (
                    <>
                      {mpvSubTracks.length > 0 && (
                        <>
                          <button
                            type="button"
                            className={`tv-pill-btn ${mpvSubTracks.every((t) => !t.selected) ? 'is-active' : ''}`}
                            onClick={() => void selectNativeMpvSubTrack(0)}
                          >
                            关闭字幕
                          </button>
                          {mpvSubTracks.map((trk) => (
                            <button
                              key={`sid-${trk.id}`}
                              type="button"
                              className={`tv-pill-btn ${trk.selected ? 'is-active' : ''}`}
                              onClick={() => void selectNativeMpvSubTrack(trk.id)}
                            >
                              {formatMpvTrackLabel(trk, '字幕')}
                            </button>
                          ))}
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      {(webSubTracks.length > 0 || externalSubTracks.length > 0) && (
                        <button
                          type="button"
                          className={`tv-pill-btn ${!activeExternalSubId && webSubTracks.every((t) => !t.selected) ? 'is-active' : ''}`}
                          onClick={handleDisableWebSubtitles}
                        >
                          关闭字幕
                        </button>
                      )}
                      {webSubTracks.map((trk) => (
                        <button
                          key={`web-sid-${trk.source}-${trk.id}`}
                          type="button"
                          className={`tv-pill-btn ${!activeExternalSubId && trk.selected ? 'is-active' : ''}`}
                          onClick={() => handleSelectWebEmbeddedSub(trk)}
                        >
                          {trk.label}
                        </button>
                      ))}
                      {externalSubTracks.map((ext) => (
                        <button
                          key={ext.id}
                          type="button"
                          className={`tv-pill-btn ${activeExternalSubId === ext.id ? 'is-active' : ''}`}
                          onClick={() => handleSelectWebExternalSub(ext)}
                        >
                          {ext.name.startsWith('外挂') ? ext.name : `外挂 · ${ext.name}`}
                        </button>
                      ))}
                    </>
                  )}
                  <button
                    type="button"
                    className="tv-pill-btn"
                    data-testid="player-local-sub-btn"
                    onClick={() => localSubInputRef.current?.click()}
                  >
                    本地字幕
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {cachePickerOpen && !isOfflineMode && currentLine && (
        <OfflineCachePickerModal
          detail={detail}
          lineIndex={safeLineIdx}
          currentEpisodeIndex={safeEpIdx}
          onClose={() => setCachePickerOpen(false)}
          onOpenCacheManager={onOpenOfflineCacheManager}
        />
      )}
    </div>
  );
};
