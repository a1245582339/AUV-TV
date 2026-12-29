use super::{
    cleanup, compact_cookie_for_url, dedupe_external_subtitles, extras_dir_re, extract_uc_pwd_id,
    format_episode_label, format_subtitle_display_name, infer_subtitle_format, infer_subtitle_lang,
    is_cloud_share_dead, is_cloud_share_token_expired, is_quota_error, is_upstream_auth_failure,
    match_subtitles_for_video, sort_share_files, subtitle_ext_re, url_dec, url_enc, video_ext_re,
    NetdiskRuntime, ShareListOutcome, ShareSubtitleEntry, TrackedTempFile, BROWSER_HTML_UA,
    CLOUD_TEMP_DIR_NAME, UC_CLOUD_UA, UC_DRIVE_ORIGIN, UC_DRIVE_REFERER, UC_PC_API_BASE, UC_PC_UA,
};
use crate::error::{AuvError, AuvResult};
use crate::http::{merge_cookies, strip_cookie_key, HttpRequest};
use crate::model::{CloudFileItem, CloudProvider, ExternalSubtitle, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use url::Url;

#[derive(Debug, Clone, Deserialize)]
struct UcEntry {
    fid: String,
    file_name: String,
    #[serde(default)]
    dir: Option<bool>,
    #[serde(default)]
    file: Option<bool>,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    updated_at: Option<i64>,
    #[serde(default)]
    share_fid_token: Option<String>,
    #[serde(default)]
    pdir_fid: Option<String>,
}

impl UcEntry {
    fn is_dir(&self) -> bool {
        self.dir.unwrap_or_else(|| !self.file.unwrap_or(true))
    }
}

pub async fn ensure_fresh_session_cookie(
    rt: &NetdiskRuntime,
    raw_cookie: &str,
    force_flush: bool,
) -> String {
    let orig = raw_cookie.trim();
    if orig.is_empty() {
        return String::new();
    }
    if !force_flush && orig.contains("__puus=") && rt.is_recently_flushed(CloudProvider::Uc) {
        return orig.to_string();
    }
    let has_master = orig.contains("__pus=") || orig.contains("_UP_A4A_11_=");
    let mut cookie = if has_master {
        strip_cookie_key(orig, "__puus")
    } else {
        orig.to_string()
    };

    for ep in [
        "/1/clouddrive/auth/pc/flush?pr=UCBrowser&fr=pc",
        "/1/clouddrive/config?pr=UCBrowser&fr=pc",
        "/1/clouddrive/member?pr=UCBrowser&fr=pc&fetch_subscribe=true&_ch=home",
    ] {
        if cookie.contains("__puus=") && !ep.contains("flush") {
            break;
        }
        let target = format!("{}{}", UC_PC_API_BASE, ep);
        for ua in [UC_PC_UA, BROWSER_HTML_UA] {
            let mut req = HttpRequest::get(target.clone());
            req.ua = Some(ua.to_string());
            req.origin = Some(UC_DRIVE_ORIGIN.to_string());
            req.referer = Some(UC_DRIVE_REFERER.to_string());
            req.cookie = Some(cookie.clone());
            req.capture_cookies = true;
            if let Ok(res) = rt.transport.send(req).await {
                cookie = rt.sync_rotated_cookie(CloudProvider::Uc, &cookie, &res.set_cookies);
                if res.status != 401 {
                    break;
                }
            }
        }
    }

    if !cookie.contains("__puus=") && !force_flush && orig.contains("__puus=") {
        cookie = merge_cookies(orig, &cookie);
    }
    if cookie.contains("__puus=") {
        rt.mark_flushed(CloudProvider::Uc);
    }
    cookie
}

pub async fn request_stoken_detailed(
    rt: &NetdiskRuntime,
    pwd_id: &str,
    passcode: &str,
    cookie: Option<&str>,
) -> (String, Option<i64>, Option<String>) {
    let url = format!(
        "{}/1/clouddrive/share/sharepage/token?pr=UCBrowser&fr=pc",
        UC_PC_API_BASE
    );
    let body = json!({ "pwd_id": pwd_id, "passcode": passcode }).to_string();

    let try_once = |ck: Option<String>| {
        let url = url.clone();
        let body = body.clone();
        async move {
            let mut req = HttpRequest::post_json(url, body);
            req.ua = Some(UC_PC_UA.to_string());
            req.origin = Some(UC_DRIVE_ORIGIN.to_string());
            req.referer = Some(UC_DRIVE_REFERER.to_string());
            req.cookie = ck.clone();
            req.capture_cookies = ck.is_some();
            let Ok(res) = rt.transport.send(req).await else {
                return (String::new(), None, None);
            };
            if let Some(ref c) = ck {
                rt.sync_rotated_cookie(CloudProvider::Uc, c, &res.set_cookies);
            }
            let val: Value = res.json().unwrap_or(Value::Null);
            (
                val.pointer("/data/stoken")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                val.get("code").and_then(|v| v.as_i64()),
                val.get("message").and_then(|v| v.as_str()).map(|s| s.to_string()),
            )
        }
    };

    let primary = try_once(cookie.map(|s| s.to_string())).await;
    if !primary.0.is_empty() || cookie.is_none() {
        return primary;
    }
    let fallback = try_once(None).await;
    if !fallback.0.is_empty() { fallback } else { primary }
}

async fn fetch_share_dir(
    rt: &NetdiskRuntime,
    pwd_id: &str,
    stoken: &str,
    pdir_fid: &str,
    cookie: Option<&str>,
) -> Vec<UcEntry> {
    let mut combined = Vec::new();
    for page in 1..=3u32 {
        let Ok(mut u) = Url::parse(&format!(
            "{}/1/clouddrive/share/sharepage/detail",
            UC_PC_API_BASE
        )) else {
            break;
        };
        u.query_pairs_mut()
            .append_pair("pr", "UCBrowser")
            .append_pair("fr", "pc")
            .append_pair("pwd_id", pwd_id)
            .append_pair("stoken", stoken)
            .append_pair("pdir_fid", pdir_fid)
            .append_pair("_page", &page.to_string())
            .append_pair("_size", "100")
            .append_pair("_sort", "file_type:asc,file_name:asc");
        let mut req = HttpRequest::get(u.to_string());
        req.ua = Some(UC_PC_UA.to_string());
        req.origin = Some(UC_DRIVE_ORIGIN.to_string());
        req.referer = Some(UC_DRIVE_REFERER.to_string());
        req.cookie = cookie.map(|s| s.to_string());
        let Ok(res) = rt.transport.send(req).await else {
            break;
        };
        let val: Value = res.json().unwrap_or(Value::Null);
        let list: Vec<UcEntry> = val
            .pointer("/data/list")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let count = list.len();
        for mut item in list {
            if pdir_fid == "0" || item.pdir_fid.as_deref().unwrap_or("").is_empty() {
                item.pdir_fid = Some(pdir_fid.to_string());
            }
            combined.push(item);
        }
        if count < 100 {
            break;
        }
    }
    combined
}

pub async fn list_share_episodes_outcome(
    rt: &NetdiskRuntime,
    share_url: &str,
) -> AuvResult<ShareListOutcome> {
    let Some((pwd_id, passcode)) = extract_uc_pwd_id(share_url) else {
        return Ok(ShareListOutcome::default());
    };
    rt.remember_passcode(CloudProvider::Uc, &pwd_id, &passcode);
    let raw_ck = rt.credentials().uc_cookie;
    let cookie = if raw_ck.trim().is_empty() {
        None
    } else {
        Some(raw_ck.trim().to_string())
    };
    let authed = cookie.is_some();

    let (stoken, code, msg) =
        request_stoken_detailed(rt, &pwd_id, &passcode, cookie.as_deref()).await;
    if stoken.is_empty() {
        if is_cloud_share_dead(code, None, msg.as_deref()) {
            return Ok(ShareListOutcome {
                episodes: Vec::new(),
                share_dead: true,
                auth_required: false,
            });
        }
        return Ok(ShareListOutcome {
            episodes: Vec::new(),
            share_dead: false,
            auth_required: !authed || is_upstream_auth_failure(200, code, None, msg.as_deref()),
        });
    }

    let mut collected: HashMap<String, (UcEntry, String)> = HashMap::new();
    let mut subtitles_collected: HashMap<String, ShareSubtitleEntry> = HashMap::new();
    let mut current: Vec<(String, String)> = vec![("0".to_string(), String::new())];
    let mut visited = 0usize;
    for _ in 0..4 {
        if current.is_empty() || visited >= 14 {
            break;
        }
        let batch: Vec<(String, String)> = current.drain(..).take(14 - visited).collect();
        visited += batch.len();
        let mut next = Vec::new();
        for (dir_fid, label) in batch {
            let mut list = fetch_share_dir(rt, &pwd_id, &stoken, &dir_fid, cookie.as_deref()).await;
            if list.is_empty() && cookie.is_some() {
                list = fetch_share_dir(rt, &pwd_id, &stoken, &dir_fid, None).await;
            }
            for e in list {
                if e.is_dir() {
                    if !extras_dir_re().is_match(e.file_name.trim()) {
                        next.push((e.fid.clone(), e.file_name.trim().to_string()));
                    }
                } else if video_ext_re().is_match(&e.file_name) {
                    collected.insert(e.fid.clone(), (e, label.clone()));
                } else if subtitle_ext_re().is_match(&e.file_name) {
                    subtitles_collected.insert(
                        e.fid.clone(),
                        ShareSubtitleEntry {
                            file_id: e.fid.clone(),
                            file_name: e.file_name.clone(),
                            fid_token: e.share_fid_token.clone(),
                            pdir_fid: e.pdir_fid.clone().or_else(|| Some(dir_fid.clone())),
                            folder_label: label.clone(),
                            extra_s3: None,
                            extra_etag: None,
                            size: e.size.unwrap_or(0),
                        },
                    );
                }
            }
        }
        current = next;
    }

    let mut fid_tokens = HashMap::new();
    for (e, _) in collected.values() {
        if let Some(ref tk) = e.share_fid_token {
            fid_tokens.insert(e.fid.clone(), tk.clone());
        }
    }
    for sub in subtitles_collected.values() {
        if let Some(ref tk) = sub.fid_token {
            fid_tokens.insert(sub.file_id.clone(), tk.clone());
        }
    }
    rt.set_fresh_share_session(CloudProvider::Uc, &pwd_id, &stoken, Some(&fid_tokens));

    let mut list: Vec<(UcEntry, String)> = collected.into_values().collect();
    sort_share_files(&mut list, |(e, _)| &e.file_name);
    let total = list.len();
    rt.set_share_subtitles(
        CloudProvider::Uc,
        &pwd_id,
        total,
        subtitles_collected.into_values().collect(),
    );
    let episodes: Vec<VodEpisode> = list
        .into_iter()
        .enumerate()
        .map(|(idx, (f, folder_label))| {
            let (name, sub_label) = format_episode_label(
                &f.file_name,
                &folder_label,
                f.size.unwrap_or(0),
                total,
                idx,
            );
            let url = format!(
                "nd:uc:file:{}:{}:{}:{}:{}:{}",
                pwd_id,
                url_enc(&stoken),
                f.fid,
                url_enc(f.share_fid_token.as_deref().unwrap_or("")),
                url_enc(f.pdir_fid.as_deref().unwrap_or("0")),
                url_enc(&f.file_name),
            );
            VodEpisode {
                name,
                sub_label,
                url,
                is_4k: f.file_name.to_lowercase().contains("4k")
                    || f.size.unwrap_or(0) > 2_200_000_000,
                is_mkv: f.file_name.to_ascii_lowercase().ends_with(".mkv"),
                is_magnet: false,
                netdisk_type: Some(CloudProvider::Uc),
                requires_auth: !authed,
                headers: HashMap::new(),
            }
        })
        .collect();

    Ok(ShareListOutcome {
        auth_required: episodes.is_empty() && !authed,
        episodes,
        share_dead: false,
    })
}

pub async fn list_share_episodes(rt: &NetdiskRuntime, share_url: &str) -> AuvResult<Vec<VodEpisode>> {
    Ok(list_share_episodes_outcome(rt, share_url).await?.episodes)
}

async fn refresh_share_file_token(
    rt: &NetdiskRuntime,
    pwd_id: &str,
    stoken: &str,
    target_fid: &str,
    share_pdir_fid: &str,
    file_name: &str,
    cookie: Option<&str>,
) -> Option<(String, String, String)> {
    let mut discovered = HashMap::new();
    let mut visited = HashSet::new();
    let initial = if share_pdir_fid.is_empty() { "0" } else { share_pdir_fid };
    visited.insert(initial.to_string());
    let mut by_name = None;

    let mut entries = fetch_share_dir(rt, pwd_id, stoken, initial, cookie).await;
    if entries.is_empty() && cookie.is_some() {
        entries = fetch_share_dir(rt, pwd_id, stoken, initial, None).await;
    }
    for e in entries {
        if e.is_dir() {
            continue;
        }
        if let Some(ref tk) = e.share_fid_token {
            discovered.insert(e.fid.clone(), tk.clone());
        }
        if e.fid == target_fid {
            rt.set_fresh_share_session(CloudProvider::Uc, pwd_id, stoken, Some(&discovered));
            return Some((
                e.fid,
                e.share_fid_token.unwrap_or_default(),
                e.pdir_fid.unwrap_or_else(|| initial.to_string()),
            ));
        }
        if by_name.is_none() && e.file_name == file_name {
            by_name = Some((
                e.fid,
                e.share_fid_token.unwrap_or_default(),
                e.pdir_fid.unwrap_or_else(|| initial.to_string()),
            ));
        }
    }
    rt.set_fresh_share_session(CloudProvider::Uc, pwd_id, stoken, Some(&discovered));
    by_name
}

async fn list_user_dir(rt: &NetdiskRuntime, pdir: &str, cookie: &str) -> AuvResult<Vec<UcEntry>> {
    let url = format!(
        "{}/1/clouddrive/file/sort?pr=UCBrowser&fr=pc&pdir_fid={}&_page=1&_size=100&_sort=file_type:asc,updated_at:desc",
        UC_PC_API_BASE,
        url_enc(pdir)
    );
    for ua in [UC_PC_UA, BROWSER_HTML_UA] {
        let mut req = HttpRequest::get(url.clone());
        req.ua = Some(ua.to_string());
        req.origin = Some(UC_DRIVE_ORIGIN.to_string());
        req.referer = Some(UC_DRIVE_REFERER.to_string());
        req.cookie = Some(cookie.to_string());
        req.capture_cookies = true;
        let res = rt.transport.send(req).await?;
        rt.sync_rotated_cookie(CloudProvider::Uc, cookie, &res.set_cookies);
        let val: Value = res.json().unwrap_or(Value::Null);
        let auth_fail = is_upstream_auth_failure(
            res.status,
            val.get("code").and_then(|v| v.as_i64()),
            val.get("status").and_then(|v| v.as_i64()),
            val.get("message").and_then(|v| v.as_str()),
        );
        if auth_fail && ua == UC_PC_UA {
            continue;
        }
        if auth_fail {
            return Err(AuvError::auth_required(
                CloudProvider::Uc,
                "UC 网盘登录已失效，请重新扫码登录",
            ));
        }
        let list: Vec<UcEntry> = val
            .pointer("/data/list")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        return Ok(list);
    }
    Ok(Vec::new())
}

pub async fn list_owned_cloud_dir(
    rt: &NetdiskRuntime,
    dir_fid: &str,
) -> AuvResult<Vec<CloudFileItem>> {
    let raw = rt.credentials().uc_cookie;
    if raw.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Uc, "请先登录 UC 网盘"));
    }
    let cookie = ensure_fresh_session_cookie(rt, &raw, false).await;
    let pdir = if dir_fid.trim().is_empty() { "0" } else { dir_fid };
    let list = list_user_dir(rt, pdir, &cookie).await?;
    Ok(list
        .into_iter()
        .map(|e| {
            let is_dir = e.is_dir();
            let play_url = if !is_dir && video_ext_re().is_match(&e.file_name) {
                Some(format!("nd:uc:direct:{}:{}", e.fid, url_enc(&e.file_name)))
            } else {
                None
            };
            CloudFileItem {
                fid: e.fid,
                file_name: e.file_name,
                is_dir,
                size_bytes: e.size.unwrap_or(0),
                updated_at_ms: e.updated_at.unwrap_or(0),
                extra_id: None,
                play_url,
            }
        })
        .collect())
}

