import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls, { type HlsConfig, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js';
import { ListVideo, Radio, RefreshCw, Settings2, Volume2, VolumeX } from 'lucide-react';
import mpegts from 'mpegts.js';
import { loadLiveSourceGroups } from '../engine/liveEngine';
import { buildProxiedUrl, proxyFetch, toAbsoluteProxyUrl } from '../transport/proxyClient';
import type { LiveChannel, LiveGroup, TvBoxLiveSource } from '../types/tvbox';

interface LiveTvViewProps {
  liveSources: TvBoxLiveSource[];
  customLiveUrl: string;
  onOpenLiveConfig: () => void;
}

type SniffedLiveFormat = 'hls' | 'flv' | 'mpegts' | 'mp4';

interface ProbedLiveStream {
  format: SniffedLiveFormat;
  finalUrl: string;
}

/**
 * Custom hls.js loader that tunnels every live playlist & segment request through `/api/proxy`,
 * while returning the upstream `X-Final-Url` back to hls.js so relative variant playlists (`01.m3u8`)
 * and relative sliding-window `.ts` live segments resolve against the true CDN base URL and keep
 * polling continuously without freezing inside a static `blob:` URL.
 */
function createLiveProxyHlsLoader(ua: string, referer?: string): HlsConfig['loader'] {
  const DefaultLoader = Hls.DefaultConfig.loader;

  return class LiveProxyHlsLoader extends DefaultLoader {
    override load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): void {
      const originalUrl = context.url;
      const isBinary = context.responseType === 'arraybuffer';
      const proxied = toAbsoluteProxyUrl(
        buildProxiedUrl(originalUrl, {
          ua,
          referer,
          isLiveStream: true,
          stripTs: isBinary,
        })
      );

      const wrappedCallbacks: LoaderCallbacks<LoaderContext> = {
        ...callbacks,
        onSuccess: (response, stats, ctx, networkDetails) => {
          let upstreamFinal = originalUrl;
          const xhr = networkDetails as XMLHttpRequest | undefined;
          if (xhr && typeof xhr.getResponseHeader === 'function') {
            const hdrFinal = xhr.getResponseHeader('X-Final-Url');
            if (hdrFinal && /^https?:\/\//i.test(hdrFinal)) {
              upstreamFinal = hdrFinal;
            }
          }
          callbacks.onSuccess(
            {
              ...response,
              url: upstreamFinal,
            },
            stats,
            { ...ctx, url: originalUrl },
            networkDetails
          );
        },
        onError: (response, ctx, networkDetails, stats) => {
          callbacks.onError(response, { ...ctx, url: originalUrl }, networkDetails, stats);
        },
        onTimeout: (stats, ctx, networkDetails) => {
          callbacks.onTimeout(stats, { ...ctx, url: originalUrl }, networkDetails);
        },
      };

      super.load({ ...context, url: proxied }, config, wrappedCallbacks);
    }
  } as unknown as HlsConfig['loader'];
}

