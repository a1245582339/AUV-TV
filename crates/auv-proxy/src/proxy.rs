use axum::{
    body::{Body, Bytes},
    extract::{Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use futures_util::{stream, StreamExt};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, oneshot, Notify, Semaphore},
};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyProfile {
    Desktop,
    Mobile,
    TvLowMem,
}

#[derive(Debug, Clone, Copy)]
pub struct ProxyProfileConfig {
    pub profile: ProxyProfile,
    pub std_initial_workers: usize,
    pub std_ramp_workers: usize,
    pub std_parallel_workers: usize,
    pub cloud_initial_workers: usize,
    pub cloud_ramp_workers: usize,
    pub cloud_parallel_workers: usize,
    pub cloud_extra_lookahead: usize,
    pub cloud_hedge_delay: Duration,
    pub default_hedge_delay: Duration,
    pub max_range_cache_chunks: usize,
    pub hls_prefetch_concurrency: usize,
    pub hls_lookahead_std: usize,
    pub hls_lookahead_cloud: usize,
    pub max_hls_cache_bytes: usize,
    pub pool_max_idle_per_host: usize,
    pub cloud_accel_label: &'static str,
    pub std_accel_label: &'static str,
}

impl ProxyProfile {
    pub fn config(self) -> ProxyProfileConfig {
        match self {
            ProxyProfile::Desktop => ProxyProfileConfig {
                profile: self,
                std_initial_workers: 2,
                std_ramp_workers: 6,
                std_parallel_workers: 12,
                cloud_initial_workers: 12,
                cloud_ramp_workers: 24,
                cloud_parallel_workers: 32,
                cloud_extra_lookahead: 16,
                cloud_hedge_delay: Duration::from_millis(4000),
                default_hedge_delay: Duration::from_millis(5000),
                max_range_cache_chunks: 320,
                hls_prefetch_concurrency: 24,
                hls_lookahead_std: 8,
                hls_lookahead_cloud: 32,
                max_hls_cache_bytes: 128 * 1024 * 1024,
                pool_max_idle_per_host: 96,
                cloud_accel_label: "cloud-parallel-32x",
                std_accel_label: "bounded-parallel-12x",
            },
            ProxyProfile::Mobile => ProxyProfileConfig {
                profile: self,
                std_initial_workers: 2,
                std_ramp_workers: 4,
                std_parallel_workers: 8,
                cloud_initial_workers: 4,
                cloud_ramp_workers: 8,
                cloud_parallel_workers: 12,
                cloud_extra_lookahead: 4,
                cloud_hedge_delay: Duration::from_millis(2500),
                default_hedge_delay: Duration::from_millis(5000),
                max_range_cache_chunks: 96,
                hls_prefetch_concurrency: 12,
                hls_lookahead_std: 6,
                hls_lookahead_cloud: 12,
                max_hls_cache_bytes: 48 * 1024 * 1024,
                pool_max_idle_per_host: 32,
                cloud_accel_label: "cloud-parallel-12x",
                std_accel_label: "bounded-parallel-8x",
            },
            ProxyProfile::TvLowMem => ProxyProfileConfig {
                profile: self,
                std_initial_workers: 2,
                std_ramp_workers: 3,
                std_parallel_workers: 6,
                cloud_initial_workers: 3,
                cloud_ramp_workers: 6,
                cloud_parallel_workers: 8,
                cloud_extra_lookahead: 2,
                cloud_hedge_delay: Duration::from_millis(3000),
                default_hedge_delay: Duration::from_millis(5000),
                max_range_cache_chunks: 48,
                hls_prefetch_concurrency: 8,
                hls_lookahead_std: 4,
                hls_lookahead_cloud: 8,
                max_hls_cache_bytes: 24 * 1024 * 1024,
                pool_max_idle_per_host: 16,
                cloud_accel_label: "cloud-parallel-8x",
                std_accel_label: "bounded-parallel-6x",
            },
        }
    }
}

#[derive(Debug, Clone, Copy, Default, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStats {
    pub bps: u64,
    pub active_workers: usize,
}

#[derive(Debug, Clone, Default)]
pub struct ProxyUrlOptions {
    pub ua: Option<String>,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub cookie: Option<String>,
    pub hosts: Option<String>,
    pub is_media_stream: bool,
    pub is_live_stream: bool,
    pub is_cloud_netdisk: bool,
    pub strip_ts: bool,
}

pub fn build_proxied_url_with_origin(
    proxy_origin: &str,
    target_url: &str,
    opts: &ProxyUrlOptions,
) -> String {
    if target_url.is_empty()
        || target_url.starts_with("data:")
        || target_url.starts_with("blob:")
        || target_url.contains("/api/proxy?")
    {
        return target_url.to_string();
    }
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    serializer.append_pair("url", target_url);
    if let Some(ref ua) = opts.ua {
        if !ua.is_empty() {
            serializer.append_pair("ua", ua);
        }
    }
    if let Some(ref referer) = opts.referer {
        if !referer.is_empty() {
            serializer.append_pair("referer", referer);
        }
    }
    if let Some(ref origin) = opts.origin {
        if !origin.is_empty() {
            serializer.append_pair("origin", origin);
        }
    }
    if let Some(ref cookie) = opts.cookie {
        if !cookie.is_empty() {
            serializer.append_pair("cookie", cookie);
        }
    }
    if let Some(ref hosts) = opts.hosts {
        if !hosts.is_empty() {
            serializer.append_pair("hosts", hosts);
        }
    }
    if opts.is_live_stream {
        serializer.append_pair("live", "1");
    } else if opts.is_media_stream {
        serializer.append_pair("media", "1");
    }
    if opts.is_cloud_netdisk {
        serializer.append_pair("cloud", "1");
    }
    if opts.strip_ts {
        serializer.append_pair("strip_ts", "1");
    }
    format!(
        "{}/api/proxy?{}",
        proxy_origin.trim_end_matches('/'),
        serializer.finish()
    )
}

pub fn build_proxied_url(proxy_port: u16, target_url: &str, opts: &ProxyUrlOptions) -> String {
    build_proxied_url_with_origin(&format!("http://127.0.0.1:{}", proxy_port), target_url, opts)
}

fn rewrite_m3u8_uri_attr(
    line: &str,
    base: &Url,
    proxy_origin: &str,
    opts: &ProxyUrlOptions,
) -> String {
    let mut out = String::with_capacity(line.len() + 64);
    let mut rest = line;
    while let Some(idx) = rest.find("URI=\"") {
        out.push_str(&rest[..idx + 5]);
        let after = &rest[idx + 5..];
        if let Some(end_q) = after.find('"') {
            let raw_uri = after[..end_q].trim();
            if !raw_uri.is_empty()
                && !raw_uri.starts_with("data:")
                && !raw_uri.starts_with("blob:")
            {
                if let Ok(resolved) = base.join(raw_uri) {
                    if matches!(resolved.scheme(), "http" | "https") {
                        out.push_str(&build_proxied_url_with_origin(
                            proxy_origin,
                            resolved.as_str(),
                            opts,
                        ));
                    } else {
                        out.push_str(raw_uri);
                    }
                } else {
                    out.push_str(raw_uri);
                }
            } else {
                out.push_str(raw_uri);
            }
            out.push('"');
            rest = &after[end_q + 1..];
        } else {
            out.push_str(after);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

pub fn rewrite_m3u8_for_local_proxy(
    raw_text: &str,
    base_url: &str,
    proxy_origin: &str,
    opts: &ProxyUrlOptions,
) -> String {
    let Ok(base) = Url::parse(base_url) else {
        return raw_text.to_string();
    };
    let mut lines_out = Vec::new();
    for raw_line in raw_text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            lines_out.push(String::new());
            continue;
        }
        if trimmed.starts_with('#') {
            if trimmed.contains("URI=\"") {
                lines_out.push(rewrite_m3u8_uri_attr(trimmed, &base, proxy_origin, opts));
            } else {
                lines_out.push(trimmed.to_string());
            }
            continue;
        }
        if let Ok(resolved) = base.join(trimmed) {
            if matches!(resolved.scheme(), "http" | "https") {
                lines_out.push(build_proxied_url_with_origin(
                    proxy_origin,
                    resolved.as_str(),
                    opts,
                ));
                continue;
            }
        }
        lines_out.push(trimmed.to_string());
    }
    lines_out.join("\n")
}

fn looks_like_m3u8_prefix(bytes: &[u8]) -> bool {
    let mut s = bytes;
    if s.starts_with(&[0xEF, 0xBB, 0xBF]) {
        s = &s[3..];
    }
    while let Some((&b, rest)) = s.split_first() {
        if b.is_ascii_whitespace() {
            s = rest;
        } else {
            break;
        }
    }
    s.len() >= 7 && s[..7].eq_ignore_ascii_case(b"#EXTM3U")
}

const RANGE_PROBE_BYTES: u64 = 64 * 1024; // 64 KiB instant cold probe
const RANGE_SMALL_DIRECT_MAX_BYTES: u64 = 1024 * 1024; // <= 1 MiB probes on normal CDNs bypass fanout (EOF moov)
const RANGE_CLOUD_SMALL_DIRECT_MAX_BYTES: u64 = 256 * 1024; // Cloud netdisks accelerate any range > 256 KiB
const RANGE_CHUNK_SIZE: u64 = 512 * 1024; // 512 KiB chunks for crisp startup + high parallel overlap
const RANGE_CHANNEL_CAPACITY_STD: usize = 6; // 3 MiB pipe buffer preserves tight backpressure on normal hosts
const RANGE_CHANNEL_CAPACITY_CLOUD: usize = 16; // 8 MiB pipe buffer keeps 32x cloud workers saturated into mpv cache
const STALL_HEDGE_IDLE_MS: u64 = 1800; // Hedge immediately if a worker receives 0 bytes for 1.8s
const CLOUD_SLOW_CHUNK_THRESHOLD_MS: u64 = 1200; // < ~425 KiB/s on 512 KiB chunk -> rotate off throttled keep-alive
const UPSTREAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const STREAM_META_TTL: Duration = Duration::from_secs(300);

struct ActiveWorkerGuard {
    meter: Arc<ThroughputMeter>,
}

impl ActiveWorkerGuard {
    fn new(meter: Arc<ThroughputMeter>) -> Self {
        meter.active_workers.fetch_add(1, Ordering::Relaxed);
        Self { meter }
    }
}

impl Drop for ActiveWorkerGuard {
    fn drop(&mut self) {
        self.meter.active_workers.fetch_sub(1, Ordering::Relaxed);
    }
}

struct WindowTaskEntry {
    handle: tokio::task::JoinHandle<Result<Bytes, String>>,
    started_at: Instant,
    last_progress_ms: Arc<AtomicU64>,
}

struct WindowGuard {
    tasks: BTreeMap<u64, WindowTaskEntry>,
}

impl WindowGuard {
    fn new() -> Self {
        Self {
            tasks: BTreeMap::new(),
        }
    }

    fn abort_all(&mut self) {
        for (_, entry) in std::mem::take(&mut self.tasks) {
            entry.handle.abort();
        }
    }
}

impl Drop for WindowGuard {
    fn drop(&mut self) {
        self.abort_all();
    }
}

struct ThroughputMeter {
    bucket_ids: [AtomicU64; 12],
    bucket_bytes: [AtomicU64; 12],
    active_workers: AtomicUsize,
}

impl ThroughputMeter {
    fn new() -> Self {
        Self {
            bucket_ids: std::array::from_fn(|_| AtomicU64::new(0)),
            bucket_bytes: std::array::from_fn(|_| AtomicU64::new(0)),
            active_workers: AtomicUsize::new(0),
        }
    }

    fn now_bucket() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
            / 100
    }

    fn record(&self, bytes: usize) {
        if bytes == 0 {
            return;
        }
        let bid = Self::now_bucket();
        let slot = (bid % 12) as usize;
        let prev = self.bucket_ids[slot].load(Ordering::Relaxed);
        if prev != bid {
            self.bucket_ids[slot].store(bid, Ordering::Relaxed);
            self.bucket_bytes[slot].store(bytes as u64, Ordering::Relaxed);
        } else {
            self.bucket_bytes[slot].fetch_add(bytes as u64, Ordering::Relaxed);
        }
    }

    fn current_bps(&self) -> u64 {
        let now = Self::now_bucket();
        let mut sum = 0u64;
        for i in 0..12 {
            let bid = self.bucket_ids[i].load(Ordering::Relaxed);
            if now >= bid && now - bid < 10 {
                sum += self.bucket_bytes[i].load(Ordering::Relaxed);
            }
        }
        sum
    }
}

#[derive(Clone)]
struct StreamMeta {
    final_url: String,
    total_size: u64,
    content_type: String,
    probe_head: Bytes,
    updated_at: Instant,
}

struct LruChunkStore {
    order: VecDeque<String>,
    map: HashMap<String, Bytes>,
}

impl LruChunkStore {
    fn new() -> Self {
        Self {
            order: VecDeque::new(),
            map: HashMap::new(),
        }
    }

    fn get(&mut self, key: &str) -> Option<Bytes> {
        let val = self.map.get(key)?.clone();
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_string());
        Some(val)
    }

    fn insert(&mut self, key: String, val: Bytes, max_entries: usize) {
        if self.map.contains_key(&key) {
            self.order.retain(|k| k != &key);
        }
        self.map.insert(key.clone(), val);
        self.order.push_back(key);
        while self.map.len() > max_entries {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            } else {
                break;
            }
        }
    }
}

