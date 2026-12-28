use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudProvider {
    Quark,
    Uc,
    Baidu,
    Ali,
    Pan123,
    Bili,
}

impl CloudProvider {
    pub fn as_str(&self) -> &'static str {
        match self {
            CloudProvider::Quark => "quark",
            CloudProvider::Uc => "uc",
            CloudProvider::Baidu => "baidu",
            CloudProvider::Ali => "ali",
            CloudProvider::Pan123 => "pan123",
            CloudProvider::Bili => "bili",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            CloudProvider::Quark => "夸克网盘",
            CloudProvider::Uc => "UC 网盘",
            CloudProvider::Baidu => "百度网盘",
            CloudProvider::Ali => "阿里云盘",
            CloudProvider::Pan123 => "123 云盘",
            CloudProvider::Bili => "哔哩哔哩",
        }
    }

    pub fn alias_name(&self) -> &'static str {
        match self {
            CloudProvider::Quark => "夸父",
            CloudProvider::Uc => "优汐",
            CloudProvider::Baidu => "嘟嘟",
            CloudProvider::Ali => "阿狸",
            CloudProvider::Pan123 => "123盘",
            CloudProvider::Bili => "哔哩",
        }
    }

    pub fn from_key(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "quark" => Some(Self::Quark),
            "uc" => Some(Self::Uc),
            "baidu" => Some(Self::Baidu),
            "ali" | "aliyun" | "alipan" => Some(Self::Ali),
            "pan123" | "123" | "123pan" => Some(Self::Pan123),
            "bili" | "bilibili" => Some(Self::Bili),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SiteCapability {
    Ready,
    Bridge,
    Netdisk,
    Config,
    Notice,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TvBoxSite {
    pub key: String,
    pub name: String,
    pub site_type: i32,
    pub api: String,
    pub searchable: bool,
    pub quick_search: bool,
    pub filterable: bool,
    pub ext: Option<String>,
    pub jar: Option<String>,
    pub play_url: Option<String>,
    pub timeout: u32,
    pub categories: Vec<String>,
    pub capability: Option<SiteCapability>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TvBoxLiveSource {
    pub name: String,
    pub source_type: i32,
    pub url: String,
    pub ua: Option<String>,
    pub epg: Option<String>,
    pub logo: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiRepoEntry {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TvBoxSubscription {
    pub source_url: String,
    pub normalized_url: String,
    pub spider: Option<String>,
    pub wallpaper: Option<String>,
    pub logo: Option<String>,
    pub sites: Vec<TvBoxSite>,
    pub lives: Vec<TvBoxLiveSource>,
    pub flags: Vec<String>,
    pub hosts: Vec<String>,
    pub ads: Vec<String>,
    pub unwrap_layers: Vec<String>,
    pub loaded_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum LoadedConfigResult {
    Single {
        subscription: TvBoxSubscription,
    },
    Multi {
        repos: Vec<MultiRepoEntry>,
        source_url: String,
        unwrap_layers: Vec<String>,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VodCategory {
    pub type_id: String,
    pub type_name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VodItem {
    pub vod_id: String,
    pub vod_name: String,
    pub vod_pic: String,
    pub vod_remarks: Option<String>,
    pub vod_year: Option<String>,
    pub vod_score: Option<String>,
    pub vod_tag: Option<String>,
    pub site_key: String,
    pub site_name: String,
    pub is_meta_search: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HomePayload {
    pub categories: Vec<VodCategory>,
    pub recommend: Vec<VodItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CategoryPayload {
    pub list: Vec<VodItem>,
    pub page: u32,
    pub page_count: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VodEpisode {
    pub name: String,
    pub sub_label: Option<String>,
    pub url: String,
    pub is_4k: bool,
    pub is_mkv: bool,
    pub is_magnet: bool,
    pub netdisk_type: Option<CloudProvider>,
    pub requires_auth: bool,
    pub headers: HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VodPlayLine {
    pub name: String,
    pub site_key: String,
    pub site_name: String,
    pub upstream_host: Option<String>,
    pub stream_fingerprint: Option<String>,
    pub cloud_provider: Option<CloudProvider>,
    pub share_url: Option<String>,
    pub episodes: Vec<VodEpisode>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VodDetail {
    pub vod_id: String,
    pub vod_name: String,
    pub vod_pic: String,
    pub type_name: Option<String>,
    pub vod_year: Option<String>,
    pub vod_area: Option<String>,
    pub vod_remarks: Option<String>,
    pub vod_score: Option<String>,
    pub vod_actor: Option<String>,
    pub vod_director: Option<String>,
    pub vod_content: Option<String>,
    pub site_key: String,
    pub site_name: String,
    pub play_lines: Vec<VodPlayLine>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatePanResourceItem {
    pub provider: Option<CloudProvider>,
    pub title: String,
    pub url: String,
    pub datetime: Option<String>,
    pub pic: Option<String>,
    pub passcode: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatePanDriveGroup {
    pub provider: Option<CloudProvider>,
    pub brand_name: String,
    pub alias: String,
    pub items: Vec<AggregatePanResourceItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LiveLine {
    pub label: String,
    pub url: String,
    pub ua: Option<String>,
    pub referer: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LiveChannel {
    pub id: String,
    pub name: String,
    pub group: String,
    pub logo: Option<String>,
    pub lines: Vec<LiveLine>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LiveGroup {
    pub name: String,
    pub channels: Vec<LiveChannel>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSubtitle {
    pub url: String,
    pub name: String,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedStream {
    pub stream_url: String,
    pub raw_url: String,
    pub upstream_host: String,
    pub format: String, // "hls" | "mp4" | "mkv" | "flv"
    pub resolution_label: Option<String>,
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub subtitles: Vec<ExternalSubtitle>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCredentials {
    pub quark_cookie: String,
    pub quark_nickname: Option<String>,
    pub uc_cookie: String,
    pub uc_nickname: Option<String>,
    pub ali_refresh_token: String,
    pub ali_nickname: Option<String>,
    pub baidu_cookie: String,
    pub baidu_nickname: Option<String>,
    pub pan123_token: String,
    pub pan123_nickname: Option<String>,
    pub bili_cookie: String,
    pub bili_nickname: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudQrSession {
    pub provider: Option<CloudProvider>,
    pub session_id: String,
    pub qr_content: String,
    pub qr_image_url: Option<String>,
    pub extra_token: Option<String>,
    pub hint: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudQrPollStatus {
    Pending,
    Scanned,
    Confirmed,
    Expired,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudQrPollResult {
    pub status: CloudQrPollStatus,
    pub message: String,
    pub credential: Option<String>,
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudFileItem {
    pub fid: String,
    pub file_name: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub updated_at_ms: i64,
    pub extra_id: Option<String>,
    pub play_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLiveResolveResult {
    pub sources: Vec<TvBoxLiveSource>,
    pub from_subscription: bool,
}