#[derive(Debug, Clone)]
pub(crate) struct UcDirItem {
    pub fid: String,
    pub file_name: String,
}

pub(crate) async fn list_dir_all_pages(
    rt: &NetdiskRuntime,
    pdir: &str,
    cookie: &str,
) -> AuvResult<Vec<UcDirItem>> {
    let mut out = Vec::new();
    for page in 1..=5u32 {
        let mut u = Url::parse(&format!("{}/1/clouddrive/file/sort", UC_PC_API_BASE))
            .map_err(|e| AuvError::Parse(e.to_string()))?;
        u.query_pairs_mut()
            .append_pair("pr", "UCBrowser")
            .append_pair("fr", "pc")
            .append_pair("pdir_fid", pdir)
            .append_pair("_page", &page.to_string())
            .append_pair("_size", "100")
            .append_pair("_sort", "file_type:asc,updated_at:desc");
        let mut req = HttpRequest::get(u.to_string());
        req.ua = Some(UC_PC_UA.to_string());
        req.origin = Some(UC_DRIVE_ORIGIN.to_string());
        req.referer = Some(UC_DRIVE_REFERER.to_string());
        req.cookie = Some(cookie.to_string());
        let res = rt.transport.send(req).await?;
        let val: Value = res.json().unwrap_or(Value::Null);
        if is_upstream_auth_failure(
            res.status,
            val.get("code").and_then(|v| v.as_i64()),
            val.get("status").and_then(|v| v.as_i64()),
            val.get("message").and_then(|v| v.as_str()),
        ) {
            return Err(AuvError::auth_required(
                CloudProvider::Uc,
                "UC 网盘登录已失效，请重新扫码登录",
            ));
        }
        let list: Vec<UcEntry> = val
            .pointer("/data/list")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let count = list.len();
        for e in list {
            out.push(UcDirItem {
                fid: e.fid,
                file_name: e.file_name,
            });
        }
        if count < 100 {
            break;
        }
    }
    Ok(out)
}