#[derive(Clone)]
struct HlsPlan {
    id: String,
    segments: Vec<String>,
    ua: String,
    referer: Option<String>,
    origin: Option<String>,
    cookie: Option<String>,
    hosts: Option<String>,
    strip_ts: bool,
    is_cloud: bool,
}

#[derive(Clone)]
struct CachedHlsSeg {
    bytes: Bytes,
    content_type: String,
    final_url: String,
}

struct HlsCacheStore {
    plans: VecDeque<(String, HlsPlan)>,
    seg_order: VecDeque<String>,
    segs: HashMap<String, CachedHlsSeg>,
    in_flight: HashMap<String, Arc<Notify>>,
    total_bytes: usize,
    max_cache_bytes: usize,
}

impl HlsCacheStore {
    fn new(max_cache_bytes: usize) -> Self {
        Self {
            plans: VecDeque::new(),
            seg_order: VecDeque::new(),
            segs: HashMap::new(),
            in_flight: HashMap::new(),
            total_bytes: 0,
            max_cache_bytes,
        }
    }

    fn put_plan(&mut self, plan: HlsPlan) {
        self.plans.retain(|(id, _)| id != &plan.id);
        while self.plans.len() >= 8 {
            if let Some((old_id, _)) = self.plans.pop_front() {
                self.evict_behind(&old_id, usize::MAX);
            }
        }
        self.plans.push_back((plan.id.clone(), plan));
    }

    fn get_plan(&self, id: &str) -> Option<HlsPlan> {
        self.plans
            .iter()
            .find(|(pid, _)| pid == id)
            .map(|(_, p)| p.clone())
    }

    fn get_seg(&self, key: &str) -> Option<CachedHlsSeg> {
        self.segs.get(key).cloned()
    }

    fn put_seg(&mut self, key: String, seg: CachedHlsSeg) {
        if let Some(prev) = self.segs.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
            self.seg_order.retain(|k| k != &key);
        }
        self.total_bytes += seg.bytes.len();
        self.segs.insert(key.clone(), seg);
        self.seg_order.push_back(key);
        while self.total_bytes > self.max_cache_bytes && self.segs.len() > 1 {
            if let Some(oldest) = self.seg_order.pop_front() {
                if let Some(removed) = self.segs.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
                }
            } else {
                break;
            }
        }
    }

    fn evict_behind(&mut self, plan_id: &str, keep_from: usize) {
        let prefix = format!("{}::", plan_id);
        let to_remove: Vec<String> = self
            .segs
            .keys()
            .filter(|k| {
                if let Some(rest) = k.strip_prefix(&prefix) {
                    rest.parse::<usize>().map(|s| s < keep_from).unwrap_or(false)
                } else {
                    false
                }
            })
            .cloned()
            .collect();
        for k in to_remove {
            if let Some(removed) = self.segs.remove(&k) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
            }
            self.seg_order.retain(|x| x != &k);
        }
    }
}

#[derive(Clone)]
pub struct ProxyState {
    pub profile: ProxyProfileConfig,
    pub follow_client: reqwest::Client,
    pub fresh_client: reqwest::Client,
    pub manual_client: reqwest::Client,
    meter: Arc<ThroughputMeter>,
    meta_cache: Arc<Mutex<HashMap<String, StreamMeta>>>,
    range_cache: Arc<Mutex<LruChunkStore>>,
    hls_store: Arc<Mutex<HlsCacheStore>>,
    hls_sem: Arc<Semaphore>,
}

impl ProxyState {
    pub fn stats(&self) -> ProxyStats {
        ProxyStats {
            bps: self.meter.current_bps(),
            active_workers: self.meter.active_workers.load(Ordering::Relaxed),
        }
    }
}

pub struct ProxyHandle {
    pub port: u16,
    pub profile: ProxyProfile,
    state: Arc<ProxyState>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl ProxyHandle {
    pub fn stats(&self) -> ProxyStats {
        self.state.stats()
    }

    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for ProxyHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ProxyQuery {
    pub url: Option<String>,
    pub ua: Option<String>,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub cookie: Option<String>,
    pub hosts: Option<String>,
    pub strip_ts: Option<String>,
    pub media: Option<String>,
    pub live: Option<String>,
    pub cloud: Option<String>,
    pub stats: Option<String>,
    pub hls_plan: Option<String>,
    pub hls_seq: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct HlsPlanPayload {
    segments: Vec<String>,
    ua: Option<String>,
    referer: Option<String>,
    origin: Option<String>,
    cookie: Option<String>,
    hosts: Option<String>,
    #[serde(rename = "stripTs", default)]
    strip_ts: bool,
    #[serde(rename = "isCloud", default)]
    is_cloud: bool,
}

pub fn strip_disguised_ts_header(chunk: &[u8]) -> (&[u8], bool) {
    if chunk.len() < 4 {
        return (chunk, false);
    }
    if chunk[0] == 0x47 && (chunk.len() < 189 || chunk[188] == 0x47) {
        return (chunk, false);
    }
    if &chunk[0..4] == b"#EXT" {
        return (chunk, false);
    }
    if chunk.len() >= 8 {
        let box_tag = &chunk[4..8];
        if box_tag == b"ftyp"
            || box_tag == b"styp"
            || box_tag == b"moof"
            || box_tag == b"sidx"
            || box_tag == b"moov"
        {
            return (chunk, false);
        }
    }
    if chunk.len() >= 377 {
        let max_scan = std::cmp::min(chunk.len() - 377, 65536);
        for i in 1..=max_scan {
            if chunk[i] == 0x47 && chunk[i + 188] == 0x47 && chunk[i + 376] == 0x47 {
                return (&chunk[i..], true);
            }
        }
    } else if chunk.len() >= 189 {
        for i in 1..=(chunk.len() - 189) {
            if chunk[i] == 0x47 && chunk[i + 188] == 0x47 {
                return (&chunk[i..], true);
            }
        }
    }
    (chunk, false)
}

fn cors_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
    h.insert(
        "access-control-allow-methods",
        HeaderValue::from_static("GET, HEAD, POST, PUT, OPTIONS"),
    );
    h.insert(
        "access-control-allow-headers",
        HeaderValue::from_static(
            "Content-Type, Range, X-TVBox-UA, X-TVBox-Referer, X-TVBox-Origin, X-TVBox-Cookie, X-TVBox-Extra-Headers, X-TVBox-Hosts, X-TVBox-Target, X-TVBox-Capture-Cookies, X-TVBox-Netdisk",
        ),
    );
    h.insert(
        "access-control-expose-headers",
        HeaderValue::from_static(
            "Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag, X-Final-Url, X-Upstream-Status, X-TVBox-Set-Cookie, X-TVBox-Accel",
        ),
    );
    h
}

pub fn apply_hosts_override(raw_url: &str, hosts_rule: Option<&str>) -> (String, Option<String>) {
    let Some(rules_str) = hosts_rule else {
        return (raw_url.to_string(), None);
    };
    let Ok(mut parsed) = Url::parse(raw_url) else {
        return (raw_url.to_string(), None);
    };
    if parsed.scheme().eq_ignore_ascii_case("https") {
        return (raw_url.to_string(), None);
    }
    let Some(cur_host) = parsed.host_str().map(|s| s.to_ascii_lowercase()) else {
        return (raw_url.to_string(), None);
    };

    for entry in rules_str.split(',') {
        if let Some((src, dst)) = entry.trim().split_once('=') {
            if src.trim().eq_ignore_ascii_case(&cur_host) && !dst.trim().is_empty() {
                let orig = parsed.host_str().map(|h| match parsed.port() {
                    Some(p) => format!("{}:{}", h, p),
                    None => h.to_string(),
                });
                if parsed.set_host(Some(dst.trim())).is_ok() {
                    return (parsed.to_string(), orig);
                }
            }
        }
    }
    (raw_url.to_string(), None)
}

fn merge_cookie_str(jar: &mut BTreeMap<String, String>, raw: &str) {
    for part in raw.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if !key.is_empty() && !val.is_empty() {
                jar.insert(key.to_string(), val.to_string());
            }
        }
    }
}

fn serialize_cookie_jar(jar: &BTreeMap<String, String>) -> String {
    jar.iter()
        .map(|(k, v)| format!("{}={}", k, v))
        .collect::<Vec<_>>()
        .join("; ")
}

fn parse_content_range_total(val: &str) -> Option<u64> {
    let lower = val.trim().to_ascii_lowercase();
    let rest = lower.strip_prefix("bytes")?.trim();
    let (_, total_str) = rest.split_once('/')?;
    let total = total_str.trim().parse::<u64>().ok()?;
    if total > 0 {
        Some(total)
    } else {
        None
    }
}

fn parse_client_range(range_hdr: Option<&str>, total_size: u64) -> Option<(StatusCode, u64, u64)> {
    let Some(raw) = range_hdr else {
        return Some((StatusCode::OK, 0, total_size - 1));
    };
    let trimmed = raw.trim();
    if !trimmed.to_ascii_lowercase().starts_with("bytes=") {
        return Some((StatusCode::OK, 0, total_size - 1));
    }
    let spec = trimmed[6..].split(',').next()?.trim();
    let (left, right) = spec.split_once('-')?;
    let left = left.trim();
    let right = right.trim();
    if left.is_empty() && !right.is_empty() {
        let suffix = right.parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_size.saturating_sub(suffix);
        return Some((StatusCode::PARTIAL_CONTENT, start, total_size - 1));
    }
    let start = left.parse::<u64>().ok()?;
    let end = if right.is_empty() {
        total_size - 1
    } else {
        std::cmp::min(right.parse::<u64>().ok()?, total_size - 1)
    };
    if start >= total_size || start > end {
        return None;
    }
    Some((StatusCode::PARTIAL_CONTENT, start, end))
}

#[derive(Clone)]
struct BinaryReqContext {
    ua: String,
    referer: Option<String>,
    origin: Option<String>,
    cookie: Option<String>,
    hosts: Option<String>,
    is_cloud: bool,
    extra: BTreeMap<String, String>,
}

fn is_throttled_cloud_text(val: &str) -> bool {
    let lower = val.to_ascii_lowercase();
    lower.contains("quark.cn")
        || lower.contains("quark.com")
        || lower.contains("uc.cn")
        || lower.contains("uczzd.cn")
        || lower.contains("ucweb.com")
        || lower.contains("baidupcs.com")
        || lower.contains("pcs.baidu.com")
        || lower.contains("pan.baidu.com")
        || lower.contains("bcebos.com")
        || lower.contains("alipan.com")
        || lower.contains("aliyundrive.com")
        || lower.contains("aliyundrive.net")
        || lower.contains("alicloudccp.com")
        || lower.contains("123pan.com")
        || lower.contains("123pan.cn")
        || lower.contains("123684.com")
        || lower.contains("123684.cn")
        || lower.contains("123865.com")
        || lower.contains("123865.cn")
        || lower.contains("123912.com")
        || lower.contains("123912.cn")
        || lower.contains("123592.com")
        || lower.contains("cjjd19.com")
}

fn is_cloud_netdisk_stream(
    orig_url: &str,
    final_url: &str,
    ctx: &BinaryReqContext,
) -> bool {
    ctx.is_cloud
        || is_throttled_cloud_text(orig_url)
        || is_throttled_cloud_text(final_url)
        || ctx.referer.as_deref().map(is_throttled_cloud_text).unwrap_or(false)
        || ctx.origin.as_deref().map(is_throttled_cloud_text).unwrap_or(false)
        || ctx.ua.to_ascii_lowercase().contains("quark-cloud-drive")
}

pub fn infer_media_content_type(
    upstream_ct: Option<&str>,
    target_url: &str,
    final_url: &str,
    content_disposition: Option<&str>,
    head_bytes: &[u8],
) -> String {
    if let Some(ct_raw) = upstream_ct {
        let base = ct_raw.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if base == "video/mkv" {
            return "video/x-matroska".to_string();
        }
        if (base.starts_with("video/") || base.starts_with("audio/"))
            && base != "video/octet-stream"
        {
            return ct_raw.trim().to_string();
        }
    }

    // 1) Magic-byte container sniffing (essential when netdisk CDNs serve application/octet-stream)
    if head_bytes.len() >= 12 && &head_bytes[4..8] == b"ftyp" {
        if &head_bytes[8..12] == b"qt  " {
            return "video/quicktime".to_string();
        }
        return "video/mp4".to_string();
    }
    if head_bytes.len() >= 4 && head_bytes[0..4] == [0x1A, 0x45, 0xDF, 0xA3] {
        let scan_end = std::cmp::min(head_bytes.len(), 64);
        if head_bytes[..scan_end]
            .windows(4)
            .any(|w| w.eq_ignore_ascii_case(b"webm"))
        {
            return "video/webm".to_string();
        }
        return "video/x-matroska".to_string();
    }
    if head_bytes.len() >= 3 && &head_bytes[0..3] == b"FLV" {
        return "video/x-flv".to_string();
    }
    if head_bytes.len() >= 189 && head_bytes[0] == 0x47 && head_bytes[188] == 0x47 {
        return "video/mp2t".to_string();
    }

    // 2) Extension hint from Content-Disposition or target/final URL path/query
    for candidate in [content_disposition.unwrap_or(""), final_url, target_url] {
        let lower = candidate.to_ascii_lowercase();
        if lower.contains(".mp4") || lower.contains(".m4v") {
            return "video/mp4".to_string();
        }
        if lower.contains(".mkv") {
            return "video/x-matroska".to_string();
        }
        if lower.contains(".mov") {
            return "video/quicktime".to_string();
        }
        if lower.contains(".webm") {
            return "video/webm".to_string();
        }
        if lower.contains(".flv") {
            return "video/x-flv".to_string();
        }
        if lower.contains(".ts") {
            return "video/mp2t".to_string();
        }
    }

    upstream_ct
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "application/octet-stream".to_string())
}

