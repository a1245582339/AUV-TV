use crate::config_loader::load_subscription_from_url;
use crate::error::{AuvError, AuvResult};
use crate::http::{HttpRequest, HttpTransport};
use crate::model::{
    CustomLiveResolveResult, LiveChannel, LiveGroup, LiveLine, LoadedConfigResult, TvBoxLiveSource,
};
use regex::Regex;
use std::net::Ipv4Addr;
use std::sync::OnceLock;
use url::Url;

fn junk_group_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)更新时间|列表更新|公告|说明|声明|免责|广告|测试|影音剧场|免费分享|切勿贩卖|组播|multicast").unwrap()
    })
}

fn junk_channel_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)免费分享|永远免费|切勿贩卖|勿贩卖|测试源|4K60P.*测试|^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}").unwrap()
    })
}

fn junk_url_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)feiyang666999/testvideo").unwrap())
}

pub fn is_playable_live_url(raw_url: &str) -> bool {
    let u = raw_url.trim();
    if u.is_empty() || junk_url_re().is_match(u) {
        return false;
    }
    let Ok(parsed) = Url::parse(u) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let host = parsed
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase()
        .trim_matches(|c| c == '[' || c == ']')
        .to_string();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".local")
        || host == "0.0.0.0"
        || host == "::1"
    {
        return false;
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        let o = ip.octets();
        if o[0] == 10 || o[0] == 127 || o[0] == 0 {
            return false;
        }
        if o[0] == 169 && o[1] == 254 {
            return false;
        }
        if o[0] == 172 && (16..=31).contains(&o[1]) {
            return false;
        }
        if o[0] == 192 && o[1] == 168 {
            return false;
        }
        if o[0] == 100 && (64..=127).contains(&o[1]) {
            return false;
        }
    }
    true
}

fn clean_group_display_name(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .trim_start_matches(|c: char| {
            let code = c as u32;
            (0x1F1E6..=0x1F1FF).contains(&code)
                || (0x1F300..=0x1FAFF).contains(&code)
                || (0x2600..=0x27BF).contains(&code)
                || c.is_whitespace()
        })
        .trim()
        .to_string()
}

fn score_live_group_priority(group_name: &str) -> i32 {
    let lower = group_name.to_lowercase();
    if lower.contains("央视") || lower.contains("cctv") {
        100
    } else if lower.contains("卫视") {
        85
    } else if lower.contains("4k")
        || lower.contains("8k")
        || lower.contains("超清")
        || lower.contains("蓝光")
    {
        70
    } else if lower.contains("一起看")
        || lower.contains("影视")
        || lower.contains("电影")
        || lower.contains("轮播")
        || lower.contains("春晚")
    {
        55
    } else if lower.contains("ipv4") || lower.contains("综合") || lower.contains("精选") {
        40
    } else if lower.contains("地方") || lower.contains("河南") || lower.contains("购物") {
        10
    } else {
        30
    }
}

fn convert_core_groups(raw: Vec<tvbox_core::live::LiveGroup>) -> Vec<LiveGroup> {
    raw.into_iter()
        .map(|g| LiveGroup {
            name: g.name,
            channels: g
                .channels
                .into_iter()
                .map(|ch| LiveChannel {
                    id: ch.id,
                    name: ch.name,
                    group: ch.group,
                    logo: ch.logo,
                    lines: ch
                        .lines
                        .into_iter()
                        .map(|l| LiveLine {
                            label: l.label,
                            url: l.url,
                            ua: l.ua,
                            referer: l.referer,
                        })
                        .collect(),
                })
                .collect(),
        })
        .collect()
}

pub fn sanitize_live_groups(raw_groups: Vec<LiveGroup>) -> Vec<LiveGroup> {
    let mut cleaned = Vec::new();
    for grp in &raw_groups {
        let clean_name = clean_group_display_name(&grp.name);
        if clean_name.is_empty() || junk_group_re().is_match(&clean_name) {
            continue;
        }
        let mut channels = Vec::new();
        for ch in &grp.channels {
            let ch_name = ch.name.trim();
            if ch_name.is_empty() || junk_channel_re().is_match(ch_name) {
                continue;
            }
            let valid_lines: Vec<LiveLine> = ch
                .lines
                .iter()
                .filter(|l| is_playable_live_url(&l.url))
                .cloned()
                .collect();
            if valid_lines.is_empty() {
                continue;
            }
            channels.push(LiveChannel {
                id: ch.id.clone(),
                name: ch_name.to_string(),
                group: clean_name.clone(),
                logo: ch.logo.clone(),
                lines: valid_lines,
            });
        }
        if !channels.is_empty() {
            cleaned.push(LiveGroup {
                name: clean_name,
                channels,
            });
        }
    }

    if cleaned.is_empty() && !raw_groups.is_empty() {
        for grp in raw_groups {
            let channels: Vec<LiveChannel> = grp
                .channels
                .into_iter()
                .map(|mut ch| {
                    ch.lines.retain(|l| is_playable_live_url(&l.url));
                    ch
                })
                .filter(|ch| !ch.lines.is_empty())
                .collect();
            if !channels.is_empty() {
                let clean = clean_group_display_name(&grp.name);
                cleaned.push(LiveGroup {
                    name: if clean.is_empty() { grp.name } else { clean },
                    channels,
                });
            }
        }
    }

    cleaned.sort_by(|a, b| score_live_group_priority(&b.name).cmp(&score_live_group_priority(&a.name)));
    cleaned
}

