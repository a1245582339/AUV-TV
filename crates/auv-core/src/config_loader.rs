use crate::error::{AuvError, AuvResult};
use crate::http::{HttpRequest, HttpTransport};
use crate::model::{
    LoadedConfigResult, MultiRepoEntry, SiteCapability, TvBoxLiveSource, TvBoxSite,
    TvBoxSubscription,
};
use base64::Engine as _;
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

pub const SUBSCRIPTION_UA_CANDIDATES: &[&str] = &[
    "okhttp/3.15",
    "okhttp/4.12.0",
    "okhttp/5.0.0-alpha.14",
];

fn netdisk_api_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:wogg|muou|labi|duoduo|zhizhen|mihdr|ouge|erxiao|huban|shandian|huajuan|panwebshare|panwebsearch|pansearch|pansou|ypanso|bpanso|kkss|uuss|seedhub|yiso|xzso|s_zps|mipan|qupanso|kkpan|aipan|123pan|alist|juhepan|jhpan)").unwrap()
    })
}

fn netdisk_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"玩偶|木偶|蜡笔|多多|至臻|欧哥|讴歌|二小|虎斑|花卷|聚合盘|聚合网盘|全盘|盘搜|易搜|四盘|盘她|盘他|优汐|夸父|嘟嘟|阿狸|觅盘|趣盘|网盘|云盘").unwrap()
    })
}

fn sports_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"球|体育|赛事").unwrap())
}

pub fn classify_site_capability(site: &TvBoxSite) -> SiteCapability {
    let api = site.api.trim();
    let api_lower = api.to_ascii_lowercase();
    let key = site.key.to_ascii_lowercase();
    let name = site.name.as_str();
    let combined_lower = format!("{} {} {}", key, name, api).to_lowercase();

    if api_lower.contains("mydrive")
        || api_lower.contains("config")
        || api_lower.contains("wexconfig")
        || key == "mdrive"
    {
        return SiteCapability::Config;
    }

    if api_lower == "csp_pushguard"
        || api_lower == "csp_pushagent"
        || api_lower == "csp_push"
        || api_lower == "csp_localfile"
        || (api.starts_with("csp_XPath") && site.ext.is_none())
        || name.contains("请勿信")
        || name.contains("请勿相信")
    {
        return SiteCapability::Notice;
    }

    let is_native_cms = matches!(site.site_type, 0 | 1 | 4);
    let is_sports = sports_re().is_match(name);
    if !is_native_cms
        && !is_sports
        && (netdisk_api_re().is_match(&api_lower) || netdisk_name_re().is_match(&combined_lower))
    {
        return SiteCapability::Netdisk;
    }

    if is_native_cms
        || api.ends_with(".js")
        || api_lower.contains("drpy")
        || api.contains("DouDou")
        || api.contains("Bili")
    {
        return SiteCapability::Ready;
    }

    SiteCapability::Bridge
}

pub fn is_different_redirect_domain(requested_url: &str, final_url: &str) -> bool {
    if final_url.is_empty() {
        return false;
    }
    let Ok(req) = Url::parse(requested_url) else {
        return false;
    };
    let Ok(fin) = Url::parse(final_url) else {
        return false;
    };
    let req_h = req
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase()
        .trim_start_matches("www.")
        .to_string();
    let fin_h = fin
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase()
        .trim_start_matches("www.")
        .to_string();
    !req_h.is_empty() && !fin_h.is_empty() && req_h != fin_h
}

