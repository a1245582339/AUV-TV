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

pub const SPIDER_FLAG_PREFIX: &str = "spiderflag::";
pub const AUV_PLAY_FLAG_HEADER: &str = "X-Auv-Play-Flag";

pub fn encode_spider_flag_url(flag: &str, raw_id: &str) -> String {
    let enc_flag: String = url::form_urlencoded::byte_serialize(flag.trim().as_bytes()).collect();
    format!("{}{}::{}", SPIDER_FLAG_PREFIX, enc_flag, raw_id.trim())
}

pub fn decode_spider_flag_url(raw_url: &str) -> Option<(String, String)> {
    let rest = raw_url.trim().strip_prefix(SPIDER_FLAG_PREFIX)?;
    let (enc_flag, raw_id) = rest.split_once("::")?;
    let flag: String = url::form_urlencoded::parse(format!("f={}", enc_flag).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| enc_flag.to_string());
    Some((flag, raw_id.to_string()))
}

pub fn detect_netdisk_provider_from_text(url: &str, line_flag: &str) -> Option<CloudProvider> {
    let unwrapped = decode_spider_flag_url(url)
        .map(|(_, inner)| inner)
        .unwrap_or_else(|| url.trim().to_string());
    let cleaned = unwrapped
        .trim()
        .strip_prefix("push://")
        .or_else(|| unwrapped.trim().strip_prefix("push:"))
        .unwrap_or(unwrapped.trim());
    let lower = cleaned.to_ascii_lowercase();

    if lower.starts_with("nd:quark:")
        || lower.starts_with("quark:")
        || lower.starts_with("quark-direct:")
        || lower.starts_with("quark-share:")
        || lower.contains("pan.quark.cn")
        || lower.contains("quark.cn/s/")
    {
        return Some(CloudProvider::Quark);
    }
    if lower.starts_with("nd:uc:")
        || lower.contains("drive.uc.cn")
        || lower.contains("fast.uc.cn")
        || (lower.contains("uc.cn") && lower.contains("/s/"))
    {
        return Some(CloudProvider::Uc);
    }
    if lower.starts_with("nd:baidu:")
        || lower.contains("pan.baidu.com")
        || lower.contains("yun.baidu.com")
    {
        return Some(CloudProvider::Baidu);
    }
    if lower.starts_with("nd:ali:")
        || lower.contains("alipan.com")
        || lower.contains("aliyundrive.com")
    {
        return Some(CloudProvider::Ali);
    }
    if lower.starts_with("nd:pan123:")
        || lower.contains("123pan.")
        || lower.contains("123684.com")
        || lower.contains("123865.com")
        || lower.contains("123912.com")
        || lower.contains("123684.cn")
        || lower.contains("123865.cn")
    {
        return Some(CloudProvider::Pan123);
    }

    // Only infer provider from play flag when the URL is NOT already a direct HTTP media stream.
    let is_direct_http_media =
        (lower.starts_with("http://") || lower.starts_with("https://")) && direct_media_re().is_match(&lower);
    if is_direct_http_media {
        return None;
    }

    let flag_lower = line_flag.trim().to_ascii_lowercase();
    if flag_lower.is_empty() {
        return None;
    }
    if flag_lower.contains("夸父") || flag_lower.contains("夸克") || flag_lower.contains("quark") {
        return Some(CloudProvider::Quark);
    }
    if flag_lower.contains("优汐")
        || flag_lower.contains("uc网盘")
        || flag_lower.contains("uc盘")
        || flag_lower.contains("uc云盘")
        || flag_lower == "uc"
        || flag_lower.starts_with("uc-")
        || flag_lower.starts_with("uc_")
        || flag_lower.starts_with("uc ")
        || flag_lower.starts_with("uc·")
    {
        return Some(CloudProvider::Uc);
    }
    if flag_lower.contains("嘟嘟")
        || flag_lower.contains("百度网盘")
        || flag_lower.contains("百度盘")
        || flag_lower.contains("百度云")
        || flag_lower.contains("度盘")
        || flag_lower.contains("bdpan")
        || flag_lower == "baidu"
    {
        return Some(CloudProvider::Baidu);
    }
    if flag_lower.contains("阿狸")
        || flag_lower.contains("阿里云")
        || flag_lower.contains("阿里盘")
        || flag_lower.contains("alipan")
        || flag_lower.contains("aliyundrive")
        || flag_lower == "ali"
    {
        return Some(CloudProvider::Ali);
    }
    if flag_lower.contains("123盘")
        || flag_lower.contains("123云盘")
        || flag_lower.contains("123pan")
        || flag_lower.contains("pan123")
    {
        return Some(CloudProvider::Pan123);
    }
    None
}

