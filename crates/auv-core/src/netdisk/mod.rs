pub mod ali;
pub mod baidu;
pub mod cleanup;
pub mod pan123;
pub mod quark;
pub mod sync_storage;
pub mod uc;

use crate::error::{AuvError, AuvResult};
use crate::host::{load_credentials, load_share_passcodes, save_credentials, save_share_passcodes, SecretStore};
use crate::http::{merge_cookies, HttpRequest, HttpTransport};
use crate::model::{
    AggregatePanDriveGroup, AggregatePanResourceItem, CloudCredentials, CloudProvider,
    ExternalSubtitle, TvBoxSite, VodDetail, VodEpisode, VodPlayLine,
};
use crate::search::{normalize_for_search_match, score_vod_relevance, SearchMeta};
use auv_proxy::{build_proxied_url, ProxyUrlOptions};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

pub const QUARK_DRIVE_BASE: &str = "https://drive-pc.quark.cn/1/clouddrive/";
pub const QUARK_DOWNLOAD_BASE: &str = "https://drive.quark.cn/1/clouddrive/";
pub const QUARK_SOCIAL_BASE: &str = "https://drive-social-api.quark.cn/1/clouddrive/";
pub const QUARK_ORIGIN: &str = "https://pan.quark.cn";
pub const QUARK_REFERER: &str = "https://pan.quark.cn/";
pub const QUARK_SPEEDUP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 QuarkPC/6.9.7.761 QuarkCloudDrivePC/6.9.7.761 quark-cloud-drive/2.5.40";
pub const QUARK_CLIENT_UA_2520: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch";
pub const QUARK_CLIENT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch";
pub const QUARK_CLIENT_UA_V3: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.20.0 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch";

pub const UC_PC_API_BASE: &str = "https://pc-api.uc.cn";
pub const UC_DRIVE_ORIGIN: &str = "https://drive.uc.cn";
pub const UC_DRIVE_REFERER: &str = "https://drive.uc.cn/";
pub const UC_CLOUD_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/1.6.1 Chrome/100.0.4896.160 Electron/18.3.5.16-b62cf9c50d Safari/537.36 Channel/ucpan_other_ch";
pub const UC_PC_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch";

pub const BAIDU_PAN_REF_URL: &str = "https://pan.baidu.com/share/pset";
pub const ALI_API_HOSTS: &[&str] = &["https://api.aliyundrive.com", "https://api.alipan.com"];
pub const ALI_ORIGIN: &str = "https://www.alipan.com";
pub const PAN123_API_HOSTS: &[&str] = &[
    "https://www.123pan.com",
    "https://www.123684.com",
    "https://www.123865.com",
    "https://www.123912.com",
];
pub const PAN123_ORIGIN: &str = "https://www.123pan.com";
pub const DEFAULT_PANSOU_BASE: &str = "https://so.252035.xyz";
pub const BROWSER_HTML_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
pub const CLOUD_TEMP_DIR_NAME: &str = "TVBox缓存";

pub const NETDISK_PRIORITY_ORDER: &[CloudProvider] = &[
    CloudProvider::Quark,
    CloudProvider::Uc,
    CloudProvider::Baidu,
    CloudProvider::Ali,
    CloudProvider::Pan123,
];

const SHARE_SESSION_TTL: Duration = Duration::from_secs(25 * 60);
const PUUS_FLUSH_TTL: Duration = Duration::from_secs(12 * 60);
const RECENTLY_DELETED_TEMP_TTL: Duration = Duration::from_secs(90);

#[derive(Clone)]
pub struct FreshShareSession {
    pub stoken: String,
    pub fid_tokens: HashMap<String, String>,
    pub updated_at: Instant,
}

#[derive(Clone)]
pub struct AliSession {
    pub access_token: String,
    pub default_drive_id: String,
    pub resource_drive_id: String,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedTempFile {
    pub provider: CloudProvider,
    pub item_id: String,
    pub file_name: String,
    pub extra_drive_id: Option<String>,
    pub episode_url: String,
}

#[derive(Debug, Clone)]
pub struct ShareSubtitleEntry {
    pub file_id: String,
    pub file_name: String,
    pub fid_token: Option<String>,
    pub pdir_fid: Option<String>,
    pub folder_label: String,
    pub extra_s3: Option<String>,
    pub extra_etag: Option<String>,
    pub size: u64,
}

#[derive(Debug, Clone, Default)]
pub struct ShareListOutcome {
    pub episodes: Vec<VodEpisode>,
    pub share_dead: bool,
    pub auth_required: bool,
}

pub struct NetdiskRuntime {
    pub transport: Arc<dyn HttpTransport>,
    pub store: Arc<dyn SecretStore>,
    pub proxy_port: Arc<std::sync::atomic::AtomicU16>,
    pub temp_dir_cache: Mutex<HashMap<String, String>>,
    pub fresh_share_cache: Mutex<HashMap<String, FreshShareSession>>,
    pub passcode_cache: Mutex<HashMap<String, String>>,
    pub last_puus_flush: Mutex<HashMap<CloudProvider, Instant>>,
    pub ali_session_cache: Mutex<HashMap<String, AliSession>>,
    pub baidu_svip_cache: Mutex<HashMap<String, (bool, Instant)>>,
    pub active_temp_files: Mutex<HashMap<String, Vec<TrackedTempFile>>>,
    pub temp_op_locks: Mutex<HashMap<CloudProvider, Arc<tokio::sync::Mutex<()>>>>,
    pub recently_deleted_temp_ids: Mutex<HashMap<(CloudProvider, String), Instant>>,
    pub share_subtitles_cache: Mutex<HashMap<String, (usize, Vec<ShareSubtitleEntry>)>>,
    /// Cached Quark fast-transfer download token `(account_key, token, expires_at_unix_secs)`
    pub quark_dl_grant: Mutex<Option<(String, String, u64)>>,
    /// Short negative cooldown `(account_key, retry_after_unix_secs)` so failed social speedup
    /// token lookups don't stall every subsequent episode start for seconds.
    pub quark_dl_neg_until: Mutex<Option<(String, u64)>>,
}

impl NetdiskRuntime {
    pub fn new(
        transport: Arc<dyn HttpTransport>,
        store: Arc<dyn SecretStore>,
        proxy_port: Arc<std::sync::atomic::AtomicU16>,
    ) -> Self {
        let persisted_passcodes = load_share_passcodes(store.as_ref());
        Self {
            transport,
            store,
            proxy_port,
            temp_dir_cache: Mutex::new(HashMap::new()),
            fresh_share_cache: Mutex::new(HashMap::new()),
            passcode_cache: Mutex::new(persisted_passcodes),
            last_puus_flush: Mutex::new(HashMap::new()),
            ali_session_cache: Mutex::new(HashMap::new()),
            baidu_svip_cache: Mutex::new(HashMap::new()),
            active_temp_files: Mutex::new(HashMap::new()),
            temp_op_locks: Mutex::new(HashMap::new()),
            recently_deleted_temp_ids: Mutex::new(HashMap::new()),
            share_subtitles_cache: Mutex::new(HashMap::new()),
            quark_dl_grant: Mutex::new(None),
            quark_dl_neg_until: Mutex::new(None),
        }
    }

