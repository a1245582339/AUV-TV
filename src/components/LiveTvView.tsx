import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import { loadLiveSourceGroups } from '../engine/liveEngine';
import { buildProxiedUrl, proxyFetch } from '../transport/proxyClient';
import type { LiveChannel, LiveGroup, TvBoxLiveSource } from '../types/tvbox';
import { corePurifyM3u8 } from '../wasm/coreBridge';

interface LiveTvViewProps {
  liveSources: TvBoxLiveSource[];
  onOpenConfig: () => void;
}

export const LiveTvView: React.FC<LiveTvViewProps> = ({ liveSources, onOpenConfig }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);

  const [sourceIdx, setSourceIdx] = useState(0);
  const [groups, setGroups] = useState<LiveGroup[]>([]);
  const [groupIdx, setGroupIdx] = useState(0);
  const [currentChannel, setCurrentChannel] = useState<LiveChannel | null>(null);
  const [lineIdx, setLineIdx] = useState(0);

  const [drawerOpen, setDrawerOpen] = useState(true);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingStream, setLoadingStream] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);

  const activeSource = liveSources[sourceIdx];
  const activeGroup = groups[groupIdx];
  const activeLine = currentChannel?.lines[lineIdx];

  const destroyLivePlayers = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      mpegtsRef.current.destroy();
      mpegtsRef.current = null;
    }
  }, []);

  // Load selected live source playlist
  useEffect(() => {
    if (!activeSource) return;
    let cancelled = false;
    setLoadingList(true);
    setListError(null);

    loadLiveSourceGroups(activeSource)
      .then((loadedGroups) => {
        if (cancelled) return;
        setGroups(loadedGroups);
        setGroupIdx(0);
        const firstCh = loadedGroups[0]?.channels[0] || null;
        setCurrentChannel(firstCh);
        setLineIdx(0);
        setLoadingList(false);
      })
      .catch((err) => {
        if (cancelled) return;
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
    destroyLivePlayers();
    setLoadingStream(true);
    setStreamError(null);

    const video = videoRef.current;
    const ua = activeLine.ua || activeSource?.ua || 'okhttp/3.15';
    const referer = activeLine.referer || undefined;

    const startLive = async () => {
      try {
        const lower = activeLine.url.toLowerCase();
        const proxiedStream = buildProxiedUrl(activeLine.url, {
          ua,
          referer,
          isMediaStream: true,
        });

        if ((lower.includes('.flv') || lower.includes('.ts')) && mpegts.isSupported()) {
          const player = mpegts.createPlayer({
            type: lower.includes('.flv') ? 'flv' : 'mpegts',
            isLive: true,
            url: proxiedStream,
          });
          mpegtsRef.current = player;
          player.attachMediaElement(video);
          player.load();
          await video.play().catch(() => {});
          return;
        }

        // Fetch manifest first via proxy so custom UA & hosts apply cleanly
        const res = await proxyFetch(activeLine.url, { ua, referer });
        if (cancelled) return;
        if (!res.ok) {
          throw new Error(`频道信号不可达 (HTTP ${res.status})`);
        }
        const finalUrl = res.headers.get('X-Final-Url') || activeLine.url;
        const ct = (res.headers.get('Content-Type') || '').toLowerCase();

        if (ct.includes('flv') && mpegts.isSupported()) {
          const player = mpegts.createPlayer({
            type: 'flv',
            isLive: true,
            url: proxiedStream,
          });
          mpegtsRef.current = player;
          player.attachMediaElement(video);
          player.load();
          await video.play().catch(() => {});
          return;
        }

        const bodyText = await res.text();
        if (cancelled) return;

        if (bodyText.includes('#EXTM3U') && Hls.isSupported()) {
          const purified = await corePurifyM3u8(bodyText, finalUrl, []);
          const blobUrl = URL.createObjectURL(
            new Blob([purified.manifest], { type: 'application/vnd.apple.mpegurl' })
          );
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: true,
            xhrSetup: (xhr, segUrl) => {
              if (!segUrl.startsWith('blob:') && !segUrl.startsWith('/api/proxy')) {
                xhr.open(
                  'GET',
                  buildProxiedUrl(segUrl, { ua, referer, isMediaStream: true }),
                  true
                );
              }
            },
          });
          hlsRef.current = hls;
          hls.loadSource(blobUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!cancelled) void video.play().catch(() => {});
          });
          hls.on(Hls.Events.ERROR, (_e, data) => {
            if (!data.fatal || cancelled) return;
            // Auto failover to next signal line if available
            if (currentChannel && lineIdx + 1 < currentChannel.lines.length) {
              setLineIdx(lineIdx + 1);
            } else {
              setLoadingStream(false);
              setStreamError('当前频道信号中断，请点击切换其他信号线或频道');
            }
          });
          return;
        }

        video.src = proxiedStream;
        await video.play().catch(() => {});
      } catch (err) {
        if (cancelled) return;
        if (currentChannel && lineIdx + 1 < currentChannel.lines.length) {
          setLineIdx(lineIdx + 1);
          return;
        }
        setLoadingStream(false);
        setStreamError(err instanceof Error ? err.message : '频道连接失败');
      }
    };

    void startLive();

    return () => {
      cancelled = true;
      destroyLivePlayers();
    };
  }, [activeLine, activeSource?.ua, currentChannel, destroyLivePlayers, lineIdx]);

  if (liveSources.length === 0) {
    return (
      <section className="tv-empty-stage" data-testid="live-empty">
        <div className="tv-empty-box">
          <h2>当前订阅未包含电视直播源</h2>
          <button
            type="button"
            className="tv-pill-btn is-primary"
            data-focusable="true"
            onClick={onOpenConfig}
          >
            更换配置地址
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
        />

        {loadingStream && !streamError && (
          <div className="tv-player-center-status">
            <div className="tv-spinner" />
            <span>正在连接 {currentChannel?.name || '直播频道'} …</span>
          </div>
        )}

        {streamError && (
          <div className="tv-player-center-status">
            <span>{streamError}</span>
          </div>
        )}

        {currentChannel && (
          <div className="tv-live-hud-badge" data-testid="live-current-channel-hud">
            <span className="tv-live-dot">LIVE</span>
            <strong>{currentChannel.name}</strong>
            {currentChannel.lines.length > 1 && (
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-focusable="true"
                onClick={(e) => {
                  e.stopPropagation();
                  setLineIdx((lineIdx + 1) % currentChannel.lines.length);
                }}
              >
                {activeLine?.label || `信号 ${lineIdx + 1}`} ({lineIdx + 1}/{currentChannel.lines.length})
              </button>
            )}
            <button
              type="button"
              className="tv-pill-btn is-subtle"
              data-focusable="true"
              onClick={(e) => {
                e.stopPropagation();
                setDrawerOpen((prev) => !prev);
              }}
            >
              {drawerOpen ? '收起频道栏' : '频道列表'}
            </button>
          </div>
        )}
      </div>

      {drawerOpen && (
        <aside className="tv-live-drawer" data-testid="live-channel-drawer">
          <div className="tv-live-col tv-live-sources-col">
            <div className="tv-live-col-header">直播源</div>
            {liveSources.map((src, idx) => (
              <button
                key={`${src.name}-${idx}`}
                type="button"
                data-focusable="true"
                data-testid={`live-source-${idx}`}
                className={`tv-live-item ${idx === sourceIdx ? 'is-active' : ''}`}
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
                  data-focusable="true"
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
            {(activeGroup?.channels || []).map((ch) => {
              const selected = currentChannel?.id === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  data-focusable="true"
                  data-testid="live-channel-item"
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
