use axum::{
    body::{Body, Bytes},
    extract::{Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use futures_util::{stream, StreamExt};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    net::SocketAddr,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, Semaphore},
};
use url::Url;

const RANGE_PROBE_BYTES: u64 = 64 * 1024; // 64 KiB instant cold probe
const RANGE_CHUNK_SIZE: u64 = 512 * 1024; // 512 KiB micro-chunks
const RANGE_PARALLEL_WORKERS: usize = 32; // 32 concurrent Range connections
const RANGE_READAHEAD_CHUNKS: u64 = 128; // 64 MiB sliding read-ahead
const MAX_RANGE_CACHE_CHUNKS: usize = 384; // 192 MiB LRU RAM cache
const STREAM_META_TTL: Duration = Duration::from_secs(600);

const HLS_PREFETCH_CONCURRENCY: usize = 96; // High-concurrency prefetch for throttled cloud HLS
const HLS_LOOKAHEAD_SEGMENTS: usize = 64;
const HLS_LOOKAHEAD_CLOUD_SEGMENTS: usize = 160;
const MAX_HLS_CACHE_BYTES: usize = 256 * 1024 * 1024; // 256 MiB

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
    total_bytes: usize,
}

impl HlsCacheStore {
    fn new() -> Self {
        Self {
            plans: VecDeque::new(),
            seg_order: VecDeque::new(),
            segs: HashMap::new(),
            total_bytes: 0,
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
        while self.total_bytes > MAX_HLS_CACHE_BYTES && self.segs.len() > 1 {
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
    pub follow_client: reqwest::Client,
    pub manual_client: reqwest::Client,
    meter: Arc<ThroughputMeter>,
    meta_cache: Arc<Mutex<HashMap<String, StreamMeta>>>,
    range_cache: Arc<Mutex<LruChunkStore>>,
    hls_store: Arc<Mutex<HlsCacheStore>>,
    hls_sem: Arc<Semaphore>,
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
        HeaderValue::from_static("GET, HEAD, POST, OPTIONS"),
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
            "Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Final-Url, X-Upstream-Status, X-TVBox-Set-Cookie, X-TVBox-Accel",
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
    extra: BTreeMap<String, String>,
}

async fn read_response_metered(
    res: reqwest::Response,
    meter: &ThroughputMeter,
) -> Result<Bytes, String> {
    meter.active_workers.fetch_add(1, Ordering::Relaxed);
    let mut stream = res.bytes_stream();
    let mut buf = Vec::new();
    while let Some(item) = stream.next().await {
        match item {
            Ok(chunk) => {
                meter.record(chunk.len());
                buf.extend_from_slice(&chunk);
            }
            Err(e) => {
                meter.active_workers.fetch_sub(1, Ordering::Relaxed);
                return Err(e.to_string());
            }
        }
    }
    meter.active_workers.fetch_sub(1, Ordering::Relaxed);
    Ok(Bytes::from(buf))
}

async fn fetch_range_chunk_tauri(
    state: Arc<ProxyState>,
    stream_key: String,
    final_url: String,
    orig_url: String,
    total_size: u64,
    chunk_idx: u64,
    ctx: BinaryReqContext,
) -> Result<Bytes, String> {
    let chunk_key = format!("{}::{}", stream_key, chunk_idx);
    if let Ok(mut guard) = state.range_cache.lock() {
        if let Some(hit) = guard.get(&chunk_key) {
            return Ok(hit);
        }
    }

    let c_start = chunk_idx * RANGE_CHUNK_SIZE;
    let c_end = std::cmp::min(total_size - 1, c_start + RANGE_CHUNK_SIZE - 1);
    let expected = (c_end - c_start + 1) as usize;
    let range_val = format!("bytes={}-{}", c_start, c_end);

    for attempt in 0..3 {
        let target = if attempt == 0 { &final_url } else { &orig_url };
        let Ok(norm) = tvbox_core::url_norm::normalize_url(target) else {
            continue;
        };
        let (connect_url, orig_host) = apply_hosts_override(&norm, ctx.hosts.as_deref());
        let mut b = state
            .follow_client
            .get(&connect_url)
            .header("User-Agent", &ctx.ua)
            .header("Accept", "*/*")
            .header("Accept-Encoding", "identity")
            .header("Range", &range_val);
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
        if let Ok(res) = b.send().await {
            let code = res.status().as_u16();
            if code == 206 || (code == 200 && c_start == 0 && total_size <= RANGE_CHUNK_SIZE) {
                if let Ok(raw) = read_response_metered(res, &state.meter).await {
                    if raw.len() >= expected {
                        let exact = raw.slice(0..expected);
                        if let Ok(mut guard) = state.range_cache.lock() {
                            guard.insert(chunk_key, exact.clone(), MAX_RANGE_CACHE_CHUNKS);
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
    if let Ok(guard) = state.hls_store.lock() {
        if let Some(hit) = guard.get_seg(&seg_key) {
            return Ok(hit);
        }
    }
    let Some(raw_url) = plan.segments.get(seq) else {
        return Err("Segment out of range".to_string());
    };
    let norm = tvbox_core::url_norm::normalize_url(raw_url)?;
    let (connect_url, orig_host) = apply_hosts_override(&norm, plan.hosts.as_deref());

    let mut b = state
        .follow_client
        .get(&connect_url)
        .header("User-Agent", &plan.ua)
        .header("Accept", "*/*")
        .header("Accept-Encoding", "identity");
    if let Some(ref rf) = plan.referer {
        b = b.header("Referer", rf);
    }
    if let Some(ref og) = plan.origin {
        b = b.header("Origin", og);
    }
    if let Some(ref ck) = plan.cookie {
        b = b.header("Cookie", ck);
    }
    if let Some(oh) = orig_host {
        b = b.header("Host", oh);
    }

    let res = b.send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let final_url = res.url().to_string();
    let mut ct = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("video/mp2t")
        .to_string();

    let full = read_response_metered(res, &state.meter).await?;
    let out_bytes = if plan.strip_ts {
        let (sliced, did_strip) = strip_disguised_ts_header(&full);
        if did_strip {
            ct = "video/mp2t".to_string();
            Bytes::copy_from_slice(sliced)
        } else {
            if sliced.first() == Some(&0x47) && ct.to_ascii_lowercase().starts_with("image/") {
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
    Ok(entry)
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
    let is_throttled_cloud = plan
        .segments
        .first()
        .map(|u| u.contains("quark.cn") || u.contains("uc.cn"))
        .unwrap_or(false);
    let lookahead = if is_throttled_cloud {
        HLS_LOOKAHEAD_CLOUD_SEGMENTS
    } else {
        HLS_LOOKAHEAD_SEGMENTS
    };
    let end = std::cmp::min(plan.segments.len(), cursor + lookahead);
    for seq in cursor..end {
        let seg_key = format!("{}::{}", plan.id, seq);
        let already = state
            .hls_store
            .lock()
            .ok()
            .and_then(|g| g.get_seg(&seg_key))
            .is_some();
        if already {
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
        let mut b = state
            .follow_client
            .get(&connect_url)
            .header("User-Agent", &ctx.ua)
            .header("Accept", "*/*")
            .header("Accept-Encoding", "identity")
            .header("Range", format!("bytes=0-{}", RANGE_PROBE_BYTES - 1));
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

        let probe_res = b.send().await.ok()?;
        let code = probe_res.status().as_u16();
        if matches!(code, 401 | 403 | 404 | 410 | 412 | 451) {
            let st = StatusCode::from_u16(code).unwrap_or(StatusCode::FORBIDDEN);
            return Some((st, cors_headers()).into_response());
        }
        let ct = probe_res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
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
        if ct.to_ascii_lowercase().contains("mpegurl") {
            return None;
        }
        let final_url = probe_res.url().to_string();
        let probe_buf = read_response_metered(probe_res, &state.meter).await.ok()?;
        if probe_buf.starts_with(b"#EXTM3U") {
            return None;
        }
        if total_size <= RANGE_PROBE_BYTES && probe_buf.len() >= total_size as usize {
            if let Ok(mut g) = state.range_cache.lock() {
                g.insert(
                    format!("{}::0", stream_key),
                    probe_buf.slice(0..total_size as usize),
                    MAX_RANGE_CACHE_CHUNKS,
                );
            }
        }
        let meta = StreamMeta {
            final_url,
            total_size,
            content_type: ct,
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
    out_headers.insert("x-tvbox-accel", HeaderValue::from_static("parallel-32x"));

    if method == Method::HEAD {
        return Some((out_status, out_headers).into_response());
    }

    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(4);
    let orig_url = normalized_target.to_string();
    tokio::spawn(async move {
        let first_chunk = req_start / RANGE_CHUNK_SIZE;
        let last_chunk = req_end / RANGE_CHUNK_SIZE;
        let mut next_dispatch = first_chunk;
        let mut window: BTreeMap<u64, tokio::task::JoinHandle<Result<Bytes, String>>> =
            BTreeMap::new();

        for cursor in first_chunk..=last_chunk {
            while window.len() < RANGE_PARALLEL_WORKERS
                && next_dispatch <= last_chunk
                && next_dispatch < cursor + RANGE_READAHEAD_CHUNKS
            {
                let idx = next_dispatch;
                next_dispatch += 1;
                let st = state.clone();
                let sk = stream_key.clone();
                let fu = meta.final_url.clone();
                let ou = orig_url.clone();
                let ts = meta.total_size;
                let c = ctx.clone();
                window.insert(
                    idx,
                    tokio::spawn(async move {
                        fetch_range_chunk_tauri(st, sk, fu, ou, ts, idx, c).await
                    }),
                );
            }

            let Some(handle) = window.remove(&cursor) else {
                break;
            };
            let Ok(Ok(chunk_bytes)) = handle.await else {
                break;
            };

            let chunk_global_start = cursor * RANGE_CHUNK_SIZE;
            let slice_start = req_start.saturating_sub(chunk_global_start) as usize;
            let slice_end = std::cmp::min(
                chunk_bytes.len(),
                (req_end - chunk_global_start + 1) as usize,
            );
            if slice_end > slice_start {
                if tx.send(Ok(chunk_bytes.slice(slice_start..slice_end))).await.is_err() {
                    for (_, h) in window {
                        h.abort();
                    }
                    return;
                }
            }
        }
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
    let is_media = !is_live && (query.media.as_deref() == Some("1") || strip_ts);
    let accept_hdr = header_str("accept").unwrap_or_else(|| "*/*".to_string());
    let range_hdr = header_str("range");
    let content_type_hdr = header_str("content-type");

    let parsed_extra_headers: BTreeMap<String, String> = extra_headers_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();

    // Fast Path A: HLS 6-Worker Prefetch Cache
    if method == Method::GET && range_hdr.is_none() {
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
                    let mut h = cors_headers();
                    if let Ok(hv) = HeaderValue::from_str(&seg.content_type) {
                        h.insert("content-type", hv);
                    }
                    if let Ok(hv) = HeaderValue::from_str(&seg.bytes.len().to_string()) {
                        h.insert("content-length", hv);
                    }
                    if let Ok(hv) = HeaderValue::from_str(&seg.final_url) {
                        h.insert("x-final-url", hv);
                    }
                    h.insert("x-tvbox-accel", HeaderValue::from_static("hls-prefetch-adaptive"));
                    return (StatusCode::OK, h, seg.bytes).into_response();
                }
            }
        }
    }

    // Fast Path B: 8-Worker Parallel 2 MiB Range Chunk Streamer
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
        if current_method == reqwest::Method::POST {
            if let Some(ref ct) = content_type_hdr {
                builder = builder.header("Content-Type", ct);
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
    if !cookie_jar.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&serialize_cookie_jar(&cookie_jar)) {
            out_headers.insert("x-tvbox-set-cookie", hv);
        }
    }
    if let Ok(hv) = HeaderValue::from_str(up_res.url().as_str()) {
        out_headers.insert("x-final-url", hv);
    }

    if strip_ts && (status == StatusCode::OK || status == StatusCode::PARTIAL_CONTENT) {
        return match read_response_metered(up_res, &state.meter).await {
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

    let meter = state.meter.clone();
    let metered_stream = up_res.bytes_stream().map(move |res| {
        if let Ok(ref b) = res {
            if is_media {
                meter.record(b.len());
            }
        }
        res
    });
    let body = Body::from_stream(metered_stream);
    (status, out_headers, body).into_response()
}

pub async fn spawn_local_proxy() -> Result<u16, String> {
    let follow_client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .tcp_nodelay(true)
        .tcp_keepalive(Duration::from_secs(30))
        .pool_max_idle_per_host(256)
        .pool_idle_timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::limited(8))
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let manual_client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .redirect(reqwest::redirect::Policy::none())
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build manual HTTP client: {}", e))?;

    let state = Arc::new(ProxyState {
        follow_client,
        manual_client,
        meter: Arc::new(ThroughputMeter::new()),
        meta_cache: Arc::new(Mutex::new(HashMap::new())),
        range_cache: Arc::new(Mutex::new(LruChunkStore::new())),
        hls_store: Arc::new(Mutex::new(HlsCacheStore::new())),
        hls_sem: Arc::new(Semaphore::new(HLS_PREFETCH_CONCURRENCY)),
    });
    let app = Router::new()
        .route("/api/proxy", any(proxy_handler))
        .with_state(state);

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
}