    fn quark_dl_account_key(cookie: &str) -> String {
        for part in cookie.split(';') {
            let trimmed = part.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim().eq_ignore_ascii_case("__pus") {
                    let val = v.trim();
                    if !val.is_empty() {
                        return val.chars().take(64).collect();
                    }
                }
            }
        }
        cookie.trim().chars().take(64).collect()
    }

    pub fn get_quark_dl_grant(&self, cookie: &str, now_secs: u64) -> Option<String> {
        let acct = Self::quark_dl_account_key(cookie);
        if acct.is_empty() {
            return None;
        }
        let guard = self.quark_dl_grant.lock().ok()?;
        let (cached_acct, token, expires_at) = guard.as_ref()?;
        if cached_acct == &acct && !token.is_empty() && *expires_at > now_secs.saturating_add(60) {
            Some(token.clone())
        } else {
            None
        }
    }

    pub fn set_quark_dl_grant(&self, cookie: &str, token: String, expires_at_secs: u64) {
        let acct = Self::quark_dl_account_key(cookie);
        if acct.is_empty() || token.trim().is_empty() {
            return;
        }
        if let Ok(mut guard) = self.quark_dl_grant.lock() {
            *guard = Some((acct, token, expires_at_secs));
        }
        if let Ok(mut neg) = self.quark_dl_neg_until.lock() {
            *neg = None;
        }
    }

    pub fn clear_quark_dl_grant(&self) {
        if let Ok(mut guard) = self.quark_dl_grant.lock() {
            *guard = None;
        }
        if let Ok(mut neg) = self.quark_dl_neg_until.lock() {
            *neg = None;
        }
    }

