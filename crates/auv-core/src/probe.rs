use crate::host::SpiderHost;
use crate::http::{HttpRequest, HttpTransport};
use crate::model::{SiteCapability, TvBoxSite};
use crate::netdisk::is_aggregate_pan_site;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;

pub const SITE_PROBE_TIMEOUT_MS: u64 = 3500;
pub const DEFAULT_SITE_PROBE_CONCURRENCY: usize = 6;

pub const STREAM_PROBE_TIMEOUT_MS: u64 = 3500;
pub const STREAM_PROBE_MAX_BYTES: usize = 262_144; // 256 KiB (bytes=0-262143)
pub const DEFAULT_STREAM_PROBE_CONCURRENCY: usize = 4;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayCandidateInput {
    #[serde(default)]
    pub candidate_id: String,
    #[serde(default)]
    pub site_key: String,
    pub episode_url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamProbeResult {
    pub candidate_id: String,
    pub site_key: String,
    pub probe_url: String,
    pub alive: bool,
    pub ttfb_ms: u32,
    pub bytes_read: u32,
    pub elapsed_ms: u32,
    pub speed_kbps: u32,
    pub speed_label: String,
    pub stream_kind: String, // "hls" | "direct" | "unknown"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl StreamProbeResult {
    pub fn unavailable(
        candidate_id: impl Into<String>,
        site_key: impl Into<String>,
        probe_url: impl Into<String>,
        error: impl Into<String>,
    ) -> Self {
        let err = error.into();
        Self {
            candidate_id: candidate_id.into(),
            site_key: site_key.into(),
            probe_url: probe_url.into(),
            alive: false,
            ttfb_ms: 0,
            bytes_read: 0,
            elapsed_ms: 0,
            speed_kbps: 0,
            speed_label: "不可用".to_string(),
            stream_kind: "unknown".to_string(),
            error: if err.is_empty() { None } else { Some(err) },
        }
    }
}

pub fn format_speed_label(alive: bool, speed_kbps: u32) -> String {
    if !alive || speed_kbps == 0 {
        return "不可用".to_string();
    }
    if speed_kbps >= 1024 {
        format!("{:.1} MB/s", (speed_kbps as f64) / 1024.0)
    } else {
        format!("{} KB/s", speed_kbps)
    }
}

const HIJACK_HOSTS: &[&str] = &[
    "baidu.com",
    "sogou.com",
    "so.com",
    "bing.com",
    "google.com",
    "sedoparking.com",
    "dan.com",
    "afternic.com",
    "bodis.com",
    "hugedomains.com",
    "parkingcrew.net",
];

const PARKED_OR_DEAD_HTML_MARKERS: &[&str] = &[
    "domain is for sale",
    "this domain is for sale",
    "buy this domain",
    "parked free, courtesy of",
    "sedoparking",
    "域名出售",
    "该域名正在出售",
    "域名已过期",
    "网站已关闭",
    "站点已停止服务",
    "阻断页",
    "未备案",
];

fn extract_host_lower(raw_url: &str) -> Option<String> {
    Url::parse(raw_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

pub fn is_hijacked_or_parked_response(
    requested_url: &str,
    final_url: &str,
    body_text: &str,
) -> Option<&'static str> {
    let req_host = extract_host_lower(requested_url).unwrap_or_default();
    if let Some(fin_host) = extract_host_lower(final_url) {
        for bad in HIJACK_HOSTS {
            if (fin_host == *bad || fin_host.ends_with(&format!(".{}", bad)))
                && !(req_host == *bad || req_host.ends_with(&format!(".{}", bad)))
            {
                return Some("伪装重定向至搜索引擎或停靠域名");
            }
        }
    }

    let snippet: String = body_text.chars().take(4096).collect();
    let lower = snippet.to_ascii_lowercase();

    for marker in PARKED_OR_DEAD_HTML_MARKERS {
        if lower.contains(marker) {
            return Some("域名出售或站点已关停页面");
        }
    }

    if (lower.contains("http-equiv=\"refresh\"") || lower.contains("window.location"))
        && (lower.contains("baidu.com") || lower.contains("sedoparking.com"))
    {
        return Some("HTML 伪装跳转百度或停靠页");
    }

    None
}

fn build_list_probe_url(base_api: &str) -> Result<String, String> {
    let mut u = Url::parse(base_api.trim()).map_err(|e| format!("API URL 无效: {}", e))?;
    u.query_pairs_mut().append_pair("ac", "list");
    Ok(u.to_string())
}

fn validate_maccms_probe_payload(text: &str) -> Result<(), String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("站点返回空响应".to_string());
    }
    if trimmed.starts_with('<') {
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("<!doctype html") || lower.starts_with("<html") {
            return Err("站点返回 HTML 网页而非影视接口".to_string());
        }
        let has_ty = lower.contains("<ty ") || lower.contains("<ty>");
        let has_video = lower.contains("<video>") || lower.contains("<video ");
        if !has_ty && !has_video {
            return Err("XML 接口无分类且无列表".to_string());
        }
        return Ok(());
    }

    let val: Value =
        serde_json::from_str(trimmed).map_err(|_| "JSON 解析失败（非标准影视接口）".to_string())?;
    let class_len = val
        .get("class")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let list_len = val
        .get("list")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    if class_len == 0 && list_len == 0 {
        return Err("空分类且空列表".to_string());
    }
    Ok(())
}

