use crate::error::{AuvError, AuvResult};
use async_trait::async_trait;
use auv_proxy::Ipv4FirstDnsResolver;
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;

#[derive(Debug, Clone, Default)]
pub struct HttpRequest {
    pub url: String,
    pub method: String, // "GET" | "POST" | "PUT" | "HEAD"
    pub ua: Option<String>,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub cookie: Option<String>,
    pub content_type: Option<String>,
    pub extra_headers: HashMap<String, String>,
    pub body: Option<Vec<u8>>,
    pub capture_cookies: bool,
    pub hosts: Vec<String>,
    pub timeout_ms: Option<u64>,
}

impl HttpRequest {
    pub fn get(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            method: "GET".to_string(),
            ..Default::default()
        }
    }

    pub fn post_json(url: impl Into<String>, body: String) -> Self {
        Self {
            url: url.into(),
            method: "POST".to_string(),
            content_type: Some("application/json".to_string()),
            body: Some(body.into_bytes()),
            ..Default::default()
        }
    }

    pub fn post_bytes(
        url: impl Into<String>,
        body: Vec<u8>,
        content_type: Option<String>,
    ) -> Self {
        Self {
            url: url.into(),
            method: "POST".to_string(),
            content_type,
            body: Some(body),
            ..Default::default()
        }
    }

    pub fn put_json(url: impl Into<String>, body: String) -> Self {
        Self {
            url: url.into(),
            method: "PUT".to_string(),
            content_type: Some("application/json".to_string()),
            body: Some(body.into_bytes()),
            ..Default::default()
        }
    }

    pub fn put_bytes(
        url: impl Into<String>,
        body: Vec<u8>,
        content_type: Option<String>,
    ) -> Self {
        Self {
            url: url.into(),
            method: "PUT".to_string(),
            content_type,
            body: Some(body),
            ..Default::default()
        }
    }

    pub fn post_form(url: impl Into<String>, body: String) -> Self {
        Self {
            url: url.into(),
            method: "POST".to_string(),
            content_type: Some("application/x-www-form-urlencoded".to_string()),
            body: Some(body.into_bytes()),
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct HttpResponse {
    pub status: u16,
    pub final_url: String,
    pub headers: HashMap<String, String>,
    pub set_cookies: String,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn is_ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn json<T: serde::de::DeserializeOwned>(&self) -> AuvResult<T> {
        serde_json::from_slice(&self.body).map_err(|e| AuvError::Parse(e.to_string()))
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .get(&lower)
            .or_else(|| {
                self.headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(name))
                    .map(|(_, v)| v)
            })
            .map(|s| s.as_str())
    }
}

#[async_trait]
pub trait HttpTransport: Send + Sync {
    async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse>;

    /// Sends an HTTP request and reads at most `max_bytes` from the response body before
    /// closing/aborting the stream immediately. Returns `(response, ttfb_ms)`.
    async fn send_partial(&self, req: HttpRequest, max_bytes: usize) -> AuvResult<(HttpResponse, u32)> {
        let started = Instant::now();
        let mut resp = self.send(req).await?;
        let ttfb_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
        if resp.body.len() > max_bytes {
            resp.body.truncate(max_bytes);
        }
        Ok((resp, ttfb_ms))
    }
}

pub struct ReqwestTransport {
    follow_client: reqwest::Client,
    manual_client: reqwest::Client,
}

impl ReqwestTransport {
    pub fn new() -> AuvResult<Self> {
        let dns = Arc::new(Ipv4FirstDnsResolver::default());
        let follow_client = reqwest::Client::builder()
            .dns_resolver(dns.clone())
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(25))
            .redirect(reqwest::redirect::Policy::limited(8))
            .danger_accept_invalid_certs(true)
            .build()
            .map_err(|e| AuvError::Network(e.to_string()))?;

        let manual_client = reqwest::Client::builder()
            .dns_resolver(dns)
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(25))
            .redirect(reqwest::redirect::Policy::none())
            .danger_accept_invalid_certs(true)
            .build()
            .map_err(|e| AuvError::Network(e.to_string()))?;

        Ok(Self {
            follow_client,
            manual_client,
        })
    }
}