    pub fn is_quark_dl_grant_in_cooldown(&self, cookie: &str, now_secs: u64) -> bool {
        let acct = Self::quark_dl_account_key(cookie);
        if acct.is_empty() {
            return false;
        }
        self.quark_dl_neg_until
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|(cached_acct, until)| cached_acct == acct && now_secs < until)
            .unwrap_or(false)
    }

    pub fn mark_quark_dl_grant_failed(&self, cookie: &str, until_secs: u64) {
        let acct = Self::quark_dl_account_key(cookie);
        if acct.is_empty() {
            return;
        }
        if let Ok(mut neg) = self.quark_dl_neg_until.lock() {
            *neg = Some((acct, until_secs));
        }
    }

    pub fn set_share_subtitles(
        &self,
        provider: CloudProvider,
        share_key: &str,
        video_count: usize,
        subs: Vec<ShareSubtitleEntry>,
    ) {
        let key = format!("{}:{}", provider.as_str(), share_key.trim());
        if let Ok(mut g) = self.share_subtitles_cache.lock() {
            if subs.is_empty() {
                g.remove(&key);
            } else {
                if g.len() > 64 {
                    g.clear();
                }
                g.insert(key, (video_count, subs));
            }
        }
    }

    pub fn get_share_subtitles(
        &self,
        provider: CloudProvider,
        share_key: &str,
    ) -> Option<(usize, Vec<ShareSubtitleEntry>)> {
        let key = format!("{}:{}", provider.as_str(), share_key.trim());
        self.share_subtitles_cache
            .lock()
            .ok()
            .and_then(|g| g.get(&key).cloned())
    }

    /// Per-provider async mutex serializing `TVBox缓存` delete/cleanup vs re-enter lookup/save
    /// so rapid exit -> re-enter never races an in-flight delete into `file not found`.
    pub fn temp_op_lock(&self, provider: CloudProvider) -> Arc<tokio::sync::Mutex<()>> {
        let mut g = self
            .temp_op_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        g.entry(provider)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn mark_temp_deleted(&self, provider: CloudProvider, item_id: &str) {
        let id = item_id.trim();
        if id.is_empty() || id == "0" || id == "/" {
            return;
        }
        if let Ok(mut g) = self.recently_deleted_temp_ids.lock() {
            let now = Instant::now();
            g.retain(|_, ts| now.duration_since(*ts) < RECENTLY_DELETED_TEMP_TTL);
            g.insert((provider, id.to_string()), now);
        }
    }

    pub fn clear_temp_deleted(&self, provider: CloudProvider, item_id: &str) {
        let id = item_id.trim();
        if id.is_empty() {
            return;
        }
        if let Ok(mut g) = self.recently_deleted_temp_ids.lock() {
            g.remove(&(provider, id.to_string()));
        }
    }

    pub fn is_temp_recently_deleted(&self, provider: CloudProvider, item_id: &str) -> bool {
        let id = item_id.trim();
        if id.is_empty() {
            return false;
        }
        let Ok(mut g) = self.recently_deleted_temp_ids.lock() else {
            return false;
        };
        let key = (provider, id.to_string());
        if let Some(ts) = g.get(&key).copied() {
            if ts.elapsed() < RECENTLY_DELETED_TEMP_TTL {
                return true;
            }
            g.remove(&key);
        }
        false
    }

    pub fn untrack_temp_item(&self, provider: CloudProvider, item_id: &str) {
        let id = item_id.trim();
        if id.is_empty() {
            return;
        }
        if let Ok(mut g) = self.active_temp_files.lock() {
            g.retain(|_, list| {
                list.retain(|x| !(x.provider == provider && x.item_id == id));
                !list.is_empty()
            });
        }
    }

    pub fn is_item_actively_tracked(&self, provider: CloudProvider, item_id: &str) -> bool {
        let id = item_id.trim();
        if id.is_empty() {
            return false;
        }
        let Ok(g) = self.active_temp_files.lock() else {
            return false;
        };
        g.values()
            .flatten()
            .any(|it| it.provider == provider && it.item_id == id)
    }

    pub fn has_credentials(&self, provider: CloudProvider) -> bool {
        let creds = self.credentials();
        match provider {
            CloudProvider::Quark => !creds.quark_cookie.trim().is_empty(),
            CloudProvider::Uc => !creds.uc_cookie.trim().is_empty(),
            CloudProvider::Baidu => !creds.baidu_cookie.trim().is_empty(),
            CloudProvider::Ali => !creds.ali_refresh_token.trim().is_empty(),
            CloudProvider::Pan123 => !creds.pan123_token.trim().is_empty(),
            CloudProvider::Bili => !creds.bili_cookie.trim().is_empty(),
        }
    }

    pub fn track_temp_file(&self, file: TrackedTempFile) {
        if file.item_id.trim().is_empty() || file.item_id == "0" || file.item_id == "/" {
            return;
        }
        let key = normalize_temp_episode_key(&file.episode_url);
        if let Ok(mut g) = self.active_temp_files.lock() {
            let list = g.entry(key).or_default();
            if !list
                .iter()
                .any(|x| x.provider == file.provider && x.item_id == file.item_id)
            {
                list.push(file);
            }
        }
    }

    pub fn alias_tracked_temp_episode(&self, from_url: &str, to_url: &str) {
        let from_key = normalize_temp_episode_key(from_url);
        let to_key = normalize_temp_episode_key(to_url);
        if from_key.is_empty() || to_key.is_empty() || from_key == to_key {
            return;
        }
        if let Ok(mut g) = self.active_temp_files.lock() {
            if let Some(mut items) = g.remove(&from_key) {
                for it in &mut items {
                    it.episode_url = to_url.trim().to_string();
                }
                let target = g.entry(to_key).or_default();
                for it in items {
                    if !target
                        .iter()
                        .any(|x| x.provider == it.provider && x.item_id == it.item_id)
                    {
                        target.push(it);
                    }
                }
            }
        }
    }

    pub fn take_tracked_temp_for_episode(&self, episode_url: &str) -> Vec<TrackedTempFile> {
        let Ok(mut g) = self.active_temp_files.lock() else {
            return Vec::new();
        };
        if g.is_empty() {
            return Vec::new();
        }
        let trimmed = episode_url.trim();
        if trimmed.is_empty() {
            return g.drain().flat_map(|(_, v)| v).collect();
        }
        let key = normalize_temp_episode_key(trimmed);
        if let Some(items) = g.remove(&key) {
            return items;
        }
        if let Some(items) = g.remove(trimmed) {
            return items;
        }
        // Fallback for raw share URLs (`https://pan.*.com/s/...`, `push://...`), `nd:<p>:share:...`,
        // or opaque DEX spider episode IDs whose playback resolved internally into a netdisk transfer:
        // match by inferred provider first, otherwise drain the active playback session's temp files.
        if let Some(prov) = detect_provider_from_line_or_url("", trimmed) {
            let mut matched = Vec::new();
            g.retain(|_, list| {
                let mut keep_list = Vec::new();
                for it in list.drain(..) {
                    if it.provider == prov {
                        matched.push(it);
                    } else {
                        keep_list.push(it);
                    }
                }
                *list = keep_list;
                !list.is_empty()
            });
            if !matched.is_empty() {
                return matched;
            }
        }
        // Opaque spider URL (or unmatched single-player exit): release tracked session temp files
        // when the caller is not explicitly passing an unrelated `nd:<other_provider>:...` key.
        if !trimmed.to_ascii_lowercase().starts_with("nd:") {
            return g.drain().flat_map(|(_, v)| v).collect();
        }
        Vec::new()
    }

    pub fn active_tracked_ids_for_provider(&self, provider: CloudProvider) -> Vec<String> {
        let Ok(g) = self.active_temp_files.lock() else {
            return Vec::new();
        };
        g.values()
            .flatten()
            .filter(|it| it.provider == provider)
            .map(|it| it.item_id.clone())
            .collect()
    }

    pub fn credentials(&self) -> CloudCredentials {
        load_credentials(self.store.as_ref())
    }

    pub fn update_credentials(&self, f: impl FnOnce(&mut CloudCredentials)) {
        let mut creds = self.credentials();
        f(&mut creds);
        save_credentials(self.store.as_ref(), &creds);
    }

    pub fn proxied_media_url(&self, raw_url: &str, opts: &ProxyUrlOptions) -> String {
        let port = self.proxy_port.load(std::sync::atomic::Ordering::Relaxed);
        if port == 0 {
            return raw_url.to_string();
        }
        build_proxied_url(port, raw_url, opts)
    }

    pub fn remember_passcode(&self, provider: CloudProvider, share_key: &str, passcode: &str) {
        let k = share_key.trim();
        let p = passcode.trim();
        if k.is_empty() || p.is_empty() {
            return;
        }
        if let Ok(mut g) = self.passcode_cache.lock() {
            g.insert(format!("{}::{}", provider.as_str(), k), p.to_string());
            if g.len() > 200 {
                if let Some(first_key) = g.keys().next().cloned() {
                    g.remove(&first_key);
                }
            }
            save_share_passcodes(self.store.as_ref(), &g);
        }
    }

    pub fn get_passcode(&self, provider: CloudProvider, share_key: &str) -> String {
        let k = share_key.trim();
        if k.is_empty() {
            return String::new();
        }
        self.passcode_cache
            .lock()
            .ok()
            .and_then(|g| g.get(&format!("{}::{}", provider.as_str(), k)).cloned())
            .unwrap_or_default()
    }

    pub fn get_fresh_share_session(
        &self,
        provider: CloudProvider,
        share_key: &str,
    ) -> Option<FreshShareSession> {
        let map_key = format!("{}::{}", provider.as_str(), share_key.trim());
        let mut g = self.fresh_share_cache.lock().ok()?;
        let entry = g.get(&map_key)?.clone();
        if entry.updated_at.elapsed() >= SHARE_SESSION_TTL {
            g.remove(&map_key);
            return None;
        }
        Some(entry)
    }

    pub fn set_fresh_share_session(
        &self,
        provider: CloudProvider,
        share_key: &str,
        stoken: &str,
        fid_tokens: Option<&HashMap<String, String>>,
    ) {
        if share_key.trim().is_empty() || stoken.trim().is_empty() {
            return;
        }
        let map_key = format!("{}::{}", provider.as_str(), share_key.trim());
        if let Ok(mut g) = self.fresh_share_cache.lock() {
            let mut next_fids = match g.get(&map_key) {
                Some(prev) if prev.stoken == stoken => prev.fid_tokens.clone(),
                _ => HashMap::new(),
            };
            if let Some(extra) = fid_tokens {
                for (fid, tk) in extra {
                    if !fid.is_empty() && !tk.is_empty() {
                        next_fids.insert(fid.clone(), tk.clone());
                    }
                }
            }
            g.insert(
                map_key,
                FreshShareSession {
                    stoken: stoken.to_string(),
                    fid_tokens: next_fids,
                    updated_at: Instant::now(),
                },
            );
        }
    }

    pub fn sync_rotated_cookie(
        &self,
        provider: CloudProvider,
        current: &str,
        set_cookies: &str,
    ) -> String {
        if set_cookies.trim().is_empty() {
            return current.to_string();
        }
        let merged = merge_cookies(current, set_cookies);
        if merged != current {
            self.update_credentials(|c| match provider {
                CloudProvider::Quark => c.quark_cookie = merged.clone(),
                CloudProvider::Uc => c.uc_cookie = merged.clone(),
                CloudProvider::Baidu => c.baidu_cookie = merged.clone(),
                _ => {}
            });
        }
        merged
    }

    pub fn is_recently_flushed(&self, provider: CloudProvider) -> bool {
        self.last_puus_flush
            .lock()
            .ok()
            .and_then(|g| g.get(&provider).copied())
            .map(|t| t.elapsed() < PUUS_FLUSH_TTL)
            .unwrap_or(false)
    }

    pub fn mark_flushed(&self, provider: CloudProvider) {
        if let Ok(mut g) = self.last_puus_flush.lock() {
            g.insert(provider, Instant::now());
        }
    }
}

pub fn video_ext_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\.(mkv|mp4|ts|m3u8|flv|avi|mov|webm|m4v|mpg|mpeg|rmvb|wmv|iso)$").unwrap()
    })
}

pub fn subtitle_ext_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\.(srt|ass|ssa|vtt)$").unwrap())
}

pub fn subtitle_dir_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(?:字幕|外挂字幕|subs?|subtitles?)$").unwrap())
}