pub(crate) async fn find_existing_temp_dir(
    rt: &NetdiskRuntime,
    cookie: &str,
) -> AuvResult<Option<String>> {
    let root = list_user_dir(rt, "0", cookie).await?;
    Ok(root
        .into_iter()
        .find(|e| e.is_dir() && e.file_name == CLOUD_TEMP_DIR_NAME)
        .map(|e| e.fid))
}

pub(crate) async fn delete_temp_fids(rt: &NetdiskRuntime, fids: &[String], cookie: &str) {
    if fids.is_empty() {
        return;
    }
    for fid in fids {
        rt.mark_temp_deleted(CloudProvider::Uc, fid);
    }
    let mut req = HttpRequest::post_json(
        format!("{}/1/clouddrive/file/delete?pr=UCBrowser&fr=pc", UC_PC_API_BASE),
        json!({ "action_type": 2, "filelist": fids, "exclude_fids": [] }).to_string(),
    );
    req.ua = Some(UC_PC_UA.to_string());
    req.origin = Some(UC_DRIVE_ORIGIN.to_string());
    req.referer = Some(UC_DRIVE_REFERER.to_string());
    req.cookie = Some(cookie.to_string());
    let Ok(res) = rt.transport.send(req).await else {
        return;
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    if let Some(task_id) = val
        .pointer("/data/task_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        for (retry, ms) in [80u64, 140, 220, 320, 420].iter().enumerate() {
            tokio::time::sleep(Duration::from_millis(*ms)).await;
            let t_url = format!(
                "{}/1/clouddrive/task?pr=UCBrowser&fr=pc&task_id={}&retry_index={}",
                UC_PC_API_BASE, task_id, retry
            );
            let mut tr = HttpRequest::get(t_url);
            tr.ua = Some(UC_PC_UA.to_string());
            tr.origin = Some(UC_DRIVE_ORIGIN.to_string());
            tr.referer = Some(UC_DRIVE_REFERER.to_string());
            tr.cookie = Some(cookie.to_string());
            let Ok(tres) = rt.transport.send(tr).await else {
                break;
            };
            let tv: Value = tres.json().unwrap_or(Value::Null);
            if tv.get("code").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
                break;
            }
            if matches!(
                tv.pointer("/data/status").and_then(|v| v.as_i64()),
                Some(2) | Some(3)
            ) {
                break;
            }
        }
    }
}

