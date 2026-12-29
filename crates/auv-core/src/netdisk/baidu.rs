use super::{
    cleanup, compact_cookie_for_url, dedupe_external_subtitles, extras_dir_re, extract_baidu_surl,
    format_episode_label, format_subtitle_display_name, infer_subtitle_format, infer_subtitle_lang,
    is_quota_error, match_subtitles_for_video, sort_share_files, subtitle_ext_re, url_dec, url_enc,
    video_ext_re, NetdiskRuntime, ShareListOutcome, ShareSubtitleEntry, TrackedTempFile,
    BAIDU_PAN_REF_URL, BROWSER_HTML_UA, CLOUD_TEMP_DIR_NAME,
};
use crate::error::{AuvError, AuvResult};
use crate::http::{merge_cookies, strip_cookie_key, HttpRequest};
use crate::model::{CloudFileItem, CloudProvider, ExternalSubtitle, ResolvedStream, VodEpisode};
use auv_proxy::ProxyUrlOptions;
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use url::Url;

const BAIDU_DISK_REFERER: &str = "https://pan.baidu.com/disk/main";
const BAIDU_ORIGIN: &str = "https://pan.baidu.com";
const BAIDU_DL_UAS: &[&str] = &[
    "pan.baidu.com",
    "netdisk;P2SP;3.0.10.22",
    "netdisk;P2SP;3.0.0.8",
];

#[derive(Debug, Clone)]
pub(crate) struct BaiduTempEntry {
    pub fs_id: String,
    pub path: String,
    pub server_filename: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone)]
struct BaiduShareEntry {
    fs_id: String,
    server_filename: String,
    size: u64,
    is_dir: bool,
    path: String,
    folder_label: String,
}

struct BaiduBoot {
    cookie: String,
    referer: String,
    randsk: String,
    share_id: String,
    uk: String,
    dead: bool,
    embedded_list: Vec<BaiduShareEntry>,
}

fn share_dead_html_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"啊哦，你来晚了|分享的文件已经被取消|此链接分享内容可能因为涉及侵权|分享已过期|链接不存在",
        )
        .unwrap()
    })
}

fn share_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:"shareid"\s*:\s*"?(\d+)"?|SHARE_ID\s*=\s*["']?(\d+))"#).unwrap()
    })
}

fn share_uk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:"(?:share_)?uk"\s*:\s*"?(\d+)"?|SHARE_UK\s*=\s*["']?(\d+))"#).unwrap()
    })
}

fn embedded_file_list_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""file_list"\s*:\s*(\[\s*\{[\s\S]*?\}\s*\])"#).unwrap())
}

fn parse_share_entries_from_value(arr: &[Value], folder_label: &str) -> Vec<BaiduShareEntry> {
    arr.iter()
        .filter_map(|it| {
            let server_filename = it
                .get("server_filename")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if server_filename.is_empty() {
                return None;
            }
            let fs_id = it
                .get("fs_id")
                .map(|v| v.to_string().trim_matches('"').to_string())
                .unwrap_or_default();
            if fs_id.is_empty() {
                return None;
            }
            let is_dir = it
                .get("isdir")
                .and_then(|v| {
                    v.as_i64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
                })
                .unwrap_or(0)
                != 0;
            let size = it
                .get("size")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(0);
            let path = it
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            Some(BaiduShareEntry {
                fs_id,
                server_filename,
                size,
                is_dir,
                path,
                folder_label: folder_label.to_string(),
            })
        })
        .collect()
}

fn parse_embedded_entries_from_html(html: &str) -> Vec<BaiduShareEntry> {
    let Some(cap) = embedded_file_list_re().captures(html) else {
        return Vec::new();
    };
    let Some(raw) = cap.get(1).map(|m| m.as_str()) else {
        return Vec::new();
    };
    let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    parse_share_entries_from_value(&arr, "")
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
    let mut randsk = String::new();
    let mut share_id = String::new();
    let mut uk = String::new();
    let mut embedded_list = Vec::new();

    // Step 1: Bootstrap share page HTML to capture BAIDUID/PANPSC and detect dead share
    let mut boot_req = HttpRequest::get(&referer);
    boot_req.ua = Some(BROWSER_HTML_UA.to_string());
    boot_req.cookie = if cookie.is_empty() {
        None
    } else {
        Some(cookie.clone())
    };
    boot_req.capture_cookies = true;
    if let Ok(res) = rt.transport.send(boot_req).await {
        cookie = merge_cookies(&cookie, &res.set_cookies);
        let html = res.text();
        if share_dead_html_re().is_match(&html) {
            return BaiduBoot {
                cookie,
                referer,
                randsk,
                share_id,
                uk,
                dead: true,
                embedded_list,
            };
        }
        if let Some(c) = share_id_re().captures(&html) {
            if let Some(m) = c.get(1).or_else(|| c.get(2)) {
                share_id = m.as_str().to_string();
            }
        }
        if let Some(c) = share_uk_re().captures(&html) {
            if let Some(m) = c.get(1).or_else(|| c.get(2)) {
                uk = m.as_str().to_string();
            }
        }
        embedded_list = parse_embedded_entries_from_html(&html);
    }

    // Step 2: Verify passcode (surl MUST omit leading '1') and inject encoded BDCLND cookie
    let mut verify_errno = 0i64;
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
        req.cookie = if cookie.is_empty() {
            None
        } else {
            Some(cookie.clone())
        };
        req.capture_cookies = true;
        if let Ok(res) = rt.transport.send(req).await {
            cookie = merge_cookies(&cookie, &res.set_cookies);
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some(e) = val.get("errno").and_then(|v| v.as_i64()) {
                verify_errno = e;
            }
            if let Some(rs) = val.get("randsk").and_then(|v| v.as_str()) {
                if !rs.is_empty() {
                    randsk = rs.to_string();
                    let enc = if rs.contains('%') {
                        rs.to_string()
                    } else {
                        url_enc(rs)
                    };
                    cookie = merge_cookies(&cookie, &format!("BDCLND={}", enc));
                }
            }
        }
    }

    if matches!(verify_errno, -9 | -12 | 105 | 145) {
        return BaiduBoot {
            cookie,
            referer,
            randsk,
            share_id,
            uk,
            dead: true,
            embedded_list: Vec::new(),
        };
    }

    // Step 3: Call `/api/shorturlinfo` (shorturl WITH leading '1') to obtain `shareid`, `uk`,
    // and root `file_list` (required for subfolder `/share/list` traversal!)
    let mut info_u = Url::parse("https://pan.baidu.com/api/shorturlinfo").unwrap();
    info_u
        .query_pairs_mut()
        .append_pair("shorturl", full_key)
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("channel", "chunlei")
        .append_pair("clienttype", "0");
    let mut info_req = HttpRequest::get(info_u.to_string());
    info_req.ua = Some(BROWSER_HTML_UA.to_string());
    info_req.referer = Some(referer.clone());
    info_req.cookie = if cookie.is_empty() {
        None
    } else {
        Some(cookie.clone())
    };
    info_req.capture_cookies = true;
    if let Ok(res) = rt.transport.send(info_req).await {
        cookie = merge_cookies(&cookie, &res.set_cookies);
        let val: Value = res.json().unwrap_or(Value::Null);
        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        if matches!(errno, -21 | 140) {
            return BaiduBoot {
                cookie,
                referer,
                randsk,
                share_id: String::new(),
                uk: String::new(),
                dead: true,
                embedded_list: Vec::new(),
            };
        }
        if let Some(sid) = val
            .get("shareid")
            .or_else(|| val.get("share_id"))
            .map(|v| v.to_string().trim_matches('"').to_string())
            .filter(|s| !s.is_empty() && s != "null" && s != "0")
        {
            share_id = sid;
        }
        if let Some(u_id) = val
            .get("uk")
            .map(|v| v.to_string().trim_matches('"').to_string())
            .filter(|s| !s.is_empty() && s != "null" && s != "0")
        {
            uk = u_id;
        }
        let info_arr = val
            .get("file_list")
            .and_then(|v| v.as_array().or_else(|| v.get("list").and_then(|x| x.as_array())))
            .or_else(|| val.get("list").and_then(|v| v.as_array()));
        if let Some(arr) = info_arr {
            let parsed = parse_share_entries_from_value(arr, "");
            if !parsed.is_empty() {
                embedded_list = parsed;
            }
        }
    }

    BaiduBoot {
        cookie,
        referer,
        randsk,
        share_id,
        uk,
        dead: false,
        embedded_list,
    }
}