pub fn extras_dir_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:花絮|预告|预告片|片花|海报|封面|壁纸|字体|sample|extras|featurettes|ost|原声)$").unwrap()
    })
}

pub fn infer_subtitle_format(name_or_url: &str, explicit_format: Option<&str>) -> Option<String> {
    if let Some(raw) = explicit_format {
        let lower = raw.trim().to_ascii_lowercase();
        if lower.contains("vtt") {
            return Some("vtt".to_string());
        }
        if lower.contains("ass") {
            return Some("ass".to_string());
        }
        if lower.contains("ssa") {
            return Some("ssa".to_string());
        }
        if lower.contains("subrip") || lower.contains("srt") {
            return Some("srt".to_string());
        }
        if lower.contains("ttml") {
            return Some("ttml".to_string());
        }
    }
    let clean = name_or_url
        .split('?')
        .next()
        .unwrap_or(name_or_url)
        .split('#')
        .next()
        .unwrap_or(name_or_url)
        .trim()
        .to_ascii_lowercase();
    if clean.ends_with(".vtt") {
        Some("vtt".to_string())
    } else if clean.ends_with(".ass") {
        Some("ass".to_string())
    } else if clean.ends_with(".ssa") {
        Some("ssa".to_string())
    } else if clean.ends_with(".srt") {
        Some("srt".to_string())
    } else if clean.ends_with(".ttml") || clean.ends_with(".xml") {
        Some("ttml".to_string())
    } else {
        None
    }
}

pub fn infer_subtitle_lang(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    if text.contains("简英")
        || text.contains("中英")
        || text.contains("双语")
        || lower.contains("chs&eng")
        || lower.contains("chs.eng")
        || lower.contains("zh-cn")
        || lower.contains("zh_cn")
        || lower.contains("chs")
        || lower.contains("sc.")
        || lower.ends_with(".sc")
        || text.contains("简体")
        || text.contains("简中")
    {
        return Some("zh-Hans".to_string());
    }
    if text.contains("繁英")
        || text.contains("繁体")
        || text.contains("繁中")
        || lower.contains("zh-tw")
        || lower.contains("zh_tw")
        || lower.contains("zh-hk")
        || lower.contains("cht")
        || lower.contains("tc.")
        || lower.ends_with(".tc")
    {
        return Some("zh-Hant".to_string());
    }
    if text.contains("中文") || text.contains("国语") || lower.contains(".zh") || lower.contains("chi") {
        return Some("zh".to_string());
    }
    if text.contains("英文") || text.contains("英语") || lower.contains(".eng") || lower.contains(".en.") || lower.ends_with(".en") {
        return Some("en".to_string());
    }
    if text.contains("日文") || text.contains("日语") || lower.contains(".jpn") || lower.contains(".ja") {
        return Some("ja".to_string());
    }
    if text.contains("韩文") || text.contains("韩语") || lower.contains(".kor") || lower.contains(".ko") {
        return Some("ko".to_string());
    }
    None
}

pub fn format_subtitle_display_name(
    raw_name: &str,
    lang: Option<&str>,
    format: Option<&str>,
) -> String {
    let clean = raw_name.trim();
    if !clean.is_empty() {
        return clean.to_string();
    }
    let lang_lower = lang.unwrap_or("").to_ascii_lowercase();
    let lang_label = match lang_lower.as_str() {
        "zh-hans" | "zh-cn" | "chs" | "chi" | "zho" | "zh" => "中文",
        "zh-hant" | "zh-tw" | "zh-hk" | "cht" => "繁体中文",
        "en" | "eng" => "英文",
        "ja" | "jpn" => "日文",
        "ko" | "kor" => "韩文",
        other if !other.is_empty() => other,
        _ => "外挂字幕",
    };
    if let Some(fmt) = format.filter(|f| !f.trim().is_empty()) {
        format!("{} ({})", lang_label, fmt.to_ascii_uppercase())
    } else {
        lang_label.to_string()
    }
}

fn strip_file_extension(name: &str) -> String {
    let trimmed = name.trim();
    if let Some(dot) = trimmed.rfind('.') {
        if dot > 0 && trimmed.len() - dot <= 6 {
            return trimmed[..dot].to_string();
        }
    }
    trimmed.to_string()
}

fn extract_season_ep_key(file_name: &str) -> Option<(u32, u32)> {
    static SE_RE: OnceLock<Regex> = OnceLock::new();
    let se_re = SE_RE.get_or_init(|| {
        Regex::new(r"(?i)S(\d{1,2})\s*[.\-_ ]*E(\d{1,4})").unwrap()
    });
    if let Some(cap) = se_re.captures(file_name) {
        if let (Ok(s), Ok(e)) = (cap[1].parse::<u32>(), cap[2].parse::<u32>()) {
            return Some((s, e));
        }
    }
    static EP_RE: OnceLock<Regex> = OnceLock::new();
    let ep_re = EP_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:第\s*(\d{1,4})\s*[集话期]|(?:^|[^a-z0-9])(?:EP?|SP)\s*0*(\d{1,4})(?:[^0-9]|$))").unwrap()
    });
    if let Some(cap) = ep_re.captures(file_name) {
        let num_str = cap.get(1).or_else(|| cap.get(2)).map(|m| m.as_str())?;
        if let Ok(e) = num_str.parse::<u32>() {
            return Some((0, e));
        }
    }
    None
}

