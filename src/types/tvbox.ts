export interface SiteStyle {
  type?: 'rect' | 'oval' | 'list';
  ratio?: number;
}

export type SiteCapability = 'ready' | 'bridge' | 'netdisk' | 'config' | 'notice';

export interface TvBoxSite {
  key: string;
  name: string;
  type: number; // 0: XML CMS, 1: JSON CMS, 3: Spider (CSP / JS / PY), 4: Remote T4
  api: string;
  searchable?: number;
  quickSearch?: number;
  filterable?: number;
  changeable?: number;
  indexs?: number;
  ext?: unknown;
  jar?: string;
  playUrl?: string;
  playerType?: number | string;
  timeout?: number;
  categories?: string[];
  style?: SiteStyle;
  capability?: SiteCapability;
}

export interface TvBoxLiveSource {
  name: string;
  type?: number;
  url: string;
  ua?: string;
  epg?: string;
  logo?: string;
  playerType?: number | string;
  timeout?: number;
}

export interface TvBoxParseItem {
  name: string;
  type: number;
  url: string;
  ext?: {
    flag?: string[];
    header?: Record<string, string>;
  };
  header?: Record<string, string>;
}

export interface TvBoxSubscription {
  sourceUrl: string;
  normalizedUrl: string;
  title?: string;
  spider?: string;
  wallpaper?: string;
  logo?: string;
  sites: TvBoxSite[];
  lives: TvBoxLiveSource[];
  parses: TvBoxParseItem[];
  flags: string[];
  hosts: string[];
  ads: string[];
  unwrapLayers: string[];
  loadedAt: number;
}

export interface MultiRepoEntry {
  name: string;
  url: string;
}

export interface VodCategory {
  type_id: string;
  type_name: string;
}

export interface VodItem {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  vod_remarks?: string;
  vod_year?: string;
  vod_score?: string;
  vod_tag?: 'folder' | string;
  siteKey: string;
  siteName: string;
  style?: SiteStyle;
  isMetaSearch?: boolean;
}

export type NetdiskCloudType = 'quark' | 'uc' | 'baidu' | 'ali' | 'pan123';

export interface AggregatePanResourceItem {
  provider: NetdiskCloudType;
  title: string;
  url: string;
  datetime?: string;
  pic?: string;
  passcode?: string;
  source?: string;
}

export interface AggregatePanDriveGroup {
  provider: NetdiskCloudType;
  brandName: string;
  alias: string;
  items: AggregatePanResourceItem[];
}

export interface ExternalSubtitle {
  url: string;
  name: string;
  lang?: string;
  format?: 'srt' | 'ass' | 'ssa' | 'vtt' | 'ttml' | string;
  headers?: Record<string, string>;
}

export interface VodEpisode {
  name: string;
  subLabel?: string;
  url: string;
  is4K?: boolean;
  isMkv?: boolean;
  isMagnet?: boolean;
  netdiskType?: NetdiskCloudType;
  requiresAuth?: boolean;
  headers?: Record<string, string>;
  subtitles?: ExternalSubtitle[];
}

export interface VodPlayLine {
  name: string;
  siteKey: string;
  siteName: string;
  upstreamHost?: string;
  streamFingerprint?: string;
  cloudProvider?: NetdiskCloudType;
  shareUrl?: string;
  episodes: VodEpisode[];
}

export interface VodDetail {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  type_name?: string;
  vod_year?: string;
  vod_area?: string;
  vod_remarks?: string;
  vod_score?: string;
  vod_actor?: string;
  vod_director?: string;
  vod_content?: string;
  siteKey: string;
  siteName: string;
  playLines: VodPlayLine[];
}

export interface LiveLine {
  label: string;
  url: string;
  ua?: string | null;
  referer?: string | null;
}

export interface LiveChannel {
  id: string;
  name: string;
  group: string;
  logo?: string | null;
  lines: LiveLine[];
}

export interface LiveGroup {
  name: string;
  channels: LiveChannel[];
}

export interface WatchHistoryItem {
  id: string;
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  siteKey: string;
  siteName: string;
  lineSiteKey?: string;
  lineIndex: number;
  lineName: string;
  episodeIndex: number;
  episodeName: string;
  episodeUrl: string;
  positionSec: number;
  durationSec: number;
  updatedAt: number;
}

export type CloudProviderKey = 'quark' | 'uc' | 'baidu' | 'ali' | 'pan123' | 'bili';

export interface CloudDriveCredentials {
  quarkCookie: string;
  quarkNickname?: string;
  ucCookie: string;
  ucNickname?: string;
  aliRefreshToken: string;
  aliNickname?: string;
  baiduCookie: string;
  baiduNickname?: string;
  pan123Token: string;
  pan123Nickname?: string;
  biliCookie: string;
  biliNickname?: string;
  alistBaseUrl: string;
  alistToken: string;
}

export type PlayerCoreMode = 'auto' | 'hls' | 'wasm4k';

export interface PlayerSettings {
  preferredCore: PlayerCoreMode;
  dvToneMap: boolean;
  hdrPassthrough?: boolean;
  danmakuEnabled?: boolean;
  adFilter: boolean;
  customStreamProxy: string;
}

export interface VodSkipConfig {
  introSec: number;
  outroSec: number;
  updatedAt: number;
}

export interface SavedSubRecord {
  name: string;
  url: string;
  updatedAt: number;
}
