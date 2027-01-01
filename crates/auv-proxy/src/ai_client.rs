//! Hardened Anti-MITM TLS HTTP Client for AI Model Requests (`ai_client.rs`).
//!
//! Security properties:
//! 1. Uses a preconfigured `rustls::ClientConfig` whose `RootCertStore` contains ONLY
//!    compiled-in Mozilla public CA roots (`webpki_roots::TLS_SERVER_ROOTS`).
//!    OS / user-installed self-signed MITM proxy certificates (Charles, Proxyman, Fiddler,
//!    Reqable, HttpCanary, Clash MITM, corporate SSL inspection appliances) are NEVER loaded
//!    and are rejected during the TLS handshake before any HTTP header (`Authorization: Bearer`)
//!    is transmitted.
//! 2. Standard TCP / HTTP `CONNECT` proxy tunneling (e.g. normal Clash / V2Ray / system proxy
//!    forwarding encrypted TLS streams without replacing server certificates) continues to work.
//! 3. Enforces `https://` for all public internet hosts; plain `http://` is permitted strictly
//!    for loopback and RFC1918 private LAN addresses (e.g. local Ollama / LM Studio / vLLM).
//! 4. Disables automatic HTTP redirects (`redirect::Policy::none()`) to prevent SSL-stripping
//!    or cross-host credential redirect attacks.

use crate::proxy::Ipv4FirstDnsResolver;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::Duration;
use url::Url;

pub fn is_local_or_private_lan_host(raw_host: &str) -> bool {
    let trimmed = raw_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed == "localhost"
        || trimmed.ends_with(".localhost")
        || trimmed.ends_with(".local")
    {
        return true;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => is_local_or_private_ipv4(v4),
            IpAddr::V6(v6) => is_local_or_private_ipv6(v6),
        };
    }
    false
}

fn is_local_or_private_ipv4(ip: Ipv4Addr) -> bool {
    ip.is_loopback() || ip.is_private() || ip.is_link_local()
}

fn is_local_or_private_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() {
        return true;
    }
    let seg0 = ip.segments()[0];
    // Unique local (fc00::/7) or link-local (fe80::/10)
    (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
}

/// Validates an AI provider Base URL and resolves the `/chat/completions` endpoint.
/// Rejects cleartext `http://` on any non-local / non-private-LAN host.
pub fn resolve_strict_ai_chat_endpoint(raw_base_url: &str) -> Result<String, String> {
    let trimmed = raw_base_url.trim();
    if trimmed.is_empty() {
        return Err("请填写模型服务接口地址".to_string());
    }
    let parsed = Url::parse(trimmed)
        .map_err(|_| "请填写有效的 https:// 模型服务接口地址".to_string())?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "模型服务接口地址缺少有效主机名".to_string())?;

    match parsed.scheme() {
        "https" => {}
        "http" => {
            if !is_local_or_private_lan_host(host) {
                return Err(
                    "为保护 API Key 不被明文抓包，公网模型接口必须使用 https:// 加密地址（仅本机或局域网服务可使用 http://）"
                        .to_string(),
                );
            }
        }
        _ => {
            return Err("模型服务接口仅支持 https:// 协议（或本机局域网 http://）".to_string());
        }
    }

    let clean = trimmed.trim_end_matches('/');
    if clean.ends_with("/chat/completions") {
        Ok(clean.to_string())
    } else {
        Ok(format!("{}/chat/completions", clean))
    }
}

#[allow(deprecated)]
pub fn build_webpki_only_rustls_config() -> Result<rustls::ClientConfig, String> {
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化严格 TLS 协议配置失败: {}", e))?
        .with_root_certificates(root_store)
        .with_no_client_auth();
    Ok(cfg)
}

fn humanize_strict_ai_transport_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return "AI 模型连接超时，请检查网络或切换响应更快的模型".to_string();
    }
    // Walk error chain for TLS / certificate verification failures
    let mut chain_msg = err.to_string();
    let mut source = std::error::Error::source(err);
    while let Some(src) = source {
        chain_msg.push_str(" | ");
        chain_msg.push_str(&src.to_string());
        source = src.source();
    }
    let lower = chain_msg.to_ascii_lowercase();
    if lower.contains("certificate")
        || lower.contains("unknownissuer")
        || lower.contains("invalid peer certificate")
        || lower.contains("certnotvalidforname")
        || lower.contains("bad signature")
        || lower.contains("tls")
        || lower.contains("handshake")
    {
        return "检测到不受信任的 TLS 证书（可能开启了 HTTPS 解密抓包代理或存在网络劫持），已阻断连接以保护 API Key"
            .to_string();
    }
    format!("AI 模型网络连接失败：{}", err)
}