pub async fn probe_single_site(
    transport: Arc<dyn HttpTransport>,
    spider_host: Arc<dyn SpiderHost>,
    site: &TvBoxSite,
    fallback_jar: Option<String>,
    hosts: Vec<String>,
) -> Result<u32, String> {
    let started = Instant::now();
    let site_c = site.clone();

    let fut = async move {
        if site_c.key == "__douban__" || site_c.api.contains("DouDou") || is_aggregate_pan_site(&site_c) {
            // Built-in Douban / Multi-Netdisk aggregate handler
            if site_c.api.starts_with("http://") || site_c.api.starts_with("https://") {
                let mut req = HttpRequest::get(&site_c.api);
                req.timeout_ms = Some(SITE_PROBE_TIMEOUT_MS);
                req.hosts = hosts;
                let res = transport.send(req).await.map_err(|e| e.to_string())?;
                if res.status < 200 || res.status >= 400 {
                    return Err(format!("HTTP {}", res.status));
                }
                let text = res.text();
                if let Some(reason) =
                    is_hijacked_or_parked_response(&site_c.api, &res.final_url, &text)
                {
                    return Err(reason.to_string());
                }
            }
            return Ok(());
        }

        if matches!(site_c.site_type, 0 | 1 | 4)
            && (site_c.api.starts_with("http://") || site_c.api.starts_with("https://"))
        {
            let url = build_list_probe_url(&site_c.api)?;
            let mut req = HttpRequest::get(&url);
            req.timeout_ms = Some(SITE_PROBE_TIMEOUT_MS);
            req.hosts = hosts;
            let res = transport.send(req).await.map_err(|e| e.to_string())?;
            if res.status < 200 || res.status >= 400 {
                return Err(format!("HTTP {}", res.status));
            }
            let text = res.text();
            if let Some(reason) = is_hijacked_or_parked_response(&url, &res.final_url, &text) {
                return Err(reason.to_string());
            }
            validate_maccms_probe_payload(&text)?;
            return Ok(());
        }

        if matches!(site_c.capability, Some(SiteCapability::Netdisk)) {
            return Ok(());
        }

        if site_c.api.starts_with("csp_") {
            if !spider_host.is_available() {
                return Err("当前平台未就绪 JAR Spider 运行环境".to_string());
            }
            let jar_url = site_c
                .jar
                .clone()
                .filter(|j| !j.trim().is_empty())
                .or(fallback_jar)
                .ok_or_else(|| "缺少 Spider JAR 地址".to_string())?;
            let api_class = site_c.api.clone();
            let site_key = site_c.key.clone();
            let ext = site_c.ext.clone().unwrap_or_default();

            let raw = tokio::task::spawn_blocking(move || {
                spider_host.invoke_spider(
                    jar_url,
                    api_class,
                    site_key,
                    ext,
                    "home".to_string(),
                    "{}".to_string(),
                )
            })
            .await
            .map_err(|e| format!("Spider 执行异常: {}", e))??;

            if let Some(reason) = is_hijacked_or_parked_response("", "", &raw) {
                return Err(reason.to_string());
            }
            let val: Value =
                serde_json::from_str(raw.trim()).map_err(|_| "Spider 返回非合法 JSON".to_string())?;
            let class_len = val
                .get("class")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let list_len = val
                .get("list")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            if class_len == 0 && list_len == 0 {
                return Err("Spider 空分类且空列表".to_string());
            }
            return Ok(());
        }

        if site_c.api.starts_with("http://") || site_c.api.starts_with("https://") {
            let mut req = HttpRequest::get(&site_c.api);
            req.timeout_ms = Some(SITE_PROBE_TIMEOUT_MS);
            req.hosts = hosts;
            let (res, _) = transport
                .send_partial(req, 65_536)
                .await
                .map_err(|e| e.to_string())?;
            if res.status < 200 || res.status >= 400 {
                return Err(format!("HTTP {}", res.status));
            }
            let text = res.text();
            if text.trim().is_empty() {
                return Err("接口响应为空".to_string());
            }
            if let Some(reason) =
                is_hijacked_or_parked_response(&site_c.api, &res.final_url, &text)
            {
                return Err(reason.to_string());
            }
            return Ok(());
        }

        Err("不支持或无效的源地址配置".to_string())
    };

    match tokio::time::timeout(Duration::from_millis(SITE_PROBE_TIMEOUT_MS), fut).await {
        Ok(Ok(())) => Ok(started.elapsed().as_millis().max(1).min(u32::MAX as u128) as u32),
        Ok(Err(e)) => Err(e),
        Err(_) => Err(format!("连接或响应超时 (>{}ms)", SITE_PROBE_TIMEOUT_MS)),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HlsProbeTarget {
    MasterVariant(String),
    MediaSegment(String),
    Empty,
}

fn resolve_relative_url(base_url: &str, target: &str) -> String {
    let t = target.trim();
    if t.starts_with("http://") || t.starts_with("https://") {
        return t.to_string();
    }
    if let Ok(base) = Url::parse(base_url.trim()) {
        if let Ok(joined) = base.join(t) {
            return joined.to_string();
        }
    }
    let prefix = base_url
        .rsplit_once('/')
        .map(|(p, _)| p)
        .unwrap_or(base_url);
    format!("{}/{}", prefix.trim_end_matches('/'), t.trim_start_matches('/'))
}

fn extract_quoted_uri_attr(line: &str) -> Option<String> {
    let upper = line.to_ascii_uppercase();
    let idx = upper.find("URI=")?;
    let rest = line[idx + 4..].trim();
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        let uri = stripped[..end].trim();
        if !uri.is_empty() {
            return Some(uri.to_string());
        }
    } else {
        let end = rest.find(',').unwrap_or(rest.len());
        let uri = rest[..end].trim().trim_matches('\'');
        if !uri.is_empty() {
            return Some(uri.to_string());
        }
    }
    None
}

/// Parses an `#EXTM3U` playlist and returns either:
/// - `MasterVariant(url)` if it is a master playlist (`#EXT-X-STREAM-INF`), or
/// - `MediaSegment(url)` for the 1st real media segment (`.ts` / `.m4s` / `#EXT-X-MAP`).
pub fn parse_m3u8_probe_target(playlist_text: &str, base_url: &str) -> HlsProbeTarget {
    let mut expect_variant_uri = false;
    let mut first_map_uri: Option<String> = None;
    let mut first_segment_uri: Option<String> = None;

    for raw_line in playlist_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('#') {
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("#EXT-X-STREAM-INF") {
                expect_variant_uri = true;
                continue;
            }
            if upper.starts_with("#EXT-X-MAP:") && first_map_uri.is_none() {
                if let Some(u) = extract_quoted_uri_attr(line) {
                    first_map_uri = Some(resolve_relative_url(base_url, &u));
                }
            }
            continue;
        }

        if expect_variant_uri {
            return HlsProbeTarget::MasterVariant(resolve_relative_url(base_url, line));
        }

        if first_segment_uri.is_none() {
            first_segment_uri = Some(resolve_relative_url(base_url, line));
        }
    }

    if let Some(seg) = first_segment_uri {
        return HlsProbeTarget::MediaSegment(seg);
    }
    if let Some(map_seg) = first_map_uri {
        return HlsProbeTarget::MediaSegment(map_seg);
    }
    HlsProbeTarget::Empty
}