fn build_binary_get_request(
    client: &reqwest::Client,
    connect_url: &str,
    orig_host: Option<String>,
    range_val: &str,
    ctx: &BinaryReqContext,
) -> reqwest::RequestBuilder {
    let mut b = client
        .get(connect_url)
        .timeout(UPSTREAM_REQUEST_TIMEOUT)
        .header("User-Agent", &ctx.ua)
        .header("Accept", "*/*")
        .header("Accept-Encoding", "identity")
        .header("Range", range_val);
    if let Some(ref rf) = ctx.referer {
        b = b.header("Referer", rf);
    }
    if let Some(ref og) = ctx.origin {
        b = b.header("Origin", og);
    }
    if let Some(ref ck) = ctx.cookie {
        b = b.header("Cookie", ck);
    }
    if let Some(oh) = orig_host {
        b = b.header("Host", oh);
    }
    for (hk, hv) in &ctx.extra {
        if !hk.eq_ignore_ascii_case("host") && !hk.eq_ignore_ascii_case("content-length") {
            b = b.header(hk.as_str(), hv.as_str());
        }
    }
    b
}

async fn read_response_metered_with_progress(
    res: reqwest::Response,
    meter: Arc<ThroughputMeter>,
    started_at: Instant,
    last_progress_ms: Option<&Arc<AtomicU64>>,
) -> Result<Bytes, String> {
    let _worker_guard = ActiveWorkerGuard::new(meter.clone());
    let mut stream = res.bytes_stream();
    let mut buf = Vec::new();
    while let Some(item) = stream.next().await {
        match item {
            Ok(chunk) => {
                if !chunk.is_empty() {
                    meter.record(chunk.len());
                    if let Some(p) = last_progress_ms {
                        p.store(started_at.elapsed().as_millis() as u64, Ordering::Relaxed);
                    }
                    buf.extend_from_slice(&chunk);
                }
            }
            Err(e) => {
                return Err(e.to_string());
            }
        }
    }
    Ok(Bytes::from(buf))
}

async fn read_response_metered(
    res: reqwest::Response,
    meter: Arc<ThroughputMeter>,
) -> Result<Bytes, String> {
    read_response_metered_with_progress(res, meter, Instant::now(), None).await
}

async fn fetch_range_chunk_tauri(
    state: Arc<ProxyState>,
    stream_key: String,
    final_url: String,
    orig_url: String,
    total_size: u64,
    chunk_idx: u64,
    ctx: BinaryReqContext,
    force_fresh_socket: bool,
    prefer_orig_url: bool,
    started_at: Instant,
    last_progress_ms: Option<Arc<AtomicU64>>,
    throttled_keepalive: Option<Arc<AtomicBool>>,
) -> Result<Bytes, String> {
    let chunk_key = format!("{}::{}", stream_key, chunk_idx);
    if !force_fresh_socket {
        if let Ok(mut guard) = state.range_cache.lock() {
            if let Some(hit) = guard.get(&chunk_key) {
                return Ok(hit);
            }
        }
    }

    let c_start = chunk_idx * RANGE_CHUNK_SIZE;
    let c_end = std::cmp::min(total_size - 1, c_start + RANGE_CHUNK_SIZE - 1);
    let expected = (c_end - c_start + 1) as usize;
    let range_val = format!("bytes={}-{}", c_start, c_end);

    for attempt in 0..4 {
        let target = if prefer_orig_url {
            if attempt == 0 {
                &orig_url
            } else {
                &final_url
            }
        } else if attempt == 0 {
            &final_url
        } else {
            &orig_url
        };
        let Ok(norm) = tvbox_core::url_norm::normalize_url(target) else {
            continue;
        };
        let (connect_url, orig_host) = apply_hosts_override(&norm, ctx.hosts.as_deref());
        // Rotate onto fresh non-pooled HTTP/1.1 TCP sockets when hedging, retrying, or when a
        // cloud CDN has been observed throttling keep-alive sockets (escaping per-socket limit_rate).
        let use_fresh = force_fresh_socket
            || attempt > 0
            || throttled_keepalive
                .as_ref()
                .map(|flag| flag.load(Ordering::Relaxed))
                .unwrap_or(false);
        let client = if use_fresh {
            &state.fresh_client
        } else {
            &state.follow_client
        };
        let mut b = build_binary_get_request(client, &connect_url, orig_host, &range_val, &ctx);
        if use_fresh {
            b = b.header("Connection", "close");
        }
        let req_started = Instant::now();
        if let Ok(res) = b.send().await {
            let code = res.status().as_u16();
            if matches!(code, 401 | 403 | 404 | 410 | 412) {
                if attempt == 0 && final_url != orig_url {
                    if let Ok(mut g) = state.meta_cache.lock() {
                        g.remove(&stream_key);
                    }
                    continue;
                }
                return Err(format!("Upstream HTTP {} for chunk {}", code, chunk_idx));
            }
            if matches!(code, 429 | 502 | 503 | 504) {
                let delay_ms = match attempt {
                    0 => 250,
                    1 => 500,
                    _ => 900,
                };
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                continue;
            }
            if code == 206 || (code == 200 && c_start == 0 && total_size <= RANGE_CHUNK_SIZE) {
                if let Some(ref p) = last_progress_ms {
                    p.store(started_at.elapsed().as_millis() as u64, Ordering::Relaxed);
                }
                if let Ok(raw) = read_response_metered_with_progress(
                    res,
                    state.meter.clone(),
                    started_at,
                    last_progress_ms.as_ref(),
                )
                .await
                {
                    if raw.len() >= expected {
                        if let Some(ref flag) = throttled_keepalive {
                            let elapsed_ms = req_started.elapsed().as_millis() as u64;
                            if expected >= (RANGE_CHUNK_SIZE as usize / 2)
                                && elapsed_ms >= CLOUD_SLOW_CHUNK_THRESHOLD_MS
                            {
                                flag.store(true, Ordering::Relaxed);
                            } else if elapsed_ms <= 350 {
                                flag.store(false, Ordering::Relaxed);
                            }
                        }
                        let exact = raw.slice(0..expected);
                        if let Ok(mut guard) = state.range_cache.lock() {
                            guard.insert(
                                chunk_key,
                                exact.clone(),
                                state.profile.max_range_cache_chunks,
                            );
                        }
                        return Ok(exact);
                    }
                }
            }
        }
    }
    Err(format!("Failed fetching Range chunk {}", chunk_idx))
}

async fn fetch_hls_seg_tauri(
    state: Arc<ProxyState>,
    plan: HlsPlan,
    seq: usize,
) -> Result<CachedHlsSeg, String> {
    let seg_key = format!("{}::{}", plan.id, seq);

    // Coalesce with any already-running background lookahead fetch for the same segment
    let waiter = {
        let mut guard = state.hls_store.lock().map_err(|_| "hls lock poisoned".to_string())?;
        if let Some(hit) = guard.get_seg(&seg_key) {
            return Ok(hit);
        }
        if let Some(existing_notify) = guard.in_flight.get(&seg_key) {
            Some(existing_notify.clone())
        } else {
            let n = Arc::new(Notify::new());
            guard.in_flight.insert(seg_key.clone(), n);
            None
        }
    };

    if let Some(notify) = waiter {
        let _ = tokio::time::timeout(UPSTREAM_REQUEST_TIMEOUT, notify.notified()).await;
        if let Ok(guard) = state.hls_store.lock() {
            if let Some(hit) = guard.get_seg(&seg_key) {
                return Ok(hit);
            }
        }
        // Previous waiter's fetch failed; claim slot and retry directly below
        let mut guard = state.hls_store.lock().map_err(|_| "hls lock poisoned".to_string())?;
        if let Some(hit) = guard.get_seg(&seg_key) {
            return Ok(hit);
        }
        guard
            .in_flight
            .entry(seg_key.clone())
            .or_insert_with(|| Arc::new(Notify::new()));
    }

    let notify_arc = state
        .hls_store
        .lock()
        .ok()
        .and_then(|g| g.in_flight.get(&seg_key).cloned())
        .unwrap_or_else(|| Arc::new(Notify::new()));
    let _in_flight_guard = HlsInFlightGuard {
        store: state.hls_store.clone(),
        key: seg_key.clone(),
        notify: notify_arc,
    };

    let Some(raw_url) = plan.segments.get(seq) else {
        return Err("Segment out of range".to_string());
    };
    let norm = tvbox_core::url_norm::normalize_url(raw_url)?;
    let (connect_url, orig_host) = apply_hosts_override(&norm, plan.hosts.as_deref());

    let mut last_err = String::from("Failed fetching HLS segment");
    for attempt in 0..3 {
        let client = if attempt == 0 {
            &state.follow_client
        } else {
            &state.fresh_client
        };
        let mut b = client
            .get(&connect_url)
            .timeout(UPSTREAM_REQUEST_TIMEOUT)
            .header("User-Agent", &plan.ua)
            .header("Accept", "*/*")
            .header("Accept-Encoding", "identity");
        if attempt > 0 {
            b = b.header("Connection", "close");
        }
        if let Some(ref rf) = plan.referer {
            b = b.header("Referer", rf);
        }
        if let Some(ref og) = plan.origin {
            b = b.header("Origin", og);
        }
        if let Some(ref ck) = plan.cookie {
            b = b.header("Cookie", ck);
        }
        if let Some(ref oh) = orig_host {
            b = b.header("Host", oh.as_str());
        }

        match b.send().await {
            Ok(res) => {
                let code = res.status().as_u16();
                if matches!(code, 429 | 502 | 503 | 504) && attempt < 2 {
                    last_err = format!("HTTP {}", code);
                    tokio::time::sleep(Duration::from_millis(200 * (attempt as u64 + 1))).await;
                    continue;
                }
                if !res.status().is_success() {
                    return Err(format!("HTTP {}", code));
                }
                let final_url = res.url().to_string();
                let mut ct = res
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("video/mp2t")
                    .to_string();

                match read_response_metered(res, state.meter.clone()).await {
                    Ok(full) => {
                        let out_bytes = if plan.strip_ts {
                            let (sliced, did_strip) = strip_disguised_ts_header(&full);
                            if did_strip {
                                ct = "video/mp2t".to_string();
                                Bytes::copy_from_slice(sliced)
                            } else {
                                if sliced.first() == Some(&0x47)
                                    && ct.to_ascii_lowercase().starts_with("image/")
                                {
                                    ct = "video/mp2t".to_string();
                                }
                                full
                            }
                        } else {
                            full
                        };

                        let entry = CachedHlsSeg {
                            bytes: out_bytes,
                            content_type: ct,
                            final_url,
                        };
                        if let Ok(mut guard) = state.hls_store.lock() {
                            guard.put_seg(seg_key, entry.clone());
                        }
                        return Ok(entry);
                    }
                    Err(e) => {
                        last_err = e;
                    }
                }
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(150 * (attempt as u64 + 1))).await;
        }
    }
    Err(last_err)
}

struct HlsInFlightGuard {
    store: Arc<Mutex<HlsCacheStore>>,
    key: String,
    notify: Arc<Notify>,
}

impl Drop for HlsInFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut g) = self.store.lock() {
            g.in_flight.remove(&self.key);
        }
        self.notify.notify_waiters();
    }
}

fn spawn_hls_lookahead_tauri(state: Arc<ProxyState>, plan_id: String, cursor: usize) {
    let plan_opt = state
        .hls_store
        .lock()
        .ok()
        .and_then(|mut g| {
            g.evict_behind(&plan_id, cursor.saturating_sub(2));
            g.get_plan(&plan_id)
        });
    let Some(plan) = plan_opt else {
        return;
    };
    let is_throttled_cloud = plan.is_cloud
        || plan
            .segments
            .first()
            .map(|u| is_throttled_cloud_text(u))
            .unwrap_or(false)
        || plan
            .referer
            .as_deref()
            .map(is_throttled_cloud_text)
            .unwrap_or(false)
        || plan
            .origin
            .as_deref()
            .map(is_throttled_cloud_text)
            .unwrap_or(false)
        || plan.ua.to_ascii_lowercase().contains("quark-cloud-drive");
    let lookahead = if is_throttled_cloud {
        state.profile.hls_lookahead_cloud
    } else {
        state.profile.hls_lookahead_std
    };
    let end = std::cmp::min(plan.segments.len(), cursor + lookahead);
    for seq in cursor..end {
        let seg_key = format!("{}::{}", plan.id, seq);
        let should_spawn = state
            .hls_store
            .lock()
            .ok()
            .map(|g| g.get_seg(&seg_key).is_none() && !g.in_flight.contains_key(&seg_key))
            .unwrap_or(false);
        if !should_spawn {
            continue;
        }
        let st = state.clone();
        let pl = plan.clone();
        tokio::spawn(async move {
            let Ok(_permit) = st.hls_sem.acquire().await else {
                return;
            };
            let _ = fetch_hls_seg_tauri(st.clone(), pl, seq).await;
        });
    }
}

