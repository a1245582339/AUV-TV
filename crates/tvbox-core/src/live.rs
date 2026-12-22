use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveLine {
    pub label: String,
    pub url: String,
    pub ua: Option<String>,
    pub referer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveChannel {
    pub id: String,
    pub name: String,
    pub group: String,
    pub logo: Option<String>,
    pub lines: Vec<LiveLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveGroup {
    pub name: String,
    pub channels: Vec<LiveChannel>,
}

/// Parses both `#EXTM3U` (`#EXTINF` + `#EXTVLCOPT` + `#EXTGRP`) and TVBox TXT (`分组,#genre#` + `频道名,url$线路`)
/// live playlists, automatically merging duplicate channel names within the same group into multi-line channels.
pub fn parse_live_content(raw: &str, default_ua: Option<&str>) -> Vec<LiveGroup> {
    let trimmed = raw.trim_start_matches('\u{FEFF}').trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let is_m3u = trimmed.starts_with("#EXTM3U") || trimmed.contains("#EXTINF:");
    if is_m3u {
        parse_m3u_playlist(trimmed, default_ua)
    } else {
        parse_txt_genre_playlist(trimmed, default_ua)
    }
}

fn parse_m3u_playlist(text: &str, default_ua: Option<&str>) -> Vec<LiveGroup> {
    let mut group_order: Vec<String> = Vec::new();
    let mut group_map: HashMap<String, Vec<LiveChannel>> = HashMap::new();

    let mut pending_name = String::new();
    let mut pending_group = "默认频道".to_string();
    let mut pending_logo: Option<String> = None;
    let mut pending_ua: Option<String> = default_ua.map(|s| s.to_string());
    let mut pending_referer: Option<String> = None;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("#EXTM3U") {
            continue;
        }

        if line.starts_with("#EXTINF:") {
            pending_group = extract_m3u_attr(line, "group-title")
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "综合直播".to_string());
            pending_logo = extract_m3u_attr(line, "tvg-logo").filter(|s| !s.trim().is_empty());

            pending_ua = extract_m3u_attr(line, "http-user-agent")
                .or_else(|| default_ua.map(|s| s.to_string()));
            pending_referer = extract_m3u_attr(line, "http-referer")
                .or_else(|| extract_m3u_attr(line, "http-referrer"));

            pending_name = line
                .rsplit(',')
                .next()
                .unwrap_or("未命名频道")
                .trim()
                .to_string();
            continue;
        }

        if let Some(opt) = line.strip_prefix("#EXTVLCOPT:") {
            if let Some(ua) = opt.strip_prefix("http-user-agent=") {
                pending_ua = Some(ua.trim().to_string());
            } else if let Some(rf) = opt
                .strip_prefix("http-referrer=")
                .or_else(|| opt.strip_prefix("http-referer="))
            {
                pending_referer = Some(rf.trim().to_string());
            }
            continue;
        }

        if let Some(grp) = line.strip_prefix("#EXTGRP:") {
            let g = grp.trim();
            if !g.is_empty() {
                pending_group = g.to_string();
            }
            continue;
        }

        if line.starts_with('#') {
            continue;
        }

        let (clean_url, line_label, inline_ua, inline_ref) = split_tvbox_stream_url(line);
        if !is_supported_stream_url(&clean_url) {
            continue;
        }

        let ch_name = if pending_name.is_empty() {
            "直播频道".to_string()
        } else {
            pending_name.clone()
        };

        insert_or_merge_channel(
            &mut group_order,
            &mut group_map,
            &pending_group,
            &ch_name,
            pending_logo.clone(),
            LiveLine {
                label: line_label,
                url: clean_url,
                ua: inline_ua.or_else(|| pending_ua.clone()),
                referer: inline_ref.or_else(|| pending_referer.clone()),
            },
        );

        pending_ua = default_ua.map(|s| s.to_string());
        pending_referer = None;
    }

    group_order
        .into_iter()
        .filter_map(|g| {
            group_map.remove(&g).map(|channels| LiveGroup {
                name: g,
                channels,
            })
        })
        .collect()
}

fn parse_txt_genre_playlist(text: &str, default_ua: Option<&str>) -> Vec<LiveGroup> {
    let mut group_order: Vec<String> = Vec::new();
    let mut group_map: HashMap<String, Vec<LiveChannel>> = HashMap::new();
    let mut current_group = "精选频道".to_string();

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }

        if let Some((grp_name, marker)) = line.split_once(',') {
            if marker.trim().eq_ignore_ascii_case("#genre#") {
                let g = grp_name.trim();
                if !g.is_empty() {
                    current_group = g.to_string();
                }
                continue;
            }

            let ch_name = grp_name.trim();
            let urls_part = marker.trim();
            if ch_name.is_empty() || urls_part.is_empty() {
                continue;
            }

            for seg in urls_part.split('#') {
                let seg_trimmed = seg.trim();
                if seg_trimmed.is_empty() {
                    continue;
                }
                let (clean_url, line_label, inline_ua, inline_ref) =
                    split_tvbox_stream_url(seg_trimmed);
                if !is_supported_stream_url(&clean_url) {
                    continue;
                }
                insert_or_merge_channel(
                    &mut group_order,
                    &mut group_map,
                    &current_group,
                    ch_name,
                    None,
                    LiveLine {
                        label: line_label,
                        url: clean_url,
                        ua: inline_ua.or_else(|| default_ua.map(|s| s.to_string())),
                        referer: inline_ref,
                    },
                );
            }
        }
    }

    group_order
        .into_iter()
        .filter_map(|g| {
            group_map.remove(&g).map(|channels| LiveGroup {
                name: g,
                channels,
            })
        })
        .collect()
}