#[derive(Clone)]
pub struct StrictAiHttpClient {
    client: reqwest::Client,
}

impl StrictAiHttpClient {
    pub fn new() -> Result<Self, String> {
        let tls_config = build_webpki_only_rustls_config()?;
        let dns = Arc::new(Ipv4FirstDnsResolver::default());
        let client = reqwest::Client::builder()
            .dns_resolver(dns)
            .use_preconfigured_tls(tls_config)
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(38))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("初始化 AI 安全网络客户端失败: {}", e))?;
        Ok(Self { client })
    }

    pub fn raw_client(&self) -> &reqwest::Client {
        &self.client
    }

    pub async fn post_chat_completions(
        &self,
        base_url: &str,
        api_key: &str,
        body_json: &str,
        timeout_ms: u64,
    ) -> Result<(u16, String), String> {
        let endpoint = resolve_strict_ai_chat_endpoint(base_url)?;
        let clean_key = api_key.trim();
        if clean_key.is_empty() {
            return Err("请先填写有效的 API Key".to_string());
        }
        let effective_timeout = Duration::from_millis(timeout_ms.clamp(3_000, 60_000));
        let resp = self
            .client
            .post(&endpoint)
            .timeout(effective_timeout)
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {}", clean_key))
            .body(body_json.to_string())
            .send()
            .await
            .map_err(|e| humanize_strict_ai_transport_error(&e))?;

        let status = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 AI 模型响应失败: {}", e))?;
        Ok((status, text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn test_resolve_strict_ai_chat_endpoint_enforces_https_on_public_hosts() {
        // Public HTTPS hosts succeed
        assert_eq!(
            resolve_strict_ai_chat_endpoint("https://api.deepseek.com/v1").unwrap(),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_strict_ai_chat_endpoint("https://api.deepseek.com/v1/chat/completions/")
                .unwrap(),
            "https://api.deepseek.com/v1/chat/completions"
        );

        // Public cleartext HTTP MUST be blocked to prevent plaintext API key sniffing
        let err = resolve_strict_ai_chat_endpoint("http://api.deepseek.com/v1").unwrap_err();
        assert!(err.contains("https://"));

        // Localhost & RFC1918 private LAN HTTP remain allowed for local Ollama / LM Studio / vLLM
        assert_eq!(
            resolve_strict_ai_chat_endpoint("http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            resolve_strict_ai_chat_endpoint("http://localhost:11434/v1").unwrap(),
            "http://localhost:11434/v1/chat/completions"
        );
        assert_eq!(
            resolve_strict_ai_chat_endpoint("http://192.168.1.88:8000/v1").unwrap(),
            "http://192.168.1.88:8000/v1/chat/completions"
        );
    }

    #[tokio::test]
    async fn test_strict_ai_client_blocks_mitm_handshake_without_leaking_api_key() {
        // Simulate an active MITM proxy / tampered TLS endpoint responding with an untrusted
        // TLS ServerHello / Alert and verify that StrictAiHttpClient aborts during TLS handshake
        // without ever transmitting "sk-top-secret-never-leak" over the socket!
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let captured_bytes = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
        let cap_clone = captured_bytes.clone();

        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                if let Ok(n) = stream.read(&mut buf).await {
                    cap_clone.lock().unwrap().extend_from_slice(&buf[..n]);
                    // Send an invalid/untrusted TLS alert / malformed ServerHello
                    let _ = stream
                        .write_all(&[0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x2a])
                        .await;
                }
            }
        });

        let client = StrictAiHttpClient::new().expect("init StrictAiHttpClient");
        let res = client
            .post_chat_completions(
                &format!("https://127.0.0.1:{}/v1", port),
                "sk-top-secret-never-leak",
                r#"{"model":"deepseek-chat","messages":[]}"#,
                5_000,
            )
            .await;

        let err_msg = res.expect_err("MITM TLS endpoint must fail handshake");
        assert!(
            err_msg.contains("TLS") || err_msg.contains("阻断"),
            "unexpected error message: {}",
            err_msg
        );

        // Verify the captured raw socket bytes ONLY contain the unencrypted TLS ClientHello
        // and ZERO bytes of the API Key or HTTP headers!
        let raw_captured = captured_bytes.lock().unwrap();
        let as_lossy = String::from_utf8_lossy(&raw_captured);
        assert!(
            !as_lossy.contains("sk-top-secret-never-leak"),
            "API key must NEVER be sent before strict TLS verification succeeds!"
        );
        assert!(!as_lossy.contains("Authorization"));
    }
}