async fn serve_direct_small_range_tauri(
    state: Arc<ProxyState>,
    stream_key: &str,
    meta: &StreamMeta,
    orig_url: &str,
    out_status: StatusCode,
    req_start: u64,
    req_end: u64,
    ctx: &BinaryReqContext,
) -> Option<Response> {
    let content_len = req_end - req_start + 1;
    let range_val = format!("bytes={}-{}", req_start, req_end);

    let mut chosen_res: Option<reqwest::Response> = None;
    for attempt in 0..2 {
        let target = if attempt == 0 {
            meta.final_url.as_str()
        } else {
            orig_url
        };
        let Ok(norm) = tvbox_core::url_norm::normalize_url(target) else {
            continue;
        };
        let (connect_url, orig_host) = apply_hosts_override(&norm, ctx.hosts.as_deref());
        let b = build_binary_get_request(
            &state.follow_client,
            &connect_url,
            orig_host,
            &range_val,
            ctx,
        );
        if let Ok(res) = b.send().await {
            let code = res.status().as_u16();
            if matches!(code, 401 | 403 | 404 | 410 | 412) {
                if attempt == 0 && meta.final_url != orig_url {
                    if let Ok(mut g) = state.meta_cache.lock() {
                        g.remove(stream_key);
                    }
                    continue;
                }
                let st = StatusCode::from_u16(code).unwrap_or(StatusCode::FORBIDDEN);
                return Some((st, cors_headers()).into_response());
            }
            if code == 206 || (code == 200 && req_start == 0 && content_len == meta.total_size) {
                chosen_res = Some(res);
                break;
            }
        }
    }

    let up_res = chosen_res?;
    let mut out_headers = cors_headers();
    if let Ok(hv) = HeaderValue::from_str(&meta.content_type) {
        out_headers.insert("content-type", hv);
    }
    out_headers.insert("accept-ranges", HeaderValue::from_static("bytes"));
    if let Ok(hv) = HeaderValue::from_str(&content_len.to_string()) {
        out_headers.insert("content-length", hv);
    }
    if out_status == StatusCode::PARTIAL_CONTENT {
        if let Ok(hv) = HeaderValue::from_str(&format!(
            "bytes {}-{}/{}",
            req_start, req_end, meta.total_size
        )) {
            out_headers.insert("content-range", hv);
        }
    }
    if let Ok(hv) = HeaderValue::from_str(up_res.url().as_str()) {
        out_headers.insert("x-final-url", hv);
    }
    out_headers.insert("x-tvbox-accel", HeaderValue::from_static("direct-probe"));

    let meter = state.meter.clone();
    let worker_guard = ActiveWorkerGuard::new(meter.clone());
    let up_stream = up_res.bytes_stream();
    let body_stream = stream::unfold(
        (up_stream, content_len, meter, worker_guard),
        |(mut s, remaining, meter, guard)| async move {
            if remaining == 0 {
                return None;
            }
            match s.next().await {
                Some(Ok(chunk)) => {
                    meter.record(chunk.len());
                    let take = std::cmp::min(remaining as usize, chunk.len());
                    let out = if take == chunk.len() {
                        chunk
                    } else {
                        chunk.slice(0..take)
                    };
                    Some((Ok::<Bytes, std::io::Error>(out), (s, remaining - take as u64, meter, guard)))
                }
                Some(Err(e)) => Some((
                    Err(std::io::Error::new(std::io::ErrorKind::Other, e.to_string())),
                    (s, 0, meter, guard),
                )),
                None => None,
            }
        },
    );
    Some((out_status, out_headers, Body::from_stream(body_stream)).into_response())
}

async fn try_parallel_media_range_tauri(
    state: Arc<ProxyState>,
    method: &Method,
    normalized_target: &str,
    range_hdr: Option<&str>,
    ctx: BinaryReqContext,
) -> Option<Response> {
    let stream_key = format!(
        "{}|{}|{}",
        normalized_target,
        ctx.cookie.as_deref().unwrap_or(""),
        ctx.referer.as_deref().unwrap_or("")
    );

    let mut cached_meta = state.meta_cache.lock().ok().and_then(|mut g| {
        if let Some(m) = g.get(&stream_key) {
            if m.updated_at.elapsed() <= STREAM_META_TTL {
                return Some(m.clone());
            }
        }
        g.remove(&stream_key);
        None
    });

    if cached_meta.is_none() {
        let (connect_url, orig_host) =
            apply_hosts_override(normalized_target, ctx.hosts.as_deref());
        let range_val = format!("bytes=0-{}", RANGE_PROBE_BYTES - 1);
        let mut probe_res_opt = None;
        for probe_try in 0..2 {
            let client = if probe_try == 0 {
                &state.follow_client
            } else {
                &state.fresh_client
            };
            let mut b = build_binary_get_request(
                client,
                &connect_url,
                orig_host.clone(),
                &range_val,
                &ctx,
            );
            if probe_try > 0 {
                b = b.header("Connection", "close");
            }
            if let Ok(res) = b.send().await {
                probe_res_opt = Some(res);
                break;
            }
        }

        let probe_res = probe_res_opt?;
        let code = probe_res.status().as_u16();
        if matches!(code, 401 | 403 | 404 | 410 | 412 | 451) {
            let st = StatusCode::from_u16(code).unwrap_or(StatusCode::FORBIDDEN);
            return Some((st, cors_headers()).into_response());
        }
        let upstream_ct = probe_res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let content_disp = probe_res
            .headers()
            .get("content-disposition")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let total_opt = if code == 206 {
            probe_res
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range_total)
        } else {
            None
        };

        let Some(total_size) = total_opt else {
            return None;
        };
        if upstream_ct
            .as_deref()
            .map(|s| s.to_ascii_lowercase().contains("mpegurl"))
            .unwrap_or(false)
        {
            return None;
        }
        let final_url = probe_res.url().to_string();
        let probe_buf = read_response_metered(probe_res, state.meter.clone()).await.ok()?;
        if probe_buf.is_empty() || probe_buf.starts_with(b"#EXTM3U") {
            return None;
        }
        let inferred_ct = infer_media_content_type(
            upstream_ct.as_deref(),
            normalized_target,
            &final_url,
            content_disp.as_deref(),
            &probe_buf,
        );
        let expected_probe = std::cmp::min(total_size, RANGE_PROBE_BYTES) as usize;
        let probe_head = if probe_buf.len() > expected_probe {
            probe_buf.slice(0..expected_probe)
        } else {
            probe_buf
        };
        if total_size <= RANGE_PROBE_BYTES && probe_head.len() >= total_size as usize {
            if let Ok(mut g) = state.range_cache.lock() {
                g.insert(
                    format!("{}::0", stream_key),
                    probe_head.slice(0..total_size as usize),
                    state.profile.max_range_cache_chunks,
                );
            }
        }
        let meta = StreamMeta {
            final_url,
            total_size,
            content_type: inferred_ct,
            probe_head,
            updated_at: Instant::now(),
        };
        if let Ok(mut g) = state.meta_cache.lock() {
            g.insert(stream_key.clone(), meta.clone());
        }
        cached_meta = Some(meta);
    }

    let meta = cached_meta?;
    let Some((out_status, req_start, req_end)) = parse_client_range(range_hdr, meta.total_size)
    else {
        let mut h = cors_headers();
        if let Ok(hv) = HeaderValue::from_str(&format!("bytes */{}", meta.total_size)) {
            h.insert("content-range", hv);
        }
        return Some((StatusCode::RANGE_NOT_SATISFIABLE, h).into_response());
    };

    let content_len = req_end - req_start + 1;
    let mut out_headers = cors_headers();
    if let Ok(hv) = HeaderValue::from_str(&meta.content_type) {
        out_headers.insert("content-type", hv);
    }
    out_headers.insert("accept-ranges", HeaderValue::from_static("bytes"));
    if let Ok(hv) = HeaderValue::from_str(&content_len.to_string()) {
        out_headers.insert("content-length", hv);
    }
    if out_status == StatusCode::PARTIAL_CONTENT {
        if let Ok(hv) = HeaderValue::from_str(&format!(
            "bytes {}-{}/{}",
            req_start, req_end, meta.total_size
        )) {
            out_headers.insert("content-range", hv);
        }
    }
    if let Ok(hv) = HeaderValue::from_str(&meta.final_url) {
        out_headers.insert("x-final-url", hv);
    }

    if method == Method::HEAD {
        out_headers.insert("x-tvbox-accel", HeaderValue::from_static("meta-head"));
        return Some((out_status, out_headers).into_response());
    }

    // Fast Path 1: Instant zero-latency response for probes already captured in probe_head
    // (e.g. AVFoundation `bytes=0-1`, `bytes=0-65535`, MKV EBML header reads)
    if req_end < meta.probe_head.len() as u64 {
        out_headers.insert("x-tvbox-accel", HeaderValue::from_static("probe-cache"));
        let slice = meta
            .probe_head
            .slice(req_start as usize..(req_end as usize + 1));
        return Some((out_status, out_headers, slice).into_response());
    }

    let is_cloud = is_cloud_netdisk_stream(normalized_target, &meta.final_url, &ctx);
    let small_direct_limit = if is_cloud {
        RANGE_CLOUD_SMALL_DIRECT_MAX_BYTES
    } else {
        RANGE_SMALL_DIRECT_MAX_BYTES
    };

    // Fast Path 2: Small metadata probes (e.g. EOF `moov` atom or MKV `Cues` reads)
    // bypass multi-worker fanout via a direct low-latency single Range request.
    if content_len <= small_direct_limit {
        return serve_direct_small_range_tauri(
            state,
            &stream_key,
            &meta,
            normalized_target,
            out_status,
            req_start,
            req_end,
            &ctx,
        )
        .await;
    }

    // Fast Path 3: Adaptive multi-socket HTTP/1.1 Range streamer (up to 24x on throttled cloud netdisks
    // like Quark/UC/Baidu, 12x on standard hosts) with decoupled lookahead, straggler hedging onto
    // fresh TCP sockets, downstream backpressure via `tx.reserve().await`, and instant abort on drop.
    let cfg = state.profile;
    let (init_workers, ramp_workers, max_workers, extra_lookahead, hedge_delay, accel_label) =
        if is_cloud {
            (
                cfg.cloud_initial_workers,
                cfg.cloud_ramp_workers,
                cfg.cloud_parallel_workers,
                cfg.cloud_extra_lookahead,
                cfg.cloud_hedge_delay,
                cfg.cloud_accel_label,
            )
        } else {
            (
                cfg.std_initial_workers,
                cfg.std_ramp_workers,
                cfg.std_parallel_workers,
                0usize,
                cfg.default_hedge_delay,
                cfg.std_accel_label,
            )
        };
    out_headers.insert("x-tvbox-accel", HeaderValue::from_static(accel_label));
    let channel_cap = if is_cloud {
        RANGE_CHANNEL_CAPACITY_CLOUD
    } else {
        RANGE_CHANNEL_CAPACITY_STD
    };
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(channel_cap);
    let orig_url = normalized_target.to_string();
    tokio::spawn(async move {
        let mut stream_start = req_start;
        let mut delivered_chunks: usize = 0;

        // Flush cached probe_head immediately so byte 0 (`ftyp` / EBML) reaches player in < 1ms
        if stream_start < meta.probe_head.len() as u64 {
            let head_end = std::cmp::min(meta.probe_head.len() as u64, req_end + 1) as usize;
            let head_slice = meta.probe_head.slice(stream_start as usize..head_end);
            if !head_slice.is_empty() {
                if tx.send(Ok(head_slice)).await.is_err() {
                    return;
                }
            }
            stream_start = head_end as u64;
            if stream_start > req_end {
                return;
            }
        }

        let first_chunk = stream_start / RANGE_CHUNK_SIZE;
        let last_chunk = req_end / RANGE_CHUNK_SIZE;
        let mut next_dispatch = first_chunk;
        let mut window = WindowGuard::new();
        let worker_sem = Arc::new(Semaphore::new(max_workers));
        let throttled_keepalive = if is_cloud {
            Some(Arc::new(AtomicBool::new(false)))
        } else {
            None
        };

        for cursor in first_chunk..=last_chunk {
            if tx.is_closed() {
                break;
            }

            // Enforce downstream backpressure: pause dispatching once consumer stops draining
            let permit = match tx.reserve().await {
                Ok(p) => p,
                Err(_) => break,
            };

            let target_workers = if delivered_chunks == 0 {
                init_workers
            } else if delivered_chunks == 1 {
                ramp_workers
            } else {
                max_workers
            };
            let lookahead_span = if delivered_chunks >= 2 {
                target_workers + extra_lookahead
            } else {
                target_workers
            };

            while window.tasks.len() < lookahead_span
                && next_dispatch <= last_chunk
                && next_dispatch < cursor + lookahead_span as u64
            {
                let idx = next_dispatch;
                next_dispatch += 1;
                let st = state.clone();
                let sk = stream_key.clone();
                let fu = meta.final_url.clone();
                let ou = orig_url.clone();
                let ts = meta.total_size;
                let c = ctx.clone();
                let sem = worker_sem.clone();
                let started_at = Instant::now();
                let progress_ms = Arc::new(AtomicU64::new(0));
                let progress_clone = progress_ms.clone();
                let tk_clone = throttled_keepalive.clone();
                window.tasks.insert(
                    idx,
                    WindowTaskEntry {
                        started_at,
                        last_progress_ms: progress_ms,
                        handle: tokio::spawn(async move {
                            let _sem_permit = sem
                                .acquire_owned()
                                .await
                                .map_err(|_| "semaphore closed".to_string())?;
                            fetch_range_chunk_tauri(
                                st,
                                sk,
                                fu,
                                ou,
                                ts,
                                idx,
                                c,
                                false,
                                false,
                                started_at,
                                Some(progress_clone),
                                tk_clone,
                            )
                            .await
                        }),
                    },
                );
            }

            let Some(mut entry) = window.tasks.remove(&cursor) else {
                break;
            };

            let chunk_bytes = {
                // Wait for cursor chunk while checking for true socket stalls (>=1.8s idle) or
                // excessive tail latency (>=hedge_delay), avoiding premature hedging of healthy sockets.
                let mut first_outcome: Option<Result<Result<Bytes, String>, tokio::task::JoinError>> =
                    None;
                let mut check_interval = tokio::time::interval(Duration::from_millis(250));
                check_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                let _ = check_interval.tick().await;
                loop {
                    tokio::select! {
                        biased;
                        _ = tx.closed() => {
                            entry.handle.abort();
                            break;
                        }
                        join_res = &mut entry.handle => {
                            first_outcome = Some(join_res);
                            break;
                        }
                        _ = check_interval.tick() => {
                            let elapsed_ms = entry.started_at.elapsed().as_millis() as u64;
                            let last_ms = entry.last_progress_ms.load(Ordering::Relaxed);
                            let idle_ms = elapsed_ms.saturating_sub(last_ms);
                            if elapsed_ms >= hedge_delay.as_millis() as u64
                                || (is_cloud && elapsed_ms >= STALL_HEDGE_IDLE_MS && idle_ms >= STALL_HEDGE_IDLE_MS)
                            {
                                break;
                            }
                        }
                    }
                }

                if tx.is_closed() {
                    break;
                }

                match first_outcome {
                    Some(Ok(Ok(bytes))) => bytes,
                    Some(_) => {
                        permit.send(Err(std::io::Error::new(
                            std::io::ErrorKind::UnexpectedEof,
                            format!("Failed fetching Range chunk {}", cursor),
                        )));
                        break;
                    }
                    None => {
                        // Head-of-line chunk stalled or crawled on a throttled edge node.
                        // Race a hedged duplicate on a fresh TCP socket via orig_url so 302 can pick a faster edge IP.
                        let hedge_started = Instant::now();
                        let mut hedge_handle = tokio::spawn(fetch_range_chunk_tauri(
                            state.clone(),
                            stream_key.clone(),
                            meta.final_url.clone(),
                            orig_url.clone(),
                            meta.total_size,
                            cursor,
                            ctx.clone(),
                            true,
                            true,
                            hedge_started,
                            None,
                            None,
                        ));
                        let raced = tokio::select! {
                            biased;
                            _ = tx.closed() => {
                                entry.handle.abort();
                                hedge_handle.abort();
                                break;
                            }
                            res1 = &mut entry.handle => match res1 {
                                Ok(Ok(bytes)) => {
                                    hedge_handle.abort();
                                    Ok(Ok(bytes))
                                }
                                _ => hedge_handle.await,
                            },
                            res2 = &mut hedge_handle => match res2 {
                                Ok(Ok(bytes)) => {
                                    entry.handle.abort();
                                    Ok(Ok(bytes))
                                }
                                _ => entry.handle.await,
                            },
                        };
                        match raced {
                            Ok(Ok(bytes)) => bytes,
                            _ => {
                                permit.send(Err(std::io::Error::new(
                                    std::io::ErrorKind::UnexpectedEof,
                                    format!("Failed fetching Range chunk {}", cursor),
                                )));
                                break;
                            }
                        }
                    }
                }
            };

            let chunk_global_start = cursor * RANGE_CHUNK_SIZE;
            let slice_start = stream_start.saturating_sub(chunk_global_start) as usize;
            let slice_end = std::cmp::min(
                chunk_bytes.len(),
                (req_end - chunk_global_start + 1) as usize,
            );
            if slice_end > slice_start {
                permit.send(Ok(chunk_bytes.slice(slice_start..slice_end)));
                delivered_chunks += 1;
            }
        }
        // `window` drops here, aborting any remaining workers immediately
    });

    let body_stream = stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });
    Some((out_status, out_headers, Body::from_stream(body_stream)).into_response())
}