fn split_tvbox_stream_url(raw_url: &str) -> (String, String, Option<String>, Option<String>) {
    let mut main_part = raw_url;
    let mut inline_ua = None;
    let mut inline_ref = None;

    if let Some((u, header_part)) = raw_url.split_once('|') {
        main_part = u;
        for kv in header_part.split('&') {
            if let Some((k, v)) = kv.split_once('=') {
                if k.trim().eq_ignore_ascii_case("user-agent") {
                    inline_ua = Some(v.trim().to_string());
                } else if k.trim().eq_ignore_ascii_case("referer")
                    || k.trim().eq_ignore_ascii_case("referrer")
                {
                    inline_ref = Some(v.trim().to_string());
                }
            }
        }
    }

    if let Some((u, label)) = main_part.split_once('$') {
        let lbl = label.trim();
        (
            u.trim().to_string(),
            if lbl.is_empty() {
                "主线".to_string()
            } else {
                lbl.to_string()
            },
            inline_ua,
            inline_ref,
        )
    } else {
        (main_part.trim().to_string(), String::new(), inline_ua, inline_ref)
    }
}

fn is_supported_stream_url(u: &str) -> bool {
    (u.contains("://") || u.starts_with('/')) && !u.contains("127.0.0.1:9978")
}

fn insert_or_merge_channel(
    group_order: &mut Vec<String>,
    group_map: &mut HashMap<String, Vec<LiveChannel>>,
    group_name: &str,
    channel_name: &str,
    logo: Option<String>,
    mut line: LiveLine,
) {
    if !group_map.contains_key(group_name) {
        group_order.push(group_name.to_string());
        group_map.insert(group_name.to_string(), Vec::new());
    }
    let list = group_map.get_mut(group_name).unwrap();
    if let Some(existing) = list.iter_mut().find(|c| c.name == channel_name) {
        if existing.logo.is_none() && logo.is_some() {
            existing.logo = logo;
        }
        if !existing.lines.iter().any(|l| l.url == line.url) {
            if line.label.is_empty() {
                line.label = format!("线路 {}", existing.lines.len() + 1);
            }
            existing.lines.push(line);
        }
    } else {
        if line.label.is_empty() {
            line.label = "线路 1".to_string();
        }
        let id = format!("{}::{}", group_name, channel_name);
        list.push(LiveChannel {
            id,
            name: channel_name.to_string(),
            group: group_name.to_string(),
            logo,
            lines: vec![line],
        });
    }
}

fn extract_m3u_attr(line: &str, attr: &str) -> Option<String> {
    let pattern = format!("{}=\"", attr);
    let idx = line.find(&pattern)?;
    let start = idx + pattern.len();
    let end_rel = line[start..].find('"')?;
    Some(line[start..start + end_rel].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_m3u_and_merge_duplicate_channels() {
        let m3u = "#EXTM3U\n#EXTINF:-1 tvg-name=\"CCTV1\" tvg-logo=\"/logos/cctv1.png\" group-title=\"央视频道\",CCTV-1 综合\n#EXTVLCOPT:http-user-agent=okHttp/Mod-1.5.0.0\n/streams/cctv1_a.m3u8\n#EXTINF:-1 group-title=\"央视频道\",CCTV-1 综合\n/streams/cctv1_b.m3u8$备用线\n";
        let groups = parse_live_content(m3u, None);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].name, "央视频道");
        assert_eq!(groups[0].channels.len(), 1);
        assert_eq!(groups[0].channels[0].lines.len(), 2);
        assert_eq!(
            groups[0].channels[0].lines[0].ua.as_deref(),
            Some("okHttp/Mod-1.5.0.0")
        );
        assert_eq!(groups[0].channels[0].lines[1].label, "备用线");
    }

    #[test]
    fn test_parse_tvbox_txt_genre() {
        let txt = "央视频道,#genre#\nCCTV-5 体育,/live/cctv5_hd.m3u8$高清#/live/cctv5_sd.flv$流畅\n卫视频道,#genre#\n湖南卫视,/live/hunan.m3u8|User-Agent=CustomPlayer\n";
        let groups = parse_live_content(txt, Some("okhttp/3.15"));
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].channels[0].lines.len(), 2);
        assert_eq!(
            groups[1].channels[0].lines[0].ua.as_deref(),
            Some("CustomPlayer")
        );
    }
}
