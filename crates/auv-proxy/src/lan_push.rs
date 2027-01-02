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
    sync::{Arc, Mutex},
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

// ---------------------------------------------------------------------------
// Android TV LAN Phone-Scan AI Smart Search Server (`/`, `/api/ai-search/*`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanAiSearchCandidateView {
    pub title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanAiSearchStatus {
    #[serde(default)]
    pub seq: u64,
    #[serde(default = "default_idle_phase")]
    pub phase: String, // "idle" | "thinking" | "ready" | "error"
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub no_more_notice: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub selected_title: Option<String>,
    #[serde(default)]
    pub candidates: Vec<LanAiSearchCandidateView>,
}

fn default_idle_phase() -> String {
    "idle".to_string()
}

impl Default for LanAiSearchStatus {
    fn default() -> Self {
        Self {
            seq: 0,
            phase: "idle".to_string(),
            prompt: String::new(),
            summary: String::new(),
            has_more: false,
            no_more_notice: false,
            error: None,
            selected_title: None,
            candidates: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LanAiSearchEvent {
    PromptSubmitted { seq: u64, prompt: String },
    NextBatchRequested { seq: u64 },
    CandidateSelected { title: Option<String> },
}

pub type LanAiSearchCallback = Arc<dyn Fn(LanAiSearchEvent) + Send + Sync>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LanAiSearchPromptReq {
    #[serde(default)]
    prompt: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LanAiSearchSelectReq {
    #[serde(default)]
    title: Option<String>,
}

#[derive(Clone)]
struct LanAiSearchState {
    callback: LanAiSearchCallback,
    device_name: String,
    status: Arc<Mutex<LanAiSearchStatus>>,
}

pub struct LanAiSearchHandle {
    pub url: String,
    pub ip: String,
    pub port: u16,
    status: Arc<Mutex<LanAiSearchStatus>>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl LanAiSearchHandle {
    pub fn update_status(&self, mut next: LanAiSearchStatus) {
        if let Ok(mut guard) = self.status.lock() {
            if next.seq == 0 {
                next.seq = guard.seq;
            }
            if next.seq >= guard.seq {
                *guard = next;
            }
        }
    }

    pub fn get_status(&self) -> LanAiSearchStatus {
        self.status
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for LanAiSearchHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

async fn ai_search_index_handler(State(state): State<LanAiSearchState>) -> Html<String> {
    let safe_device = state
        .device_name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Html(LAN_AI_SEARCH_HTML_TEMPLATE.replace("{{DEVICE_NAME}}", &safe_device))
}

async fn ai_search_status_handler(State(state): State<LanAiSearchState>) -> Response {
    let mut headers = cors_headers();
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    headers.insert("cache-control", HeaderValue::from_static("no-store"));
    let snap = state
        .status
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
    (StatusCode::OK, headers, body).into_response()
}

async fn ai_search_submit_handler(
    State(state): State<LanAiSearchState>,
    Json(req): Json<LanAiSearchPromptReq>,
) -> Response {
    let mut headers = cors_headers();
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    let clean: String = req.prompt.trim().chars().take(600).collect();
    if clean.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            r#"{"ok":false,"message":"请输入你想找的剧情描述或类型"}"#,
        )
            .into_response();
    }

    let next_seq = {
        let mut guard = state.status.lock().unwrap();
        let seq = guard.seq.saturating_add(1);
        *guard = LanAiSearchStatus {
            seq,
            phase: "thinking".to_string(),
            prompt: clean.clone(),
            summary: String::new(),
            has_more: false,
            no_more_notice: false,
            error: None,
            selected_title: None,
            candidates: Vec::new(),
        };
        seq
    };

    (state.callback)(LanAiSearchEvent::PromptSubmitted {
        seq: next_seq,
        prompt: clean,
    });

    let body = format!(
        r#"{{"ok":true,"seq":{},"message":"已同步到电视，正在用 AI 匹配片源"}}"#,
        next_seq
    );
    (StatusCode::OK, headers, body).into_response()
}

async fn ai_search_next_batch_handler(State(state): State<LanAiSearchState>) -> Response {
    let mut headers = cors_headers();
    headers.insert("content-type", HeaderValue::from_static("application/json"));

    let (ok_to_fetch, next_seq) = {
        let mut guard = state.status.lock().unwrap();
        if guard.prompt.trim().is_empty() {
            return (
                StatusCode::BAD_REQUEST,
                headers,
                r#"{"ok":false,"message":"请先输入搜片描述"}"#,
            )
                .into_response();
        }
        if !guard.has_more {
            guard.no_more_notice = true;
            let seq = guard.seq;
            (false, seq)
        } else {
            let seq = guard.seq.saturating_add(1);
            guard.seq = seq;
            guard.phase = "thinking".to_string();
            guard.no_more_notice = false;
            (true, seq)
        }
    };

    if !ok_to_fetch {
        (state.callback)(LanAiSearchEvent::NextBatchRequested { seq: next_seq });
        return (
            StatusCode::OK,
            headers,
            r#"{"ok":true,"exhausted":true,"message":"没有更多了"}"#,
        )
            .into_response();
    }

    (state.callback)(LanAiSearchEvent::NextBatchRequested { seq: next_seq });
    let body = format!(
        r#"{{"ok":true,"seq":{},"exhausted":false,"message":"正在获取下一批推荐…"}}"#,
        next_seq
    );
    (StatusCode::OK, headers, body).into_response()
}

async fn ai_search_select_handler(
    State(state): State<LanAiSearchState>,
    Json(req): Json<LanAiSearchSelectReq>,
) -> Response {
    let mut headers = cors_headers();
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    let normalized = req
        .title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());

    if let Ok(mut guard) = state.status.lock() {
        guard.selected_title = normalized.clone();
    }
    (state.callback)(LanAiSearchEvent::CandidateSelected { title: normalized });

    (
        StatusCode::OK,
        headers,
        r#"{"ok":true,"message":"已在电视跳转搜索该片源"}"#,
    )
        .into_response()
}

pub async fn spawn_lan_ai_search_push(
    device_name: impl Into<String>,
    callback: LanAiSearchCallback,
) -> Result<LanAiSearchHandle, String> {
    let status = Arc::new(Mutex::new(LanAiSearchStatus::default()));
    let state = LanAiSearchState {
        callback,
        device_name: device_name.into(),
        status: status.clone(),
    };

    let app = Router::new()
        .route("/", get(ai_search_index_handler))
        .route("/api/ai-search", post(ai_search_submit_handler))
        .route("/api/ai-search/next-batch", post(ai_search_next_batch_handler))
        .route("/api/ai-search/status", get(ai_search_status_handler))
        .route("/api/ai-search/select", post(ai_search_select_handler))
        .with_state(state);

    let listener = TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], 0)))
        .await
        .map_err(|e| format!("Failed to bind LAN AI search server: {}", e))?;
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