pub fn merge_cookie_str(jar: &mut BTreeMap<String, String>, raw: &str) {
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if !key.is_empty() && !val.is_empty() {
                jar.insert(key.to_string(), val.to_string());
            }
        }
    }
}

pub fn serialize_cookie_jar(jar: &BTreeMap<String, String>) -> String {
    jar.iter()
        .map(|(k, v)| format!("{}={}", k, v))
        .collect::<Vec<_>>()
        .join("; ")
}

pub fn merge_cookies(base: &str, incoming: &str) -> String {
    let mut jar = BTreeMap::new();
    merge_cookie_str(&mut jar, base);
    merge_cookie_str(&mut jar, incoming);
    serialize_cookie_jar(&jar)
}

pub fn strip_cookie_key(raw: &str, key_to_strip: &str) -> String {
    let mut jar = BTreeMap::new();
    merge_cookie_str(&mut jar, raw);
    jar.remove(key_to_strip);
    serialize_cookie_jar(&jar)
}

fn apply_hosts_override(target_url: &str, hosts: &[String]) -> (String, Option<String>) {
    if hosts.is_empty() {
        return (target_url.to_string(), None);
    }
    let Ok(mut parsed) = Url::parse(target_url) else {
        return (target_url.to_string(), None);
    };
    let Some(host) = parsed.host_str().map(|s| s.to_ascii_lowercase()) else {
        return (target_url.to_string(), None);
    };
    for rule in hosts {
        if let Some((from, to)) = rule.split_once('=') {
            let from_clean = from.trim().to_ascii_lowercase();
            let to_clean = to.trim();
            if !from_clean.is_empty() && !to_clean.is_empty() && host == from_clean {
                let original_host = parsed.host_str().map(|s| s.to_string());
                if parsed.set_host(Some(to_clean)).is_ok() {
                    return (parsed.to_string(), original_host);
                }
            }
        }
    }
    (target_url.to_string(), None)
}

#[async_trait]
impl HttpTransport for ReqwestTransport {
    async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
        let normalized = tvbox_core::url_norm::normalize_url(&req.url)
            .unwrap_or_else(|_| req.url.clone());

        let mut cookie_jar = BTreeMap::new();
        if let Some(ref ck) = req.cookie {
            merge_cookie_str(&mut cookie_jar, ck);
        }

        let mut current_url = normalized;
        let mut current_method = match req.method.to_ascii_uppercase().as_str() {
            "POST" => reqwest::Method::POST,
            "PUT" => reqwest::Method::PUT,
            "PATCH" => reqwest::Method::PATCH,
            "DELETE" => reqwest::Method::DELETE,
            "HEAD" => reqwest::Method::HEAD,
            _ => reqwest::Method::GET,
        };

        let max_hops = if req.capture_cookies { 6 } else { 1 };
        let client = if req.capture_cookies {
            &self.manual_client
        } else {
            &self.follow_client
        };

        let mut captured_cookies = BTreeMap::new();
        let mut last_res: Option<reqwest::Response> = None;