pub fn is_direct_playable_stream_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    if let Some((_, inner)) = decode_spider_flag_url(trimmed) {
        return is_direct_playable_stream_url(&inner);
    }
    let lower = trimmed.to_ascii_lowercase();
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
    let trimmed = raw_url.trim();
    if let Some((_, inner)) = decode_spider_flag_url(trimmed) {
        return extract_stream_hostname(&inner).or_else(|| Some("爬虫线路".to_string()));
    }
    let lower = trimmed.to_ascii_lowercase();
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
    Url::parse(trimmed)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

pub fn compute_stream_fingerprint(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some((flag, inner)) = decode_spider_flag_url(trimmed) {
        return format!(
            "spiderflag::{}::{}",
            flag.to_ascii_lowercase(),
            compute_stream_fingerprint(&inner)
        );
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
        let host = u.host_str().unwrap_or("").to_ascii_lowercase();
        let path = u.path().trim_end_matches('/').to_ascii_lowercase();
        if let Some(q) = u.query() {
            if !q.is_empty() && !direct_media_re().is_match(&path) {
                return format!("{}{}?{}", host, path, q.to_ascii_lowercase());
            }
        }
        return format!("{}{}", host, path);
    }
    if direct_media_re().is_match(&lower) {
        trimmed.split('?').next().unwrap_or(trimmed).to_ascii_lowercase()
    } else {
        lower
    }
}

fn is_html_wrapper_play_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if direct_media_re().is_match(&lower) || is_direct_playable_stream_url(trimmed) {
        return false;
    }
    let path_only = lower.split(['?', '#']).next().unwrap_or(&lower);
    if path_only.ends_with(".html")
        || path_only.ends_with(".htm")
        || path_only.ends_with(".shtml")
        || path_only.contains("/share/")
    {
        return true;
    }
    // Relative non-media paths (e.g. `/share/html_wrapper_101`) are classic MacCMS wrapper pages.
    !(lower.starts_with("http://") || lower.starts_with("https://"))
}

pub fn parse_vod_play_matrix(
    play_from_raw: &str,
    play_url_raw: &str,
    site_key: &str,
    site_name: &str,
) -> Vec<VodPlayLine> {
    parse_vod_play_matrix_impl(play_from_raw, play_url_raw, site_key, site_name, false)
}

/// Parses `vod_play_from` + `vod_play_url` returned by a `csp_*` TVBox spider.
/// Unlike MacCMS matrix parsing, this preserves every line (never discarding non-direct
/// spider IDs when another line happens to be `.m3u8`), deduplicates by `(flag, first_ep)`
/// so distinct flags sharing the same play ID stay intact, and preserves the exact `flag`
/// in both episode headers and `spiderflag::` encoding when needed.
pub fn parse_spider_play_matrix(
    play_from_raw: &str,
    play_url_raw: &str,
    site_key: &str,
    site_name: &str,
) -> Vec<VodPlayLine> {
    parse_vod_play_matrix_impl(play_from_raw, play_url_raw, site_key, site_name, true)
}

