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
        atomic::{AtomicU64, AtomicUsize, Ordering},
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
    pub cloud_chunk_size: u64,
    pub cloud_initial_workers: usize,
    pub cloud_ramp_workers: usize,
    pub cloud_parallel_workers: usize,
    pub cloud_max_workers: usize,
    pub cloud_extra_lookahead: usize,
    pub cloud_hedge_delay: Duration,
    pub default_hedge_delay: Duration,
    pub max_range_cache_chunks: usize,
    pub max_range_cache_bytes: usize,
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
                cloud_chunk_size: 2 * 1024 * 1024, // Up to 2 MiB on fast VIP sockets (adapts to 96 KiB–2 MiB targeting ~4-6s/chunk)
                cloud_initial_workers: 24,
                cloud_ramp_workers: 48,
                cloud_parallel_workers: 96,
                cloud_max_workers: 256,
                cloud_extra_lookahead: 256,
                cloud_hedge_delay: Duration::from_millis(2400),
                default_hedge_delay: Duration::from_millis(4500),
                max_range_cache_chunks: 1024,
                max_range_cache_bytes: 192 * 1024 * 1024,
                hls_prefetch_concurrency: 48,
                hls_lookahead_std: 8,
                hls_lookahead_cloud: 48,
                max_hls_cache_bytes: 192 * 1024 * 1024,
                pool_max_idle_per_host: 320,
                cloud_accel_label: "cloud-stream-adaptive-256x",
                std_accel_label: "bounded-parallel-12x",
            },
            ProxyProfile::Mobile => ProxyProfileConfig {
                profile: self,
                std_initial_workers: 2,
                std_ramp_workers: 4,
                std_parallel_workers: 8,
                cloud_chunk_size: 1024 * 1024, // Up to 1 MiB on fast VIP sockets (adapts to 96 KiB–1 MiB targeting ~4-6s/chunk)
                cloud_initial_workers: 24,
                cloud_ramp_workers: 48,
                cloud_parallel_workers: 96,
                cloud_max_workers: 256,
                cloud_extra_lookahead: 192,
                cloud_hedge_delay: Duration::from_millis(2400),
                default_hedge_delay: Duration::from_millis(4500),
                max_range_cache_chunks: 768,
                max_range_cache_bytes: 96 * 1024 * 1024,
                hls_prefetch_concurrency: 36,
                hls_lookahead_std: 6,
                hls_lookahead_cloud: 36,
                max_hls_cache_bytes: 80 * 1024 * 1024,
                pool_max_idle_per_host: 288,
                cloud_accel_label: "cloud-stream-adaptive-256x",
                std_accel_label: "bounded-parallel-8x",
            },
            ProxyProfile::TvLowMem => ProxyProfileConfig {
                profile: self,
                std_initial_workers: 2,
                std_ramp_workers: 3,
                std_parallel_workers: 6,
                cloud_chunk_size: 512 * 1024, // Up to 512 KiB chunks for low-RAM TV boxes
                cloud_initial_workers: 12,
                cloud_ramp_workers: 24,
                cloud_parallel_workers: 48,
                cloud_max_workers: 128,
                cloud_extra_lookahead: 96,
                cloud_hedge_delay: Duration::from_millis(2800),
                default_hedge_delay: Duration::from_millis(4500),
                max_range_cache_chunks: 384,
                max_range_cache_bytes: 36 * 1024 * 1024,
                hls_prefetch_concurrency: 20,
                hls_lookahead_std: 4,
                hls_lookahead_cloud: 20,
                max_hls_cache_bytes: 40 * 1024 * 1024,
                pool_max_idle_per_host: 160,
                cloud_accel_label: "cloud-stream-adaptive-128x",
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
    build_proxied_url_with_origin_and_extra(proxy_origin, target_url, opts, None)
}