struct ShareDirResp {
    errno: i64,
    list: Vec<BaiduShareEntry>,
    share_id: Option<String>,
    uk: Option<String>,
}

async fn fetch_share_dir(
    rt: &NetdiskRuntime,
    surl_no1: &str,
    referer: &str,
    cookie: &str,
    randsk: &str,
    share_id: &str,
    uk: &str,
    dir_path: Option<&str>,
    folder_label: &str,
) -> ShareDirResp {
    let try_page = |web_param: &'static str, page_num: u32| {
        let surl_no1 = surl_no1.to_string();
        let referer = referer.to_string();
        let cookie = cookie.to_string();
        let randsk = randsk.to_string();
        let share_id = share_id.to_string();
        let uk = uk.to_string();
        let dir_path = dir_path.map(|s| s.to_string());
        let folder_label = folder_label.to_string();
        async move {
            let mut u = Url::parse("https://pan.baidu.com/share/list").unwrap();
            {
                let mut q = u.query_pairs_mut();
                q.append_pair("shorturl", &surl_no1)
                    .append_pair("web", web_param)
                    .append_pair("num", "100")
                    .append_pair("page", &page_num.to_string())
                    .append_pair("order", "name")
                    .append_pair("desc", "0")
                    .append_pair("showempty", "0")
                    .append_pair("channel", "chunlei")
                    .append_pair("app_id", "250528")
                    .append_pair("clienttype", "0");
                if !share_id.is_empty() {
                    q.append_pair("shareid", &share_id);
                }
                if !uk.is_empty() {
                    q.append_pair("uk", &uk);
                }
                if !randsk.is_empty() {
                    let dec = url_dec(&randsk);
                    q.append_pair("sekey", if dec.is_empty() { &randsk } else { &dec });
                }
                if let Some(ref dp) = dir_path {
                    q.append_pair("dir", dp);
                } else {
                    q.append_pair("root", "1");
                }
            }
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.referer = Some(referer);
            req.cookie = if cookie.is_empty() { None } else { Some(cookie) };
            let Ok(res) = rt.transport.send(req).await else {
                return ShareDirResp {
                    errno: -1,
                    list: Vec::new(),
                    share_id: None,
                    uk: None,
                };
            };
            let val: Value = res.json().unwrap_or(Value::Null);
            let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
            let list = val
                .get("list")
                .and_then(|v| v.as_array())
                .map(|arr| parse_share_entries_from_value(arr, &folder_label))
                .unwrap_or_default();
            let sid = val
                .get("shareid")
                .or_else(|| val.get("share_id"))
                .map(|v| v.to_string().trim_matches('"').to_string())
                .filter(|s| !s.is_empty() && s != "null" && s != "0");
            let uk_out = val
                .get("uk")
                .map(|v| v.to_string().trim_matches('"').to_string())
                .filter(|s| !s.is_empty() && s != "null" && s != "0");
            ShareDirResp {
                errno,
                list,
                share_id: sid,
                uk: uk_out,
            }
        }
    };

    let mut active_web = if dir_path.is_some() { "1" } else { "5" };
    let mut first = try_page(active_web, 1).await;
    if first.list.is_empty() {
        active_web = if active_web == "5" { "1" } else { "5" };
        let alt = try_page(active_web, 1).await;
        if !alt.list.is_empty() || first.errno != 0 {
            first = alt;
        }
    }
    if first.list.len() < 100 {
        return first;
    }
    let mut all = first.list;
    for page in 2..=3u32 {
        let more = try_page(active_web, page).await;
        let len = more.list.len();
        if len == 0 {
            break;
        }
        all.extend(more.list);
        if len < 100 {
            break;
        }
    }
    ShareDirResp {
        errno: first.errno,
        list: all,
        share_id: first.share_id,
        uk: first.uk,
    }
}

