use axum::{
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, SocketAddr, UdpSocket},
    sync::Arc,
};
use tokio::{net::TcpListener, sync::oneshot};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanPushPayload {
    pub vod_sub_url: Option<String>,
    pub live_sub_url: Option<String>,
    pub quark_cookie: Option<String>,
    pub uc_cookie: Option<String>,
    pub baidu_cookie: Option<String>,
    pub ali_refresh_token: Option<String>,
    pub pan123_token: Option<String>,
    pub bili_cookie: Option<String>,
}

impl LanPushPayload {
    pub fn is_empty(&self) -> bool {
        let fields = [
            &self.vod_sub_url,
            &self.live_sub_url,
            &self.quark_cookie,
            &self.uc_cookie,
            &self.baidu_cookie,
            &self.ali_refresh_token,
            &self.pan123_token,
            &self.bili_cookie,
        ];
        fields
            .iter()
            .all(|v| v.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true))
    }
}

pub type LanPushCallback = Arc<dyn Fn(LanPushPayload) + Send + Sync>;

#[derive(Clone)]
struct LanPushState {
    callback: LanPushCallback,
    device_name: String,
}

pub struct LanConfigPushHandle {
    pub url: String,
    pub ip: String,
    pub port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl LanConfigPushHandle {
    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for LanConfigPushHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Detects the active LAN IPv4 address without sending any network packets.
pub fn detect_lan_ipv4() -> String {
    for probe in ["223.5.5.5:80", "8.8.8.8:80", "1.1.1.1:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(local_addr) = sock.local_addr() {
                    if let IpAddr::V4(v4) = local_addr.ip() {
                        if !v4.is_loopback() && !v4.is_unspecified() {
                            return v4.to_string();
                        }
                    }
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

fn cors_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
    h.insert(
        "access-control-allow-methods",
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    h.insert(
        "access-control-allow-headers",
        HeaderValue::from_static("Content-Type"),
    );
    h
}

async fn index_handler(State(state): State<LanPushState>) -> Html<String> {
    let safe_device = state
        .device_name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Html(LAN_PUSH_HTML_TEMPLATE.replace("{{DEVICE_NAME}}", &safe_device))
}

async fn push_handler(
    State(state): State<LanPushState>,
    Json(payload): Json<LanPushPayload>,
) -> Response {
    let mut headers = cors_headers();
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    if payload.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            r#"{"ok":false,"message":"请至少填写一项订阅地址或网盘凭证"}"#,
        )
            .into_response();
    }
    (state.callback)(payload);
    (
        StatusCode::OK,
        headers,
        r#"{"ok":true,"message":"已成功推送到电视，请查看电视屏幕"}"#,
    )
        .into_response()
}

pub async fn spawn_lan_config_push(
    device_name: impl Into<String>,
    callback: LanPushCallback,
) -> Result<LanConfigPushHandle, String> {
    let state = LanPushState {
        callback,
        device_name: device_name.into(),
    };
    let app = Router::new()
        .route("/", get(index_handler))
        .route("/api/push", post(push_handler))
        .with_state(state);

    let listener = TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], 0)))
        .await
        .map_err(|e| format!("Failed to bind LAN config push server: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let ip = detect_lan_ipv4();
    let url = format!("http://{}:{}", ip, port);

    let (tx, rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            })
            .await;
    });

    Ok(LanConfigPushHandle {
        url,
        ip,
        port,
        shutdown_tx: Some(tx),
    })
}