pub fn order_live_sources_for_default(sources: Vec<TvBoxLiveSource>) -> Vec<TvBoxLiveSource> {
    if sources.len() <= 1 {
        return sources;
    }
    let mut scored: Vec<(TvBoxLiveSource, f64)> = sources
        .into_iter()
        .enumerate()
        .map(|(idx, s)| {
            let label = format!("{} {}", s.name, s.url).to_lowercase();
            let mut score = 0.0;
            if label.contains("iptv.m3u")
                || label.contains("kimentanm")
                || label.contains("aptv")
                || label.contains("央视")
                || label.contains("cctv")
            {
                score += 60.0;
            } else if label.contains(".m3u")
                && !label.contains("huya")
                && !label.contains("douyu")
                && !label.contains("yy")
            {
                score += 35.0;
            }
            if label.contains("huya")
                || label.contains("douyu")
                || label.contains("虎牙")
                || label.contains("斗鱼")
            {
                score += 25.0;
            }
            if label.contains("yy") || label.contains("轮播") {
                score += 15.0;
            }
            if label.contains("supprise") || label.contains("live.txt") {
                score += 5.0;
            }
            (s, score - idx as f64 * 0.01)
        })
        .collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.into_iter().map(|(s, _)| s).collect()
}

pub async fn load_live_source_groups(
    transport: &dyn HttpTransport,
    source: &TvBoxLiveSource,
) -> AuvResult<Vec<LiveGroup>> {
    let normalized = tvbox_core::url_norm::normalize_url(&source.url)
        .map_err(|e| AuvError::Parse(e))?;
    let mut req = HttpRequest::get(&normalized);
    req.ua = Some(
        source
            .ua
            .clone()
            .unwrap_or_else(|| "okhttp/3.15".to_string()),
    );
    let res = transport.send(req).await?;
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "直播源 {} 拉取失败 (HTTP {})",
            source.name, res.status
        )));
    }
    let raw_text = res.text();
    let head = raw_text.trim_start();
    if head.starts_with("<!doctype")
        || head.starts_with("<!DOCTYPE")
        || head.starts_with("<html")
        || head.starts_with("<HTML")
    {
        return Err(AuvError::Parse(format!(
            "直播源 {} 返回了网页而非频道列表",
            source.name
        )));
    }
    let parsed = convert_core_groups(tvbox_core::live::parse_live_content(
        &raw_text,
        source.ua.as_deref(),
    ));
    let groups = sanitize_live_groups(parsed);
    if groups.is_empty() {
        return Err(AuvError::Parse(format!(
            "直播源 {} 中未解析到可播放的直播频道",
            source.name
        )));
    }
    Ok(groups)
}

pub async fn resolve_custom_live_url(
    transport: &dyn HttpTransport,
    raw_url: &str,
) -> AuvResult<CustomLiveResolveResult> {
    let clean = raw_url.trim();
    if clean.is_empty() {
        return Err(AuvError::Parse("请输入有效的直播源地址".into()));
    }
    let normalized = tvbox_core::url_norm::normalize_url(clean).map_err(AuvError::Parse)?;

    let mut req = HttpRequest::get(&normalized);
    req.ua = Some("okhttp/3.15".to_string());
    if let Ok(res) = transport.send(req).await {
        if res.is_ok() {
            let text = res.text();
            let head: String = text.trim_start().chars().take(2048).collect();
            let looks_like_live = head.starts_with("#EXTM3U")
                || head.contains("#EXTINF:")
                || head.contains(",#genre#")
                || (!head.starts_with('{') && !head.starts_with('<') && head.contains(",http"));
            if looks_like_live {
                let parsed = sanitize_live_groups(convert_core_groups(
                    tvbox_core::live::parse_live_content(&text, None),
                ));
                if !parsed.is_empty() {
                    let label = Url::parse(&normalized)
                        .ok()
                        .and_then(|u| {
                            u.path_segments()
                                .and_then(|s| s.filter(|p| !p.is_empty()).last())
                                .map(|t| {
                                    t.trim_end_matches(".m3u8")
                                        .trim_end_matches(".m3u")
                                        .trim_end_matches(".txt")
                                        .to_string()
                                })
                                .filter(|s| !s.is_empty())
                                .or_else(|| u.host_str().map(|h| h.to_string()))
                        })
                        .unwrap_or_else(|| "自定义直播源".to_string());
                    return Ok(CustomLiveResolveResult {
                        sources: vec![TvBoxLiveSource {
                            name: label,
                            source_type: 0,
                            url: normalized,
                            ua: None,
                            epg: None,
                            logo: None,
                        }],
                        from_subscription: false,
                    });
                }
            }
        }
    }

    match load_subscription_from_url(transport, clean).await {
        Ok(LoadedConfigResult::Single { subscription }) if !subscription.lives.is_empty() => {
            Ok(CustomLiveResolveResult {
                sources: order_live_sources_for_default(subscription.lives),
                from_subscription: true,
            })
        }
        Ok(LoadedConfigResult::Multi { repos, .. }) => {
            for repo in repos.into_iter().take(3) {
                if let Ok(LoadedConfigResult::Single { subscription }) =
                    load_subscription_from_url(transport, &repo.url).await
                {
                    if !subscription.lives.is_empty() {
                        return Ok(CustomLiveResolveResult {
                            sources: order_live_sources_for_default(subscription.lives),
                            from_subscription: true,
                        });
                    }
                }
            }
            Err(AuvError::Parse(
                "该地址未解析出可用的直播频道（支持 M3U / TXT 直播源或含直播的 TVBox 配置）"
                    .into(),
            ))
        }
        _ => Err(AuvError::Parse(
            "该地址未解析出可用的直播频道（支持 M3U / TXT 直播源或含直播的 TVBox 配置）".into(),
        )),
    }
}