fn build_probe_request(
    url: &str,
    headers: &HashMap<String, String>,
    with_range: bool,
    timeout_ms: u64,
    hosts: &[String],
) -> HttpRequest {
    let mut req = HttpRequest::get(url);
    req.timeout_ms = Some(timeout_ms);
    req.hosts = hosts.to_vec();
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("user-agent") {
            req.ua = Some(v.clone());
        } else if k.eq_ignore_ascii_case("referer") {
            req.referer = Some(v.clone());
        } else if k.eq_ignore_ascii_case("origin") {
            req.origin = Some(v.clone());
        } else if k.eq_ignore_ascii_case("cookie") {
            req.cookie = Some(v.clone());
        } else {
            req.extra_headers.insert(k.clone(), v.clone());
        }
    }
    if with_range {
        req.extra_headers.insert(
            "Range".to_string(),
            format!("bytes=0-{}", STREAM_PROBE_MAX_BYTES - 1),
        );
    }
    req
}

fn looks_like_m3u8_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains(".m3u8") || lower.contains("type=m3u8") || lower.contains("format=m3u8")
}

fn is_m3u8_response(headers: &HashMap<String, String>, body: &[u8]) -> bool {
    if let Some(ct) = headers.get("content-type") {
        let lower = ct.to_ascii_lowercase();
        if lower.contains("mpegurl") {
            return true;
        }
    }
    let trimmed = body
        .iter()
        .position(|b| !b.is_ascii_whitespace() && *b != 0xEF && *b != 0xBB && *b != 0xBF)
        .map(|i| &body[i..])
        .unwrap_or(&[]);
    trimmed.starts_with(b"#EXTM3U")
}

