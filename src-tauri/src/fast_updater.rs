use futures_util::StreamExt;
use reqwest::{header, Client};
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

const DEFAULT_GITHUB_REPO: &str = "a1245582339/AUV-TV";
const UPDATER_USER_AGENT: &str = "AUV-Desktop-Updater";
const PROBE_SAMPLE_BYTES: u64 = 256 * 1024;
const CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const MAX_WORKERS: usize = 8;
const MAX_CONNS_PER_MIRROR: usize = 4;
const MIN_ACCEPTABLE_CHUNK_BPS: u64 = 90 * 1024;
const SLOW_CHUNK_GRACE_MS: u64 = 2_500;
const PROGRESS_EMIT_INTERVAL_MS: u64 = 120;

const DEFAULT_MIRROR_PREFIXES: &[&str] = &[
    "https://wget.la/",
    "https://edgeone.gh-proxy.org/",
    "https://hk.gh-proxy.org/",
    "https://gh-proxy.org/",
    "https://ghproxy.io/",
];

const PROXY_HOSTS: &[&str] = &[
    "auvtv.bbroot.com",
    "auvbox.bbroot.com",
    "auvtv.ccwu.cc",
    "tvbox-web-87r.pages.dev",
];

pub const DESKTOP_UPDATE_PROGRESS_EVENT: &str = "desktop-update-progress";

#[derive(Default)]
pub struct FastUpdaterState {
    pending_update: AsyncMutex<Option<Update>>,
    cancel_flag: Arc<AtomicBool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPendingUpdateInfo {
    pub version: String,
    pub current_version: String,
    pub date: Option<String>,
    pub body: Option<String>,
    pub download_url: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum DesktopUpdateProgressEvent {
    Started {
        #[serde(rename = "contentLength")]
        content_length: Option<u64>,
    },
    Progress {
        #[serde(rename = "chunkLength")]
        chunk_length: usize,
    },
    Finished,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn extract_release_tag_and_asset(raw_url: &str) -> Option<(String, String)> {
    let parsed = url::Url::parse(raw_url.trim()).ok()?;
    let segs: Vec<&str> = parsed.path_segments()?.filter(|s| !s.is_empty()).collect();

    // Pattern 1: /api/(desktop|release)/download/<tag>/<asset>
    if segs.len() >= 5
        && segs[0] == "api"
        && (segs[1] == "desktop" || segs[1] == "release")
        && segs[2] == "download"
    {
        return Some((segs[3].to_string(), segs[4].to_string()));
    }

    // Pattern 2: github.com/<owner>/<repo>/releases/download/<tag>/<asset>
    if segs.len() >= 6 && segs[2] == "releases" && segs[3] == "download" {
        return Some((segs[4].to_string(), segs[5].to_string()));
    }

    None
}

pub fn expand_mirror_urls(
    download_url: &str,
    raw_json: Option<&serde_json::Value>,
) -> Vec<String> {
    let clean = download_url.trim();
    let mut seen = HashSet::<String>::new();
    let mut fast = Vec::<String>::new();
    let mut fallback = Vec::<String>::new();

    let mut push_unique = |target: &mut Vec<String>, candidate: String| {
        let trimmed = candidate.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            target.push(trimmed);
        }
    };

    if let Some((tag, asset)) = extract_release_tag_and_asset(clean) {
        let github_raw = format!(
            "https://github.com/{}/releases/download/{}/{}",
            DEFAULT_GITHUB_REPO, tag, asset
        );

        // 1. Server-pushed mirror prefixes from latest.json (allows instant server-side mirror updates)
        if let Some(prefixes) = raw_json
            .and_then(|v| v.get("mirror_prefixes"))
            .and_then(|v| v.as_array())
        {
            for p in prefixes {
                if let Some(raw_prefix) = p.as_str() {
                    let trimmed = raw_prefix.trim();
                    if trimmed.starts_with("https://") {
                        let normalized = if trimmed.ends_with('/') {
                            trimmed.to_string()
                        } else {
                            format!("{}/", trimmed)
                        };
                        push_unique(&mut fast, format!("{}{}", normalized, github_raw));
                    }
                }
            }
        }

        // 2. Built-in verified mirror pool
        for prefix in DEFAULT_MIRROR_PREFIXES {
            push_unique(&mut fast, format!("{}{}", prefix, github_raw));
        }

        // 3. Direct GitHub Releases (fast when overseas or on VPN)
        push_unique(&mut fast, github_raw);

        // 4. Explicit Cloudflare proxy fallbacks
        let proxy_path = format!("/api/desktop/download/{}/{}?proxy=1", tag, asset);
        if let Ok(parsed) = url::Url::parse(clean) {
            if let Some(host) = parsed.host_str() {
                if PROXY_HOSTS.iter().any(|h| h.eq_ignore_ascii_case(host)) {
                    push_unique(&mut fallback, format!("https://{}{}", host, proxy_path));
                }
            }
        }
        for host in PROXY_HOSTS {
            push_unique(&mut fallback, format!("https://{}{}", host, proxy_path));
        }
    }

    if !clean.is_empty() {
        let is_proxy = url::Url::parse(clean)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_string()))
            .map(|host| PROXY_HOSTS.iter().any(|h| h.eq_ignore_ascii_case(&host)))
            .unwrap_or(false);
        if is_proxy {
            push_unique(&mut fallback, clean.to_string());
        } else {
            push_unique(&mut fast, clean.to_string());
        }
    }