        for _hop in 0..max_hops {
            let (connect_url, orig_host) = apply_hosts_override(&current_url, &req.hosts);
            let mut builder = client
                .request(current_method.clone(), &connect_url)
                .header(
                    "User-Agent",
                    req.ua.as_deref().unwrap_or("okhttp/3.15"),
                )
                .header("Accept", "*/*");

            if let Some(ms) = req.timeout_ms {
                builder = builder.timeout(Duration::from_millis(ms));
            }
            if let Some(ref r) = req.referer {
                if !r.is_empty() {
                    builder = builder.header("Referer", r);
                }
            }
            if let Some(ref o) = req.origin {
                if !o.is_empty() {
                    builder = builder.header("Origin", o);
                }
            }
            if !cookie_jar.is_empty() {
                builder = builder.header("Cookie", serialize_cookie_jar(&cookie_jar));
            }
            if let Some(oh) = orig_host {
                builder = builder.header("Host", oh);
            }
            for (k, v) in &req.extra_headers {
                if !k.eq_ignore_ascii_case("host") && !k.eq_ignore_ascii_case("content-length") {
                    builder = builder.header(k.as_str(), v.as_str());
                }
            }
            if matches!(
                current_method,
                reqwest::Method::POST | reqwest::Method::PUT | reqwest::Method::PATCH
            ) {
                if let Some(ref ct) = req.content_type {
                    if !req
                        .extra_headers
                        .keys()
                        .any(|k| k.eq_ignore_ascii_case("content-type"))
                    {
                        builder = builder.header("Content-Type", ct);
                    }
                }
                if let Some(ref body) = req.body {
                    builder = builder.body(body.clone());
                }
            }

            let res = builder
                .send()
                .await
                .map_err(|e| AuvError::Network(e.to_string()))?;

            for val in res.headers().get_all("set-cookie").iter() {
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
                                    captured_cookies.remove(key);
                                } else {
                                    cookie_jar.insert(key.to_string(), value.to_string());
                                    captured_cookies.insert(key.to_string(), value.to_string());
                                }
                            }
                        }
                    }
                }
            }

            let code = res.status().as_u16();
            if req.capture_cookies && matches!(code, 301 | 302 | 303 | 307 | 308) {
                if let Some(loc) = res.headers().get("location").and_then(|v| v.to_str().ok()) {
                    if let Ok(base) = Url::parse(&current_url) {
                        if let Ok(next) = base.join(loc) {
                            current_url = next.to_string();
                            if code == 303
                                || (code == 302 && current_method == reqwest::Method::POST)
                            {
                                current_method = reqwest::Method::GET;
                            }
                            last_res = Some(res);
                            continue;
                        }
                    }
                }
            }

            last_res = Some(res);
            break;
        }

        let res = last_res.ok_or_else(|| AuvError::Network("Empty upstream response".into()))?;
        let status = res.status().as_u16();
        let final_url = if req.capture_cookies {
            current_url
        } else {
            res.url().to_string()
        };
        let mut headers = HashMap::new();
        for (k, v) in res.headers().iter() {
            if let Ok(s) = v.to_str() {
                headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
            }
        }
        let body = res
            .bytes()
            .await
            .map_err(|e| AuvError::Network(e.to_string()))?
            .to_vec();

        Ok(HttpResponse {
            status,
            final_url,
            headers,
            set_cookies: serialize_cookie_jar(&captured_cookies),
            body,
        })
    }

    async fn send_partial(&self, req: HttpRequest, max_bytes: usize) -> AuvResult<(HttpResponse, u32)> {
        let normalized = tvbox_core::url_norm::normalize_url(&req.url)
            .unwrap_or_else(|_| req.url.clone());
        let (connect_url, orig_host) = apply_hosts_override(&normalized, &req.hosts);

        let method = match req.method.to_ascii_uppercase().as_str() {
            "POST" => reqwest::Method::POST,
            "PUT" => reqwest::Method::PUT,
            "HEAD" => reqwest::Method::HEAD,
            _ => reqwest::Method::GET,
        };

        let mut builder = self
            .follow_client
            .request(method.clone(), &connect_url)
            .header("User-Agent", req.ua.as_deref().unwrap_or("okhttp/3.15"))
            .header("Accept", "*/*");

        if let Some(ms) = req.timeout_ms {
            builder = builder.timeout(Duration::from_millis(ms));
        }
        if let Some(ref r) = req.referer {
            if !r.is_empty() {
                builder = builder.header("Referer", r);
            }
        }
        if let Some(ref o) = req.origin {
            if !o.is_empty() {
                builder = builder.header("Origin", o);
            }
        }
        if let Some(ref ck) = req.cookie {
            if !ck.trim().is_empty() {
                let mut jar = BTreeMap::new();
                merge_cookie_str(&mut jar, ck);
                if !jar.is_empty() {
                    builder = builder.header("Cookie", serialize_cookie_jar(&jar));
                }
            }
        }
        if let Some(oh) = orig_host {
            builder = builder.header("Host", oh);
        }
        for (k, v) in &req.extra_headers {
            if !k.eq_ignore_ascii_case("host") && !k.eq_ignore_ascii_case("content-length") {
                builder = builder.header(k.as_str(), v.as_str());
            }
        }

        let started = Instant::now();
        let mut res = builder
            .send()
            .await
            .map_err(|e| AuvError::Network(e.to_string()))?;
        let ttfb_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;

        let status = res.status().as_u16();
        let final_url = res.url().to_string();
        let mut headers = HashMap::new();
        for (k, v) in res.headers().iter() {
            if let Ok(s) = v.to_str() {
                headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
            }
        }

        let mut body = Vec::with_capacity(max_bytes.min(262_144));
        if max_bytes > 0 && method != reqwest::Method::HEAD {
            while body.len() < max_bytes {
                match res.chunk().await {
                    Ok(Some(chunk)) => {
                        let remaining = max_bytes - body.len();
                        if chunk.len() >= remaining {
                            body.extend_from_slice(&chunk[..remaining]);
                            break;
                        } else {
                            body.extend_from_slice(&chunk);
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        if body.is_empty() {
                            return Err(AuvError::Network(e.to_string()));
                        }
                        break;
                    }
                }
            }
        }
        // Dropping `res` right here immediately aborts the remaining HTTP response stream!
        drop(res);

        Ok((
            HttpResponse {
                status,
                final_url,
                headers,
                set_cookies: String::new(),
                body,
            },
            ttfb_ms,
        ))
    }
}

