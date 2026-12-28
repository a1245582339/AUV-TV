use super::{
    cleanup, dedupe_external_subtitles, extras_dir_re, extract_ali_share_id, format_episode_label,
    format_subtitle_display_name, infer_subtitle_format, infer_subtitle_lang, is_cloud_share_dead,
    is_cloud_share_token_expired, match_subtitles_for_video, sort_share_files, subtitle_ext_re,
    url_dec, url_enc, video_ext_re, AliSession, NetdiskRuntime, ShareListOutcome,
    ShareSubtitleEntry, TrackedTempFile, ALI_API_HOSTS, ALI_ORIGIN, BROWSER_HTML_UA,
    CLOUD_TEMP_DIR_NAME,
};
use crate::error::{AuvError, AuvResult};
use crate::http::HttpRequest;
use crate::model::{CloudFileItem, CloudProvider, ExternalSubtitle, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

async fn request_share_token(
    rt: &NetdiskRuntime,
    share_id: &str,
    share_pwd: &str,
) -> (String, &'static str, bool) {
    let mut dead = false;
    for &host in ALI_API_HOSTS {
        let mut req = HttpRequest::post_json(
            format!("{}/v2/share_link/get_share_token", host),
            json!({ "share_id": share_id, "share_pwd": share_pwd }).to_string(),
        );
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.origin = Some(ALI_ORIGIN.to_string());
        req.referer = Some(format!("{}/", ALI_ORIGIN));
        if let Ok(res) = rt.transport.send(req).await {
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some(tok) = val.get("share_token").and_then(|v| v.as_str()) {
                if !tok.is_empty() {
                    return (tok.to_string(), host, false);
                }
            }
            if is_cloud_share_dead(
                None,
                val.get("code").and_then(|v| v.as_str()),
                val.get("message").and_then(|v| v.as_str()),
            ) {
                dead = true;
            }
        }
    }
    (String::new(), ALI_API_HOSTS[0], dead)
}

async fn get_authed_session(rt: &NetdiskRuntime, refresh_token: &str) -> AuvResult<AliSession> {
    let key: String = refresh_token.chars().take(32).collect();
    if let Ok(g) = rt.ali_session_cache.lock() {
        if let Some(hit) = g.get(&key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.clone());
            }
        }
    }
    let mut req = HttpRequest::post_json(
        "https://auth.aliyundrive.com/v2/account/token",
        json!({ "grant_type": "refresh_token", "refresh_token": refresh_token }).to_string(),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    let Some(access_token) = val.get("access_token").and_then(|v| v.as_str()) else {
        return Err(AuvError::auth_required(
            CloudProvider::Ali,
            val.get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("阿里云盘登录已过期，请重新扫码登录"),
        ));
    };
    if let Some(new_rt) = val.get("refresh_token").and_then(|v| v.as_str()) {
        if !new_rt.is_empty() && new_rt != refresh_token {
            rt.update_credentials(|c| c.ali_refresh_token = new_rt.to_string());
        }
    }
    let default_drive_id = val
        .get("default_drive_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let resource_drive_id = val
        .get("resource_drive_id")
        .and_then(|v| v.as_str())
        .unwrap_or(&default_drive_id)
        .to_string();
    let session = AliSession {
        access_token: access_token.to_string(),
        default_drive_id,
        resource_drive_id,
        expires_at: Instant::now() + Duration::from_secs(10 * 60),
    };
    if let Ok(mut g) = rt.ali_session_cache.lock() {
        g.insert(key, session.clone());
    }
    Ok(session)
}

pub(crate) async fn get_authed_session_public(
    rt: &NetdiskRuntime,
    refresh_token: &str,
) -> AuvResult<AliSession> {
    get_authed_session(rt, refresh_token).await
}

pub(crate) async fn list_drive_dir(
    rt: &NetdiskRuntime,
    access_token: &str,
    drive_id: &str,
    parent_file_id: &str,
) -> AuvResult<Vec<(String, String)>> {
    let mut req = HttpRequest::post_json(
        format!("{}/adrive/v3/file/list", ALI_API_HOSTS[1]),
        json!({
            "drive_id": drive_id,
            "parent_file_id": parent_file_id,
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        })
        .to_string(),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some(ALI_ORIGIN.to_string());
    req.referer = Some(format!("{}/", ALI_ORIGIN));
    req.extra_headers.insert(
        "Authorization".to_string(),
        format!("Bearer {}", access_token),
    );
    let res = rt.transport.send(req).await?;
    if res.status == 401 {
        return Err(AuvError::auth_required(
            CloudProvider::Ali,
            "阿里云盘登录已过期，请重新扫码登录",
        ));
    }
    let val: Value = res.json().unwrap_or(Value::Null);
    Ok(val
        .get("items")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let fid = it.get("file_id")?.as_str()?.to_string();
                    let name = it.get("name")?.as_str()?.to_string();
                    Some((fid, name))
                })
                .collect()
        })
        .unwrap_or_default())
}