    fast.extend(fallback);
    fast
}

pub fn parse_content_range_total(header_val: &str) -> Option<u64> {
    let slash = header_val.rfind('/')?;
    let total_str = header_val.get(slash + 1..)?.trim();
    total_str.parse::<u64>().ok().filter(|&v| v > 0)
}

pub fn compute_blended_probe_score(bytes_read: u64, total_ms: u64, body_ms: u64) -> u64 {
    if bytes_read == 0 {
        return 0;
    }
    let body_bps = (bytes_read.saturating_mul(1_000)) / body_ms.max(30);
    let total_bps = (bytes_read.saturating_mul(1_000)) / total_ms.max(50);
    (body_bps.saturating_mul(7) + total_bps.saturating_mul(3)) / 10
}

pub fn looks_like_html(bytes: &[u8]) -> bool {
    if bytes.len() < 2 {
        return false;
    }
    let trimmed = bytes
        .iter()
        .copied()
        .skip_while(|b| b.is_ascii_whitespace())
        .take(16)
        .collect::<Vec<u8>>();
    if trimmed.len() < 2 || trimmed[0] != b'<' {
        return false;
    }
    let lower = String::from_utf8_lossy(&trimmed).to_ascii_lowercase();
    lower.starts_with("<!doctype") || lower.starts_with("<html") || lower.starts_with("<head")
}

struct ProbeHit {
    url: String,
    supports_range: bool,
    total_bytes: u64,
    score_bps: u64,
    initial_bytes: Vec<u8>,
}

struct MirrorSlot {
    url: String,
    semaphore: Arc<Semaphore>,
    score_bps: AtomicU64,
    cooldown_until_ms: AtomicU64,
    failures: AtomicUsize,
}

impl MirrorSlot {
    fn new(url: String, initial_score_bps: u64) -> Self {
        Self {
            url,
            semaphore: Arc::new(Semaphore::new(MAX_CONNS_PER_MIRROR)),
            score_bps: AtomicU64::new(initial_score_bps.max(40_000)),
            cooldown_until_ms: AtomicU64::new(0),
            failures: AtomicUsize::new(0),
        }
    }

    fn is_available(&self, now_ms: u64) -> bool {
        now_ms >= self.cooldown_until_ms.load(Ordering::Relaxed)
            && self.failures.load(Ordering::Relaxed) < 4
    }

    fn penalize(&self, cooldown_ms: u64, severe: bool) {
        self.cooldown_until_ms
            .store(now_epoch_ms().saturating_add(cooldown_ms), Ordering::Relaxed);
        let cur = self.score_bps.load(Ordering::Relaxed);
        self.score_bps.store((cur / 2).max(10_000), Ordering::Relaxed);
        if severe {
            self.failures.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn reward(&self, observed_bps: u64) {
        if observed_bps > 0 {
            let cur = self.score_bps.load(Ordering::Relaxed);
            let next = (cur.saturating_mul(2).saturating_add(observed_bps)) / 3;
            self.score_bps.store(next.max(20_000), Ordering::Relaxed);
            self.failures.store(0, Ordering::Relaxed);
        }
    }
}

struct ChunkTask {
    index: usize,
    start: u64,
    end: u64,
    attempts: usize,
}

fn build_http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .user_agent(UPDATER_USER_AGENT)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(timeout_secs))
        .pool_max_idle_per_host(MAX_CONNS_PER_MIRROR + 2)
        .build()
        .map_err(|e| format!("Failed to construct updater HTTP client: {}", e))
}

