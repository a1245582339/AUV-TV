use super::{
    extras_dir_re, extract_pan123_share_key, format_episode_label, sort_share_files, url_dec,
    url_enc, video_ext_re, NetdiskRuntime, BROWSER_HTML_UA, PAN123_API_HOSTS, PAN123_ORIGIN,
};
use crate::error::{AuvError, AuvResult};
use crate::http::HttpRequest;
use crate::model::{CloudProvider, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use serde_json::{json, Value};
use std::collections::HashMap;
use url::Url;

pub async fn list_share_episodes(rt: &NetdiskRuntime, share_url: &str) -> AuvResult<Vec<VodEpisode>> {
    let Some((share_key, share_pwd)) = extract_pan123_share_key(share_url) else {
        return Ok(Vec::new());
    };
    let authed = !rt.credentials().pan123_token.trim().is_empty();
    let mut collected: HashMap<String, (String, String, String, u64, String, String)> = HashMap::new();

    for &host in PAN123_API_HOSTS {
        let mut parents = vec![("0".to_string(), String::new())];
        for _ in 0..3 {
            if parents.is_empty() {
                break;
            }
            let batch: Vec<(String, String)> = parents.drain(..).take(6).collect();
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
                    let name = it.get("FileName").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let ty = it.get("Type").and_then(|v| v.as_i64()).unwrap_or(0);
                    if ty == 1 {
                        if !extras_dir_re().is_match(name.trim()) {
                            next.push((fid, name));
                        }
                    } else if video_ext_re().is_match(&name) {
                        let s3 = it.get("S3KeyFlag").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let size = it.get("Size").and_then(|v| v.as_u64()).unwrap_or(0);
                        let etag = it.get("Etag").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        collected.insert(fid.clone(), (fid, name, s3, size, etag, label.clone()));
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
    Ok(list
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
        .collect())
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
) -> AuvResult<ResolvedStream> {
    let token = rt.credentials().pan123_token;
    let body = proto_url.strip_prefix("nd:pan123:file:").unwrap_or(proto_url);
    let tokens: Vec<&str> = body.split(':').collect();
    let share_key = url_dec(tokens.first().copied().unwrap_or(""));
    let file_id = tokens.get(2).copied().unwrap_or("0");
    let s3_key_flag = url_dec(tokens.get(3).copied().unwrap_or(""));
    let size: u64 = tokens.get(4).and_then(|s| s.parse().ok()).unwrap_or(0);
    let etag = url_dec(tokens.get(5).copied().unwrap_or(""));
    let file_name = url_dec(tokens.get(6).copied().unwrap_or("video.mp4"));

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
                        headers: HashMap::new(),
                    });
                }
            }
        }
    }
    Err(AuvError::Other("无法获取 123 云盘直链，请登录或切换其他线路".into()))
}