fn looks_like_html_error_body(headers: &HashMap<String, String>, body: &[u8]) -> bool {
    if let Some(ct) = headers.get("content-type") {
        if ct.to_ascii_lowercase().contains("text/html") {
            return true;
        }
    }
    let prefix: Vec<u8> = body
        .iter()
        .copied()
        .skip_while(|b| b.is_ascii_whitespace())
        .take(32)
        .map(|b| b.to_ascii_lowercase())
        .collect();
    prefix.starts_with(b"<!doctype html") || prefix.starts_with(b"<html")
}

/// Stage-2 real stream speed probe (2500ms budget, up to 256KB Range fetch on first HLS segment or direct video).
pub async fn probe_stream_url_raw(
    transport: &dyn HttpTransport,
    candidate_id: &str,
    site_key: &str,
    raw_url: &str,
    headers: &HashMap<String, String>,
    hosts: &[String],
) -> StreamProbeResult {
    let clean_url = raw_url.trim();
    if !clean_url.starts_with("http://") && !clean_url.starts_with("https://") {
        return StreamProbeResult::unavailable(
            candidate_id,
            site_key,
            clean_url,
            "非 HTTP(S) 播放流地址",
        );
    }

    let overall_start = Instant::now();
    let probe_fut = async {
        let initial_is_m3u8 = looks_like_m3u8_url(clean_url);
        let req = build_probe_request(
            clean_url,
            headers,
            !initial_is_m3u8,
            STREAM_PROBE_TIMEOUT_MS,
            hosts,
        );

        let seg_start = Instant::now();
        let (res, initial_ttfb_ms) = transport
            .send_partial(req, STREAM_PROBE_MAX_BYTES)
            .await
            .map_err(|e| e.to_string())?;
        let first_elapsed = seg_start.elapsed();

        if res.status < 200 || res.status >= 300 {
            return Err(format!("HTTP {}", res.status));
        }

        if is_m3u8_response(&res.headers, &res.body) {
            let mut playlist_text = res.text();
            let mut current_base = if res.final_url.trim().is_empty() {
                clean_url.to_string()
            } else {
                res.final_url.clone()
            };

            let mut segment_url: Option<String> = None;
            for _depth in 0..3 {
                match parse_m3u8_probe_target(&playlist_text, &current_base) {
                    HlsProbeTarget::MasterVariant(variant_url) => {
                        let spent = overall_start.elapsed().as_millis() as u64;
                        let rem = STREAM_PROBE_TIMEOUT_MS.saturating_sub(spent).max(300);
                        let vreq = build_probe_request(&variant_url, headers, false, rem, hosts);
                        let (vres, _) = transport
                            .send_partial(vreq, STREAM_PROBE_MAX_BYTES)
                            .await
                            .map_err(|e| e.to_string())?;
                        if vres.status < 200 || vres.status >= 300 {
                            return Err(format!("子播放列表 HTTP {}", vres.status));
                        }
                        current_base = if vres.final_url.trim().is_empty() {
                            variant_url
                        } else {
                            vres.final_url.clone()
                        };
                        playlist_text = vres.text();
                    }
                    HlsProbeTarget::MediaSegment(seg) => {
                        segment_url = Some(seg);
                        break;
                    }
                    HlsProbeTarget::Empty => {
                        return Err("M3U8 播放列表无有效媒体分片".to_string());
                    }
                }
            }

            let seg_url =
                segment_url.ok_or_else(|| "M3U8 嵌套层级过深或未找到媒体分片".to_string())?;
            let spent = overall_start.elapsed().as_millis() as u64;
            let rem = STREAM_PROBE_TIMEOUT_MS.saturating_sub(spent).max(300);
            let sreq = build_probe_request(&seg_url, headers, true, rem, hosts);

            let dl_start = Instant::now();
            let (mut sres, mut seg_ttfb_ms) = transport
                .send_partial(sreq, STREAM_PROBE_MAX_BYTES)
                .await
                .map_err(|e| e.to_string())?;
            if matches!(sres.status, 403 | 405 | 416) {
                let spent2 = overall_start.elapsed().as_millis() as u64;
                let rem2 = STREAM_PROBE_TIMEOUT_MS.saturating_sub(spent2).max(500);
                let retry_req = build_probe_request(&seg_url, headers, false, rem2, hosts);
                if let Ok((r2, t2)) = transport.send_partial(retry_req, STREAM_PROBE_MAX_BYTES).await {
                    sres = r2;
                    seg_ttfb_ms = t2;
                }
            }
            let dl_elapsed = dl_start.elapsed();

            if sres.status < 200 || sres.status >= 300 {
                return Err(format!("媒体分片 HTTP {}", sres.status));
            }
            if sres.body.is_empty() {
                return Err("媒体分片读取字节为 0".to_string());
            }
            if looks_like_html_error_body(&sres.headers, &sres.body) {
                return Err("媒体分片返回 HTML 错误页".to_string());
            }

            let bytes_read = sres.body.len() as u32;
            let elapsed_us = dl_elapsed.as_micros().max(1_000);
            let elapsed_ms = dl_elapsed.as_millis().max(1).min(u32::MAX as u128) as u32;
            let bytes_per_sec = (bytes_read as u128 * 1_000_000) / elapsed_us;
            let speed_kbps = (bytes_per_sec / 1024).max(1).min(u32::MAX as u128) as u32;

            return Ok(StreamProbeResult {
                candidate_id: candidate_id.to_string(),
                site_key: site_key.to_string(),
                probe_url: seg_url,
                alive: true,
                ttfb_ms: seg_ttfb_ms.max(initial_ttfb_ms),
                bytes_read,
                elapsed_ms,
                speed_kbps,
                speed_label: format_speed_label(true, speed_kbps),
                stream_kind: "hls".to_string(),
                error: None,
            });
        }

        // Direct media stream (.mp4 / .mkv / .flv)
        if res.body.is_empty() {
            return Err("直链流读取字节为 0".to_string());
        }
        if looks_like_html_error_body(&res.headers, &res.body) {
            return Err("直链返回 HTML 网页而非视频流".to_string());
        }

        let bytes_read = res.body.len() as u32;
        let elapsed_us = first_elapsed.as_micros().max(1_000);
        let elapsed_ms = first_elapsed.as_millis().max(1).min(u32::MAX as u128) as u32;
        let bytes_per_sec = (bytes_read as u128 * 1_000_000) / elapsed_us;
        let speed_kbps = (bytes_per_sec / 1024).max(1).min(u32::MAX as u128) as u32;

        Ok(StreamProbeResult {
            candidate_id: candidate_id.to_string(),
            site_key: site_key.to_string(),
            probe_url: if res.final_url.trim().is_empty() {
                clean_url.to_string()
            } else {
                res.final_url
            },
            alive: true,
            ttfb_ms: initial_ttfb_ms,
            bytes_read,
            elapsed_ms,
            speed_kbps,
            speed_label: format_speed_label(true, speed_kbps),
            stream_kind: "direct".to_string(),
            error: None,
        })
    };

    match tokio::time::timeout(Duration::from_millis(STREAM_PROBE_TIMEOUT_MS), probe_fut).await {
        Ok(Ok(result)) => result,
        Ok(Err(err)) => StreamProbeResult::unavailable(candidate_id, site_key, clean_url, err),
        Err(_) => StreamProbeResult::unavailable(
            candidate_id,
            site_key,
            clean_url,
            format!("流测速超时 (>{}ms)", STREAM_PROBE_TIMEOUT_MS),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AuvResult;
    use crate::http::HttpResponse;
    use async_trait::async_trait;
    use std::sync::Mutex;

    struct MockProbeTransport {
        seen_requests: Arc<Mutex<Vec<(String, Option<String>)>>>,
    }

    #[async_trait]
    impl HttpTransport for MockProbeTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            let range = req
                .extra_headers
                .get("Range")
                .or_else(|| req.extra_headers.get("range"))
                .cloned();
            self.seen_requests
                .lock()
                .unwrap()
                .push((req.url.clone(), range));

            if req.url == "https://cdn.example.com/master.m3u8" {
                return Ok(HttpResponse {
                    status: 200,
                    final_url: req.url,
                    headers: HashMap::from([(
                        "content-type".to_string(),
                        "application/vnd.apple.mpegurl".to_string(),
                    )]),
                    set_cookies: String::new(),
                    body: b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\n1080p/index.m3u8\n"
                        .to_vec(),
                });
            }
            if req.url == "https://cdn.example.com/1080p/index.m3u8" {
                return Ok(HttpResponse {
                    status: 200,
                    final_url: req.url,
                    headers: HashMap::new(),
                    set_cookies: String::new(),
                    body: b"#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:5.0,\nseg_0001.ts\n#EXTINF:5.0,\nseg_0002.ts\n"
                        .to_vec(),
                });
            }
            if req.url == "https://cdn.example.com/1080p/seg_0001.ts" {
                tokio::time::sleep(Duration::from_millis(40)).await;
                let mut ts_bytes = vec![0x47u8; 300_000]; // Larger than 256KB to verify 262144 cap!
                ts_bytes[1] = 0x40;
                return Ok(HttpResponse {
                    status: 206,
                    final_url: req.url,
                    headers: HashMap::from([("content-type".to_string(), "video/mp2t".to_string())]),
                    set_cookies: String::new(),
                    body: ts_bytes,
                });
            }
            if req.url == "https://cdn.example.com/dead.m3u8" {
                return Ok(HttpResponse {
                    status: 404,
                    final_url: req.url,
                    headers: HashMap::new(),
                    set_cookies: String::new(),
                    body: Vec::new(),
                });
            }
            Ok(HttpResponse {
                status: 404,
                ..Default::default()
            })
        }
    }

    #[tokio::test]
    async fn test_m3u8_master_to_first_segment_256kb_range_probe() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let transport = MockProbeTransport {
            seen_requests: seen.clone(),
        };

        let res = probe_stream_url_raw(
            &transport,
            "line_0",
            "fast_vod",
            "https://cdn.example.com/master.m3u8",
            &HashMap::new(),
            &[],
        )
        .await;

        assert!(res.alive);
        assert_eq!(res.stream_kind, "hls");
        assert_eq!(res.probe_url, "https://cdn.example.com/1080p/seg_0001.ts");
        assert_eq!(res.bytes_read, 262_144);
        assert!(res.speed_kbps > 0);
        assert!(
            res.speed_label.ends_with("MB/s") || res.speed_label.ends_with("KB/s"),
            "unexpected speed label: {}",
            res.speed_label
        );

        let calls = seen.lock().unwrap();
        assert_eq!(calls.len(), 3);
        assert_eq!(
            calls[2],
            (
                "https://cdn.example.com/1080p/seg_0001.ts".to_string(),
                Some("bytes=0-262143".to_string())
            )
        );
    }

    #[tokio::test]
    async fn test_dead_stream_returns_unavailable_label() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let transport = MockProbeTransport {
            seen_requests: seen,
        };
        let res = probe_stream_url_raw(
            &transport,
            "line_dead",
            "bad_vod",
            "https://cdn.example.com/dead.m3u8",
            &HashMap::new(),
            &[],
        )
        .await;
        assert!(!res.alive);
        assert_eq!(res.speed_kbps, 0);
        assert_eq!(res.speed_label, "不可用");
    }

    #[test]
    fn test_ext_x_map_and_hijack_detection() {
        let cmaf = "#EXTM3U\n#EXT-X-MAP:URI=\"init_v1.m4s\"\n";
        assert_eq!(
            parse_m3u8_probe_target(cmaf, "https://vod.example.com/hls/play.m3u8"),
            HlsProbeTarget::MediaSegment("https://vod.example.com/hls/init_v1.m4s".to_string())
        );

        assert!(is_hijacked_or_parked_response(
            "https://api.cms.tv/api.php/provide/vod/",
            "https://www.baidu.com/",
            "<html>baidu</html>"
        )
        .is_some());
        assert!(is_hijacked_or_parked_response(
            "https://api.cms.tv/api.php/provide/vod/",
            "https://api.cms.tv/api.php/provide/vod/",
            "<html><body>This domain is for sale!</body></html>"
        )
        .is_some());
    }
}