/// Match sibling subtitle files in a netdisk share to a specific video file.
/// Prioritizes: (1) exact stem prefix match, (2) same episode number match, (3) single-movie share.
pub fn match_subtitles_for_video<'a>(
    candidates: &'a [ShareSubtitleEntry],
    video_file_name: &str,
    video_count_in_share: usize,
) -> Vec<&'a ShareSubtitleEntry> {
    if candidates.is_empty() {
        return Vec::new();
    }
    let video_stem = strip_file_extension(video_file_name).to_ascii_lowercase();
    let video_ep = extract_season_ep_key(video_file_name);

    let mut scored: Vec<(i32, usize, &'a ShareSubtitleEntry)> = Vec::new();
    for (idx, sub) in candidates.iter().enumerate() {
        let sub_stem = strip_file_extension(&sub.file_name).to_ascii_lowercase();
        let mut score = 0i32;

        if !video_stem.is_empty() && !sub_stem.is_empty() {
            if sub_stem == video_stem {
                score = 100;
            } else if sub_stem.starts_with(&video_stem)
                && sub_stem.len() > video_stem.len()
                && matches!(
                    sub_stem.as_bytes().get(video_stem.len()),
                    Some(b'.') | Some(b'_') | Some(b'-') | Some(b' ') | Some(b'[') | Some(b'(')
                )
            {
                score = 95;
            } else if video_stem.starts_with(&sub_stem) && sub_stem.len() >= 6 {
                score = 80;
            }
        }

        if score == 0 {
            if let (Some((vs, ve)), Some((ss, se))) = (video_ep, extract_season_ep_key(&sub.file_name)) {
                if ve == se && (vs == ss || vs == 0 || ss == 0) {
                    score = if vs == ss { 75 } else { 68 };
                }
            }
        }

        if score == 0 && video_count_in_share <= 1 {
            score = 40;
        }

        if score > 0 {
            // Boost Chinese / bilingual subtitles slightly so they rank first
            let lang = infer_subtitle_lang(&sub.file_name);
            let lang_bonus = match lang.as_deref() {
                Some("zh-Hans") => 8,
                Some("zh") => 6,
                Some("zh-Hant") => 5,
                Some("en") => 2,
                _ => 0,
            };
            scored.push((score + lang_bonus, idx, sub));
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().take(6).map(|(_, _, s)| s).collect()
}

pub fn dedupe_external_subtitles(subs: Vec<ExternalSubtitle>) -> Vec<ExternalSubtitle> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for s in subs {
        let u = s.url.trim();
        if u.is_empty() || !seen.insert(u.to_string()) {
            continue;
        }
        out.push(s);
    }
    out
}

pub fn is_cloud_share_token_expired(code_num: Option<i64>, code_str: Option<&str>, message: Option<&str>) -> bool {
    if let Some(c) = code_num {
        if matches!(c, 41002 | 41004 | 41005 | 41008 | 41010 | 41017 | 41020 | 41028) {
            return true;
        }
    }
    if let Some(cs) = code_str {
        let lower = cs.to_ascii_lowercase();
        if lower.contains("sharelinktokeninvalid") || lower.contains("invalidparameter.sharetoken") {
            return true;
        }
    }
    let msg = message.unwrap_or("").trim();
    if msg.is_empty() {
        return false;
    }
    let lower = msg.to_lowercase();
    if lower.contains("not login")
        || lower.contains("require login")
        || msg.contains("登录已过期")
        || msg.contains("登录态已过期")
        || msg.contains("登录态失效")
    {
        return false;
    }
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)stoken|fid_?token|share_?token|ShareLinkTokenInvalid|InvalidParameter\.ShareToken|分享.*令牌.*(?:过期|失效|无效)|令牌.*(?:过期|失效|无效)|token.*(?:expir|invalid|illegal)").unwrap()
    });
    re.is_match(msg)
}

pub fn is_cloud_share_dead(code_num: Option<i64>, code_str: Option<&str>, message: Option<&str>) -> bool {
    if is_cloud_share_token_expired(None, None, message) {
        return false;
    }
    if let Some(c) = code_num {
        if matches!(c, 41006 | 41007 | 41011) {
            return true;
        }
    }
    if let Some(cs) = code_str {
        let lower = cs.to_ascii_lowercase();
        if lower.contains("sharelink.notfound")
            || lower.contains("sharelink.cancelled")
            || lower.contains("sharelink.forbidden")
        {
            return true;
        }
    }
    let msg = message.unwrap_or("").trim();
    if msg.is_empty() {
        return false;
    }
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)分享(?:链接|地址)?(?:已)?(?:失效|取消|删除|不存在|违规)|share.*(?:not\s*found|cancel|delete|forbid|violat)").unwrap()
    });
    re.is_match(msg)
}

/// Converts raw netdisk share transfer errors (including technical messages like
/// `"分享的stoken过期"` / `"share_fid_token invalid"` / `"file not found"`) into
/// clear, plain-Chinese user-facing messages.
pub fn humanize_cloud_transfer_error(
    provider: CloudProvider,
    code: Option<i64>,
    message: Option<&str>,
) -> AuvError {
    let provider_label = match provider {
        CloudProvider::Quark => "夸克网盘",
        CloudProvider::Uc => "UC 网盘",
        CloudProvider::Baidu => "百度网盘",
        CloudProvider::Ali => "阿里云盘",
        CloudProvider::Pan123 => "123 云盘",
        CloudProvider::Bili => "哔哩哔哩",
    };
    if is_quota_error(code, message) {
        return AuvError::Other(format!(
            "{}剩余空间不足，请清理空间或切换其他线路",
            provider_label
        ));
    }
    if is_cloud_share_dead(code, None, message) {
        return AuvError::ShareDead("该分享链接已失效，请切换其他线路".into());
    }
    if is_cloud_share_token_expired(code, None, message) {
        return AuvError::ShareDead("该资源分享链接已过期，请返回重新进入或切换其他线路".into());
    }
    let raw = message.unwrap_or("").trim();
    if !raw.is_empty() {
        let lower = raw.to_ascii_lowercase();
        if raw.contains("提取码") || lower.contains("passcode") || lower.contains("pwd error") {
            return AuvError::ShareDead("该网盘分享需要提取码或提取码已变更，请切换其他线路".into());
        }
        if is_file_not_found_error(code, Some(raw)) {
            return AuvError::ShareDead("网盘中未找到该视频文件，可能已被分享者删除，请切换其他线路".into());
        }
        if lower.contains("timeout") || raw.contains("超时") {
            return AuvError::Other("网盘响应超时，请稍后重试或切换其他线路".into());
        }
        return AuvError::Other(format!("转存失败：{}", raw));
    }
    AuvError::Other("转存未成功，请检查网盘剩余空间或切换其他线路".into())
}

pub fn is_upstream_auth_failure(
    http_status: u16,
    code: Option<i64>,
    status_field: Option<i64>,
    message: Option<&str>,
) -> bool {
    if is_cloud_share_token_expired(code, None, message) {
        return false;
    }
    if http_status == 401
        || status_field == Some(401)
        || matches!(code, Some(401) | Some(41001) | Some(31001))
    {
        return true;
    }
    if let Some(msg) = message {
        let lower = msg.to_lowercase();
        if lower.contains("not login")
            || lower.contains("require login")
            || msg.contains("未登录")
            || msg.contains("登录已过期")
            || msg.contains("登录态失效")
        {
            return true;
        }
    }
    false
}

pub fn is_quota_error(code: Option<i64>, message: Option<&str>) -> bool {
    if code == Some(32003) {
        return true;
    }
    let msg = message.unwrap_or("");
    msg.contains("空间不足") || msg.contains("容量不足") || msg.contains("超出容量")
}

pub fn is_file_not_found_error(code: Option<i64>, message: Option<&str>) -> bool {
    if matches!(code, Some(404) | Some(-9)) {
        return true;
    }
    let msg = message.unwrap_or("").trim();
    if msg.is_empty() {
        return false;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("file not found")
        || lower.contains("notfound.file")
        || lower.contains("no such file")
        || lower.contains("object not exist")
        || msg.contains("文件不存在")
        || msg.contains("文件已删除")
        || msg.contains("已被删除")
}

pub fn compact_cookie_for_url(raw: &str) -> String {
    let mut keep = Vec::new();
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let lower = key.to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "__pus"
                    | "__puus"
                    | "__kp"
                    | "__kps"
                    | "__ktd"
                    | "__uid"
                    | "__pugs"
                    | "_up_a4a_11_"
                    | "_up_d_"
                    | "_up_f7e_8d_"
                    | "video-auth"
                    | "ctoken"
                    | "kps"
                    | "sign"
                    | "vcode"
                    | "bduss"
                    | "bduss_bfess"
                    | "stoken"
                    | "bdclnd"
                    | "panpsc"
                    | "baiduid"
                    | "baiduid_bfess"
            ) && !v.trim().is_empty()
            {
                keep.push(format!("{}={}", key, v.trim()));
            }
        }
    }
    if keep.is_empty() {
        raw.trim().to_string()
    } else {
        keep.join("; ")
    }
}