async fn probe_mirrors(
    candidates: &[String],
    cancel_flag: Arc<AtomicBool>,
) -> Vec<ProbeHit> {
    let client = match build_http_client(6) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let targets: Vec<String> = candidates.iter().take(10).cloned().collect();
    let results = Arc::new(Mutex::new(Vec::<ProbeHit>::new()));
    let first_winner_at = Arc::new(AtomicU64::new(0));
    let remaining = Arc::new(AtomicUsize::new(targets.len()));
    let notify = Arc::new(tokio::sync::Notify::new());

    let mut handles = Vec::with_capacity(targets.len());
    for url in targets {
        let client = client.clone();
        let results = results.clone();
        let first_winner_at = first_winner_at.clone();
        let remaining = remaining.clone();
        let notify = notify.clone();
        let cancel_flag = cancel_flag.clone();

        handles.push(tokio::spawn(async move {
            let outcome: Option<ProbeHit> = async {
                if cancel_flag.load(Ordering::Relaxed) {
                    return None;
                }
                let start = Instant::now();
                let resp = client
                    .get(&url)
                    .header(header::RANGE, format!("bytes=0-{}", PROBE_SAMPLE_BYTES - 1))
                    .header(header::ACCEPT_ENCODING, "identity")
                    .send()
                    .await
                    .ok()?;

                let status = resp.status();
                if status != reqwest::StatusCode::PARTIAL_CONTENT && status != reqwest::StatusCode::OK {
                    return None;
                }
                if let Some(ct) = resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
                    let lower = ct.to_ascii_lowercase();
                    if lower.contains("text/html") || lower.contains("application/json") {
                        return None;
                    }
                }

                let supports_range = status == reqwest::StatusCode::PARTIAL_CONTENT
                    || resp
                        .headers()
                        .get(header::ACCEPT_RANGES)
                        .and_then(|v| v.to_str().ok())
                        .map(|v| v.to_ascii_lowercase().contains("bytes"))
                        .unwrap_or(false);

                let total_bytes = if status == reqwest::StatusCode::PARTIAL_CONTENT {
                    resp.headers()
                        .get(header::CONTENT_RANGE)
                        .and_then(|v| v.to_str().ok())
                        .and_then(parse_content_range_total)
                        .unwrap_or(0)
                } else {
                    resp.content_length().unwrap_or(0)
                };

                let body_start = Instant::now();
                let mut sample = Vec::with_capacity(PROBE_SAMPLE_BYTES as usize);
                let mut stream = resp.bytes_stream();
                while sample.len() < PROBE_SAMPLE_BYTES as usize {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return None;
                    }
                    match stream.next().await {
                        Some(Ok(chunk)) => {
                            let need = (PROBE_SAMPLE_BYTES as usize) - sample.len();
                            let take = chunk.len().min(need);
                            sample.extend_from_slice(&chunk[..take]);
                        }
                        Some(Err(_)) => return None,
                        None => break,
                    }
                }

                if sample.len() < 4 || looks_like_html(&sample) {
                    return None;
                }

                let total_ms = start.elapsed().as_millis().max(50) as u64;
                let body_ms = body_start.elapsed().as_millis().max(30) as u64;
                let score_bps = compute_blended_probe_score(sample.len() as u64, total_ms, body_ms);

                Some(ProbeHit {
                    url,
                    supports_range,
                    total_bytes,
                    score_bps,
                    initial_bytes: sample,
                })
            }
            .await;

            if let Some(hit) = outcome {
                let mut guard = results.lock().unwrap();
                guard.push(hit);
                let _ = first_winner_at.compare_exchange(
                    0,
                    now_epoch_ms(),
                    Ordering::Relaxed,
                    Ordering::Relaxed,
                );
                let fast_count = guard
                    .iter()
                    .filter(|r| r.supports_range && r.total_bytes > 0 && r.score_bps >= 600_000)
                    .count();
                if fast_count >= 2 {
                    notify.notify_waiters();
                }
            }

            if remaining.fetch_sub(1, Ordering::AcqRel) == 1 {
                notify.notify_waiters();
            }
        }));
    }

    let deadline = Instant::now() + Duration::from_millis(5_500);
    loop {
        if cancel_flag.load(Ordering::Relaxed) || remaining.load(Ordering::Acquire) == 0 {
            break;
        }
        {
            let guard = results.lock().unwrap();
            let fast_count = guard
                .iter()
                .filter(|r| r.supports_range && r.total_bytes > 0 && r.score_bps >= 600_000)
                .count();
            if fast_count >= 2 {
                break;
            }
        }
        let first = first_winner_at.load(Ordering::Relaxed);
        if first > 0 && now_epoch_ms().saturating_sub(first) >= 1_400 {
            break;
        }
        if Instant::now() >= deadline {
            break;
        }
        let _ = tokio::time::timeout(Duration::from_millis(80), notify.notified()).await;
    }

    for h in handles {
        h.abort();
    }

    let mut out = results.lock().unwrap().drain(..).collect::<Vec<_>>();
    out.sort_by(|a, b| b.score_bps.cmp(&a.score_bps));
    out
}