pub(crate) async fn find_existing_temp_dir(
    rt: &NetdiskRuntime,
    access_token: &str,
    drive_id: &str,
) -> AuvResult<Option<String>> {
    let mut req = HttpRequest::post_json(
        format!("{}/adrive/v3/file/list", ALI_API_HOSTS[1]),
        json!({
            "drive_id": drive_id,
            "parent_file_id": "root",
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        })
        .to_string(),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some(ALI_ORIGIN.to_string());
    req.referer = Some(format!("{}/", ALI_ORIGIN));
    req.extra_headers.insert(
        "Authorization".to_string(),
        format!("Bearer {}", access_token),
    );
    let res = rt.transport.send(req).await?;
    if res.status == 401 {
        return Err(AuvError::auth_required(
            CloudProvider::Ali,
            "阿里云盘登录已过期，请重新扫码登录",
        ));
    }
    let val: Value = res.json().unwrap_or(Value::Null);
    Ok(val
        .get("items")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter().find_map(|it| {
                if it.get("type").and_then(|v| v.as_str()) == Some("folder")
                    && it.get("name").and_then(|v| v.as_str()) == Some(CLOUD_TEMP_DIR_NAME)
                {
                    it.get("file_id").and_then(|v| v.as_str()).map(|s| s.to_string())
                } else {
                    None
                }
            })
        }))
}