/// Hardened HTTP transport dedicated exclusively to AI model calls.
/// Enforces `rustls` with compiled-in `webpki_roots` ONLY (rejecting OS/user self-signed MITM CAs)
/// and blocks cleartext `http://` to public hosts.
pub struct StrictAiTransport {
    inner: auv_proxy::StrictAiHttpClient,
}

impl StrictAiTransport {
    pub fn new() -> AuvResult<Self> {
        let inner = auv_proxy::StrictAiHttpClient::new().map_err(AuvError::Network)?;
        Ok(Self { inner })
    }
}

#[async_trait]
impl HttpTransport for StrictAiTransport {
    async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
        let endpoint =
            auv_proxy::resolve_strict_ai_chat_endpoint(&req.url).map_err(AuvError::Network)?;
        let method = match req.method.to_ascii_uppercase().as_str() {
            "POST" => reqwest::Method::POST,
            "GET" => reqwest::Method::GET,
            _ => {
                return Err(AuvError::Network(
                    "AI 安全通道仅支持 POST/GET 请求".to_string(),
                ))
            }
        };
        let timeout_ms = req.timeout_ms.unwrap_or(35_000).clamp(3_000, 60_000);
        let mut builder = self
            .inner
            .raw_client()
            .request(method, &endpoint)
            .timeout(Duration::from_millis(timeout_ms));

        if let Some(ref ct) = req.content_type {
            if !ct.trim().is_empty() {
                builder = builder.header("Content-Type", ct.trim());
            }
        }
        for (k, v) in &req.extra_headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        if let Some(body) = req.body {
            builder = builder.body(body);
        }

        let resp = builder.send().await.map_err(|e| {
            if e.is_timeout() {
                return AuvError::Network(
                    "AI 模型连接超时，请检查网络或切换响应更快的模型".to_string(),
                );
            }
            let mut chain = e.to_string();
            let mut src = std::error::Error::source(&e);
            while let Some(s) = src {
                chain.push_str(" | ");
                chain.push_str(&s.to_string());
                src = s.source();
            }
            let lower = chain.to_ascii_lowercase();
            if lower.contains("certificate")
                || lower.contains("unknownissuer")
                || lower.contains("invalid peer certificate")
                || lower.contains("certnotvalidforname")
                || lower.contains("bad signature")
                || lower.contains("tls")
                || lower.contains("handshake")
            {
                AuvError::Network(
                    "检测到不受信任的 TLS 证书（可能开启了 HTTPS 解密抓包代理或存在网络劫持），已阻断连接以保护 API Key"
                        .to_string(),
                )
            } else {
                AuvError::Network(format!("AI 模型网络连接失败：{}", e))
            }
        })?;

        let status = resp.status().as_u16();
        let final_url = resp.url().to_string();
        let mut headers = HashMap::new();
        for (k, v) in resp.headers().iter() {
            if let Ok(s) = v.to_str() {
                headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
            }
        }
        let body = resp
            .bytes()
            .await
            .map_err(|e| AuvError::Network(format!("读取 AI 模型响应失败: {}", e)))?
            .to_vec();

        Ok(HttpResponse {
            status,
            final_url,
            headers,
            set_cookies: String::new(),
            body,
        })
    }
}