fn pick_mirror<'a>(
    mirrors: &'a [Arc<MirrorSlot>],
    exclude: &HashSet<String>,
) -> Option<Arc<MirrorSlot>> {
    let now = now_epoch_ms();
    let mut ready: Vec<&Arc<MirrorSlot>> = mirrors
        .iter()
        .filter(|m| m.is_available(now) && !exclude.contains(&m.url))
        .collect();

    if ready.is_empty() {
        ready = mirrors.iter().filter(|m| m.is_available(now)).collect();
    }

    if !ready.is_empty() {
        ready.sort_by(|a, b| {
            b.score_bps
                .load(Ordering::Relaxed)
                .cmp(&a.score_bps.load(Ordering::Relaxed))
        });
        let top = ready[0];
        let top_score = top.score_bps.load(Ordering::Relaxed);
        let min_idle_score = ((top_score.saturating_mul(35)) / 100).max(250_000);
        if let Some(idle_fast) = ready.iter().find(|m| {
            m.semaphore.available_permits() > 0
                && (Arc::ptr_eq(m, top) || m.score_bps.load(Ordering::Relaxed) >= min_idle_score)
        }) {
            return Some((*idle_fast).clone());
        }
        return Some(top.clone());
    }

    mirrors
        .iter()
        .min_by_key(|m| m.cooldown_until_ms.load(Ordering::Relaxed))
        .cloned()
}

