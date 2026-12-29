use super::{
    cleanup, compact_cookie_for_url, dedupe_external_subtitles, extras_dir_re,
    extract_quark_pwd_id, format_episode_label, format_subtitle_display_name,
    humanize_cloud_transfer_error, infer_subtitle_format, infer_subtitle_lang, is_cloud_share_dead,
    is_cloud_share_token_expired, is_file_not_found_error, is_quota_error,
    is_upstream_auth_failure, match_subtitles_for_video, sort_share_files, subtitle_ext_re,
    url_dec, url_enc, video_ext_re, NetdiskRuntime, ShareListOutcome, ShareSubtitleEntry,
    TrackedTempFile, CLOUD_TEMP_DIR_NAME, QUARK_CLIENT_UA, QUARK_CLIENT_UA_2520,
    QUARK_CLIENT_UA_V3, QUARK_DOWNLOAD_BASE, QUARK_DRIVE_BASE, QUARK_ORIGIN, QUARK_REFERER,
    QUARK_SOCIAL_BASE, QUARK_SPEEDUP_UA,
};
use crate::error::{AuvError, AuvResult};
use crate::http::{merge_cookies, strip_cookie_key, HttpRequest};
use crate::model::{CloudFileItem, CloudProvider, ExternalSubtitle, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

#[derive(Debug, Clone, Deserialize)]
struct QuarkEntry {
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

impl QuarkEntry {
    fn is_dir(&self) -> bool {
        if let Some(d) = self.dir {
            d
        } else if let Some(f) = self.file {
            !f
        } else {
            false
        }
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
    if !force_flush && orig.contains("__puus=") && rt.is_recently_flushed(CloudProvider::Quark) {
        return orig.to_string();
    }
    let has_master = orig.contains("__pus=");
    let mut cookie = if has_master {
        strip_cookie_key(orig, "__puus")
    } else {
        orig.to_string()
    };

    for path in ["auth/pc/flush?pr=ucpro&fr=pc", "config?pr=ucpro&fr=pc"] {
        if cookie.contains("__puus=") && path.starts_with("config") {
            break;
        }
        let mut req = HttpRequest::get(format!("{}{}", QUARK_DRIVE_BASE, path));
        req.ua = Some(QUARK_CLIENT_UA.to_string());
        req.origin = Some(QUARK_ORIGIN.to_string());
        req.referer = Some(QUARK_REFERER.to_string());
        req.cookie = Some(cookie.clone());
        req.capture_cookies = true;
        if let Ok(res) = rt.transport.send(req).await {
            cookie = rt.sync_rotated_cookie(CloudProvider::Quark, &cookie, &res.set_cookies);
        }
    }

    if !cookie.contains("__puus=") && !force_flush && orig.contains("__puus=") {
        cookie = merge_cookies(orig, &cookie);
    }
    if cookie.contains("__puus=") {
        rt.mark_flushed(CloudProvider::Quark);
    }
    cookie
}

pub async fn request_stoken_detailed(
    rt: &NetdiskRuntime,
    pwd_id: &str,
    passcode: &str,
    cookie: Option<&str>,
) -> (String, Option<i64>, Option<String>) {
    let token_url = format!("{}share/sharepage/token?pr=ucpro&fr=pc", QUARK_DRIVE_BASE);
    let body = json!({
        "pwd_id": pwd_id,
        "passcode": passcode,
        "support_visit_limit_private_share": true,
    })
    .to_string();

    let try_once = |ck: Option<String>| {
        let token_url = token_url.clone();
        let body = body.clone();
        async move {
            let mut req = HttpRequest::post_json(token_url, body);
            req.ua = Some(QUARK_CLIENT_UA.to_string());
            req.origin = Some(QUARK_ORIGIN.to_string());
            req.referer = Some(QUARK_REFERER.to_string());
            req.capture_cookies = ck.is_some();
            req.cookie = ck.clone();
            let Ok(res) = rt.transport.send(req).await else {
                return (String::new(), None, None);
            };
            if let Some(ref c) = ck {
                rt.sync_rotated_cookie(CloudProvider::Quark, c, &res.set_cookies);
            }
            let val: Value = res.json().unwrap_or(Value::Null);
            let stoken = val
                .pointer("/data/stoken")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let code = val.get("code").and_then(|v| v.as_i64());
            let msg = val
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            (stoken, code, msg)
        }
    };

    let primary = try_once(cookie.map(|s| s.to_string())).await;
    if !primary.0.is_empty()
        || cookie.is_none()
        || is_cloud_share_dead(primary.1, None, primary.2.as_deref())
    {
        return primary;
    }
    let fallback = try_once(None).await;
    if !fallback.0.is_empty() {
        fallback
    } else {
        primary
    }
}

async fn fetch_share_dir(
    rt: &NetdiskRuntime,
    pwd_id: &str,
    stoken: &str,
    pdir_fid: &str,
    cookie: Option<&str>,
) -> (bool, Vec<QuarkEntry>) {
    let mut combined = Vec::new();
    let mut is_owner = false;
    for page in 1..=3u32 {
        let Ok(mut u) = Url::parse(&format!("{}share/sharepage/detail", QUARK_DRIVE_BASE)) else {
            break;
        };
        u.query_pairs_mut()
            .append_pair("pr", "ucpro")
            .append_pair("fr", "pc")
            .append_pair("pwd_id", pwd_id)
            .append_pair("stoken", stoken)
            .append_pair("pdir_fid", pdir_fid)
            .append_pair("force", "0")
            .append_pair("_page", &page.to_string())
            .append_pair("_size", "100")
            .append_pair("_sort", "file_type:asc,file_name:asc");

        let mut req = HttpRequest::get(u.to_string());
        req.ua = Some(QUARK_CLIENT_UA.to_string());
        req.origin = Some(QUARK_ORIGIN.to_string());
        req.referer = Some(QUARK_REFERER.to_string());
        req.cookie = cookie.map(|s| s.to_string());
        let Ok(res) = rt.transport.send(req).await else {
            break;
        };
        let val: Value = res.json().unwrap_or(Value::Null);
        if val.pointer("/data/is_owner").and_then(|v| v.as_i64()) == Some(1) {
            is_owner = true;
        }
        let list: Vec<QuarkEntry> = val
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
    (is_owner, combined)
}

pub async fn list_share_episodes_outcome(
    rt: &NetdiskRuntime,
    share_url: &str,
) -> AuvResult<ShareListOutcome> {
    let Some((pwd_id, passcode)) = extract_quark_pwd_id(share_url) else {
        return Ok(ShareListOutcome::default());
    };
    rt.remember_passcode(CloudProvider::Quark, &pwd_id, &passcode);
    let creds = rt.credentials();
    let cookie = if creds.quark_cookie.trim().is_empty() {
        None
    } else {
        Some(creds.quark_cookie.trim().to_string())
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

    let mut is_owner = false;
    let mut collected: HashMap<String, (QuarkEntry, String)> = HashMap::new();
    let mut subtitles_collected: HashMap<String, ShareSubtitleEntry> = HashMap::new();
    let mut current_level: Vec<(String, String)> = vec![("0".to_string(), String::new())];
    let mut visited = 0usize;

    for _depth in 0..4 {
        if current_level.is_empty() || visited >= 16 {
            break;
        }
        let batch: Vec<(String, String)> = current_level
            .drain(..)
            .take(16usize.saturating_sub(visited))
            .collect();
        visited += batch.len();

        let mut next_level = Vec::new();
        for (dir_fid, label) in batch {
            let (mut own, mut entries) =
                fetch_share_dir(rt, &pwd_id, &stoken, &dir_fid, cookie.as_deref()).await;
            if entries.is_empty() && cookie.is_some() {
                let (own_anon, anon_entries) =
                    fetch_share_dir(rt, &pwd_id, &stoken, &dir_fid, None).await;
                if !anon_entries.is_empty() {
                    own = own_anon;
                    entries = anon_entries;
                }
            }
            if own {
                is_owner = true;
            }
            for e in entries {
                if e.is_dir() {
                    if !extras_dir_re().is_match(e.file_name.trim()) {
                        next_level.push((e.fid.clone(), e.file_name.trim().to_string()));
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
        current_level = next_level;
    }

    let mut fid_tokens = HashMap::new();
    for (entry, _) in collected.values() {
        if let Some(ref tk) = entry.share_fid_token {
            fid_tokens.insert(entry.fid.clone(), tk.clone());
        }
    }
    for sub in subtitles_collected.values() {
        if let Some(ref tk) = sub.fid_token {
            fid_tokens.insert(sub.file_id.clone(), tk.clone());
        }
    }
    rt.set_fresh_share_session(CloudProvider::Quark, &pwd_id, &stoken, Some(&fid_tokens));

    let mut list: Vec<(QuarkEntry, String)> = collected.into_values().collect();
    sort_share_files(&mut list, |(e, _)| &e.file_name);
    let total = list.len();
    rt.set_share_subtitles(
        CloudProvider::Quark,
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
            let url = if is_owner {
                format!("nd:quark:direct:{}:{}", f.fid, url_enc(&f.file_name))
            } else {
                format!(
                    "nd:quark:file:{}:{}:{}:{}:{}:{}",
                    pwd_id,
                    url_enc(&stoken),
                    f.fid,
                    url_enc(f.share_fid_token.as_deref().unwrap_or("")),
                    url_enc(f.pdir_fid.as_deref().unwrap_or("0")),
                    url_enc(&f.file_name)
                )
            };
            let lower = format!("{} {}", folder_label, f.file_name).to_lowercase();
            VodEpisode {
                name,
                sub_label,
                url,
                is_4k: lower.contains("4k")
                    || lower.contains("2160p")
                    || lower.contains("hdr")
                    || f.size.unwrap_or(0) > 2_200_000_000,
                is_mkv: f.file_name.to_ascii_lowercase().ends_with(".mkv"),
                is_magnet: false,
                netdisk_type: Some(CloudProvider::Quark),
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
) -> Option<(String, String, String, bool)> {
    let mut discovered = HashMap::new();
    let mut visited = HashSet::new();
    let mut by_name: Option<(String, String, String, bool)> = None;

    let initial = if share_pdir_fid.is_empty() {
        "0"
    } else {
        share_pdir_fid
    };
    visited.insert(initial.to_string());
    let (mut own0, mut list0) = fetch_share_dir(rt, pwd_id, stoken, initial, cookie).await;
    if list0.is_empty() && cookie.is_some() {
        let (own_anon, anon_list) = fetch_share_dir(rt, pwd_id, stoken, initial, None).await;
        if !anon_list.is_empty() {
            own0 = own_anon;
            list0 = anon_list;
        }
    }
    let mut sub_dirs = Vec::new();
    for e in list0 {
        if e.is_dir() {
            if !visited.contains(&e.fid) && !extras_dir_re().is_match(e.file_name.trim()) {
                sub_dirs.push(e.fid);
            }
            continue;
        }
        if let Some(ref tk) = e.share_fid_token {
            discovered.insert(e.fid.clone(), tk.clone());
        }
        if e.fid == target_fid {
            rt.set_fresh_share_session(CloudProvider::Quark, pwd_id, stoken, Some(&discovered));
            return Some((
                e.fid,
                e.share_fid_token.unwrap_or_default(),
                e.pdir_fid.unwrap_or_else(|| initial.to_string()),
                own0,
            ));
        }
        if by_name.is_none() && e.file_name == file_name {
            by_name = Some((
                e.fid,
                e.share_fid_token.unwrap_or_default(),
                e.pdir_fid.unwrap_or_else(|| initial.to_string()),
                own0,
            ));
        }
    }

    let mut queue = if initial == "0" {
        sub_dirs
    } else {
        let mut q = vec!["0".to_string()];
        q.extend(sub_dirs);
        q
    };
    let mut extra_count = 0usize;
    for _depth in 0..4 {
        if queue.is_empty() || extra_count >= 10 {
            break;
        }
        let batch: Vec<String> = queue
            .drain(..)
            .filter(|d| !visited.contains(d))
            .take(10 - extra_count)
            .collect();
        if batch.is_empty() {
            break;
        }
        for d in &batch {
            visited.insert(d.clone());
        }
        extra_count += batch.len();
        let mut next = Vec::new();
        for dir in batch {
            let (mut own, mut list) = fetch_share_dir(rt, pwd_id, stoken, &dir, cookie).await;
            if list.is_empty() && cookie.is_some() {
                let (own_anon, anon_list) = fetch_share_dir(rt, pwd_id, stoken, &dir, None).await;
                if !anon_list.is_empty() {
                    own = own_anon;
                    list = anon_list;
                }
            }
            for e in list {
                if e.is_dir() {
                    if !visited.contains(&e.fid) && !extras_dir_re().is_match(e.file_name.trim()) {
                        next.push(e.fid);
                    }
                    continue;
                }
                if let Some(ref tk) = e.share_fid_token {
                    discovered.insert(e.fid.clone(), tk.clone());
                }
                if e.fid == target_fid {
                    rt.set_fresh_share_session(
                        CloudProvider::Quark,
                        pwd_id,
                        stoken,
                        Some(&discovered),
                    );
                    return Some((
                        e.fid,
                        e.share_fid_token.unwrap_or_default(),
                        e.pdir_fid.unwrap_or_else(|| dir.clone()),
                        own,
                    ));
                }
                if by_name.is_none() && e.file_name == file_name {
                    by_name = Some((
                        e.fid,
                        e.share_fid_token.unwrap_or_default(),
                        e.pdir_fid.unwrap_or_else(|| dir.clone()),
                        own,
                    ));
                }
            }
        }
        queue = next;
    }

    rt.set_fresh_share_session(CloudProvider::Quark, pwd_id, stoken, Some(&discovered));
    by_name
}

async fn list_user_dir(
    rt: &NetdiskRuntime,
    pdir_fid: &str,
    cookie: &str,
) -> AuvResult<Vec<QuarkEntry>> {
    let mut u = Url::parse(&format!("{}file/sort", QUARK_DRIVE_BASE))
        .map_err(|e| AuvError::Parse(e.to_string()))?;
    u.query_pairs_mut()
        .append_pair("pr", "ucpro")
        .append_pair("fr", "pc")
        .append_pair("pdir_fid", pdir_fid)
        .append_pair("_page", "1")
        .append_pair("_size", "100")
        .append_pair("_sort", "file_type:asc,updated_at:desc");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(QUARK_CLIENT_UA.to_string());
    req.origin = Some(QUARK_ORIGIN.to_string());
    req.referer = Some(QUARK_REFERER.to_string());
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
            CloudProvider::Quark,
            "夸克网盘登录已失效，请重新扫码登录",
        ));
    }
    let list: Vec<QuarkEntry> = val
        .pointer("/data/list")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    Ok(list)
}

pub async fn list_owned_cloud_dir(
    rt: &NetdiskRuntime,
    dir_fid: &str,
) -> AuvResult<Vec<CloudFileItem>> {
    let raw = rt.credentials().quark_cookie;
    if raw.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Quark, "请先登录夸克网盘"));
    }
    let cookie = ensure_fresh_session_cookie(rt, &raw, false).await;
    let pdir = if dir_fid.trim().is_empty() { "0" } else { dir_fid };
    let entries = list_user_dir(rt, pdir, &cookie).await?;
    Ok(entries
        .into_iter()
        .map(|e| {
            let is_dir = e.is_dir();
            let play_url = if !is_dir && video_ext_re().is_match(&e.file_name) {
                Some(format!("nd:quark:direct:{}:{}", e.fid, url_enc(&e.file_name)))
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
pub(crate) struct QuarkDirItem {
    pub fid: String,
    pub file_name: String,
}

pub(crate) async fn list_dir_all_pages(
    rt: &NetdiskRuntime,
    pdir_fid: &str,
    cookie: &str,
) -> AuvResult<Vec<QuarkDirItem>> {
    let mut out = Vec::new();
    for page in 1..=5u32 {
        let mut u = Url::parse(&format!("{}file/sort", QUARK_DRIVE_BASE))
            .map_err(|e| AuvError::Parse(e.to_string()))?;
        u.query_pairs_mut()
            .append_pair("pr", "ucpro")
            .append_pair("fr", "pc")
            .append_pair("pdir_fid", pdir_fid)
            .append_pair("_page", &page.to_string())
            .append_pair("_size", "100")
            .append_pair("_sort", "file_type:asc,updated_at:desc");
        let mut req = HttpRequest::get(u.to_string());
        req.ua = Some(QUARK_CLIENT_UA.to_string());
        req.origin = Some(QUARK_ORIGIN.to_string());
        req.referer = Some(QUARK_REFERER.to_string());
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
                CloudProvider::Quark,
                "夸克网盘登录已失效，请重新扫码登录",
            ));
        }
        let list: Vec<QuarkEntry> = val
            .pointer("/data/list")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let count = list.len();
        for e in list {
            out.push(QuarkDirItem {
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

/// Finds an existing `TVBox缓存` folder at drive root without creating it and never returning `"0"`.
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
    delete_files(rt, fids, cookie).await;
}

async fn delete_files(rt: &NetdiskRuntime, fids: &[String], cookie: &str) {
    if fids.is_empty() {
        return;
    }
    for fid in fids {
        rt.mark_temp_deleted(CloudProvider::Quark, fid);
    }
    let mut req = HttpRequest::post_json(
        format!("{}file/delete?pr=ucpro&fr=pc", QUARK_DRIVE_BASE),
        json!({ "action_type": 2, "filelist": fids, "exclude_fids": [] }).to_string(),
    );
    req.ua = Some(QUARK_CLIENT_UA.to_string());
    req.origin = Some(QUARK_ORIGIN.to_string());
    req.referer = Some(QUARK_REFERER.to_string());
    req.cookie = Some(cookie.to_string());
    let Ok(res) = rt.transport.send(req).await else {
        return;
    };
    // Quark `file/delete` executes asynchronously via `data.task_id`. Briefly poll until
    // completion so subsequent `file/sort` / `file/recycle/list` sees consistent state.
    let val: Value = res.json().unwrap_or(Value::Null);
    if let Some(task_id) = val
        .pointer("/data/task_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        for (retry, ms) in [80u64, 140, 220, 320, 420].iter().enumerate() {
            tokio::time::sleep(Duration::from_millis(*ms)).await;
            let Ok(mut u) = Url::parse(&format!("{}task", QUARK_DRIVE_BASE)) else {
                break;
            };
            u.query_pairs_mut()
                .append_pair("pr", "ucpro")
                .append_pair("fr", "pc")
                .append_pair("task_id", task_id)
                .append_pair("retry_index", &retry.to_string());
            let mut t_req = HttpRequest::get(u.to_string());
            t_req.ua = Some(QUARK_CLIENT_UA.to_string());
            t_req.origin = Some(QUARK_ORIGIN.to_string());
            t_req.referer = Some(QUARK_REFERER.to_string());
            t_req.cookie = Some(cookie.to_string());
            let Ok(t_res) = rt.transport.send(t_req).await else {
                break;
            };
            let tv: Value = t_res.json().unwrap_or(Value::Null);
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
    let cache_key = format!("quark:{}", prefix);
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
        format!("{}file?pr=ucpro&fr=pc", QUARK_DRIVE_BASE),
        json!({
            "pdir_fid": "0",
            "file_name": CLOUD_TEMP_DIR_NAME,
            "dir_path": "",
            "dir_init_lock": false,
        })
        .to_string(),
    );
    req.ua = Some(QUARK_CLIENT_UA.to_string());
    req.origin = Some(QUARK_ORIGIN.to_string());
    req.referer = Some(QUARK_REFERER.to_string());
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

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn unix_now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn parse_json_u64(v: Option<&Value>) -> Option<u64> {
    let val = v?;
    if let Some(n) = val.as_u64() {
        return Some(n);
    }
    if let Some(n) = val.as_i64() {
        return (n > 0).then_some(n as u64);
    }
    val.as_str().and_then(|s| s.trim().parse::<u64>().ok())
}

fn parse_json_id_str(v: Option<&Value>) -> Option<String> {
    let val = v?;
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() && trimmed != "0" {
            return Some(trimmed.to_string());
        }
    }
    if let Some(n) = val.as_u64() {
        if n > 0 {
            return Some(n.to_string());
        }
    }
    if let Some(n) = val.as_i64() {
        if n > 0 {
            return Some(n.to_string());
        }
    }
    None
}

fn parse_dl_token_grant(val: &Value, now_secs: u64) -> Option<(String, u64)> {
    let token = val
        .pointer("/data/token")
        .or_else(|| val.get("token"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())?
        .to_string();
    let raw_exp = parse_json_u64(
        val.pointer("/data/expired_timestamp")
            .or_else(|| val.pointer("/data/expire_time"))
            .or_else(|| val.pointer("/data/expired_at")),
    );
    let expires_at = match raw_exp {
        Some(ts) if ts > 1_000_000_000_000 => ts / 1000,
        Some(ts) if ts > now_secs => ts,
        _ => now_secs.saturating_add(30 * 60),
    };
    Some((token, expires_at))
}

fn is_dl_token_rejected(status: u16, code: Option<i64>, msg: Option<&str>) -> bool {
    if matches!(status, 401 | 403) {
        return true;
    }
    if let Some(m) = msg {
        let low = m.to_ascii_lowercase();
        if low.contains("token")
            || low.contains("expired")
            || low.contains("invalid")
            || low.contains("speedup")
        {
            return true;
        }
    }
    matches!(code, Some(40100) | Some(40300) | Some(23018))
}

/// Acquires Quark's fast-transfer (`dl-c-*` high-speed CDN) download token via
/// `drive-social-api.quark.cn`. Passing `"speedup_session": ""` + `"token": dl_token` to
/// `drive-pc.quark.cn/.../file/download?ve=6.9.7.761` routes downloads onto Quark's accelerated
/// `dl-c-*` CDN nodes (~7x faster per socket than legacy `dl-pc-*` nodes).
async fn acquire_quark_dl_token(
    rt: &NetdiskRuntime,
    cookie: &mut String,
    fid: &str,
    file_name: &str,
    force_refresh: bool,
) -> Option<String> {
    let now_secs = unix_now_secs();
    if !force_refresh {
        if let Some(cached) = rt.get_quark_dl_grant(cookie, now_secs) {
            return Some(cached);
        }
        if rt.is_quark_dl_grant_in_cooldown(cookie, now_secs) {
            return None;
        }
    } else {
        rt.clear_quark_dl_grant();
    }

    // Stage 1: Direct fast-transfer token grant (0 chat messages created)
    let direct_attempts: [(String, Value); 2] = [
        (
            format!(
                "{}chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=win32&ve=6.9.7.761&la=zh-CN&ch=pckk@product_guanwan",
                QUARK_SOCIAL_BASE
            ),
            json!({
                "conversation_id": format!("300000{}", now_secs),
                "conversation_type": 3,
                "msg_id": format!("{}000", now_secs),
            }),
        ),
        (
            format!(
                "{}chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=darwin&ve=3.19",
                QUARK_SOCIAL_BASE
            ),
            json!({
                "conversation_id": "300000238288007742",
                "conversation_type": 3,
                "msg_id": "1789369843892000",
            }),
        ),
    ];

    for (endpoint, body) in direct_attempts {
        let mut req = HttpRequest::post_json(endpoint, body.to_string());
        req.ua = Some(QUARK_SPEEDUP_UA.to_string());
        req.origin = Some(QUARK_ORIGIN.to_string());
        req.referer = Some(QUARK_REFERER.to_string());
        req.cookie = Some(cookie.clone());
        req.capture_cookies = true;
        req.timeout_ms = Some(2_500);
        if let Ok(res) = rt.transport.send(req).await {
            *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some((token, expires_at)) = parse_dl_token_grant(&val, now_secs) {
                rt.set_quark_dl_grant(cookie, token.clone(), expires_at);
                return Some(token);
            }
        }
    }

    // Stage 2: Fallback via `batch_send` + `acquire_dl_token` when direct grant is unavailable
    if fid.trim().is_empty() {
        return None;
    }
    let now_ms = unix_now_millis();
    let conv_id = "3000008641494773";
    let mut send_req = HttpRequest::post_json(
        format!(
            "{}chat/conv/msg/batch_send?pr=ucpro&fr=pc&sys=win32&ve=3.19.0",
            QUARK_SOCIAL_BASE
        ),
        json!({
            "conversation_id": conv_id,
            "conversation_type": 3,
            "merge_file": 0,
            "return_msg_as_list": 1,
            "file_list": [{
                "fid": fid,
                "content": if file_name.trim().is_empty() { "video.mp4" } else { file_name },
                "client_extra": {
                    "device_model": "TVBOX",
                    "group_id": now_ms.to_string(),
                    "local_msg_id": format!("{}_1", now_ms),
                }
            }]
        })
        .to_string(),
    );
    send_req.ua = Some(QUARK_SPEEDUP_UA.to_string());
    send_req.origin = Some(QUARK_ORIGIN.to_string());
    send_req.referer = Some(QUARK_REFERER.to_string());
    send_req.cookie = Some(cookie.clone());
    send_req.capture_cookies = true;
    send_req.timeout_ms = Some(2_500);
    let Ok(send_res) = rt.transport.send(send_req).await else {
        rt.mark_quark_dl_grant_failed(cookie, now_secs.saturating_add(300));
        return None;
    };
    *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &send_res.set_cookies);
    let send_val: Value = send_res.json().unwrap_or(Value::Null);
    let Some(msg_id) = parse_json_id_str(send_val.pointer("/data/msg_list/0/store_msg_id"))
        .or_else(|| parse_json_id_str(send_val.pointer("/data/msg_list/0/msg_id")))
        .or_else(|| parse_json_id_str(send_val.pointer("/data/list/0/store_msg_id")))
        .or_else(|| parse_json_id_str(send_val.pointer("/data/list/0/msg_id")))
        .or_else(|| parse_json_id_str(send_val.pointer("/data/0/store_msg_id")))
        .or_else(|| parse_json_id_str(send_val.pointer("/data/store_msg_id")))
        .or_else(|| parse_json_id_str(send_val.pointer("/data/msg_id")))
    else {
        rt.mark_quark_dl_grant_failed(cookie, now_secs.saturating_add(300));
        return None;
    };

    let mut tok_req = HttpRequest::post_json(
        format!(
            "{}chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=win32&ve=3.19.0",
            QUARK_SOCIAL_BASE
        ),
        json!({
            "conversation_id": conv_id,
            "conversation_type": 3,
            "msg_id": msg_id,
        })
        .to_string(),
    );
    tok_req.ua = Some(QUARK_SPEEDUP_UA.to_string());
    tok_req.origin = Some(QUARK_ORIGIN.to_string());
    tok_req.referer = Some(QUARK_REFERER.to_string());
    tok_req.cookie = Some(cookie.clone());
    tok_req.capture_cookies = true;
    tok_req.timeout_ms = Some(2_500);
    if let Ok(tok_res) = rt.transport.send(tok_req).await {
        *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &tok_res.set_cookies);
        let tok_val: Value = tok_res.json().unwrap_or(Value::Null);
        if let Some((token, expires_at)) = parse_dl_token_grant(&tok_val, now_secs) {
            rt.set_quark_dl_grant(cookie, token.clone(), expires_at);
            return Some(token);
        }
    }
    rt.mark_quark_dl_grant_failed(cookie, now_secs.saturating_add(300));
    None
}

pub async fn resolve_owned_file_playback(
    rt: &NetdiskRuntime,
    fid: &str,
    file_name: &str,
    prefer_raw: bool,
) -> AuvResult<ResolvedStream> {
    let raw_cookie = rt.credentials().quark_cookie;
    if raw_cookie.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Quark, "请先登录夸克网盘"));
    }
    let mut cookie = ensure_fresh_session_cookie(rt, &raw_cookie, false).await;

    if prefer_raw {
        let mut last_code = None;
        let mut last_msg = None;
        let mut saw_cdn_auth_reject = false;

        // Primary path: Quark Fast-Transfer Speedup Channel (`acquire_dl_token` + `speedup_session`
        // + `QuarkPC/6.9.7.761`) -> routes to high-speed `dl-c-*` CDN nodes (~7x faster per socket).
        for speedup_attempt in 0..2usize {
            let Some(dl_token) =
                acquire_quark_dl_token(rt, &mut cookie, fid, file_name, speedup_attempt > 0).await
            else {
                break;
            };
            let mut req = HttpRequest::post_json(
                format!(
                    "{}file/download?pr=ucpro&fr=pc&sys=win32&ve=6.9.7.761",
                    QUARK_DRIVE_BASE
                ),
                json!({
                    "fids": [fid],
                    "speedup_session": "",
                    "token": dl_token,
                })
                .to_string(),
            );
            req.ua = Some(QUARK_SPEEDUP_UA.to_string());
            req.origin = Some(QUARK_ORIGIN.to_string());
            req.referer = Some(QUARK_REFERER.to_string());
            req.cookie = Some(cookie.clone());
            req.capture_cookies = true;
            let Ok(res) = rt.transport.send(req).await else {
                break;
            };
            cookie = rt.sync_rotated_cookie(CloudProvider::Quark, &cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            let code = val.get("code").and_then(|v| v.as_i64());
            let status_f = val.get("status").and_then(|v| v.as_i64());
            let msg = val
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if is_file_not_found_error(code, msg.as_deref()) {
                return Err(AuvError::Other(match msg {
                    Some(m) if !m.is_empty() => format!("无法获取夸克网盘原画直链：{}", m),
                    _ => "无法获取夸克网盘原画直链，请重试或手动切换线路".to_string(),
                }));
            }
            if let Some(dl) = val.pointer("/data/0/download_url").and_then(|v| v.as_str()) {
                if !dl.is_empty() {
                    let ck = compact_cookie_for_url(&cookie);
                    // Skip extra `bytes=0-1023` pre-probe on speedup `dl-c-*` URLs so we don't burn
                    // an `auth_key` hit; `auv-proxy`'s single `probe_head` serves both check & bytes 0..64K.
                    let proxied = rt.proxied_media_url(
                        dl,
                        &ProxyUrlOptions {
                            ua: Some(QUARK_SPEEDUP_UA.to_string()),
                            referer: Some(QUARK_REFERER.to_string()),
                            cookie: Some(ck.clone()),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    );
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".to_string(), QUARK_SPEEDUP_UA.to_string());
                    headers.insert("Referer".to_string(), QUARK_REFERER.to_string());
                    headers.insert("Cookie".to_string(), ck);
                    return Ok(ResolvedStream {
                        stream_url: proxied,
                        raw_url: dl.to_string(),
                        upstream_host: "夸父云盘".to_string(),
                        format: if file_name.to_ascii_lowercase().ends_with(".mkv") {
                            "mkv".to_string()
                        } else {
                            "mp4".to_string()
                        },
                        resolution_label: Some("原画".to_string()),
                        headers,
                        subtitles: Vec::new(),
                    });
                }
            }
            last_code = code;
            last_msg = msg.clone();
            if speedup_attempt == 0 && is_dl_token_rejected(res.status, code, msg.as_deref()) {
                rt.clear_quark_dl_grant();
                continue;
            }
            if is_upstream_auth_failure(res.status, code, status_f, msg.as_deref())
                && !is_dl_token_rejected(0, code, msg.as_deref())
            {
                return Err(AuvError::auth_required(
                    CloudProvider::Quark,
                    "夸克网盘登录已失效，请重新扫码登录",
                ));
            }
            break;
        }

        // Fallback path: legacy `drive.quark.cn` + `drive-pc.quark.cn` without fast-transfer token
        let variants: &[(&str, &str, Option<&str>)] = &[
            (QUARK_DOWNLOAD_BASE, QUARK_CLIENT_UA, None),
            (QUARK_DOWNLOAD_BASE, QUARK_CLIENT_UA_2520, None),
            (QUARK_DRIVE_BASE, QUARK_CLIENT_UA, Some("2.5.56")),
            (QUARK_DRIVE_BASE, QUARK_CLIENT_UA_V3, Some("3.20.0")),
        ];
        let mut did_force_reflush = false;
        let mut idx = 0usize;
        while idx < variants.len() {
            let (base, ua, ve_opt) = variants[idx];
            idx += 1;
            let endpoint = match ve_opt {
                Some(ve) => format!("{}file/download?pr=ucpro&fr=pc&sys=win32&ve={}", base, ve),
                None => format!("{}file/download?pr=ucpro&fr=pc&uc_param_str=", base),
            };
            let mut req = HttpRequest::post_json(
                endpoint,
                json!({ "fids": [fid] }).to_string(),
            );
            req.ua = Some(ua.to_string());
            // Omit browser Origin header on native PC download host `drive.quark.cn` (aligns with QuarkLite / OpenList)
            if base != QUARK_DOWNLOAD_BASE {
                req.origin = Some(QUARK_ORIGIN.to_string());
            }
            req.referer = Some(QUARK_REFERER.to_string());
            req.cookie = Some(cookie.clone());
            req.capture_cookies = true;
            let res = rt.transport.send(req).await?;
            cookie = rt.sync_rotated_cookie(CloudProvider::Quark, &cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            let code = val.get("code").and_then(|v| v.as_i64());
            let status_f = val.get("status").and_then(|v| v.as_i64());
            let msg = val.get("message").and_then(|v| v.as_str()).map(|s| s.to_string());
            if is_upstream_auth_failure(res.status, code, status_f, msg.as_deref()) {
                return Err(AuvError::auth_required(
                    CloudProvider::Quark,
                    "夸克网盘登录已失效，请重新扫码登录",
                ));
            }
            last_code = code;
            last_msg = msg.clone();
            if is_file_not_found_error(code, msg.as_deref()) {
                break;
            }
            if let Some(dl) = val.pointer("/data/0/download_url").and_then(|v| v.as_str()) {
                if !dl.is_empty() {
                    let ck = compact_cookie_for_url(&cookie);
                    // Probe CDN liveness if a real/mock transport responds to the URL; if 401/403
                    // force-reflush __puus once so stale __puus never causes playback 403.
                    let mut probe_req = HttpRequest::get(dl);
                    probe_req.ua = Some(ua.to_string());
                    probe_req.referer = Some(QUARK_REFERER.to_string());
                    probe_req.cookie = Some(ck.clone());
                    probe_req.capture_cookies = true;
                    probe_req
                        .extra_headers
                        .insert("Range".to_string(), "bytes=0-1023".to_string());
                    probe_req.timeout_ms = Some(3_000);
                    if let Ok((p_res, _)) = rt.transport.send_partial(probe_req, 1024).await {
                        if matches!(p_res.status, 401 | 403) {
                            if !did_force_reflush {
                                did_force_reflush = true;
                                cookie = ensure_fresh_session_cookie(rt, &cookie, true).await;
                                idx -= 1;
                                continue;
                            }
                            saw_cdn_auth_reject = true;
                            continue;
                        }
                    }
                    let proxied = rt.proxied_media_url(
                        dl,
                        &ProxyUrlOptions {
                            ua: Some(ua.to_string()),
                            referer: Some(QUARK_REFERER.to_string()),
                            cookie: Some(ck.clone()),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    );
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".to_string(), ua.to_string());
                    headers.insert("Referer".to_string(), QUARK_REFERER.to_string());
                    headers.insert("Cookie".to_string(), ck);
                    return Ok(ResolvedStream {
                        stream_url: proxied,
                        raw_url: dl.to_string(),
                        upstream_host: "夸父云盘".to_string(),
                        format: if file_name.to_ascii_lowercase().ends_with(".mkv") {
                            "mkv".to_string()
                        } else {
                            "mp4".to_string()
                        },
                        resolution_label: Some("原画".to_string()),
                        headers,
                        subtitles: Vec::new(),
                    });
                }
            }
        }
        if saw_cdn_auth_reject {
            return Err(AuvError::auth_required(
                CloudProvider::Quark,
                "夸克网盘登录态已失效，请重新扫码登录",
            ));
        }
        // Strict: NEVER auto-downgrade 原画 to cloud HLS!
        if last_code == Some(23018) {
            return Err(AuvError::Other(
                "夸克网盘原画直链暂不可用（触发限流/风控），请稍后重试或手动切换其他线路".into(),
            ));
        }
        return Err(AuvError::Other(match last_msg {
            Some(m) if !m.is_empty() => format!("无法获取夸克网盘原画直链：{}", m),
            _ => "无法获取夸克网盘原画直链，请重试或手动切换线路".to_string(),
        }));
    }

    // Explicit HLS (`夸父普画`)
    let mut req = HttpRequest::post_json(
        format!("{}file/v2/play?pr=ucpro&fr=pc", QUARK_DRIVE_BASE),
        json!({
            "fid": fid,
            "resolutions": "normal,low,high,super,2k,4k",
            "supports": "fmp4,m3u8",
        })
        .to_string(),
    );
    req.ua = Some(QUARK_CLIENT_UA.to_string());
    req.origin = Some(QUARK_ORIGIN.to_string());
    req.referer = Some(QUARK_REFERER.to_string());
    req.cookie = Some(cookie.clone());
    req.capture_cookies = true;
    let res = rt.transport.send(req).await?;
    cookie = rt.sync_rotated_cookie(CloudProvider::Quark, &cookie, &res.set_cookies);
    let val: Value = res.json().unwrap_or(Value::Null);
    if is_upstream_auth_failure(
        res.status,
        val.get("code").and_then(|v| v.as_i64()),
        val.get("status").and_then(|v| v.as_i64()),
        val.get("message").and_then(|v| v.as_str()),
    ) {
        return Err(AuvError::auth_required(
            CloudProvider::Quark,
            "夸克网盘登录已失效，请重新扫码登录",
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
                    ua: Some(QUARK_CLIENT_UA.to_string()),
                    referer: Some(QUARK_REFERER.to_string()),
                    origin: Some(QUARK_ORIGIN.to_string()),
                    cookie: Some(ck.clone()),
                    is_media_stream: true,
                    is_cloud_netdisk: true,
                    ..Default::default()
                },
            );
            let mut headers = HashMap::new();
            headers.insert("User-Agent".to_string(), QUARK_CLIENT_UA.to_string());
            headers.insert("Referer".to_string(), QUARK_REFERER.to_string());
            headers.insert("Origin".to_string(), QUARK_ORIGIN.to_string());
            headers.insert("Cookie".to_string(), ck);
            return Ok(ResolvedStream {
                stream_url: proxied,
                raw_url: url,
                upstream_host: "夸父云盘".to_string(),
                format: "hls".to_string(),
                resolution_label: Some(label),
                headers,
                subtitles: Vec::new(),
            });
        }
    }
    Err(AuvError::Other("无法获取夸克网盘普画播放流，请重试或切换线路".into()))
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
    prefer_raw_hint: bool,
) -> AuvResult<ResolvedStream> {
    let raw_cookie = rt.credentials().quark_cookie;
    if raw_cookie.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Quark, "请先登录夸克网盘"));
    }
    let mut cookie = ensure_fresh_session_cookie(rt, &raw_cookie, false).await;

    let prefer_raw = if proto_url.starts_with("nd:quark:hls:")
        || proto_url.starts_with("nd:quark:directhls:")
    {
        false
    } else if proto_url.starts_with("nd:quark:raw:") {
        true
    } else {
        prefer_raw_hint
    };

    if proto_url.starts_with("nd:quark:share:") {
        let share_url = url_dec(&proto_url["nd:quark:share:".len()..]);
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
                CloudProvider::Quark,
                "夸克网盘登录已失效，请重新扫码登录",
            ));
        }
        return Err(AuvError::ShareDead("该分享链接未找到可播视频，请切换其他线路".into()));
    }

    if proto_url.starts_with("nd:quark:direct:") || proto_url.starts_with("nd:quark:directhls:") {
        let body = proto_url
            .strip_prefix("nd:quark:directhls:")
            .or_else(|| proto_url.strip_prefix("nd:quark:direct:"))
            .unwrap_or("");
        let parts: Vec<&str> = body.split(':').collect();
        let fid = parts.first().copied().unwrap_or("");
        let file_name = parts
            .get(1)
            .map(|s| url_dec(s))
            .unwrap_or_else(|| "video.mp4".to_string());
        return resolve_owned_file_playback(rt, fid, &file_name, prefer_raw).await;
    }

    let raw_body = proto_url
        .strip_prefix("nd:quark:raw:")
        .or_else(|| proto_url.strip_prefix("nd:quark:hls:"))
        .or_else(|| proto_url.strip_prefix("nd:quark:file:"))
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

    if let Some(cached) = rt.get_fresh_share_session(CloudProvider::Quark, &pwd_id) {
        if !cached.stoken.is_empty() {
            stoken = cached.stoken;
        }
        if let Some(tk) = cached.fid_tokens.get(&fid) {
            fid_token = tk.clone();
        }
    }

    // Serialize TVBox缓存 lookup + save against concurrent exit-cleanup deletions so rapid
    // back + re-enter NEVER reads a doomed ghost fid or collides with an in-flight delete.
    let temp_lock = rt.temp_op_lock(CloudProvider::Quark);
    let _temp_guard = temp_lock.lock().await;

    let temp_dir_fid = ensure_temp_dir(rt, &cookie).await?;
    if temp_dir_fid != "0" {
        let cached_items = list_user_dir(rt, &temp_dir_fid, &cookie).await?;
        if let Some(hit) = cached_items.iter().find(|it| {
            !it.is_dir()
                && it.file_name == file_name
                && !rt.is_temp_recently_deleted(CloudProvider::Quark, &it.fid)
        }) {
            match resolve_owned_file_playback(rt, &hit.fid, &file_name, prefer_raw).await {
                Ok(mut stream) => {
                    rt.track_temp_file(TrackedTempFile {
                        provider: CloudProvider::Quark,
                        item_id: hit.fid.clone(),
                        file_name: file_name.clone(),
                        extra_drive_id: None,
                        episode_url: proto_url.to_string(),
                    });
                    stream.subtitles = resolve_quark_share_subtitles(
                        rt,
                        &mut cookie,
                        &temp_dir_fid,
                        &pwd_id,
                        &stoken,
                        &file_name,
                        proto_url,
                    )
                    .await;
                    return Ok(stream);
                }
                Err(err @ AuvError::AuthRequired { .. }) => return Err(err),
                Err(_) => {
                    // Cached TVBox缓存 entry vanished upstream (e.g. async delete completed
                    // between file/sort and file/download -> `file not found [...]`). Mark it
                    // deleted and fall through to freshly re-transfer from the share!
                    rt.mark_temp_deleted(CloudProvider::Quark, &hit.fid);
                    rt.untrack_temp_item(CloudProvider::Quark, &hit.fid);
                }
            }
        }
        let files: Vec<String> = cached_items
            .iter()
            .filter(|it| {
                !it.is_dir() && !rt.is_temp_recently_deleted(CloudProvider::Quark, &it.fid)
            })
            .map(|it| it.fid.clone())
            .collect();
        if files.len() >= 20 {
            delete_files(rt, &files[12..], &cookie).await;
        }
    }

    if stoken.is_empty() && !pwd_id.is_empty() {
        let pass = rt.get_passcode(CloudProvider::Quark, &pwd_id);
        let (tok, code, msg) =
            request_stoken_detailed(rt, &pwd_id, &pass, Some(&cookie)).await;
        if !tok.is_empty() {
            stoken = tok;
            rt.set_fresh_share_session(CloudProvider::Quark, &pwd_id, &stoken, None);
        } else if is_cloud_share_dead(code, None, msg.as_deref()) {
            return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
        }
    }

    struct SaveOut {
        saved_fid: String,
        code: Option<i64>,
        message: Option<String>,
    }

    async fn execute_save(
        rt: &NetdiskRuntime,
        cookie: &mut String,
        temp_dir_fid: &str,
        pwd_id: &str,
        stoken: &str,
        fid: &str,
        fid_token: &str,
        share_pdir_fid: &str,
        file_name: &str,
    ) -> AuvResult<SaveOut> {
        let mut req = HttpRequest::post_json(
            format!("{}share/sharepage/save?pr=ucpro&fr=pc", QUARK_DRIVE_BASE),
            json!({
                "fid_list": [fid],
                "fid_token_list": [fid_token],
                "to_pdir_fid": temp_dir_fid,
                "pwd_id": pwd_id,
                "stoken": stoken,
                "pdir_fid": if share_pdir_fid.is_empty() { "0" } else { share_pdir_fid },
                "scene": "link",
            })
            .to_string(),
        );
        req.ua = Some(QUARK_CLIENT_UA.to_string());
        req.origin = Some(QUARK_ORIGIN.to_string());
        req.referer = Some(QUARK_REFERER.to_string());
        req.cookie = Some(cookie.clone());
        req.capture_cookies = true;
        let res = rt.transport.send(req).await?;
        *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &res.set_cookies);
        let val: Value = res.json().unwrap_or(Value::Null);
        let code = val.get("code").and_then(|v| v.as_i64());
        let status_f = val.get("status").and_then(|v| v.as_i64());
        let message = val
            .get("message")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if is_upstream_auth_failure(res.status, code, status_f, message.as_deref()) {
            return Err(AuvError::auth_required(
                CloudProvider::Quark,
                "夸克网盘登录已失效，请重新扫码登录",
            ));
        }
        let Some(task_id) = val.pointer("/data/task_id").and_then(|v| v.as_str()) else {
            return Ok(SaveOut {
                saved_fid: String::new(),
                code,
                message,
            });
        };

        let delays = [60u64, 120, 180, 260, 340, 420, 420, 420, 420, 420, 420, 420];
        for (retry, ms) in delays.iter().enumerate() {
            tokio::time::sleep(Duration::from_millis(*ms)).await;
            let mut u = Url::parse(&format!("{}task", QUARK_DRIVE_BASE)).unwrap();
            u.query_pairs_mut()
                .append_pair("pr", "ucpro")
                .append_pair("fr", "pc")
                .append_pair("task_id", task_id)
                .append_pair("retry_index", &retry.to_string());
            let mut t_req = HttpRequest::get(u.to_string());
            t_req.ua = Some(QUARK_CLIENT_UA.to_string());
            t_req.origin = Some(QUARK_ORIGIN.to_string());
            t_req.referer = Some(QUARK_REFERER.to_string());
            t_req.cookie = Some(cookie.clone());
            t_req.capture_cookies = true;
            let t_res = rt.transport.send(t_req).await?;
            *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &t_res.set_cookies);
            let tv: Value = t_res.json().unwrap_or(Value::Null);
            let tc = tv.get("code").and_then(|v| v.as_i64());
            let ts = tv.get("status").and_then(|v| v.as_i64());
            let tm = tv
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if is_upstream_auth_failure(t_res.status, tc, ts, tm.as_deref()) {
                return Err(AuvError::auth_required(
                    CloudProvider::Quark,
                    "夸克网盘登录已失效，请重新扫码登录",
                ));
            }
            if tc.unwrap_or(0) != 0 {
                return Ok(SaveOut {
                    saved_fid: String::new(),
                    code: tc,
                    message: tm,
                });
            }
            let st = tv.pointer("/data/status").and_then(|v| v.as_i64());
            if st == Some(2) {
                if let Some(top) = tv
                    .pointer("/data/save_as/save_as_top_fids/0")
                    .and_then(|v| v.as_str())
                {
                    if !top.is_empty() {
                        return Ok(SaveOut {
                            saved_fid: top.to_string(),
                            code: Some(0),
                            message: None,
                        });
                    }
                }
                if temp_dir_fid != "0" {
                    let refreshed = list_user_dir(rt, temp_dir_fid, cookie).await?;
                    if let Some(hit) = refreshed
                        .iter()
                        .find(|x| !x.is_dir() && x.file_name == file_name)
                    {
                        return Ok(SaveOut {
                            saved_fid: hit.fid.clone(),
                            code: Some(0),
                            message: None,
                        });
                    }
                }
                break;
            }
            if st == Some(3) {
                return Ok(SaveOut {
                    saved_fid: String::new(),
                    code: tc,
                    message: tm.or_else(|| Some("转存失败".to_string())),
                });
            }
        }
        Ok(SaveOut {
            saved_fid: String::new(),
            code: None,
            message: Some("转存等待超时".to_string()),
        })
    }

    let mut out = execute_save(
        rt,
        &mut cookie,
        &temp_dir_fid,
        &pwd_id,
        &stoken,
        &fid,
        &fid_token,
        &share_pdir_fid,
        &file_name,
    )
    .await?;

    if out.saved_fid.is_empty()
        && !pwd_id.is_empty()
        && (is_cloud_share_token_expired(out.code, None, out.message.as_deref())
            || out.code == Some(41038)
            || out.message.as_deref().unwrap_or("").contains("文件没有被分享"))
    {
        let pass = rt.get_passcode(CloudProvider::Quark, &pwd_id);
        let (mut fresh_stoken, mut t_code, mut t_msg) =
            request_stoken_detailed(rt, &pwd_id, &pass, Some(&cookie)).await;
        let latest_ck = rt.credentials().quark_cookie;
        if !latest_ck.trim().is_empty() {
            cookie = latest_ck;
        }
        if !is_cloud_share_dead(t_code, None, t_msg.as_deref())
            && (fresh_stoken.is_empty() || fresh_stoken == stoken)
        {
            // Force-refresh session cookie once and retry anonymous/authed token exchange so
            // stale __puus or cached stoken never strands a previously-opened share.
            cookie = ensure_fresh_session_cookie(rt, &cookie, true).await;
            let (retry_tok, retry_code, retry_msg) =
                request_stoken_detailed(rt, &pwd_id, &pass, Some(&cookie)).await;
            let latest_ck2 = rt.credentials().quark_cookie;
            if !latest_ck2.trim().is_empty() {
                cookie = latest_ck2;
            }
            if !retry_tok.is_empty() || is_cloud_share_dead(retry_code, None, retry_msg.as_deref()) {
                fresh_stoken = retry_tok;
                t_code = retry_code;
                t_msg = retry_msg;
            } else if fresh_stoken.is_empty() {
                t_code = retry_code.or(t_code);
                t_msg = retry_msg.or(t_msg);
            }
        }
        if !fresh_stoken.is_empty() {
            let changed = fresh_stoken != stoken;
            let effective_pdir = if out.code == Some(41038) {
                "0"
            } else {
                share_pdir_fid.as_str()
            };
            stoken = fresh_stoken;
            rt.set_fresh_share_session(CloudProvider::Quark, &pwd_id, &stoken, None);
            if changed {
                out = execute_save(
                    rt,
                    &mut cookie,
                    &temp_dir_fid,
                    &pwd_id,
                    &stoken,
                    &fid,
                    &fid_token,
                    effective_pdir,
                    &file_name,
                )
                .await?;
            }
            if out.saved_fid.is_empty()
                && !is_quota_error(out.code, out.message.as_deref())
                && !is_cloud_share_dead(out.code, None, out.message.as_deref())
            {
                if let Some((nfid, ntk, npdir, is_owner)) = refresh_share_file_token(
                    rt,
                    &pwd_id,
                    &stoken,
                    &fid,
                    effective_pdir,
                    &file_name,
                    Some(&cookie),
                )
                .await
                {
                    if is_owner {
                        return resolve_owned_file_playback(rt, &nfid, &file_name, prefer_raw)
                            .await;
                    }
                    if ntk != fid_token || nfid != fid || npdir != share_pdir_fid || !changed {
                        fid = nfid;
                        fid_token = ntk;
                        share_pdir_fid = npdir;
                        out = execute_save(
                            rt,
                            &mut cookie,
                            &temp_dir_fid,
                            &pwd_id,
                            &stoken,
                            &fid,
                            &fid_token,
                            &share_pdir_fid,
                            &file_name,
                        )
                        .await?;
                        if out.saved_fid.is_empty()
                            && share_pdir_fid != "0"
                            && out.code == Some(41038)
                        {
                            share_pdir_fid = "0".to_string();
                            out = execute_save(
                                rt,
                                &mut cookie,
                                &temp_dir_fid,
                                &pwd_id,
                                &stoken,
                                &fid,
                                &fid_token,
                                "0",
                                &file_name,
                            )
                            .await?;
                        }
                    }
                }
            }
        } else if is_cloud_share_dead(t_code, None, t_msg.as_deref()) {
            return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
        } else {
            return Err(humanize_cloud_transfer_error(
                CloudProvider::Quark,
                t_code.or(out.code),
                t_msg.as_deref().or(out.message.as_deref()),
            ));
        }
    }

    if out.saved_fid.is_empty()
        && is_quota_error(out.code, out.message.as_deref())
        && temp_dir_fid != "0"
    {
        let _ = cleanup::cleanup_quark_temp_unlocked(rt, &HashSet::new()).await;
        out = execute_save(
            rt,
            &mut cookie,
            &temp_dir_fid,
            &pwd_id,
            &stoken,
            &fid,
            &fid_token,
            &share_pdir_fid,
            &file_name,
        )
        .await?;
    }

    if out.saved_fid.is_empty() {
        return Err(humanize_cloud_transfer_error(
            CloudProvider::Quark,
            out.code,
            out.message.as_deref(),
        ));
    }

    rt.clear_temp_deleted(CloudProvider::Quark, &out.saved_fid);
    if temp_dir_fid != "0" {
        rt.track_temp_file(TrackedTempFile {
            provider: CloudProvider::Quark,
            item_id: out.saved_fid.clone(),
            file_name: file_name.clone(),
            extra_drive_id: None,
            episode_url: proto_url.to_string(),
        });
    }

    let mut resolved_stream = match resolve_owned_file_playback(rt, &out.saved_fid, &file_name, prefer_raw).await {
        Ok(stream) => stream,
        Err(err @ AuvError::AuthRequired { .. }) => return Err(err),
        Err(first_err) if is_file_not_found_error(None, Some(&first_err.to_string())) => {
            // Brief upstream indexing delay immediately after fresh save: wait once and retry.
            tokio::time::sleep(Duration::from_millis(300)).await;
            let mut retry_fid = out.saved_fid.clone();
            if temp_dir_fid != "0" {
                if let Ok(items) = list_user_dir(rt, &temp_dir_fid, &cookie).await {
                    if let Some(hit) = items.iter().find(|it| {
                        !it.is_dir()
                            && it.file_name == file_name
                            && !rt.is_temp_recently_deleted(CloudProvider::Quark, &it.fid)
                    }) {
                        retry_fid = hit.fid.clone();
                    }
                }
            }
            if retry_fid != out.saved_fid && temp_dir_fid != "0" {
                rt.untrack_temp_item(CloudProvider::Quark, &out.saved_fid);
                rt.clear_temp_deleted(CloudProvider::Quark, &retry_fid);
                rt.track_temp_file(TrackedTempFile {
                    provider: CloudProvider::Quark,
                    item_id: retry_fid.clone(),
                    file_name: file_name.clone(),
                    extra_drive_id: None,
                    episode_url: proto_url.to_string(),
                });
            }
            resolve_owned_file_playback(rt, &retry_fid, &file_name, prefer_raw).await?
        }
        Err(err) => return Err(err),
    };

    resolved_stream.subtitles = resolve_quark_share_subtitles(
        rt,
        &mut cookie,
        &temp_dir_fid,
        &pwd_id,
        &stoken,
        &file_name,
        proto_url,
    )
    .await;
    Ok(resolved_stream)
}

async fn resolve_quark_share_subtitles(
    rt: &NetdiskRuntime,
    cookie: &mut String,
    temp_dir_fid: &str,
    pwd_id: &str,
    stoken: &str,
    video_file_name: &str,
    episode_url: &str,
) -> Vec<ExternalSubtitle> {
    if pwd_id.is_empty() || stoken.is_empty() || temp_dir_fid == "0" {
        return Vec::new();
    }
    let Some((video_count, candidates)) = rt.get_share_subtitles(CloudProvider::Quark, pwd_id)
    else {
        return Vec::new();
    };
    let matched = match_subtitles_for_video(&candidates, video_file_name, video_count);
    if matched.is_empty() {
        return Vec::new();
    }

    let existing = list_user_dir(rt, temp_dir_fid, cookie).await.unwrap_or_default();
    let mut ready_fids: Vec<(String, String)> = Vec::new();
    let mut to_save: Vec<&ShareSubtitleEntry> = Vec::new();

    for entry in matched {
        if let Some(hit) = existing.iter().find(|it| {
            !it.is_dir()
                && it.file_name == entry.file_name
                && !rt.is_temp_recently_deleted(CloudProvider::Quark, &it.fid)
        }) {
            ready_fids.push((hit.fid.clone(), entry.file_name.clone()));
            rt.track_temp_file(TrackedTempFile {
                provider: CloudProvider::Quark,
                item_id: hit.fid.clone(),
                file_name: entry.file_name.clone(),
                extra_drive_id: None,
                episode_url: episode_url.to_string(),
            });
        } else {
            to_save.push(entry);
        }
    }

    if !to_save.is_empty() {
        let fid_list: Vec<String> = to_save.iter().map(|e| e.file_id.clone()).collect();
        let fid_token_list: Vec<String> = to_save
            .iter()
            .map(|e| e.fid_token.clone().unwrap_or_default())
            .collect();
        let pdir_fid = to_save
            .first()
            .and_then(|e| e.pdir_fid.as_deref())
            .unwrap_or("0");
        let mut req = HttpRequest::post_json(
            format!("{}share/sharepage/save?pr=ucpro&fr=pc", QUARK_DRIVE_BASE),
            json!({
                "fid_list": fid_list,
                "fid_token_list": fid_token_list,
                "to_pdir_fid": temp_dir_fid,
                "pwd_id": pwd_id,
                "stoken": stoken,
                "pdir_fid": pdir_fid,
                "scene": "link",
            })
            .to_string(),
        );
        req.ua = Some(QUARK_CLIENT_UA.to_string());
        req.origin = Some(QUARK_ORIGIN.to_string());
        req.referer = Some(QUARK_REFERER.to_string());
        req.cookie = Some(cookie.clone());
        req.capture_cookies = true;
        req.timeout_ms = Some(2_500);
        if let Ok(res) = rt.transport.send(req).await {
            *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some(task_id) = val.pointer("/data/task_id").and_then(|v| v.as_str()) {
                for (retry, ms) in [80u64, 150, 250, 350, 450].iter().enumerate() {
                    tokio::time::sleep(Duration::from_millis(*ms)).await;
                    let mut u = Url::parse(&format!("{}task", QUARK_DRIVE_BASE)).unwrap();
                    u.query_pairs_mut()
                        .append_pair("pr", "ucpro")
                        .append_pair("fr", "pc")
                        .append_pair("task_id", task_id)
                        .append_pair("retry_index", &retry.to_string());
                    let mut t_req = HttpRequest::get(u.to_string());
                    t_req.ua = Some(QUARK_CLIENT_UA.to_string());
                    t_req.origin = Some(QUARK_ORIGIN.to_string());
                    t_req.referer = Some(QUARK_REFERER.to_string());
                    t_req.cookie = Some(cookie.clone());
                    t_req.capture_cookies = true;
                    t_req.timeout_ms = Some(3_000);
                    let Ok(t_res) = rt.transport.send(t_req).await else {
                        break;
                    };
                    *cookie =
                        rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &t_res.set_cookies);
                    let tv: Value = t_res.json().unwrap_or(Value::Null);
                    let st = tv.pointer("/data/status").and_then(|v| v.as_i64());
                    if st == Some(2) {
                        if let Some(arr) = tv
                            .pointer("/data/save_as/save_as_top_fids")
                            .and_then(|v| v.as_array())
                        {
                            for (idx, fid_val) in arr.iter().enumerate() {
                                if let (Some(saved), Some(entry)) =
                                    (fid_val.as_str().filter(|s| !s.is_empty()), to_save.get(idx))
                                {
                                    rt.clear_temp_deleted(CloudProvider::Quark, saved);
                                    rt.track_temp_file(TrackedTempFile {
                                        provider: CloudProvider::Quark,
                                        item_id: saved.to_string(),
                                        file_name: entry.file_name.clone(),
                                        extra_drive_id: None,
                                        episode_url: episode_url.to_string(),
                                    });
                                    ready_fids.push((saved.to_string(), entry.file_name.clone()));
                                }
                            }
                        }
                        break;
                    }
                    if st == Some(3) {
                        break;
                    }
                }
            }
        }
    }

    if ready_fids.is_empty() {
        return Vec::new();
    }

    let fids_only: Vec<String> = ready_fids.iter().map(|(f, _)| f.clone()).collect();
    let mut dl_req = HttpRequest::post_json(
        format!("{}file/download?pr=ucpro&fr=pc", QUARK_DRIVE_BASE),
        json!({ "fids": fids_only }).to_string(),
    );
    dl_req.ua = Some(QUARK_CLIENT_UA_2520.to_string());
    dl_req.origin = Some(QUARK_ORIGIN.to_string());
    dl_req.referer = Some(QUARK_REFERER.to_string());
    dl_req.cookie = Some(cookie.clone());
    dl_req.capture_cookies = true;
    dl_req.timeout_ms = Some(4_500);
    let Ok(dl_res) = rt.transport.send(dl_req).await else {
        return Vec::new();
    };
    *cookie = rt.sync_rotated_cookie(CloudProvider::Quark, cookie, &dl_res.set_cookies);
    let dl_val: Value = dl_res.json().unwrap_or(Value::Null);
    let Some(items) = dl_val.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let ck = compact_cookie_for_url(cookie);
    let mut name_by_fid: HashMap<String, String> = ready_fids.into_iter().collect();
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
                ua: Some(QUARK_CLIENT_UA_2520.to_string()),
                referer: Some(QUARK_REFERER.to_string()),
                cookie: Some(ck.clone()),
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