const LAN_PUSH_HTML_TEMPLATE: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>地道影视 · 扫码推送配置</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 20px 16px 40px;
    background: #0b0b0d; color: #f5efe2;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
  }
  .wrap { max-width: 520px; margin: 0 auto; }
  .brand {
    display: flex; align-items: center; gap: 10px; margin-bottom: 18px;
  }
  .badge {
    width: 34px; height: 34px; border-radius: 10px;
    background: linear-gradient(135deg, #e5c27b, #b68a3e);
    color: #14120c; font-weight: 800; display: grid; place-items: center;
  }
  h1 { margin: 0; font-size: 19px; color: #f3d79b; }
  .sub { font-size: 12px; color: #9a9387; margin-top: 2px; }
  .card {
    background: #141418; border: 1px solid rgba(212,175,105,0.22);
    border-radius: 14px; padding: 16px; margin-bottom: 14px;
  }
  .card h2 {
    margin: 0 0 12px; font-size: 14px; color: #e5c27b; letter-spacing: 0.3px;
  }
  label { display: block; font-size: 12px; color: #b7afa2; margin: 10px 0 6px; }
  input, textarea {
    width: 100%; background: #0c0c0f; color: #f5efe2;
    border: 1px solid rgba(212,175,105,0.24); border-radius: 10px;
    padding: 10px 12px; font-size: 14px; outline: none;
  }
  input:focus, textarea:focus { border-color: #e5c27b; }
  textarea { min-height: 68px; resize: vertical; font-family: monospace; font-size: 12px; }
  button {
    width: 100%; padding: 13px 16px; border: 0; border-radius: 12px;
    background: linear-gradient(135deg, #eccb86, #c69643);
    color: #15120a; font-weight: 700; font-size: 15px; cursor: pointer;
    margin-top: 6px;
  }
  button:disabled { opacity: 0.55; }
  .status {
    margin-top: 12px; font-size: 13px; text-align: center; min-height: 20px;
  }
  .ok { color: #7ee2a8; }
  .err { color: #ff8e8e; }
</style>
</head>
<body>
<div class="wrap">
  <div class="brand">
    <div class="badge">A</div>
    <div>
      <h1>地道影视 · 推送到 {{DEVICE_NAME}}</h1>
      <div class="sub">仅填需要更新的项，留空项不会覆盖电视已有配置</div>
    </div>
  </div>
  <div class="card">
    <h2>订阅源（点播 / 直播分开推送）</h2>
    <label for="vod">点播订阅源地址</label>
    <input id="vod" placeholder="https://..." autocomplete="off" />
    <label for="live">电视直播源地址</label>
    <input id="live" placeholder="https://..." autocomplete="off" />
  </div>
  <div class="card">
    <h2>网盘凭证（可选）</h2>
    <label for="quark">夸克网盘 Cookie</label>
    <textarea id="quark" placeholder="__pus=...; __puus=..."></textarea>
    <label for="uc">UC 网盘 Cookie</label>
    <textarea id="uc" placeholder="__pus=...; __puus=..."></textarea>
    <label for="baidu">百度网盘 Cookie</label>
    <textarea id="baidu" placeholder="BDUSS=...; STOKEN=..."></textarea>
    <label for="ali">阿里云盘 RefreshToken</label>
    <input id="ali" placeholder="refresh_token" autocomplete="off" />
    <label for="pan123">123 云盘 Token</label>
    <input id="pan123" placeholder="Bearer ..." autocomplete="off" />
  </div>
  <button id="sendBtn" onclick="pushCfg()">一键推送到电视</button>
  <div id="status" class="status"></div>
</div>
<script>
async function pushCfg() {
  const btn = document.getElementById('sendBtn');
  const st = document.getElementById('status');
  const val = (id) => {
    const v = document.getElementById(id).value.trim();
    return v ? v : null;
  };
  const payload = {
    vodSubUrl: val('vod'),
    liveSubUrl: val('live'),
    quarkCookie: val('quark'),
    ucCookie: val('uc'),
    baiduCookie: val('baidu'),
    aliRefreshToken: val('ali'),
    pan123Token: val('pan123'),
  };
  btn.disabled = true;
  st.className = 'status';
  st.textContent = '正在推送...';
  try {
    const res = await fetch('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    st.className = 'status ' + (data.ok ? 'ok' : 'err');
    st.textContent = data.message || (data.ok ? '推送成功' : '推送失败');
  } catch (e) {
    st.className = 'status err';
    st.textContent = '连接电视失败，请确认手机与电视在同一 Wi-Fi';
  } finally {
    btn.disabled = false;
  }
}
</script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[tokio::test]
    async fn test_lan_config_push_serves_html_and_delivers_payload() {
        let received = Arc::new(Mutex::new(Vec::<LanPushPayload>::new()));
        let rec_clone = received.clone();
        let mut handle = spawn_lan_config_push(
            "客厅电视",
            Arc::new(move |payload| {
                rec_clone.lock().unwrap().push(payload);
            }),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let local_base = format!("http://127.0.0.1:{}", handle.port);

        let html = client.get(&local_base).send().await.unwrap().text().await.unwrap();
        assert!(html.contains("地道影视"));
        assert!(html.contains("客厅电视"));

        // Empty payload returns 400
        let bad = client
            .post(format!("{}/api/push", local_base))
            .json(&LanPushPayload::default())
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        // Valid payload invokes callback cleanly
        let ok = client
            .post(format!("{}/api/push", local_base))
            .json(&LanPushPayload {
                vod_sub_url: Some("https://example.com/tv.json".to_string()),
                live_sub_url: Some("https://example.com/live.m3u".to_string()),
                quark_cookie: Some("__pus=a; __puus=b".to_string()),
                ..Default::default()
            })
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);

        let items = received.lock().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].vod_sub_url.as_deref(),
            Some("https://example.com/tv.json")
        );
        assert_eq!(items[0].quark_cookie.as_deref(), Some("__pus=a; __puus=b"));

        handle.shutdown();
    }
}
