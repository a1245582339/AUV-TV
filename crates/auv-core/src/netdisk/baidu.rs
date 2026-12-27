use super::{
    compact_cookie_for_url, extract_baidu_surl, format_episode_label, sort_share_files, url_dec,
    url_enc, video_ext_re, NetdiskRuntime, BAIDU_PAN_REF_URL, BROWSER_HTML_UA, CLOUD_TEMP_DIR_NAME,
};
use crate::error::{AuvError, AuvResult};
use crate::http::{merge_cookies, strip_cookie_key, HttpRequest};
use crate::model::{CloudFileItem, CloudProvider, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;
use url::Url;

struct BaiduBoot {
    cookie: String,
    referer: String,
    share_id: String,
    uk: String,
    dead: bool,
}

async fn ensure_share_cookie(
    rt: &NetdiskRuntime,
    surl_no1: &str,
    full_key: &str,
    passcode: &str,
    base_cookie: &str,
) -> BaiduBoot {
    let referer = format!("https://pan.baidu.com/s/{}", full_key);
    let mut cookie = strip_cookie_key(base_cookie, "BDCLND");
    let mut share_id = String::new();
    let mut uk = String::new();

    let mut boot_req = HttpRequest::get(&referer);
    boot_req.ua = Some(BROWSER_HTML_UA.to_string());
    boot_req.cookie = if cookie.is_empty() { None } else { Some(cookie.clone()) };
    boot_req.capture_cookies = true;
    if let Ok(res) = rt.transport.send(boot_req).await {
        cookie = merge_cookies(&cookie, &res.set_cookies);
        let html = res.text();
        if html.contains("啊哦，你来晚了")
            || html.contains("分享的文件已经被取消")
            || html.contains("分享已过期")
        {
            return BaiduBoot {
                cookie,
                referer,
                share_id,
                uk,
                dead: true,
            };
        }
        if let Some(c) = Regex::new(r#"(?i)"shareid"\s*:\s*"?(\d+)"?"#)
            .unwrap()
            .captures(&html)
        {
            share_id = c[1].to_string();
        }
        if let Some(c) = Regex::new(r#"(?i)"(?:share_)?uk"\s*:\s*"?(\d+)"?"#)
            .unwrap()
            .captures(&html)
        {
            uk = c[1].to_string();
        }
    }

    if !passcode.is_empty() {
        let mut u = Url::parse("https://pan.baidu.com/share/verify").unwrap();
        u.query_pairs_mut()
            .append_pair("surl", surl_no1)
            .append_pair("channel", "chunlei")
            .append_pair("web", "1")
            .append_pair("app_id", "250528")
            .append_pair("clienttype", "0");
        let body = format!("pwd={}&vcode=&vcode_str=", url_enc(passcode));
        let mut req = HttpRequest::post_form(u.to_string(), body);
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.referer = Some(referer.clone());
        req.cookie = if cookie.is_empty() { None } else { Some(cookie.clone()) };
        req.capture_cookies = true;
        if let Ok(res) = rt.transport.send(req).await {
            cookie = merge_cookies(&cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some(randsk) = val.get("randsk").and_then(|v| v.as_str()) {
                let enc = if randsk.contains('%') {
                    randsk.to_string()
                } else {
                    url_enc(randsk)
                };
                cookie = merge_cookies(&cookie, &format!("BDCLND={}", enc));
            }
        }
    }

    BaiduBoot {
        cookie,
        referer,
        share_id,
        uk,
        dead: false,
    }
}

async fn fetch_bdstoken(rt: &NetdiskRuntime, cookie: &str, referer: &str) -> String {
    let mut u = Url::parse("https://pan.baidu.com/api/gettemplatevariable").unwrap();
    u.query_pairs_mut()
        .append_pair("fields", r#"["bdstoken"]"#)
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some(referer.to_string());
    req.cookie = Some(cookie.to_string());
    if let Ok(res) = rt.transport.send(req).await {
        let val: Value = res.json().unwrap_or(Value::Null);
        return val
            .pointer("/result/bdstoken")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }
    String::new()
}

pub async fn list_share_episodes(rt: &NetdiskRuntime, share_url: &str) -> AuvResult<Vec<VodEpisode>> {
    let Some((surl_no1, full_key, passcode)) = extract_baidu_surl(share_url) else {
        return Ok(Vec::new());
    };
    let base_cookie = rt.credentials().baidu_cookie;
    let authed = !base_cookie.trim().is_empty();
    let boot = ensure_share_cookie(rt, &surl_no1, &full_key, &passcode, &base_cookie).await;
    if boot.dead || boot.share_id.is_empty() || boot.uk.is_empty() {
        return Ok(Vec::new());
    }

    let mut u = Url::parse("https://pan.baidu.com/share/list").unwrap();
    u.query_pairs_mut()
        .append_pair("shareid", &boot.share_id)
        .append_pair("uk", &boot.uk)
        .append_pair("root", "1")
        .append_pair("page", "1")
        .append_pair("num", "100")
        .append_pair("order", "name")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some(boot.referer.clone());
    req.cookie = if boot.cookie.is_empty() { None } else { Some(boot.cookie.clone()) };
    let Ok(res) = rt.transport.send(req).await else {
        return Ok(Vec::new());
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    let mut files: Vec<(String, String, u64)> = val
        .get("list")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    if it.get("isdir").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
                        return None;
                    }
                    let name = it.get("server_filename").and_then(|v| v.as_str())?.to_string();
                    if !video_ext_re().is_match(&name) {
                        return None;
                    }
                    let fs_id = it
                        .get("fs_id")
                        .map(|v| v.to_string().trim_matches('"').to_string())?;
                    let size = it.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    Some((fs_id, name, size))
                })
                .collect()
        })
        .unwrap_or_default();

    sort_share_files(&mut files, |(_, n, _)| n.as_str());
    let total = files.len();
    Ok(files
        .into_iter()
        .enumerate()
        .map(|(idx, (fs_id, fname, size))| {
            let (name, sub_label) = format_episode_label(&fname, "", size, total, idx);
            VodEpisode {
                name,
                sub_label,
                url: format!("nd:baidu:file:{}:{}:{}", url_enc(share_url), fs_id, url_enc(&fname)),
                is_4k: fname.to_lowercase().contains("4k") || size > 2_200_000_000,
                is_mkv: fname.to_ascii_lowercase().ends_with(".mkv"),
                is_magnet: false,
                netdisk_type: Some(CloudProvider::Baidu),
                requires_auth: !authed,
                headers: HashMap::new(),
            }
        })
        .collect())
}

pub async fn list_owned_cloud_dir(
    rt: &NetdiskRuntime,
    dir_path: &str,
) -> AuvResult<Vec<CloudFileItem>> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Baidu, "请先登录百度网盘"));
    }
    let path = if dir_path.trim().is_empty() || dir_path == "0" {
        "/"
    } else {
        dir_path
    };
    let mut u = Url::parse("https://pan.baidu.com/api/list").unwrap();
    u.query_pairs_mut()
        .append_pair("dir", path)
        .append_pair("order", "time")
        .append_pair("desc", "1")
        .append_pair("num", "100")
        .append_pair("page", "1")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie);
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    if matches!(val.get("errno").and_then(|v| v.as_i64()), Some(-6) | Some(-4)) {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }
    Ok(val
        .get("list")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let is_dir = it.get("isdir").and_then(|v| v.as_i64()).unwrap_or(0) != 0;
                    let file_name = it.get("server_filename")?.as_str()?.to_string();
                    let p = it.get("path")?.as_str()?.to_string();
                    let play_url = if !is_dir && video_ext_re().is_match(&file_name) {
                        Some(format!("nd:baidu:direct:{}", url_enc(&p)))
                    } else {
                        None
                    };
                    Some(CloudFileItem {
                        fid: p,
                        file_name,
                        is_dir,
                        size_bytes: it.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                        updated_at_ms: it.get("server_mtime").and_then(|v| v.as_i64()).unwrap_or(0)
                            * 1000,
                        extra_id: None,
                        play_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

async fn resolve_owned_path(
    rt: &NetdiskRuntime,
    saved_path: &str,
    file_name: &str,
    cookie: &str,
    referer: &str,
    bdstoken: &str,
    prefer_raw: bool,
) -> AuvResult<ResolvedStream> {
    let ck = compact_cookie_for_url(cookie);
    if prefer_raw {
        let mut u = Url::parse("https://pan.baidu.com/api/filemetas").unwrap();
        u.query_pairs_mut()
            .append_pair("dlink", "1")
            .append_pair("target", &format!(r#"["{}"]"#, saved_path))
            .append_pair("channel", "chunlei")
            .append_pair("web", "1")
            .append_pair("app_id", "250528")
            .append_pair("clienttype", "0");
        let mut req = HttpRequest::get(u.to_string());
        req.ua = Some("netdisk;P2SP;3.0.0.8".to_string());
        req.referer = Some(referer.to_string());
        req.cookie = Some(cookie.to_string());
        if let Ok(res) = rt.transport.send(req).await {
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some(dlink) = val.pointer("/info/0/dlink").and_then(|v| v.as_str()) {
                if !dlink.is_empty() {
                    let proxied = rt.proxied_media_url(
                        dlink,
                        &ProxyUrlOptions {
                            ua: Some("netdisk;P2SP;3.0.0.8".to_string()),
                            referer: Some(referer.to_string()),
                            cookie: Some(ck.clone()),
                            is_media_stream: true,
                            is_cloud_netdisk: true,
                            ..Default::default()
                        },
                    );
                    let mut headers = HashMap::new();
                    headers.insert("User-Agent".to_string(), "netdisk;P2SP;3.0.0.8".to_string());
                    headers.insert("Referer".to_string(), referer.to_string());
                    headers.insert("Cookie".to_string(), ck);
                    return Ok(ResolvedStream {
                        stream_url: proxied,
                        raw_url: dlink.to_string(),
                        upstream_host: "嘟嘟云盘".to_string(),
                        format: if file_name.to_ascii_lowercase().ends_with(".mkv") {
                            "mkv".to_string()
                        } else {
                            "mp4".to_string()
                        },
                        resolution_label: Some("原画".to_string()),
                        headers,
                    });
                }
            }
        }
        return Err(AuvError::Other(
            "无法获取百度网盘原画直链，请重试或手动切换普画线路".into(),
        ));
    }

    let mut m3u8_u = Url::parse("https://pan.baidu.com/api/streaming").unwrap();
    m3u8_u
        .query_pairs_mut()
        .append_pair("path", saved_path)
        .append_pair("type", "M3U8_AUTO_1080")
        .append_pair("app_id", "250528")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("clienttype", "0");
    if !bdstoken.is_empty() {
        m3u8_u.query_pairs_mut().append_pair("bdstoken", bdstoken);
    }
    let raw = m3u8_u.to_string();
    let proxied = rt.proxied_media_url(
        &raw,
        &ProxyUrlOptions {
            ua: Some(BROWSER_HTML_UA.to_string()),
            referer: Some(referer.to_string()),
            cookie: Some(ck.clone()),
            is_media_stream: true,
            is_cloud_netdisk: true,
            ..Default::default()
        },
    );
    let mut headers = HashMap::new();
    headers.insert("User-Agent".to_string(), BROWSER_HTML_UA.to_string());
    headers.insert("Referer".to_string(), referer.to_string());
    headers.insert("Cookie".to_string(), ck);
    Ok(ResolvedStream {
        stream_url: proxied,
        raw_url: raw,
        upstream_host: "嘟嘟云盘".to_string(),
        format: "hls".to_string(),
        resolution_label: Some("1080P".to_string()),
        headers,
    })
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
    prefer_raw_hint: bool,
) -> AuvResult<ResolvedStream> {
    let base_cookie = rt.credentials().baidu_cookie;
    if base_cookie.trim().is_empty() {
        return Err(AuvError::auth_required(CloudProvider::Baidu, "请先登录百度网盘"));
    }
    let prefer_raw = if proto_url.starts_with("nd:baidu:hls:")
        || proto_url.starts_with("nd:baidu:directhls:")
    {
        false
    } else if proto_url.starts_with("nd:baidu:raw:") {
        true
    } else {
        prefer_raw_hint
    };

    if proto_url.starts_with("nd:baidu:direct:") || proto_url.starts_with("nd:baidu:directhls:") {
        let enc = proto_url
            .strip_prefix("nd:baidu:directhls:")
            .or_else(|| proto_url.strip_prefix("nd:baidu:direct:"))
            .unwrap_or("");
        let saved_path = url_dec(enc);
        let file_name = saved_path.rsplit('/').next().unwrap_or("video.mp4").to_string();
        let referer = "https://pan.baidu.com/disk/main";
        let bdstoken = fetch_bdstoken(rt, &base_cookie, referer).await;
        return resolve_owned_path(
            rt,
            &saved_path,
            &file_name,
            &base_cookie,
            referer,
            &bdstoken,
            prefer_raw,
        )
        .await;
    }

    let body = proto_url
        .strip_prefix("nd:baidu:hls:")
        .or_else(|| proto_url.strip_prefix("nd:baidu:raw:"))
        .or_else(|| proto_url.strip_prefix("nd:baidu:file:"))
        .unwrap_or(proto_url);
    let parts: Vec<&str> = body.split(':').collect();
    let share_url = url_dec(parts.first().copied().unwrap_or(""));
    let fs_id = parts.get(1).copied().unwrap_or("");
    let file_name = url_dec(parts.get(2).copied().unwrap_or("video.mp4"));

    let Some((surl_no1, full_key, passcode)) = extract_baidu_surl(&share_url) else {
        return Err(AuvError::Parse("无效的百度网盘分享链接".into()));
    };
    let boot = ensure_share_cookie(rt, &surl_no1, &full_key, &passcode, &base_cookie).await;
    if boot.dead || boot.share_id.is_empty() || boot.uk.is_empty() {
        return Err(AuvError::ShareDead("该百度网盘分享已失效，请切换其他线路".into()));
    }
    let bdstoken = fetch_bdstoken(rt, &boot.cookie, &boot.referer).await;
    let temp_dir = format!("/{}", CLOUD_TEMP_DIR_NAME);

    // Ensure temp folder exists
    let mut create_u = Url::parse("https://pan.baidu.com/api/create").unwrap();
    create_u
        .query_pairs_mut()
        .append_pair("a", "commit")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    if !bdstoken.is_empty() {
        create_u.query_pairs_mut().append_pair("bdstoken", &bdstoken);
    }
    let mut c_req = HttpRequest::post_form(
        create_u.to_string(),
        format!("path={}&isdir=1&block_list=%5B%5D", url_enc(&temp_dir)),
    );
    c_req.ua = Some(BROWSER_HTML_UA.to_string());
    c_req.referer = Some(boot.referer.clone());
    c_req.cookie = Some(boot.cookie.clone());
    let _ = rt.transport.send(c_req).await;

    let mut tf_u = Url::parse(BAIDU_PAN_REF_URL)
        .unwrap()
        .join("/share/transfer")
        .unwrap();
    tf_u.query_pairs_mut()
        .append_pair("shareid", &boot.share_id)
        .append_pair("from", &boot.uk)
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("clienttype", "0")
        .append_pair("app_id", "250528")
        .append_pair("ondup", "overwrite");
    if !bdstoken.is_empty() {
        tf_u.query_pairs_mut().append_pair("bdstoken", &bdstoken);
    }
    let mut tf_req = HttpRequest::post_form(
        tf_u.to_string(),
        format!("fsidlist=%5B{}%5D&path={}", fs_id, url_enc(&temp_dir)),
    );
    tf_req.ua = Some(BROWSER_HTML_UA.to_string());
    tf_req.referer = Some(boot.referer.clone());
    tf_req.cookie = Some(boot.cookie.clone());
    let tf_res = rt.transport.send(tf_req).await?;
    let tv: Value = tf_res.json().unwrap_or(Value::Null);
    let errno = tv.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    if matches!(errno, -4 | -6) {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }
    let saved_path = tv
        .pointer("/extra/list/0/to")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("{}/{}", temp_dir, file_name));
    if errno != 0 && errno != 12 && tv.pointer("/extra/list/0/to").is_none() {
        return Err(AuvError::Other(
            tv.get("show_msg")
                .and_then(|v| v.as_str())
                .unwrap_or("百度网盘转存失败，请检查剩余空间或切换其他线路")
                .to_string(),
        ));
    }

    resolve_owned_path(
        rt,
        &saved_path,
        &file_name,
        &boot.cookie,
        &boot.referer,
        &bdstoken,
        prefer_raw,
    )
    .await
}