pub fn build_proxied_url_with_origin_and_extra(
    proxy_origin: &str,
    target_url: &str,
    opts: &ProxyUrlOptions,
    extra_headers: Option<&BTreeMap<String, String>>,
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
    if let Some(extra) = extra_headers {
        if !extra.is_empty() {
            if let Ok(encoded) = serde_json::to_string(extra) {
                if !encoded.is_empty() && encoded != "{}" {
                    serializer.append_pair("eh", &encoded);
                }
            }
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

pub fn build_proxied_url_with_extra(
    proxy_port: u16,
    target_url: &str,
    opts: &ProxyUrlOptions,
    extra_headers: Option<&BTreeMap<String, String>>,
) -> String {
    build_proxied_url_with_origin_and_extra(
        &format!("http://127.0.0.1:{}", proxy_port),
        target_url,
        opts,
        extra_headers,
    )
}

fn rewrite_m3u8_uri_attr_with_extra(
    line: &str,
    base: &Url,
    proxy_origin: &str,
    opts: &ProxyUrlOptions,
    extra_headers: Option<&BTreeMap<String, String>>,
) -> String {
    let mut key_opts = opts.clone();
    key_opts.strip_ts = false;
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
                        out.push_str(&build_proxied_url_with_origin_and_extra(
                            proxy_origin,
                            resolved.as_str(),
                            &key_opts,
                            extra_headers,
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
    rewrite_m3u8_for_local_proxy_with_extra(raw_text, base_url, proxy_origin, opts, None)
}

pub fn rewrite_m3u8_for_local_proxy_with_extra(
    raw_text: &str,
    base_url: &str,
    proxy_origin: &str,
    opts: &ProxyUrlOptions,
    extra_headers: Option<&BTreeMap<String, String>>,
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
                lines_out.push(rewrite_m3u8_uri_attr_with_extra(
                    trimmed,
                    &base,
                    proxy_origin,
                    opts,
                    extra_headers,
                ));
            } else {
                lines_out.push(trimmed.to_string());
            }
            continue;
        }
        if let Ok(resolved) = base.join(trimmed) {
            if matches!(resolved.scheme(), "http" | "https") {
                lines_out.push(build_proxied_url_with_origin_and_extra(
                    proxy_origin,
                    resolved.as_str(),
                    opts,
                    extra_headers,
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

const RANGE_PROBE_BYTES: u64 = 64 * 1024; // 64 KiB cold probe for non-cloud fast CDNs
const RANGE_CLOUD_PROBE_BYTES: u64 = 16 * 1024; // 16 KiB fast cold probe for throttled cloud netdisks (4x lower TTFB while still capturing full MKV EBML+SeekHead+Tracks / MP4 ftyp)
const RANGE_SMALL_DIRECT_MAX_BYTES: u64 = 1024 * 1024; // <= 1 MiB probes on normal CDNs bypass fanout (EOF moov)
const RANGE_CLOUD_SMALL_DIRECT_MAX_BYTES: u64 = 16 * 1024; // Accelerate ANY cloud range > 16 KiB (including 60-256 KiB MKV Cues / MP4 moov / .ass subtitles!)
const CLOUD_COLD_PROBE_HEDGE_MS: u64 = 1100; // Race a fresh socket if cold cloud probe stalls > 1.1s
const CLOUD_SPEEDUP_PROBE_HEDGE_MS: u64 = 1400; // Give fast dl-c-* speedup nodes 1.4s before hedging so normal responses hit 1 socket
const STARTUP_HEDGE_STEPS: u64 = 16; // Aggressive head-of-line hedging on the first 16 chunks before frame 1 renders
const STARTUP_HEDGE_IDLE_TRIGGER_MS: u64 = 850; // Hedge stalled startup head chunk after 850ms idle (vs 2.2s steady)
const STARTUP_HEDGE_LAG_DELAY_MS: u64 = 1000; // Hedge lagging startup head chunk after 1.0s when ahead chunks already finished
const CLOUD_HLS_SEG_READ_IDLE_MS: u64 = 4500; // Rotate stalled cloud HLS segment socket after 4.5s idle instead of waiting 15s
const RANGE_CHUNK_SIZE: u64 = 512 * 1024; // 512 KiB standard chunk size for non-cloud hosts
const RANGE_CHANNEL_CAPACITY_STD: usize = 6; // Tight backpressure pipe on normal hosts
const RANGE_CHANNEL_CAPACITY_CLOUD: usize = 192; // Deep downstream pipe (16-64 KiB frames) for ExoPlayer/mpv
const CLOUD_FRAME_COALESCE_BYTES: usize = 16 * 1024; // Coalesce tiny reads into 16 KiB frames (or flush every 180ms so slow 15 KiB/s sockets never trigger false idle stalls)
const CLOUD_FRAME_MAX_DELAY_MS: u64 = 180;
const STALL_IDLE_RESTART_FAST_MS: u64 = 2600; // Rotate a stalled fast socket after 2.6s with 0 bytes
const STALL_IDLE_RESTART_SLOW_MS: u64 = 4500; // Give harshly throttled 15 KiB/s sockets up to 4.5s on jittery 5G links
const HEDGE_IDLE_TRIGGER_MS: u64 = 2200; // Race a hedged socket if head-of-line cursor sees 0 bytes for 2.2s
const HEDGE_MIN_REMAINING_BYTES: u64 = 4 * 1024; // Hedge even small stalled chunk tails so HoL never freezes the lookahead pool
const SLOW_SOCKET_GRACE_FAST_MS: u64 = 2200; // Wait 2.2s on fast fleets before rotating crawling outlier sockets
const SLOW_SOCKET_GRACE_SLOW_MS: u64 = 3500; // Wait 3.5s on harshly throttled or uncalibrated fleets (< 40 KiB/s/socket)
const SLOW_SOCKET_DEAD_FLOOR_BPS: u64 = 2 * 1024; // Truly dead socket floor (2 KiB/s); NEVER falsely kill healthy 15 KiB/s Quark sockets!
const SLOW_SOCKET_UNCALIBRATED_FLOOR_BPS: u64 = 3 * 1024; // Floor before any fleet peer baseline exists
const SLOW_SOCKET_MAX_FLOOR_BPS: u64 = 192 * 1024; // Cap peer-relative floor so fast fleets rotate crawling outliers cleanly
const SLOW_SOCKET_FLEET_FRACTION: f64 = 0.35; // Rotate individual outlier socket only when < 35% of peer average
const MAX_SLOW_SOCKET_RESTARTS: usize = 4; // Avoid infinite restart loops when server throttles every socket equally
const AIMD_PER_WORKER_FAST_SKIP_BPS: u64 = 512 * 1024; // Stop ramping when per-socket speed >= 512 KiB/s and aggregate >= 16 MiB/s (fast VIP)
const AIMD_TOTAL_FAST_SKIP_BPS: u64 = 16 * 1024 * 1024;
const AIMD_STEP_UP_INTERVAL_MS: u64 = 450; // Response-gated slow-start: scales 24 -> 256 smoothly when per-socket throttled
const AIMD_POST_429_STEP_UP_INTERVAL_MS: u64 = 2500; // TCP Reno additive probe (+4) after 429 cooldown
const AIMD_SATURATION_CHECK_MS: u64 = 2600; // Long enough for newly spawned TLS sockets to finish handshake & register in 1s meter
const AIMD_SATURATION_STRIKES: usize = 3; // Require 3 consecutive non-growing checkpoints before locking concurrency
const AIMD_BACKOFF_COOLDOWN_MS: u64 = 8_000;
const DNS_CACHE_TTL: Duration = Duration::from_secs(60);
const DNS_CACHE_MAX_ENTRIES: usize = 256;
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const UPSTREAM_READ_IDLE_TIMEOUT: Duration = Duration::from_secs(15); // Per-read idle timeout (NEVER total body timeout!)
const STREAM_META_TTL: Duration = Duration::from_secs(300);

static AUTO_HLS_PLAN_SEQ: AtomicU64 = AtomicU64::new(1);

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

struct InFlightSlotGuard {
    in_flight: Arc<AtomicUsize>,
    done_flag: Arc<std::sync::atomic::AtomicBool>,
    notify: Arc<Notify>,
}

impl InFlightSlotGuard {
    fn new(
        in_flight: Arc<AtomicUsize>,
        done_flag: Arc<std::sync::atomic::AtomicBool>,
        notify: Arc<Notify>,
    ) -> Self {
        in_flight.fetch_add(1, Ordering::Relaxed);
        Self {
            in_flight,
            done_flag,
            notify,
        }
    }
}

impl Drop for InFlightSlotGuard {
    fn drop(&mut self) {
        self.in_flight.fetch_sub(1, Ordering::Relaxed);
        self.done_flag.store(true, Ordering::Release);
        self.notify.notify_one();
    }
}

enum ChunkStreamMsg {
    Data(Bytes),
    Done,
    Err(String),
}

struct WindowTaskEntry {
    handle: tokio::task::JoinHandle<()>,
    rx: mpsc::UnboundedReceiver<ChunkStreamMsg>,
    fetch_start: u64,
    fetch_end: u64,
    reserved_bytes: usize,
    done_flag: Arc<std::sync::atomic::AtomicBool>,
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

/// Adaptive AIMD concurrency + per-stream speed controller shared across workers of a cloud stream.
/// - Tracks per-socket EWMA strictly scoped to THIS stream (never poisoned by a previous fast VOD).
/// - Uses fast multiplicative slow-start (`32 -> 64 -> 112 -> 160 -> 208 -> 256`) so harshly
///   throttled 15-20 KiB/s non-VIP sockets (Quark/UC/Baidu/123) saturate 3-4+ MB/s within seconds.
/// - Stops ramping automatically when fast VIP sockets already saturate bandwidth, or when
///   aggregate throughput plateaus across two consecutive ramp checkpoints (ISP link full).
/// - Smoothly backs off on HTTP 429 / 503 instead of aborting playback.
struct CloudAimdState {
    min_workers: usize,
    max_workers: usize,
    target_workers: AtomicUsize,
    stream_socket_bps_ewma: AtomicU64,
    http_429_count: AtomicU64,
    last_429_ms: AtomicU64,
    last_step_up_ms: AtomicU64,
    last_sat_check_ms: AtomicU64,
    last_sat_bps: AtomicU64,
    last_sat_workers: AtomicUsize,
    plateau_strikes: AtomicUsize,
    started_at: Instant,
    global_meter: Arc<ThroughputMeter>,
}

impl CloudAimdState {
    fn new(
        initial: usize,
        min_workers: usize,
        max_workers: usize,
        global_meter: Arc<ThroughputMeter>,
    ) -> Self {
        let clamped_init = initial.clamp(min_workers, max_workers);
        global_meter
            .last_target_workers
            .store(clamped_init, Ordering::Relaxed);
        global_meter
            .plateau_locked
            .store(false, Ordering::Relaxed);
        Self {
            min_workers,
            max_workers,
            target_workers: AtomicUsize::new(clamped_init),
            stream_socket_bps_ewma: AtomicU64::new(0),
            http_429_count: AtomicU64::new(0),
            last_429_ms: AtomicU64::new(0),
            last_step_up_ms: AtomicU64::new(0),
            last_sat_check_ms: AtomicU64::new(0),
            last_sat_bps: AtomicU64::new(0),
            last_sat_workers: AtomicUsize::new(clamped_init),
            plateau_strikes: AtomicUsize::new(0),
            started_at: Instant::now(),
            global_meter,
        }
    }

    fn elapsed_ms(&self) -> u64 {
        self.started_at.elapsed().as_millis() as u64
    }

    fn current_target(&self) -> usize {
        self.target_workers.load(Ordering::Relaxed)
    }

    fn record_stream_socket_speed(&self, sample_bps: u64) {
        if sample_bps == 0 {
            return;
        }
        let mut cur = self.stream_socket_bps_ewma.load(Ordering::Relaxed);
        loop {
            let next = if cur == 0 {
                sample_bps
            } else {
                (cur.saturating_mul(3).saturating_add(sample_bps)) / 4
            };
            match self.stream_socket_bps_ewma.compare_exchange_weak(
                cur,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(actual) => cur = actual,
            }
        }
        self.global_meter.record_socket_speed(sample_bps);
    }

    fn per_worker_bps(&self) -> u64 {
        let ewma = self.stream_socket_bps_ewma.load(Ordering::Relaxed);
        if ewma > 0 {
            return ewma;
        }
        let active = self.global_meter.active_workers.load(Ordering::Relaxed);
        if active == 0 {
            return 0;
        }
        self.global_meter.current_bps() / active as u64
    }

    /// Compute the peer-relative speed threshold below which an individual socket is considered
    /// crawling/dead. Uses THIS stream's per-socket EWMA with `min(35% * peer, 192 KiB/s)` down
    /// to a 2 KiB/s dead floor — NEVER killing healthy 12–20 KiB/s Quark/UC non-VIP sockets!
    fn slow_socket_floor(&self, own_bps: u64) -> u64 {
        let ewma = self.stream_socket_bps_ewma.load(Ordering::Relaxed);
        if ewma > 0 {
            let fleet_cap = (ewma as f64 * SLOW_SOCKET_FLEET_FRACTION) as u64;
            return fleet_cap.clamp(SLOW_SOCKET_DEAD_FLOOR_BPS, SLOW_SOCKET_MAX_FLOOR_BPS);
        }
        let active = self.global_meter.active_workers.load(Ordering::Relaxed);
        if active < 2 {
            return SLOW_SOCKET_UNCALIBRATED_FLOOR_BPS;
        }
        let total = self.global_meter.current_bps();
        let peer_avg = total.saturating_sub(own_bps) / (active - 1) as u64;
        if peer_avg == 0 {
            return SLOW_SOCKET_UNCALIBRATED_FLOOR_BPS;
        }
        let fleet_cap = (peer_avg as f64 * SLOW_SOCKET_FLEET_FRACTION) as u64;
        fleet_cap.clamp(SLOW_SOCKET_DEAD_FLOOR_BPS, SLOW_SOCKET_MAX_FLOOR_BPS)
    }

    fn set_target_at_least(&self, floor_val: usize) {
        // TCP Reno ceiling rule: once ANY 429/503 rate-limit occurred on this stream, NEVER
        // allow static ramp floors to slam target_workers back up and cause a periodic 429 storm.
        // Post-429 recovery is handled strictly via gentle additive probing in `maybe_probe_up`.
        if self.http_429_count.load(Ordering::Relaxed) > 0 {
            return;
        }
        // Respect saturation plateau lock (ISP full or server-side account-level aggregate cap)
        if self.plateau_strikes.load(Ordering::Relaxed) >= AIMD_SATURATION_STRIKES {
            return;
        }
        let desired = floor_val.clamp(self.min_workers, self.max_workers);
        // Respect fast-VIP early stop so fast 1+ MiB/s sockets don't open unneeded connections
        let per_worker = self.per_worker_bps();
        let total_bps = self.global_meter.current_bps();
        if per_worker >= AIMD_PER_WORKER_FAST_SKIP_BPS && total_bps >= AIMD_TOTAL_FAST_SKIP_BPS {
            return;
        }
        let mut cur = self.target_workers.load(Ordering::Relaxed);
        while cur < desired {
            match self.target_workers.compare_exchange_weak(
                cur,
                desired,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => {
                    self.global_meter
                        .last_target_workers
                        .store(desired, Ordering::Relaxed);
                    break;
                }
                Err(actual) => cur = actual,
            }
        }
    }

    fn on_rate_limited(&self) {
        let now = self.elapsed_ms();
        self.http_429_count.fetch_add(1, Ordering::Relaxed);
        self.global_meter
            .http_429_count
            .fetch_add(1, Ordering::Relaxed);
        let prev_429 = self.last_429_ms.swap(now, Ordering::Relaxed);
        // Avoid multiplicative collapse when multiple workers hit 429 in the same 600ms wave
        if prev_429 > 0 && now.saturating_sub(prev_429) < 600 {
            return;
        }
        let cur = self.target_workers.load(Ordering::Relaxed);
        let reduced = ((cur * 7) / 10).max(self.min_workers);
        self.target_workers.store(reduced, Ordering::Relaxed);
        self.plateau_strikes.store(0, Ordering::Relaxed);
        self.last_sat_check_ms.store(0, Ordering::Relaxed);
        self.global_meter
            .plateau_locked
            .store(false, Ordering::Relaxed);
        self.global_meter
            .last_target_workers
            .store(reduced, Ordering::Relaxed);
    }

    fn maybe_probe_up(&self, active_in_flight: usize) {
        let cur = self.target_workers.load(Ordering::Relaxed);
        if cur >= self.max_workers {
            return;
        }
        let now = self.elapsed_ms();
        let seen_429 = self.http_429_count.load(Ordering::Relaxed) > 0;
        let last_429 = self.last_429_ms.load(Ordering::Relaxed);
        if last_429 > 0 && now.saturating_sub(last_429) < AIMD_BACKOFF_COOLDOWN_MS {
            return;
        }
        let step_interval = if seen_429 {
            AIMD_POST_429_STEP_UP_INTERVAL_MS
        } else {
            AIMD_STEP_UP_INTERVAL_MS
        };
        let prev_up = self.last_step_up_ms.load(Ordering::Relaxed);
        if now.saturating_sub(prev_up) < step_interval {
            return;
        }
        // Response-gated scaling: only raise target_workers once existing slots are substantially
        // active in flight, preventing runaway target inflation while handshakes are still queued.
        let min_busy = if cur <= 32 { cur / 2 } else { (cur * 3) / 4 };
        if active_in_flight < min_busy.max(1) {
            return;
        }
        let per_worker = self.per_worker_bps();
        let total_bps = self.global_meter.current_bps();
        // Fast VIP / OSS link already flying -> no need to fan out to 256 sockets
        if active_in_flight >= 8
            && per_worker >= AIMD_PER_WORKER_FAST_SKIP_BPS
            && total_bps >= AIMD_TOTAL_FAST_SKIP_BPS
        {
            return;
        }
        // Bandwidth-saturation plateau guard once we have a meaningful fleet (>= 48 sockets):
        // Waits 2.6s per checkpoint (long enough for newly spawned TLS sockets to warm up) and
        // locks concurrency after 3 consecutive non-growing checkpoints (ISP pipe full OR
        // server-side account-level aggregate bandwidth cap, avoiding pointless socket churn).
        if cur >= 48 && active_in_flight >= (cur * 4) / 5 && total_bps > 0 {
            let prev_sat_ms = self.last_sat_check_ms.load(Ordering::Relaxed);
            if prev_sat_ms == 0 {
                self.last_sat_check_ms.store(now, Ordering::Relaxed);
                self.last_sat_bps.store(total_bps, Ordering::Relaxed);
                self.last_sat_workers.store(cur, Ordering::Relaxed);
            } else if now.saturating_sub(prev_sat_ms) >= AIMD_SATURATION_CHECK_MS {
                let prev_bps = self.last_sat_bps.load(Ordering::Relaxed);
                let prev_w = self.last_sat_workers.load(Ordering::Relaxed);
                self.last_sat_check_ms.store(now, Ordering::Relaxed);
                self.last_sat_bps.store(total_bps, Ordering::Relaxed);
                self.last_sat_workers.store(cur, Ordering::Relaxed);
                if cur > prev_w && prev_bps > 0 {
                    let gained_6pct = total_bps >= (prev_bps.saturating_mul(106)) / 100;
                    if gained_6pct {
                        self.plateau_strikes.store(0, Ordering::Relaxed);
                        self.global_meter
                            .plateau_locked
                            .store(false, Ordering::Relaxed);
                    } else {
                        let strikes = self.plateau_strikes.fetch_add(1, Ordering::Relaxed) + 1;
                        if strikes >= AIMD_SATURATION_STRIKES {
                            self.global_meter
                                .plateau_locked
                                .store(true, Ordering::Relaxed);
                            return;
                        }
                    }
                }
            }
            if self.plateau_strikes.load(Ordering::Relaxed) >= AIMD_SATURATION_STRIKES {
                return;
            }
        }
        if self
            .last_step_up_ms
            .compare_exchange(prev_up, now, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
        {
            let step = if seen_429 {
                // Gentle TCP Reno additive increase after 429 cooldown
                4
            } else if per_worker > 0 && per_worker < 48 * 1024 {
                56
            } else if cur < 64 {
                24
            } else if per_worker == 0 {
                // Slow uncalibrated fleet still below fast-skip: step faster to saturate link
                48
            } else {
                32
            };
            let next = (cur + step).min(self.max_workers);
            self.target_workers.store(next, Ordering::Relaxed);
            self.global_meter
                .last_target_workers
                .store(next, Ordering::Relaxed);
        }
    }
}

struct ThroughputMeter {
    bucket_ids: [AtomicU64; 12],
    bucket_bytes: [AtomicU64; 12],
    active_workers: AtomicUsize,
    socket_bps_ewma: AtomicU64,
    http_429_count: AtomicU64,
    slow_restarts: AtomicU64,
    last_target_workers: AtomicUsize,
    plateau_locked: std::sync::atomic::AtomicBool,
    last_accel_mode: Mutex<&'static str>,
}

impl ThroughputMeter {
    fn new() -> Self {
        Self {
            bucket_ids: std::array::from_fn(|_| AtomicU64::new(0)),
            bucket_bytes: std::array::from_fn(|_| AtomicU64::new(0)),
            active_workers: AtomicUsize::new(0),
            socket_bps_ewma: AtomicU64::new(0),
            http_429_count: AtomicU64::new(0),
            slow_restarts: AtomicU64::new(0),
            last_target_workers: AtomicUsize::new(0),
            plateau_locked: std::sync::atomic::AtomicBool::new(false),
            last_accel_mode: Mutex::new("idle"),
        }
    }

    fn set_accel_mode(&self, label: &'static str) {
        if let Ok(mut g) = self.last_accel_mode.lock() {
            *g = label;
        }
    }

    fn accel_mode(&self) -> &'static str {
        self.last_accel_mode
            .lock()
            .map(|g| *g)
            .unwrap_or("idle")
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
            if self.bucket_ids[slot]
                .compare_exchange(prev, bid, Ordering::AcqRel, Ordering::Relaxed)
                .is_ok()
            {
                self.bucket_bytes[slot].store(bytes as u64, Ordering::Relaxed);
            } else {
                self.bucket_bytes[slot].fetch_add(bytes as u64, Ordering::Relaxed);
            }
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

    fn record_socket_speed(&self, sample_bps: u64) {
        if sample_bps == 0 {
            return;
        }
        let mut cur = self.socket_bps_ewma.load(Ordering::Relaxed);
        loop {
            let next = if cur == 0 {
                sample_bps
            } else {
                // Fast-tracking EWMA (75% old, 25% new) so peer speed reflects true per-socket rate
                (cur.saturating_mul(3).saturating_add(sample_bps)) / 4
            };
            match self.socket_bps_ewma.compare_exchange_weak(
                cur,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(actual) => cur = actual,
            }
        }
    }

    fn per_worker_bps(&self) -> u64 {
        let ewma = self.socket_bps_ewma.load(Ordering::Relaxed);
        if ewma > 0 {
            return ewma;
        }
        let active = self.active_workers.load(Ordering::Relaxed);
        if active == 0 {
            return 0;
        }
        self.current_bps() / active as u64
    }

    /// Compute the peer-relative speed threshold below which an individual socket is considered
    /// crawling/dead. Uses true per-socket EWMA with a 2 KiB/s dead floor so harshly throttled
    /// 15 KiB/s non-VIP fleets NEVER trigger false slow-socket restarts.
    fn slow_socket_floor(&self, own_bps: u64) -> u64 {
        let ewma = self.socket_bps_ewma.load(Ordering::Relaxed);
        if ewma > 0 {
            let fleet_cap = (ewma as f64 * SLOW_SOCKET_FLEET_FRACTION) as u64;
            return fleet_cap.clamp(SLOW_SOCKET_DEAD_FLOOR_BPS, SLOW_SOCKET_MAX_FLOOR_BPS);
        }
        let active = self.active_workers.load(Ordering::Relaxed);
        if active < 2 {
            return SLOW_SOCKET_UNCALIBRATED_FLOOR_BPS;
        }
        let total = self.current_bps();
        let peer_avg = total.saturating_sub(own_bps) / (active - 1) as u64;
        if peer_avg == 0 {
            return SLOW_SOCKET_UNCALIBRATED_FLOOR_BPS;
        }
        let fleet_cap = (peer_avg as f64 * SLOW_SOCKET_FLEET_FRACTION) as u64;
        fleet_cap.clamp(SLOW_SOCKET_DEAD_FLOOR_BPS, SLOW_SOCKET_MAX_FLOOR_BPS)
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
    total_bytes: usize,
}

impl LruChunkStore {
    fn new() -> Self {
        Self {
            order: VecDeque::new(),
            map: HashMap::new(),
            total_bytes: 0,
        }
    }

    fn get(&mut self, key: &str) -> Option<Bytes> {
        let val = self.map.get(key)?.clone();
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_string());
        Some(val)
    }

    fn insert(&mut self, key: String, val: Bytes, max_entries: usize, max_bytes: usize) {
        if let Some(prev) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
            self.order.retain(|k| k != &key);
        }
        self.total_bytes += val.len();
        self.map.insert(key.clone(), val);
        self.order.push_back(key);
        while (self.map.len() > max_entries || self.total_bytes > max_bytes) && self.map.len() > 1 {
            if let Some(oldest) = self.order.pop_front() {
                if let Some(removed) = self.map.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.len());
                }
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
    extra_headers: BTreeMap<String, String>,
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
    pub media_pool_client: reqwest::Client,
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
    pub eh: Option<String>,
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
    #[serde(rename = "extraHeaders", default)]
    extra_headers: BTreeMap<String, String>,
    #[serde(rename = "stripTs", default)]
    strip_ts: bool,
    #[serde(rename = "isCloud", default)]
    is_cloud: bool,
}

const FALLBACK_BROWSER_UA: &str =
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

fn looks_like_disguised_image_segment(content_type: &str, bytes: &[u8]) -> bool {
    if content_type.to_ascii_lowercase().starts_with("image/") {
        return true;
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return true;
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return true;
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return true;
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return true;
    }
    false
}

fn looks_like_m3u8_target_url(raw_url: &str) -> bool {
    let lower = raw_url.to_ascii_lowercase();
    lower.contains(".m3u8")
        || lower.contains("getm3u8")
        || lower.contains("type=m3u8")
        || lower.contains("format=m3u8")
        || lower.contains("/api/streaming")
}

fn looks_like_progressive_binary_url(raw_url: &str) -> bool {
    let lower = raw_url.to_ascii_lowercase();
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    path.ends_with(".mp4")
        || path.ends_with(".mkv")
        || path.ends_with(".mov")
        || path.ends_with(".webm")
        || path.ends_with(".flv")
        || path.ends_with(".avi")
        || path.ends_with(".m4v")
        || path.ends_with(".bin")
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
        || lower.contains("quarks.cn")
        || lower.contains("pds-")
        || lower.contains("uc.cn")
        || lower.contains("uczzd.cn")
        || lower.contains("ucweb.com")
        || lower.contains("baidupcs.com")
        || lower.contains("pcs.baidu.com")
        || lower.contains("pan.baidu.com")
        || lower.contains("gds.baidu.com")
        || lower.contains("bdydns.com")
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
        || lower.contains("123957.com")
        || lower.contains("cjjd19.com")
        || lower.contains("189.cn")
        || lower.contains("ctyunxs.cn")
        || lower.contains("21cn.com")
        || lower.contains("mcloud.139.com")
        || lower.contains("yun.139.com")
        || lower.contains("mypikpak.com")
        || lower.contains("aliyuncs.com")
}

fn is_cloud_netdisk_stream(
    orig_url: &str,
    final_url: &str,
    ctx: &BinaryReqContext,
) -> bool {
    let ua_lower = ctx.ua.to_ascii_lowercase();
    ctx.is_cloud
        || is_throttled_cloud_text(orig_url)
        || is_throttled_cloud_text(final_url)
        || ctx.referer.as_deref().map(is_throttled_cloud_text).unwrap_or(false)
        || ctx.origin.as_deref().map(is_throttled_cloud_text).unwrap_or(false)
        || ua_lower.contains("quark-cloud-drive")
        || ua_lower.contains("quarkpc/")
        || ua_lower.contains("quarkclouddrivepc/")
        || ua_lower.contains("uc-cloud-drive")
        || ua_lower.starts_with("netdisk;")
        || ua_lower == "pan.baidu.com"
}

/// Detects Quark fast-transfer speedup CDN nodes (`dl-c-*` / `pds-c-*` or `QuarkPC/6.9.7` grant).
/// Speedup nodes already deliver ~1–3 MB/s per socket and enforce tighter session/auth_key concurrency
/// limits than legacy `dl-pc-*` nodes; capping concurrency to 8→16→24 (TV 6→10→12) saturates
/// 10–30+ MB/s while avoiding 403/429 session eviction.
fn is_quark_speedup_stream(orig_url: &str, final_url: &str, ctx: &BinaryReqContext) -> bool {
    let has_speedup_host = |u: &str| {
        let low = u.to_ascii_lowercase();
        low.contains("dl-c-") || low.contains("pds-c-")
    };
    let ua_low = ctx.ua.to_ascii_lowercase();
    has_speedup_host(orig_url)
        || has_speedup_host(final_url)
        || ua_low.contains("quarkpc/6.9.7")
        || ua_low.contains("quarkclouddrivepc/")
}

fn resolve_cloud_worker_plan(
    cfg: ProxyProfileConfig,
    is_speedup: bool,
) -> (usize, usize, usize, usize, &'static str) {
    if is_speedup {
        match cfg.profile {
            ProxyProfile::TvLowMem => (6, 8, 10, 12, "cloud-speedup-adaptive-12x"),
            ProxyProfile::Desktop | ProxyProfile::Mobile => {
                (12, 16, 20, 24, "cloud-speedup-adaptive-24x")
            }
        }
    } else {
        (
            cfg.cloud_initial_workers,
            cfg.cloud_ramp_workers,
            cfg.cloud_parallel_workers,
            cfg.cloud_max_workers,
            cfg.cloud_accel_label,
        )
    }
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

fn same_or_trusted_cloud_redirect(orig_url: &str, next_url: &str, is_cloud: bool) -> bool {
    let Ok(u1) = Url::parse(orig_url) else {
        return is_cloud;
    };
    let Ok(u2) = Url::parse(next_url) else {
        return false;
    };
    let h1 = u1.host_str().unwrap_or("").to_ascii_lowercase();
    let h2 = u2.host_str().unwrap_or("").to_ascii_lowercase();
    if h1 == h2 {
        return true;
    }
    // Same registered domain (e.g. dl-pc.quark.cn -> pds.quark.cn, d.pcs.baidu.com -> qdall01.baidupcs.com)
    let tail2 = |h: &str| -> String {
        let parts: Vec<&str> = h.split('.').collect();
        if parts.len() >= 2 {
            format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1])
        } else {
            h.to_string()
        }
    };
    if tail2(&h1) == tail2(&h2) {
        return true;
    }
    if is_cloud
        || is_throttled_cloud_text(&h1)
        || is_throttled_cloud_text(&h2)
        || h2.contains("aliyuncs.com")
        || h2.contains("alicdn.com")
    {
        return true;
    }
    false
}

fn parse_retry_after_ms(headers: &HeaderMap) -> Option<u64> {
    let raw = headers.get("retry-after")?.to_str().ok()?.trim();
    let secs = raw.parse::<f64>().ok()?;
    if secs.is_finite() && secs >= 0.0 {
        Some((secs * 1000.0).clamp(250.0, 10_000.0) as u64)
    } else {
        None
    }
}

fn build_binary_get_request(
    client: &reqwest::Client,
    connect_url: &str,
    orig_host: Option<String>,
    range_val: Option<&str>,
    ctx: &BinaryReqContext,
    include_cookie: bool,
    force_close: bool,
) -> reqwest::RequestBuilder {
    let mut b = client
        .get(connect_url)
        .header("User-Agent", &ctx.ua)
        .header("Accept", "*/*")
        .header("Accept-Encoding", "identity")
        .header("Connection", if force_close { "close" } else { "keep-alive" });
    if let Some(rv) = range_val {
        b = b.header("Range", rv);
    }
    if let Some(ref rf) = ctx.referer {
        b = b.header("Referer", rf);
    }
    if let Some(ref og) = ctx.origin {
        b = b.header("Origin", og);
    }
    if include_cookie {
        if let Some(ref ck) = ctx.cookie {
            b = b.header("Cookie", ck);
        }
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

/// Follows up to 8 HTTP 301/302/303/307/308 redirects manually on a redirect-disabled client so
/// `Cookie` is NEVER stripped across cloud netdisk CDN redirects (e.g. Baidu `d.pcs.baidu.com`
/// -> `qdall01.baidupcs.com`, Quark `dl-pc*.quark.cn` -> `pds-*.quark.cn`, UC `*.uc.cn` -> `*.uczzd.cn`).
async fn send_binary_following_redirects(
    client: &reqwest::Client,
    start_url: &str,
    range_val: Option<&str>,
    ctx: &BinaryReqContext,
    force_close: bool,
) -> Result<(reqwest::Response, String), String> {
    let mut current_url = start_url.to_string();
    let mut include_cookie = true;
    for _hop in 0..8 {
        let Ok(norm) = tvbox_core::url_norm::normalize_url(&current_url) else {
            return Err("Invalid redirect URL".to_string());
        };
        let (connect_url, orig_host) = apply_hosts_override(&norm, ctx.hosts.as_deref());
        let b = build_binary_get_request(
            client,
            &connect_url,
            orig_host,
            range_val,
            ctx,
            include_cookie,
            force_close,
        );
        let res = b.send().await.map_err(|e| e.to_string())?;
        let code = res.status().as_u16();
        if matches!(code, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = res.headers().get("location").and_then(|v| v.to_str().ok()) {
                if let Ok(base) = Url::parse(&current_url) {
                    if let Ok(next) = base.join(loc.trim()) {
                        let next_str = next.to_string();
                        include_cookie = include_cookie
                            && same_or_trusted_cloud_redirect(start_url, &next_str, ctx.is_cloud);
                        current_url = next_str;
                        continue;
                    }
                }
            }
        }
        return Ok((res, current_url));
    }
    Err("Too many redirects".to_string())
}

async fn read_response_metered(
    res: reqwest::Response,
    meter: Arc<ThroughputMeter>,
) -> Result<Bytes, String> {
    read_response_metered_with_idle_timeout(res, meter, None).await
}

async fn read_response_metered_with_idle_timeout(
    res: reqwest::Response,
    meter: Arc<ThroughputMeter>,
    idle_timeout: Option<Duration>,
) -> Result<Bytes, String> {
    let _worker_guard = ActiveWorkerGuard::new(meter.clone());
    let mut stream = res.bytes_stream();
    let mut buf = Vec::new();
    loop {
        let next_item = match idle_timeout {
            Some(dur) => match tokio::time::timeout(dur, stream.next()).await {
                Ok(item) => item,
                Err(_) => return Err("Upstream read stalled".to_string()),
            },
            None => stream.next().await,
        };
        match next_item {
            Some(Ok(chunk)) => {
                if !chunk.is_empty() {
                    meter.record(chunk.len());
                    buf.extend_from_slice(&chunk);
                }
            }
            Some(Err(e)) => {
                return Err(e.to_string());
            }
            None => break,
        }
    }
    Ok(Bytes::from(buf))
}

/// Computes the exact byte range `(start, end)` for step `step_idx` on a cloud stream starting at
/// `cur_offset`. Uses a progressive fast-start ladder so initial buffering (`Cues`/`moov` + first
/// 2–3 MiB before frame 1 renders) NEVER hits a multi-second head-of-line chunk stall, then ramps
/// smoothly into steady ~4-6s chunks once per-socket bandwidth is calibrated.
#[cfg(test)]
fn next_cloud_range_span(
    cur_offset: u64,
    step_idx: u64,
    req_end: u64,
    steady_chunk_size: u64,
    per_worker_bps: u64,
) -> (u64, u64) {
    next_cloud_range_span_for_mode(
        cur_offset,
        step_idx,
        0,
        req_end,
        steady_chunk_size,
        per_worker_bps,
        false,
    )
}

fn next_cloud_range_span_for_mode(
    cur_offset: u64,
    step_idx: u64,
    req_start: u64,
    req_end: u64,
    steady_chunk_size: u64,
    per_worker_bps: u64,
    is_speedup: bool,
) -> (u64, u64) {
    let total_stream_len = req_end.saturating_sub(req_start).saturating_add(1);
    let remaining = req_end.saturating_sub(cur_offset).saturating_add(1);
    // Small cloud metadata/subtitle ranges (<= 512 KiB, e.g. MKV EOF Cues or external .ass/.srt)
    // split into 16 KiB parallel slices so even 15-20 KiB/s sockets complete them in < 1s.
    let mut span = if total_stream_len <= 512 * 1024 {
        (16 * 1024).min(steady_chunk_size)
    } else if is_speedup {
        if step_idx < 4 {
            (32 * 1024).min(steady_chunk_size)
        } else if step_idx < 12 {
            (128 * 1024).min(steady_chunk_size)
        } else if step_idx < 20 {
            (256 * 1024).min(steady_chunk_size)
        } else if per_worker_bps >= 384 * 1024 {
            // Verified fast `dl-c-*` speedup sockets (>= 384 KiB/s each) jump to full 1-2 MiB chunks
            steady_chunk_size
        } else if per_worker_bps > 0 {
            let adaptive = if per_worker_bps < 24 * 1024 {
                96 * 1024
            } else if per_worker_bps < 64 * 1024 {
                192 * 1024
            } else if per_worker_bps < 160 * 1024 {
                256 * 1024
            } else {
                512 * 1024
            };
            adaptive.min(steady_chunk_size)
        } else {
            // Uncalibrated speedup socket: stay at 256 KiB instead of jumping blindly to 1-2 MiB
            // (eliminates 5-10s head-of-line startup stalls on non-VIP dl-c-* accounts).
            (256 * 1024).min(steady_chunk_size)
        }
    } else if step_idx < 4 {
        (16 * 1024).min(steady_chunk_size)
    } else if step_idx < 12 {
        (32 * 1024).min(steady_chunk_size)
    } else if step_idx < 40 {
        // Steps 0..40 cover 2.11 MiB with max 64 KiB chunk (completes first 2 MiB in ~3.2s even
        // on 20 KiB/s non-VIP sockets without hitting a 96/128 KiB head-of-line startup stall).
        (64 * 1024).min(steady_chunk_size)
    } else if per_worker_bps > 0 {
        let adaptive = if per_worker_bps < 24 * 1024 {
            96 * 1024
        } else if per_worker_bps < 64 * 1024 {
            192 * 1024
        } else if per_worker_bps < 160 * 1024 {
            512 * 1024
        } else if per_worker_bps < 384 * 1024 {
            1024 * 1024
        } else {
            steady_chunk_size
        };
        adaptive.min(steady_chunk_size)
    } else {
        (96 * 1024).min(steady_chunk_size)
    };
    // Tail-splitting near EOF on slow sockets prevents one late chunk from delaying stream finish.
    if remaining <= 4 * 1024 * 1024 && per_worker_bps > 0 && per_worker_bps < 64 * 1024 {
        span = span.min(64 * 1024);
    }
    let end = std::cmp::min(req_end, cur_offset.saturating_add(span - 1));
    (cur_offset, end)
}

/// Streams a single exact byte range `[fetch_start..=fetch_end]` directly into `chunk_tx`
/// as TCP packets arrive (instant first packet for 0ms TTFB, 64 KiB coalescing afterward to cut
/// lock/channel overhead 8x).
///
/// Preserves partial bytes across disconnects, HTTP 429 rate limits, idle stalls, and peer-relative
/// slow-socket restarts by resuming at `Range: bytes={fetch_start + received}-{fetch_end}` so zero
/// work is ever lost and zero duplicate bytes are emitted.
#[allow(clippy::too_many_arguments)]
async fn stream_range_chunk_tauri(
    state: Arc<ProxyState>,
    stream_key: String,
    final_url: String,
    orig_url: String,
    total_size: u64,
    fetch_start: u64,
    fetch_end: u64,
    step_idx: u64,
    ctx: BinaryReqContext,
    is_cloud: bool,
    force_fresh_initial: bool,
    aimd: Option<Arc<CloudAimdState>>,
    chunk_tx: mpsc::UnboundedSender<ChunkStreamMsg>,
    _slot_guard: Option<InFlightSlotGuard>,
) {
    if fetch_start > fetch_end {
        let _ = chunk_tx.send(ChunkStreamMsg::Done);
        return;
    }
    let expected = (fetch_end - fetch_start + 1) as usize;
    let chunk_key = format!("{}::{}..{}", stream_key, fetch_start, fetch_end);

    // Cache hit fast-path (skip cache when explicitly hedging a fresh retry)
    if !force_fresh_initial {
        if let Ok(mut guard) = state.range_cache.lock() {
            if let Some(hit) = guard.get(&chunk_key) {
                if hit.len() == expected {
                    let _ = chunk_tx.send(ChunkStreamMsg::Data(hit));
                    let _ = chunk_tx.send(ChunkStreamMsg::Done);
                    return;
                }
            }
        }
    }

    let mut received: usize = 0;
    let mut cache_accum: Vec<u8> = Vec::with_capacity(expected);
    let mut pending_frame: Vec<u8> = Vec::with_capacity(CLOUD_FRAME_COALESCE_BYTES);
    let mut flushed_first_frame = false;

    let max_failures: usize = if is_cloud { 8 } else { 4 };
    let mut failures: usize = 0;
    let mut slow_restarts: usize = 0;
    let mut prefer_orig = force_fresh_initial;
    let mut force_fresh = force_fresh_initial;
    let mut last_err = format!("Failed fetching Range {}-{}", fetch_start, fetch_end);

    while received < expected {
        if chunk_tx.is_closed() {
            return;
        }
        let cur_start = fetch_start + received as u64;
        let range_val = format!("bytes={}-{}", cur_start, fetch_end);
        let target = if prefer_orig { &orig_url } else { &final_url };
        let client = if force_fresh {
            &state.fresh_client
        } else {
            &state.media_pool_client
        };

        let mut retry_after_ms: Option<u64> = None;
        let mut trigger_slow_restart = false;

        match send_binary_following_redirects(
            client,
            target,
            Some(&range_val),
            &ctx,
            force_fresh,
        )
        .await
        {
            Ok((res, _resolved_url)) => {
                let code = res.status().as_u16();
                if matches!(code, 401 | 403 | 404 | 410 | 412) {
                    if !prefer_orig && final_url != orig_url {
                        if let Ok(mut g) = state.meta_cache.lock() {
                            g.remove(&stream_key);
                        }
                        prefer_orig = true;
                        force_fresh = true;
                        continue;
                    }
                    let _ = chunk_tx.send(ChunkStreamMsg::Err(format!(
                        "Upstream HTTP {} for range {}-{}",
                        code, fetch_start, fetch_end
                    )));
                    return;
                }
                if matches!(code, 429 | 502 | 503 | 504) {
                    if let Some(ref a) = aimd {
                        a.on_rate_limited();
                    }
                    retry_after_ms = parse_retry_after_ms(res.headers());
                    last_err = format!(
                        "Upstream HTTP {} for range {}-{}",
                        code, fetch_start, fetch_end
                    );
                } else if code == 206
                    || (code == 200 && cur_start == 0 && (expected as u64) == total_size)
                {
                    let _worker_guard = ActiveWorkerGuard::new(state.meter.clone());
                    let conn_started = Instant::now();
                    let mut last_flush_at = Instant::now();
                    let mut conn_got: usize = 0;
                    let mut last_speed_sample_ms: u64 = 0;
                    let mut stream = res.bytes_stream();
                    let can_slow_restart = is_cloud && slow_restarts < MAX_SLOW_SOCKET_RESTARTS;

                    loop {
                        if chunk_tx.is_closed() {
                            return;
                        }
                        let stream_per_w = aimd
                            .as_ref()
                            .map(|a| a.per_worker_bps())
                            .unwrap_or_else(|| state.meter.per_worker_bps());
                        let is_slow_or_uncalibrated =
                            stream_per_w == 0 || stream_per_w < 40 * 1024;
                        let stall_ms = if is_slow_or_uncalibrated {
                            STALL_IDLE_RESTART_SLOW_MS
                        } else {
                            STALL_IDLE_RESTART_FAST_MS
                        };
                        let next_item = if is_cloud {
                            match tokio::time::timeout(
                                Duration::from_millis(stall_ms),
                                stream.next(),
                            )
                            .await
                            {
                                Ok(item) => item,
                                Err(_) => {
                                    // Socket stalled with 0 bytes -> rotate & resume!
                                    trigger_slow_restart = true;
                                    last_err = format!(
                                        "Stalled socket on range {}-{}",
                                        fetch_start, fetch_end
                                    );
                                    break;
                                }
                            }
                        } else {
                            stream.next().await
                        };

                        match next_item {
                            Some(Ok(pkt)) => {
                                if pkt.is_empty() {
                                    continue;
                                }
                                let remaining = expected - received;
                                let take = std::cmp::min(remaining, pkt.len());
                                let slice = if take == pkt.len() {
                                    pkt
                                } else {
                                    pkt.slice(0..take)
                                };
                                state.meter.record(take);
                                received += take;
                                conn_got += take;
                                cache_accum.extend_from_slice(&slice);
                                if !is_cloud || !flushed_first_frame {
                                    flushed_first_frame = true;
                                    last_flush_at = Instant::now();
                                    if !pending_frame.is_empty() {
                                        let flush = Bytes::from(std::mem::take(&mut pending_frame));
                                        if chunk_tx.send(ChunkStreamMsg::Data(flush)).is_err() {
                                            return;
                                        }
                                    }
                                    if chunk_tx.send(ChunkStreamMsg::Data(slice)).is_err() {
                                        return;
                                    }
                                } else {
                                    pending_frame.extend_from_slice(&slice);
                                    if pending_frame.len() >= CLOUD_FRAME_COALESCE_BYTES
                                        || last_flush_at.elapsed()
                                            >= Duration::from_millis(CLOUD_FRAME_MAX_DELAY_MS)
                                        || received >= expected
                                    {
                                        last_flush_at = Instant::now();
                                        let flush = Bytes::from(std::mem::take(&mut pending_frame));
                                        if chunk_tx.send(ChunkStreamMsg::Data(flush)).is_err() {
                                            return;
                                        }
                                    }
                                }
                                if received >= expected {
                                    break;
                                }
                                // Update true per-stream socket EWMA speed (every ~500ms or on completion)
                                // and run peer-relative slow-socket detector for outlier rotation.
                                let elapsed_ms = conn_started.elapsed().as_millis() as u64;
                                if is_cloud
                                    && elapsed_ms >= 500
                                    && elapsed_ms.saturating_sub(last_speed_sample_ms) >= 500
                                {
                                    last_speed_sample_ms = elapsed_ms;
                                    let own_bps =
                                        (conn_got as u64).saturating_mul(1000) / elapsed_ms.max(1);
                                    let cur_ewma = aimd
                                        .as_ref()
                                        .map(|a| a.per_worker_bps())
                                        .unwrap_or_else(|| state.meter.per_worker_bps());
                                    // Avoid polluting EWMA with stalled outliers once fleet baseline exists
                                    if cur_ewma == 0 || own_bps >= (cur_ewma / 2) {
                                        if let Some(ref a) = aimd {
                                            a.record_stream_socket_speed(own_bps);
                                        } else {
                                            state.meter.record_socket_speed(own_bps);
                                        }
                                    }
                                }
                                let grace_ms = if is_slow_or_uncalibrated {
                                    SLOW_SOCKET_GRACE_SLOW_MS
                                } else {
                                    SLOW_SOCKET_GRACE_FAST_MS
                                };
                                if can_slow_restart && elapsed_ms >= grace_ms {
                                    let own_bps =
                                        (conn_got as u64).saturating_mul(1000) / elapsed_ms.max(1);
                                    let floor = aimd
                                        .as_ref()
                                        .map(|a| a.slow_socket_floor(own_bps))
                                        .unwrap_or_else(|| state.meter.slow_socket_floor(own_bps));
                                    if own_bps < floor {
                                        trigger_slow_restart = true;
                                        break;
                                    }
                                }
                            }
                            Some(Err(e)) => {
                                last_err = e.to_string();
                                break;
                            }
                            None => {
                                if received < expected {
                                    last_err = format!(
                                        "Truncated range {}-{} ({}/{})",
                                        fetch_start, fetch_end, received, expected
                                    );
                                }
                                break;
                            }
                        }
                    }

                    if !pending_frame.is_empty() {
                        let flush = Bytes::from(std::mem::take(&mut pending_frame));
                        if chunk_tx.send(ChunkStreamMsg::Data(flush)).is_err() {
                            return;
                        }
                    }

                    if received >= expected {
                        if is_cloud && conn_got >= 16 * 1024 {
                            let elapsed_ms = conn_started.elapsed().as_millis() as u64;
                            if elapsed_ms >= 100 {
                                let final_bps =
                                    (conn_got as u64).saturating_mul(1000) / elapsed_ms.max(1);
                                if let Some(ref a) = aimd {
                                    a.record_stream_socket_speed(final_bps);
                                } else {
                                    state.meter.record_socket_speed(final_bps);
                                }
                            }
                        }
                        if cache_accum.len() == expected {
                            if let Ok(mut guard) = state.range_cache.lock() {
                                guard.insert(
                                    chunk_key,
                                    Bytes::from(cache_accum),
                                    state.profile.max_range_cache_chunks,
                                    state.profile.max_range_cache_bytes,
                                );
                            }
                        }
                        let _ = chunk_tx.send(ChunkStreamMsg::Done);
                        return;
                    }
                } else {
                    last_err = format!(
                        "Unexpected HTTP {} for range {}-{}",
                        code, fetch_start, fetch_end
                    );
                }
            }
            Err(e) => {
                last_err = e;
            }
        }

        if trigger_slow_restart {
            slow_restarts += 1;
            state.meter.slow_restarts.fetch_add(1, Ordering::Relaxed);
            // Switch onto a fresh socket via orig_url so 302 can steer away from a bad edge node
            force_fresh = true;
            prefer_orig = true;
            continue;
        }

        failures += 1;
        if failures >= max_failures {
            let _ = chunk_tx.send(ChunkStreamMsg::Err(last_err));
            return;
        }
        // Alternate to orig_url on later retries in case signed edge URL drifted
        if failures >= 2 && final_url != orig_url {
            prefer_orig = !prefer_orig;
        }
        // Keep persistent keep-alive connections across 429 backoff; only rotate onto a fresh
        // socket on odd network/truncation errors.
        force_fresh = retry_after_ms.is_none() && (failures % 2 == 1);
        let backoff_ms = retry_after_ms.unwrap_or_else(|| {
            let base = (250u64).saturating_mul(1u64 << failures.min(4));
            let jitter = (step_idx.wrapping_mul(37) % 180) + 40;
            (base + jitter).min(4000)
        });
        tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
    }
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
        let _ = tokio::time::timeout(Duration::from_secs(25), notify.notified()).await;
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
    let mut ctx = BinaryReqContext {
        ua: plan.ua.clone(),
        referer: plan.referer.clone(),
        origin: plan.origin.clone(),
        cookie: plan.cookie.clone(),
        hosts: plan.hosts.clone(),
        is_cloud: plan.is_cloud,
        extra: plan.extra_headers.clone(),
    };
    let mut tried_403_recovery = false;

    let mut last_err = String::from("Failed fetching HLS segment");
    for attempt in 0..4 {
        let use_fresh = attempt > 1;
        let client = if use_fresh {
            &state.fresh_client
        } else {
            &state.media_pool_client
        };

        match send_binary_following_redirects(client, raw_url, None, &ctx, use_fresh).await {
            Ok((res, final_url)) => {
                let code = res.status().as_u16();
                if !plan.is_cloud
                    && matches!(code, 401 | 403)
                    && !tried_403_recovery
                    && attempt < 3
                {
                    tried_403_recovery = true;
                    ctx.referer = None;
                    ctx.origin = None;
                    if ctx.ua == "okhttp/3.15" || ctx.ua.is_empty() {
                        ctx.ua = FALLBACK_BROWSER_UA.to_string();
                    }
                    last_err = format!("HTTP {}", code);
                    continue;
                }
                if matches!(code, 429 | 502 | 503 | 504) && attempt < 3 {
                    if code == 429 {
                        state.meter.http_429_count.fetch_add(1, Ordering::Relaxed);
                    }
                    last_err = format!("HTTP {}", code);
                    let wait_ms = parse_retry_after_ms(res.headers())
                        .unwrap_or(250 * (attempt as u64 + 1));
                    tokio::time::sleep(Duration::from_millis(wait_ms)).await;
                    continue;
                }
                if !res.status().is_success() {
                    return Err(format!("HTTP {}", code));
                }
                let mut ct = res
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("video/mp2t")
                    .to_string();

                let seg_idle = if plan.is_cloud && attempt < 3 {
                    Some(Duration::from_millis(CLOUD_HLS_SEG_READ_IDLE_MS))
                } else {
                    None
                };
                match read_response_metered_with_idle_timeout(res, state.meter.clone(), seg_idle).await {
                    Ok(full) => {
                        let should_strip =
                            plan.strip_ts || looks_like_disguised_image_segment(&ct, &full);
                        let out_bytes = if should_strip {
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
                last_err = e;
            }
        }
        if attempt < 3 {
            tokio::time::sleep(Duration::from_millis(200 * (attempt as u64 + 1))).await;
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

struct ColdProbePayload {
    status: u16,
    headers: HeaderMap,
    final_url: String,
    body: Bytes,
}

async fn run_single_cold_probe(
    client: reqwest::Client,
    target_url: String,
    range_val: String,
    ctx: BinaryReqContext,
    force_close: bool,
    meter: Arc<ThroughputMeter>,
) -> Result<ColdProbePayload, String> {
    let (res, final_url) = send_binary_following_redirects(
        &client,
        &target_url,
        Some(&range_val),
        &ctx,
        force_close,
    )
    .await?;
    let status = res.status().as_u16();
    let headers = res.headers().clone();
    if matches!(status, 401 | 403 | 404 | 410 | 412 | 451) || status != 206 {
        return Ok(ColdProbePayload {
            status,
            headers,
            final_url,
            body: Bytes::new(),
        });
    }
    let is_m3u8 = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_ascii_lowercase().contains("mpegurl"))
        .unwrap_or(false);
    if is_m3u8 {
        return Ok(ColdProbePayload {
            status,
            headers,
            final_url,
            body: Bytes::new(),
        });
    }
    let body = read_response_metered(res, meter).await?;
    Ok(ColdProbePayload {
        status,
        headers,
        final_url,
        body,
    })
}

/// Fetches the cold metadata probe (`bytes=0-{probe_bytes-1}`). On cloud netdisks, races a
/// hedged backup request on `fresh_client` (next rotated IPv4 edge IP) if the primary socket
/// stalls past `hedge_ms`, eliminating 5-15s cold edge-node startup hangs without adding extra
/// requests when the primary responds promptly.
async fn fetch_cold_meta_probe_tauri(
    state: &Arc<ProxyState>,
    target_url: &str,
    range_val: &str,
    ctx: &BinaryReqContext,
    is_cloud_hint: bool,
    is_speedup_hint: bool,
) -> Option<ColdProbePayload> {
    let primary = run_single_cold_probe(
        state.media_pool_client.clone(),
        target_url.to_string(),
        range_val.to_string(),
        ctx.clone(),
        false,
        state.meter.clone(),
    );

    if !is_cloud_hint {
        if let Ok(ok) = primary.await {
            return Some(ok);
        }
        return run_single_cold_probe(
            state.fresh_client.clone(),
            target_url.to_string(),
            range_val.to_string(),
            ctx.clone(),
            true,
            state.meter.clone(),
        )
        .await
        .ok();
    }

    let hedge_ms = if is_speedup_hint {
        CLOUD_SPEEDUP_PROBE_HEDGE_MS
    } else {
        CLOUD_COLD_PROBE_HEDGE_MS
    };
    tokio::pin!(primary);
    match tokio::time::timeout(Duration::from_millis(hedge_ms), &mut primary).await {
        Ok(Ok(ok)) => return Some(ok),
        Ok(Err(_)) => {
            return run_single_cold_probe(
                state.fresh_client.clone(),
                target_url.to_string(),
                range_val.to_string(),
                ctx.clone(),
                true,
                state.meter.clone(),
            )
            .await
            .ok();
        }
        Err(_) => {}
    }

    let backup = run_single_cold_probe(
        state.fresh_client.clone(),
        target_url.to_string(),
        range_val.to_string(),
        ctx.clone(),
        true,
        state.meter.clone(),
    );
    tokio::pin!(backup);
    tokio::select! {
        res = &mut primary => match res {
            Ok(ok) => Some(ok),
            Err(_) => backup.await.ok(),
        },
        res = &mut backup => match res {
            Ok(ok) => Some(ok),
            Err(_) => primary.await.ok(),
        },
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

    let mut chosen_res: Option<(reqwest::Response, String)> = None;
    for attempt in 0..2 {
        let target = if attempt == 0 {
            meta.final_url.as_str()
        } else {
            orig_url
        };
        let fetched = if attempt == 0 && ctx.is_cloud {
            let primary = send_binary_following_redirects(
                &state.media_pool_client,
                target,
                Some(&range_val),
                ctx,
                false,
            );
            tokio::pin!(primary);
            match tokio::time::timeout(
                Duration::from_millis(CLOUD_COLD_PROBE_HEDGE_MS),
                &mut primary,
            )
            .await
            {
                Ok(res) => res,
                Err(_) => {
                    let backup = send_binary_following_redirects(
                        &state.fresh_client,
                        orig_url,
                        Some(&range_val),
                        ctx,
                        true,
                    );
                    tokio::pin!(backup);
                    tokio::select! {
                        r = &mut primary => match r {
                            Ok(v) => Ok(v),
                            Err(_) => backup.await,
                        },
                        r = &mut backup => match r {
                            Ok(v) => Ok(v),
                            Err(_) => primary.await,
                        },
                    }
                }
            }
        } else {
            send_binary_following_redirects(
                &state.media_pool_client,
                target,
                Some(&range_val),
                ctx,
                false,
            )
            .await
        };
        if let Ok((res, resolved)) = fetched {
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
                chosen_res = Some((res, resolved));
                break;
            }
        }
    }

    let (up_res, final_resolved_url) = chosen_res?;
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
    if let Ok(hv) = HeaderValue::from_str(&final_resolved_url) {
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
                    Some((
                        Ok::<Bytes, std::io::Error>(out),
                        (s, remaining - take as u64, meter, guard),
                    ))
                }
                Some(Err(e)) => Some((
                    Err(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        e.to_string(),
                    )),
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
        let is_cloud_hint = is_cloud_netdisk_stream(normalized_target, normalized_target, &ctx);
        let is_speedup_hint = is_cloud_hint
            && is_quark_speedup_stream(normalized_target, normalized_target, &ctx);
        let probe_bytes = if is_cloud_hint {
            RANGE_CLOUD_PROBE_BYTES
        } else {
            RANGE_PROBE_BYTES
        };
        let range_val = format!("bytes=0-{}", probe_bytes - 1);
        let probe_payload = fetch_cold_meta_probe_tauri(
            &state,
            normalized_target,
            &range_val,
            &ctx,
            is_cloud_hint,
            is_speedup_hint,
        )
        .await?;

        let code = probe_payload.status;
        if matches!(code, 401 | 403 | 404 | 410 | 412 | 451) {
            if !is_cloud_hint && matches!(code, 401 | 403 | 412) {
                // Non-cloud anti-hotlink CDNs may reject synthetic Range probes with 403/412;
                // fall through cleanly to standard single-GET handling & 403 header recovery.
                return None;
            }
            let st = StatusCode::from_u16(code).unwrap_or(StatusCode::FORBIDDEN);
            return Some((st, cors_headers()).into_response());
        }
        let upstream_ct = probe_payload
            .headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let content_disp = probe_payload
            .headers
            .get("content-disposition")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let total_opt = if code == 206 {
            probe_payload
                .headers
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
        let probe_buf = probe_payload.body;
        if probe_buf.is_empty() || probe_buf.starts_with(b"#EXTM3U") {
            return None;
        }
        let inferred_ct = infer_media_content_type(
            upstream_ct.as_deref(),
            normalized_target,
            &probe_payload.final_url,
            content_disp.as_deref(),
            &probe_buf,
        );
        let expected_probe = std::cmp::min(total_size, probe_bytes) as usize;
        let probe_head = if probe_buf.len() > expected_probe {
            probe_buf.slice(0..expected_probe)
        } else {
            probe_buf
        };
        let meta = StreamMeta {
            final_url: probe_payload.final_url,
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
    let is_quark_speedup =
        is_cloud && is_quark_speedup_stream(normalized_target, &meta.final_url, &ctx);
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

    // Fast Path 3: Adaptive Persistent Multi-Socket HTTP/1.1 Streaming Range Accelerator
    // - Sustained 2 MiB chunks on Desktop Cloud (1 MiB Mobile, 512 KiB TV/Standard)
    // - Zero head-of-line delay: packets from `cursor` flush live as TCP bytes arrive
    // - Persistent keep-alive sockets (zero `Connection: close` TLS storm)
    // - AIMD dynamic concurrency (16 -> 32 -> 48 -> 64x on throttled cloud, smooth backoff on 429)
    // - Peer-relative slow-socket rotation + partial-byte resume
    let cfg = state.profile;
    let chunk_size = if is_cloud {
        cfg.cloud_chunk_size
    } else {
        RANGE_CHUNK_SIZE
    };
    let (init_workers, ramp_workers, base_workers, max_workers, accel_label) =
        if is_cloud {
            resolve_cloud_worker_plan(cfg, is_quark_speedup)
        } else {
            (
                cfg.std_initial_workers,
                cfg.std_ramp_workers,
                cfg.std_parallel_workers,
                cfg.std_parallel_workers,
                cfg.std_accel_label,
            )
        };
    state.meter.set_accel_mode(accel_label);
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

        let mut next_step_idx: u64 = 0;
        let mut next_offset: u64 = stream_start;
        let mut cursor_step: u64 = 0;
        let mut window = WindowGuard::new();
        let in_flight_workers = Arc::new(AtomicUsize::new(0));
        let worker_done_notify = Arc::new(Notify::new());
        let mut buffered_bytes: usize = 0;
        let max_cloud_buffer_bytes = std::cmp::max(
            20 * 1024 * 1024usize,
            std::cmp::min(
                cfg.max_range_cache_bytes,
                (max_workers + cfg.cloud_extra_lookahead) * (chunk_size as usize),
            ),
        );
        let aimd = if is_cloud {
            Some(Arc::new(CloudAimdState::new(
                init_workers,
                8.min(init_workers),
                max_workers,
                state.meter.clone(),
            )))
        } else {
            None
        };

        let compute_target_workers = |delivered: usize, active_in_flight: usize| -> usize {
            if let Some(ref a) = aimd {
                if delivered >= 1 || a.elapsed_ms() >= 180 {
                    a.set_target_at_least(ramp_workers);
                }
                if delivered >= 2 || a.elapsed_ms() >= 420 {
                    a.set_target_at_least(base_workers);
                    a.maybe_probe_up(active_in_flight);
                }
                a.current_target()
            } else if delivered == 0 {
                init_workers
            } else if delivered == 1 {
                ramp_workers
            } else {
                base_workers
            }
        };

        macro_rules! refill_window {
            ($delivered:expr) => {{
                let active_snapshot = in_flight_workers.load(Ordering::Relaxed);
                let target_workers = compute_target_workers($delivered, active_snapshot);
                let max_window_slots = if is_cloud {
                    target_workers + cfg.cloud_extra_lookahead
                } else {
                    target_workers
                };
                while next_offset <= req_end && !tx.is_closed() {
                    if is_cloud {
                        let active_now = in_flight_workers.load(Ordering::Relaxed);
                        if active_now >= target_workers
                            || window.tasks.len() >= max_window_slots
                            || buffered_bytes >= max_cloud_buffer_bytes
                        {
                            break;
                        }
                    } else if window.tasks.len() >= target_workers {
                        break;
                    }

                    let step = next_step_idx;
                    next_step_idx += 1;
                    let (s, e) = if is_cloud {
                        let per_w = aimd
                            .as_ref()
                            .map(|a| a.per_worker_bps())
                            .unwrap_or_else(|| state.meter.per_worker_bps());
                        next_cloud_range_span_for_mode(
                            next_offset,
                            step,
                            stream_start,
                            req_end,
                            chunk_size,
                            per_w,
                            is_quark_speedup,
                        )
                    } else {
                        let end = std::cmp::min(req_end, next_offset.saturating_add(chunk_size - 1));
                        (next_offset, end)
                    };
                    next_offset = e.saturating_add(1);
                    let expected_len = (e - s + 1) as usize;
                    buffered_bytes = buffered_bytes.saturating_add(expected_len);

                    let (chunk_tx, chunk_rx) = mpsc::unbounded_channel::<ChunkStreamMsg>();
                    let done_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
                    let slot_guard = InFlightSlotGuard::new(
                        in_flight_workers.clone(),
                        done_flag.clone(),
                        worker_done_notify.clone(),
                    );
                    let st = state.clone();
                    let sk = stream_key.clone();
                    let fu = meta.final_url.clone();
                    let ou = orig_url.clone();
                    let ts = meta.total_size;
                    let c = ctx.clone();
                    let aimd_clone = aimd.clone();
                    let handle = tokio::spawn(async move {
                        stream_range_chunk_tauri(
                            st,
                            sk,
                            fu,
                            ou,
                            ts,
                            s,
                            e,
                            step,
                            c,
                            is_cloud,
                            false,
                            aimd_clone,
                            chunk_tx,
                            Some(slot_guard),
                        )
                        .await;
                    });
                    window.tasks.insert(
                        step,
                        WindowTaskEntry {
                            handle,
                            rx: chunk_rx,
                            fetch_start: s,
                            fetch_end: e,
                            reserved_bytes: expected_len,
                            done_flag,
                        },
                    );
                }
            }};
        }

        while next_offset <= req_end || !window.tasks.is_empty() {
            if tx.is_closed() {
                break;
            }

            // On non-cloud hosts keep strict downstream backpressure before dispatching more chunks;
            // on cloud hosts rely on `max_cloud_buffer_bytes` so slow consumer bursts never starve workers.
            if !is_cloud && tx.reserve().await.is_err() {
                break;
            }

            refill_window!(delivered_chunks);

            let Some(mut entry) = window.tasks.remove(&cursor_step) else {
                break;
            };
            let current_step = cursor_step;
            cursor_step += 1;

            let expected_chunk_bytes = entry.fetch_end - entry.fetch_start + 1;
            let mut primary_pos: u64 = 0;
            let mut delivered_pos: u64 = 0;
            let mut chunk_ok = false;
            let cursor_started = Instant::now();
            let mut last_delivery_at = Instant::now();

            // Optional hedged backup worker racing a slow/stalled head-of-line cloud chunk
            let mut hedge_handle: Option<tokio::task::JoinHandle<()>> = None;
            let mut hedge_rx: Option<mpsc::UnboundedReceiver<ChunkStreamMsg>> = None;
            let mut hedge_pos: u64 = 0;
            let mut hedge_spawned = false;
            let mut primary_aborted = false;

            let mut tick_interval = tokio::time::interval(Duration::from_millis(200));
            tick_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

            // Stream packets from head-of-line chunk while continuously refilling completed cloud slots!
            loop {
                if delivered_pos >= expected_chunk_bytes {
                    chunk_ok = true;
                    break;
                }

                // Launch a hedged fresh-connection backup ONLY when head-of-line cloud chunk
                // genuinely stalls (0 bytes) or crawls well below peer per-socket EWMA speed.
                if is_cloud && !hedge_spawned && !primary_aborted {
                    let rem = expected_chunk_bytes.saturating_sub(delivered_pos);
                    if rem >= HEDGE_MIN_REMAINING_BYTES {
                        let is_startup_step = current_step < STARTUP_HEDGE_STEPS;
                        let idle_trigger_ms = if is_startup_step {
                            STARTUP_HEDGE_IDLE_TRIGGER_MS
                        } else {
                            HEDGE_IDLE_TRIGGER_MS
                        };
                        let lag_delay_ms = if is_startup_step {
                            STARTUP_HEDGE_LAG_DELAY_MS
                                .min(cfg.cloud_hedge_delay.as_millis() as u64)
                        } else {
                            cfg.cloud_hedge_delay.as_millis() as u64
                        };
                        let idle_stall = last_delivery_at.elapsed()
                            >= Duration::from_millis(idle_trigger_ms);
                        let cursor_ms = cursor_started.elapsed().as_millis() as u64;
                        let peer_bps = aimd
                            .as_ref()
                            .map(|a| a.per_worker_bps())
                            .unwrap_or_else(|| state.meter.per_worker_bps());
                        let ahead_done = window
                            .tasks
                            .values()
                            .filter(|t| t.done_flag.load(Ordering::Acquire))
                            .count();
                        let cursor_bps = if cursor_ms >= 850 {
                            delivered_pos.saturating_mul(1000) / cursor_ms.max(1)
                        } else {
                            u64::MAX
                        };
                        let lag_stall = cursor_ms >= lag_delay_ms
                            && ahead_done >= 2
                            && peer_bps > 0
                            && cursor_bps < (peer_bps * 50) / 100;
                        if idle_stall || lag_stall {
                            hedge_spawned = true;
                            let hedge_start = entry.fetch_start + delivered_pos;
                            hedge_pos = delivered_pos;
                            let (h_tx, h_rx) = mpsc::unbounded_channel::<ChunkStreamMsg>();
                            let st = state.clone();
                            let sk = stream_key.clone();
                            let fu = meta.final_url.clone();
                            let ou = orig_url.clone();
                            let ts = meta.total_size;
                            let c = ctx.clone();
                            let aimd_clone = aimd.clone();
                            let h_end = entry.fetch_end;
                            let handle = tokio::spawn(async move {
                                stream_range_chunk_tauri(
                                    st,
                                    sk,
                                    fu,
                                    ou,
                                    ts,
                                    hedge_start,
                                    h_end,
                                    current_step,
                                    c,
                                    true,
                                    true,
                                    aimd_clone,
                                    h_tx,
                                    None,
                                )
                                .await;
                            });
                            hedge_handle = Some(handle);
                            hedge_rx = Some(h_rx);
                        }
                    }
                }

                enum CursorEvent {
                    Closed,
                    Primary(Option<ChunkStreamMsg>),
                    Hedge(Option<ChunkStreamMsg>),
                    Refill,
                }

                let ev = tokio::select! {
                    biased;
                    _ = tx.closed() => CursorEvent::Closed,
                    item = entry.rx.recv(), if !primary_aborted => CursorEvent::Primary(item),
                    item = async {
                        match hedge_rx.as_mut() {
                            Some(rx_h) => rx_h.recv().await,
                            None => std::future::pending().await,
                        }
                    }, if hedge_rx.is_some() => CursorEvent::Hedge(item),
                    _ = worker_done_notify.notified(), if is_cloud => CursorEvent::Refill,
                    _ = tick_interval.tick(), if is_cloud => CursorEvent::Refill,
                };

                match ev {
                    CursorEvent::Closed => {
                        entry.handle.abort();
                        if let Some(h) = hedge_handle.take() {
                            h.abort();
                        }
                        return;
                    }
                    CursorEvent::Refill => {
                        refill_window!(delivered_chunks);
                    }
                    CursorEvent::Primary(msg) => match msg {
                        Some(ChunkStreamMsg::Data(pkt)) => {
                            let pkt_start = primary_pos;
                            let pkt_end = pkt_start + pkt.len() as u64;
                            primary_pos = pkt_end;
                            if pkt_end > delivered_pos {
                                let skip = (delivered_pos - pkt_start) as usize;
                                let out = if skip == 0 { pkt } else { pkt.slice(skip..) };
                                delivered_pos = pkt_end;
                                last_delivery_at = Instant::now();
                                let Ok(permit) = tx.reserve().await else {
                                    entry.handle.abort();
                                    if let Some(h) = hedge_handle.take() {
                                        h.abort();
                                    }
                                    return;
                                };
                                permit.send(Ok(out));
                            }
                        }
                        Some(ChunkStreamMsg::Done) => {
                            if delivered_pos >= expected_chunk_bytes {
                                chunk_ok = true;
                                break;
                            }
                            primary_aborted = true;
                            if hedge_rx.is_none() {
                                chunk_ok = true;
                                break;
                            }
                        }
                        Some(ChunkStreamMsg::Err(msg)) => {
                            if hedge_rx.is_some() {
                                primary_aborted = true;
                            } else {
                                let _ = tx
                                    .send(Err(std::io::Error::new(
                                        std::io::ErrorKind::UnexpectedEof,
                                        msg,
                                    )))
                                    .await;
                                break;
                            }
                        }
                        None => {
                            if delivered_pos >= expected_chunk_bytes {
                                chunk_ok = true;
                                break;
                            }
                            if hedge_rx.is_some() {
                                primary_aborted = true;
                            } else {
                                let _ = tx
                                    .send(Err(std::io::Error::new(
                                        std::io::ErrorKind::UnexpectedEof,
                                        format!("Chunk step {} worker ended prematurely", current_step),
                                    )))
                                    .await;
                                break;
                            }
                        }
                    },
                    CursorEvent::Hedge(msg) => match msg {
                        Some(ChunkStreamMsg::Data(pkt)) => {
                            let pkt_start = hedge_pos;
                            let pkt_end = pkt_start + pkt.len() as u64;
                            hedge_pos = pkt_end;
                            if pkt_end > delivered_pos {
                                let skip = (delivered_pos - pkt_start) as usize;
                                let out = if skip == 0 { pkt } else { pkt.slice(skip..) };
                                delivered_pos = pkt_end;
                                last_delivery_at = Instant::now();
                                // Hedge overtook slow primary: abort slow primary immediately
                                if !primary_aborted && hedge_pos > primary_pos + 32 * 1024 {
                                    primary_aborted = true;
                                    entry.handle.abort();
                                }
                                let Ok(permit) = tx.reserve().await else {
                                    entry.handle.abort();
                                    if let Some(h) = hedge_handle.take() {
                                        h.abort();
                                    }
                                    return;
                                };
                                permit.send(Ok(out));
                            }
                        }
                        Some(ChunkStreamMsg::Done) => {
                            hedge_rx = None;
                            if delivered_pos >= expected_chunk_bytes {
                                chunk_ok = true;
                                break;
                            }
                            if primary_aborted {
                                break;
                            }
                        }
                        Some(ChunkStreamMsg::Err(msg)) => {
                            hedge_rx = None;
                            if primary_aborted {
                                let _ = tx
                                    .send(Err(std::io::Error::new(
                                        std::io::ErrorKind::UnexpectedEof,
                                        msg,
                                    )))
                                    .await;
                                break;
                            }
                        }
                        None => {
                            hedge_rx = None;
                            if delivered_pos >= expected_chunk_bytes {
                                chunk_ok = true;
                                break;
                            }
                            if primary_aborted {
                                let _ = tx
                                    .send(Err(std::io::Error::new(
                                        std::io::ErrorKind::UnexpectedEof,
                                        format!("Chunk step {} hedge ended prematurely", current_step),
                                    )))
                                    .await;
                                break;
                            }
                        }
                    },
                }
            }

            if !primary_aborted {
                entry.handle.abort();
            }
            if let Some(h) = hedge_handle.take() {
                h.abort();
            }
            buffered_bytes = buffered_bytes.saturating_sub(entry.reserved_bytes);

            if !chunk_ok {
                break;
            }
            delivered_chunks += 1;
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
            r#"{{"bps":{},"activeWorkers":{},"targetWorkers":{},"perWorkerBps":{},"http429Count":{},"slowRestarts":{},"plateauLocked":{},"accelMode":"{}"}}"#,
            state.meter.current_bps(),
            state.meter.active_workers.load(Ordering::Relaxed),
            state.meter.last_target_workers.load(Ordering::Relaxed),
            state.meter.per_worker_bps(),
            state.meter.http_429_count.load(Ordering::Relaxed),
            state.meter.slow_restarts.load(Ordering::Relaxed),
            state.meter.plateau_locked.load(Ordering::Relaxed),
            state.meter.accel_mode()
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
                    extra_headers: payload.extra_headers,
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

    let explicit_ua_supplied = header_str("x-tvbox-ua")
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
        || query
            .ua
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
    let mut custom_ua = header_str("x-tvbox-ua")
        .or(query.ua)
        .unwrap_or_else(|| "okhttp/3.15".to_string());
    let mut custom_referer = header_str("x-tvbox-referer").or(query.referer);
    let mut custom_origin = header_str("x-tvbox-origin").or(query.origin);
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

    let mut parsed_extra_headers: BTreeMap<String, String> = query
        .eh
        .as_deref()
        .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(s).ok())
        .unwrap_or_default();
    if let Some(hdr_map) = extra_headers_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(s).ok())
    {
        for (k, v) in hdr_map {
            parsed_extra_headers.insert(k, v);
        }
    }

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

    // Fast Path B: Adaptive Multi-Socket HTTP/1.1 Range Chunk Streamer (up to 32x on Cloud Netdisks).
    // Never fire a synthetic Range cold probe on M3U8 playlists or non-Range dynamic/signed URLs
    // (which can burn single-use anti-hotlink tokens or trigger spurious Range-rejected HTTP 403s).
    let allow_range_accel = is_cloud
        || (!looks_like_m3u8_target_url(&normalized_target)
            && (range_hdr.is_some() || looks_like_progressive_binary_url(&normalized_target)));
    if (method == Method::GET || method == Method::HEAD)
        && is_media
        && allow_range_accel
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

    let orig_normalized_target = normalized_target.clone();
    let mut current_url = normalized_target;
    let mut current_method = match method.as_str() {
        "HEAD" => reqwest::Method::HEAD,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        _ => reqwest::Method::GET,
    };

    let manual_redirects = capture_cookies
        || ((is_media || is_cloud) && !cookie_jar.is_empty())
        || hosts_rule.is_some()
        || !parsed_extra_headers.is_empty();
    let max_hops = if manual_redirects { 8 } else { 1 };
    let active_client = if capture_cookies {
        &state.manual_client
    } else if manual_redirects {
        &state.media_pool_client
    } else {
        &state.follow_client
    };
    let start_url_for_redirect = current_url.clone();
    let mut keep_cookie_on_hop = true;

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
        if keep_cookie_on_hop && !cookie_jar.is_empty() {
            builder = builder.header("Cookie", serialize_cookie_jar(&cookie_jar));
        }
        if let Some(oh) = orig_host {
            builder = builder.header("Host", oh);
        }
        if hop == 0 || (manual_redirects && !capture_cookies) {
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
                if manual_redirects && matches!(code, 301 | 302 | 303 | 307 | 308) {
                    if let Some(loc) = up_res
                        .headers()
                        .get("location")
                        .and_then(|v| v.to_str().ok())
                    {
                        if let Ok(base_parsed) = Url::parse(&current_url) {
                            if let Ok(next_parsed) = base_parsed.join(loc.trim()) {
                                let next_str = next_parsed.to_string();
                                if !capture_cookies {
                                    keep_cookie_on_hop = keep_cookie_on_hop
                                        && same_or_trusted_cloud_redirect(
                                            &start_url_for_redirect,
                                            &next_str,
                                            is_cloud,
                                        );
                                }
                                current_url = next_str;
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

    let Some(mut up_res) = last_res else {
        return (
            StatusCode::BAD_GATEWAY,
            cors_headers(),
            r#"{"error":"Empty upstream response"}"#,
        )
            .into_response();
    };

    let mut status = StatusCode::from_u16(up_res.status().as_u16()).unwrap_or(StatusCode::OK);

    // Smart HTTP 403/401 recovery for non-cloud VOD/live streams:
    // Many third-party CDNs return 403 when a spider attaches a mismatched Referer/Origin OR
    // when no custom UA was given and our default `okhttp/3.15` hits a WAF rule.
    if (is_media || is_live)
        && !is_cloud
        && !capture_cookies
        && method == Method::GET
        && matches!(status, StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED)
    {
        let mut candidates: Vec<(String, Option<String>, Option<String>)> = Vec::new();
        if custom_referer.is_some() || custom_origin.is_some() {
            candidates.push((custom_ua.clone(), None, None));
        }
        if !explicit_ua_supplied
            || custom_ua.eq_ignore_ascii_case("okhttp/3.15")
            || custom_referer.is_some()
        {
            candidates.push((FALLBACK_BROWSER_UA.to_string(), None, None));
        }
        for (try_ua, try_ref, try_org) in candidates {
            let retry_ctx = BinaryReqContext {
                ua: try_ua.clone(),
                referer: try_ref.clone(),
                origin: try_org.clone(),
                cookie: if cookie_jar.is_empty() {
                    None
                } else {
                    Some(serialize_cookie_jar(&cookie_jar))
                },
                hosts: hosts_rule.clone(),
                is_cloud: false,
                extra: parsed_extra_headers.clone(),
            };
            if let Ok((retry_res, _)) = send_binary_following_redirects(
                &state.media_pool_client,
                &orig_normalized_target,
                range_hdr.as_deref(),
                &retry_ctx,
                false,
            )
            .await
            {
                let retry_code = retry_res.status().as_u16();
                if (200..300).contains(&retry_code) {
                    custom_ua = try_ua;
                    custom_referer = try_ref;
                    custom_origin = try_org;
                    status = StatusCode::from_u16(retry_code).unwrap_or(StatusCode::OK);
                    up_res = retry_res;
                    break;
                }
            }
        }
    }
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
    let is_baidu_streaming =
        target_lower.contains("/api/streaming") || final_lower.contains("/api/streaming");

    // Baidu `/api/streaming` returns HTTP 400 + JSON `{"errno":133,"adToken":"..."}` on the first
    // hit (or if a previous adToken expired). Transparently perform the second request with
    // `adToken` so ExoPlayer/mpv receives a valid, rewritten `#EXTM3U` with parallel HLS prefetch.
    let (up_res, status, final_upstream_url) = if is_baidu_streaming
        && method == Method::GET
        && (status == StatusCode::BAD_REQUEST || status == StatusCode::OK)
        && !upstream_ct_lower.contains("mpegurl")
        && !upstream_ct_lower.contains("video/")
    {
        let body_bytes_first = up_res.bytes().await.unwrap_or_default();
        let body_text_first = String::from_utf8_lossy(&body_bytes_first);
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&body_text_first) {
            if val.get("errno").and_then(|v| v.as_i64()) == Some(133) {
                if let Some(ad_token) = val
                    .get("adToken")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    if let Ok(mut retry_u) = Url::parse(&final_upstream_url) {
                        let pairs: Vec<(String, String)> = retry_u
                            .query_pairs()
                            .filter(|(k, _)| k != "adToken")
                            .map(|(k, v)| (k.into_owned(), v.into_owned()))
                            .collect();
                        {
                            let mut q = retry_u.query_pairs_mut();
                            q.clear();
                            for (k, v) in pairs {
                                q.append_pair(&k, &v);
                            }
                            q.append_pair("adToken", ad_token);
                        }
                        let mut rb = active_client
                            .get(retry_u.as_str())
                            .header("User-Agent", &custom_ua)
                            .header("Accept", "*/*");
                        if let Some(ref rf) = custom_referer {
                            rb = rb.header("Referer", rf);
                        }
                        if let Some(ref og) = custom_origin {
                            rb = rb.header("Origin", og);
                        }
                        if !cookie_jar.is_empty() {
                            rb = rb.header("Cookie", serialize_cookie_jar(&cookie_jar));
                        }
                        if let Ok(res2) = rb.send().await {
                            let st2 = StatusCode::from_u16(res2.status().as_u16())
                                .unwrap_or(StatusCode::OK);
                            let fin2 = res2.url().as_str().to_string();
                            (Some(res2), st2, fin2)
                        } else {
                            return (status, out_headers, body_bytes_first).into_response();
                        }
                    } else {
                        return (status, out_headers, body_bytes_first).into_response();
                    }
                } else {
                    return (status, out_headers, body_bytes_first).into_response();
                }
            } else {
                return (status, out_headers, body_bytes_first).into_response();
            }
        } else if looks_like_m3u8_prefix(&body_bytes_first) {
            let raw_playlist = String::from_utf8_lossy(&body_bytes_first);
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
                is_media_stream: true,
                is_live_stream: false,
                is_cloud_netdisk: true,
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
            return (StatusCode::OK, out_headers, rewritten).into_response();
        } else {
            return (status, out_headers, body_bytes_first).into_response();
        }
    } else {
        (Some(up_res), status, final_upstream_url)
    };
    let up_res = up_res.unwrap();
    let final_lower = final_upstream_url.to_ascii_lowercase();
    let upstream_ct_lower = up_res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let could_be_m3u8 = status == StatusCode::OK
        && method == Method::GET
        && (is_live || is_media)
        && !strip_ts
        && (upstream_ct_lower.contains("mpegurl")
            || upstream_ct_lower.contains("m3u8")
            || target_lower.contains(".m3u8")
            || final_lower.contains(".m3u8")
            || is_baidu_streaming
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
                let extra_opt = if parsed_extra_headers.is_empty() {
                    None
                } else {
                    Some(&parsed_extra_headers)
                };
                // Auto-register a parallel HLS prefetch plan for VOD playlists (especially Android/TV
                // Quark/UC/Baidu/Ali cloud HLS streams and disguised-PNG TS CDNs).
                let is_master_playlist = raw_playlist.contains("#EXT-X-STREAM-INF");
                let rewritten = if !is_live && is_media && !is_master_playlist {
                    if let Ok(base) = Url::parse(&final_upstream_url) {
                        let mut seg_urls: Vec<String> = Vec::new();
                        for raw_line in raw_playlist.lines() {
                            let t = raw_line.trim();
                            if t.is_empty() || t.starts_with('#') {
                                continue;
                            }
                            if let Ok(resolved) = base.join(t) {
                                if matches!(resolved.scheme(), "http" | "https") {
                                    seg_urls.push(resolved.to_string());
                                }
                            }
                        }
                        if seg_urls.len() >= 2 {
                            let plan_id = format!(
                                "auto_{}",
                                AUTO_HLS_PLAN_SEQ.fetch_add(1, Ordering::Relaxed)
                            );
                            let detected_cloud = is_cloud
                                || is_throttled_cloud_text(&final_upstream_url)
                                || seg_urls
                                    .first()
                                    .map(|u| is_throttled_cloud_text(u))
                                    .unwrap_or(false)
                                || custom_referer
                                    .as_deref()
                                    .map(is_throttled_cloud_text)
                                    .unwrap_or(false);
                            let plan = HlsPlan {
                                id: plan_id.clone(),
                                segments: seg_urls.into_iter().take(6000).collect(),
                                ua: custom_ua.clone(),
                                referer: custom_referer.clone(),
                                origin: custom_origin.clone(),
                                cookie: rewrite_opts.cookie.clone(),
                                hosts: hosts_rule.clone(),
                                extra_headers: parsed_extra_headers.clone(),
                                strip_ts: !detected_cloud,
                                is_cloud: detected_cloud,
                            };
                            if let Ok(mut guard) = state.hls_store.lock() {
                                guard.put_plan(plan);
                            }
                            spawn_hls_lookahead_tauri(state.clone(), plan_id.clone(), 0);
                            let mut seg_opts = rewrite_opts.clone();
                            seg_opts.strip_ts = !detected_cloud;
                            let mut seq_cursor = 0usize;
                            let mut lines_out = Vec::new();
                            for raw_line in raw_playlist.lines() {
                                let t = raw_line.trim();
                                if t.is_empty() {
                                    lines_out.push(String::new());
                                    continue;
                                }
                                if t.starts_with('#') {
                                    if t.contains("URI=\"") {
                                        lines_out.push(rewrite_m3u8_uri_attr_with_extra(
                                            t,
                                            &base,
                                            &proxy_origin,
                                            &rewrite_opts,
                                            extra_opt,
                                        ));
                                    } else {
                                        lines_out.push(t.to_string());
                                    }
                                    continue;
                                }
                                if let Ok(resolved) = base.join(t) {
                                    if matches!(resolved.scheme(), "http" | "https") {
                                        let mut proxied = build_proxied_url_with_origin_and_extra(
                                            &proxy_origin,
                                            resolved.as_str(),
                                            &seg_opts,
                                            extra_opt,
                                        );
                                        if seq_cursor < 6000 {
                                            proxied.push_str(&format!(
                                                "&hls_plan={}&hls_seq={}",
                                                plan_id, seq_cursor
                                            ));
                                        }
                                        seq_cursor += 1;
                                        lines_out.push(proxied);
                                        continue;
                                    }
                                }
                                lines_out.push(t.to_string());
                            }
                            lines_out.join("\n")
                        } else {
                            let mut seg_opts = rewrite_opts.clone();
                            seg_opts.strip_ts = !is_cloud && !is_live;
                            rewrite_m3u8_for_local_proxy_with_extra(
                                &raw_playlist,
                                &final_upstream_url,
                                &proxy_origin,
                                &seg_opts,
                                extra_opt,
                            )
                        }
                    } else {
                        rewrite_m3u8_for_local_proxy_with_extra(
                            &raw_playlist,
                            &final_upstream_url,
                            &proxy_origin,
                            &rewrite_opts,
                            extra_opt,
                        )
                    }
                } else {
                    rewrite_m3u8_for_local_proxy_with_extra(
                        &raw_playlist,
                        &final_upstream_url,
                        &proxy_origin,
                        &rewrite_opts,
                        extra_opt,
                    )
                };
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
/// dual-stack Cloudflare/CDN hosts on blackholed IPv6 routes. Also rotates across multiple
/// IPv4 addresses round-robin so high-concurrency cloud streams spread across all CDN edge IPs.
#[derive(Debug, Default)]
pub struct Ipv4FirstDnsResolver {
    rr: AtomicUsize,
    cache: Arc<Mutex<HashMap<String, (Vec<SocketAddr>, Instant)>>>,
}

pub fn sort_addrs_ipv4_first(mut addrs: Vec<SocketAddr>) -> Vec<SocketAddr> {
    addrs.sort_by_key(|addr| if addr.is_ipv4() { 0u8 } else { 1u8 });
    addrs
}

fn rotate_ipv4_prefix(addrs: &mut [SocketAddr], offset: usize) {
    let v4_len = addrs.iter().take_while(|a| a.is_ipv4()).count();
    if v4_len > 1 {
        addrs[..v4_len].rotate_left(offset % v4_len);
    }
}

impl Ipv4FirstDnsResolver {
    fn get_cached_sorted(&self, host: &str) -> Option<Vec<SocketAddr>> {
        let mut guard = self.cache.lock().ok()?;
        if let Some((addrs, ts)) = guard.get(host) {
            if ts.elapsed() <= DNS_CACHE_TTL && !addrs.is_empty() {
                return Some(addrs.clone());
            }
        }
        guard.remove(host);
        None
    }

    fn put_cached_into(
        cache: &Mutex<HashMap<String, (Vec<SocketAddr>, Instant)>>,
        host: String,
        addrs: Vec<SocketAddr>,
    ) {
        if addrs.is_empty() {
            return;
        }
        if let Ok(mut guard) = cache.lock() {
            if guard.len() >= DNS_CACHE_MAX_ENTRIES {
                guard.retain(|_, (_, ts)| ts.elapsed() <= DNS_CACHE_TTL);
                if guard.len() >= DNS_CACHE_MAX_ENTRIES {
                    guard.clear();
                }
            }
            guard.insert(host, (addrs, Instant::now()));
        }
    }
}

impl Resolve for Ipv4FirstDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_ascii_lowercase();
        let shift = self.rr.fetch_add(1, Ordering::Relaxed);
        if let Some(mut cached) = self.get_cached_sorted(&host) {
            rotate_ipv4_prefix(&mut cached, shift);
            let iter: Addrs = Box::new(cached.into_iter());
            return Box::pin(async move { Ok(iter) });
        }
        let cache = self.cache.clone();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?
                .collect();
            let mut sorted = sort_addrs_ipv4_first(addrs);
            Self::put_cached_into(&cache, host, sorted.clone());
            rotate_ipv4_prefix(&mut sorted, shift);
            let iter: Addrs = Box::new(sorted.into_iter());
            Ok(iter)
        })
    }
}

/// Raises Unix soft `RLIMIT_NOFILE` up to `min(rlim_max, 8192)` so macOS GUI apps (whose default
/// soft limit can be 256) and Android/Linux builds never hit `EMFILE` under 256-socket cloud loads.
#[cfg(unix)]
fn raise_nofile_soft_limit() {
    unsafe {
        let mut rl = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut rl) == 0 {
            let desired: libc::rlim_t = 8192;
            let target = if rl.rlim_max == libc::RLIM_INFINITY {
                desired
            } else {
                std::cmp::min(rl.rlim_max, desired)
            };
            if rl.rlim_cur < target {
                rl.rlim_cur = target;
                let _ = libc::setrlimit(libc::RLIMIT_NOFILE, &rl);
            }
        }
    }
}

#[cfg(not(unix))]
fn raise_nofile_soft_limit() {}

pub fn create_proxy_router() -> Result<(Router, Arc<ProxyState>), String> {
    create_proxy_router_with_profile(ProxyProfile::Desktop)
}

pub fn create_proxy_router_with_profile(
    profile: ProxyProfile,
) -> Result<(Router, Arc<ProxyState>), String> {
    raise_nofile_soft_limit();
    let cfg = profile.config();
    let dns = Arc::new(Ipv4FirstDnsResolver::default());
    let follow_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns.clone())
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
        .read_timeout(UPSTREAM_READ_IDLE_TIMEOUT)
        .tcp_nodelay(true)
        .tcp_keepalive(Duration::from_secs(30))
        .pool_max_idle_per_host(cfg.pool_max_idle_per_host)
        .pool_idle_timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::limited(8))
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let media_pool_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns.clone())
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
        .read_timeout(UPSTREAM_READ_IDLE_TIMEOUT)
        .tcp_nodelay(true)
        .tcp_keepalive(Duration::from_secs(30))
        .pool_max_idle_per_host(cfg.pool_max_idle_per_host)
        .pool_idle_timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::none())
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build media pool HTTP client: {}", e))?;

    let fresh_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns.clone())
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
        .read_timeout(UPSTREAM_READ_IDLE_TIMEOUT)
        .tcp_nodelay(true)
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build fresh HTTP client: {}", e))?;

    let manual_client = reqwest::Client::builder()
        .http1_only()
        .dns_resolver(dns)
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
        .read_timeout(UPSTREAM_READ_IDLE_TIMEOUT)
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .redirect(reqwest::redirect::Policy::none())
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| format!("Failed to build manual HTTP client: {}", e))?;

    let state = Arc::new(ProxyState {
        profile: cfg,
        follow_client,
        media_pool_client,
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
    async fn test_cloud_netdisk_stream_enables_adaptive_parallel_and_multiplies_throttled_speed() {
        // Simulate a harsh Quark-like per-socket throttled CDN (~256 KiB/s per TCP socket!)
        // and prove the staircase + AIMD 64x persistent engine multiplies throughput by > 25x!
        let total_size = 24 * 1024 * 1024; // 24 MiB
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));
        let close_hdr_count = Arc::new(AtomicUsize::new(0));

        let p_clone = payload.clone();
        let max_c = max_concurrent.clone();
        let cur_c = cur_concurrent.clone();
        let close_c = close_hdr_count.clone();

        let throttled_app = Router::new().route(
            "/quark.mkv",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                let max_c = max_c.clone();
                let cur_c = cur_c.clone();
                let close_c = close_c.clone();
                async move {
                    if headers
                        .get("connection")
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.eq_ignore_ascii_case("close"))
                        .unwrap_or(false)
                    {
                        close_c.fetch_add(1, Ordering::SeqCst);
                    }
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
                    if len <= RANGE_PROBE_BYTES {
                        return (
                            status,
                            out_h,
                            Bytes::copy_from_slice(&data[start as usize..=end as usize]),
                        )
                            .into_response();
                    }
                    // True 256 KiB/s per-socket throttle (32 KiB every 125ms -> 1 socket takes 96 SECONDS for 24 MiB!)
                    let active = cur_c.fetch_add(1, Ordering::SeqCst) + 1;
                    max_c.fetch_max(active, Ordering::SeqCst);
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    let cur_drop = cur_c.clone();
                    let body_stream = stream::unfold(
                        (slice, 0usize, Some(cur_drop)),
                        |(buf, off, counter)| async move {
                            if off >= buf.len() {
                                if let Some(c) = counter {
                                    c.fetch_sub(1, Ordering::SeqCst);
                                }
                                return None;
                            }
                            let step = std::cmp::min(32 * 1024, buf.len() - off);
                            tokio::time::sleep(Duration::from_millis(125)).await;
                            let piece = buf.slice(off..off + step);
                            Some((Ok::<Bytes, std::io::Error>(piece), (buf, off + step, counter)))
                        },
                    );
                    (status, out_h, Body::from_stream(body_stream)).into_response()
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
            "http://127.0.0.1:{}/api/proxy?url={}&referer={}&media=1&cloud=1",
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
            "cloud-stream-adaptive-256x"
        );
        let received = res.bytes().await.unwrap();
        let elapsed = t0.elapsed();
        let mbps = (total_size as f64 / (1024.0 * 1024.0)) / elapsed.as_secs_f64();
        eprintln!(
            "[bench] 256 KiB/s per-socket CDN -> 24 MiB in {:?} ({:.2} MiB/s, peak workers={}, close_hdrs={})",
            elapsed,
            mbps,
            max_concurrent.load(Ordering::SeqCst),
            close_hdr_count.load(Ordering::SeqCst)
        );

        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        // Single socket @ 256 KiB/s would take 96 SECONDS!
        // Staircase + AIMD parallel must saturate > 20x (> 4.5 MiB/s -> finish 24 MiB in < 6.0s) with 0 Connection: close!
        assert!(
            max_concurrent.load(Ordering::SeqCst) >= 24,
            "Expected >=24 parallel cloud workers, saw only {}",
            max_concurrent.load(Ordering::SeqCst)
        );
        assert_eq!(
            close_hdr_count.load(Ordering::SeqCst),
            0,
            "Expected persistent keep-alive connections (zero Connection: close storm)"
        );
        assert!(
            elapsed < Duration::from_millis(6000),
            "Expected >=20x speedup over 256 KiB/s single-socket (96s), took {:?}",
            elapsed
        );
    }

    #[tokio::test]
    async fn test_cross_host_redirect_preserves_cookie_for_cloud_netdisk() {
        // Simulates Baidu `d.pcs.baidu.com` -> `qdall01.baidupcs.com` or Quark `dl-pc` -> `pds`
        // 302 redirect across distinct hosts where the final CDN requires the Cookie header!
        let total_size = 4 * 1024 * 1024;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let p_clone = payload.clone();

        // Final CDN server (bound to 127.0.0.1) rejecting any request missing `Cookie: __puus=valid_token`
        let cdn_app = Router::new().route(
            "/edge/video.mp4",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                async move {
                    let ck = headers
                        .get("cookie")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if !ck.contains("__puus=valid_token") {
                        return (StatusCode::FORBIDDEN, "Missing Cookie after redirect").into_response();
                    }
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
                    let mut out_h = HeaderMap::new();
                    out_h.insert("content-type", HeaderValue::from_static("video/mp4"));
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
        let cdn_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let cdn_port = cdn_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(cdn_listener, cdn_app).await;
        });

        // Entry redirect server accessed via `localhost` -> 302 to `127.0.0.1` (cross-host!)
        let redirect_target = format!("http://127.0.0.1:{}/edge/video.mp4", cdn_port);
        let entry_app = Router::new().route(
            "/download",
            any(move || {
                let loc = redirect_target.clone();
                async move {
                    let mut h = HeaderMap::new();
                    h.insert("location", HeaderValue::from_str(&loc).unwrap());
                    (StatusCode::FOUND, h).into_response()
                }
            }),
        );
        let entry_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let entry_port = entry_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(entry_listener, entry_app).await;
        });

        let (proxy_app, _) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://localhost:{}/download", entry_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                ua: Some("quark-cloud-drive/2.5.20".to_string()),
                referer: Some("https://pan.quark.cn/".to_string()),
                cookie: Some("__puus=valid_token".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let res = reqwest::Client::new()
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        let received = res.bytes().await.unwrap();
        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
    }

    #[tokio::test]
    async fn test_cloud_aimd_recovers_from_429_and_mid_chunk_truncation() {
        // Simulates a harsh cloud CDN that:
        // 1) Returns HTTP 429 with `Retry-After: 0.25` whenever > 6 concurrent connections hit it
        // 2) Truncates the first response for chunk 1 halfway through (proving partial-byte resume!)
        let total_size = 8 * 1024 * 1024; // 8 MiB
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let cur_in_flight = Arc::new(AtomicUsize::new(0));
        let truncated_once = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let saw_429 = Arc::new(AtomicUsize::new(0));

        let p_c = payload.clone();
        let inf_c = cur_in_flight.clone();
        let trunc_c = truncated_once.clone();
        let s429_c = saw_429.clone();

        let harsh_app = Router::new().route(
            "/harsh.mp4",
            any(move |headers: HeaderMap| {
                let data = p_c.clone();
                let inf_c = inf_c.clone();
                let trunc_c = trunc_c.clone();
                let s429_c = s429_c.clone();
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
                    let active = inf_c.fetch_add(1, Ordering::SeqCst) + 1;
                    if len > RANGE_PROBE_BYTES && active > 6 {
                        inf_c.fetch_sub(1, Ordering::SeqCst);
                        s429_c.fetch_add(1, Ordering::SeqCst);
                        let mut h = HeaderMap::new();
                        h.insert("retry-after", HeaderValue::from_static("0.25"));
                        return (StatusCode::TOO_MANY_REQUESTS, h).into_response();
                    }

                    let mut out_h = HeaderMap::new();
                    out_h.insert("content-type", HeaderValue::from_static("video/mp4"));
                    out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                    if status == StatusCode::PARTIAL_CONTENT {
                        out_h.insert(
                            "content-range",
                            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, data.len()))
                                .unwrap(),
                        );
                    }

                    // Truncate an early media chunk halfway through on its first fetch!
                    if start >= RANGE_CLOUD_PROBE_BYTES + 64 * 1024
                        && len >= 32 * 1024
                        && !trunc_c.swap(true, Ordering::SeqCst)
                    {
                        let half = (len / 2) as usize;
                        let part = Bytes::copy_from_slice(&data[start as usize..start as usize + half]);
                        let inf_drop = inf_c.clone();
                        let s = stream::iter(vec![
                            Ok::<Bytes, std::io::Error>(part),
                            Err(std::io::Error::new(
                                std::io::ErrorKind::ConnectionReset,
                                "simulated mid-chunk reset",
                            )),
                        ]);
                        inf_drop.fetch_sub(1, Ordering::SeqCst);
                        return (status, out_h, Body::from_stream(s)).into_response();
                    }

                    tokio::time::sleep(Duration::from_millis(40)).await;
                    inf_c.fetch_sub(1, Ordering::SeqCst);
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
            let _ = axum::serve(up_listener, harsh_app).await;
        });

        let (proxy_app, proxy_state) = create_proxy_router().unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/harsh.mp4", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let res = reqwest::Client::new()
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        let received = res.bytes().await.unwrap();
        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        assert!(truncated_once.load(Ordering::SeqCst));
        if saw_429.load(Ordering::SeqCst) > 0 {
            assert!(proxy_state.meter.http_429_count.load(Ordering::Relaxed) > 0);
        }
    }

    #[tokio::test]
    async fn test_vod_m3u8_auto_registers_hls_prefetch_plan_for_android_cloud_hls() {
        // Verifies Android/TV Quark/Baidu/Ali cloud HLS streams (which request raw `.m3u8` via
        // `auv-proxy` without calling `POST ?hls_plan`) automatically get parallel segment prefetch!
        let seg_count = 8usize;
        let seg_size = 32 * 1024usize;
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));
        let mc = max_concurrent.clone();
        let cc = cur_concurrent.clone();

        let up_app = Router::new()
            .route(
                "/cloud/index.m3u8",
                axum::routing::get(move || async move {
                    let mut m3u8 = String::from("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n");
                    for i in 0..seg_count {
                        m3u8.push_str(&format!("#EXTINF:6.0,\nseg/{}\n", i));
                    }
                    m3u8.push_str("#EXT-X-ENDLIST\n");
                    (
                        StatusCode::OK,
                        [("content-type", "application/vnd.apple.mpegurl")],
                        m3u8,
                    )
                }),
            )
            .route(
                "/cloud/seg/:idx",
                axum::routing::get(move |axum::extract::Path(idx): axum::extract::Path<usize>| {
                    let mc = mc.clone();
                    let cc = cc.clone();
                    async move {
                        let active = cc.fetch_add(1, Ordering::SeqCst) + 1;
                        mc.fetch_max(active, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(120)).await;
                        cc.fetch_sub(1, Ordering::SeqCst);
                        let mut ts = vec![(idx as u8).wrapping_add(10); seg_size];
                        ts[0] = 0x47;
                        (StatusCode::OK, [("content-type", "video/mp2t")], ts)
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

        let (proxy_app, _) = create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/cloud/index.m3u8", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                referer: Some("https://pan.quark.cn/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );

        let client = reqwest::Client::new();
        let m3u8_text = client.get(&proxy_url).send().await.unwrap().text().await.unwrap();
        let seg_lines: Vec<&str> = m3u8_text
            .lines()
            .filter(|l| l.starts_with("http://127.0.0.1:"))
            .collect();
        assert_eq!(seg_lines.len(), seg_count);
        assert!(
            seg_lines[0].contains("hls_plan=auto_") && seg_lines[0].contains("hls_seq=0"),
            "Expected auto-registered hls_plan on rewritten VOD M3U8, got {}",
            seg_lines[0]
        );

        // Fetch segments serially (like ExoPlayer) and verify parallel prefetch finished them fast!
        let t0 = Instant::now();
        for (i, line) in seg_lines.iter().enumerate() {
            let res = client.get(*line).send().await.unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(
                res.headers().get("x-tvbox-accel").and_then(|v| v.to_str().ok()),
                Some("hls-prefetch-adaptive")
            );
            let bytes = res.bytes().await.unwrap();
            assert_eq!(bytes.len(), seg_size);
            assert_eq!(bytes[0], 0x47);
            assert_eq!(bytes[1], (i as u8).wrapping_add(10));
        }
        let elapsed = t0.elapsed();
        assert!(
            max_concurrent.load(Ordering::SeqCst) >= 5,
            "Expected >=5 concurrent prefetched HLS segments, saw {}",
            max_concurrent.load(Ordering::SeqCst)
        );
        assert!(
            elapsed < Duration::from_millis(600),
            "Expected auto-prefetched VOD HLS to complete in <600ms, took {:?}",
            elapsed
        );
    }

    #[test]
    fn test_proxy_profiles_and_url_builder() {
        assert_eq!(ProxyProfile::Desktop.config().cloud_initial_workers, 24);
        assert_eq!(ProxyProfile::Desktop.config().cloud_ramp_workers, 48);
        assert_eq!(ProxyProfile::Desktop.config().cloud_parallel_workers, 96);
        assert_eq!(ProxyProfile::Desktop.config().cloud_max_workers, 256);
        assert_eq!(ProxyProfile::Desktop.config().cloud_chunk_size, 2 * 1024 * 1024);
        assert_eq!(ProxyProfile::Mobile.config().cloud_initial_workers, 24);
        assert_eq!(ProxyProfile::Mobile.config().cloud_ramp_workers, 48);
        assert_eq!(ProxyProfile::Mobile.config().cloud_parallel_workers, 96);
        assert_eq!(ProxyProfile::Mobile.config().cloud_max_workers, 256);
        assert_eq!(ProxyProfile::TvLowMem.config().cloud_initial_workers, 12);
        assert_eq!(ProxyProfile::TvLowMem.config().cloud_parallel_workers, 48);
        assert_eq!(ProxyProfile::TvLowMem.config().cloud_max_workers, 128);
        assert!(
            ProxyProfile::TvLowMem.config().max_range_cache_bytes
                < ProxyProfile::Mobile.config().max_range_cache_bytes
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

    #[tokio::test]
    async fn test_mobile_cloud_throttled_with_slow_outliers_saturates_link() {
        // Realistic Mobile Quark/UC raw stream:
        // - Most TCP sockets throttled to 128 KiB/s
        // - ~14% of sockets land on crawling edge nodes at 36 KiB/s (above legacy 32 KiB/s floor)
        // - 20 MiB MKV file streamed under ProxyProfile::Mobile
        let total_size = 20 * 1024 * 1024usize;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let req_seq = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));

        let p_clone = payload.clone();
        let seq_c = req_seq.clone();
        let max_c = max_concurrent.clone();
        let cur_c = cur_concurrent.clone();

        let throttled_app = Router::new().route(
            "/mobile-quark.mkv",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                let seq_c = seq_c.clone();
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
                    if len <= RANGE_PROBE_BYTES {
                        return (
                            status,
                            out_h,
                            Bytes::copy_from_slice(&data[start as usize..=end as usize]),
                        )
                            .into_response();
                    }
                    let id = seq_c.fetch_add(1, Ordering::SeqCst);
                    let is_outlier = id % 7 == 1;
                    // Normal socket: 16 KiB / 125ms = 128 KiB/s
                    // Crawling outlier edge socket: 4.5 KiB / 125ms = 36 KiB/s
                    let step_bytes: usize = if is_outlier { 4608 } else { 16 * 1024 };

                    struct ActiveCounterGuard(Arc<AtomicUsize>);
                    impl Drop for ActiveCounterGuard {
                        fn drop(&mut self) {
                            self.0.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                    let active = cur_c.fetch_add(1, Ordering::SeqCst) + 1;
                    max_c.fetch_max(active, Ordering::SeqCst);
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    let guard = ActiveCounterGuard(cur_c.clone());
                    let body_stream = stream::unfold(
                        (slice, 0usize, guard),
                        move |(buf, off, guard)| async move {
                            if off >= buf.len() {
                                drop(guard);
                                return None;
                            }
                            let step = std::cmp::min(step_bytes, buf.len() - off);
                            tokio::time::sleep(Duration::from_millis(125)).await;
                            let piece = buf.slice(off..off + step);
                            Some((Ok::<Bytes, std::io::Error>(piece), (buf, off + step, guard)))
                        },
                    );
                    (status, out_h, Body::from_stream(body_stream)).into_response()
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

        let (proxy_app, _proxy_state) =
            create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/mobile-quark.mkv", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                referer: Some("https://pan.quark.cn/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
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
        let received = res.bytes().await.unwrap();
        let elapsed = t0.elapsed();
        let mib_s = (total_size as f64 / (1024.0 * 1024.0)) / elapsed.as_secs_f64();
        eprintln!(
            "[bench-mobile-outliers] 128 KiB/s + 14% 36 KiB/s outliers -> 20 MiB in {:?} ({:.2} MiB/s, peak workers={}, total reqs={})",
            elapsed,
            mib_s,
            max_concurrent.load(Ordering::SeqCst),
            req_seq.load(Ordering::SeqCst)
        );
        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        assert!(
            mib_s >= 2.0,
            "Expected Mobile outlier-resilient throughput >= 2.0 MiB/s (was 0.55 MiB/s before fix), got {:.2} MiB/s",
            mib_s
        );
    }

    #[tokio::test]
    async fn test_mobile_cloud_uniform_harsh_throttle_scales_throughput() {
        // Uniform harsh non-VIP throttle: 96 KiB/s per socket (1 socket = 170s for 16 MiB!)
        let total_size = 16 * 1024 * 1024usize;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));

        let p_clone = payload.clone();
        let max_c = max_concurrent.clone();
        let cur_c = cur_concurrent.clone();

        let throttled_app = Router::new().route(
            "/mobile-uc.mp4",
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
                    let mut out_h = HeaderMap::new();
                    out_h.insert("content-type", HeaderValue::from_static("video/mp4"));
                    out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                    if status == StatusCode::PARTIAL_CONTENT {
                        out_h.insert(
                            "content-range",
                            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, data.len()))
                                .unwrap(),
                        );
                    }
                    if len <= RANGE_PROBE_BYTES {
                        return (
                            status,
                            out_h,
                            Bytes::copy_from_slice(&data[start as usize..=end as usize]),
                        )
                            .into_response();
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    struct ActiveCounterGuard(Arc<AtomicUsize>);
                    impl Drop for ActiveCounterGuard {
                        fn drop(&mut self) {
                            self.0.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                    let active = cur_c.fetch_add(1, Ordering::SeqCst) + 1;
                    max_c.fetch_max(active, Ordering::SeqCst);
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    let guard = ActiveCounterGuard(cur_c.clone());
                    let body_stream = stream::unfold(
                        (slice, 0usize, guard),
                        |(buf, off, guard)| async move {
                            if off >= buf.len() {
                                drop(guard);
                                return None;
                            }
                            let step = std::cmp::min(12 * 1024, buf.len() - off);
                            tokio::time::sleep(Duration::from_millis(125)).await;
                            let piece = buf.slice(off..off + step);
                            Some((Ok::<Bytes, std::io::Error>(piece), (buf, off + step, guard)))
                        },
                    );
                    (status, out_h, Body::from_stream(body_stream)).into_response()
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

        let (proxy_app, _proxy_state) =
            create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/mobile-uc.mp4", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                referer: Some("https://drive.uc.cn/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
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
        let received = res.bytes().await.unwrap();
        let elapsed = t0.elapsed();
        let mib_s = (total_size as f64 / (1024.0 * 1024.0)) / elapsed.as_secs_f64();
        eprintln!(
            "[bench-mobile-uniform] 96 KiB/s uniform -> 16 MiB in {:?} ({:.2} MiB/s, peak workers={})",
            elapsed,
            mib_s,
            max_concurrent.load(Ordering::SeqCst)
        );
        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        assert!(
            mib_s >= 2.2,
            "Expected Mobile uniform 96 KiB/s throughput >= 2.2 MiB/s (>23x single-socket), got {:.2} MiB/s",
            mib_s
        );
    }

    #[tokio::test]
    async fn test_baidu_streaming_errno_133_adtoken_transparent_hls_rewrite() {
        let up_app = Router::new()
            .route(
                "/api/streaming",
                any(|axum::extract::RawQuery(q): axum::extract::RawQuery| async move {
                    let qs = q.unwrap_or_default();
                    if qs.contains("adToken=tok_valid_133") {
                        let m3u8 = "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nseg0.ts\n#EXTINF:10.0,\nseg1.ts\n#EXT-X-ENDLIST\n";
                        let mut h = HeaderMap::new();
                        h.insert(
                            "content-type",
                            HeaderValue::from_static("application/vnd.apple.mpegurl"),
                        );
                        (StatusCode::OK, h, m3u8).into_response()
                    } else {
                        let mut h = HeaderMap::new();
                        h.insert("content-type", HeaderValue::from_static("application/json"));
                        (
                            StatusCode::BAD_REQUEST,
                            h,
                            r#"{"errno":133,"adToken":"tok_valid_133"}"#,
                        )
                            .into_response()
                    }
                }),
            )
            .route("/api/seg0.ts", any(|| async { vec![0x47u8; 188] }))
            .route("/api/seg1.ts", any(|| async { vec![0x47u8; 188] }));

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, up_app).await;
        });

        let (proxy_app, _state) =
            create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!(
            "http://127.0.0.1:{}/api/streaming?path=%2FTVBox%E7%BC%93%E5%AD%98%2Fa.mp4&type=M3U8_AUTO_1080",
            up_port
        );
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                cookie: Some("BDUSS=test_bduss".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let client = reqwest::Client::new();
        let res = client.get(&proxy_url).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = res.text().await.unwrap();
        assert!(body.contains("#EXTM3U"), "Expected rewritten M3U8, got: {}", body);
        assert!(body.contains("hls_plan=auto_"), "Expected auto HLS prefetch plan: {}", body);
        assert!(body.contains("seg0.ts"));
    }

    #[tokio::test]
    async fn test_mobile_quark_15kib_per_socket_reaches_full_speed_with_zero_false_restarts() {
        // Exact real-world Quark non-SVIP throttling physics observed on user's 5G phone:
        // - Every TCP socket is throttled to ~15 KiB/s (1.5 KiB every 100ms).
        // - Single socket would take ~1,092 seconds for 16 MiB!
        // - Legacy 48-worker proxy maxed out at 48 * 15 KiB/s = 720 KiB/s (~717 KB/s in user screenshot)
        //   AND falsely killed sockets every 2.2s due to the 16 KiB/s floor clamp!
        // - New 256-worker adaptive engine with fast-start 16->32->64->96 KiB chunks & 2 KiB/s dead
        //   floor must scale all the way to > 2.4 MiB/s average (> 3.2 MiB/s steady-state) with 0
        //   slow restarts! Use 24 MiB so all 256 workers overlap in steady-state before EOF.
        let total_size = 24 * 1024 * 1024usize;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));

        let p_clone = payload.clone();
        let max_c = max_concurrent.clone();
        let cur_c = cur_concurrent.clone();

        let throttled_app = Router::new().route(
            "/quark-15k.mkv",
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
                    if len <= RANGE_PROBE_BYTES && start == 0 {
                        return (
                            status,
                            out_h,
                            Bytes::copy_from_slice(&data[start as usize..=end as usize]),
                        )
                            .into_response();
                    }
                    struct ActiveCounterGuard(Arc<AtomicUsize>);
                    impl Drop for ActiveCounterGuard {
                        fn drop(&mut self) {
                            self.0.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                    let active = cur_c.fetch_add(1, Ordering::SeqCst) + 1;
                    max_c.fetch_max(active, Ordering::SeqCst);
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    let guard = ActiveCounterGuard(cur_c.clone());
                    // 1,536 bytes every 100ms = exact 15 KiB/s per socket!
                    let body_stream = stream::unfold(
                        (slice, 0usize, guard),
                        |(buf, off, guard)| async move {
                            if off >= buf.len() {
                                drop(guard);
                                return None;
                            }
                            let step = std::cmp::min(1536, buf.len() - off);
                            tokio::time::sleep(Duration::from_millis(100)).await;
                            let piece = buf.slice(off..off + step);
                            Some((Ok::<Bytes, std::io::Error>(piece), (buf, off + step, guard)))
                        },
                    );
                    (status, out_h, Body::from_stream(body_stream)).into_response()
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

        let (proxy_app, proxy_state) =
            create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/quark-15k.mkv", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                referer: Some("https://pan.quark.cn/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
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
            "cloud-stream-adaptive-256x"
        );
        let peak_bps = Arc::new(AtomicU64::new(0));
        let pb_clone = peak_bps.clone();
        let meter_clone = proxy_state.meter.clone();
        let sampler = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let cur = meter_clone.current_bps();
                pb_clone.fetch_max(cur, Ordering::Relaxed);
            }
        });

        let received = res.bytes().await.unwrap();
        sampler.abort();
        let elapsed = t0.elapsed();
        let mib_s = (total_size as f64 / (1024.0 * 1024.0)) / elapsed.as_secs_f64();
        let peak_mib_s = peak_bps.load(Ordering::Relaxed) as f64 / (1024.0 * 1024.0);
        let peak_w = max_concurrent.load(Ordering::SeqCst);
        let slow_restarts = proxy_state.meter.slow_restarts.load(Ordering::Relaxed);
        eprintln!(
            "[bench-quark-15k] 15 KiB/s per-socket -> 20 MiB in {:?} (avg={:.2} MiB/s, peak={:.2} MiB/s, peak_workers={}, slow_restarts={})",
            elapsed, mib_s, peak_mib_s, peak_w, slow_restarts
        );

        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        assert!(
            peak_w >= 200,
            "Expected AIMD slow-start to scale >= 200 workers on 15 KiB/s sockets, saw {}",
            peak_w
        );
        assert_eq!(
            slow_restarts, 0,
            "Healthy 15 KiB/s sockets must NEVER trigger false slow-socket restarts (was broken by 16 KiB/s floor clamp!)"
        );
        assert!(
            peak_mib_s >= 3.2,
            "Expected steady-state 15 KiB/s per-socket peak speed >= 3.2 MiB/s (>215x single-socket; legacy 48x maxed at 0.70 MiB/s), got {:.2} MiB/s",
            peak_mib_s
        );
        assert!(
            mib_s >= 1.9,
            "Expected 20 MiB average throughput >= 1.9 MiB/s (including cold start + 4.26s EOF tail drain), got {:.2} MiB/s",
            mib_s
        );
    }

    #[tokio::test]
    async fn test_mobile_quark_20kib_saturates_3_5mib_isp_cap_cleanly() {
        // Real user scenario: 20 KiB/s per-socket Quark throttle behind a 3.5 MiB/s (~29 Mbps)
        // ISP link cap. Verifies our 256-worker proxy saturates the full 3.5 MiB/s ISP bandwidth
        // cleanly with 0 errors and 0 false slow-socket restarts.
        let total_size = 20 * 1024 * 1024usize;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let isp_cap_bps: u64 = 3_584 * 1024; // 3.5 MiB/s shared ISP pipe
        let bucket = Arc::new(tokio::sync::Mutex::new((isp_cap_bps as f64 * 0.25, Instant::now())));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let cur_concurrent = Arc::new(AtomicUsize::new(0));

        let p_clone = payload.clone();
        let b_clone = bucket.clone();
        let max_c = max_concurrent.clone();
        let cur_c = cur_concurrent.clone();

        let throttled_app = Router::new().route(
            "/quark-isp-cap.mkv",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                let b_ref = b_clone.clone();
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
                    if len <= RANGE_PROBE_BYTES && start == 0 {
                        return (
                            status,
                            out_h,
                            Bytes::copy_from_slice(&data[start as usize..=end as usize]),
                        )
                            .into_response();
                    }
                    struct ActiveCounterGuard(Arc<AtomicUsize>);
                    impl Drop for ActiveCounterGuard {
                        fn drop(&mut self) {
                            self.0.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                    let active = cur_c.fetch_add(1, Ordering::SeqCst) + 1;
                    max_c.fetch_max(active, Ordering::SeqCst);
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    let guard = ActiveCounterGuard(cur_c.clone());
                    // 2 KiB every 100ms = 20 KiB/s per socket, ALSO constrained by shared 3.5 MiB/s ISP bucket
                    let body_stream = stream::unfold(
                        (slice, 0usize, guard, b_ref),
                        move |(buf, off, guard, b_ref)| async move {
                            if off >= buf.len() {
                                drop(guard);
                                return None;
                            }
                            let step = std::cmp::min(2048, buf.len() - off);
                            tokio::time::sleep(Duration::from_millis(100)).await;
                            // Wait for shared ISP token bucket
                            loop {
                                let wait_dur = {
                                    let mut g = b_ref.lock().await;
                                    let now = Instant::now();
                                    let dt = now.duration_since(g.1).as_secs_f64();
                                    g.1 = now;
                                    g.0 = (g.0 + dt * (isp_cap_bps as f64)).min(isp_cap_bps as f64 * 0.5);
                                    if g.0 >= step as f64 {
                                        g.0 -= step as f64;
                                        None
                                    } else {
                                        let deficit = step as f64 - g.0;
                                        Some(Duration::from_secs_f64((deficit / isp_cap_bps as f64).max(0.002)))
                                    }
                                };
                                match wait_dur {
                                    None => break,
                                    Some(d) => tokio::time::sleep(d).await,
                                }
                            }
                            let piece = buf.slice(off..off + step);
                            Some((Ok::<Bytes, std::io::Error>(piece), (buf, off + step, guard, b_ref)))
                        },
                    );
                    (status, out_h, Body::from_stream(body_stream)).into_response()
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

        let (proxy_app, proxy_state) =
            create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/quark-isp-cap.mkv", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                referer: Some("https://pan.quark.cn/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );

        let peak_bps = Arc::new(AtomicU64::new(0));
        let pb_clone = peak_bps.clone();
        let meter_clone = proxy_state.meter.clone();
        let sampler = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                pb_clone.fetch_max(meter_clone.current_bps(), Ordering::Relaxed);
            }
        });

        let t0 = Instant::now();
        let client = reqwest::Client::new();
        let res = client
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        let received = res.bytes().await.unwrap();
        sampler.abort();
        let elapsed = t0.elapsed();
        let mib_s = (total_size as f64 / (1024.0 * 1024.0)) / elapsed.as_secs_f64();
        let peak_mib_s = peak_bps.load(Ordering::Relaxed) as f64 / (1024.0 * 1024.0);
        let peak_w = max_concurrent.load(Ordering::SeqCst);
        let slow_restarts = proxy_state.meter.slow_restarts.load(Ordering::Relaxed);
        eprintln!(
            "[bench-isp-3.5m] 20 KiB/s/socket under 3.5 MiB/s ISP cap -> 20 MiB in {:?} (avg={:.2} MiB/s, peak={:.2} MiB/s, peak_workers={}, slow_restarts={})",
            elapsed, mib_s, peak_mib_s, peak_w, slow_restarts
        );

        assert_eq!(received.len(), total_size);
        assert_eq!(received.as_ref(), payload.as_slice());
        assert_eq!(slow_restarts, 0, "ISP saturation must not trigger false slow-socket restarts");
        assert!(
            peak_mib_s >= 3.1,
            "Expected proxy to saturate 3.5 MiB/s ISP cap (peak >= 3.1 MiB/s), got {:.2} MiB/s",
            peak_mib_s
        );
        assert!(
            mib_s >= 2.2,
            "Expected average >= 2.2 MiB/s across 20 MiB including cold start, got {:.2} MiB/s",
            mib_s
        );
    }

    #[test]
    fn test_dns_cache_caches_and_rotates_ipv4_round_robin() {
        let resolver = Ipv4FirstDnsResolver::default();
        let a1: SocketAddr = "1.1.1.1:0".parse().unwrap();
        let a2: SocketAddr = "2.2.2.2:0".parse().unwrap();
        let a3: SocketAddr = "3.3.3.3:0".parse().unwrap();
        let v6: SocketAddr = "[2001:db8::1]:0".parse().unwrap();
        let sorted = sort_addrs_ipv4_first(vec![v6, a1, a2, a3]);
        assert_eq!(sorted[0], a1);
        assert_eq!(sorted[3], v6);
        Ipv4FirstDnsResolver::put_cached_into(
            &resolver.cache,
            "dl-pc.quark.cn".to_string(),
            sorted,
        );

        let mut hit1 = resolver.get_cached_sorted("dl-pc.quark.cn").unwrap();
        rotate_ipv4_prefix(&mut hit1, 0);
        assert_eq!(hit1[0], a1);
        assert_eq!(hit1[3], v6);

        let mut hit2 = resolver.get_cached_sorted("dl-pc.quark.cn").unwrap();
        rotate_ipv4_prefix(&mut hit2, 1);
        assert_eq!(hit2[0], a2);
        assert_eq!(hit2[3], v6);

        let mut hit3 = resolver.get_cached_sorted("dl-pc.quark.cn").unwrap();
        rotate_ipv4_prefix(&mut hit3, 2);
        assert_eq!(hit3[0], a3);
        assert_eq!(hit3[3], v6);
    }

    #[test]
    fn test_aimd_429_respects_ceiling_and_never_slams_back() {
        let meter = Arc::new(ThroughputMeter::new());
        let aimd = CloudAimdState::new(24, 8, 256, meter);
        aimd.set_target_at_least(96);
        assert_eq!(aimd.current_target(), 96);

        // Simulate upstream HTTP 429 rate-limit -> backs off 30% to 67
        aimd.on_rate_limited();
        let reduced = aimd.current_target();
        assert!(reduced < 96 && reduced >= 60, "expected ~67, got {}", reduced);

        // Even if static ramp floors try to slam target back to 96/128, seen_429 lock blocks it!
        aimd.set_target_at_least(96);
        assert_eq!(
            aimd.current_target(),
            reduced,
            "set_target_at_least must NEVER slam back up after a 429!"
        );
    }

    #[test]
    fn test_adaptive_cloud_range_span_cuts_qps_and_splits_eof_tail() {
        let big_end = 500 * 1024 * 1024u64 - 1;
        // Progressive fast-start ladder eliminates head-of-line startup stalls:
        // steps 0..4 -> 16 KiB, steps 4..12 -> 32 KiB, steps 12..40 -> 64 KiB (covers first 2.11 MiB!)
        let (s0, e0) = next_cloud_range_span(0, 0, big_end, 1024 * 1024, 15 * 1024);
        assert_eq!(e0 - s0 + 1, 16 * 1024);
        let (s4, e4) = next_cloud_range_span(0, 4, big_end, 1024 * 1024, 15 * 1024);
        assert_eq!(e4 - s4 + 1, 32 * 1024);
        let (s12, e12) = next_cloud_range_span(0, 12, big_end, 1024 * 1024, 0);
        assert_eq!(e12 - s12 + 1, 64 * 1024);
        // Small EOF metadata/subtitle range (<= 512 KiB) splits into 16 KiB slices for < 1s completion
        let cues_start = big_end - 180 * 1024 + 1;
        let (sc, ec) =
            next_cloud_range_span_for_mode(cues_start, 10, cues_start, big_end, 1024 * 1024, 0, false);
        assert_eq!(ec - sc + 1, 16 * 1024);
        // Steady (step >= 40): 15 KiB/s uses 96 KiB, 100 KiB/s uses 512 KiB, 250 KiB/s uses 1 MiB
        let (s40, e40) = next_cloud_range_span(0, 40, big_end, 2 * 1024 * 1024, 15 * 1024);
        assert_eq!(e40 - s40 + 1, 96 * 1024);
        let (sm, em) = next_cloud_range_span(0, 40, big_end, 2 * 1024 * 1024, 100 * 1024);
        assert_eq!(em - sm + 1, 512 * 1024);
        let (sf, ef) = next_cloud_range_span(0, 40, big_end, 2 * 1024 * 1024, 250 * 1024);
        assert_eq!(ef - sf + 1, 1024 * 1024);
        // Uncalibrated steady step stays at 96 KiB (not 128 KiB)
        let (su, eu) = next_cloud_range_span(0, 40, big_end, 2 * 1024 * 1024, 0);
        assert_eq!(eu - su + 1, 96 * 1024);
        // Near EOF tail (<= 4 MiB left) on slow socket tapers down to 64 KiB so EOF never lingers
        let near_eof = big_end - 2 * 1024 * 1024;
        let (st, et) = next_cloud_range_span(near_eof, 64, big_end, 2 * 1024 * 1024, 15 * 1024);
        assert_eq!(et - st + 1, 64 * 1024);
    }

    #[tokio::test]
    async fn test_hol_tail_hedge_clears_stalled_small_chunk_remainder() {
        // Verify that when the very first startup chunk stalls after delivering half of a 16 KiB
        // chunk (leaving 8 KiB >= 4 KiB threshold), the fast startup hedge (850ms) immediately
        // spawns a backup socket and finishes cleanly without stalling for 4.5s-12s!
        let total_size = 512 * 1024usize;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let first_chunk_hits = Arc::new(AtomicUsize::new(0));
        let p_clone = payload.clone();
        let hits_clone = first_chunk_hits.clone();

        let app = Router::new().route(
            "/stall-tail.mp4",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                let hits = hits_clone.clone();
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
                    let mut out_h = HeaderMap::new();
                    out_h.insert("content-type", HeaderValue::from_static("video/mp4"));
                    out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                    if status == StatusCode::PARTIAL_CONTENT {
                        out_h.insert(
                            "content-range",
                            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, data.len()))
                                .unwrap(),
                        );
                    }
                    // Stall the very first request for step 0 (`start == RANGE_CLOUD_PROBE_BYTES`)
                    // after delivering 8 KiB (leaving 8 KiB remaining).
                    if start == RANGE_CLOUD_PROBE_BYTES && hits.fetch_add(1, Ordering::SeqCst) == 0
                    {
                        let half = std::cmp::min(8 * 1024usize, len as usize / 2);
                        let first_half =
                            Bytes::copy_from_slice(&data[start as usize..(start as usize + half)]);
                        let rest =
                            Bytes::copy_from_slice(&data[(start as usize + half)..=end as usize]);
                        let st = stream::unfold(
                            (Some(first_half), Some(rest)),
                            |(a, b)| async move {
                                if let Some(first) = a {
                                    return Some((Ok::<Bytes, std::io::Error>(first), (None, b)));
                                }
                                if let Some(second) = b {
                                    tokio::time::sleep(Duration::from_secs(12)).await;
                                    return Some((Ok::<Bytes, std::io::Error>(second), (None, None)));
                                }
                                None
                            },
                        );
                        return (status, out_h, Body::from_stream(st)).into_response();
                    }
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    (status, out_h, slice).into_response()
                }
            }),
        );

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, app).await;
        });

        let (proxy_app, _state) = create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/stall-tail.mp4", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let t0 = Instant::now();
        let res = reqwest::Client::new()
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        let got = res.bytes().await.unwrap();
        let elapsed = t0.elapsed();
        assert_eq!(got.as_ref(), payload.as_slice());
        assert!(
            elapsed < Duration::from_millis(2500),
            "Expected fast startup 850ms tail hedge to recover in < 2.5s (not 4.5s-12s stall), took {:?}",
            elapsed
        );
    }

    #[test]
    fn test_quark_speedup_host_uses_capped_concurrency_while_legacy_scales_256x() {
        let speedup_ctx = BinaryReqContext {
            ua: "Mozilla/5.0 QuarkPC/6.9.7.761 QuarkCloudDrivePC/6.9.7.761 quark-cloud-drive/2.5.40"
                .to_string(),
            referer: Some("https://pan.quark.cn/".to_string()),
            origin: None,
            cookie: None,
            hosts: None,
            is_cloud: true,
            extra: BTreeMap::new(),
        };
        let legacy_ctx = BinaryReqContext {
            ua: "Mozilla/5.0 quark-cloud-drive/2.5.56".to_string(),
            referer: Some("https://pan.quark.cn/".to_string()),
            origin: None,
            cookie: None,
            hosts: None,
            is_cloud: true,
            extra: BTreeMap::new(),
        };

        assert!(is_quark_speedup_stream(
            "https://dl-c-zb-u.quark.cn/file.mkv",
            "https://dl-c-zb-u.quark.cn/file.mkv",
            &legacy_ctx
        ));
        assert!(is_quark_speedup_stream(
            "https://dl-fast.quark.cn/file.mkv",
            "https://dl-fast.quark.cn/file.mkv",
            &speedup_ctx
        ));
        assert!(!is_quark_speedup_stream(
            "https://dl-pc-zb.quark.cn/file.mkv",
            "https://dl-pc-zb.quark.cn/file.mkv",
            &legacy_ctx
        ));

        let desktop_sp = resolve_cloud_worker_plan(ProxyProfile::Desktop.config(), true);
        assert_eq!(desktop_sp, (12, 16, 20, 24, "cloud-speedup-adaptive-24x"));
        let mobile_sp = resolve_cloud_worker_plan(ProxyProfile::Mobile.config(), true);
        assert_eq!(mobile_sp, (12, 16, 20, 24, "cloud-speedup-adaptive-24x"));
        let tv_sp = resolve_cloud_worker_plan(ProxyProfile::TvLowMem.config(), true);
        assert_eq!(tv_sp, (6, 8, 10, 12, "cloud-speedup-adaptive-12x"));

        let desktop_legacy = resolve_cloud_worker_plan(ProxyProfile::Desktop.config(), false);
        assert_eq!(desktop_legacy.3, 256);
        let mobile_legacy = resolve_cloud_worker_plan(ProxyProfile::Mobile.config(), false);
        assert_eq!(mobile_legacy.3, 256);

        // Speedup `dl-c-*` uses fast-start 32K -> 128K -> 256K chunks before jumping to 1-2 MiB
        // ONLY after measuring >= 384 KiB/s per socket (no blind 1-2 MiB HoL stall on step 8!)
        let big_end = 500 * 1024 * 1024u64 - 1;
        let (sp0, ep0) =
            next_cloud_range_span_for_mode(0, 0, 0, big_end, 2 * 1024 * 1024, 0, true);
        assert_eq!(ep0 - sp0 + 1, 32 * 1024);
        let (sp8, ep8) =
            next_cloud_range_span_for_mode(0, 8, 0, big_end, 2 * 1024 * 1024, 0, true);
        assert_eq!(ep8 - sp8 + 1, 128 * 1024);
        let (sp20_uncal, ep20_uncal) =
            next_cloud_range_span_for_mode(0, 20, 0, big_end, 2 * 1024 * 1024, 0, true);
        assert_eq!(ep20_uncal - sp20_uncal + 1, 256 * 1024);
        let (sp20_fast, ep20_fast) =
            next_cloud_range_span_for_mode(0, 20, 0, big_end, 2 * 1024 * 1024, 600 * 1024, true);
        assert_eq!(ep20_fast - sp20_fast + 1, 2 * 1024 * 1024);
    }

    #[tokio::test]
    async fn test_cloud_mkv_cues_eof_and_first_2mib_startup_is_fast() {
        // Simulates exact Android ExoPlayer MKV startup on a throttled 20 KiB/s/socket netdisk
        // (INCLUDING throttling the cold probe!):
        //   1) Request 1: bytes=0- -> cold 16 KiB probe + read EBML/SeekHead, then close
        //   2) Request 2: bytes=(EOF - 180 KiB)- -> MKV Cues seek table at EOF
        //   3) Request 3: bytes=6400- -> read first 2.0 MiB (ExoPlayer 500ms 4K HDR startup buffer)
        // Legacy proxy took ~18-20s (3.2s 64K probe + 9.0s single-socket Cues + 6.4s step-24 HoL).
        let total_size = 8 * 1024 * 1024usize;
        let mut payload = vec![0x42u8; total_size];
        payload[0..4].copy_from_slice(&[0x1A, 0x45, 0xDF, 0xA3]);
        for (i, b) in payload.iter_mut().enumerate().skip(4) {
            *b = ((i * 31 + 17) & 0xFF) as u8;
        }
        let payload = Arc::new(payload);
        let p_clone = payload.clone();

        let app = Router::new().route(
            "/cloud-4k.mkv",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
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
                    let mut out_h = HeaderMap::new();
                    out_h.insert(
                        "content-type",
                        HeaderValue::from_static("application/octet-stream"),
                    );
                    out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                    if status == StatusCode::PARTIAL_CONTENT {
                        out_h.insert(
                            "content-range",
                            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, data.len()))
                                .unwrap(),
                        );
                    }
                    // EVERY socket (including cold probe and EOF Cues!) throttled to 20 KiB/s (2 KiB / 100ms)
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    let body_stream = stream::unfold((slice, 0usize), |(buf, off)| async move {
                        if off >= buf.len() {
                            return None;
                        }
                        let step = std::cmp::min(2048, buf.len() - off);
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        let piece = buf.slice(off..off + step);
                        Some((Ok::<Bytes, std::io::Error>(piece), (buf, off + step)))
                    });
                    (status, out_h, Body::from_stream(body_stream)).into_response()
                }
            }),
        );

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, app).await;
        });

        let (proxy_app, _state) = create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/cloud-4k.mkv", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                referer: Some("https://pan.quark.cn/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let client = reqwest::Client::new();
        let t0 = Instant::now();

        // 1) Request 1: bytes=0-, read 16 KiB EBML/SeekHead and drop (seeking to EOF Cues)
        let res1 = client
            .get(&proxy_url)
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(res1.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            res1.headers().get("content-type").unwrap().to_str().unwrap(),
            "video/x-matroska"
        );
        let mut s1 = res1.bytes_stream();
        let mut head = Vec::new();
        while head.len() < 16 * 1024 {
            let chunk = s1.next().await.unwrap().unwrap();
            head.extend_from_slice(&chunk);
        }
        assert_eq!(&head[..16 * 1024], &payload[..16 * 1024]);
        drop(s1);
        let t_head = t0.elapsed();

        // 2) Request 2: 180 KiB MKV Cues at EOF (was 9.0s single-socket; now parallelized!)
        let cues_start = total_size - 180 * 1024;
        let res2 = client
            .get(&proxy_url)
            .header("Range", format!("bytes={}-", cues_start))
            .send()
            .await
            .unwrap();
        assert_eq!(res2.status(), StatusCode::PARTIAL_CONTENT);
        let cues = res2.bytes().await.unwrap();
        assert_eq!(cues.as_ref(), &payload[cues_start..]);
        let t_cues = t0.elapsed();

        // 3) Request 3: Cluster 0 at byte 6400 -> read first 2.0 MiB to start rendering frame 1
        let cluster_start = 6400usize;
        let target_startup_bytes = 2 * 1024 * 1024usize;
        let res3 = client
            .get(&proxy_url)
            .header("Range", format!("bytes={}-", cluster_start))
            .send()
            .await
            .unwrap();
        assert_eq!(res3.status(), StatusCode::PARTIAL_CONTENT);
        let mut s3 = res3.bytes_stream();
        let mut startup_buf = Vec::with_capacity(target_startup_bytes);
        while startup_buf.len() < target_startup_bytes {
            let chunk = s3.next().await.unwrap().unwrap();
            let need = target_startup_bytes - startup_buf.len();
            startup_buf.extend_from_slice(&chunk[..std::cmp::min(need, chunk.len())]);
        }
        drop(s3);
        let t_total = t0.elapsed();

        assert_eq!(
            startup_buf.as_slice(),
            &payload[cluster_start..cluster_start + target_startup_bytes]
        );
        eprintln!(
            "[bench-mkv-startup] 20 KiB/s socket: head16K={:?}, +eofCues180K={:?}, +first2MiB={:?}",
            t_head, t_cues, t_total
        );
        assert!(
            t_cues - t_head < Duration::from_secs(3),
            "180 KiB EOF Cues must accelerate in parallel (< 3s, not 9s single-socket), took {:?}",
            t_cues - t_head
        );
        assert!(
            t_total < Duration::from_secs(8),
            "Full MKV cold probe + 180K Cues + first 2 MiB on 20 KiB/s socket must finish < 8s (legacy was ~19s), took {:?}",
            t_total
        );
    }

    #[tokio::test]
    async fn test_cloud_cold_probe_hedges_stalled_edge_node() {
        // First cold-probe socket hits a dead/stalled CDN edge node (hangs 12s).
        // Hedged cold probe must race a fresh socket after 1.1s and return in < 3s!
        let total_size = 512 * 1024usize;
        let payload = Arc::new(make_fake_mp4_payload(total_size));
        let hits = Arc::new(AtomicUsize::new(0));
        let p_clone = payload.clone();
        let h_clone = hits.clone();

        let app = Router::new().route(
            "/stalled-edge.mp4",
            any(move |headers: HeaderMap| {
                let data = p_clone.clone();
                let hits = h_clone.clone();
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
                    if start == 0 && hits.fetch_add(1, Ordering::SeqCst) == 0 {
                        tokio::time::sleep(Duration::from_secs(12)).await;
                    }
                    let len = end - start + 1;
                    let mut out_h = HeaderMap::new();
                    out_h.insert("content-type", HeaderValue::from_static("video/mp4"));
                    out_h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                    out_h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                    if status == StatusCode::PARTIAL_CONTENT {
                        out_h.insert(
                            "content-range",
                            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, data.len()))
                                .unwrap(),
                        );
                    }
                    let slice = Bytes::copy_from_slice(&data[start as usize..=end as usize]);
                    (status, out_h, slice).into_response()
                }
            }),
        );

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, app).await;
        });

        let (proxy_app, _state) = create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let target = format!("http://127.0.0.1:{}/stalled-edge.mp4", up_port);
        let proxy_url = build_proxied_url(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let t0 = Instant::now();
        let res = reqwest::Client::new()
            .get(&proxy_url)
            .header("Range", "bytes=0-1")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        let got = res.bytes().await.unwrap();
        let elapsed = t0.elapsed();
        assert_eq!(got.as_ref(), &payload[0..2]);
        assert!(
            elapsed < Duration::from_secs(3),
            "Hedged cloud cold probe must recover from stalled edge node in < 3s (not 12s), took {:?}",
            elapsed
        );
    }

    #[tokio::test]
    async fn test_non_cloud_m3u8_skips_range_probe_recovers_403_forwards_extra_headers_and_strips_png_ts() {
        // Simulates three real-world TVBox VOD issues in one end-to-end proxy test:
        // 1) Playlist URL is single-use unless Range-probe is skipped -> count hits on `/once.m3u8`.
        // 2) Upstream returns HTTP 403 when a bad Referer or okhttp/3.15 UA is sent, and ONLY
        //    returns 200 `#EXTM3U` when Referer is dropped, Chrome UA is used, AND `X-Auth-Token: ok42`
        //    (passed via `eh=`) is preserved!
        // 3) The HLS segment is a disguised PNG (`\x89PNG\r\n\x1a\n` prefix + 3 valid 188-byte `0x47` TS
        //    packets, served with `Content-Type: image/png`) and also requires `X-Auth-Token: ok42`.
        let m3u8_hits = Arc::new(AtomicUsize::new(0));
        let seg_saw_extra = Arc::new(AtomicUsize::new(0));

        // Build disguised PNG + 3x188-byte MPEG-TS payload (sync byte 0x47 every 188 bytes)
        let mut disguised_png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D];
        let ts_offset = disguised_png.len();
        for pkt in 0..3u8 {
            let mut packet = vec![0x11 + pkt; 188];
            packet[0] = 0x47;
            disguised_png.extend_from_slice(&packet);
        }
        let expected_ts = disguised_png[ts_offset..].to_vec();
        let disguised_arc = Arc::new(disguised_png);

        let hits_c = m3u8_hits.clone();
        let extra_c = seg_saw_extra.clone();
        let seg_bytes_c = disguised_arc.clone();

        let app = Router::new()
            .route(
                "/once.m3u8",
                any(move |headers: HeaderMap| {
                    let hits = hits_c.clone();
                    async move {
                        let range_present = headers.get("range").is_some();
                        assert!(!range_present, "must NOT send blind Range probe on .m3u8 playlist!");
                        hits.fetch_add(1, Ordering::SeqCst);
                        let tok = headers
                            .get("x-auth-token")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        let ua = headers
                            .get("user-agent")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        let has_ref = headers.get("referer").is_some();
                        if tok != "ok42" || has_ref || ua.contains("okhttp") {
                            return (StatusCode::FORBIDDEN, "403 hotlink blocked").into_response();
                        }
                        let mut h = HeaderMap::new();
                        h.insert("content-type", HeaderValue::from_static("application/vnd.apple.mpegurl"));
                        let body = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.png\n#EXT-X-ENDLIST\n";
                        (StatusCode::OK, h, body).into_response()
                    }
                }),
            )
            .route(
                "/seg0.png",
                any(move |headers: HeaderMap| {
                    let extra_c = extra_c.clone();
                    let bytes = seg_bytes_c.clone();
                    async move {
                        let tok = headers
                            .get("x-auth-token")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        let has_ref = headers.get("referer").is_some();
                        if tok != "ok42" || has_ref {
                            return (StatusCode::FORBIDDEN, "403 seg blocked").into_response();
                        }
                        extra_c.fetch_add(1, Ordering::SeqCst);
                        let mut h = HeaderMap::new();
                        h.insert("content-type", HeaderValue::from_static("image/png"));
                        (StatusCode::OK, h, Bytes::copy_from_slice(&bytes)).into_response()
                    }
                }),
            );

        let up_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, app).await;
        });

        let (proxy_app, _state) = create_proxy_router_with_profile(ProxyProfile::Mobile).unwrap();
        let proxy_listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, proxy_app).await;
        });

        let mut extra = BTreeMap::new();
        extra.insert("X-Auth-Token".to_string(), "ok42".to_string());
        let target = format!("http://127.0.0.1:{}/once.m3u8", up_port);
        let proxy_url = build_proxied_url_with_extra(
            proxy_port,
            &target,
            &ProxyUrlOptions {
                ua: Some("okhttp/3.15".to_string()),
                referer: Some("https://wrong-ref.example.com/".to_string()),
                is_media_stream: true,
                is_cloud_netdisk: false,
                ..Default::default()
            },
            Some(&extra),
        );

        let client = reqwest::Client::new();
        let res = client.get(&proxy_url).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::OK, "403 recovery must succeed on playlist");
        let rewritten_m3u8 = res.text().await.unwrap();
        assert!(rewritten_m3u8.contains("#EXTM3U"));

        // Find the rewritten segment URL inside the M3U8 and fetch it!
        let seg_line = rewritten_m3u8
            .lines()
            .find(|l| !l.starts_with('#') && !l.trim().is_empty())
            .expect("rewritten m3u8 must contain segment URL");
        let seg_full_url = if seg_line.starts_with("http://") {
            seg_line.to_string()
        } else {
            format!("http://127.0.0.1:{}{}", proxy_port, seg_line)
        };
        let seg_res = client.get(&seg_full_url).send().await.unwrap();
        assert_eq!(seg_res.status(), StatusCode::OK, "rewritten segment must succeed with winning headers + eh");
        assert_eq!(
            seg_res.headers().get("content-type").and_then(|v| v.to_str().ok()),
            Some("video/mp2t"),
            "disguised PNG segment must be normalized to video/mp2t"
        );
        let seg_body = seg_res.bytes().await.unwrap();
        assert_eq!(seg_body.as_ref(), expected_ts.as_slice(), "PNG disguise header must be stripped to exact TS sync 0x47");
        assert!(seg_saw_extra.load(Ordering::SeqCst) >= 1, "extra header X-Auth-Token must reach segment fetch");
    }
}