    Ok(LanAiSearchHandle {
        url,
        ip,
        port,
        status,
        shutdown_tx: Some(tx),
    })
}

const LAN_AI_SEARCH_HTML_TEMPLATE: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>地道影视 · AI 智能搜片</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 20px 16px 44px;
    background: radial-gradient(circle at 50% 0%, #132232 0%, #090c12 58%);
    color: #eef4fb;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
    min-height: 100vh;
  }
  .wrap { max-width: 520px; margin: 0 auto; }
  .brand {
    display: flex; align-items: center; gap: 12px; margin-bottom: 18px;
  }
  .badge {
    width: 38px; height: 38px; border-radius: 12px;
    background: linear-gradient(135deg, #38bdf8, #0ea5e9);
    color: #06131f; font-weight: 800; font-size: 16px;
    display: grid; place-items: center;
    box-shadow: 0 8px 22px rgba(14,165,233,0.28);
  }
  h1 { margin: 0; font-size: 19px; color: #f8fbff; letter-spacing: 0.2px; }
  .sub { font-size: 12.5px; color: #8ea3ba; margin-top: 3px; }
  .card {
    background: rgba(17, 24, 36, 0.86);
    border: 1px solid rgba(56, 189, 248, 0.22);
    border-radius: 18px; padding: 16px; margin-bottom: 14px;
    backdrop-filter: blur(14px);
  }
  .prompt-wrap { position: relative; }
  textarea {
    width: 100%; min-height: 106px; resize: vertical;
    background: rgba(8, 12, 19, 0.9); color: #f1f7fe;
    border: 1px solid rgba(148, 163, 184, 0.24); border-radius: 13px;
    padding: 12px 13px; font-size: 15px; line-height: 1.5; outline: none;
    font-family: inherit;
  }
  textarea:focus { border-color: #38bdf8; box-shadow: 0 0 0 3px rgba(56,189,248,0.14); }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .chip {
    background: rgba(30, 41, 59, 0.72); color: #cbd9e8;
    border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 999px;
    padding: 7px 12px; font-size: 12.5px; cursor: pointer;
    text-align: left; line-height: 1.35;
  }
  .chip:active { background: rgba(56, 189, 248, 0.2); border-color: #38bdf8; }
  .submit-btn {
    width: 100%; padding: 13px 16px; border: 0; border-radius: 13px;
    background: linear-gradient(135deg, #fb7185 0%, #f97316 100%);
    color: #ffffff; font-weight: 700; font-size: 15px; cursor: pointer;
    margin-top: 14px;
    box-shadow: 0 8px 22px rgba(249, 115, 22, 0.28);
  }
  .submit-btn:disabled { opacity: 0.55; cursor: default; }
  .status-box {
    margin-top: 12px; font-size: 13px; text-align: center; min-height: 20px;
    color: #93c5fd;
  }
  .status-box.ok { color: #6ee7b7; }
  .status-box.err { color: #fda4af; }
  .view-hidden { display: none !important; }
  .sec-topbar {
    display: flex; align-items: center; justify-content: space-between;
    gap: 10px; margin-bottom: 12px;
  }
  .back-btn {
    background: rgba(30, 41, 59, 0.78); color: #e2e8f0;
    border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 999px;
    padding: 6px 13px; font-size: 13px; font-weight: 600; cursor: pointer;
    white-space: nowrap;
  }
  .query-title {
    flex: 1; min-width: 0; font-size: 14.5px; font-weight: 700; color: #f8fbff;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .reason-box {
    background: rgba(14, 165, 233, 0.09);
    border: 1px solid rgba(56, 189, 248, 0.24);
    border-radius: 14px; padding: 12px 14px; margin-bottom: 12px;
    font-size: 13.5px; line-height: 1.6; color: #e0f2fe;
    white-space: normal; word-break: break-word;
  }
  .next-btn {
    background: rgba(56, 189, 248, 0.16); color: #7dd3fc;
    border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 999px;
    padding: 6px 13px; font-size: 12.5px; font-weight: 600; cursor: pointer;
    white-space: nowrap;
  }
  .cand-list { display: flex; flex-direction: column; gap: 8px; }
  .cand-item {
    background: rgba(15, 23, 36, 0.9);
    border: 1px solid rgba(148, 163, 184, 0.2);
    border-radius: 12px; padding: 11px 13px; cursor: pointer;
    text-align: left; width: 100%; color: #eef4fb;
  }
  .cand-item.active {
    border-color: #38bdf8;
    background: rgba(14, 165, 233, 0.16);
  }
  .cand-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 600; font-size: 14px; }
  .cand-tag {
    font-size: 11px; color: #7dd3fc; background: rgba(56,189,248,0.14);
    padding: 2px 7px; border-radius: 999px; font-weight: 500; flex-shrink: 0;
  }
</style>
</head>
<body>
<div class="wrap">
  <div id="inputView">
    <div class="brand">
      <div class="badge">AI</div>
      <div>
        <h1>地道影视 · AI 搜片</h1>
        <div class="sub">{{DEVICE_NAME}}</div>
      </div>
    </div>

    <div class="card">
      <div class="prompt-wrap">
        <textarea id="promptInput" placeholder="输入想看的题材、系列或剧情…"></textarea>
      </div>
      <div class="chips">
        <button type="button" class="chip" onclick="fillExample('超级英雄电影')">超级英雄电影</button>
        <button type="button" class="chip" onclick="fillExample('时间循环悬疑剧')">时间循环悬疑剧</button>
        <button type="button" class="chip" onclick="fillExample('高分反转悬疑电影')">高分反转悬疑电影</button>
        <button type="button" class="chip" onclick="fillExample('治愈系日本动画电影')">治愈系日本动画电影</button>
      </div>
      <button id="sendBtn" type="button" class="submit-btn" onclick="submitPrompt()">AI 找片</button>
      <div id="inputErrBox" class="status-box err"></div>
    </div>
  </div>

  <div id="resultView" class="view-hidden">
    <div class="sec-topbar">
      <button type="button" class="back-btn" onclick="backToInput()">← 返回</button>
      <div id="queryTitle" class="query-title"></div>
      <button id="nextBatchBtn" type="button" class="next-btn" onclick="requestNextBatch()">换一批</button>
    </div>
    <div id="reasonBox" class="reason-box view-hidden"></div>
    <div id="statusBox" class="status-box"></div>
    <div id="resultCard" class="card view-hidden">
      <div id="candList" class="cand-list"></div>
    </div>
  </div>
</div>

<script>
let pollTimer = null;
let forceInputMode = false;

function fillExample(text) {
  const el = document.getElementById('promptInput');
  el.value = text;
  el.focus();
}

function backToInput() {
  forceInputMode = true;
  stopPolling();
  document.getElementById('resultView').className = 'view-hidden';
  document.getElementById('inputView').className = '';
}

function showResultView(promptText) {
  forceInputMode = false;
  document.getElementById('inputView').className = 'view-hidden';
  document.getElementById('resultView').className = '';
  if (promptText) {
    document.getElementById('queryTitle').textContent = promptText;
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function selectOnTv(title) {
  if (!title) return;
  try {
    await fetch('/api/ai-search/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    const st = document.getElementById('statusBox');
    st.className = 'status-box ok';
    st.textContent = '已在电视跳转搜索《' + title + '》';
    await refreshStatus();
  } catch (_) {}
}

async function requestNextBatch() {
  const st = document.getElementById('statusBox');
  const nextBtn = document.getElementById('nextBatchBtn');
  if (nextBtn) nextBtn.disabled = true;
  try {
    const res = await fetch('/api/ai-search/next-batch', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      st.className = 'status-box err';
      st.textContent = data.message || '请求失败';
      return;
    }
    if (data.exhausted) {
      st.className = 'status-box';
      st.textContent = '没有更多了';
      return;
    }
    st.className = 'status-box';
    st.textContent = '正在获取下一批推荐…';
    startPolling();
    await refreshStatus();
  } catch (_) {
    st.className = 'status-box err';
    st.textContent = '连接电视失败';
  } finally {
    if (nextBtn) nextBtn.disabled = false;
  }
}

function renderStatus(data) {
  if (!data || data.phase === 'idle' || forceInputMode) {
    return;
  }
  showResultView(data.prompt || '');
  const st = document.getElementById('statusBox');
  const card = document.getElementById('resultCard');
  const reasonBox = document.getElementById('reasonBox');
  const list = document.getElementById('candList');

  if (data.summary) {
    reasonBox.textContent = data.summary;
    reasonBox.className = 'reason-box';
  } else {
    reasonBox.className = 'reason-box view-hidden';
  }

  if (data.phase === 'thinking') {
    st.className = 'status-box';
    st.textContent = '正在找片…';
    return;
  }
  if (data.phase === 'error') {
    st.className = 'status-box err';
    st.textContent = data.error || '请求失败，请重试';
    stopPolling();
    return;
  }
  if (data.phase === 'ready') {
    st.className = 'status-box';
    st.textContent = data.noMoreNotice ? '没有更多了' : '';
    const cands = Array.isArray(data.candidates) ? data.candidates : [];
    if (cands.length === 0) {
      card.className = 'card view-hidden';
      stopPolling();
      return;
    }
    card.className = 'card';
    const selected = data.selectedTitle || '';
    let html = '';
    for (const c of cands) {
      const isAct = selected === c.title;
      const meta = [c.year, c.category].filter(Boolean).join(' · ');
      html += '<button type="button" class="cand-item ' + (isAct ? 'active' : '') + '" data-title="' + escapeHtml(c.title) + '">' +
        '<div class="cand-top"><span>' + escapeHtml(c.title) + '</span>' +
        (meta ? '<span class="cand-tag">' + escapeHtml(meta) + '</span>' : '') +
        '</div>' +
        '</button>';
    }
    list.innerHTML = html;
    list.querySelectorAll('.cand-item').forEach((btn) => {
      btn.addEventListener('click', () => selectOnTv(btn.getAttribute('data-title') || ''));
    });
    stopPolling();
  }
}

async function refreshStatus() {
  try {
    const res = await fetch('/api/ai-search/status', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    renderStatus(data);
  } catch (_) {}
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(refreshStatus, 1100);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function submitPrompt() {
  const input = document.getElementById('promptInput');
  const btn = document.getElementById('sendBtn');
  const inputErr = document.getElementById('inputErrBox');
  const st = document.getElementById('statusBox');
  const prompt = input.value.trim();
  if (!prompt) {
    inputErr.textContent = '请输入搜片描述';
    return;
  }
  inputErr.textContent = '';
  btn.disabled = true;
  try {
    const res = await fetch('/api/ai-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      inputErr.textContent = data.message || '发送失败，请重试';
      return;
    }
    document.getElementById('reasonBox').className = 'reason-box view-hidden';
    document.getElementById('resultCard').className = 'card view-hidden';
    showResultView(prompt);
    st.className = 'status-box';
    st.textContent = '正在找片…';
    startPolling();
    await refreshStatus();
  } catch (e) {
    inputErr.textContent = '连接电视失败，请确认手机与电视处于同一 Wi-Fi';
  } finally {
    btn.disabled = false;
  }
}

refreshStatus();
</script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;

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

    #[tokio::test]
    async fn test_lan_ai_search_serves_html_syncs_prompt_and_status() {
        let events = Arc::new(Mutex::new(Vec::<LanAiSearchEvent>::new()));
        let events_c = events.clone();
        let mut handle = spawn_lan_ai_search_push(
            "客厅索尼电视",
            Arc::new(move |ev| {
                events_c.lock().unwrap().push(ev);
            }),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", handle.port);

        let html = client.get(&base).send().await.unwrap().text().await.unwrap();
        assert!(html.contains("地道影视 · AI 搜片"));
        assert!(html.contains("客厅索尼电视"));

        // Blank prompt returns 400
        let bad = client
            .post(format!("{}/api/ai-search", base))
            .json(&serde_json::json!({ "prompt": "   " }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        // Valid prompt triggers PromptSubmitted and enters thinking state
        let ok = client
            .post(format!("{}/api/ai-search", base))
            .json(&serde_json::json!({ "prompt": "公交车爆炸时间循环的国产剧" }))
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);

        let st1: LanAiSearchStatus = client
            .get(format!("{}/api/ai-search/status", base))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(st1.seq, 1);
        assert_eq!(st1.phase, "thinking");
        assert_eq!(st1.prompt, "公交车爆炸时间循环的国产剧");

        // TV finishes AI inference and updates status
        handle.update_status(LanAiSearchStatus {
            seq: 1,
            phase: "ready".to_string(),
            prompt: "公交车爆炸时间循环的国产剧".to_string(),
            summary: "匹配到时间循环悬疑剧".to_string(),
            has_more: false,
            no_more_notice: false,
            error: None,
            selected_title: None,
            candidates: vec![LanAiSearchCandidateView {
                title: "开端".to_string(),
                year: "2022".to_string(),
                category: "剧集".to_string(),
                reason: "公交车爆炸无限循环".to_string(),
            }],
        });

        let st2: LanAiSearchStatus = client
            .get(format!("{}/api/ai-search/status", base))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(st2.phase, "ready");
        assert_eq!(st2.candidates.len(), 1);
        assert_eq!(st2.candidates[0].title, "开端");

        // Selecting a candidate from phone triggers CandidateSelected event
        let sel = client
            .post(format!("{}/api/ai-search/select", base))
            .json(&serde_json::json!({ "title": "开端" }))
            .send()
            .await
            .unwrap();
        assert_eq!(sel.status(), StatusCode::OK);

        let recorded = events.lock().unwrap();
        assert_eq!(
            recorded.as_slice(),
            &[
                LanAiSearchEvent::PromptSubmitted {
                    seq: 1,
                    prompt: "公交车爆炸时间循环的国产剧".to_string()
                },
                LanAiSearchEvent::CandidateSelected {
                    title: Some("开端".to_string())
                }
            ]
        );

        handle.shutdown();
    }
}