pub fn url_enc(s: &str) -> String {
    utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()
}

pub fn url_dec(s: &str) -> String {
    percent_decode_str(s).decode_utf8_lossy().into_owned()
}

pub fn format_compact_size(size_bytes: u64) -> String {
    if size_bytes == 0 {
        return String::new();
    }
    let gb = size_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    if gb >= 1.0 {
        format!("{:.1}G", gb)
    } else {
        let mb = size_bytes as f64 / (1024.0 * 1024.0);
        if mb >= 1.0 {
            format!("{:.0}M", mb)
        } else {
            String::new()
        }
    }
}

pub fn format_episode_label(
    file_name: &str,
    folder_label: &str,
    size_bytes: u64,
    total_count: usize,
    idx_zero: usize,
) -> (String, Option<String>) {
    let stem = file_name
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(file_name)
        .trim();
    let combined = format!("{} {}", folder_label, stem);
    let lower = combined.to_lowercase();
    let q_tag = if lower.contains("杜比") || (lower.contains("dv") && lower.contains("4k")) {
        "4K杜比"
    } else if lower.contains("hdr") && (lower.contains("4k") || lower.contains("2160p")) {
        "4K HDR"
    } else if lower.contains("4k") || lower.contains("2160p") || lower.contains("uhd") {
        "4K"
    } else if lower.contains("1080p") {
        "1080P"
    } else {
        ""
    };
    let size_s = format_compact_size(size_bytes);
    let sub = match (q_tag.is_empty(), size_s.is_empty()) {
        (true, true) => None,
        (false, true) => Some(q_tag.to_string()),
        (true, false) => Some(size_s),
        (false, false) => Some(format!("{} · {}", q_tag, size_s)),
    };

    static EP_RE: OnceLock<Regex> = OnceLock::new();
    let ep_re = EP_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:S\d{1,2}E|EP?|第)\s*0*(\d{1,4})\s*(?:集|话|期)?").unwrap()
    });
    let name = if total_count == 1 {
        if stem.chars().count() <= 24 {
            stem.to_string()
        } else {
            "正片".to_string()
        }
    } else if let Some(cap) = ep_re.captures(stem) {
        if let Ok(n) = cap[1].parse::<u32>() {
            format!("第{:02}集", n)
        } else {
            format!("第{:02}集", idx_zero + 1)
        }
    } else {
        format!("第{:02}集", idx_zero + 1)
    };
    (name, sub)
}

fn normalize_temp_episode_key(raw: &str) -> String {
    let trimmed = raw.trim();
    for prov in ["quark", "uc", "baidu", "ali", "pan123"] {
        for mode in ["raw", "hls", "file"] {
            let prefix = format!("nd:{}:{}:", prov, mode);
            if let Some(rest) = trimmed.strip_prefix(&prefix) {
                return format!("nd:{}:{}", prov, rest);
            }
        }
    }
    trimmed.to_string()
}

pub fn extract_quark_pwd_id(share_url: &str) -> Option<(String, String)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)(?:pan|drive)\.quark\.cn/s/([A-Za-z0-9]+)").unwrap());
    let pwd_id = re.captures(share_url)?.get(1)?.as_str().to_string();
    let passcode = extract_passcode_param(share_url);
    Some((pwd_id, passcode))
}

pub fn extract_uc_pwd_id(share_url: &str) -> Option<(String, String)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)(?:drive|fast)\.uc\.cn/s/([A-Za-z0-9]+)").unwrap());
    let pwd_id = re.captures(share_url)?.get(1)?.as_str().to_string();
    let passcode = extract_passcode_param(share_url);
    Some((pwd_id, passcode))
}

pub fn extract_baidu_surl(share_url: &str) -> Option<(String, String, String)> {
    static PATH_RE: OnceLock<Regex> = OnceLock::new();
    let path_re = PATH_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:pan|yun)\.baidu\.com/s/([A-Za-z0-9_-]+)").unwrap()
    });
    if let Some(cap) = path_re.captures(share_url) {
        let full_key = cap.get(1)?.as_str().to_string();
        let surl_no1 = full_key.strip_prefix('1').unwrap_or(&full_key).to_string();
        let passcode = extract_passcode_param(share_url);
        return Some((surl_no1, full_key, passcode));
    }
    static INIT_RE: OnceLock<Regex> = OnceLock::new();
    let init_re = INIT_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:pan|yun)\.baidu\.com/(?:share|wap)/init\?[^#\s]*surl=([A-Za-z0-9_-]+)")
            .unwrap()
    });
    let raw_surl = init_re.captures(share_url)?.get(1)?.as_str().to_string();
    let surl_no1 = raw_surl.strip_prefix('1').unwrap_or(&raw_surl).to_string();
    let full_key = if raw_surl.starts_with('1') {
        raw_surl
    } else {
        format!("1{}", raw_surl)
    };
    let passcode = extract_passcode_param(share_url);
    Some((surl_no1, full_key, passcode))
}

pub fn extract_ali_share_id(share_url: &str) -> Option<(String, String)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(?:alipan\.com|aliyundrive\.com)/s/([A-Za-z0-9]+)").unwrap()
    });
    let share_id = re.captures(share_url)?.get(1)?.as_str().to_string();
    let passcode = extract_passcode_param(share_url);
    Some((share_id, passcode))
}

pub fn extract_pan123_share_key(share_url: &str) -> Option<(String, String)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(?:123pan\.(?:com|cn)|123\d{3}\.(?:com|cn))/s/([A-Za-z0-9_-]+)").unwrap()
    });
    let mut share_key = re.captures(share_url)?.get(1)?.as_str().to_string();
    let mut pwd = extract_passcode_param(share_url);
    if pwd.is_empty() {
        let parts: Vec<&str> = share_key.split('-').collect();
        if parts.len() >= 3 && parts.last().map(|s| s.len() == 4).unwrap_or(false) {
            pwd = parts.last().unwrap().to_string();
            share_key = parts[..parts.len() - 1].join("-");
        }
    }
    Some((share_key, pwd))
}

fn extract_passcode_param(share_url: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(?:[?&#](?:pwd|passcode|password)=|提取码[:：\s]*)([A-Za-z0-9]{4,12})")
            .unwrap()
    });
    re.captures(share_url)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_default()
}

pub fn is_aggregate_pan_site(site: &TvBoxSite) -> bool {
    let combined = format!("{} {} {}", site.key, site.name, site.api).to_lowercase();
    combined.contains("juhepan")
        || combined.contains("jhpan")
        || combined.contains("pansou")
        || combined.contains("ypanso")
        || combined.contains("bpanso")
        || combined.contains("聚合盘")
        || combined.contains("聚合网盘")
        || combined.contains("全盘")
        || combined.contains("盘搜")
        || combined.contains("四盘")
}