async fn proxy_handler(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<ProxyQuery>,
    body_bytes: Bytes,
) -> Response {
    let base_cors = cors_headers();
    if method == Method::OPTIONS {
        return (StatusCode::NO_CONTENT, base_cors).into_response();
    }

    if query.stats.as_deref() == Some("1") {
        let mut h = base_cors;
        h.insert("content-type", HeaderValue::from_static("application/json"));
        let payload = format!(
            r#"{{"bps":{},"activeWorkers":{}}}"#,
            state.meter.current_bps(),
            state.meter.active_workers.load(Ordering::Relaxed)
        );
        return (StatusCode::OK, h, payload).into_response();
    }

    let raw_target = query
        .url
        .clone()
        .or_else(|| {
            headers
                .get("x-tvbox-target")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string())
        })
        .unwrap_or_default();

    if method == Method::POST && query.hls_plan.is_some() && raw_target.is_empty() {
        let plan_id = query.hls_plan.unwrap_or_default();
        if let Ok(payload) = serde_json::from_slice::<HlsPlanPayload>(&body_bytes) {
            if payload.segments.len() >= 2 {
                let plan = HlsPlan {
                    id: plan_id.clone(),
                    segments: payload.segments.into_iter().take(6000).collect(),
                    ua: payload.ua.unwrap_or_else(|| "okhttp/3.15".to_string()),
                    referer: payload.referer,
                    origin: payload.origin,
                    cookie: payload.cookie,
                    hosts: payload.hosts,
                    strip_ts: payload.strip_ts,
                    is_cloud: payload.is_cloud,
                };
                if let Ok(mut guard) = state.hls_store.lock() {
                    guard.put_plan(plan);
                }
                spawn_hls_lookahead_tauri(state.clone(), plan_id, 0);
            }
        }
        return (StatusCode::NO_CONTENT, base_cors).into_response();
    }

    let Ok(normalized_target) = tvbox_core::url_norm::normalize_url(&raw_target) else {
        return (
            StatusCode::BAD_REQUEST,
            base_cors,
            r#"{"error":"Invalid target URL"}"#,
        )
            .into_response();
    };

    let header_str = |name: &str| -> Option<String> {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
    };

    let custom_ua = header_str("x-tvbox-ua")
        .or(query.ua)
        .unwrap_or_else(|| "okhttp/3.15".to_string());
    let custom_referer = header_str("x-tvbox-referer").or(query.referer);
    let custom_origin = header_str("x-tvbox-origin").or(query.origin);
    let custom_cookie = header_str("x-tvbox-cookie").or(query.cookie);
    let extra_headers_json = header_str("x-tvbox-extra-headers");
    let hosts_rule = header_str("x-tvbox-hosts").or(query.hosts);
    let capture_cookies = header_str("x-tvbox-capture-cookies").as_deref() == Some("1");
    let strip_ts = query.strip_ts.as_deref() == Some("1");
    let is_live = query.live.as_deref() == Some("1");
    let is_cloud = query.cloud.as_deref() == Some("1");
    let is_media = !is_live && (query.media.as_deref() == Some("1") || strip_ts || is_cloud);
    let accept_hdr = header_str("accept").unwrap_or_else(|| "*/*".to_string());
    let range_hdr = header_str("range");
    let content_type_hdr = header_str("content-type");

    let parsed_extra_headers: BTreeMap<String, String> = extra_headers_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();

    // Fast Path A: Multi-Worker HLS Prefetch Cache (supports libmpv/FFmpeg `Range: bytes=0-` and byte-range reads!)
    if method == Method::GET || method == Method::HEAD {
        if let (Some(ref plan_id), Some(seq)) = (&query.hls_plan, query.hls_seq) {
            let matched_plan = state
                .hls_store
                .lock()
                .ok()
                .and_then(|g| g.get_plan(plan_id))
                .filter(|p| p.segments.get(seq).map(|u| u == &raw_target).unwrap_or(false));
            if let Some(plan) = matched_plan {
                spawn_hls_lookahead_tauri(state.clone(), plan_id.clone(), seq + 1);
                if let Ok(seg) = fetch_hls_seg_tauri(state.clone(), plan, seq).await {
                    let total_len = seg.bytes.len() as u64;
                    let mut h = cors_headers();
                    if let Ok(hv) = HeaderValue::from_str(&seg.content_type) {
                        h.insert("content-type", hv);
                    }
                    h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    if let Ok(hv) = HeaderValue::from_str(&seg.final_url) {
                        h.insert("x-final-url", hv);
                    }
                    h.insert("x-tvbox-accel", HeaderValue::from_static("hls-prefetch-adaptive"));

                    if total_len == 0 {
                        h.insert("content-length", HeaderValue::from_static("0"));
                        return (StatusCode::OK, h, Bytes::new()).into_response();
                    }

                    let Some((out_status, req_start, req_end)) =
                        parse_client_range(range_hdr.as_deref(), total_len)
                    else {
                        if let Ok(hv) = HeaderValue::from_str(&format!("bytes */{}", total_len)) {
                            h.insert("content-range", hv);
                        }
                        return (StatusCode::RANGE_NOT_SATISFIABLE, h).into_response();
                    };
                    let slice_len = req_end - req_start + 1;
                    if let Ok(hv) = HeaderValue::from_str(&slice_len.to_string()) {
                        h.insert("content-length", hv);
                    }
                    if out_status == StatusCode::PARTIAL_CONTENT {
                        if let Ok(hv) = HeaderValue::from_str(&format!(
                            "bytes {}-{}/{}",
                            req_start, req_end, total_len
                        )) {
                            h.insert("content-range", hv);
                        }
                    }
                    if method == Method::HEAD {
                        return (out_status, h).into_response();
                    }
                    let body_slice = if req_start == 0 && req_end + 1 == total_len {
                        seg.bytes
                    } else {
                        seg.bytes.slice(req_start as usize..(req_end as usize + 1))
                    };
                    return (out_status, h, body_slice).into_response();
                }
            }
        }
    }

    // Fast Path B: Adaptive Multi-Socket HTTP/1.1 Range Chunk Streamer (up to 32x on Cloud Netdisks)
    if (method == Method::GET || method == Method::HEAD)
        && is_media
        && !strip_ts
        && !capture_cookies
        && query.hls_plan.is_none()
    {
        let ctx = BinaryReqContext {
            ua: custom_ua.clone(),
            referer: custom_referer.clone(),
            origin: custom_origin.clone(),
            cookie: custom_cookie.clone(),
            hosts: hosts_rule.clone(),
            is_cloud,
            extra: parsed_extra_headers.clone(),
        };
        if let Some(accel_resp) = try_parallel_media_range_tauri(
            state.clone(),
            &method,
            &normalized_target,
            range_hdr.as_deref(),
            ctx,
        )
        .await
        {
            return accel_resp;
        }
    }

    let mut cookie_jar = BTreeMap::new();
    if let Some(ref ck) = custom_cookie {
        merge_cookie_str(&mut cookie_jar, ck);
    }

    let mut current_url = normalized_target;
    let mut current_method = match method.as_str() {
        "HEAD" => reqwest::Method::HEAD,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        _ => reqwest::Method::GET,
    };

    let max_hops = if capture_cookies { 6 } else { 1 };
    let active_client = if capture_cookies {
        &state.manual_client
    } else {
        &state.follow_client
    };

    let mut last_res: Option<reqwest::Response> = None;

    for hop in 0..max_hops {
        let (connect_url, orig_host) =
            apply_hosts_override(&current_url, hosts_rule.as_deref());

        let mut builder = active_client
            .request(current_method.clone(), &connect_url)
            .header("User-Agent", &custom_ua)
            .header("Accept", &accept_hdr);

        if is_media || is_live {
            builder = builder.header("Accept-Encoding", "identity");
        }
        if let Some(ref rf) = custom_referer {
            builder = builder.header("Referer", rf);
        }
        if let Some(ref og) = custom_origin {
            builder = builder.header("Origin", og);
        }
        if !cookie_jar.is_empty() {
            builder = builder.header("Cookie", serialize_cookie_jar(&cookie_jar));
        }
        if let Some(oh) = orig_host {
            builder = builder.header("Host", oh);
        }
        if hop == 0 {
            if let Some(ref rg) = range_hdr {
                builder = builder.header("Range", rg);
            }
        }
        for (hk, hv) in &parsed_extra_headers {
            if !hk.eq_ignore_ascii_case("host") && !hk.eq_ignore_ascii_case("content-length") {
                builder = builder.header(hk.as_str(), hv.as_str());
            }
        }
        if matches!(current_method, reqwest::Method::POST | reqwest::Method::PUT) {
            if let Some(ref ct) = content_type_hdr {
                let extra_has_ct = parsed_extra_headers
                    .keys()
                    .any(|k| k.eq_ignore_ascii_case("content-type"));
                if !extra_has_ct {
                    builder = builder.header("Content-Type", ct);
                }
            }
            builder = builder.body(body_bytes.to_vec());
        }

        match builder.send().await {
            Ok(up_res) => {
                for val in up_res.headers().get_all("set-cookie").iter() {
                    if let Ok(line) = val.to_str() {
                        if let Some(first_pair) = line.split(';').next() {
                            if let Some((k, v)) = first_pair.split_once('=') {
                                let key = k.trim();
                                let value = v.trim();
                                if !key.is_empty() {
                                    if line.to_ascii_lowercase().contains("max-age=0")
                                        || value.is_empty()
                                    {
                                        cookie_jar.remove(key);
                                    } else {
                                        cookie_jar.insert(key.to_string(), value.to_string());
                                    }
                                }
                            }
                        }
                    }
                }

                let code = up_res.status().as_u16();
                if capture_cookies && matches!(code, 301 | 302 | 303 | 307 | 308) {
                    if let Some(loc) = up_res
                        .headers()
                        .get("location")
                        .and_then(|v| v.to_str().ok())
                    {
                        if let Ok(base_parsed) = Url::parse(&current_url) {
                            if let Ok(next_parsed) = base_parsed.join(loc) {
                                current_url = next_parsed.to_string();
                                if code == 303
                                    || (code == 302 && current_method == reqwest::Method::POST)
                                {
                                    current_method = reqwest::Method::GET;
                                }
                                last_res = Some(up_res);
                                continue;
                            }
                        }
                    }
                }

                last_res = Some(up_res);
                break;
            }
            Err(e) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    cors_headers(),
                    format!(r#"{{"error":"{}"}}"#, e),
                )
                    .into_response();
            }
        }
    }

    let Some(up_res) = last_res else {
        return (
            StatusCode::BAD_GATEWAY,
            cors_headers(),
            r#"{"error":"Empty upstream response"}"#,
        )
            .into_response();
    };

    let status = StatusCode::from_u16(up_res.status().as_u16()).unwrap_or(StatusCode::OK);
    let mut out_headers = cors_headers();
    for key in [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
    ] {
        if let Some(val) = up_res.headers().get(key) {
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(key.as_bytes()),
                HeaderValue::from_bytes(val.as_bytes()),
            ) {
                out_headers.insert(hn, hv);
            }
        }
    }
    if let Ok(hv) = HeaderValue::from_str(&status.as_u16().to_string()) {
        out_headers.insert("x-upstream-status", hv);
    }
    if is_media {
        let upstream_ct = up_res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok());
        let content_disp = up_res
            .headers()
            .get("content-disposition")
            .and_then(|v| v.to_str().ok());
        let inferred = infer_media_content_type(
            upstream_ct,
            &raw_target,
            up_res.url().as_str(),
            content_disp,
            &[],
        );
        if let Ok(hv) = HeaderValue::from_str(&inferred) {
            out_headers.insert("content-type", hv);
        }
    }
    if !cookie_jar.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&serialize_cookie_jar(&cookie_jar)) {
            out_headers.insert("x-tvbox-set-cookie", hv);
        }
    }
    if let Ok(hv) = HeaderValue::from_str(up_res.url().as_str()) {
        out_headers.insert("x-final-url", hv);
    }

    if strip_ts && (status == StatusCode::OK || status == StatusCode::PARTIAL_CONTENT) {
        return match read_response_metered(up_res, state.meter.clone()).await {
            Ok(full_bytes) => {
                let (sliced, did_strip) = strip_disguised_ts_header(&full_bytes);
                if did_strip {
                    out_headers.remove("content-length");
                    out_headers.insert("content-type", HeaderValue::from_static("video/mp2t"));
                } else if sliced.first() == Some(&0x47) {
                    out_headers.insert("content-type", HeaderValue::from_static("video/mp2t"));
                }
                let owned = Bytes::copy_from_slice(sliced);
                (status, out_headers, owned).into_response()
            }
            Err(e) => (
                StatusCode::BAD_GATEWAY,
                out_headers,
                format!("Failed reading TS segment: {}", e),
            )
                .into_response(),
        };
    }

    let final_upstream_url = up_res.url().as_str().to_string();
    let upstream_ct_lower = up_res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let content_len_opt = up_res
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok());
    let target_lower = raw_target.to_ascii_lowercase();
    let final_lower = final_upstream_url.to_ascii_lowercase();
    let could_be_m3u8 = status == StatusCode::OK
        && method == Method::GET
        && (is_live || is_media)
        && !strip_ts
        && (upstream_ct_lower.contains("mpegurl")
            || upstream_ct_lower.contains("m3u8")
            || target_lower.contains(".m3u8")
            || final_lower.contains(".m3u8")
            || (is_live && content_len_opt.map(|n| n <= 524_288).unwrap_or(true)));

    if could_be_m3u8 {
        let mut raw_stream = up_res.bytes_stream();
        let mut first_chunk: Option<Bytes> = None;
        while let Some(next_item) = raw_stream.next().await {
            match next_item {
                Ok(b) if b.is_empty() => continue,
                Ok(b) => {
                    first_chunk = Some(b);
                    break;
                }
                Err(e) => {
                    return (
                        StatusCode::BAD_GATEWAY,
                        out_headers,
                        format!("Failed reading stream head: {}", e),
                    )
                        .into_response();
                }
            }
        }

        if let Some(head_bytes) = first_chunk {
            if looks_like_m3u8_prefix(&head_bytes) {
                let mut full_buf = head_bytes.to_vec();
                while full_buf.len() < 2 * 1024 * 1024 {
                    match raw_stream.next().await {
                        Some(Ok(chunk)) => full_buf.extend_from_slice(&chunk),
                        Some(Err(_)) | None => break,
                    }
                }
                let raw_playlist = String::from_utf8_lossy(&full_buf);
                let req_host = headers
                    .get("host")
                    .and_then(|v| v.to_str().ok())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("127.0.0.1");
                let proxy_origin = format!("http://{}", req_host);
                let rewrite_opts = ProxyUrlOptions {
                    ua: Some(custom_ua.clone()),
                    referer: custom_referer.clone(),
                    origin: custom_origin.clone(),
                    cookie: if cookie_jar.is_empty() {
                        None
                    } else {
                        Some(serialize_cookie_jar(&cookie_jar))
                    },
                    hosts: hosts_rule.clone(),
                    is_media_stream: is_media,
                    is_live_stream: is_live,
                    is_cloud_netdisk: is_cloud,
                    strip_ts: false,
                };
                let rewritten = rewrite_m3u8_for_local_proxy(
                    &raw_playlist,
                    &final_upstream_url,
                    &proxy_origin,
                    &rewrite_opts,
                );
                out_headers.remove("content-length");
                out_headers.insert(
                    "content-type",
                    HeaderValue::from_static("application/vnd.apple.mpegurl; charset=utf-8"),
                );
                return (status, out_headers, rewritten).into_response();
            }

            // Not an M3U8 playlist (e.g. raw MPEG-TS or FLV live stream): stream immediately!
            let meter = state.meter.clone();
            let worker_guard = if is_media {
                Some(ActiveWorkerGuard::new(meter.clone()))
            } else {
                None
            };
            if is_media {
                meter.record(head_bytes.len());
            }
            let head_once = stream::once(async move { Ok::<Bytes, reqwest::Error>(head_bytes) });
            let tail = stream::unfold(
                (raw_stream, meter, worker_guard),
                move |(mut s, meter, guard)| async move {
                    match s.next().await {
                        Some(res) => {
                            if let Ok(ref b) = res {
                                if is_media {
                                    meter.record(b.len());
                                }
                            }
                            Some((res, (s, meter, guard)))
                        }
                        None => None,
                    }
                },
            );
            let body = Body::from_stream(head_once.chain(tail));
            return (status, out_headers, body).into_response();
        }
        return (status, out_headers, Bytes::new()).into_response();
    }

    let meter = state.meter.clone();
    let worker_guard = if is_media {
        Some(ActiveWorkerGuard::new(meter.clone()))
    } else {
        None
    };
    let metered_stream = stream::unfold(
        (up_res.bytes_stream(), meter, worker_guard),
        move |(mut s, meter, guard)| async move {
            match s.next().await {
                Some(res) => {
                    if let Ok(ref b) = res {
                        if is_media {
                            meter.record(b.len());
                        }
                    }
                    Some((res, (s, meter, guard)))
                }
                None => None,
            }
        },
    );
    let body = Body::from_stream(metered_stream);
    (status, out_headers, body).into_response()
}