/// WeChat Mini-Program `/share/wxlist` fallback — succeeds on many shares even when Baidu web
/// `/share/list` returns empty or requires browser anti-bot verification.
async fn fetch_wxlist_dir(
    rt: &NetdiskRuntime,
    surl_no1: &str,
    passcode: &str,
    cookie: &str,
    dir_path: Option<&str>,
    folder_label: &str,
) -> ShareDirResp {
    let mut u = Url::parse("https://pan.baidu.com/share/wxlist").unwrap();
    u.query_pairs_mut()
        .append_pair("channel", "weixin")
        .append_pair("version", "2.2.2")
        .append_pair("clienttype", "25")
        .append_pair("web", "1");

    let mut body = format!(
        "shorturl={}&pwd={}&page=1&num=100&order=name&desc=0",
        url_enc(surl_no1),
        url_enc(passcode)
    );
    if let Some(dp) = dir_path {
        body.push_str(&format!("&root=0&dir={}", url_enc(dp)));
    } else {
        body.push_str("&root=1&dir=");
    }

    let mut req = HttpRequest::post_form(u.to_string(), body);
    req.ua = Some("netdisk".to_string());
    req.referer = Some("https://pan.baidu.com/disk/home".to_string());
    req.cookie = if cookie.is_empty() {
        None
    } else {
        Some(cookie.to_string())
    };
    let Ok(res) = rt.transport.send(req).await else {
        return ShareDirResp {
            errno: -1,
            list: Vec::new(),
            share_id: None,
            uk: None,
        };
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    let data = val.get("data").unwrap_or(&val);
    let list = data
        .get("list")
        .and_then(|v| v.as_array())
        .map(|arr| parse_share_entries_from_value(arr, folder_label))
        .unwrap_or_default();
    let sid = data
        .get("shareid")
        .or_else(|| data.get("share_id"))
        .map(|v| v.to_string().trim_matches('"').to_string())
        .filter(|s| !s.is_empty() && s != "null" && s != "0");
    let uk = data
        .get("uk")
        .map(|v| v.to_string().trim_matches('"').to_string())
        .filter(|s| !s.is_empty() && s != "null" && s != "0");
    ShareDirResp {
        errno,
        list,
        share_id: sid,
        uk,
    }
}

pub(crate) async fn fetch_bdstoken_public(
    rt: &NetdiskRuntime,
    cookie: &str,
    referer: &str,
) -> String {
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

pub(crate) async fn list_temp_dir_items(
    rt: &NetdiskRuntime,
    dir_path: &str,
    cookie: &str,
) -> AuvResult<Vec<BaiduTempEntry>> {
    let mut u = Url::parse("https://pan.baidu.com/api/list").unwrap();
    u.query_pairs_mut()
        .append_pair("dir", dir_path)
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
    req.referer = Some(BAIDU_DISK_REFERER.to_string());
    req.cookie = Some(cookie.to_string());
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    if matches!(errno, -6 | -4) || res.status == 401 {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }
    // errno -9 means directory does not exist yet
    if errno == -9 {
        return Ok(Vec::new());
    }
    Ok(val
        .get("list")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let path = it.get("path")?.as_str()?.to_string();
                    let server_filename = it.get("server_filename")?.as_str()?.to_string();
                    let fs_id = it
                        .get("fs_id")
                        .map(|v| v.to_string().trim_matches('"').to_string())
                        .unwrap_or_default();
                    let is_dir = it.get("isdir").and_then(|v| v.as_i64()).unwrap_or(0) != 0;
                    Some(BaiduTempEntry {
                        fs_id,
                        path,
                        server_filename,
                        is_dir,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub(crate) async fn delete_paths(
    rt: &NetdiskRuntime,
    paths: &[String],
    cookie: &str,
    referer: &str,
    bdstoken: &str,
) {
    if paths.is_empty() {
        return;
    }
    let mut fm_u = Url::parse("https://pan.baidu.com/api/filemanager").unwrap();
    fm_u.query_pairs_mut()
        .append_pair("opera", "delete")
        .append_pair("async", "2")
        .append_pair("onnest", "fail")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    if !bdstoken.is_empty() {
        fm_u.query_pairs_mut().append_pair("bdstoken", bdstoken);
    }
    let filelist_json = serde_json::to_string(paths).unwrap_or_else(|_| "[]".to_string());
    let mut req = HttpRequest::post_form(
        fm_u.to_string(),
        format!("filelist={}", url_enc(&filelist_json)),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some(referer.to_string());
    req.cookie = Some(cookie.to_string());
    let _ = rt.transport.send(req).await;
}

pub async fn list_share_episodes_outcome(
    rt: &NetdiskRuntime,
    share_url: &str,
) -> AuvResult<ShareListOutcome> {
    let Some((surl_no1, full_key, passcode)) = extract_baidu_surl(share_url) else {
        return Ok(ShareListOutcome::default());
    };
    rt.remember_passcode(CloudProvider::Baidu, &surl_no1, &passcode);
    let base_cookie = rt.credentials().baidu_cookie;
    let authed = !base_cookie.trim().is_empty();

    // Bootstrap share page + verify passcode + shorturlinfo
    let boot = ensure_share_cookie(rt, &surl_no1, &full_key, &passcode, "").await;
    if boot.dead {
        return Ok(ShareListOutcome {
            episodes: Vec::new(),
            share_dead: true,
            auth_required: false,
        });
    }

    let mut active_cookie = boot.cookie;
    let mut share_id = boot.share_id;
    let mut uk = boot.uk;
    let mut saw_auth_errno = false;
    let mut use_wx_fallback = false;

    let mut root_res = fetch_share_dir(
        rt,
        &surl_no1,
        &boot.referer,
        &active_cookie,
        &boot.randsk,
        &share_id,
        &uk,
        None,
        "",
    )
    .await;
    if matches!(root_res.errno, -6 | -4) {
        saw_auth_errno = true;
    }
    if share_id.is_empty() {
        if let Some(s) = root_res.share_id.take() {
            share_id = s;
        }
    }
    if uk.is_empty() {
        if let Some(u) = root_res.uk.take() {
            uk = u;
        }
    }

    if root_res.list.is_empty() && !boot.embedded_list.is_empty() {
        root_res.list = boot.embedded_list;
    }

    if root_res.list.is_empty() {
        let wx = fetch_wxlist_dir(rt, &surl_no1, &passcode, &active_cookie, None, "").await;
        if matches!(wx.errno, -6 | -4) {
            saw_auth_errno = true;
        }
        if matches!(wx.errno, -9 | -12 | -21 | 105 | 140 | 145) {
            return Ok(ShareListOutcome {
                episodes: Vec::new(),
                share_dead: true,
                auth_required: false,
            });
        }
        if !wx.list.is_empty() {
            use_wx_fallback = true;
            if share_id.is_empty() {
                if let Some(s) = wx.share_id {
                    share_id = s;
                }
            }
            if uk.is_empty() {
                if let Some(u) = wx.uk {
                    uk = u;
                }
            }
            root_res.list = wx.list;
        }
    }

    if root_res.list.is_empty() && authed {
        active_cookie = merge_cookies(&active_cookie, &base_cookie);
        let authed_res = fetch_share_dir(
            rt,
            &surl_no1,
            &boot.referer,
            &active_cookie,
            &boot.randsk,
            &share_id,
            &uk,
            None,
            "",
        )
        .await;
        if matches!(authed_res.errno, -6 | -4) {
            saw_auth_errno = true;
        }
        if share_id.is_empty() {
            if let Some(s) = authed_res.share_id {
                share_id = s;
            }
        }
        if uk.is_empty() {
            if let Some(u) = authed_res.uk {
                uk = u;
            }
        }
        root_res.list = authed_res.list;
        if root_res.list.is_empty() {
            let wx2 =
                fetch_wxlist_dir(rt, &surl_no1, &passcode, &active_cookie, None, "").await;
            if !wx2.list.is_empty() {
                use_wx_fallback = true;
                root_res.list = wx2.list;
            }
        }
    }

    if root_res.list.is_empty() {
        return Ok(ShareListOutcome {
            episodes: Vec::new(),
            share_dead: false,
            auth_required: !authed || saw_auth_errno,
        });
    }

    // Collect root videos + recursively traverse subfolders (up to depth 4, max 16 folders)
    let mut collected: HashMap<String, BaiduShareEntry> = HashMap::new();
    let mut subtitles_collected: HashMap<String, ShareSubtitleEntry> = HashMap::new();
    let mut sub_dirs: Vec<(String, String)> = Vec::new();
    let mut visited_paths: HashSet<String> = HashSet::new();

    for entry in root_res.list {
        if entry.is_dir {
            if !entry.path.is_empty()
                && !extras_dir_re().is_match(entry.server_filename.trim())
                && visited_paths.insert(entry.path.clone())
            {
                sub_dirs.push((entry.path, entry.server_filename.trim().to_string()));
            }
        } else if video_ext_re().is_match(&entry.server_filename) {
            collected.insert(entry.fs_id.clone(), entry);
        } else if subtitle_ext_re().is_match(&entry.server_filename) {
            subtitles_collected.insert(
                entry.fs_id.clone(),
                ShareSubtitleEntry {
                    file_id: entry.fs_id,
                    file_name: entry.server_filename,
                    fid_token: None,
                    pdir_fid: Some(entry.path),
                    folder_label: entry.folder_label,
                    extra_s3: None,
                    extra_etag: None,
                    size: entry.size,
                },
            );
        }
    }

    let mut visited_count = 0usize;
    for _depth in 0..4 {
        if sub_dirs.is_empty() || visited_count >= 16 {
            break;
        }
        let batch: Vec<(String, String)> = sub_dirs
            .drain(..)
            .take(16usize.saturating_sub(visited_count))
            .collect();
        visited_count += batch.len();
        let mut next_dirs = Vec::new();
        for (dir_path, folder_label) in batch {
            let mut sub_res = if use_wx_fallback {
                fetch_wxlist_dir(
                    rt,
                    &surl_no1,
                    &passcode,
                    &active_cookie,
                    Some(&dir_path),
                    &folder_label,
                )
                .await
            } else {
                fetch_share_dir(
                    rt,
                    &surl_no1,
                    &boot.referer,
                    &active_cookie,
                    &boot.randsk,
                    &share_id,
                    &uk,
                    Some(&dir_path),
                    &folder_label,
                )
                .await
            };
            if sub_res.list.is_empty() && !use_wx_fallback {
                sub_res = fetch_wxlist_dir(
                    rt,
                    &surl_no1,
                    &passcode,
                    &active_cookie,
                    Some(&dir_path),
                    &folder_label,
                )
                .await;
            }
            for item in sub_res.list {
                if item.is_dir {
                    if !item.path.is_empty()
                        && !extras_dir_re().is_match(item.server_filename.trim())
                        && visited_paths.insert(item.path.clone())
                    {
                        next_dirs.push((item.path, item.server_filename.trim().to_string()));
                    }
                } else if video_ext_re().is_match(&item.server_filename) {
                    collected.insert(item.fs_id.clone(), item);
                } else if subtitle_ext_re().is_match(&item.server_filename) {
                    subtitles_collected.insert(
                        item.fs_id.clone(),
                        ShareSubtitleEntry {
                            file_id: item.fs_id,
                            file_name: item.server_filename,
                            fid_token: None,
                            pdir_fid: Some(item.path),
                            folder_label: item.folder_label,
                            extra_s3: None,
                            extra_etag: None,
                            size: item.size,
                        },
                    );
                }
            }
        }
        sub_dirs = next_dirs;
    }

    let mut files: Vec<BaiduShareEntry> = collected.into_values().collect();
    sort_share_files(&mut files, |f| f.server_filename.as_str());
    let total = files.len();
    rt.set_share_subtitles(
        CloudProvider::Baidu,
        &surl_no1,
        total,
        subtitles_collected.into_values().collect(),
    );
    let episodes: Vec<VodEpisode> = files
        .into_iter()
        .enumerate()
        .map(|(idx, f)| {
            let (name, sub_label) = format_episode_label(
                &f.server_filename,
                &f.folder_label,
                f.size,
                total,
                idx,
            );
            let combined = format!("{} {}", f.folder_label, f.server_filename).to_lowercase();
            VodEpisode {
                name,
                sub_label,
                url: format!(
                    "nd:baidu:file:{}:{}:{}",
                    url_enc(share_url),
                    f.fs_id,
                    url_enc(&f.server_filename)
                ),
                is_4k: combined.contains("4k")
                    || combined.contains("2160p")
                    || combined.contains("hdr")
                    || f.size > 2_200_000_000,
                is_mkv: f.server_filename.to_ascii_lowercase().ends_with(".mkv"),
                is_magnet: false,
                netdisk_type: Some(CloudProvider::Baidu),
                requires_auth: !authed,
                headers: HashMap::new(),
            }
        })
        .collect();

    Ok(ShareListOutcome {
        auth_required: episodes.is_empty() && (!authed || saw_auth_errno),
        episodes,
        share_dead: false,
    })
}

pub async fn list_share_episodes(rt: &NetdiskRuntime, share_url: &str) -> AuvResult<Vec<VodEpisode>> {
    Ok(list_share_episodes_outcome(rt, share_url).await?.episodes)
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
    req.referer = Some(BAIDU_DISK_REFERER.to_string());
    req.cookie = Some(cookie);
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    if matches!(val.get("errno").and_then(|v| v.as_i64()), Some(-6) | Some(-4)) || res.status == 401
    {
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
                        updated_at_ms: it
                            .get("server_mtime")
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0)
                            * 1000,
                        extra_id: None,
                        play_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

fn is_baidu_pcs_auth_error(status: u16, body_text: &str) -> bool {
    if status == 401 {
        return true;
    }
    if let Ok(val) = serde_json::from_str::<Value>(body_text) {
        if matches!(
            val.get("error_code")
                .or_else(|| val.get("errno"))
                .and_then(|v| v.as_i64()),
            Some(31045) | Some(31023) | Some(-6) | Some(-4)
        ) {
            return true;
        }
    }
    false
}

enum RawProbeStatus {
    Ok(String),
    AuthExpired,
    Rejected,
}

async fn probe_baidu_raw_url(rt: &NetdiskRuntime, raw_url: &str, cookie: &str) -> RawProbeStatus {
    let mut saw_auth = false;
    for &ua in BAIDU_DL_UAS {
        let mut req = HttpRequest::get(raw_url);
        req.ua = Some(ua.to_string());
        // Omit `/s/...` share referer; Baidu PCS rejects mismatched share referers with 403
        req.cookie = Some(cookie.to_string());
        req.capture_cookies = true;
        req.extra_headers
            .insert("Range".to_string(), "bytes=0-65535".to_string());
        req.timeout_ms = Some(8_000);
        match rt.transport.send_partial(req, 4096).await {
            Ok((res, _)) => {
                if matches!(res.status, 200 | 206) {
                    let head = res.text();
                    let trimmed = head.trim();
                    let is_json_err = trimmed.starts_with('{')
                        && serde_json::from_str::<Value>(trimmed)
                            .ok()
                            .and_then(|v| {
                                v.get("error_code")
                                    .or_else(|| v.get("errno"))
                                    .and_then(|c| c.as_i64())
                            })
                            .map(|c| c != 0)
                            .unwrap_or(false);
                    if is_json_err {
                        if is_baidu_pcs_auth_error(res.status, trimmed) {
                            saw_auth = true;
                        }
                        continue;
                    }
                    return RawProbeStatus::Ok(ua.to_string());
                }
                if is_baidu_pcs_auth_error(res.status, &res.text()) {
                    saw_auth = true;
                }
            }
            Err(_) => continue,
        }
    }
    if saw_auth {
        RawProbeStatus::AuthExpired
    } else {
        RawProbeStatus::Rejected
    }
}

async fn try_baidu_raw_download(
    rt: &NetdiskRuntime,
    saved_path: &str,
    file_name: &str,
    cookie: &str,
) -> AuvResult<Option<ResolvedStream>> {
    let ck = compact_cookie_for_url(cookie);
    let mut candidate_urls: Vec<String> = Vec::new();

    // 1) `/api/filemetas?dlink=1&web=5&origin=dlna` (matching OpenList PC/DLNA flow) with web=1 fallback
    for web_mode in ["5", "1"] {
        let mut u = Url::parse("https://pan.baidu.com/api/filemetas").unwrap();
        {
            let mut q = u.query_pairs_mut();
            q.append_pair("dlink", "1")
                .append_pair("web", web_mode)
                .append_pair("origin", "dlna")
                .append_pair("target", &format!(r#"["{}"]"#, saved_path));
            if web_mode == "1" {
                q.append_pair("channel", "chunlei")
                    .append_pair("app_id", "250528")
                    .append_pair("clienttype", "0");
            }
        }
        let mut req = HttpRequest::get(u.to_string());
        req.ua = Some(BROWSER_HTML_UA.to_string());
        req.referer = Some(BAIDU_DISK_REFERER.to_string());
        req.cookie = Some(cookie.to_string());
        if let Ok(res) = rt.transport.send(req).await {
            let val: Value = res.json().unwrap_or(Value::Null);
            if matches!(val.get("errno").and_then(|v| v.as_i64()), Some(-6) | Some(-4))
                || res.status == 401
            {
                return Err(AuvError::auth_required(
                    CloudProvider::Baidu,
                    "百度网盘登录已失效，请重新扫码登录",
                ));
            }
            if let Some(dlink) = val
                .pointer("/info/0/dlink")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                candidate_urls.push(dlink.to_string());
                break;
            }
        }
    }

    // 2) `/api/mediainfo?type=VideoURL&nom3u8=1&dlink=1&media=1&origin=dlna` (OpenList DLNA video link path)
    if let Ok(mut media_u) = Url::parse("https://pan.baidu.com/api/mediainfo") {
        media_u
            .query_pairs_mut()
            .append_pair("type", "VideoURL")
            .append_pair("nom3u8", "1")
            .append_pair("dlink", "1")
            .append_pair("media", "1")
            .append_pair("origin", "dlna")
            .append_pair("path", saved_path);
        let mut req = HttpRequest::get(media_u.to_string());
        req.ua = Some("pan.baidu.com".to_string());
        req.referer = Some(BAIDU_DISK_REFERER.to_string());
        req.cookie = Some(cookie.to_string());
        req.timeout_ms = Some(6_000);
        if let Ok(res) = rt.transport.send(req).await {
            let val: Value = res.json().unwrap_or(Value::Null);
            if let Some(dl) = val
                .pointer("/info/dlink")
                .or_else(|| val.pointer("/info/0/dlink"))
                .or_else(|| val.get("dlink"))
                .or_else(|| val.get("url"))
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("http"))
            {
                if !candidate_urls.iter().any(|existing| existing == dl) {
                    candidate_urls.push(dl.to_string());
                }
            }
        }
    }

    // 3) Direct PCS download endpoint fallback (`d.pcs.baidu.com/rest/2.0/pcs/file?method=download`)
    let mut pcs_u = Url::parse("https://d.pcs.baidu.com/rest/2.0/pcs/file").unwrap();
    pcs_u
        .query_pairs_mut()
        .append_pair("method", "download")
        .append_pair("app_id", "250528")
        .append_pair("path", saved_path);
    candidate_urls.push(pcs_u.to_string());

    let mut saw_auth = false;
    for raw_url in candidate_urls {
        match probe_baidu_raw_url(rt, &raw_url, &ck).await {
            RawProbeStatus::Ok(winning_ua) => {
                let proxied = rt.proxied_media_url(
                    &raw_url,
                    &ProxyUrlOptions {
                        ua: Some(winning_ua.clone()),
                        referer: None,
                        cookie: Some(ck.clone()),
                        is_media_stream: true,
                        is_cloud_netdisk: true,
                        ..Default::default()
                    },
                );
                let mut headers = HashMap::new();
                headers.insert("User-Agent".to_string(), winning_ua);
                headers.insert("Cookie".to_string(), ck);
                return Ok(Some(ResolvedStream {
                    stream_url: proxied,
                    raw_url,
                    upstream_host: "嘟嘟云盘".to_string(),
                    format: if file_name.to_ascii_lowercase().ends_with(".mkv") {
                        "mkv".to_string()
                    } else {
                        "mp4".to_string()
                    },
                    resolution_label: Some("原画".to_string()),
                    headers,
                    subtitles: Vec::new(),
                }));
            }
            RawProbeStatus::AuthExpired => saw_auth = true,
            RawProbeStatus::Rejected => {}
        }
    }
    if saw_auth {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }
    Ok(None)
}

async fn try_baidu_cloud_hls(
    rt: &NetdiskRuntime,
    saved_path: &str,
    cookie: &str,
    bdstoken: &str,
) -> AuvResult<Option<ResolvedStream>> {
    let ck = compact_cookie_for_url(cookie);
    let build_url = |tier: &str, ad_token: Option<&str>| -> String {
        let mut m3u8_u = Url::parse("https://pan.baidu.com/api/streaming").unwrap();
        {
            let mut q = m3u8_u.query_pairs_mut();
            q.append_pair("app_id", "250528")
                .append_pair("clienttype", "0")
                .append_pair("channel", "chunlei")
                .append_pair("web", "1")
                .append_pair("isplayer", "1")
                .append_pair("check_blue", "1")
                .append_pair("type", tier);
            if !bdstoken.is_empty() {
                q.append_pair("bdstoken", bdstoken);
            }
            q.append_pair("path", saved_path);
            if let Some(tok) = ad_token {
                q.append_pair("adToken", tok);
            }
        }
        m3u8_u.to_string()
    };

    for tier in [
        "M3U8_AUTO_4K",
        "M3U8_AUTO_1080",
        "M3U8_AUTO_720",
        "M3U8_AUTO_480",
    ] {
        let first_url = build_url(tier, None);
        let mut req1 = HttpRequest::get(&first_url);
        req1.ua = Some(BROWSER_HTML_UA.to_string());
        req1.origin = Some(BAIDU_ORIGIN.to_string());
        req1.referer = Some(BAIDU_DISK_REFERER.to_string());
        req1.cookie = Some(cookie.to_string());
        let Ok(res1) = rt.transport.send(req1).await else {
            continue;
        };
        let mut text = res1.text();
        let mut verified_url = if !res1.final_url.is_empty() {
            res1.final_url
        } else {
            first_url.clone()
        };

        // Baidu returns HTTP 400 + `{ "errno": 133, "adToken": "..." }` on the first hit;
        // immediately follow up with `&adToken=...` to obtain the full-speed `#EXTM3U`!
        if !text.contains("#EXTM3U") && text.trim_start().starts_with('{') {
            if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                let errno = parsed.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
                if matches!(errno, -6 | -4) {
                    return Err(AuvError::auth_required(
                        CloudProvider::Baidu,
                        "百度网盘登录已失效，请重新扫码登录",
                    ));
                }
                if errno == 133 {
                    if let Some(ad_token) = parsed
                        .get("adToken")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                    {
                        let second_url = build_url(tier, Some(ad_token));
                        let mut req2 = HttpRequest::get(&second_url);
                        req2.ua = Some(BROWSER_HTML_UA.to_string());
                        req2.origin = Some(BAIDU_ORIGIN.to_string());
                        req2.referer = Some(BAIDU_DISK_REFERER.to_string());
                        req2.cookie = Some(cookie.to_string());
                        if let Ok(res2) = rt.transport.send(req2).await {
                            text = res2.text();
                            verified_url = if !res2.final_url.is_empty() {
                                res2.final_url
                            } else {
                                second_url
                            };
                        }
                    }
                }
            }
        }

        if text.contains("#EXTM3U") {
            let label = tier.strip_prefix("M3U8_AUTO_").unwrap_or("1080").to_string();
            let proxied = rt.proxied_media_url(
                &verified_url,
                &ProxyUrlOptions {
                    ua: Some(BROWSER_HTML_UA.to_string()),
                    referer: Some(BAIDU_DISK_REFERER.to_string()),
                    origin: Some(BAIDU_ORIGIN.to_string()),
                    cookie: Some(ck.clone()),
                    is_media_stream: true,
                    is_cloud_netdisk: true,
                    ..Default::default()
                },
            );
            let mut headers = HashMap::new();
            headers.insert("User-Agent".to_string(), BROWSER_HTML_UA.to_string());
            headers.insert("Referer".to_string(), BAIDU_DISK_REFERER.to_string());
            headers.insert("Origin".to_string(), BAIDU_ORIGIN.to_string());
            headers.insert("Cookie".to_string(), ck);
            return Ok(Some(ResolvedStream {
                stream_url: proxied,
                raw_url: verified_url,
                upstream_host: "嘟嘟云盘".to_string(),
                format: "hls".to_string(),
                resolution_label: Some(label),
                headers,
                subtitles: Vec::new(),
            }));
        }
    }
    Ok(None)
}

async fn resolve_owned_path(
    rt: &NetdiskRuntime,
    saved_path: &str,
    file_name: &str,
    cookie: &str,
    bdstoken: &str,
    prefer_raw: bool,
) -> AuvResult<ResolvedStream> {
    if prefer_raw {
        if let Some(raw) = try_baidu_raw_download(rt, saved_path, file_name, cookie).await? {
            return Ok(raw);
        }
        // For non-SVIP accounts where Baidu blocks PCS `dlink` with 403, gracefully fall back
        // to verified `/api/streaming` M3U8_AUTO_4K/1080 instead of failing with "源站拒绝访问".
        if let Some(hls) = try_baidu_cloud_hls(rt, saved_path, cookie, bdstoken).await? {
            return Ok(hls);
        }
        return Err(AuvError::Other(
            "无法获取百度网盘原画直链，请重试或手动切换普画线路".into(),
        ));
    }

    if let Some(hls) = try_baidu_cloud_hls(rt, saved_path, cookie, bdstoken).await? {
        return Ok(hls);
    }
    if let Some(raw) = try_baidu_raw_download(rt, saved_path, file_name, cookie).await? {
        return Ok(raw);
    }
    Err(AuvError::Other(
        "无法获取百度网盘转码播放流，请重试或手动切换其他线路".into(),
    ))
}

pub async fn resolve_play_playback(
    rt: &NetdiskRuntime,
    proto_url: &str,
    prefer_raw_hint: bool,
) -> AuvResult<ResolvedStream> {
    let base_cookie = rt.credentials().baidu_cookie;
    if base_cookie.trim().is_empty() {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "请先登录百度网盘",
        ));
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

    if proto_url.starts_with("nd:baidu:share:") {
        let share_url = url_dec(&proto_url["nd:baidu:share:".len()..]);
        let outcome = list_share_episodes_outcome(rt, &share_url).await?;
        if outcome.share_dead {
            return Err(AuvError::ShareDead(
                "该百度网盘分享已失效，请切换其他线路".into(),
            ));
        }
        if let Some(first) = outcome.episodes.first() {
            let resolved = Box::pin(resolve_play_playback(rt, &first.url, prefer_raw)).await?;
            rt.alias_tracked_temp_episode(&first.url, proto_url);
            return Ok(resolved);
        }
        if outcome.auth_required {
            return Err(AuvError::auth_required(
                CloudProvider::Baidu,
                "百度网盘登录已失效，请重新扫码登录",
            ));
        }
        return Err(AuvError::ShareDead(
            "该百度网盘分享未找到可播视频，请切换其他线路".into(),
        ));
    }

    if proto_url.starts_with("nd:baidu:direct:") || proto_url.starts_with("nd:baidu:directhls:") {
        let enc = proto_url
            .strip_prefix("nd:baidu:directhls:")
            .or_else(|| proto_url.strip_prefix("nd:baidu:direct:"))
            .unwrap_or("");
        let saved_path = url_dec(enc);
        let file_name = saved_path
            .rsplit('/')
            .next()
            .unwrap_or("video.mp4")
            .to_string();
        let bdstoken = fetch_bdstoken_public(rt, &base_cookie, BAIDU_DISK_REFERER).await;
        return resolve_owned_path(
            rt,
            &saved_path,
            &file_name,
            &base_cookie,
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
        return Err(AuvError::ShareDead(
            "该百度网盘分享已失效，请切换其他线路".into(),
        ));
    }
    let bdstoken = fetch_bdstoken_public(rt, &boot.cookie, &boot.referer).await;
    let temp_dir = format!("/{}", CLOUD_TEMP_DIR_NAME);

    // Serialize TVBox缓存 lookup + transfer against concurrent exit-cleanup deletions.
    let temp_lock = rt.temp_op_lock(CloudProvider::Baidu);
    let _temp_guard = temp_lock.lock().await;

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

    // Reuse cached file in `/TVBox缓存` if present & not recently deleted; fall through to fresh
    // transfer if the cached entry fails (e.g. just deleted by async cleanup).
    if let Ok(cached) = list_temp_dir_items(rt, &temp_dir, &boot.cookie).await {
        if let Some(hit) = cached.iter().find(|it| {
            !it.is_dir
                && it.server_filename == file_name
                && !rt.is_temp_recently_deleted(CloudProvider::Baidu, &it.path)
        }) {
            match resolve_owned_path(
                rt,
                &hit.path,
                &file_name,
                &boot.cookie,
                &bdstoken,
                prefer_raw,
            )
            .await
            {
                Ok(mut stream) => {
                    rt.track_temp_file(TrackedTempFile {
                        provider: CloudProvider::Baidu,
                        item_id: hit.path.clone(),
                        file_name: file_name.clone(),
                        extra_drive_id: None,
                        episode_url: proto_url.to_string(),
                    });
                    if let Some((surl_no1, _, _)) = extract_baidu_surl(&share_url) {
                        stream.subtitles = resolve_baidu_share_subtitles(
                            rt,
                            &boot.cookie,
                            &boot.referer,
                            &boot.share_id,
                            &boot.uk,
                            &bdstoken,
                            &surl_no1,
                            &temp_dir,
                            &file_name,
                            proto_url,
                        )
                        .await;
                    }
                    return Ok(stream);
                }
                Err(err @ AuvError::AuthRequired { .. }) => return Err(err),
                Err(_) => {
                    rt.mark_temp_deleted(CloudProvider::Baidu, &hit.path);
                    rt.untrack_temp_item(CloudProvider::Baidu, &hit.path);
                }
            }
        }
    }

    let do_transfer = |cookie: String,
                       referer: String,
                       share_id: String,
                       uk: String,
                       bdstoken: String,
                       fs_id: String,
                       temp_dir: String| async move {
        let mut tf_u = Url::parse(BAIDU_PAN_REF_URL)
            .unwrap()
            .join("/share/transfer")
            .unwrap();
        tf_u.query_pairs_mut()
            .append_pair("shareid", &share_id)
            .append_pair("from", &uk)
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
        tf_req.referer = Some(referer);
        tf_req.cookie = Some(cookie);
        rt.transport.send(tf_req).await
    };

    let tf_res = do_transfer(
        boot.cookie.clone(),
        boot.referer.clone(),
        boot.share_id.clone(),
        boot.uk.clone(),
        bdstoken.clone(),
        fs_id.to_string(),
        temp_dir.clone(),
    )
    .await?;
    let mut tv: Value = tf_res.json().unwrap_or(Value::Null);
    let mut errno = tv.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    if matches!(errno, -4 | -6) {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }

    // Auto-purge `/TVBox缓存` + recycle bin on quota error and retry transfer once
    let show_msg = tv.get("show_msg").and_then(|v| v.as_str());
    if errno != 0
        && (errno == -30 || errno == 111 || is_quota_error(Some(errno), show_msg))
    {
        let _ = cleanup::cleanup_baidu_temp_unlocked(rt, &HashSet::new()).await;
        if let Ok(retry_res) = do_transfer(
            boot.cookie.clone(),
            boot.referer.clone(),
            boot.share_id.clone(),
            boot.uk.clone(),
            bdstoken.clone(),
            fs_id.to_string(),
            temp_dir.clone(),
        )
        .await
        {
            tv = retry_res.json().unwrap_or(Value::Null);
            errno = tv.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        }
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

    rt.clear_temp_deleted(CloudProvider::Baidu, &saved_path);
    rt.track_temp_file(TrackedTempFile {
        provider: CloudProvider::Baidu,
        item_id: saved_path.clone(),
        file_name: file_name.clone(),
        extra_drive_id: None,
        episode_url: proto_url.to_string(),
    });

    let mut stream =
        resolve_owned_path(rt, &saved_path, &file_name, &boot.cookie, &bdstoken, prefer_raw).await?;
    if let Some((surl_no1, _, _)) = extract_baidu_surl(&share_url) {
        stream.subtitles = resolve_baidu_share_subtitles(
            rt,
            &boot.cookie,
            &boot.referer,
            &boot.share_id,
            &boot.uk,
            &bdstoken,
            &surl_no1,
            &temp_dir,
            &file_name,
            proto_url,
        )
        .await;
    }
    Ok(stream)
}

#[allow(clippy::too_many_arguments)]
async fn resolve_baidu_share_subtitles(
    rt: &NetdiskRuntime,
    cookie: &str,
    referer: &str,
    share_id: &str,
    uk: &str,
    bdstoken: &str,
    surl_no1: &str,
    temp_dir: &str,
    video_file_name: &str,
    episode_url: &str,
) -> Vec<ExternalSubtitle> {
    let Some((video_count, candidates)) = rt.get_share_subtitles(CloudProvider::Baidu, surl_no1)
    else {
        return Vec::new();
    };
    let matched = match_subtitles_for_video(&candidates, video_file_name, video_count);
    if matched.is_empty() {
        return Vec::new();
    }

    let existing = list_temp_dir_items(rt, temp_dir, cookie)
        .await
        .unwrap_or_default();
    let mut ready_paths: Vec<(String, String)> = Vec::new();
    let mut to_transfer: Vec<&ShareSubtitleEntry> = Vec::new();
    for entry in matched {
        if let Some(hit) = existing.iter().find(|it| {
            !it.is_dir
                && it.server_filename == entry.file_name
                && !rt.is_temp_recently_deleted(CloudProvider::Baidu, &it.path)
        }) {
            ready_paths.push((hit.path.clone(), entry.file_name.clone()));
            rt.track_temp_file(TrackedTempFile {
                provider: CloudProvider::Baidu,
                item_id: hit.path.clone(),
                file_name: entry.file_name.clone(),
                extra_drive_id: None,
                episode_url: episode_url.to_string(),
            });
        } else {
            to_transfer.push(entry);
        }
    }

    if !to_transfer.is_empty() && !share_id.is_empty() && !uk.is_empty() {
        let fsid_csv: String = to_transfer
            .iter()
            .map(|e| e.file_id.as_str())
            .collect::<Vec<_>>()
            .join(",");
        let mut tf_u = Url::parse(BAIDU_PAN_REF_URL)
            .unwrap()
            .join("/share/transfer")
            .unwrap();
        tf_u.query_pairs_mut()
            .append_pair("shareid", share_id)
            .append_pair("from", uk)
            .append_pair("channel", "chunlei")
            .append_pair("web", "1")
            .append_pair("clienttype", "0")
            .append_pair("app_id", "250528")
            .append_pair("ondup", "overwrite");
        if !bdstoken.is_empty() {
            tf_u.query_pairs_mut().append_pair("bdstoken", bdstoken);
        }
        let mut tf_req = HttpRequest::post_form(
            tf_u.to_string(),
            format!("fsidlist=%5B{}%5D&path={}", fsid_csv, url_enc(temp_dir)),
        );
        tf_req.ua = Some(BROWSER_HTML_UA.to_string());
        tf_req.referer = Some(referer.to_string());
        tf_req.cookie = Some(cookie.to_string());
        tf_req.timeout_ms = Some(4_500);
        if let Ok(tf_res) = rt.transport.send(tf_req).await {
            let tv: Value = tf_res.json().unwrap_or(Value::Null);
            let list = tv.pointer("/extra/list").and_then(|v| v.as_array());
            for (idx, entry) in to_transfer.iter().enumerate() {
                let p = list
                    .and_then(|arr| arr.get(idx))
                    .and_then(|x| x.get("to"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("{}/{}", temp_dir, entry.file_name));
                rt.clear_temp_deleted(CloudProvider::Baidu, &p);
                rt.track_temp_file(TrackedTempFile {
                    provider: CloudProvider::Baidu,
                    item_id: p.clone(),
                    file_name: entry.file_name.clone(),
                    extra_drive_id: None,
                    episode_url: episode_url.to_string(),
                });
                ready_paths.push((p, entry.file_name.clone()));
            }
        }
    }

    if ready_paths.is_empty() {
        return Vec::new();
    }

    let ck = compact_cookie_for_url(cookie);
    let mut out = Vec::new();
    for (saved_path, fname) in ready_paths {
        if let Ok(Some(sub_stream)) = try_baidu_raw_download(rt, &saved_path, &fname, cookie).await
        {
            let ua = sub_stream
                .headers
                .get("User-Agent")
                .cloned()
                .unwrap_or_else(|| BAIDU_DL_UAS[0].to_string());
            let format = infer_subtitle_format(&fname, None);
            let lang = infer_subtitle_lang(&fname);
            let proxied = rt.proxied_media_url(
                &sub_stream.raw_url,
                &ProxyUrlOptions {
                    ua: Some(ua),
                    referer: None,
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
    }
    dedupe_external_subtitles(out)
}
