use crate::error::{AuvError, AuvResult};
use crate::http::{HttpRequest, HttpTransport};
use crate::model::{
    CategoryPayload, CloudProvider, HomePayload, TvBoxSite, VodCategory, VodDetail, VodEpisode,
    VodItem, VodPlayLine,
};
use crate::search::filter_and_rank_vod_items;
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use url::Url;

fn adult_filter_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"伦理|福利|情色|三级").unwrap())
}

fn direct_media_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\.(m3u8|mp4|mkv|flv|ts|webm|mov)(\?|#|$)").unwrap())
}

fn spam_ep_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)公众号|加微信|下载APP|网址发布").unwrap())
}

fn html_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
}

pub fn is_direct_playable_stream_url(raw_url: &str) -> bool {
    let lower = raw_url.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if lower.starts_with("nd:")
        || lower.starts_with("bili:")
        || lower.starts_with("quark:")
        || lower.starts_with("quark-direct:")
        || lower.starts_with("quark-share:")
        || lower.starts_with("javaspider:")
        || lower.starts_with("magnet:")
    {
        return true;
    }
    direct_media_re().is_match(&lower)
}

pub fn extract_stream_hostname(raw_url: &str) -> Option<String> {
    let lower = raw_url.trim().to_ascii_lowercase();
    if lower.starts_with("nd:quark:")
        || lower.starts_with("quark:")
        || lower.starts_with("quark-direct:")
        || lower.starts_with("quark-share:")
    {
        return Some("夸父云盘".to_string());
    }
    if lower.starts_with("nd:uc:") {
        return Some("优汐云盘".to_string());
    }
    if lower.starts_with("nd:baidu:") {
        return Some("嘟嘟云盘".to_string());
    }
    if lower.starts_with("nd:ali:") {
        return Some("阿狸云盘".to_string());
    }
    if lower.starts_with("nd:pan123:") {
        return Some("123云盘".to_string());
    }
    if lower.starts_with("bili:") {
        return Some("哔哩直连".to_string());
    }
    if lower.starts_with("javaspider:") {
        return Some("爬虫直连".to_string());
    }
    Url::parse(raw_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

pub fn compute_stream_fingerprint(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("nd:")
        || lower.starts_with("bili:")
        || lower.starts_with("quark:")
        || lower.starts_with("javaspider:")
        || lower.starts_with("magnet:")
    {
        return lower;
    }
    if let Ok(u) = Url::parse(trimmed) {
        return format!(
            "{}{}",
            u.host_str().unwrap_or("").to_ascii_lowercase(),
            u.path().trim_end_matches('/').to_ascii_lowercase()
        );
    }
    trimmed.split('?').next().unwrap_or(trimmed).to_ascii_lowercase()
}

pub fn parse_vod_play_matrix(
    play_from_raw: &str,
    play_url_raw: &str,
    site_key: &str,
    site_name: &str,
) -> Vec<VodPlayLine> {
    let from_arr: Vec<&str> = if play_from_raw.trim().is_empty() {
        vec!["默认线路"]
    } else {
        play_from_raw
            .split("$$$")
            .map(|s| {
                let t = s.trim();
                if t.is_empty() { "线路" } else { t }
            })
            .collect()
    };
    let url_groups: Vec<&str> = play_url_raw.split("$$$").collect();

    let mut candidates: Vec<(VodPlayLine, bool)> = Vec::new();
    for (i, group_str) in url_groups.iter().enumerate() {
        let g = group_str.trim();
        if g.is_empty() {
            continue;
        }
        let raw_line_name = from_arr
            .get(i)
            .copied()
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("线路 {}", i + 1));

        let mut episodes = Vec::new();
        for (idx, part) in g.split('#').map(|s| s.trim()).filter(|s| !s.is_empty()).enumerate() {
            let (ep_name, ep_url) = match part.find('$') {
                Some(pos) => {
                    let n = part[..pos].trim();
                    let u = part[pos + 1..].trim();
                    (
                        if n.is_empty() {
                            format!("第 {} 集", idx + 1)
                        } else {
                            n.to_string()
                        },
                        u.to_string(),
                    )
                }
                None => (format!("第 {} 集", idx + 1), part.to_string()),
            };
            if ep_url.is_empty() || spam_ep_re().is_match(&ep_name) {
                continue;
            }
            let lower = ep_url.to_ascii_lowercase();
            let netdisk_type = if lower.contains("quark") {
                Some(CloudProvider::Quark)
            } else if lower.contains("/s/") && lower.contains("uc") {
                Some(CloudProvider::Uc)
            } else if lower.contains("alipan") || lower.contains("aliyun") {
                Some(CloudProvider::Ali)
            } else if lower.contains("baidu") {
                Some(CloudProvider::Baidu)
            } else if lower.contains("123pan") || lower.contains("123684") || lower.contains("123865") {
                Some(CloudProvider::Pan123)
            } else {
                None
            };
            let ep_lower = ep_name.to_ascii_lowercase();
            let line_lower = raw_line_name.to_ascii_lowercase();
            episodes.push(VodEpisode {
                name: ep_name,
                sub_label: None,
                url: ep_url,
                is_4k: ep_lower.contains("4k")
                    || ep_lower.contains("2160p")
                    || ep_lower.contains("uhd")
                    || ep_lower.contains("原画")
                    || line_lower.contains("4k")
                    || line_lower.contains("2160p"),
                is_mkv: lower.contains(".mkv"),
                is_magnet: lower.starts_with("magnet:") || lower.ends_with(".torrent"),
                netdisk_type,
                requires_auth: false,
                headers: HashMap::new(),
            });
        }

        if let Some(first) = episodes.first() {
            let is_direct =
                is_direct_playable_stream_url(&first.url) || first.netdisk_type.is_some();
            let upstream_host = extract_stream_hostname(&first.url);
            let fp = compute_stream_fingerprint(&first.url);
            let display_name = if raw_line_name.starts_with(site_name) {
                raw_line_name
            } else {
                format!("{} · {}", site_name, raw_line_name)
            };
            candidates.push((
                VodPlayLine {
                    name: display_name,
                    site_key: site_key.to_string(),
                    site_name: site_name.to_string(),
                    upstream_host,
                    stream_fingerprint: Some(fp),
                    cloud_provider: first.netdisk_type,
                    share_url: None,
                    episodes,
                },
                is_direct,
            ));
        }
    }

    let has_direct = candidates.iter().any(|(_, d)| *d);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (line, is_direct) in candidates {
        if has_direct && !is_direct {
            continue;
        }
        let fp = line
            .stream_fingerprint
            .clone()
            .unwrap_or_else(|| line.name.clone());
        if seen.insert(fp) {
            out.push(line);
        }
    }
    out
}

pub fn strip_html_tags(raw: &str) -> String {
    let mut s = raw.to_string();
    while let Some(start) = s.find("<![CDATA[") {
        if let Some(end_rel) = s[start + 9..].find("]]>") {
            let end = start + 9 + end_rel;
            let inner = s[start + 9..end].to_string();
            s.replace_range(start..end + 3, &inner);
        } else {
            break;
        }
    }
    html_tag_re()
        .replace_all(&s, "")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

fn parse_xml_tag(block: &str, tag: &str) -> String {
    let pattern = format!(r"(?is)<{0}[^>]*>([\s\S]*?)</{0}>", tag);
    Regex::new(&pattern)
        .ok()
        .and_then(|re| re.captures(block))
        .and_then(|c| c.get(1))
        .map(|m| strip_html_tags(m.as_str()))
        .unwrap_or_default()
}

struct ParsedMacXml {
    categories: Vec<VodCategory>,
    items: Vec<VodItem>,
    details: Vec<VodDetail>,
    page_count: u32,
}

fn parse_maccms_xml(xml_text: &str, site: &TvBoxSite) -> ParsedMacXml {
    let ty_re = Regex::new(r#"(?is)<ty\s+id="([^"]+)"[^>]*>([\s\S]*?)</ty>"#).unwrap();
    let mut categories = Vec::new();
    for cap in ty_re.captures_iter(xml_text) {
        let id = cap[1].trim().to_string();
        let name = strip_html_tags(&cap[2]);
        if !name.is_empty() && !adult_filter_re().is_match(&name) {
            categories.push(VodCategory {
                type_id: id,
                type_name: name,
            });
        }
    }

    let page_count = Regex::new(r#"(?i)<list[^>]*pagecount="(\d+)""#)
        .unwrap()
        .captures(xml_text)
        .and_then(|c| c[1].parse::<u32>().ok())
        .unwrap_or(1)
        .max(1);

    let video_re = Regex::new(r"(?is)<video>([\s\S]*?)</video>").unwrap();
    let dd_re = Regex::new(r#"(?is)<dd(?:\s+flag="([^"]*)")?[^>]*>([\s\S]*?)</dd>"#).unwrap();
    let mut items = Vec::new();
    let mut details = Vec::new();

    for cap in video_re.captures_iter(xml_text) {
        let block = &cap[1];
        let vod_id = parse_xml_tag(block, "id");
        let vod_name = parse_xml_tag(block, "name");
        let type_name = parse_xml_tag(block, "type");
        if vod_id.is_empty() || vod_name.is_empty() || adult_filter_re().is_match(&type_name) {
            continue;
        }
        let vod_pic = parse_xml_tag(block, "pic");
        let vod_remarks = parse_xml_tag(block, "note");
        let vod_year = parse_xml_tag(block, "year");
        let vod_area = parse_xml_tag(block, "area");
        let vod_actor = parse_xml_tag(block, "actor");
        let vod_director = parse_xml_tag(block, "director");
        let vod_content = parse_xml_tag(block, "des");

        items.push(VodItem {
            vod_id: vod_id.clone(),
            vod_name: vod_name.clone(),
            vod_pic: vod_pic.clone(),
            vod_remarks: non_empty(vod_remarks.clone()),
            vod_year: non_empty(vod_year.clone()),
            vod_score: None,
            vod_tag: None,
            site_key: site.key.clone(),
            site_name: site.name.clone(),
            is_meta_search: false,
        });

        let mut from_parts = Vec::new();
        let mut url_parts = Vec::new();
        for dcap in dd_re.captures_iter(block) {
            from_parts.push(
                dcap.get(1)
                    .map(|m| strip_html_tags(m.as_str()))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "默认".to_string()),
            );
            url_parts.push(strip_html_tags(&dcap[2]));
        }
        let play_lines = parse_vod_play_matrix(
            &from_parts.join("$$$"),
            &url_parts.join("$$$"),
            &site.key,
            &site.name,
        );
        details.push(VodDetail {
            vod_id,
            vod_name,
            vod_pic,
            type_name: non_empty(type_name),
            vod_year: non_empty(vod_year),
            vod_area: non_empty(vod_area),
            vod_remarks: non_empty(vod_remarks),
            vod_score: None,
            vod_actor: non_empty(vod_actor),
            vod_director: non_empty(vod_director),
            vod_content: non_empty(vod_content),
            site_key: site.key.clone(),
            site_name: site.name.clone(),
            play_lines,
        });
    }

    ParsedMacXml {
        categories,
        items,
        details,
        page_count,
    }
}

fn non_empty(s: String) -> Option<String> {
    if s.trim().is_empty() {
        None
    } else {
        Some(s)
    }
}

fn val_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn build_query_url(base_api: &str, params: &[(&str, &str)]) -> AuvResult<String> {
    let mut u = Url::parse(base_api.trim()).map_err(|e| AuvError::Parse(e.to_string()))?;
    for (k, v) in params {
        u.query_pairs_mut().append_pair(k, v);
    }
    Ok(u.to_string())
}

pub async fn maccms_home(transport: &dyn HttpTransport, site: &TvBoxSite) -> AuvResult<HomePayload> {
    let is_xml = site.site_type == 0 || site.api.to_ascii_lowercase().contains("/xml");
    let list_url = build_query_url(&site.api, &[("ac", "list")])?;
    let res = transport.send(HttpRequest::get(list_url)).await?;
    let text = res.text();

    if is_xml || text.trim_start().starts_with('<') {
        let parsed = parse_maccms_xml(&text, site);
        let mut cats = parsed.categories;
        if !site.categories.is_empty() {
            let allowed: HashSet<&String> = site.categories.iter().collect();
            let filtered: Vec<VodCategory> = cats
                .iter()
                .filter(|c| allowed.contains(&c.type_name))
                .cloned()
                .collect();
            if !filtered.is_empty() {
                cats = filtered;
            }
        }
        let detail_url = build_query_url(&site.api, &[("ac", "videolist"), ("pg", "1")])?;
        let rec = match transport.send(HttpRequest::get(detail_url)).await {
            Ok(dr) => {
                let dx = parse_maccms_xml(&dr.text(), site);
                if dx.items.is_empty() { parsed.items } else { dx.items }
            }
            Err(_) => parsed.items,
        };
        return Ok(HomePayload {
            categories: cats,
            recommend: rec,
        });
    }

    let data: Value = serde_json::from_str(&text).map_err(|e| AuvError::Parse(e.to_string()))?;
    let mut categories: Vec<VodCategory> = data
        .get("class")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let id = val_str(c.get("type_id"));
                    let name = val_str(c.get("type_name"));
                    if id.is_empty() || name.is_empty() || adult_filter_re().is_match(&name) {
                        None
                    } else {
                        Some(VodCategory {
                            type_id: id,
                            type_name: name,
                        })
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    if !site.categories.is_empty() {
        let allowed: HashSet<&String> = site.categories.iter().collect();
        let filtered: Vec<VodCategory> = categories
            .iter()
            .filter(|c| allowed.contains(&c.type_name))
            .cloned()
            .collect();
        if !filtered.is_empty() {
            categories = filtered;
        }
    }

    let rec_url = build_query_url(&site.api, &[("ac", "detail"), ("pg", "1")])?;
    let rec_data = match transport.send(HttpRequest::get(rec_url)).await {
        Ok(r) => serde_json::from_str::<Value>(&r.text()).unwrap_or_else(|_| data.clone()),
        Err(_) => data.clone(),
    };
    let list_arr = rec_data
        .get("list")
        .or_else(|| data.get("list"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let recommend = parse_json_vod_items(&list_arr, site);
    Ok(HomePayload {
        categories,
        recommend,
    })
}

fn parse_json_vod_items(arr: &[Value], site: &TvBoxSite) -> Vec<VodItem> {
    arr.iter()
        .filter(|it| !adult_filter_re().is_match(&val_str(it.get("type_name"))))
        .filter_map(|it| {
            let vod_id = val_str(it.get("vod_id"));
            let vod_name = val_str(it.get("vod_name"));
            if vod_id.is_empty() || vod_name.is_empty() {
                return None;
            }
            let score = val_str(it.get("vod_score"));
            Some(VodItem {
                vod_id,
                vod_name,
                vod_pic: val_str(it.get("vod_pic")),
                vod_remarks: non_empty(val_str(it.get("vod_remarks"))),
                vod_year: non_empty(val_str(it.get("vod_year"))),
                vod_score: if score.is_empty() || score == "0.0" {
                    None
                } else {
                    Some(score)
                },
                vod_tag: None,
                site_key: site.key.clone(),
                site_name: site.name.clone(),
                is_meta_search: false,
            })
        })
        .collect()
}

pub async fn maccms_category(
    transport: &dyn HttpTransport,
    site: &TvBoxSite,
    tid: &str,
    page: u32,
) -> AuvResult<CategoryPayload> {
    let is_xml = site.site_type == 0 || site.api.to_ascii_lowercase().contains("/xml");
    let ac = if is_xml { "videolist" } else { "detail" };
    let pg_s = page.to_string();
    let url = build_query_url(&site.api, &[("ac", ac), ("t", tid), ("pg", &pg_s)])?;
    let text = transport.send(HttpRequest::get(url)).await?.text();

    if is_xml || text.trim_start().starts_with('<') {
        let parsed = parse_maccms_xml(&text, site);
        return Ok(CategoryPayload {
            list: parsed.items,
            page,
            page_count: parsed.page_count,
        });
    }

    let data: Value = serde_json::from_str(&text).map_err(|e| AuvError::Parse(e.to_string()))?;
    let list_arr = data
        .get("list")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let page_num = val_str(data.get("page")).parse::<u32>().unwrap_or(page);
    let page_count = val_str(data.get("pagecount"))
        .parse::<u32>()
        .unwrap_or(page_num);

    Ok(CategoryPayload {
        list: parse_json_vod_items(&list_arr, site),
        page: page_num,
        page_count,
    })
}

pub async fn maccms_detail(
    transport: &dyn HttpTransport,
    site: &TvBoxSite,
    vod_id: &str,
) -> AuvResult<Option<VodDetail>> {
    let is_xml = site.site_type == 0 || site.api.to_ascii_lowercase().contains("/xml");
    let ac = if is_xml { "videolist" } else { "detail" };
    let url = build_query_url(&site.api, &[("ac", ac), ("ids", vod_id)])?;
    let text = transport.send(HttpRequest::get(url)).await?.text();

    if is_xml || text.trim_start().starts_with('<') {
        let parsed = parse_maccms_xml(&text, site);
        return Ok(parsed.details.into_iter().next());
    }

    let data: Value = serde_json::from_str(&text).map_err(|e| AuvError::Parse(e.to_string()))?;
    let Some(item) = data
        .get("list")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    else {
        return Ok(None);
    };

    let play_lines = parse_vod_play_matrix(
        &val_str(item.get("vod_play_from")),
        &val_str(item.get("vod_play_url")),
        &site.key,
        &site.name,
    );
    let score = val_str(item.get("vod_score"));

    Ok(Some(VodDetail {
        vod_id: {
            let id = val_str(item.get("vod_id"));
            if id.is_empty() { vod_id.to_string() } else { id }
        },
        vod_name: val_str(item.get("vod_name")),
        vod_pic: val_str(item.get("vod_pic")),
        type_name: non_empty(val_str(item.get("type_name"))),
        vod_year: non_empty(val_str(item.get("vod_year"))),
        vod_area: non_empty(val_str(item.get("vod_area"))),
        vod_remarks: non_empty(val_str(item.get("vod_remarks"))),
        vod_score: if score.is_empty() || score == "0.0" {
            None
        } else {
            Some(score)
        },
        vod_actor: non_empty(strip_html_tags(&val_str(item.get("vod_actor")))),
        vod_director: non_empty(strip_html_tags(&val_str(item.get("vod_director")))),
        vod_content: non_empty(strip_html_tags(&val_str(item.get("vod_content")))),
        site_key: site.key.clone(),
        site_name: site.name.clone(),
        play_lines,
    }))
}

pub struct FallbackVodUpstream {
    pub id: &'static str,
    pub label: &'static str,
    pub api: &'static str,
}

/// Live-verified MacCMS V10 JSON VOD stations ordered with fastest mainland-reachable stations first.
pub const TIER1_VOD_UPSTREAMS: &[FallbackVodUpstream] = &[
    FallbackVodUpstream {
        id: "ffzy",
        label: "非凡影视",
        api: "https://api.ffzyapi.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "iqiyi",
        label: "爱奇艺资源",
        api: "https://iqiyizyapi.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "mdzy",
        label: "魔都资源",
        api: "https://www.mdzyapi.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "bdzy",
        label: "百度资源",
        api: "https://api.apibdzy.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "hongniu",
        label: "红牛资源",
        api: "https://www.hongniuzy2.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "jinying",
        label: "金鹰点播",
        api: "https://jinyingzy.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "ruyi",
        label: "如意资源",
        api: "https://cj.rycjapi.com/api.php/provide/vod/",
    },
    FallbackVodUpstream {
        id: "uku",
        label: "优酷资源",
        api: "https://api.ukuapi88.com/api.php/provide/vod/",
    },
];

pub fn pick_fallback_vod_upstream(site_key: &str, api: &str) -> &'static FallbackVodUpstream {
    let mut h: u32 = 0;
    for b in site_key.bytes().chain(api.bytes()) {
        h = h.wrapping_mul(31).wrapping_add(b as u32);
    }
    &TIER1_VOD_UPSTREAMS[(h as usize) % TIER1_VOD_UPSTREAMS.len()]
}

pub async fn maccms_search_fallback_for_site(
    transport: &dyn HttpTransport,
    site: &TvBoxSite,
    keyword: &str,
) -> Vec<VodItem> {
    let upstream = pick_fallback_vod_upstream(&site.key, &site.api);
    let proxy_site = TvBoxSite {
        key: site.key.clone(),
        name: site.name.clone(),
        site_type: 1,
        api: upstream.api.to_string(),
        searchable: true,
        ..Default::default()
    };
    let mut hits = maccms_search(transport, &proxy_site, keyword)
        .await
        .unwrap_or_default();
    for item in &mut hits {
        item.vod_id = format!("maccms_fb::{}@@{}", upstream.api, item.vod_id);
        item.site_key = site.key.clone();
        item.site_name = site.name.clone();
    }
    hits
}

pub async fn maccms_search(
    transport: &dyn HttpTransport,
    site: &TvBoxSite,
    keyword: &str,
) -> AuvResult<Vec<VodItem>> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(Vec::new());
    }
    let is_xml = site.site_type == 0 || site.api.to_ascii_lowercase().contains("/xml");
    let primary_ac = if is_xml { "videolist" } else { "detail" };

    for ac in if is_xml {
        vec![primary_ac]
    } else {
        vec!["detail", "videolist", "list"]
    } {
        let Ok(url) = build_query_url(&site.api, &[("ac", ac), ("wd", kw)]) else {
            continue;
        };
        let mut req = HttpRequest::get(url);
        req.timeout_ms = Some(3_500);
        let Ok(res) = transport.send(req).await else {
            continue;
        };
        let text = res.text();
        if is_xml || text.trim_start().starts_with('<') {
            let parsed = parse_maccms_xml(&text, site);
            let detail_map: HashMap<String, &VodDetail> = parsed
                .details
                .iter()
                .map(|d| (d.vod_id.clone(), d))
                .collect();
            let candidates = parsed
                .items
                .into_iter()
                .map(|it| {
                    let det = detail_map.get(&it.vod_id);
                    (
                        it,
                        None,
                        det.and_then(|d| d.vod_actor.clone()),
                        det.and_then(|d| d.vod_director.clone()),
                    )
                })
                .collect();
            let ranked = filter_and_rank_vod_items(candidates, kw);
            if !ranked.is_empty() {
                return Ok(ranked);
            }
            continue;
        }

        if let Ok(data) = serde_json::from_str::<Value>(&text) {
            if let Some(arr) = data.get("list").and_then(|v| v.as_array()) {
                let candidates = arr
                    .iter()
                    .filter(|raw| !adult_filter_re().is_match(&val_str(raw.get("type_name"))))
                    .filter_map(|raw| {
                        let vod_id = val_str(raw.get("vod_id"));
                        let vod_name = val_str(raw.get("vod_name"));
                        if vod_id.is_empty() || vod_name.is_empty() {
                            return None;
                        }
                        let item = VodItem {
                            vod_id,
                            vod_name,
                            vod_pic: val_str(raw.get("vod_pic")),
                            vod_remarks: non_empty(val_str(raw.get("vod_remarks"))),
                            vod_year: non_empty(val_str(raw.get("vod_year"))),
                            vod_score: None,
                            vod_tag: None,
                            site_key: site.key.clone(),
                            site_name: site.name.clone(),
                            is_meta_search: false,
                        };
                        Some((
                            item,
                            non_empty(val_str(raw.get("vod_sub"))),
                            non_empty(strip_html_tags(&val_str(raw.get("vod_actor")))),
                            non_empty(strip_html_tags(&val_str(raw.get("vod_director")))),
                        ))
                    })
                    .collect();
                let ranked = filter_and_rank_vod_items(candidates, kw);
                if !ranked.is_empty() {
                    return Ok(ranked);
                }
            }
        }
    }

    Ok(Vec::new())
}