async function probeLiveStreamFormat(
  rawUrl: string,
  ua: string,
  referer: string | undefined,
  signal: AbortSignal
): Promise<ProbedLiveStream> {
  const lower = rawUrl.toLowerCase();
  if (/\.m3u8(\?|#|$)/i.test(lower)) {
    return { format: 'hls', finalUrl: rawUrl };
  }
  if (/\.flv(\?|#|$)/i.test(lower)) {
    return { format: 'flv', finalUrl: rawUrl };
  }
  if (/\.mp4(\?|#|$)/i.test(lower)) {
    return { format: 'mp4', finalUrl: rawUrl };
  }

  const probeAc = new AbortController();
  const onParentAbort = () => probeAc.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timeout = window.setTimeout(() => probeAc.abort(), 8000);

  try {
    const res = await proxyFetch(rawUrl, {
      ua,
      referer,
      signal: probeAc.signal,
    });
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new Error(`频道信号不可达 (HTTP ${res.status})`);
    }

    const finalUrl = res.headers.get('X-Final-Url') || rawUrl;
    const ct = (res.headers.get('Content-Type') || '').toLowerCase();

    if (ct.includes('mpegurl') || ct.includes('m3u') || /\.m3u8(\?|#|$)/i.test(finalUrl)) {
      await res.body?.cancel().catch(() => {});
      return { format: 'hls', finalUrl };
    }
    if (ct.includes('flv') || /\.flv(\?|#|$)/i.test(finalUrl)) {
      await res.body?.cancel().catch(() => {});
      return { format: 'flv', finalUrl };
    }
    if (ct.includes('mp2t') || /\.ts(\?|#|$)/i.test(finalUrl)) {
      await res.body?.cancel().catch(() => {});
      return { format: 'mpegts', finalUrl };
    }
    if (ct.includes('video/mp4') || /\.mp4(\?|#|$)/i.test(finalUrl)) {
      await res.body?.cancel().catch(() => {});
      return { format: 'mp4', finalUrl };
    }

    // Read only the first chunk (NEVER `res.text()` on an infinite live stream!)
    let head = new Uint8Array(0);
    if (res.body) {
      const reader = res.body.getReader();
      try {
        const { value } = await reader.read();
        if (value) head = value.subarray(0, 512);
      } finally {
        await reader.cancel().catch(() => {});
      }
    }

    // FLV magic: 'F' 'L' 'V'
    if (head.length >= 3 && head[0] === 0x46 && head[1] === 0x4c && head[2] === 0x56) {
      return { format: 'flv', finalUrl };
    }
    // MPEG-TS sync byte 0x47
    if (head.length >= 1 && head[0] === 0x47) {
      return { format: 'mpegts', finalUrl };
    }
    // ISO BMFF MP4 (`ftyp`)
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

    // Default fallback to HLS for live playlists
    return { format: 'hls', finalUrl };
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', onParentAbort);
  }
}

function pickInitialLiveGroupIndex(loadedGroups: LiveGroup[]): number {
  if (loadedGroups.length <= 1) return 0;
  // Skip metadata-only placeholder groups like "列表更新时间" if real broadcast groups exist
  const realIdx = loadedGroups.findIndex(
    (g) =>
      g.channels.length > 0 &&
      !/更新时间|公告|说明|声明|广告/i.test(g.name)
  );
  return realIdx >= 0 ? realIdx : 0;
}

export const LiveTvView: React.FC<LiveTvViewProps> = ({
  liveSources,
  customLiveUrl,
  onOpenLiveConfig,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);

  const [sourceIdx, setSourceIdx] = useState(0);
  const [groups, setGroups] = useState<LiveGroup[]>([]);
  const [groupIdx, setGroupIdx] = useState(0);
  const [currentChannel, setCurrentChannel] = useState<LiveChannel | null>(null);
  const [lineIdx, setLineIdx] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const [drawerOpen, setDrawerOpen] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingStream, setLoadingStream] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);

  const safeSourceIdx = sourceIdx < liveSources.length ? sourceIdx : 0;
  const activeSource = liveSources[safeSourceIdx];
  const activeGroup = groups[groupIdx];
  const activeLine = currentChannel?.lines[lineIdx];

  useEffect(() => {
    setSourceIdx(0);
  }, [customLiveUrl, liveSources.length]);

  const destroyLivePlayers = useCallback(() => {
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

  // Load selected live source playlist
  useEffect(() => {
    if (!activeSource) {
      setGroups([]);
      setCurrentChannel(null);
      return;
    }
    let cancelled = false;
    setLoadingList(true);
    setListError(null);

    loadLiveSourceGroups(activeSource)
      .then((loadedGroups) => {
        if (cancelled) return;
        setGroups(loadedGroups);
        const initialGrpIdx = pickInitialLiveGroupIndex(loadedGroups);
        setGroupIdx(initialGrpIdx);
        const firstCh = loadedGroups[initialGrpIdx]?.channels[0] || loadedGroups[0]?.channels[0] || null;
        setCurrentChannel(firstCh);
        setLineIdx(0);
        setLoadingList(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setGroups([]);
        setLoadingList(false);
        setListError(err instanceof Error ? err.message : '直播源列表加载失败');
      });

    return () => {
      cancelled = true;
    };
  }, [activeSource]);

  // Play selected channel line
  useEffect(() => {
    if (!activeLine || !videoRef.current) return;
    let cancelled = false;
    const ac = new AbortController();
    destroyLivePlayers();
    setLoadingStream(true);
    setStreamError(null);

    const video = videoRef.current;
    const ua = activeLine.ua || activeSource?.ua || 'okhttp/3.15';
    const referer = activeLine.referer || undefined;

    const handleFatalFailover = (msg: string) => {
      if (cancelled) return;
      if (currentChannel && lineIdx + 1 < currentChannel.lines.length) {
        setLineIdx((prev) => prev + 1);
      } else {
        setLoadingStream(false);
        setStreamError(msg);
      }
    };

    const startLive = async () => {
      try {
        const probed = await probeLiveStreamFormat(activeLine.url, ua, referer, ac.signal);
        if (cancelled) return;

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
            lowLatencyMode: true,
            liveSyncDurationCount: 3,
            liveMaxLatencyDurationCount: 8,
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
            handleFatalFailover('当前频道 HLS 信号不可用，请切换其他线路或频道');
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
        handleFatalFailover(err instanceof Error ? err.message : '频道连接失败');
      }
    };

    void startLive();

    return () => {
      cancelled = true;
      ac.abort();
      destroyLivePlayers();
    };
  }, [
    activeLine,
    activeSource?.ua,
    attemptVideoPlay,
    currentChannel,
    destroyLivePlayers,
    lineIdx,
    retryNonce,
  ]);

  if (liveSources.length === 0) {
    return (
      <section className="tv-empty-stage" data-testid="live-empty">
        <div className="tv-empty-box">
          <h2>暂未配置电视直播源</h2>
          <p>支持独立填写 M3U / TXT 直播源地址，或在点播订阅中自动读取</p>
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

  return (
    <section className="tv-live-stage" data-testid="live-tv-view">
      <div
        className="tv-live-video-wrap"
        onClick={() => setDrawerOpen((prev) => !prev)}
      >
        <video
          ref={videoRef}
          data-testid="live-video-element"
          className="tv-live-video"
          playsInline
          onPlaying={() => {
            setLoadingStream(false);
            setStreamError(null);
          }}
          onCanPlay={() => setLoadingStream(false)}
          onWaiting={() => setLoadingStream(true)}
          onError={() => {
            if (!hlsRef.current && !mpegtsRef.current) {
              setLoadingStream(false);
              setStreamError('当前频道无法解码播放，请切换其他频道');
            }
          }}
        />

        {loadingStream && !streamError && (
          <div className="tv-player-center-status">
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
            </div>
          </div>
        )}

        <div
          className="tv-live-hud-badge"
          data-testid="live-current-channel-hud"
          onClick={(e) => e.stopPropagation()}
        >
          {currentChannel ? (
            <>
              <span className="tv-live-dot">LIVE</span>
              <strong>{currentChannel.name}</strong>
              {isMuted && (
                <button
                  type="button"
                  className="tv-pill-btn is-primary is-subtle"
                  data-testid="live-unmute-btn"
                  onClick={() => {
                    const v = videoRef.current;
                    if (v) {
                      v.muted = false;
                      void v.play().catch(() => {});
                    }
                    setIsMuted(false);
                  }}
                >
                  <VolumeX size={13} /> 取消静音
                </button>
              )}
              {!isMuted && (
                <button
                  type="button"
                  className="tv-pill-btn is-subtle tv-icon-only-btn"
                  aria-label="静音"
                  title="静音"
                  onClick={() => {
                    const v = videoRef.current;
                    if (v) v.muted = true;
                    setIsMuted(true);
                  }}
                >
                  <Volume2 size={14} />
                </button>
              )}
              {currentChannel.lines.length > 1 && (
                <button
                  type="button"
                  className="tv-pill-btn is-subtle"
                  onClick={() => setLineIdx((lineIdx + 1) % currentChannel.lines.length)}
                >
                  <Radio size={13} /> {lineIdx + 1}/{currentChannel.lines.length}
                </button>
              )}
            </>
          ) : (
            <span className="tv-live-dot">LIVE</span>
          )}
          <button
            type="button"
            className="tv-pill-btn is-subtle"
            onClick={() => setDrawerOpen((prev) => !prev)}
            title="频道列表"
          >
            <ListVideo size={14} />
            <span className="tv-hide-xs">{drawerOpen ? '收起' : '频道'}</span>
          </button>
          <button
            type="button"
            className="tv-pill-btn is-subtle tv-icon-only-btn"
            data-testid="live-open-config-btn"
            onClick={onOpenLiveConfig}
            aria-label="配置直播源"
            title="配置直播源"
          >
            <Settings2 size={14} />
          </button>
        </div>
      </div>

      {drawerOpen && (
        <aside className="tv-live-drawer" data-testid="live-channel-drawer">
          <div className="tv-live-col tv-live-sources-col">
            <div className="tv-live-col-header">直播源</div>
            {liveSources.map((src, idx) => (
              <button
                key={`${src.name}-${src.url}-${idx}`}
                type="button"
                data-testid={`live-source-${idx}`}
                className={`tv-live-item ${idx === safeSourceIdx ? 'is-active' : ''}`}
                onClick={() => setSourceIdx(idx)}
              >
                {src.name}
              </button>
            ))}
          </div>

          <div className="tv-live-col tv-live-groups-col">
            <div className="tv-live-col-header">分组</div>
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
                  className={`tv-live-item ${idx === groupIdx ? 'is-active' : ''}`}
                  onClick={() => setGroupIdx(idx)}
                >
                  <span>{grp.name}</span>
                  <small>{grp.channels.length}</small>
                </button>
              ))
            )}
          </div>

          <div className="tv-live-col tv-live-channels-col">
            <div className="tv-live-col-header">
              频道 ({activeGroup?.channels.length || 0})
            </div>
            {(activeGroup?.channels || []).map((ch, idx) => {
              const selected = currentChannel?.id === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  data-testid={`live-channel-item-${idx}`}
                  className={`tv-live-item ${selected ? 'is-active' : ''}`}
                  onClick={() => {
                    setCurrentChannel(ch);
                    setLineIdx(0);
                  }}
                >
                  <span className="tv-ch-title">{ch.name}</span>
                  {ch.lines.length > 1 && <small>{ch.lines.length}线</small>}
                </button>
              );
            })}
          </div>
        </aside>
      )}
    </section>
  );
};
