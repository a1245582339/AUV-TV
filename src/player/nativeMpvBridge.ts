import { isTauriRuntime } from '../transport/proxyClient';

export interface MpvAvailability {
  available: boolean;
  backend: string;
  libraryPath: string;
  apiVersion: string;
  reason: string;
}

export interface MpvMediaTrack {
  id: number;
  trackType: 'audio' | 'sub' | string;
  title: string;
  lang: string;
  codec: string;
  selected: boolean;
}

export interface MpvPlaybackState {
  active: boolean;
  paused: boolean;
  buffering: boolean;
  eofReached: boolean;
  timePos: number;
  duration: number;
  volume: number;
  muted: boolean;
  speed: number;
  width: number;
  height: number;
  videoCodec: string;
  currentVo: string;
  hwdecCurrent: string;
  inPrimaries: string;
  inGamma: string;
  inSigPeak: number;
  isHdrSource: boolean;
  isDolbyVision: boolean;
  hdrPassthrough: boolean;
  hdrActive: boolean;
  edrHeadroom: number;
  metalLayerInfo: string;
  videoSurfaceAligned?: boolean;
  audioTracks: MpvMediaTrack[];
  subTracks: MpvMediaTrack[];
  lastError: string | null;
}

let cachedAvailability: MpvAvailability | null = null;

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function checkNativeMpvAvailability(forceRefresh = false): Promise<MpvAvailability> {
  if (!isTauriRuntime()) {
    return {
      available: false,
      backend: 'WebView',
      libraryPath: '',
      apiVersion: '',
      reason: '非桌面客户端环境',
    };
  }
  if (!forceRefresh && cachedAvailability) {
    return cachedAvailability;
  }
  try {
    const res = await invokeTauri<MpvAvailability>('mpv_check_availability');
    cachedAvailability = res;
    return res;
  } catch (err) {
    return {
      available: false,
      backend: 'WebView',
      libraryPath: '',
      apiVersion: '',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface NativeMpvOpenOptions {
  hdrPassthrough: boolean;
  startSec?: number;
  speed?: number;
  aspectMode?: 'contain' | 'cover' | 'fill';
}

export async function openNativeMpv(url: string, opts: NativeMpvOpenOptions): Promise<void> {
  await invokeTauri<void>('mpv_open', {
    url,
    hdrPassthrough: opts.hdrPassthrough,
    startSec: opts.startSec ?? 0,
    speed: opts.speed ?? 1.0,
    aspectMode: opts.aspectMode ?? 'contain',
  });
}

export async function openNativeMpvPlaylist(
  m3u8Content: string,
  opts: NativeMpvOpenOptions
): Promise<void> {
  await invokeTauri<void>('mpv_open_playlist', {
    m3u8Content,
    hdrPassthrough: opts.hdrPassthrough,
    startSec: opts.startSec ?? 0,
    speed: opts.speed ?? 1.0,
    aspectMode: opts.aspectMode ?? 'contain',
  });
}

export async function stopNativeMpv(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invokeTauri<void>('mpv_stop');
  } catch {
    // Ignore stop errors when shutting down or uninitialized
  }
}

export async function setNativeMpvPaused(paused: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_set_paused', { paused });
}

export async function toggleNativeMpvPause(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_toggle_pause');
}

export async function seekNativeMpv(seconds: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_seek', { seconds: Math.max(0, seconds) });
}

export async function setNativeMpvMuted(muted: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_set_muted', { muted });
}

export async function setNativeMpvSpeed(speed: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_set_speed', { speed });
}

export async function setNativeMpvAspectMode(mode: 'contain' | 'cover' | 'fill'): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_set_aspect_mode', { mode });
}

export async function setNativeMpvHdrPassthrough(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_set_hdr_passthrough', { enabled });
}

export async function selectNativeMpvAudioTrack(trackId: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_select_audio_track', { trackId });
}

export async function selectNativeMpvSubTrack(trackId: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_select_sub_track', { trackId });
}

export async function getNativeMpvState(): Promise<MpvPlaybackState | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invokeTauri<MpvPlaybackState>('mpv_get_state');
  } catch {
    return null;
  }
}

export async function setDesktopWindowFullscreen(fullscreen: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invokeTauri<boolean>('set_window_fullscreen', { fullscreen });
  } catch {
    return fullscreen;
  }
}

export async function getDesktopWindowFullscreen(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invokeTauri<boolean>('get_window_fullscreen');
  } catch {
    return false;
  }
}

export function formatMpvTrackLabel(track: MpvMediaTrack, fallbackPrefix: string): string {
  const parts: string[] = [];
  if (track.title) {
    parts.push(track.title);
  } else if (track.lang) {
    parts.push(track.lang.toUpperCase());
  } else {
    parts.push(`${fallbackPrefix} ${track.id}`);
  }
  const meta: string[] = [];
  if (track.lang && track.title && !track.title.toLowerCase().includes(track.lang.toLowerCase())) {
    meta.push(track.lang.toUpperCase());
  }
  if (track.codec) {
    meta.push(track.codec.replace(/^hdmv_pgs_subtitle$/i, 'PGS').toUpperCase());
  }
  return meta.length > 0 ? `${parts[0]} (${meta.join(' · ')})` : parts[0];
}