/// Custom DNS resolver that prioritizes IPv4 addresses ahead of IPv6 while retaining
/// IPv6 addresses as fallback so IPv6-only IPTV streams continue to work without stalling
/// dual-stack Cloudflare/CDN hosts on blackholed IPv6 routes.
#[derive(Debug, Default, Clone)]
pub struct Ipv4FirstDnsResolver;

pub fn sort_addrs_ipv4_first(mut addrs: Vec<SocketAddr>) -> Vec<SocketAddr> {
    addrs.sort_by_key(|addr| if addr.is_ipv4() { 0u8 } else { 1u8 });
    addrs
}

impl Resolve for Ipv4FirstDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?
                .collect();
            let sorted = sort_addrs_ipv4_first(addrs);
            let iter: Addrs = Box::new(sorted.into_iter());
            Ok(iter)
        })
    }
}

pub fn create_proxy_router() -> Result<(Router, Arc<ProxyState>), String> {
    create_proxy_router_with_profile(ProxyProfile::Desktop)
}

pub fn create_proxy_router_with_profile(
    profile: ProxyProfile,
) -> Result<(Router, Arc<ProxyState>), String> {
    let cfg = profile.config();
    let dns = Arc::new(Ipv4FirstDnsResolver);
    let follow_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns.clone())
        .connect_timeout(Duration::from_secs(12))
        .tcp_nodelay(true)
        .tcp_keepalive(Duration::from_secs(30))
        .pool_max_idle_per_host(cfg.pool_max_idle_per_host)
        .pool_idle_timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::limited(8))
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let fresh_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns.clone())
        .connect_timeout(Duration::from_secs(12))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::limited(8))
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build fresh HTTP client: {}", e))?;

    let manual_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns)
        .connect_timeout(Duration::from_secs(12))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .redirect(reqwest::redirect::Policy::none())
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build manual HTTP client: {}", e))?;

    let state = Arc::new(ProxyState {
        profile: cfg,
        follow_client,
        fresh_client,
        manual_client,
        meter: Arc::new(ThroughputMeter::new()),
        meta_cache: Arc::new(Mutex::new(HashMap::new())),
        range_cache: Arc::new(Mutex::new(LruChunkStore::new())),
        hls_store: Arc::new(Mutex::new(HlsCacheStore::new(cfg.max_hls_cache_bytes))),
        hls_sem: Arc::new(Semaphore::new(cfg.hls_prefetch_concurrency)),
    });
    let app = Router::new()
        .route("/api/proxy", any(proxy_handler))
        .with_state(state.clone());
    Ok((app, state))
}

pub async fn spawn_local_proxy_with_profile(
    profile: ProxyProfile,
) -> Result<ProxyHandle, String> {
    let (app, state) = create_proxy_router_with_profile(profile)?;

    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|e| format!("Failed to bind localhost proxy: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    let (tx, rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            })
            .await;
    });

    Ok(ProxyHandle {
        port,
        profile,
        state,
        shutdown_tx: Some(tx),
    })
}