async fn ensure_temp_dir(rt: &NetdiskRuntime, cookie: &str) -> AuvResult<String> {
    let prefix: String = cookie.chars().take(48).collect();
    let cache_key = format!("uc:{}", prefix);
    if let Ok(g) = rt.temp_dir_cache.lock() {
        if let Some(hit) = g.get(&cache_key) {
            return Ok(hit.clone());
        }
    }
    let root = list_user_dir(rt, "0", cookie).await?;
    if let Some(existing) = root
        .iter()
        .find(|e| e.is_dir() && e.file_name == CLOUD_TEMP_DIR_NAME)
    {
        if let Ok(mut g) = rt.temp_dir_cache.lock() {
            g.insert(cache_key, existing.fid.clone());
        }
        return Ok(existing.fid.clone());
    }
    let mut req = HttpRequest::post_json(
        format!("{}/1/clouddrive/file?pr=UCBrowser&fr=pc", UC_PC_API_BASE),
        json!({
            "pdir_fid": "0",
            "file_name": CLOUD_TEMP_DIR_NAME,
            "dir_path": "",
            "dir_init_lock": false,
        })
        .to_string(),
    );
    req.ua = Some(UC_PC_UA.to_string());
    req.origin = Some(UC_DRIVE_ORIGIN.to_string());
    req.referer = Some(UC_DRIVE_REFERER.to_string());
    req.cookie = Some(cookie.to_string());
    if let Ok(res) = rt.transport.send(req).await {
        let val: Value = res.json().unwrap_or(Value::Null);
        if let Some(fid) = val.pointer("/data/fid").and_then(|v| v.as_str()) {
            if let Ok(mut g) = rt.temp_dir_cache.lock() {
                g.insert(cache_key, fid.to_string());
            }
            return Ok(fid.to_string());
        }
    }
    Ok("0".to_string())
}