fn parse_vod_play_matrix_impl(
    play_from_raw: &str,
    play_url_raw: &str,
    site_key: &str,
    site_name: &str,
    is_spider: bool,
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

    // Pre-scan episode URL collisions across distinct flags so spider lines that reuse the
    // same raw episode URL/ID under different flags never overwrite each other's flag mapping.
    let mut url_flags: HashMap<String, HashSet<String>> = HashMap::new();
    if is_spider {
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
            for part in g.split('#').map(|s| s.trim()).filter(|s| !s.is_empty()) {
                let ep_url = match part.find('$') {
                    Some(pos) => part[pos + 1..].trim(),
                    None => part,
                };
                if !ep_url.is_empty() {
                    url_flags
                        .entry(ep_url.to_string())
                        .or_default()
                        .insert(raw_line_name.clone());
                }
            }
        }
    }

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
        let mut first_raw_ep_url: Option<String> = None;
        for (idx, part) in g.split('#').map(|s| s.trim()).filter(|s| !s.is_empty()).enumerate() {
            let (ep_name, raw_ep_url) = match part.find('$') {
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
            if raw_ep_url.is_empty() || spam_ep_re().is_match(&ep_name) {
                continue;
            }
            if first_raw_ep_url.is_none() {
                first_raw_ep_url = Some(raw_ep_url.clone());
            }
            let lower = raw_ep_url.to_ascii_lowercase();
            let netdisk_type = detect_netdisk_provider_from_text(&raw_ep_url, &raw_line_name);
            let is_magnet = lower.starts_with("magnet:") || lower.ends_with(".torrent");
            let is_http_direct_media =
                (lower.starts_with("http://") || lower.starts_with("https://"))
                    && direct_media_re().is_match(&lower);
            let is_share_url = crate::netdisk::detect_provider_from_share_url(
                raw_ep_url
                    .trim()
                    .strip_prefix("push://")
                    .or_else(|| raw_ep_url.trim().strip_prefix("push:"))
                    .unwrap_or(raw_ep_url.trim()),
            )
            .is_some();
            let has_flag_collision = is_spider
                && url_flags
                    .get(&raw_ep_url)
                    .map(|set| set.len() > 1)
                    .unwrap_or(false);

            let stored_url = if is_spider
                && !is_magnet
                && !is_share_url
                && !raw_ep_url.starts_with("nd:")
                && !raw_ep_url.starts_with("quark:")
                && !raw_ep_url.starts_with("quark-direct:")
                && !raw_ep_url.starts_with("quark-share:")
                && !raw_ep_url.starts_with(SPIDER_FLAG_PREFIX)
                && (!is_http_direct_media || has_flag_collision)
            {
                encode_spider_flag_url(&raw_line_name, &raw_ep_url)
            } else {
                raw_ep_url.clone()
            };

            let mut headers = HashMap::new();
            if !raw_line_name.is_empty() {
                headers.insert(AUV_PLAY_FLAG_HEADER.to_string(), raw_line_name.clone());
            }

            let ep_lower = ep_name.to_ascii_lowercase();
            let line_lower = raw_line_name.to_ascii_lowercase();
            episodes.push(VodEpisode {
                name: ep_name,
                sub_label: None,
                url: stored_url,
                is_4k: ep_lower.contains("4k")
                    || ep_lower.contains("2160p")
                    || ep_lower.contains("uhd")
                    || ep_lower.contains("原画")
                    || line_lower.contains("4k")
                    || line_lower.contains("2160p"),
                is_mkv: lower.contains(".mkv"),
                is_magnet,
                netdisk_type,
                requires_auth: false,
                headers,
            });
        }

        if let Some(first) = episodes.first() {
            let first_raw = first_raw_ep_url.as_deref().unwrap_or(&first.url);
            let is_direct =
                is_spider || is_direct_playable_stream_url(first_raw) || first.netdisk_type.is_some();
            let is_wrapper_only = !is_spider && !is_direct && is_html_wrapper_play_url(first_raw);
            let upstream_host = extract_stream_hostname(&first.url);
            let fp = if is_spider {
                format!(
                    "{}::{}::{}",
                    raw_line_name.to_ascii_lowercase(),
                    first_raw.trim().to_ascii_lowercase(),
                    episodes.len()
                )
            } else {
                format!(
                    "{}::{}",
                    raw_line_name.to_ascii_lowercase(),
                    compute_stream_fingerprint(first_raw)
                )
            };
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
                !is_wrapper_only,
            ));
        }
    }

    let has_playable = !is_spider && candidates.iter().any(|(_, playable)| *playable);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (line, playable) in candidates {
        if has_playable && !playable {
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

    let play_lines = if site.site_type == 4 {
        parse_spider_play_matrix(
            &val_str(item.get("vod_play_from")),
            &val_str(item.get("vod_play_url")),
            &site.key,
            &site.name,
        )
    } else {
        parse_vod_play_matrix(
            &val_str(item.get("vod_play_from")),
            &val_str(item.get("vod_play_url")),
            &site.key,
            &site.name,
        )
    };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spider_flag_url_roundtrips_unicode_and_special_chars() {
        let encoded = encode_spider_flag_url("专线 4K/蓝光", "{id=123, url=a/b?c=1&d=2}");
        assert!(encoded.starts_with(SPIDER_FLAG_PREFIX));
        let (flag, id) = decode_spider_flag_url(&encoded).expect("should decode");
        assert_eq!(flag, "专线 4K/蓝光");
        assert_eq!(id, "{id=123, url=a/b?c=1&d=2}");
    }

    #[test]
    fn parse_spider_play_matrix_preserves_all_lines_and_distinct_flags_with_same_id() {
        let play_from = "播放$$$备用专线$$$高码率";
        let play_url = concat!(
            "第1集$https://cdn.example.com/a.m3u8#第2集$https://cdn.example.com/b.m3u8",
            "$$$",
            "第1集$opaque_id_1#第2集$opaque_id_2",
            "$$$",
            "第1集$opaque_id_1#第2集$opaque_id_2"
        );
        let lines = parse_spider_play_matrix(play_from, play_url, "site1", "测试站");
        assert_eq!(lines.len(), 3, "must keep non-direct lines and distinct flags sharing same ID");

        // Unique direct HTTP .m3u8 keeps raw URL while preserving X-Auv-Play-Flag in headers
        assert_eq!(lines[0].episodes[0].url, "https://cdn.example.com/a.m3u8");
        assert_eq!(
            lines[0].episodes[0].headers.get(AUV_PLAY_FLAG_HEADER).map(String::as_str),
            Some("播放")
        );

        // Non-direct / colliding spider IDs encode their flag directly in ep.url
        let (f1, id1) = decode_spider_flag_url(&lines[1].episodes[0].url).unwrap();
        let (f2, id2) = decode_spider_flag_url(&lines[2].episodes[0].url).unwrap();
        assert_eq!((f1.as_str(), id1.as_str()), ("备用专线", "opaque_id_1"));
        assert_eq!((f2.as_str(), id2.as_str()), ("高码率", "opaque_id_1"));
    }

    #[test]
    fn detect_netdisk_provider_covers_all_five_drives_and_ignores_direct_vod_streams() {
        assert_eq!(
            detect_netdisk_provider_from_text("https://pan.quark.cn/s/abc123", "夸父"),
            Some(CloudProvider::Quark)
        );
        assert_eq!(
            detect_netdisk_provider_from_text("https://drive.uc.cn/s/xyz", "优汐"),
            Some(CloudProvider::Uc)
        );
        assert_eq!(
            detect_netdisk_provider_from_text("push://https://pan.baidu.com/s/1abc", "嘟嘟"),
            Some(CloudProvider::Baidu)
        );
        assert_eq!(
            detect_netdisk_provider_from_text("https://www.alipan.com/s/def", "阿狸"),
            Some(CloudProvider::Ali)
        );
        assert_eq!(
            detect_netdisk_provider_from_text("https://www.123912.com/s/ghi", "123盘"),
            Some(CloudProvider::Pan123)
        );
        assert_eq!(
            detect_netdisk_provider_from_text("opaque_spider_id", "嘟嘟4K"),
            Some(CloudProvider::Baidu)
        );
        // Direct HTTP .m3u8 must NOT be misclassified as netdisk solely by flag name
        assert_eq!(
            detect_netdisk_provider_from_text("https://cdn.example.com/v.m3u8", "uc"),
            None
        );
    }

    #[test]
    fn parse_vod_play_matrix_keeps_distinct_query_lines_and_filters_html_wrappers() {
        let play_from = "html页$$$线路A+$$$线路QS+";
        let play_url = concat!(
            "第1集$/share/html_wrapper_101",
            "$$$",
            "第1集$https://api.example.com/play?id=100&line=A",
            "$$$",
            "第1集$https://api.example.com/play?id=100&line=QS"
        );
        let lines = parse_vod_play_matrix(play_from, play_url, "jumao", "橘猫｜多线");
        assert_eq!(lines.len(), 2, "must preserve both 线路A+ and 线路QS+ while dropping /share/ HTML wrapper");
        assert_eq!(lines[0].name, "橘猫｜多线 · 线路A+");
        assert_eq!(lines[1].name, "橘猫｜多线 · 线路QS+");
        assert_ne!(lines[0].stream_fingerprint, lines[1].stream_fingerprint);
    }

    #[test]
    fn parse_spider_play_matrix_preserves_t4_mixed_opaque_and_m3u8_lines() {
        let play_from = "线路A+$$$线路QS+";
        let play_url = concat!(
            "第1集$opaque_a_01#第2集$opaque_a_02",
            "$$$",
            "第1集$https://cdn.example.com/qs/01.m3u8#第2集$https://cdn.example.com/qs/02.m3u8"
        );
        let lines = parse_spider_play_matrix(play_from, play_url, "t4_jumao", "橘猫｜多线");
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].name, "橘猫｜多线 · 线路A+");
        assert_eq!(lines[1].name, "橘猫｜多线 · 线路QS+");
        assert!(lines[0].episodes[0].url.starts_with(SPIDER_FLAG_PREFIX));
        assert_eq!(
            lines[1].episodes[0].headers.get(AUV_PLAY_FLAG_HEADER).map(String::as_str),
            Some("线路QS+")
        );
    }
}