pub async fn spawn_local_proxy() -> Result<u16, String> {
    let (app, _state) = create_proxy_router_with_profile(ProxyProfile::Desktop)?;

    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|e| format!("Failed to bind localhost proxy: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::Notify;

    #[test]
    fn test_hosts_override_preserves_original_host() {
        let norm = tvbox_core::url_norm::normalize_url("http://www.饭太硬.cc/tv").unwrap();
        let (rw2, orig2) =
            apply_hosts_override(&norm, Some("www.xn--sss604efuw.cc=cmcc.vvvv.ee"));
        assert!(rw2.contains("cmcc.vvvv.ee/tv"));
        assert_eq!(orig2.as_deref(), Some("www.xn--sss604efuw.cc"));
    }

    #[test]
    fn test_parse_client_range_and_content_range() {
        assert_eq!(
            parse_content_range_total("bytes 0-2097151/15000000000"),
            Some(15_000_000_000)
        );
        assert_eq!(
            parse_client_range(Some("bytes=1048576-"), 10_000_000),
            Some((StatusCode::PARTIAL_CONTENT, 1_048_576, 9_999_999))
        );
        assert_eq!(
            parse_client_range(Some("bytes=-65536"), 10_000_000),
            Some((StatusCode::PARTIAL_CONTENT, 10_000_000 - 65536, 9_999_999))
        );
        assert_eq!(parse_client_range(None, 5_000_000), Some((StatusCode::OK, 0, 4_999_999)));
    }

    #[test]
    fn test_infer_media_content_type_from_magic_bytes_and_url() {
        let mp4_head = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00";
        assert_eq!(
            infer_media_content_type(
                Some("application/octet-stream"),
                "https://dl.quark.cn/download?fid=123",
                "https://cdn.quark.cn/blob",
                None,
                mp4_head,
            ),
            "video/mp4"
        );

        let mkv_head = [0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x82, 0x88, b'm', b'a', b't', b'r'];
        assert_eq!(
            infer_media_content_type(
                Some("application/octet-stream"),
                "https://dl.quark.cn/download?fid=456",
                "https://cdn.quark.cn/blob",
                None,
                &mkv_head,
            ),
            "video/x-matroska"
        );

        assert_eq!(
            infer_media_content_type(
                Some("application/octet-stream"),
                "https://dl.quark.cn/movie.mp4?token=abc",
                "https://cdn.quark.cn/blob",
                None,
                &[],
            ),
            "video/mp4"
        );
    }

    #[derive(Clone)]
    struct MockUpstreamState {
        data: Arc<Vec<u8>>,
        content_type: String,
        requests_seen: Arc<AtomicUsize>,
        recorded_ranges: Arc<Mutex<Vec<String>>>,
        stall_from_offset: Option<u64>,
        stall_gate: Arc<Notify>,
    }

    async fn mock_upstream_handler(
        State(st): State<MockUpstreamState>,
        headers: HeaderMap,
    ) -> Response {
        st.requests_seen.fetch_add(1, Ordering::SeqCst);
        let range_str = headers
            .get("range")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        if let Ok(mut g) = st.recorded_ranges.lock() {
            g.push(range_str.clone());
        }

        let total = st.data.len() as u64;
        let Some((status, start, end)) = parse_client_range(
            if range_str.is_empty() {
                None
            } else {
                Some(range_str.as_str())
            },
            total,
        ) else {
            return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
        };

        let mut out_h = HeaderMap::new();
        out_h.insert(
            "content-type",
            HeaderValue::from_str(&st.content_type).unwrap(),
        );
        out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
        let len = end - start + 1;
        out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
        if status == StatusCode::PARTIAL_CONTENT {
            out_h.insert(
                "content-range",
                HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, total)).unwrap(),
            );
        }

        if let Some(stall_offset) = st.stall_from_offset {
            if start >= stall_offset {
                let data = st.data.clone();
                let gate = st.stall_gate.clone();
                let body_stream = stream::once(async move {
                    gate.notified().await;
                    Ok::<Bytes, std::io::Error>(Bytes::copy_from_slice(
                        &data[start as usize..=end as usize],
                    ))
                });
                return (status, out_h, Body::from_stream(body_stream)).into_response();
            }
        }

        let slice = Bytes::copy_from_slice(&st.data[start as usize..=end as usize]);
        (status, out_h, slice).into_response()
    }

    async fn spawn_test_pair(
        data: Vec<u8>,
        content_type: &str,
        stall_from_offset: Option<u64>,
    ) -> (u16, u16, MockUpstreamState, Arc<ProxyState>) {
        let up_state = MockUpstreamState {
            data: Arc::new(data),
            content_type: content_type.to_string(),
            requests_seen: Arc::new(AtomicUsize::new(0)),
            recorded_ranges: Arc::new(Mutex::new(Vec::new())),
            stall_from_offset,
            stall_gate: Arc::new(Notify::new()),
        };
        let up_app = Router::new()
            .route("/media.bin", any(mock_upstream_handler))
            .with_state(up_state.clone());
        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, up_app).await;
        });

        let (proxy_app, proxy_state) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        (up_port, proxy_port, up_state, proxy_state)
    }

    fn make_fake_mp4_payload(size: usize) -> Vec<u8> {
        let mut buf = vec![0u8; size];
        buf[0..12].copy_from_slice(b"\x00\x00\x00\x18ftypisom");
        for (i, b) in buf.iter_mut().enumerate().skip(12) {
            *b = ((i * 31 + 7) & 0xff) as u8;
        }
        buf
    }

    #[tokio::test]
    async fn test_small_range_probes_bypass_fanout_and_return_exact_206_and_mp4_mime() {
        let total_size = 10 * 1024 * 1024; // 10 MiB fake MP4 served as application/octet-stream
        let payload = make_fake_mp4_payload(total_size);
        let (up_port, proxy_port, up_state, _proxy_state) =
            spawn_test_pair(payload.clone(), "application/octet-stream", None).await;

        let target = format!("http://127.0.0.1:{}/media.bin", up_port);
        let proxy_url = format!(
            "http://127.0.0.1:{}/api/proxy?url={}&media=1",
            proxy_port,
            url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>()
        );
        let client = reqwest::Client::new();

        // 1) AVFoundation initial 2-byte probe `bytes=0-1` -> triggers single 64 KiB meta probe and returns from probe_head
        let res1 = client
            .get(&proxy_url)
            .header("Range", "bytes=0-1")
            .send()
            .await
            .unwrap();
        assert_eq!(res1.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            res1.headers().get("content-type").unwrap().to_str().unwrap(),
            "video/mp4"
        );
        assert_eq!(
            res1.headers().get("content-range").unwrap().to_str().unwrap(),
            format!("bytes 0-1/{}", total_size)
        );
        assert_eq!(
            res1.headers().get("content-length").unwrap().to_str().unwrap(),
            "2"
        );
        assert_eq!(
            res1.headers().get("x-tvbox-accel").unwrap().to_str().unwrap(),
            "probe-cache"
        );
        assert_eq!(res1.bytes().await.unwrap().as_ref(), &payload[0..2]);
        assert_eq!(up_state.requests_seen.load(Ordering::SeqCst), 1);

        // 2) Second probe inside 0..65535 -> 0 additional upstream requests!
        let res2 = client
            .get(&proxy_url)
            .header("Range", "bytes=0-65535")
            .send()
            .await
            .unwrap();
        assert_eq!(res2.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(res2.bytes().await.unwrap().as_ref(), &payload[0..65536]);
        assert_eq!(up_state.requests_seen.load(Ordering::SeqCst), 1);

        // 3) EOF `moov` probe (1 MiB at tail) -> single direct upstream Range request, ZERO chunk fanout!
        let tail_start = total_size - 1024 * 1024;
        let tail_end = total_size - 1;
        let res3 = client
            .get(&proxy_url)
            .header("Range", format!("bytes={}-{}", tail_start, tail_end))
            .send()
            .await
            .unwrap();
        assert_eq!(res3.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            res3.headers().get("content-range").unwrap().to_str().unwrap(),
            format!("bytes {}-{}/{}", tail_start, tail_end, total_size)
        );
        assert_eq!(
            res3.headers().get("x-tvbox-accel").unwrap().to_str().unwrap(),
            "direct-probe"
        );
        assert_eq!(
            res3.bytes().await.unwrap().as_ref(),
            &payload[tail_start..=tail_end]
        );
        // Exactly 1 additional upstream request for the 1 MiB tail probe (no multi-worker burst!)
        assert_eq!(up_state.requests_seen.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn test_large_stream_flushes_first_chunk_with_bounded_backpressure() {
        let total_size = 32 * 1024 * 1024; // 32 MiB (64 chunks of 512 KiB)
        let payload = make_fake_mp4_payload(total_size);
        let (up_port, proxy_port, up_state, proxy_state) =
            spawn_test_pair(payload.clone(), "video/mp4", None).await;

        let target = format!("http://127.0.0.1:{}/media.bin", up_port);
        let proxy_url = format!(
            "http://127.0.0.1:{}/api/proxy?url={}&media=1",
            proxy_port,
            url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>()
        );
        let client = reqwest::Client::new();

        // Open full stream `bytes=0-`, read ONLY the first chunk, then pause consuming!
        let res = client
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            res.headers().get("x-tvbox-accel").unwrap().to_str().unwrap(),
            "bounded-parallel-12x"
        );
        let mut body_stream = res.bytes_stream();
        let first_frame = body_stream.next().await.unwrap().unwrap();
        assert!(!first_frame.is_empty());
        assert_eq!(first_frame.as_ref(), &payload[..first_frame.len()]);

        // Wait for the bounded window + OS loopback socket buffer to settle while consumer is paused
        for _ in 0..16 {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }

        // Backpressure check: must NOT prefetch the 64-chunk file! Workers MUST pause cleanly.
        let reqs_while_paused = up_state.requests_seen.load(Ordering::SeqCst);
        assert!(
            reqs_while_paused <= 28,
            "Runaway prefetch detected while consumer paused: {} upstream requests for 64-chunk file!",
            reqs_while_paused
        );
        // Verify workers stay completely paused (zero additional requests after extra wait)
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(
            up_state.requests_seen.load(Ordering::SeqCst),
            reqs_while_paused,
            "Expected upstream requests to stay paused under backpressure"
        );
        assert_eq!(
            proxy_state.meter.active_workers.load(Ordering::Relaxed),
            0,
            "Expected 0 active workers once bounded window is full and consumer is paused"
        );

        // Now consume the entire 32 MiB stream and verify byte-for-byte integrity!
        let mut received = first_frame.to_vec();
        while let Some(chunk) = body_stream.next().await {
            received.extend_from_slice(&chunk.unwrap());
        }
        assert_eq!(received.len(), total_size);
        assert_eq!(received, payload);
    }

    #[tokio::test]
    async fn test_dropping_stream_aborts_workers_and_clears_active_workers() {
        let total_size = 12 * 1024 * 1024; // 12 MiB
        let payload = make_fake_mp4_payload(total_size);
        // Stall upstream chunks at offset >= 512 KiB so background workers stay actively waiting
        let (up_port, proxy_port, up_state, proxy_state) =
            spawn_test_pair(payload.clone(), "video/mp4", Some(RANGE_CHUNK_SIZE)).await;

        let target = format!("http://127.0.0.1:{}/media.bin", up_port);
        let proxy_url = format!(
            "http://127.0.0.1:{}/api/proxy?url={}&media=1",
            proxy_port,
            url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>()
        );
        let client = reqwest::Client::new();

        let res = client
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        let mut body_stream = res.bytes_stream();

        // Read probe_head + chunk 0 while chunk 1+ workers are stalled upstream
        let first = body_stream.next().await.unwrap().unwrap();
        assert!(!first.is_empty());

        // Wait briefly for chunk 1 worker to be in flight on the stalled upstream
        for _ in 0..20 {
            if proxy_state.meter.active_workers.load(Ordering::Relaxed) > 0 {
                break;
            }
            tokio::task::yield_now().await;
            std::thread::sleep(Duration::from_millis(15));
        }

        // Now drop the HTTP response stream (simulating <video> seek / cancel / close!)
        drop(body_stream);

        // Background workers MUST be aborted promptly and activeWorkers MUST drop back to 0!
        let mut cleared = false;
        for _ in 0..40 {
            if proxy_state.meter.active_workers.load(Ordering::Relaxed) == 0 {
                cleared = true;
                break;
            }
            tokio::task::yield_now().await;
            std::thread::sleep(Duration::from_millis(25));
        }
        // Release any stalled mock server handlers after assertion check so test runtime exits cleanly
        up_state.stall_gate.notify_waiters();

        assert!(
            cleared,
            "Expected active_workers to return to 0 after dropping response stream, still {}",
            proxy_state.meter.active_workers.load(Ordering::Relaxed)
        );

        // Verify /api/proxy?stats=1 also reports activeWorkers == 0
        let stats_url = format!("http://127.0.0.1:{}/api/proxy?stats=1", proxy_port);
        let stats_body = client.get(&stats_url).send().await.unwrap().text().await.unwrap();
        assert!(
            stats_body.contains(r#""activeWorkers":0"#),
            "Unexpected stats payload: {}",
            stats_body
        );
    }

    #[tokio::test]
    async fn test_cloud_netdisk_stream_enables_24x_parallel_and_multiplies_throttled_speed() {
        // Simulate a Quark-like throttled CDN where each single HTTP connection delivers 512 KiB in ~120ms (~4.2 MB/s cap),
        // or ~100ms delay per chunk, proving 24x parallel workers dramatically multiply throughput and verify exact bytes!
        let total_size = 12 * 1024 * 1024; // 12 MiB (24 chunks of 512 KiB)
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));

        let p_clone = payload.clone();
        let max_c = max_concurrent.clone();
        let cur_c = cur_concurrent.clone();

        let throttled_app = Router::new().route(
            "/quark.mkv",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                let max_c = max_c.clone();
                let cur_c = cur_c.clone();
                async move {
                    let range_str = headers
                        .get("range")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let Some((status, start, end)) =
                        parse_client_range(Some(range_str), data.len() as u64)
                    else {
                        return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                    };
                    let len = end - start + 1;
                    // Track concurrency & simulate per-connection throttling (~180ms per 512 KiB chunk)
                    if len > RANGE_PROBE_BYTES {
                        let active = cur_c.fetch_add(1, Ordering::SeqCst) + 1;
                        max_c.fetch_max(active, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(180)).await;
                        cur_c.fetch_sub(1, Ordering::SeqCst);
                    }
                    let mut out_h = HeaderMap::new();
                    out_h.insert("content-type", HeaderValue::from_static("video/x-matroska"));
                    out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                    if status == StatusCode::PARTIAL_CONTENT {
                        out_h.insert(
                            "content-range",
                            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, data.len()))
                                .unwrap(),
                        );
                    }
                    (status, out_h, Bytes::copy_from_slice(&data[start as usize..=end as usize]))
                        .into_response()
                }
            }),
        );

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, throttled_app).await;
        });

        let (proxy_app, _proxy_state) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/quark.mkv", up_port);
        let proxy_url = format!(
            "http://127.0.0.1:{}/api/proxy?url={}&referer={}&media=1",
            proxy_port,
            url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>(),
            url::form_urlencoded::byte_serialize(b"https://pan.quark.cn/").collect::<String>()
        );

        let t0 = Instant::now();
        let client = reqwest::Client::new();
        let res = client
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            res.headers().get("x-tvbox-accel").unwrap().to_str().unwrap(),
            "cloud-parallel-32x"
        );
        let received = res.bytes().await.unwrap();
        let elapsed = t0.elapsed();

        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        // Single-threaded 24 chunks * 180ms = 4320ms; parallel 24x must finish far faster (< 1500ms) with high concurrency!
        assert!(
            max_concurrent.load(Ordering::SeqCst) >= 12,
            "Expected >=12 parallel cloud workers, saw only {}",
            max_concurrent.load(Ordering::SeqCst)
        );
        assert!(
            elapsed < Duration::from_millis(1600),
            "Expected 24x parallel cloud download to complete in <1600ms, took {:?}",
            elapsed
        );
    }

    #[test]
    fn test_proxy_profiles_and_url_builder() {
        assert_eq!(ProxyProfile::Desktop.config().cloud_parallel_workers, 32);
        assert_eq!(ProxyProfile::Desktop.config().cloud_initial_workers, 12);
        assert_eq!(ProxyProfile::Mobile.config().cloud_parallel_workers, 12);
        assert_eq!(ProxyProfile::TvLowMem.config().cloud_parallel_workers, 8);
        assert!(
            ProxyProfile::TvLowMem.config().max_range_cache_chunks
                < ProxyProfile::Mobile.config().max_range_cache_chunks
        );

        let url = build_proxied_url(
            48123,
            "https://dl.quark.cn/movie.mkv",
            &ProxyUrlOptions {
                ua: Some("QuarkPC".to_string()),
                referer: Some("https://pan.quark.cn/".to_string()),
                cookie: Some("__pus=1".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        assert!(url.starts_with("http://127.0.0.1:48123/api/proxy?"));
        assert!(url.contains("url=https%3A%2F%2Fdl.quark.cn%2Fmovie.mkv"));
        assert!(url.contains("media=1"));
        assert!(url.contains("cloud=1"));
        assert!(url.contains("referer=https%3A%2F%2Fpan.quark.cn%2F"));
    }

    #[tokio::test]
    async fn test_hls_prefetch_accelerates_mpv_range_bytes_zero_requests() {
        // Simulates libmpv/FFmpeg sending `Range: bytes=0-` on every HLS segment GET!
        // Previously Fast Path A required `range_hdr.is_none()`, causing 100% cache miss and
        // single-connection synchronous stalls on Quark/UC/Baidu/Ali cloud HLS streams.
        let seg_count = 10usize;
        let seg_size = 64 * 1024usize;
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));
        let fetch_counts = Arc::new(Mutex::new(HashMap::<usize, usize>::new()));

        let mc = max_concurrent.clone();
        let cc = cur_concurrent.clone();
        let fc = fetch_counts.clone();
        let up_app = Router::new().route(
            "/seg/:idx",
            axum::routing::get(move |axum::extract::Path(idx): axum::extract::Path<usize>| {
                let mc = mc.clone();
                let cc = cc.clone();
                let fc = fc.clone();
                async move {
                    *fc.lock().unwrap().entry(idx).or_insert(0) += 1;
                    let active = cc.fetch_add(1, Ordering::SeqCst) + 1;
                    mc.fetch_max(active, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    cc.fetch_sub(1, Ordering::SeqCst);
                    let mut body = vec![(idx as u8).wrapping_add(1); seg_size];
                    body[0] = 0x47;
                    (StatusCode::OK, [("content-type", "video/mp2t")], body)
                }
            }),
        );
        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, up_app).await;
        });

        let (proxy_app, _) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let segments: Vec<String> = (0..seg_count)
            .map(|i| format!("http://127.0.0.1:{}/seg/{}", up_port, i))
            .collect();
        let client = reqwest::Client::new();

        // Register HLS prefetch plan (with isCloud=true)
        let plan_res = client
            .post(format!("http://127.0.0.1:{}/api/proxy?hls_plan=mpv_cloud_plan", proxy_port))
            .json(&serde_json::json!({
                "segments": segments,
                "ua": "Mozilla/5.0",
                "referer": "https://pan.quark.cn/",
                "isCloud": true
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(plan_res.status(), StatusCode::NO_CONTENT);

        // Sequentially fetch all 10 segments with `Range: bytes=0-` (exact libmpv behavior!)
        let t0 = Instant::now();
        for (i, seg_url) in segments.iter().enumerate() {
            let req_url = format!(
                "http://127.0.0.1:{}/api/proxy?url={}&media=1&hls_plan=mpv_cloud_plan&hls_seq={}",
                proxy_port,
                url::form_urlencoded::byte_serialize(seg_url.as_bytes()).collect::<String>(),
                i
            );
            let res = client
                .get(&req_url)
                .header("Range", "bytes=0-")
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(
                res.headers().get("x-tvbox-accel").and_then(|v| v.to_str().ok()),
                Some("hls-prefetch-adaptive")
            );
            assert_eq!(
                res.headers().get("content-range").and_then(|v| v.to_str().ok()),
                Some(format!("bytes 0-{}/{}", seg_size - 1, seg_size).as_str())
            );
            let bytes = res.bytes().await.unwrap();
            assert_eq!(bytes.len(), seg_size);
            assert_eq!(bytes[0], 0x47);
            assert_eq!(bytes[1], (i as u8).wrapping_add(1));
        }
        let elapsed = t0.elapsed();

        // Sequential single-threaded would take 10 * 120ms = 1200ms; parallel prefetch must finish far faster
        // and coalesce in-flight requests so each segment is fetched exactly once!
        assert!(
            max_concurrent.load(Ordering::SeqCst) >= 6,
            "Expected >=6 parallel HLS prefetch workers, saw {}",
            max_concurrent.load(Ordering::SeqCst)
        );
        assert!(
            elapsed < Duration::from_millis(700),
            "Expected parallel prefetched HLS with Range: bytes=0- to finish in <700ms, took {:?}",
            elapsed
        );
        let counts = fetch_counts.lock().unwrap();
        for i in 0..seg_count {
            assert_eq!(
                counts.get(&i).copied().unwrap_or(0),
                1,
                "Expected segment {} to be fetched exactly once via in-flight coalescing",
                i
            );
        }
    }

    #[tokio::test]
    async fn test_proxy_put_body_forwarding_and_etag_passthrough() {
        let seen_method = Arc::new(Mutex::new(String::new()));
        let seen_ct = Arc::new(Mutex::new(String::new()));
        let seen_auth = Arc::new(Mutex::new(String::new()));
        let seen_body = Arc::new(Mutex::new(Vec::<u8>::new()));

        let m_c = seen_method.clone();
        let ct_c = seen_ct.clone();
        let auth_c = seen_auth.clone();
        let body_c = seen_body.clone();

        let oss_app = Router::new().route(
            "/oss-upload",
            any(move |method: Method, headers: HeaderMap, body: Bytes| {
                let m_c = m_c.clone();
                let ct_c = ct_c.clone();
                let auth_c = auth_c.clone();
                let body_c = body_c.clone();
                async move {
                    *m_c.lock().unwrap() = method.as_str().to_string();
                    *ct_c.lock().unwrap() = headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    *auth_c.lock().unwrap() = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    *body_c.lock().unwrap() = body.to_vec();

                    let mut resp_h = HeaderMap::new();
                    resp_h.insert(
                        "etag",
                        HeaderValue::from_static("\"D41D8CD98F00B204E9800998ECF8427E\""),
                    );
                    (StatusCode::OK, resp_h, Bytes::from_static(b"")).into_response()
                }
            }),
        );

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, oss_app).await;
        });

        let (proxy_app, _) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let client = reqwest::Client::new();
        let target = format!("http://127.0.0.1:{}/oss-upload?partNumber=1&uploadId=u1", up_port);
        let proxy_url = format!(
            "http://127.0.0.1:{}/api/proxy?url={}",
            proxy_port,
            url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>()
        );

        // 1) OPTIONS preflight exposes PUT and ETag
        let opt_res = client
            .request(reqwest::Method::OPTIONS, &proxy_url)
            .send()
            .await
            .unwrap();
        assert_eq!(opt_res.status(), StatusCode::NO_CONTENT);
        let allow_methods = opt_res
            .headers()
            .get("access-control-allow-methods")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(allow_methods.contains("PUT"), "allow_methods={}", allow_methods);
        let expose_headers = opt_res
            .headers()
            .get("access-control-expose-headers")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(expose_headers.contains("ETag"), "expose_headers={}", expose_headers);

        // 2) PUT forwards body, Content-Type, extra OSS headers, and passes ETag back
        let payload = br#"{"schemaVersion":2,"groupId":"g1"}"#.to_vec();
        let put_res = client
            .put(&proxy_url)
            .header("Content-Type", "application/json")
            .header(
                "X-TVBox-Extra-Headers",
                r#"{"Authorization":"OSS key:sig","x-oss-date":"Fri, 25 Dec 2026 13:38:34 GMT"}"#,
            )
            .body(payload.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(put_res.status(), StatusCode::OK);
        assert_eq!(
            put_res.headers().get("etag").and_then(|v| v.to_str().ok()),
            Some("\"D41D8CD98F00B204E9800998ECF8427E\"")
        );
        assert_eq!(
            put_res
                .headers()
                .get("x-upstream-status")
                .and_then(|v| v.to_str().ok()),
            Some("200")
        );
        assert_eq!(*seen_method.lock().unwrap(), "PUT");
        assert_eq!(*seen_ct.lock().unwrap(), "application/json");
        assert_eq!(*seen_auth.lock().unwrap(), "OSS key:sig");
        assert_eq!(*seen_body.lock().unwrap(), payload);
    }

    #[tokio::test]
    async fn test_proxy_rewrites_live_m3u8_relative_and_key_uris() {
        let up_app = Router::new()
            .route(
                "/live/cctv1/index.m3u8",
                axum::routing::get(|| async {
                    (
                        StatusCode::OK,
                        [("content-type", "application/vnd.apple.mpegurl")],
                        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-KEY:METHOD=AES-128,URI=\"keys/enc.key\"\n#EXTINF:4.0,\nseg001.ts\n",
                    )
                }),
            )
            .route(
                "/live/cctv1/seg001.ts",
                axum::routing::get(|| async {
                    let mut ts = vec![0u8; 188];
                    ts[0] = 0x47;
                    (StatusCode::OK, [("content-type", "video/mp2t")], ts)
                }),
            );
        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, up_app).await;
        });

        let (proxy_app, _) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/live/cctv1/index.m3u8", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                ua: Some("LiveUA/1.0".to_string()),
                is_live_stream: true,
                ..Default::default()
            },
        );
        let client = reqwest::Client::new();
        let m3u8_res = client.get(&proxy_url).send().await.unwrap();
        assert_eq!(m3u8_res.status(), StatusCode::OK);
        let text = m3u8_res.text().await.unwrap();
        assert!(text.contains(&format!("http://127.0.0.1:{}/api/proxy?", proxy_port)));
        assert!(text.contains("keys%2Fenc.key"));
        assert!(text.contains("seg001.ts"));

        // Follow the rewritten segment line and verify it fetches raw TS bytes cleanly
        let seg_line = text
            .lines()
            .find(|l| l.starts_with("http://") && l.contains("seg001.ts"))
            .expect("rewritten segment line");
        let seg_res = client.get(seg_line).send().await.unwrap();
        assert_eq!(seg_res.status(), StatusCode::OK);
        let seg_bytes = seg_res.bytes().await.unwrap();
        assert_eq!(seg_bytes.len(), 188);
        assert_eq!(seg_bytes[0], 0x47);
    }

    #[test]
    fn sort_addrs_ipv4_first_prioritizes_v4_and_keeps_v6_fallback() {
        let v6_a: SocketAddr = "[2606:4700:3036::ac43:a6d5]:443".parse().unwrap();
        let v6_b: SocketAddr = "[2409:8087::1]:8080".parse().unwrap();
        let v4_a: SocketAddr = "172.67.166.213:443".parse().unwrap();
        let v4_b: SocketAddr = "104.21.41.195:443".parse().unwrap();

        let sorted = sort_addrs_ipv4_first(vec![v6_a, v4_a, v6_b, v4_b]);
        assert_eq!(sorted, vec![v4_a, v4_b, v6_a, v6_b]);

        // IPv6-only IPTV streams are preserved untouched
        let v6_only = sort_addrs_ipv4_first(vec![v6_a, v6_b]);
        assert_eq!(v6_only, vec![v6_a, v6_b]);
    }
}