async fn parallel_download_bytes(
    app: &AppHandle,
    candidates: &[String],
    cancel_flag: Arc<AtomicBool>,
) -> Result<Vec<u8>, String> {
    if candidates.is_empty() {
        return Err("No update download candidates".to_string());
    }
    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Update download cancelled".to_string());
    }

    let probed = probe_mirrors(candidates, cancel_flag.clone()).await;
    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Update download cancelled".to_string());
    }

    let range_winners: Vec<&ProbeHit> = probed
        .iter()
        .filter(|p| p.supports_range && p.total_bytes > PROBE_SAMPLE_BYTES)
        .collect();

    let total_bytes = range_winners
        .first()
        .map(|p| p.total_bytes)
        .ok_or_else(|| "No range-capable fast mirror responded during probe".to_string())?;

    let mut mirror_slots = Vec::<Arc<MirrorSlot>>::new();
    let mut seen_urls = HashSet::<String>::new();
    for hit in &range_winners {
        if seen_urls.insert(hit.url.clone()) {
            mirror_slots.push(Arc::new(MirrorSlot::new(hit.url.clone(), hit.score_bps)));
        }
    }
    for url in candidates {
        if seen_urls.insert(url.clone()) {
            mirror_slots.push(Arc::new(MirrorSlot::new(url.clone(), 40_000)));
        }
    }

    let _ = app.emit(
        DESKTOP_UPDATE_PROGRESS_EVENT,
        DesktopUpdateProgressEvent::Started {
            content_length: Some(total_bytes),
        },
    );

    // Build chunk plan; reuse the already-downloaded initial probe sample as chunk 0!
    let mut chunks = Vec::<Option<Vec<u8>>>::new();
    let mut queue = VecDeque::<ChunkTask>::new();
    let mut start_offset = 0u64;

    if let Some(seed) = range_winners.first() {
        if !seed.initial_bytes.is_empty() && (seed.initial_bytes.len() as u64) < total_bytes {
            let seed_len = seed.initial_bytes.len();
            chunks.push(Some(seed.initial_bytes.clone()));
            start_offset = seed_len as u64;
            let _ = app.emit(
                DESKTOP_UPDATE_PROGRESS_EVENT,
                DesktopUpdateProgressEvent::Progress {
                    chunk_length: seed_len,
                },
            );
        }
    }

    let mut off = start_offset;
    while off < total_bytes {
        let end = (off + CHUNK_BYTES - 1).min(total_bytes - 1);
        let idx = chunks.len();
        chunks.push(None);
        queue.push_back(ChunkTask {
            index: idx,
            start: off,
            end,
            attempts: 0,
        });
        off = end + 1;
    }

    let client = build_http_client(30)?;
    let queue_shared = Arc::new(Mutex::new(queue));
    let chunks_shared = Arc::new(Mutex::new(chunks));
    let mirrors_shared = Arc::new(mirror_slots);
    let aborted = Arc::new(AtomicBool::new(false));
    let pending_emit_bytes = Arc::new(AtomicUsize::new(0));

    // Smooth progress emitter (~8 Hz) so React UI updates cleanly without flooding IPC.
    let emitter_app = app.clone();
    let emitter_pending = pending_emit_bytes.clone();
    let emitter_aborted = aborted.clone();
    let emitter_cancel = cancel_flag.clone();
    let emitter_done = Arc::new(AtomicBool::new(false));
    let emitter_done_clone = emitter_done.clone();
    let emitter_handle = tokio::spawn(async move {
        while !emitter_done_clone.load(Ordering::Relaxed)
            && !emitter_aborted.load(Ordering::Relaxed)
            && !emitter_cancel.load(Ordering::Relaxed)
        {
            tokio::time::sleep(Duration::from_millis(PROGRESS_EMIT_INTERVAL_MS)).await;
            let delta = emitter_pending.swap(0, Ordering::AcqRel);
            if delta > 0 {
                let _ = emitter_app.emit(
                    DESKTOP_UPDATE_PROGRESS_EVENT,
                    DesktopUpdateProgressEvent::Progress {
                        chunk_length: delta,
                    },
                );
            }
        }
    });

    let worker_count = {
        let q_len = queue_shared.lock().unwrap().len();
        MAX_WORKERS.min(q_len.max(1))
    };

    let mut worker_handles = Vec::with_capacity(worker_count);
    for _ in 0..worker_count {
        let client = client.clone();
        let queue_shared = queue_shared.clone();
        let chunks_shared = chunks_shared.clone();
        let mirrors_shared = mirrors_shared.clone();
        let aborted = aborted.clone();
        let cancel_flag = cancel_flag.clone();
        let pending_emit_bytes = pending_emit_bytes.clone();

        worker_handles.push(tokio::spawn(async move {
            loop {
                if aborted.load(Ordering::Relaxed) || cancel_flag.load(Ordering::Relaxed) {
                    return false;
                }
                let mut task = match queue_shared.lock().unwrap().pop_front() {
                    Some(t) => t,
                    None => return true,
                };

                let expected_total = (task.end - task.start + 1) as usize;
                let mut chunk_buf = Vec::<u8>::with_capacity(expected_total);
                let mut tried = HashSet::<String>::new();
                let mut done = false;

                while !done
                    && task.attempts < 10
                    && !aborted.load(Ordering::Relaxed)
                    && !cancel_flag.load(Ordering::Relaxed)
                {
                    task.attempts += 1;
                    let slot = match pick_mirror(&mirrors_shared, &tried) {
                        Some(s) => s,
                        None => break,
                    };
                    tried.insert(slot.url.clone());
                    if tried.len() >= mirrors_shared.len() {
                        tried.clear();
                    }

                    let permit = match slot.semaphore.clone().acquire_owned().await {
                        Ok(p) => p,
                        Err(_) => break,
                    };

                    let current_pos = task.start + chunk_buf.len() as u64;
                    let remaining_bytes = (task.end - current_pos + 1) as usize;
                    let chunk_start = Instant::now();
                    let mut attempt_written = 0usize;
                    let mut had_error = false;

                    let req_res = client
                        .get(&slot.url)
                        .header(header::RANGE, format!("bytes={}-{}", current_pos, task.end))
                        .header(header::ACCEPT_ENCODING, "identity")
                        .send()
                        .await;

                    match req_res {
                        Ok(resp) => {
                            let status = resp.status();
                            if status == reqwest::StatusCode::TOO_MANY_REQUESTS
                                || status == reqwest::StatusCode::SERVICE_UNAVAILABLE
                            {
                                slot.penalize(5_000, false);
                                had_error = true;
                            } else if status != reqwest::StatusCode::PARTIAL_CONTENT
                                && !(status == reqwest::StatusCode::OK
                                    && current_pos == 0
                                    && task.end + 1 == total_bytes)
                            {
                                slot.penalize(15_000, true);
                                had_error = true;
                            } else {
                                let now_ms = now_epoch_ms();
                                let best_alt_bps = mirrors_shared
                                    .iter()
                                    .filter(|m| !Arc::ptr_eq(m, &slot) && m.is_available(now_ms))
                                    .map(|m| m.score_bps.load(Ordering::Relaxed))
                                    .max()
                                    .unwrap_or(0);
                                let slow_threshold_bps = if best_alt_bps >= MIN_ACCEPTABLE_CHUNK_BPS
                                {
                                    MIN_ACCEPTABLE_CHUNK_BPS.max(best_alt_bps / 3)
                                } else {
                                    0
                                };

                                let mut stream = resp.bytes_stream();
                                while attempt_written < remaining_bytes {
                                    if aborted.load(Ordering::Relaxed)
                                        || cancel_flag.load(Ordering::Relaxed)
                                    {
                                        break;
                                    }
                                    match stream.next().await {
                                        Some(Ok(bytes)) => {
                                            let take = bytes
                                                .len()
                                                .min(remaining_bytes - attempt_written);
                                            if take > 0 {
                                                chunk_buf.extend_from_slice(&bytes[..take]);
                                                attempt_written += take;
                                                pending_emit_bytes.fetch_add(take, Ordering::AcqRel);
                                            }
                                            if slow_threshold_bps > 0 {
                                                let elapsed_ms =
                                                    chunk_start.elapsed().as_millis() as u64;
                                                if elapsed_ms >= SLOW_CHUNK_GRACE_MS {
                                                    let avg_bps = ((attempt_written as u64)
                                                        .saturating_mul(1_000))
                                                        / elapsed_ms.max(1);
                                                    if avg_bps < slow_threshold_bps {
                                                        slot.penalize(15_000, false);
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                        Some(Err(_)) => {
                                            slot.penalize(8_000, true);
                                            had_error = true;
                                            break;
                                        }
                                        None => break,
                                    }
                                }
                            }
                        }
                        Err(_) => {
                            slot.penalize(8_000, true);
                            had_error = true;
                        }
                    }

                    drop(permit);

                    let elapsed_ms = chunk_start.elapsed().as_millis().max(1) as u64;
                    if chunk_buf.len() == expected_total {
                        let bps = ((attempt_written as u64).saturating_mul(1_000)) / elapsed_ms;
                        slot.reward(bps);
                        done = true;
                    } else if attempt_written == 0 {
                        slot.penalize(8_000, true);
                        had_error = true;
                    }

                    if had_error
                        && !done
                        && !aborted.load(Ordering::Relaxed)
                        && !cancel_flag.load(Ordering::Relaxed)
                    {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                }

                if !done {
                    aborted.store(true, Ordering::Relaxed);
                    return false;
                }

                chunks_shared.lock().unwrap()[task.index] = Some(chunk_buf);
            }
        }));
    }

    let mut all_ok = true;
    for h in worker_handles {
        match h.await {
            Ok(true) => {}
            _ => all_ok = false,
        }
    }

    emitter_done.store(true, Ordering::Relaxed);
    let _ = emitter_handle.await;

    let leftover = pending_emit_bytes.swap(0, Ordering::AcqRel);
    if leftover > 0 && all_ok && !cancel_flag.load(Ordering::Relaxed) {
        let _ = app.emit(
            DESKTOP_UPDATE_PROGRESS_EVENT,
            DesktopUpdateProgressEvent::Progress {
                chunk_length: leftover,
            },
        );
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Update download cancelled".to_string());
    }
    if !all_ok || aborted.load(Ordering::Relaxed) {
        return Err("Parallel multi-mirror download incomplete".to_string());
    }

    let mut guard = chunks_shared.lock().unwrap();
    let mut final_bytes = Vec::<u8>::with_capacity(total_bytes as usize);
    for slot in guard.iter_mut() {
        let part = slot
            .take()
            .ok_or_else(|| "Missing chunk during update assembly".to_string())?;
        final_bytes.extend_from_slice(&part);
    }

    if final_bytes.len() as u64 != total_bytes {
        return Err(format!(
            "Update byte size mismatch: got {}, expected {}",
            final_bytes.len(),
            total_bytes
        ));
    }

    Ok(final_bytes)
}

#[tauri::command]
pub async fn desktop_check_update(
    app: AppHandle,
    state: tauri::State<'_, FastUpdaterState>,
) -> Result<Option<DesktopPendingUpdateInfo>, String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {}", e))?;

    let maybe_update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?;

    let mut slot = state.pending_update.lock().await;
    match maybe_update {
        Some(update) => {
            let info = DesktopPendingUpdateInfo {
                version: update.version.clone(),
                current_version: update.current_version.clone(),
                date: update.date.map(|d| d.to_string()),
                body: update.body.clone(),
                download_url: update.download_url.to_string(),
            };
            *slot = Some(update);
            Ok(Some(info))
        }
        None => {
            *slot = None;
            Ok(None)
        }
    }
}

#[tauri::command]
pub async fn desktop_cancel_update(
    state: tauri::State<'_, FastUpdaterState>,
) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn desktop_download_and_install_update(
    app: AppHandle,
    state: tauri::State<'_, FastUpdaterState>,
) -> Result<(), String> {
    let update = {
        let guard = state.pending_update.lock().await;
        guard.clone()
    }
    .ok_or_else(|| "No pending update available; please check for updates first".to_string())?;

    state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel_flag = state.cancel_flag.clone();

    let candidates = expand_mirror_urls(update.download_url.as_str(), Some(&update.raw_json));
    let parallel_res = parallel_download_bytes(&app, &candidates, cancel_flag.clone()).await;

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Update download cancelled".to_string());
    }

    match parallel_res {
        Ok(bytes) => {
            // Cryptographically verify Minisign signature BEFORE finalizing install.
            if update.verify(&bytes).is_ok() {
                let _ = app.emit(
                    DESKTOP_UPDATE_PROGRESS_EVENT,
                    DesktopUpdateProgressEvent::Finished,
                );
                update.install(&bytes).map_err(|e| e.to_string())?;
                let mut guard = state.pending_update.lock().await;
                *guard = None;
                return Ok(());
            }
            // Signature mismatch on mirror bytes — fall back cleanly to official single-stream download.
        }
        Err(_) => {
            // Parallel Range unavailable or all probes failed — fall back to built-in Tauri updater stream.
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Update download cancelled".to_string());
    }

    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();
    let started = Arc::new(AtomicBool::new(false));
    let started_clone = started.clone();

    update
        .download_and_install(
            move |chunk_length, content_length| {
                if !started_clone.swap(true, Ordering::AcqRel) {
                    let _ = app_for_chunk.emit(
                        DESKTOP_UPDATE_PROGRESS_EVENT,
                        DesktopUpdateProgressEvent::Started { content_length },
                    );
                }
                let _ = app_for_chunk.emit(
                    DESKTOP_UPDATE_PROGRESS_EVENT,
                    DesktopUpdateProgressEvent::Progress { chunk_length },
                );
            },
            move || {
                let _ = app_for_finish.emit(
                    DESKTOP_UPDATE_PROGRESS_EVENT,
                    DesktopUpdateProgressEvent::Finished,
                );
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut guard = state.pending_update.lock().await;
    *guard = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_tag_and_asset_from_proxy_and_github_urls() {
        assert_eq!(
            extract_release_tag_and_asset(
                "https://auvtv.bbroot.com/api/desktop/download/desktop-v1.5.38/AUV-v1.5.38-macOS-AppleSilicon-M1-M4.app.tar.gz"
            ),
            Some((
                "desktop-v1.5.38".to_string(),
                "AUV-v1.5.38-macOS-AppleSilicon-M1-M4.app.tar.gz".to_string()
            ))
        );
        assert_eq!(
            extract_release_tag_and_asset(
                "https://github.com/a1245582339/AUV-TV/releases/download/desktop-v1.5.38/AUV-v1.5.38-Windows-64bit-Setup.exe"
            ),
            Some((
                "desktop-v1.5.38".to_string(),
                "AUV-v1.5.38-Windows-64bit-Setup.exe".to_string()
            ))
        );
    }

    #[test]
    fn expands_server_pushed_mirrors_ahead_of_defaults_and_proxy_fallbacks() {
        let raw = serde_json::json!({
            "mirror_prefixes": ["https://custom-fast.example/", "https://wget.la/"]
        });
        let urls = expand_mirror_urls(
            "https://auvtv.bbroot.com/api/desktop/download/desktop-v1.5.38/AUV-v1.5.38-macOS-AppleSilicon-M1-M4.app.tar.gz",
            Some(&raw),
        );
        assert!(urls[0].starts_with("https://custom-fast.example/https://github.com/"));
        assert!(urls[1].starts_with("https://wget.la/https://github.com/"));
        assert!(urls
            .iter()
            .any(|u| u.starts_with("https://edgeone.gh-proxy.org/https://github.com/")));
        assert!(urls
            .iter()
            .any(|u| u.starts_with("https://github.com/a1245582339/AUV-TV/releases/download/")));
        // Cloudflare ?proxy=1 fallbacks must trail fast mirrors
        let first_proxy = urls.iter().position(|u| u.contains("?proxy=1")).unwrap();
        let github_pos = urls.iter().position(|u| u.starts_with("https://github.com/")).unwrap();
        assert!(first_proxy > github_pos);
    }

    #[test]
    fn blended_probe_score_favors_real_bandwidth_over_low_ttfb_slow_mirror() {
        // Mirror A: 800ms TTFB, streams 256 KB in 60ms (4.26 MB/s body speed)
        let fast_high_ttfb = compute_blended_probe_score(262_144, 860, 60);
        // Mirror B: 120ms TTFB, streams 256 KB in 4000ms (64 KB/s body speed)
        let slow_low_ttfb = compute_blended_probe_score(262_144, 4_120, 4_000);
        assert!(fast_high_ttfb > slow_low_ttfb * 20);
    }

    #[test]
    fn progress_events_serialize_matching_ts_schema() {
        let started = serde_json::to_value(DesktopUpdateProgressEvent::Started {
            content_length: Some(63_966_853),
        })
        .unwrap();
        assert_eq!(started["event"], "Started");
        assert_eq!(started["data"]["contentLength"], 63_966_853);

        let prog = serde_json::to_value(DesktopUpdateProgressEvent::Progress {
            chunk_length: 524_288,
        })
        .unwrap();
        assert_eq!(prog["event"], "Progress");
        assert_eq!(prog["data"]["chunkLength"], 524_288);

        let fin = serde_json::to_value(DesktopUpdateProgressEvent::Finished).unwrap();
        assert_eq!(fin["event"], "Finished");
    }

    #[test]
    fn parses_content_range_and_detects_html_error_pages() {
        assert_eq!(
            parse_content_range_total("bytes 0-262143/63966853"),
            Some(63_966_853)
        );
        assert_eq!(parse_content_range_total("bytes 0-10/*"), None);
        assert!(looks_like_html(b"  <!DOCTYPE html><html>502</html>"));
        assert!(!looks_like_html(&[0x1f, 0x8b, 0x08, 0x00]));
    }
}