pub fn detect_provider_from_share_url(url: &str) -> Option<CloudProvider> {
    let trimmed = url.trim().strip_prefix("push://").unwrap_or(url.trim());
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("pan.quark.cn/s/") || lower.contains("drive.quark.cn/s/") {
        Some(CloudProvider::Quark)
    } else if lower.contains("drive.uc.cn/s/") || lower.contains("fast.uc.cn/s/") {
        Some(CloudProvider::Uc)
    } else if lower.contains("pan.baidu.com/s/")
        || lower.contains("yun.baidu.com/s/")
        || lower.contains("pan.baidu.com/share/init")
        || lower.contains("yun.baidu.com/share/init")
        || lower.contains("pan.baidu.com/wap/init")
    {
        Some(CloudProvider::Baidu)
    } else if lower.contains("alipan.com/s/") || lower.contains("aliyundrive.com/s/") {
        Some(CloudProvider::Ali)
    } else if lower.contains("123pan.")
        || lower.contains("123684.")
        || lower.contains("123865.")
        || lower.contains("123912.")
        || lower.contains("123592.")
        || lower.contains("123957.")
    {
        Some(CloudProvider::Pan123)
    } else {
        None
    }
}

/// Detects which cloud netdisk a play line or episode URL belongs to — covers both raw share URLs,
/// `nd:<provider>:*` protocol URLs, and unexpanded DEX spider line names (夸父/优汐/嘟嘟/阿狸/123盘).
pub fn detect_provider_from_line_or_url(line_name: &str, url: &str) -> Option<CloudProvider> {
    if let Some(p) = detect_provider_from_share_url(url) {
        return Some(p);
    }
    let u_lower = url.trim().to_ascii_lowercase();
    if u_lower.starts_with("nd:quark:")
        || u_lower.starts_with("quark:")
        || u_lower.starts_with("quark-direct:")
        || u_lower.starts_with("quark-share:")
    {
        return Some(CloudProvider::Quark);
    }
    if u_lower.starts_with("nd:uc:") {
        return Some(CloudProvider::Uc);
    }
    if u_lower.starts_with("nd:baidu:") {
        return Some(CloudProvider::Baidu);
    }
    if u_lower.starts_with("nd:ali:") {
        return Some(CloudProvider::Ali);
    }
    if u_lower.starts_with("nd:pan123:") {
        return Some(CloudProvider::Pan123);
    }

    let combined = format!("{} {}", line_name, url);
    let lower = combined.to_ascii_lowercase();
    if combined.contains("夸父") || combined.contains("夸克") || lower.contains("quark") {
        Some(CloudProvider::Quark)
    } else if combined.contains("优汐") || lower.contains("uc网盘") || lower.contains("uc云盘") {
        Some(CloudProvider::Uc)
    } else if combined.contains("嘟嘟")
        || combined.contains("百度")
        || combined.contains("度盘")
        || lower.contains("baidu")
    {
        Some(CloudProvider::Baidu)
    } else if combined.contains("阿狸")
        || combined.contains("阿里")
        || lower.contains("alipan")
        || lower.contains("aliyun")
    {
        Some(CloudProvider::Ali)
    } else if combined.contains("123盘")
        || combined.contains("123云盘")
        || lower.contains("pan123")
        || lower.contains("123pan")
    {
        Some(CloudProvider::Pan123)
    } else {
        None
    }
}