async fn request_download_stream(
    rt: &NetdiskRuntime,
    body: Value,
    active_cookie: Option<&str>,
    file_name: &str,
) -> (Option<ResolvedStream>, bool, Option<i64>, Option<String>) {
    let is_owned_file = body.get("pwd_id").is_none();
    // For owned files, prefer `sys=win32&ve=1.6.1` with native `uc-cloud-drive/1.6.1` UA
    // (`Channel/ucpan_other_ch`, matching CloudDownloader), then fall back to `entry=ft` + `UC_PC_UA`.
    let attempts: Vec<(String, &str)> = if is_owned_file {
        vec![
            (
                format!(
                    "{}/1/clouddrive/file/download?pr=UCBrowser&fr=pc&sys=win32&ve=1.6.1",
                    UC_PC_API_BASE
                ),
                UC_CLOUD_UA,
            ),
            (
                format!(
                    "{}/1/clouddrive/file/download?entry=ft&pr=UCBrowser&fr=pc",
                    UC_PC_API_BASE
                ),
                UC_PC_UA,
            ),
        ]
    } else {
        vec![(
            format!(
                "{}/1/clouddrive/file/download?entry=ft&pr=UCBrowser&fr=pc",
                UC_PC_API_BASE
            ),
            UC_PC_UA,
        )]
    };

    let mut last_code = None;
    let mut last_msg = None;
    let mut working_cookie = active_cookie.map(|s| s.to_string());

    for (endpoint, ua) in attempts {
        let mut req = HttpRequest::post_json(endpoint, body.to_string());
        req.ua = Some(ua.to_string());
        req.origin = Some(UC_DRIVE_ORIGIN.to_string());
        req.referer = Some(UC_DRIVE_REFERER.to_string());
        req.cookie = working_cookie.clone();
        req.capture_cookies = true;
        let Ok(res) = rt.transport.send(req).await else {
            continue;
        };
        let merged_ck = merge_cookies(working_cookie.as_deref().unwrap_or(""), &res.set_cookies);
        if active_cookie.is_some() && !res.set_cookies.is_empty() {
            let rotated = rt.sync_rotated_cookie(
                CloudProvider::Uc,
                working_cookie.as_deref().unwrap_or(""),
                &res.set_cookies,
            );
            working_cookie = Some(rotated);
        }
        let val: Value = res.json().unwrap_or(Value::Null);
        let code = val.get("code").and_then(|v| v.as_i64());
        let status_f = val.get("status").and_then(|v| v.as_i64());
        let msg = val
            .get("message")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if is_upstream_auth_failure(res.status, code, status_f, msg.as_deref()) {
            return (None, true, code, msg);
        }
        last_code = code;
        last_msg = msg;
        let Some(dl) = val.pointer("/data/0/download_url").and_then(|v| v.as_str()) else {
            continue;
        };
        if dl.is_empty() {
            continue;
        }
        let ck = compact_cookie_for_url(&merged_ck);
        let proxied = rt.proxied_media_url(
            dl,
            &ProxyUrlOptions {
                ua: Some(ua.to_string()),
                referer: Some(UC_DRIVE_REFERER.to_string()),
                cookie: Some(ck.clone()),
                is_media_stream: true,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        let mut headers = HashMap::new();
        headers.insert("User-Agent".to_string(), ua.to_string());
        headers.insert("Referer".to_string(), UC_DRIVE_REFERER.to_string());
        headers.insert("Cookie".to_string(), ck);
        return (
            Some(ResolvedStream {
                stream_url: proxied,
                raw_url: dl.to_string(),
                upstream_host: "优汐云盘".to_string(),
                format: if file_name.to_ascii_lowercase().ends_with(".mkv") {
                    "mkv".to_string()
                } else {
                    "mp4".to_string()
                },
                resolution_label: Some("原画".to_string()),
                headers,
                subtitles: Vec::new(),
            }),
            false,
            code,
            last_msg,
        );
    }
    (None, false, last_code, last_msg)
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
    prefer_raw_hint: bool,
) -> AuvResult<ResolvedStream> {
    let raw_cookie = rt.credentials().uc_cookie;
    if raw_cookie.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Uc, "请先登录 UC 网盘"));
    }
    let mut cookie = ensure_fresh_session_cookie(rt, &raw_cookie, false).await;
    let prefer_raw = if proto_url.starts_with("nd:uc:hls:") {
        false
    } else if proto_url.starts_with("nd:uc:raw:") {
        true
    } else {
        prefer_raw_hint
    };

    if proto_url.starts_with("nd:uc:share:") {
        let share_url = url_dec(&proto_url["nd:uc:share:".len()..]);
        let outcome = list_share_episodes_outcome(rt, &share_url).await?;
        if outcome.share_dead {
            return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
        }
        if let Some(first) = outcome.episodes.first() {
            let resolved = Box::pin(resolve_play_playback(rt, &first.url, prefer_raw)).await?;
            rt.alias_tracked_temp_episode(&first.url, proto_url);
            return Ok(resolved);
        }
        if outcome.auth_required {
            return Err(AuvError::auth_required(
                CloudProvider::Uc,
                "UC 网盘登录已失效，请重新扫码登录",
            ));
        }
        return Err(AuvError::ShareDead("该分享链接未找到可播视频，请切换其他线路".into()));
    }

    if proto_url.starts_with("nd:uc:direct:") {
        let parts: Vec<&str> = proto_url["nd:uc:direct:".len()..].split(':').collect();
        let fid = parts.first().copied().unwrap_or("");
        let file_name = parts.get(1).map(|s| url_dec(s)).unwrap_or_else(|| "video.mp4".into());
        let (stream, auth_fail, _, _) =
            request_download_stream(rt, json!({ "fids": [fid] }), Some(&cookie), &file_name).await;
        if let Some(s) = stream {
            return Ok(s);
        }
        if auth_fail {
            return Err(AuvError::auth_required(CloudProvider::Uc, "UC 网盘登录已失效，请重新扫码登录"));
        }
        return Err(AuvError::Other("无法获取 UC 网盘原画直链，请重试或切换线路".into()));
    }

    let raw_body = proto_url
        .strip_prefix("nd:uc:raw:")
        .or_else(|| proto_url.strip_prefix("nd:uc:hls:"))
        .or_else(|| proto_url.strip_prefix("nd:uc:file:"))
        .unwrap_or(proto_url);
    let tokens: Vec<&str> = raw_body.split(':').collect();
    let pwd_id = tokens.first().copied().unwrap_or("").to_string();
    let mut stoken = url_dec(tokens.get(1).copied().unwrap_or(""));
    let mut fid = tokens.get(2).copied().unwrap_or("").to_string();
    let mut fid_token = url_dec(tokens.get(3).copied().unwrap_or(""));
    let mut share_pdir_fid = if tokens.len() >= 6 {
        url_dec(tokens.get(4).copied().unwrap_or("0"))
    } else {
        "0".to_string()
    };
    let file_name = if tokens.len() >= 6 {
        url_dec(&tokens[5..].join(":"))
    } else {
        url_dec(tokens.get(4).copied().unwrap_or("video.mp4"))
    };

    if let Some(cached) = rt.get_fresh_share_session(CloudProvider::Uc, &pwd_id) {
        if !cached.stoken.is_empty() {
            stoken = cached.stoken;
        }
        if let Some(tk) = cached.fid_tokens.get(&fid) {
            fid_token = tk.clone();
        }
    }

    let mut stoken_refreshed = false;
    let mut fid_refreshed = false;
    let mut quota_cleaned = false;
    let mut share_dead = false;

    // Serialize TVBox缓存 lookup + save against concurrent exit-cleanup deletions.
    let temp_lock = rt.temp_op_lock(CloudProvider::Uc);
    let _temp_guard = temp_lock.lock().await;

    let temp_dir_fid = ensure_temp_dir(rt, &cookie).await.unwrap_or_else(|_| "0".into());
    let mut saved_fid = String::new();
    let mut reused_cached_fid = false;
    if temp_dir_fid != "0" {
        if let Ok(items) = list_user_dir(rt, &temp_dir_fid, &cookie).await {
            if let Some(hit) = items.iter().find(|it| {
                !it.is_dir()
                    && it.file_name == file_name
                    && !rt.is_temp_recently_deleted(CloudProvider::Uc, &it.fid)
            }) {
                saved_fid = hit.fid.clone();
                reused_cached_fid = true;
            }
        }
    }

    async fn save_fresh_uc_temp(
        rt: &NetdiskRuntime,
        cookie: &mut String,
        temp_dir_fid: &str,
        pwd_id: &str,
        stoken: &mut String,
        fid: &mut String,
        fid_token: &mut String,
        share_pdir_fid: &mut String,
        file_name: &str,
        stoken_refreshed: &mut bool,
        fid_refreshed: &mut bool,
        quota_cleaned: &mut bool,
        share_dead: &mut bool,
    ) -> AuvResult<String> {
        let mut out_fid = String::new();
        for attempt in 0..4 {
            let mut req = HttpRequest::post_json(
                format!(
                    "{}/1/clouddrive/share/sharepage/save?pr=UCBrowser&fr=pc",
                    UC_PC_API_BASE
                ),
                json!({
                    "fid_list": [fid.as_str()],
                    "fid_token_list": [fid_token.as_str()],
                    "to_pdir_fid": temp_dir_fid,
                    "pwd_id": pwd_id,
                    "stoken": stoken.as_str(),
                    "pdir_fid": if share_pdir_fid.is_empty() { "0" } else { share_pdir_fid.as_str() },
                    "scene": "link",
                })
                .to_string(),
            );
            req.ua = Some(UC_PC_UA.to_string());
            req.origin = Some(UC_DRIVE_ORIGIN.to_string());
            req.referer = Some(UC_DRIVE_REFERER.to_string());
            req.cookie = Some(cookie.clone());
            req.capture_cookies = true;
            let Ok(res) = rt.transport.send(req).await else {
                break;
            };
            *cookie = rt.sync_rotated_cookie(CloudProvider::Uc, cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            let code = val.get("code").and_then(|v| v.as_i64());
            let status_f = val.get("status").and_then(|v| v.as_i64());
            let msg = val
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if is_upstream_auth_failure(res.status, code, status_f, msg.as_deref()) {
                return Err(AuvError::auth_required(
                    CloudProvider::Uc,
                    "UC 网盘登录已失效，请重新扫码登录",
                ));
            }

            if let Some(task_id) = val.pointer("/data/task_id").and_then(|v| v.as_str()) {
                for retry in 0..10u32 {
                    tokio::time::sleep(Duration::from_millis(120 + (retry as u64) * 80)).await;
                    let t_url = format!(
                        "{}/1/clouddrive/task?pr=UCBrowser&fr=pc&task_id={}&retry_index={}",
                        UC_PC_API_BASE, task_id, retry
                    );
                    let mut tr = HttpRequest::get(t_url);
                    tr.ua = Some(UC_PC_UA.to_string());
                    tr.origin = Some(UC_DRIVE_ORIGIN.to_string());
                    tr.referer = Some(UC_DRIVE_REFERER.to_string());
                    tr.cookie = Some(cookie.clone());
                    let Ok(tres) = rt.transport.send(tr).await else {
                        break;
                    };
                    let tv: Value = tres.json().unwrap_or(Value::Null);
                    let tc = tv.get("code").and_then(|v| v.as_i64());
                    let ts = tv.get("status").and_then(|v| v.as_i64());
                    let tm = tv.get("message").and_then(|v| v.as_str());
                    if is_upstream_auth_failure(tres.status, tc, ts, tm) {
                        return Err(AuvError::auth_required(
                            CloudProvider::Uc,
                            "UC 网盘登录已失效，请重新扫码登录",
                        ));
                    }
                    if tc.unwrap_or(0) != 0 {
                        break;
                    }
                    if tv.pointer("/data/status").and_then(|v| v.as_i64()) == Some(2) {
                        if let Some(top) = tv
                            .pointer("/data/save_as/save_as_top_fids/0")
                            .and_then(|v| v.as_str())
                        {
                            out_fid = top.to_string();
                        }
                        break;
                    }
                    if tv.pointer("/data/status").and_then(|v| v.as_i64()) == Some(3) {
                        break;
                    }
                }
                if !out_fid.is_empty() {
                    break;
                }
            }

            if is_cloud_share_dead(code, None, msg.as_deref()) {
                *share_dead = true;
                break;
            }
            if is_cloud_share_token_expired(code, None, msg.as_deref()) && attempt < 2 {
                if !*stoken_refreshed {
                    *stoken_refreshed = true;
                    let pass = rt.get_passcode(CloudProvider::Uc, pwd_id);
                    let (ntok, tc, tm) =
                        request_stoken_detailed(rt, pwd_id, &pass, Some(cookie)).await;
                    if !ntok.is_empty() {
                        *stoken = ntok;
                        rt.set_fresh_share_session(CloudProvider::Uc, pwd_id, stoken, None);
                        continue;
                    } else if is_cloud_share_dead(tc, None, tm.as_deref()) {
                        *share_dead = true;
                        break;
                    }
                }
                if !*fid_refreshed && !stoken.is_empty() {
                    *fid_refreshed = true;
                    if let Some((nf, ntk, np)) = refresh_share_file_token(
                        rt,
                        pwd_id,
                        stoken,
                        fid,
                        share_pdir_fid,
                        file_name,
                        Some(cookie),
                    )
                    .await
                    {
                        *fid = nf;
                        *fid_token = ntk;
                        *share_pdir_fid = np;
                        continue;
                    }
                }
            }
            if is_quota_error(code, msg.as_deref()) && !*quota_cleaned && temp_dir_fid != "0" {
                *quota_cleaned = true;
                let _ = cleanup::cleanup_uc_temp_unlocked(rt, &HashSet::new()).await;
                continue;
            }
            break;
        }
        Ok(out_fid)
    }

    if saved_fid.is_empty() {
        saved_fid = save_fresh_uc_temp(
            rt,
            &mut cookie,
            &temp_dir_fid,
            &pwd_id,
            &mut stoken,
            &mut fid,
            &mut fid_token,
            &mut share_pdir_fid,
            &file_name,
            &mut stoken_refreshed,
            &mut fid_refreshed,
            &mut quota_cleaned,
            &mut share_dead,
        )
        .await?;
        if !saved_fid.is_empty() {
            rt.clear_temp_deleted(CloudProvider::Uc, &saved_fid);
        }
    }

    if !saved_fid.is_empty() && temp_dir_fid != "0" {
        rt.track_temp_file(TrackedTempFile {
            provider: CloudProvider::Uc,
            item_id: saved_fid.clone(),
            file_name: file_name.clone(),
            extra_drive_id: None,
            episode_url: proto_url.to_string(),
        });
    }

    if prefer_raw {
        for raw_round in 0..2 {
            if !saved_fid.is_empty() {
                let (mut s, mut auth_fail, _, _) = request_download_stream(
                    rt,
                    json!({ "fids": [saved_fid] }),
                    Some(&cookie),
                    &file_name,
                )
                .await;
                if auth_fail {
                    cookie = ensure_fresh_session_cookie(rt, &cookie, true).await;
                    let retry = request_download_stream(
                        rt,
                        json!({ "fids": [saved_fid] }),
                        Some(&cookie),
                        &file_name,
                    )
                    .await;
                    s = retry.0;
                    auth_fail = retry.1;
                }
                if let Some(mut stream) = s {
                    stream.subtitles = resolve_uc_share_subtitles(
                        rt,
                        &cookie,
                        &pwd_id,
                        &stoken,
                        &file_name,
                    )
                    .await;
                    return Ok(stream);
                }
                if auth_fail {
                    return Err(AuvError::auth_required(
                        CloudProvider::Uc,
                        "UC 网盘登录已失效，请重新扫码登录",
                    ));
                }
                // Cached TVBox缓存 entry vanished upstream (e.g. async delete completed): mark
                // deleted and freshly re-transfer from the share once!
                if raw_round == 0 && reused_cached_fid {
                    rt.mark_temp_deleted(CloudProvider::Uc, &saved_fid);
                    rt.untrack_temp_item(CloudProvider::Uc, &saved_fid);
                    reused_cached_fid = false;
                    saved_fid = save_fresh_uc_temp(
                        rt,
                        &mut cookie,
                        &temp_dir_fid,
                        &pwd_id,
                        &mut stoken,
                        &mut fid,
                        &mut fid_token,
                        &mut share_pdir_fid,
                        &file_name,
                        &mut stoken_refreshed,
                        &mut fid_refreshed,
                        &mut quota_cleaned,
                        &mut share_dead,
                    )
                    .await?;
                    if !saved_fid.is_empty() {
                        rt.clear_temp_deleted(CloudProvider::Uc, &saved_fid);
                        if temp_dir_fid != "0" {
                            rt.track_temp_file(TrackedTempFile {
                                provider: CloudProvider::Uc,
                                item_id: saved_fid.clone(),
                                file_name: file_name.clone(),
                                extra_drive_id: None,
                                episode_url: proto_url.to_string(),
                            });
                        }
                        continue;
                    }
                }
            }
            break;
        }
        // Fallback: direct `entry=ft` share download (with stoken refresh)
        if !fid.is_empty() && !pwd_id.is_empty() && !stoken.is_empty() {
            for attempt in 0..2 {
                let payload = json!({
                    "fids": [fid],
                    "pwd_id": pwd_id,
                    "stoken": stoken,
                    "fids_token": [fid_token],
                });
                let (s, _, code, msg) =
                    request_download_stream(rt, payload.clone(), Some(&cookie), &file_name).await;
                if let Some(mut stream) = s {
                    stream.subtitles = resolve_uc_share_subtitles(
                        rt,
                        &cookie,
                        &pwd_id,
                        &stoken,
                        &file_name,
                    )
                    .await;
                    return Ok(stream);
                }
                if attempt == 0 && is_cloud_share_token_expired(code, None, msg.as_deref()) && !stoken_refreshed {
                    stoken_refreshed = true;
                    let pass = rt.get_passcode(CloudProvider::Uc, &pwd_id);
                    let (ntok, _, _) =
                        request_stoken_detailed(rt, &pwd_id, &pass, Some(&cookie)).await;
                    if !ntok.is_empty() {
                        stoken = ntok;
                        rt.set_fresh_share_session(CloudProvider::Uc, &pwd_id, &stoken, None);
                        continue;
                    }
                }
                let (s_anon, _, _, _) =
                    request_download_stream(rt, payload, None, &file_name).await;
                if let Some(mut stream) = s_anon {
                    stream.subtitles = resolve_uc_share_subtitles(
                        rt,
                        &cookie,
                        &pwd_id,
                        &stoken,
                        &file_name,
                    )
                    .await;
                    return Ok(stream);
                }
                break;
            }
        }
        if share_dead {
            return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
        }
        return Err(AuvError::Other(
            "无法获取 UC 网盘原画直链，请重试或手动切换线路".into(),
        ));
    }

    if !saved_fid.is_empty() {
        let mut req = HttpRequest::post_json(
            format!("{}/1/clouddrive/file/v2/play?pr=UCBrowser&fr=pc", UC_PC_API_BASE),
            json!({
                "fid": saved_fid,
                "resolutions": "normal,low,high,super,2k,4k",
                "supports": "fmp4,m3u8",
            })
            .to_string(),
        );
        req.ua = Some(UC_PC_UA.to_string());
        req.origin = Some(UC_DRIVE_ORIGIN.to_string());
        req.referer = Some(UC_DRIVE_REFERER.to_string());
        req.cookie = Some(cookie.clone());
        if let Ok(res) = rt.transport.send(req).await {
            let val: Value = res.json().unwrap_or(Value::Null);
            if is_upstream_auth_failure(
                res.status,
                val.get("code").and_then(|v| v.as_i64()),
                val.get("status").and_then(|v| v.as_i64()),
                val.get("message").and_then(|v| v.as_str()),
            ) {
                return Err(AuvError::auth_required(
                    CloudProvider::Uc,
                    "UC 网盘登录已失效，请重新扫码登录",
                ));
            }
            if let Some(arr) = val.pointer("/data/video_list").and_then(|v| v.as_array()) {
                let rank = ["4k", "2k", "super", "high", "normal", "low"];
                let mut best: Option<(usize, String, String)> = None;
                for item in arr {
                    if item.get("accessable").and_then(|v| v.as_bool()) == Some(false) {
                        continue;
                    }
                    let Some(url) = item.pointer("/video_info/url").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    if url.is_empty() {
                        continue;
                    }
                    let res_str = item
                        .get("resolution")
                        .and_then(|v| v.as_str())
                        .unwrap_or("hd")
                        .to_ascii_lowercase();
                    let r = rank.iter().position(|x| *x == res_str).unwrap_or(99);
                    if best.as_ref().map(|b| r < b.0).unwrap_or(true) {
                        best = Some((r, url.to_string(), res_str.to_ascii_uppercase()));
                    }
                }
                if let Some((_, url, label)) = best {
                    let ck = compact_cookie_for_url(&cookie);
                    let proxied = rt.proxied_media_url(
                        &url,
                        &ProxyUrlOptions {
                            ua: Some(UC_PC_UA.to_string()),
                            referer: Some(UC_DRIVE_REFERER.to_string()),
                            origin: Some(UC_DRIVE_ORIGIN.to_string()),
                            cookie: Some(ck.clone()),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    );
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".to_string(), UC_PC_UA.to_string());
                    headers.insert("Referer".to_string(), UC_DRIVE_REFERER.to_string());
                    headers.insert("Origin".to_string(), UC_DRIVE_ORIGIN.to_string());
                    headers.insert("Cookie".to_string(), ck);
                    let share_subs = resolve_uc_share_subtitles(
                        rt,
                        &cookie,
                        &pwd_id,
                        &stoken,
                        &file_name,
                    )
                    .await;
                    return Ok(ResolvedStream {
                        stream_url: proxied,
                        raw_url: url,
                        upstream_host: "优汐云盘".to_string(),
                        format: "hls".to_string(),
                        resolution_label: Some(label),
                        headers,
                        subtitles: share_subs,
                    });
                }
            }
        }
    }

    if share_dead {
        return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
    }
    Err(AuvError::Other("无法获取 UC 网盘普画播放流，请重试或切换线路".into()))
}

async fn resolve_uc_share_subtitles(
    rt: &NetdiskRuntime,
    cookie: &str,
    pwd_id: &str,
    stoken: &str,
    video_file_name: &str,
) -> Vec<ExternalSubtitle> {
    if pwd_id.is_empty() || stoken.is_empty() {
        return Vec::new();
    }
    let Some((video_count, candidates)) = rt.get_share_subtitles(CloudProvider::Uc, pwd_id) else {
        return Vec::new();
    };
    let matched = match_subtitles_for_video(&candidates, video_file_name, video_count);
    if matched.is_empty() {
        return Vec::new();
    }
    let fids: Vec<String> = matched.iter().map(|e| e.file_id.clone()).collect();
    let fids_token: Vec<String> = matched
        .iter()
        .map(|e| e.fid_token.clone().unwrap_or_default())
        .collect();
    let mut name_by_fid: HashMap<String, String> = matched
        .iter()
        .map(|e| (e.file_id.clone(), e.file_name.clone()))
        .collect();
    let mut req = HttpRequest::post_json(
        format!("{}/1/clouddrive/file/download?pr=UCBrowser&fr=pc&entry=ft", UC_PC_API_BASE),
        json!({
            "fids": fids,
            "pwd_id": pwd_id,
            "stoken": stoken,
            "fids_token": fids_token,
        })
        .to_string(),
    );
    req.ua = Some(UC_PC_UA.to_string());
    req.origin = Some(UC_DRIVE_ORIGIN.to_string());
    req.referer = Some(UC_DRIVE_REFERER.to_string());
    if !cookie.is_empty() {
        req.cookie = Some(cookie.to_string());
    }
    req.timeout_ms = Some(4_000);
    let Ok(res) = rt.transport.send(req).await else {
        return Vec::new();
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    let Some(items) = val.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let ck = compact_cookie_for_url(cookie);
    let mut out = Vec::new();
    for item in items {
        let Some(dl) = item
            .get("download_url")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let fid_key = item.get("fid").and_then(|v| v.as_str()).unwrap_or("");
        let fname = item
            .get("file_name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| name_by_fid.remove(fid_key))
            .unwrap_or_default();
        let format = infer_subtitle_format(&fname, None).or_else(|| infer_subtitle_format(dl, None));
        let lang = infer_subtitle_lang(&fname);
        let proxied = rt.proxied_media_url(
            dl,
            &ProxyUrlOptions {
                ua: Some(UC_PC_UA.to_string()),
                referer: Some(UC_DRIVE_REFERER.to_string()),
                cookie: if ck.is_empty() { None } else { Some(ck.clone()) },
                is_media_stream: false,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        out.push(ExternalSubtitle {
            url: proxied,
            name: format_subtitle_display_name(&fname, lang.as_deref(), format.as_deref()),
            lang,
            format,
        });
    }
    dedupe_external_subtitles(out)
}