pub async fn load_subscription_from_url(
    transport: &dyn HttpTransport,
    raw_input_url: &str,
) -> AuvResult<LoadedConfigResult> {
    let normalized_url = tvbox_core::url_norm::normalize_url(raw_input_url)
        .map_err(|e| AuvError::Parse(format!("无效的订阅地址: {}", e)))?;

    let mut last_http_err: Option<String> = None;
    let mut last_unwrap_err: Option<String> = None;
    let mut last_was_html = false;
    let mut last_final_url: Option<String> = None;
    let mut outcome_pair: Option<(tvbox_core::unwrap::UnwrapOutcome, String)> = None;

    for &ua in SUBSCRIPTION_UA_CANDIDATES {
        let mut req = HttpRequest::get(&normalized_url);
        req.ua = Some(ua.to_string());
        match transport.send(req).await {
            Ok(res) => {
                if !res.final_url.is_empty() {
                    last_final_url = Some(res.final_url.clone());
                }
                if !res.is_ok() {
                    last_http_err = Some(format!("HTTP {}", res.status));
                    continue;
                }
                if res.body.is_empty() {
                    last_unwrap_err = Some("订阅响应内容为空".to_string());
                    continue;
                }
                match tvbox_core::unwrap::unwrap_subscription_bytes(&res.body) {
                    Ok(unwrapped) => {
                        let fin = if res.final_url.is_empty() {
                            normalized_url.clone()
                        } else {
                            res.final_url
                        };
                        outcome_pair = Some((unwrapped, fin));
                        break;
                    }
                    Err(e) => {
                        if e.contains("HTML") {
                            last_was_html = true;
                        }
                        last_unwrap_err = Some(e);
                    }
                }
            }
            Err(e) => {
                last_http_err = Some(e.to_string());
            }
        }
    }

    let Some((unwrapped, final_url)) = outcome_pair else {
        if let Some(ref fin) = last_final_url {
            if is_different_redirect_domain(&normalized_url, fin) {
                if last_was_html {
                    return Err(AuvError::Other(format!(
                        "订阅地址已重定向至 {} 并返回网页内容，原域名可能已停用或更换，请更换最新有效地址",
                        fin
                    )));
                }
                return Err(AuvError::Other(format!(
                    "订阅地址已重定向至 {}，且目标内容不是有效的 TVBox 配置（{}）",
                    fin,
                    last_unwrap_err
                        .or(last_http_err)
                        .unwrap_or_else(|| "解析失败".to_string())
                )));
            }
        }
        if let Some(e) = last_unwrap_err {
            return Err(AuvError::Parse(e));
        }
        return Err(AuvError::Network(format!(
            "订阅地址请求失败 ({})",
            last_http_err.unwrap_or_else(|| "无法拉取订阅地址".to_string())
        )));
    };

    let parsed: Value = serde_json::from_str(&unwrapped.clean_json)
        .map_err(|e| AuvError::Parse(format!("订阅 JSON 解析失败: {}", e)))?;

    if unwrapped.kind == "multi" {
        let arr = parsed
            .get("urls")
            .or_else(|| parsed.get("storeHouse"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut repos = Vec::new();
        for item in arr {
            let u = item
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if u.is_empty() {
                continue;
            }
            let n = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(u)
                .trim();
            let resolved = tvbox_core::url_norm::resolve_relative_tvbox_url(&final_url, u);
            repos.push(MultiRepoEntry {
                name: n.to_string(),
                url: resolved,
            });
        }
        if repos.is_empty() {
            return Err(AuvError::Parse("多仓订阅中未找到有效的子仓库链接".into()));
        }
        return Ok(LoadedConfigResult::Multi {
            repos,
            source_url: raw_input_url.trim().to_string(),
            unwrap_layers: unwrapped.layers,
        });
    }

    let mut sites = Vec::new();
    if let Some(arr) = parsed.get("sites").and_then(|v| v.as_array()) {
        for s in arr {
            let key = s
                .get("key")
                .or_else(|| s.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let name = s
                .get("name")
                .or_else(|| s.get("key"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if key.is_empty() || name.is_empty() {
                continue;
            }

            let raw_api = s
                .get("api")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let api = if !raw_api.is_empty() && !raw_api.starts_with("csp_") {
                tvbox_core::url_norm::resolve_relative_tvbox_url(&final_url, &raw_api)
            } else {
                raw_api
            };

            let ext = match s.get("ext") {
                Some(Value::String(st)) => {
                    let trimmed = st.trim();
                    if trimmed.starts_with("./") || trimmed.starts_with("../") {
                        Some(tvbox_core::url_norm::resolve_relative_tvbox_url(
                            &final_url, trimmed,
                        ))
                    } else if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                Some(Value::Null) | None => None,
                Some(other) => Some(other.to_string()),
            };

            let jar = s
                .get("jar")
                .and_then(|v| v.as_str())
                .map(|j| j.trim())
                .filter(|j| !j.is_empty())
                .map(|j| tvbox_core::url_norm::resolve_relative_tvbox_url(&final_url, j));

            let default_type = if api.starts_with("csp_") { 3 } else { 1 };
            let site_type = s
                .get("type")
                .and_then(|v| v.as_i64())
                .map(|v| v as i32)
                .unwrap_or(default_type);

            let categories = s
                .get("categories")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|x| x.as_str().map(|t| t.trim().to_string()))
                        .filter(|t| !t.is_empty())
                        .collect()
                })
                .unwrap_or_default();

            let mut site_obj = TvBoxSite {
                key,
                name,
                site_type,
                api,
                searchable: s.get("searchable").and_then(|v| v.as_i64()).unwrap_or(1) != 0,
                quick_search: s.get("quickSearch").and_then(|v| v.as_i64()).unwrap_or(1) != 0,
                filterable: s.get("filterable").and_then(|v| v.as_i64()).unwrap_or(0) != 0,
                ext,
                jar,
                play_url: s
                    .get("playUrl")
                    .and_then(|v| v.as_str())
                    .map(|p| p.to_string()),
                timeout: s.get("timeout").and_then(|v| v.as_u64()).unwrap_or(15) as u32,
                categories,
                capability: None,
            };
            site_obj.capability = Some(classify_site_capability(&site_obj));
            sites.push(site_obj);
        }
    }

    let mut lives = Vec::new();
    if let Some(arr) = parsed.get("lives").and_then(|v| v.as_array()) {
        for lv in arr {
            let ua = lv.get("ua").and_then(|v| v.as_str()).map(|s| s.to_string());
            if let Some(url_str) = lv.get("url").and_then(|v| v.as_str()) {
                let u = url_str.trim();
                if !u.is_empty() {
                    lives.push(TvBoxLiveSource {
                        name: lv
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("电视直播")
                            .trim()
                            .to_string(),
                        source_type: lv.get("type").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
                        url: tvbox_core::url_norm::resolve_relative_tvbox_url(&final_url, u),
                        ua: ua.clone(),
                        epg: lv.get("epg").and_then(|v| v.as_str()).map(|s| s.to_string()),
                        logo: lv
                            .get("logo")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                    });
                }
            } else if let Some(channels) = lv.get("channels").and_then(|v| v.as_array()) {
                for ch in channels {
                    let ch_name = ch
                        .get("name")
                        .or_else(|| lv.get("group"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("电视直播")
                        .trim()
                        .to_string();
                    if let Some(urls) = ch.get("urls").and_then(|v| v.as_array()) {
                        for raw_u in urls.iter().filter_map(|x| x.as_str()) {
                            let mut candidate = raw_u.trim().to_string();
                            if candidate.starts_with("proxy://") {
                                if let Some(idx) = candidate.find("ext=") {
                                    let token = candidate[idx + 4..].split('&').next().unwrap_or("");
                                    let norm = token.replace('-', "+").replace('_', "/");
                                    let pad = match norm.len() % 4 {
                                        2 => format!("{}==", norm),
                                        3 => format!("{}=", norm),
                                        _ => norm,
                                    };
                                    if let Ok(decoded) =
                                        base64::engine::general_purpose::STANDARD.decode(pad)
                                    {
                                        if let Ok(s) = String::from_utf8(decoded) {
                                            candidate = s.trim().to_string();
                                        }
                                    }
                                }
                            }
                            if !candidate.is_empty() && !candidate.starts_with("proxy://") {
                                lives.push(TvBoxLiveSource {
                                    name: ch_name.clone(),
                                    source_type: 0,
                                    url: tvbox_core::url_norm::resolve_relative_tvbox_url(
                                        &final_url, &candidate,
                                    ),
                                    ua: ua.clone(),
                                    epg: None,
                                    logo: None,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    let spider = parsed
        .get("spider")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| tvbox_core::url_norm::resolve_relative_tvbox_url(&final_url, s));

    let wallpaper = parsed
        .get("wallpaper")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| tvbox_core::url_norm::normalize_url(s).unwrap_or_else(|_| s.to_string()));

    let logo = parsed
        .get("logo")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| tvbox_core::url_norm::resolve_relative_tvbox_url(&final_url, s));

    let str_array = |field: &str| -> Vec<String> {
        parsed
            .get(field)
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;

    Ok(LoadedConfigResult::Single {
        subscription: TvBoxSubscription {
            source_url: raw_input_url.trim().to_string(),
            normalized_url,
            spider,
            wallpaper,
            logo,
            sites,
            lives,
            flags: str_array("flags"),
            hosts: str_array("hosts"),
            ads: str_array("ads"),
            unwrap_layers: unwrapped.layers,
            loaded_at_ms: now_ms,
        },
    })
}