pub async fn fetch_pansou_shares(
    rt: &NetdiskRuntime,
    keyword: &str,
) -> AuvResult<Vec<AggregatePanResourceItem>> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(Vec::new());
    }
    let mut u = Url::parse(&format!("{}/api/search", DEFAULT_PANSOU_BASE))
        .map_err(|e| AuvError::Parse(e.to_string()))?;
    u.query_pairs_mut().append_pair("kw", kw);

    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.timeout_ms = Some(10_000);
    let res = rt.transport.send(req).await?;
    if !res.is_ok() {
        return Ok(Vec::new());
    }
    let json: Value = res.json().unwrap_or(Value::Null);
    let data = json.get("data").unwrap_or(&json);

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    if let Some(merged) = data.get("merged_by_type").and_then(|v| v.as_object()) {
        for (type_key, arr_val) in merged {
            let Some(arr) = arr_val.as_array() else {
                continue;
            };
            for item in arr {
                let raw_url = item
                    .get("url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let Some(provider) = detect_provider_from_share_url(raw_url)
                    .or_else(|| CloudProvider::from_key(type_key))
                else {
                    continue;
                };
                if raw_url.is_empty() {
                    continue;
                }
                let title = item
                    .get("note")
                    .or_else(|| item.get("title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(kw)
                    .trim()
                    .to_string();
                if score_vod_relevance(&SearchMeta { vod_name: &title, ..Default::default() }, kw) == 0 {
                    continue;
                }
                let pwd = item
                    .get("password")
                    .or_else(|| item.get("pwd"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let mut clean_url = raw_url.split('#').next().unwrap_or(raw_url).to_string();
                if !pwd.is_empty() && !clean_url.to_ascii_lowercase().contains("pwd=") {
                    clean_url.push(if clean_url.contains('?') { '&' } else { '?' });
                    clean_url.push_str("pwd=");
                    clean_url.push_str(pwd);
                }
                let dedupe = format!("{}|{}", provider.as_str(), clean_url);
                if !seen.insert(dedupe) {
                    continue;
                }
                out.push(AggregatePanResourceItem {
                    provider: Some(provider),
                    title,
                    url: clean_url,
                    datetime: item
                        .get("datetime")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    pic: None,
                    passcode: if pwd.is_empty() {
                        None
                    } else {
                        Some(pwd.to_string())
                    },
                    source: Some("PanSou".to_string()),
                });
            }
        }
    }
    Ok(out)
}

pub async fn aggregate_pan_drives(
    rt: &NetdiskRuntime,
    keyword: &str,
) -> AuvResult<Vec<AggregatePanDriveGroup>> {
    let hits = fetch_pansou_shares(rt, keyword).await?;
    let mut by_provider: HashMap<CloudProvider, Vec<AggregatePanResourceItem>> = HashMap::new();
    for item in hits {
        if let Some(p) = item.provider {
            by_provider.entry(p).or_default().push(item);
        }
    }
    let mut groups = Vec::new();
    for &p in NETDISK_PRIORITY_ORDER {
        if let Some(items) = by_provider.remove(&p) {
            if !items.is_empty() {
                groups.push(AggregatePanDriveGroup {
                    provider: Some(p),
                    brand_name: p.display_name().to_string(),
                    alias: p.alias_name().to_string(),
                    items,
                });
            }
        }
    }
    Ok(groups)
}

pub async fn probe_share_detail(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    share_url: &str,
    title: &str,
    site_key: &str,
    site_name: &str,
) -> AuvResult<VodDetail> {
    let clean_share_url = share_url.trim().strip_prefix("push://").unwrap_or(share_url.trim());
    let outcome_res = match provider {
        CloudProvider::Quark => quark::list_share_episodes_outcome(rt, clean_share_url).await,
        CloudProvider::Uc => uc::list_share_episodes_outcome(rt, clean_share_url).await,
        CloudProvider::Baidu => baidu::list_share_episodes_outcome(rt, clean_share_url).await,
        CloudProvider::Ali => ali::list_share_episodes_outcome(rt, clean_share_url).await,
        CloudProvider::Pan123 => pan123::list_share_episodes_outcome(rt, clean_share_url).await,
        CloudProvider::Bili => Ok(ShareListOutcome::default()),
    };

    let outcome = match outcome_res {
        Ok(o) => o,
        Err(AuvError::AuthRequired { .. }) => ShareListOutcome {
            episodes: Vec::new(),
            share_dead: false,
            auth_required: true,
        },
        Err(AuvError::ShareDead(_)) => ShareListOutcome {
            episodes: Vec::new(),
            share_dead: true,
            auth_required: false,
        },
        Err(_) => ShareListOutcome {
            episodes: Vec::new(),
            share_dead: false,
            auth_required: !rt.has_credentials(provider),
        },
    };

    let episodes = if !outcome.episodes.is_empty() {
        outcome.episodes
    } else if !outcome.share_dead && (outcome.auth_required || !rt.has_credentials(provider)) {
        // Never hide a live share behind "该资源暂无可播选集" when listing failed without login:
        // surface an auth-gated line whose episode URL triggers `AuthRequired(provider)` on tap.
        vec![VodEpisode {
            name: format!("登录{}查看选集", provider.display_name()),
            sub_label: Some("需登录网盘".to_string()),
            url: format!("nd:{}:share:{}", provider.as_str(), url_enc(clean_share_url)),
            is_4k: false,
            is_mkv: false,
            is_magnet: false,
            netdisk_type: Some(provider),
            requires_auth: true,
            headers: HashMap::new(),
        }]
    } else {
        Vec::new()
    };

    let play_lines =
        build_dual_quality_lines(provider, clean_share_url, site_key, site_name, episodes);
    Ok(VodDetail {
        vod_id: format!("ndshare::{}:{}", provider.as_str(), url_enc(clean_share_url)),
        vod_name: title.to_string(),
        vod_pic: String::new(),
        site_key: site_key.to_string(),
        site_name: site_name.to_string(),
        play_lines,
        ..Default::default()
    })
}

pub fn build_dual_quality_lines(
    provider: CloudProvider,
    share_url: &str,
    site_key: &str,
    site_name: &str,
    episodes: Vec<VodEpisode>,
) -> Vec<VodPlayLine> {
    if episodes.is_empty() {
        return Vec::new();
    }
    let alias = provider.alias_name();
    let file_prefix = format!("nd:{}:file:", provider.as_str());
    let raw_prefix = format!("nd:{}:raw:", provider.as_str());
    let hls_prefix = format!("nd:{}:hls:", provider.as_str());

    let supports_dual = matches!(
        provider,
        CloudProvider::Quark | CloudProvider::Uc | CloudProvider::Baidu | CloudProvider::Ali
    );

    if !supports_dual {
        return vec![VodPlayLine {
            name: format!("{}原画", alias),
            site_key: site_key.to_string(),
            site_name: site_name.to_string(),
            upstream_host: Some(provider.display_name().to_string()),
            stream_fingerprint: Some(share_url.to_string()),
            cloud_provider: Some(provider),
            share_url: Some(share_url.to_string()),
            episodes,
        }];
    }

    let raw_eps: Vec<VodEpisode> = episodes
        .iter()
        .map(|ep| {
            let mut copy = ep.clone();
            if copy.url.starts_with(&file_prefix) {
                copy.url = copy.url.replacen(&file_prefix, &raw_prefix, 1);
            }
            copy
        })
        .collect();
    let hls_eps: Vec<VodEpisode> = episodes
        .into_iter()
        .map(|mut ep| {
            if ep.url.starts_with(&file_prefix) {
                ep.url = ep.url.replacen(&file_prefix, &hls_prefix, 1);
            }
            ep
        })
        .collect();

    vec![
        VodPlayLine {
            name: format!("{}原画", alias),
            site_key: site_key.to_string(),
            site_name: site_name.to_string(),
            upstream_host: Some(provider.display_name().to_string()),
            stream_fingerprint: Some(format!("raw::{}", share_url)),
            cloud_provider: Some(provider),
            share_url: Some(share_url.to_string()),
            episodes: raw_eps,
        },
        VodPlayLine {
            name: format!("{}普画", alias),
            site_key: site_key.to_string(),
            site_name: site_name.to_string(),
            upstream_host: Some(provider.display_name().to_string()),
            stream_fingerprint: Some(format!("hls::{}", share_url)),
            cloud_provider: Some(provider),
            share_url: Some(share_url.to_string()),
            episodes: hls_eps,
        },
    ]
}

pub fn sort_share_files<T>(items: &mut [T], name_fn: impl Fn(&T) -> &str) {
    items.sort_by(|a, b| {
        let na = normalize_for_search_match(name_fn(a), false);
        let nb = normalize_for_search_match(name_fn(b), false);
        na.cmp(&nb)
    });
}

#[cfg(test)]
mod subtitle_tests {
    use super::*;

    fn mk_sub(id: &str, name: &str) -> ShareSubtitleEntry {
        ShareSubtitleEntry {
            file_id: id.to_string(),
            file_name: name.to_string(),
            fid_token: None,
            pdir_fid: None,
            folder_label: String::new(),
            extra_s3: None,
            extra_etag: None,
            size: 1024,
        }
    }

    #[test]
    fn matches_exact_stem_and_ranks_chinese_first() {
        let subs = vec![
            mk_sub("1", "Dune.2024.2160p.eng.srt"),
            mk_sub("2", "Dune.2024.2160p.chs.ass"),
            mk_sub("3", "OtherMovie.srt"),
        ];
        let matched = match_subtitles_for_video(&subs, "Dune.2024.2160p.mkv", 2);
        assert_eq!(matched.len(), 2);
        assert_eq!(matched[0].file_id, "2");
        assert_eq!(matched[1].file_id, "1");
    }

    #[test]
    fn matches_episode_token_across_naming_variants() {
        let subs = vec![
            mk_sub("1", "Severance.S02E01.chs.srt"),
            mk_sub("2", "Severance.S02E02.chs.srt"),
            mk_sub("3", "Severance.S02E02.eng.vtt"),
        ];
        let matched = match_subtitles_for_video(&subs, "人生切割术.S02E02.4K.HDR.mkv", 10);
        assert_eq!(matched.len(), 2);
        assert_eq!(matched[0].file_id, "2");
        assert_eq!(matched[1].file_id, "3");
    }

    #[test]
    fn attaches_folder_subtitles_for_single_movie_share() {
        let subs = vec![
            mk_sub("1", "中英双语特效.ass"),
            mk_sub("2", "English.srt"),
        ];
        let matched = match_subtitles_for_video(&subs, "Interstellar.2014.Remux.mkv", 1);
        assert_eq!(matched.len(), 2);
        assert_eq!(matched[0].file_id, "1");
    }

    #[test]
    fn subtitle_dir_is_not_skipped_by_extras_dir_re() {
        assert!(!extras_dir_re().is_match("字幕"));
        assert!(!extras_dir_re().is_match("外挂字幕"));
        assert!(extras_dir_re().is_match("预告片"));
        assert!(subtitle_ext_re().is_match("ep01.chs.ass"));
        assert!(subtitle_ext_re().is_match("movie.VTT"));
    }
}
