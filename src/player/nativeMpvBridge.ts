import { isTauriRuntime } from '../transport/proxyClient';

export interface MpvAvailability {
  available: boolean;
  backend: string;
  libraryPath: string;
  apiVersion: string;
  reason: string;
}

export interface MpvExternalSubtitle {
  url: string;
  title?: string;
  lang?: string;
}

export interface MpvMediaTrack {
  id: number;
  trackType: 'audio' | 'sub' | string;
  title: string;
  lang: string;
  codec: string;
  selected: boolean;
  external?: boolean;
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
  subtitles?: MpvExternalSubtitle[];
}

export async function openNativeMpv(url: string, opts: NativeMpvOpenOptions): Promise<void> {
  await invokeTauri<void>('mpv_open', {
    url,
    hdrPassthrough: opts.hdrPassthrough,
    startSec: opts.startSec ?? 0,
    speed: opts.speed ?? 1.0,
    aspectMode: opts.aspectMode ?? 'contain',
    subtitles: opts.subtitles ?? [],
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
    subtitles: opts.subtitles ?? [],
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

export async function setNativeMpvVolume(volume: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_set_volume', { volume: Math.max(0, Math.min(100, volume)) });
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

export async function addNativeMpvSubTrack(
  url: string,
  title?: string,
  lang?: string,
  select = true
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_add_sub_track', { url, title, lang, select });
}

export async function addNativeMpvSubContent(
  bytes: Uint8Array,
  filename: string,
  title?: string,
  select = true
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>('mpv_add_sub_content', {
    bytes: Array.from(bytes),
    filename,
    title,
    select,
  });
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
  let main = '';
  if (track.title) {
    main = track.title;
  } else if (track.lang) {
    main = track.lang.toUpperCase();
  } else {
    main = `${fallbackPrefix} ${track.id}`;
  }
  if (track.external && track.trackType === 'sub' && !main.startsWith('外挂')) {
    main = `外挂 · ${main}`;
  }
  const meta: string[] = [];
  if (track.lang && track.title && !track.title.toLowerCase().includes(track.lang.toLowerCase())) {
    meta.push(track.lang.toUpperCase());
  }
  if (track.codec) {
    const c = track.codec
      .replace(/^hdmv_pgs_subtitle$/i, 'PGS')
      .replace(/^subrip$/i, 'SRT')
      .replace(/^webvtt$/i, 'VTT')
      .toUpperCase();
    if (!main.toUpperCase().includes(c)) {
      meta.push(c);
    }
  }
  return meta.length > 0 ? `${main} (${meta.join(' · ')})` : main;
}
