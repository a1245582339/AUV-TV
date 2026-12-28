use super::{
    dedupe_external_subtitles, extras_dir_re, extract_pan123_share_key, format_episode_label,
    format_subtitle_display_name, infer_subtitle_format, infer_subtitle_lang, is_cloud_share_dead,
    is_upstream_auth_failure, match_subtitles_for_video, sort_share_files, subtitle_ext_re,
    url_dec, url_enc, video_ext_re, NetdiskRuntime, ShareListOutcome, ShareSubtitleEntry,
    BROWSER_HTML_UA, PAN123_API_HOSTS, PAN123_ORIGIN,
};
use crate::error::{AuvError, AuvResult};
use crate::http::HttpRequest;
use crate::model::{CloudProvider, ExternalSubtitle, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use serde_json::{json, Value};
use std::collections::HashMap;
use url::Url;

pub async fn list_share_episodes_outcome(
    rt: &NetdiskRuntime,
    share_url: &str,
) -> AuvResult<ShareListOutcome> {
    let Some((share_key, share_pwd)) = extract_pan123_share_key(share_url) else {
        return Ok(ShareListOutcome::default());
    };
    let authed = !rt.credentials().pan123_token.trim().is_empty();
    let mut collected: HashMap<String, (String, String, String, u64, String, String)> =
        HashMap::new();
    let mut subtitles_collected: HashMap<String, ShareSubtitleEntry> = HashMap::new();
    let mut saw_dead = false;
    let mut saw_auth = false;

    for &host in PAN123_API_HOSTS {
        let mut parents = vec![("0".to_string(), String::new())];
        for _ in 0..4 {
            if parents.is_empty() {
                break;
            }
            let batch: Vec<(String, String)> = parents.drain(..).take(8).collect();
            let mut next = Vec::new();
            for (pid, label) in batch {
                let Ok(mut u) = Url::parse(&format!("{}/b/api/share/get", host)) else {
                    continue;
                };
                u.query_pairs_mut()
                    .append_pair("limit", "100")
                    .append_pair("next", "1")
                    .append_pair("orderBy", "file_name")
                    .append_pair("orderDirection", "asc")
                    .append_pair("shareKey", &share_key)
                    .append_pair("SharePwd", &share_pwd)
                    .append_pair("ParentFileId", &pid)
                    .append_pair("Page", "1");
                let mut req = HttpRequest::get(u.to_string());
                req.ua = Some(BROWSER_HTML_UA.to_string());
                req.referer = Some(format!("{}/", PAN123_ORIGIN));
                req.extra_headers.insert("platform".into(), "web".into());
                req.extra_headers.insert("App-Version".into(), "3".into());
                let Ok(res) = rt.transport.send(req).await else {
                    continue;
                };
                let val: Value = res.json().unwrap_or(Value::Null);
                let code = val.get("code").and_then(|v| v.as_i64());
                let msg = val.get("message").and_then(|v| v.as_str());
                if is_cloud_share_dead(code, None, msg) || matches!(code, Some(5103) | Some(5104)) {
                    saw_dead = true;
                }
                if is_upstream_auth_failure(res.status, code, None, msg) {
                    saw_auth = true;
                }
                for it in val
                    .pointer("/data/InfoList")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default()
                {
                    let fid = it
                        .get("FileId")
                        .map(|v| v.to_string().trim_matches('"').to_string())
                        .unwrap_or_default();
                    let name = it
                        .get("FileName")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let ty = it.get("Type").and_then(|v| v.as_i64()).unwrap_or(0);
                    if ty == 1 {
                        if !extras_dir_re().is_match(name.trim()) {
                            next.push((fid, name));
                        }
                    } else if video_ext_re().is_match(&name) {
                        let s3 = it
                            .get("S3KeyFlag")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let size = it.get("Size").and_then(|v| v.as_u64()).unwrap_or(0);
                        let etag = it
                            .get("Etag")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        collected.insert(fid.clone(), (fid, name, s3, size, etag, label.clone()));
                    } else if subtitle_ext_re().is_match(&name) {
                        let s3 = it
                            .get("S3KeyFlag")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let size = it.get("Size").and_then(|v| v.as_u64()).unwrap_or(0);
                        let etag = it
                            .get("Etag")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        subtitles_collected.insert(
                            fid.clone(),
                            ShareSubtitleEntry {
                                file_id: fid,
                                file_name: name,
                                fid_token: None,
                                pdir_fid: None,
                                folder_label: label.clone(),
                                extra_s3: Some(s3),
                                extra_etag: Some(etag),
                                size,
                            },
                        );
                    }
                }
            }
            parents = next;
        }
        if !collected.is_empty() {
            break;
        }
    }

    let mut list: Vec<(String, String, String, u64, String, String)> =
        collected.into_values().collect();
    sort_share_files(&mut list, |(_, n, _, _, _, _)| n.as_str());
    let total = list.len();
    rt.set_share_subtitles(
        CloudProvider::Pan123,
        &share_key,
        total,
        subtitles_collected.into_values().collect(),
    );
    let episodes: Vec<VodEpisode> = list
        .into_iter()
        .enumerate()
        .map(|(idx, (fid, fname, s3, size, etag, flabel))| {
            let (name, sub_label) = format_episode_label(&fname, &flabel, size, total, idx);
            VodEpisode {
                name,
                sub_label,
                url: format!(
                    "nd:pan123:file:{}:{}:{}:{}:{}:{}:{}",
                    url_enc(&share_key),
                    url_enc(&share_pwd),
                    fid,
                    url_enc(&s3),
                    size,
                    url_enc(&etag),
                    url_enc(&fname),
                ),
                is_4k: fname.to_lowercase().contains("4k") || size > 2_200_000_000,
                is_mkv: fname.to_ascii_lowercase().ends_with(".mkv"),
                is_magnet: false,
                netdisk_type: Some(CloudProvider::Pan123),
                requires_auth: !authed,
                headers: HashMap::new(),
            }
        })
        .collect();

    Ok(ShareListOutcome {
        share_dead: episodes.is_empty() && saw_dead,
        auth_required: episodes.is_empty() && !saw_dead && (saw_auth || !authed),
        episodes,
    })
}

pub async fn list_share_episodes(rt: &NetdiskRuntime, share_url: &str) -> AuvResult<Vec<VodEpisode>> {
    Ok(list_share_episodes_outcome(rt, share_url).await?.episodes)
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
) -> AuvResult<ResolvedStream> {
    let token = rt.credentials().pan123_token;

    if proto_url.starts_with("nd:pan123:share:") {
        let share_url = url_dec(&proto_url["nd:pan123:share:".len()..]);
        let outcome = list_share_episodes_outcome(rt, &share_url).await?;
        if outcome.share_dead {
            return Err(AuvError::ShareDead(
                "该 123 云盘分享已失效，请切换其他线路".into(),
            ));
        }
        if let Some(first) = outcome.episodes.first() {
            return Box::pin(resolve_play_playback(rt, &first.url)).await;
        }
        if outcome.auth_required || token.trim().is_empty() {
            return Err(AuvError::auth_required(
                CloudProvider::Pan123,
                "请先登录 123 云盘",
            ));
        }
        return Err(AuvError::ShareDead(
            "该 123 云盘分享未找到可播视频，请切换其他线路".into(),
        ));
    }

    let body = proto_url
        .strip_prefix("nd:pan123:raw:")
        .or_else(|| proto_url.strip_prefix("nd:pan123:file:"))
        .unwrap_or(proto_url);
    let tokens: Vec<&str> = body.split(':').collect();
    let share_key = url_dec(tokens.first().copied().unwrap_or(""));
    let file_id = tokens.get(2).copied().unwrap_or("0");
    let s3_key_flag = url_dec(tokens.get(3).copied().unwrap_or(""));
    let size: u64 = tokens.get(4).and_then(|s| s.parse().ok()).unwrap_or(0);
    let etag = url_dec(tokens.get(5).copied().unwrap_or(""));
    let file_name = url_dec(tokens.get(6).copied().unwrap_or("video.mp4"));

    let mut saw_auth_error = false;
    for &host in PAN123_API_HOSTS {
        let mut req = HttpRequest::post_json(
            format!("{}/b/api/share/download/info", host),
            json!({
                "ShareKey": share_key,
                "FileID": file_id.parse::<i64>().unwrap_or(0),
                "S3KeyFlag": s3_key_flag,
                "Size": size,
                "Etag": etag,
            })
            .to_string(),
        );
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.origin = Some(PAN123_ORIGIN.to_string());
        req.referer = Some(format!("{}/", PAN123_ORIGIN));
        req.extra_headers.insert("platform".into(), "web".into());
        req.extra_headers.insert("App-Version".into(), "3".into());
        if !token.trim().is_empty() {
            let auth = if token.trim().starts_with("Bearer ") {
                token.trim().to_string()
            } else {
                format!("Bearer {}", token.trim())
            };
            req.extra_headers.insert("Authorization".into(), auth);
        }
        if let Ok(res) = rt.transport.send(req).await {
            let val: Value = res.json().unwrap_or(Value::Null);
            let code = val.get("code").and_then(|v| v.as_i64());
            let msg = val.get("message").and_then(|v| v.as_str());
            if is_upstream_auth_failure(res.status, code, None, msg) {
                saw_auth_error = true;
                continue;
            }
            if let Some(dl) = val.pointer("/data/DownloadURL").and_then(|v| v.as_str()) {
                if !dl.is_empty() {
                    let proxied = rt.proxied_media_url(
                        dl,
                        &ProxyUrlOptions {
                            ua: Some(BROWSER_HTML_UA.to_string()),
                            referer: Some(format!("{}/", PAN123_ORIGIN)),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    );
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".into(), BROWSER_HTML_UA.into());
                    headers.insert("Referer".into(), format!("{}/", PAN123_ORIGIN));
                    let share_subs = resolve_pan123_share_subtitles(
                        rt,
                        host,
                        &share_key,
                        &token,
                        &file_name,
                    )
                    .await;
                    return Ok(ResolvedStream {
                        stream_url: proxied,
                        raw_url: dl.to_string(),
                        upstream_host: "123云盘".to_string(),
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
    }
    if saw_auth_error || token.trim().is_empty() {
        return Err(AuvError::auth_required(
            CloudProvider::Pan123,
            if token.trim().is_empty() {
                "请先登录 123 云盘"
            } else {
                "123 云盘登录已失效，请重新登录"
            },
        ));
    }
    Err(AuvError::Other(
        "无法获取 123 云盘直链，请登录或切换其他线路".into(),
    ))
}

async fn resolve_pan123_share_subtitles(
    rt: &NetdiskRuntime,
    host: &str,
    share_key: &str,
    token: &str,
    video_file_name: &str,
) -> Vec<ExternalSubtitle> {
    let Some((video_count, candidates)) = rt.get_share_subtitles(CloudProvider::Pan123, share_key)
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
            format!("{}/b/api/share/download/info", host),
            json!({
                "ShareKey": share_key,
                "FileID": entry.file_id.parse::<i64>().unwrap_or(0),
                "S3KeyFlag": entry.extra_s3.as_deref().unwrap_or(""),
                "Size": entry.size,
                "Etag": entry.extra_etag.as_deref().unwrap_or(""),
            })
            .to_string(),
        );
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.origin = Some(PAN123_ORIGIN.to_string());
        req.referer = Some(format!("{}/", PAN123_ORIGIN));
        req.extra_headers.insert("platform".into(), "web".into());
        req.extra_headers.insert("App-Version".into(), "3".into());
        req.timeout_ms = Some(4_000);
        if !token.trim().is_empty() {
            let auth = if token.trim().starts_with("Bearer ") {
                token.trim().to_string()
            } else {
                format!("Bearer {}", token.trim())
            };
            req.extra_headers.insert("Authorization".into(), auth);
        }
        let Ok(res) = rt.transport.send(req).await else {
            continue;
        };
        let val: Value = res.json().unwrap_or(Value::Null);
        let Some(dl) = val
            .pointer("/data/DownloadURL")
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
                referer: Some(format!("{}/", PAN123_ORIGIN)),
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