pub async fn list_share_episodes_outcome(
    rt: &NetdiskRuntime,
    share_url: &str,
) -> AuvResult<ShareListOutcome> {
    let Some((share_id, share_pwd)) = extract_ali_share_id(share_url) else {
        return Ok(ShareListOutcome::default());
    };
    rt.remember_passcode(CloudProvider::Ali, &share_id, &share_pwd);
    let authed = !rt.credentials().ali_refresh_token.trim().is_empty();
    let (share_token, host, dead) = request_share_token(rt, &share_id, &share_pwd).await;
    if share_token.is_empty() {
        return Ok(ShareListOutcome {
            episodes: Vec::new(),
            share_dead: dead,
            auth_required: !dead && !authed,
        });
    }
    rt.set_fresh_share_session(CloudProvider::Ali, &share_id, &share_token, None);

    let list_url = format!("{}/adrive/v3/file/list_by_share", host);
    let mut collected: HashMap<String, (String, String, u64, String)> = HashMap::new();
    let mut subtitles_collected: HashMap<String, ShareSubtitleEntry> = HashMap::new();
    let mut parents = vec![("root".to_string(), String::new())];
    for _ in 0..4 {
        if parents.is_empty() {
            break;
        }
        let batch: Vec<(String, String)> = parents.drain(..).take(8).collect();
        let mut next = Vec::new();
        for (pid, label) in batch {
            let mut req = HttpRequest::post_json(
                list_url.clone(),
                json!({
                    "share_id": share_id,
                    "parent_file_id": pid,
                    "limit": 100,
                    "order_by": "name",
                    "order_direction": "ASC",
                })
                .to_string(),
            );
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.origin = Some(ALI_ORIGIN.to_string());
            req.referer = Some(format!("{}/", ALI_ORIGIN));
            req.extra_headers
                .insert("x-share-token".to_string(), share_token.clone());
            let Ok(res) = rt.transport.send(req).await else {
                continue;
            };
            let val: Value = res.json().unwrap_or(Value::Null);
            for item in val
                .get("items")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
            {
                let fid = item.get("file_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if kind == "folder" {
                    if !extras_dir_re().is_match(name.trim()) {
                        next.push((fid, name));
                    }
                } else if kind == "file" && video_ext_re().is_match(&name) {
                    let size = item.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    collected.insert(fid.clone(), (fid, name, size, label.clone()));
                } else if kind == "file" && subtitle_ext_re().is_match(&name) {
                    let size = item.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    subtitles_collected.insert(
                        fid.clone(),
                        ShareSubtitleEntry {
                            file_id: fid,
                            file_name: name,
                            fid_token: None,
                            pdir_fid: Some(pid.clone()),
                            folder_label: label.clone(),
                            extra_s3: None,
                            extra_etag: None,
                            size,
                        },
                    );
                }
            }
        }
        parents = next;
    }

    let mut list: Vec<(String, String, u64, String)> = collected.into_values().collect();
    sort_share_files(&mut list, |(_, n, _, _)| n.as_str());
    let total = list.len();
    rt.set_share_subtitles(
        CloudProvider::Ali,
        &share_id,
        total,
        subtitles_collected.into_values().collect(),
    );
    let episodes: Vec<VodEpisode> = list
        .into_iter()
        .enumerate()
        .map(|(idx, (fid, fname, size, flabel))| {
            let (name, sub_label) = format_episode_label(&fname, &flabel, size, total, idx);
            VodEpisode {
                name,
                sub_label,
                url: format!(
                    "nd:ali:file:{}:{}:{}:{}",
                    share_id,
                    url_enc(&share_token),
                    fid,
                    url_enc(&fname)
                ),
                is_4k: fname.to_lowercase().contains("4k") || size > 2_200_000_000,
                is_mkv: fname.to_ascii_lowercase().ends_with(".mkv"),
                is_magnet: false,
                netdisk_type: Some(CloudProvider::Ali),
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

pub async fn list_owned_cloud_dir(
    rt: &NetdiskRuntime,
    parent_file_id: &str,
) -> AuvResult<Vec<CloudFileItem>> {
    let refresh_token = rt.credentials().ali_refresh_token;
    if refresh_token.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Ali, "请先登录阿里云盘"));
    }
    let session = get_authed_session(rt, &refresh_token).await?;
    let drive_id = if session.resource_drive_id.is_empty() {
        session.default_drive_id.clone()
    } else {
        session.resource_drive_id.clone()
    };
    let pid = if parent_file_id.trim().is_empty() || parent_file_id == "0" {
        "root"
    } else {
        parent_file_id
    };
    let mut req = HttpRequest::post_json(
        format!("{}/adrive/v3/file/list", ALI_API_HOSTS[1]),
        json!({
            "drive_id": drive_id,
            "parent_file_id": pid,
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        })
        .to_string(),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some(ALI_ORIGIN.to_string());
    req.referer = Some(format!("{}/", ALI_ORIGIN));
    req.extra_headers.insert(
        "Authorization".to_string(),
        format!("Bearer {}", session.access_token),
    );
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    Ok(val
        .get("items")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let fid = it.get("file_id")?.as_str()?.to_string();
                    let name = it.get("name")?.as_str()?.to_string();
                    let is_dir = it.get("type").and_then(|v| v.as_str()) == Some("folder");
                    let play_url = if !is_dir && video_ext_re().is_match(&name) {
                        Some(format!("nd:ali:direct:{}:{}:{}", drive_id, fid, url_enc(&name)))
                    } else {
                        None
                    };
                    Some(CloudFileItem {
                        fid,
                        file_name: name,
                        is_dir,
                        size_bytes: it.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                        updated_at_ms: 0,
                        extra_id: Some(drive_id.clone()),
                        play_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

fn pick_best_transcode(val: &Value) -> Option<(String, String)> {
    let tasks = val
        .pointer("/video_preview_play_info/live_transcoding_task_list")
        .and_then(|v| v.as_array())?;
    let rank = ["QHD", "FHD", "HD", "SD", "LD"];
    let mut best: Option<(usize, String, String)> = None;
    for t in tasks {
        let Some(u) = t.get("url").and_then(|v| v.as_str()) else {
            continue;
        };
        if u.is_empty() {
            continue;
        }
        let st = t.get("status").and_then(|v| v.as_str()).unwrap_or("finished");
        if st != "finished" {
            continue;
        }
        let tid = t
            .get("template_id")
            .and_then(|v| v.as_str())
            .unwrap_or("HD")
            .to_ascii_uppercase();
        let r = rank.iter().position(|x| *x == tid).unwrap_or(99);
        let label = match tid.as_str() {
            "QHD" => "2K",
            "FHD" => "1080P",
            "HD" => "720P",
            "SD" => "540P",
            "LD" => "360P",
            other => other,
        };
        if best.as_ref().map(|b| r < b.0).unwrap_or(true) {
            best = Some((r, u.to_string(), label.to_string()));
        }
    }
    best.map(|(_, u, l)| (u, l))
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
    prefer_raw_hint: bool,
) -> AuvResult<ResolvedStream> {
    let refresh_token = rt.credentials().ali_refresh_token;
    if refresh_token.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Ali, "请先登录阿里云盘"));
    }
    let session = get_authed_session(rt, &refresh_token).await?;

    let prefer_raw = if proto_url.starts_with("nd:ali:raw:") {
        true
    } else if proto_url.starts_with("nd:ali:hls:") || proto_url.starts_with("nd:ali:directhls:") {
        false
    } else {
        prefer_raw_hint
    };

    if proto_url.starts_with("nd:ali:share:") {
        let share_url = url_dec(&proto_url["nd:ali:share:".len()..]);
        let outcome = list_share_episodes_outcome(rt, &share_url).await?;
        if outcome.share_dead {
            return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
        }
        if let Some(first) = outcome.episodes.first() {
            let resolved = Box::pin(resolve_play_playback(rt, &first.url, prefer_raw)).await?;
            rt.alias_tracked_temp_episode(&first.url, proto_url);
            return Ok(resolved);
        }
        return Err(AuvError::ShareDead("该阿里云盘分享未找到可播视频，请切换其他线路".into()));
    }

    if proto_url.starts_with("nd:ali:direct:") || proto_url.starts_with("nd:ali:directhls:") {
        let body = proto_url
            .strip_prefix("nd:ali:directhls:")
            .or_else(|| proto_url.strip_prefix("nd:ali:direct:"))
            .unwrap_or("");
        let parts: Vec<&str> = body.split(':').collect();
        let drive_id = parts.first().copied().filter(|s| !s.is_empty()).unwrap_or(&session.resource_drive_id);
        let file_id = parts.get(1).copied().unwrap_or("");
        let file_name = url_dec(parts.get(2).copied().unwrap_or("video.mp4"));

        if prefer_raw {
            let mut dl_req = HttpRequest::post_json(
                format!("{}/v2/file/get_download_url", ALI_API_HOSTS[1]),
                json!({
                    "drive_id": drive_id,
                    "file_id": file_id,
                    "expire_sec": 14400,
                })
                .to_string(),
            );
            dl_req.ua = Some(BROWSER_HTML_UA.to_string());
            dl_req.origin = Some(ALI_ORIGIN.to_string());
            dl_req.referer = Some(format!("{}/", ALI_ORIGIN));
            dl_req
                .extra_headers
                .insert("Authorization".into(), format!("Bearer {}", session.access_token));
            if let Ok(res) = rt.transport.send(dl_req).await {
                if res.status == 401 {
                    return Err(AuvError::auth_required(
                        CloudProvider::Ali,
                        "阿里云盘登录已过期，请重新扫码登录",
                    ));
                }
                let val: Value = res.json().unwrap_or(Value::Null);
                if let Some(dl) = val.get("url").or_else(|| val.get("download_url")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".into(), BROWSER_HTML_UA.into());
                    headers.insert("Referer".into(), format!("{}/", ALI_ORIGIN));
                    return Ok(ResolvedStream {
                        stream_url: rt.proxied_media_url(
                            dl,
                            &ProxyUrlOptions {
                                ua: Some(BROWSER_HTML_UA.to_string()),
                                referer: Some(format!("{}/", ALI_ORIGIN)),
                                is_media_stream: true,
                                is_cloud_netdisk: true,
                                ..Default::default()
                            },
                        ),
                        raw_url: dl.to_string(),
                        upstream_host: "阿狸云盘".to_string(),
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

        let mut req = HttpRequest::post_json(
            format!("{}/v2/file/get_video_preview_play_info", ALI_API_HOSTS[1]),
            json!({
                "drive_id": drive_id,
                "file_id": file_id,
                "category": "live_transcoding",
                "get_subtitle_info": true,
                "template_id": "",
                "url_expire_sec": 14400,
            })
            .to_string(),
        );
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.referer = Some(format!("{}/", ALI_ORIGIN));
        req.extra_headers.insert("Authorization".into(), format!("Bearer {}", session.access_token));
        if let Ok(res) = rt.transport.send(req).await {
            if res.status == 401 {
                return Err(AuvError::auth_required(
                    CloudProvider::Ali,
                    "阿里云盘登录已过期，请重新扫码登录",
                ));
            }
            let preview_val = res.json().unwrap_or(Value::Null);
            if let Some((u, label)) = pick_best_transcode(&preview_val) {
                let preview_subs = extract_ali_preview_subtitles(rt, &preview_val);
                return Ok(ResolvedStream {
                    stream_url: rt.proxied_media_url(
                        &u,
                        &ProxyUrlOptions {
                            ua: Some(BROWSER_HTML_UA.to_string()),
                            referer: Some(format!("{}/", ALI_ORIGIN)),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    ),
                    raw_url: u,
                    upstream_host: "阿狸云盘".to_string(),
                    format: "hls".to_string(),
                    resolution_label: Some(label),
                    headers: HashMap::new(),
                    subtitles: preview_subs,
                });
            }
        }
        return Err(AuvError::Other(format!("无法获取阿里云盘播放流 ({})", file_name)));
    }

    let body = proto_url
        .strip_prefix("nd:ali:hls:")
        .or_else(|| proto_url.strip_prefix("nd:ali:raw:"))
        .or_else(|| proto_url.strip_prefix("nd:ali:file:"))
        .unwrap_or(proto_url);
    let parts: Vec<&str> = body.split(':').collect();
    let share_id = parts.first().copied().unwrap_or("").to_string();
    let mut share_token = url_dec(parts.get(1).copied().unwrap_or(""));
    let file_id = parts.get(2).copied().unwrap_or("").to_string();
    let file_name = url_dec(parts.get(3).copied().unwrap_or("video.mp4"));

    if let Some(cached) = rt.get_fresh_share_session(CloudProvider::Ali, &share_id) {
        if !cached.stoken.is_empty() {
            share_token = cached.stoken;
        }
    }

    let mut refreshed_once = false;
    let mut share_dead = false;

    async fn share_post(
        rt: &NetdiskRuntime,
        endpoint: &str,
        body: Value,
        access_token: &str,
        share_id: &str,
        share_token: &mut String,
        refreshed_once: &mut bool,
        share_dead: &mut bool,
    ) -> Option<Value> {
        for attempt in 0..2 {
            let mut req = HttpRequest::post_json(endpoint, body.to_string());
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.origin = Some(ALI_ORIGIN.to_string());
            req.referer = Some(format!("{}/", ALI_ORIGIN));
            req.extra_headers
                .insert("Authorization".into(), format!("Bearer {}", access_token));
            req.extra_headers
                .insert("x-share-token".into(), share_token.clone());
            let Ok(res) = rt.transport.send(req).await else {
                return None;
            };
            let val: Value = res.json().unwrap_or(Value::Null);
            if res.is_ok() {
                return Some(val);
            }
            let code_s = val.get("code").and_then(|v| v.as_str());
            let msg_s = val.get("message").and_then(|v| v.as_str());
            if is_cloud_share_dead(None, code_s, msg_s) {
                *share_dead = true;
                return None;
            }
            if attempt == 0 && !*refreshed_once && is_cloud_share_token_expired(None, code_s, msg_s) {
                *refreshed_once = true;
                let pass = rt.get_passcode(CloudProvider::Ali, share_id);
                let (ntok, _, dead) = request_share_token(rt, share_id, &pass).await;
                if !ntok.is_empty() {
                    *share_token = ntok;
                    rt.set_fresh_share_session(CloudProvider::Ali, share_id, share_token, None);
                    continue;
                } else if dead {
                    *share_dead = true;
                }
            }
            return None;
        }
        None
    }

    if prefer_raw {
        if let Some(val) = share_post(
            rt,
            &format!("{}/v2/file/get_share_link_download_url", ALI_API_HOSTS[0]),
            json!({ "share_id": share_id, "file_id": file_id, "expire_sec": 14400 }),
            &session.access_token,
            &share_id,
            &mut share_token,
            &mut refreshed_once,
            &mut share_dead,
        )
        .await
        {
            if let Some(dl) = val
                .get("download_url")
                .or_else(|| val.get("url"))
                .and_then(|v| v.as_str())
            {
                if !dl.is_empty() {
                    let proxied = rt.proxied_media_url(
                        dl,
                        &ProxyUrlOptions {
                            ua: Some(BROWSER_HTML_UA.to_string()),
                            referer: Some(format!("{}/", ALI_ORIGIN)),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    );
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".into(), BROWSER_HTML_UA.into());
                    headers.insert("Referer".into(), format!("{}/", ALI_ORIGIN));
                    let share_subs = resolve_ali_share_subtitles(
                        rt,
                        &session.access_token,
                        &share_id,
                        &mut share_token,
                        &file_name,
                        &mut refreshed_once,
                        &mut share_dead,
                    )
                    .await;
                    return Ok(ResolvedStream {
                        stream_url: proxied,
                        raw_url: dl.to_string(),
                        upstream_host: "阿狸云盘".to_string(),
                        format: if file_name.to_ascii_lowercase().ends_with(".mkv") {
                            "mkv".to_string()
                        } else {
                            "mp4".to_string()
                        },
                        resolution_label: Some("原画".to_string()),
                        headers,
                        subtitles: share_subs,
                    });
                }
            }
        }
        if share_dead {
            return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
        }
        return Err(AuvError::Other("无法获取阿里云盘原画直链，请重试或切换线路".into()));
    }

    for &host in [ALI_API_HOSTS[1], ALI_API_HOSTS[0]].iter() {
        if let Some(val) = share_post(
            rt,
            &format!("{}/v2/file/get_share_link_video_preview_play_info", host),
            json!({
                "share_id": share_id,
                "file_id": file_id,
                "category": "live_transcoding",
                "get_subtitle_info": true,
                "template_id": "",
                "url_expire_sec": 14400,
            }),
            &session.access_token,
            &share_id,
            &mut share_token,
            &mut refreshed_once,
            &mut share_dead,
        )
        .await
        {
            if let Some((u, label)) = pick_best_transcode(&val) {
                let mut subs = extract_ali_preview_subtitles(rt, &val);
                let share_subs = resolve_ali_share_subtitles(
                    rt,
                    &session.access_token,
                    &share_id,
                    &mut share_token,
                    &file_name,
                    &mut refreshed_once,
                    &mut share_dead,
                )
                .await;
                subs.extend(share_subs);
                return Ok(ResolvedStream {
                    stream_url: rt.proxied_media_url(
                        &u,
                        &ProxyUrlOptions {
                            ua: Some(BROWSER_HTML_UA.to_string()),
                            referer: Some(format!("{}/", ALI_ORIGIN)),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    ),
                    raw_url: u,
                    upstream_host: "阿狸云盘".to_string(),
                    format: "hls".to_string(),
                    resolution_label: Some(label),
                    headers: HashMap::new(),
                    subtitles: dedupe_external_subtitles(subs),
                });
            }
        }
    }

    // Fallback copy to own drive TVBox缓存 folder (used when direct share download/preview fails)
    let drive_id = if session.resource_drive_id.is_empty() {
        session.default_drive_id.clone()
    } else {
        session.resource_drive_id.clone()
    };
    if !drive_id.is_empty() {
        let temp_lock = rt.temp_op_lock(CloudProvider::Ali);
        let _temp_guard = temp_lock.lock().await;
        let mut temp_id = find_existing_temp_dir(rt, &session.access_token, &drive_id)
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        if temp_id.is_empty() {
            let mut create_req = HttpRequest::post_json(
                format!("{}/adrive/v2/file/createWithFolders", ALI_API_HOSTS[1]),
                json!({
                    "drive_id": drive_id,
                    "parent_file_id": "root",
                    "name": CLOUD_TEMP_DIR_NAME,
                    "type": "folder",
                    "check_name_mode": "refuse",
                })
                .to_string(),
            );
            create_req.ua = Some(BROWSER_HTML_UA.to_string());
            create_req
                .extra_headers
                .insert("Authorization".into(), format!("Bearer {}", session.access_token));
            temp_id = rt
                .transport
                .send(create_req)
                .await
                .ok()
                .and_then(|r| r.json::<Value>().ok())
                .and_then(|v| v.get("file_id").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| "root".to_string());
        }

        let mut cp_opt = share_post(
            rt,
            &format!("{}/adrive/v2/file/copy", ALI_API_HOSTS[1]),
            json!({
                "file_id": file_id,
                "share_id": share_id,
                "auto_rename": true,
                "to_parent_file_id": temp_id,
                "to_drive_id": drive_id,
            }),
            &session.access_token,
            &share_id,
            &mut share_token,
            &mut refreshed_once,
            &mut share_dead,
        )
        .await;
        if cp_opt.is_none() && !share_dead && temp_id != "root" {
            // If copy failed possibly due to quota exhaustion, purge TVBox缓存 and retry once
            let _ = cleanup::cleanup_ali_temp_unlocked(rt, &std::collections::HashSet::new()).await;
            cp_opt = share_post(
                rt,
                &format!("{}/adrive/v2/file/copy", ALI_API_HOSTS[1]),
                json!({
                    "file_id": file_id,
                    "share_id": share_id,
                    "auto_rename": true,
                    "to_parent_file_id": temp_id,
                    "to_drive_id": drive_id,
                }),
                &session.access_token,
                &share_id,
                &mut share_token,
                &mut refreshed_once,
                &mut share_dead,
            )
            .await;
        }
        if let Some(cp_val) = cp_opt {
            if let Some(saved_id) = cp_val.get("file_id").and_then(|v| v.as_str()) {
                if temp_id != "root" {
                    rt.track_temp_file(TrackedTempFile {
                        provider: CloudProvider::Ali,
                        item_id: saved_id.to_string(),
                        file_name: file_name.clone(),
                        extra_drive_id: Some(drive_id.clone()),
                        episode_url: proto_url.to_string(),
                    });
                }
                let direct_proto = if prefer_raw {
                    format!("nd:ali:direct:{}:{}:{}", drive_id, saved_id, url_enc(&file_name))
                } else {
                    format!("nd:ali:directhls:{}:{}:{}", drive_id, saved_id, url_enc(&file_name))
                };
                let mut resolved =
                    Box::pin(resolve_play_playback(rt, &direct_proto, prefer_raw)).await?;
                let share_subs = resolve_ali_share_subtitles(
                    rt,
                    &session.access_token,
                    &share_id,
                    &mut share_token,
                    &file_name,
                    &mut refreshed_once,
                    &mut share_dead,
                )
                .await;
                if !share_subs.is_empty() {
                    resolved.subtitles.extend(share_subs);
                    resolved.subtitles = dedupe_external_subtitles(resolved.subtitles);
                }
                return Ok(resolved);
            }
        }
    }

    if share_dead {
        return Err(AuvError::ShareDead("该分享链接已失效，请切换其他线路".into()));
    }
    Err(AuvError::Other("无法获取阿里云盘播放流，请重试或切换线路".into()))
}

pub(crate) fn extract_ali_preview_subtitles(
    rt: &NetdiskRuntime,
    val: &Value,
) -> Vec<ExternalSubtitle> {
    let Some(list) = val
        .pointer("/video_preview_play_info/live_transcoding_subtitle_task_list")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in list {
        let status = item.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if !status.is_empty() && !status.eq_ignore_ascii_case("finished") {
            continue;
        }
        let Some(url) = item.get("url").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
            continue;
        };
        let lang = item
            .get("language")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let format = infer_subtitle_format(url, Some("vtt")).or_else(|| Some("vtt".to_string()));
        let name = format_subtitle_display_name("", lang.as_deref(), format.as_deref());
        let proxied = rt.proxied_media_url(
            url,
            &ProxyUrlOptions {
                ua: Some(BROWSER_HTML_UA.to_string()),
                referer: Some(format!("{}/", ALI_ORIGIN)),
                is_media_stream: false,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        out.push(ExternalSubtitle {
            url: proxied,
            name,
            lang,
            format,
        });
    }
    dedupe_external_subtitles(out)
}

async fn resolve_ali_share_subtitles(
    rt: &NetdiskRuntime,
    access_token: &str,
    share_id: &str,
    share_token: &mut String,
    video_file_name: &str,
    refreshed_once: &mut bool,
    share_dead: &mut bool,
) -> Vec<ExternalSubtitle> {
    let Some((video_count, candidates)) = rt.get_share_subtitles(CloudProvider::Ali, share_id)
    else {
        return Vec::new();
    };
    let matched = match_subtitles_for_video(&candidates, video_file_name, video_count);
    if matched.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for entry in matched {
        let mut req = HttpRequest::post_json(
            format!("{}/v2/file/get_share_link_download_url", ALI_API_HOSTS[0]),
            json!({ "share_id": share_id, "file_id": entry.file_id, "expire_sec": 14400 })
                .to_string(),
        );
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.origin = Some(ALI_ORIGIN.to_string());
        req.referer = Some(format!("{}/", ALI_ORIGIN));
        req.extra_headers
            .insert("Authorization".into(), format!("Bearer {}", access_token));
        req.extra_headers
            .insert("x-share-token".into(), share_token.clone());
        req.timeout_ms = Some(4_000);
        let Ok(res) = rt.transport.send(req).await else {
            continue;
        };
        let val: Value = res.json().unwrap_or(Value::Null);
        if !res.is_ok() {
            let code_s = val.get("code").and_then(|v| v.as_str());
            let msg_s = val.get("message").and_then(|v| v.as_str());
            if is_cloud_share_dead(None, code_s, msg_s) {
                *share_dead = true;
                break;
            }
            if !*refreshed_once && is_cloud_share_token_expired(None, code_s, msg_s) {
                *refreshed_once = true;
                let pass = rt.get_passcode(CloudProvider::Ali, share_id);
                let (ntok, _, _) = request_share_token(rt, share_id, &pass).await;
                if !ntok.is_empty() {
                    *share_token = ntok;
                    rt.set_fresh_share_session(CloudProvider::Ali, share_id, share_token, None);
                }
            }
            continue;
        }
        let Some(dl) = val
            .get("download_url")
            .or_else(|| val.get("url"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let format = infer_subtitle_format(&entry.file_name, None);
        let lang = infer_subtitle_lang(&entry.file_name);
        let proxied = rt.proxied_media_url(
            dl,
            &ProxyUrlOptions {
                ua: Some(BROWSER_HTML_UA.to_string()),
                referer: Some(format!("{}/", ALI_ORIGIN)),
                is_media_stream: false,
                is_cloud_netdisk: true,
                ..Default::default()
            },
        );
        out.push(ExternalSubtitle {
            url: proxied,
            name: format_subtitle_display_name(&entry.file_name, lang.as_deref(), format.as_deref()),
            lang,
            format,
        });
    }
    dedupe_external_subtitles(out)
}
