use crate::model::VodPlayLine;
use crate::search::to_simplified_chinese;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowSeriesRecord {
    #[serde(default)]
    pub norm_key: String,
    pub title: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub known_max_episode: u32,
    #[serde(default)]
    pub preferred_site_keys: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpdateResult {
    pub norm_key: String,
    pub title: String,
    pub known_max_episode: u32,
    pub latest_episode_count: u32,
    pub latest_episode_name: String,
    pub has_update: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_site_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_site_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_vod_id: Option<String>,
    pub checked_sites: u32,
    pub checked_at_ms: i64,
}

fn fold_fullwidth_ascii(input: &str) -> String {
    input
        .chars()
        .map(|c| match c {
            '\u{3000}' => ' ',
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .collect()
}

fn bracketed_noise_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        // Strips bracketed tags like [4K], (2026), 【HD中字】, [国语配音], (更新至15集)
        // while keeping season brackets like (第二季) or [Season 2] untouched!
        Regex::new(
            r"(?i)[\[\]【】()（）]\s*(?:(?:19|20)\d{2}(?:\s*年)?|(?:4k|8k|2160p|1080p|720p|480p|uhd|fhd|hd|bd|dvd|hdr10\+?|hdr|dovi|dolby|remux|bluray|blu-ray|hevc|x265|h\.?265|x264|h\.?264|60fps|60帧|高码率?|蓝光|杜比(?:视界)?|臻彩(?:视界)?|超清|高清|中字|中文字幕|中英双字|简繁|国语|粤语|英语|双语|国粤|配音|原声|无字|未删减版?|完整版|导演剪辑版?|完结|全\d+集|更新至[^\[\]【】()（）]*|连载[^\[\]【】()（）]*)[\s/|+·,，\-_a-z0-9\u4e00-\u9fa5]*)\s*[\[\]【】()（）]",
        )
        .unwrap()
    })
}

fn cjk_noise_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"臻彩视界|臻彩|杜比视界|杜比全景声|杜比|蓝光原盘|蓝光|原盘|未删减版|导演剪辑版|加长版|完整版|超清|高清|标清|国粤双语|中英双语|国语配音|粤语配音|普通话版|国语版|粤语版|英语版|国语中字|粤语中字|国语|粤语|双语|中英双字|中英字幕|中文字幕|简繁字幕|内封字幕|外挂字幕|中字|无水印|高码率|高码|60帧",
        )
        .unwrap()
    })
}

fn ascii_quality_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[^a-z0-9])(2160p|1080p|720p|480p|4k|8k|uhd|fhd|hdr10\+?|hdr|dovi|dolby|remux|bluray|blu-ray|hevc|h\.?265|x265|h\.?264|x264|60fps|web-dl|webrip|bdrip|hdrip|hd|bd)(?:$|[^a-z0-9])",
        )
        .unwrap()
    })
}

fn trailing_year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\s.\-_·/]+((?:19|20)\d{2})\s*$").unwrap())
}

fn strip_punct_and_space(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Normalizes a media title across sites so identical series match accurately while preserving
/// season markers (e.g. `第二季`, `Season 2`, `2`).
pub fn normalize_media_title(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let folded = fold_fullwidth_ascii(&to_simplified_chinese(trimmed)).to_lowercase();
    let fallback = strip_punct_and_space(&folded);

    let mut s = folded;
    // Repeatedly strip bracketed metadata tags (handles stacked tags like "[4K][2026] 庆余年第二季 (HD中字)")
    for _ in 0..3 {
        let next = bracketed_noise_re().replace_all(&s, " ").into_owned();
        if next == s {
            break;
        }
        s = next;
    }

    s = cjk_noise_re().replace_all(&s, " ").into_owned();

    // Loop twice so adjacent tokens like "4K HDR 1080P" sharing boundary chars are all stripped
    for _ in 0..2 {
        s = ascii_quality_re().replace_all(&s, " ").into_owned();
    }

    // Strip trailing release year when preceded by separator and main title remains non-empty
    if let Some(m) = trailing_year_re().find(&s) {
        let prefix = &s[..m.start()];
        if !strip_punct_and_space(prefix).is_empty() {
            s = prefix.to_string();
        }
    }

    let cleaned = strip_punct_and_space(&s);
    if cleaned.is_empty() {
        fallback
    } else {
        cleaned
    }
}

fn non_feature_ep_cjk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"预告|花絮|彩蛋|抢先|片花|特辑|采访|直播|公众号|加微信|下载(?i:app)|网址发布")
            .unwrap()
    })
}

fn non_feature_ep_pv_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z])pv(?:$|[^a-z])").unwrap())
}

pub fn is_non_feature_episode_name(ep_name: &str) -> bool {
    let simp = fold_fullwidth_ascii(&to_simplified_chinese(ep_name.trim()));
    if simp.is_empty() {
        return false;
    }
    non_feature_ep_cjk_re().is_match(&simp) || non_feature_ep_pv_re().is_match(&simp)
}

/// Parses `vod_play_url` (`$$$` separates lines, `#` separates episodes, `$` separates title & URL),
/// strips trailers/teasers/BTS/PV/live non-feature items, and returns `(max_real_count, latest_real_ep_name)`.
pub fn count_real_episodes(vod_play_url: &str) -> (u32, String) {
    let trimmed = vod_play_url.trim();
    if trimmed.is_empty() {
        return (0, String::new());
    }

    let mut best_count: u32 = 0;
    let mut best_latest_name = String::new();

    for line_group in trimmed.split("$$$") {
        let g = line_group.trim();
        if g.is_empty() {
            continue;
        }
        let mut line_count: u32 = 0;
        let mut line_last_name = String::new();

        for (idx, part) in g
            .split('#')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .enumerate()
        {
            let (ep_name, ep_url) = match part.find('$') {
                Some(pos) => {
                    let n = part[..pos].trim();
                    let u = part[pos + 1..].trim();
                    (
                        if n.is_empty() {
                            format!("第{}集", idx + 1)
                        } else {
                            n.to_string()
                        },
                        u,
                    )
                }
                None => (format!("第{}集", idx + 1), part),
            };

            if ep_url.is_empty() || is_non_feature_episode_name(&ep_name) {
                continue;
            }
            line_count += 1;
            line_last_name = ep_name;
        }

        if line_count > best_count {
            best_count = line_count;
            best_latest_name = line_last_name;
        }
    }

    (best_count, best_latest_name)
}

pub fn count_real_episodes_from_lines(lines: &[VodPlayLine]) -> (u32, String) {
    let mut best_count: u32 = 0;
    let mut best_latest_name = String::new();

    for line in lines {
        let mut line_count: u32 = 0;
        let mut line_last_name = String::new();
        for ep in &line.episodes {
            if ep.url.trim().is_empty() || is_non_feature_episode_name(&ep.name) {
                continue;
            }
            line_count += 1;
            line_last_name = ep.name.trim().to_string();
        }
        if line_count > best_count {
            best_count = line_count;
            best_latest_name = line_last_name;
        }
    }

    (best_count, best_latest_name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_media_title_strips_noise_but_preserves_season() {
        assert_eq!(
            normalize_media_title(" [4K] 庆余年 第二季 (2024) HD中字 "),
            "庆余年第二季"
        );
        assert_eq!(
            normalize_media_title("慶餘年·第二季【國語配音】1080P"),
            "庆余年第二季"
        );
        assert_ne!(
            normalize_media_title("庆余年 第一季 [4K蓝光]"),
            normalize_media_title("庆余年 第二季 (2024)")
        );
        assert_eq!(
            normalize_media_title("流浪地球2 (2023) [4K杜比视界] 国语"),
            "流浪地球2"
        );
        assert_eq!(
            normalize_media_title("Shadow and Bone Season 2 (2023) HD"),
            "shadowandboneseason2"
        );
        // Idempotency check
        let once = normalize_media_title("[4K] 繁花 (2023) 国语中字");
        assert_eq!(once, "繁花");
        assert_eq!(normalize_media_title(&once), once);
    }

    #[test]
    fn test_count_real_episodes_filters_trailers_bts_pv_and_picks_max_line() {
        let vod_play_url = concat!(
            "第01集$https://a.com/1.m3u8#",
            "第02集$https://a.com/2.m3u8#",
            "第03集预告$https://a.com/3_prev.m3u8#",
            "幕后花絮01$https://a.com/bts.m3u8#",
            "角色PV$https://a.com/pv.m3u8#",
            "主创采访$https://a.com/iv.m3u8",
            "$$$",
            "第1集$https://b.com/1.m3u8#",
            "第2集$https://b.com/2.m3u8#",
            "第3集$https://b.com/3.m3u8#",
            "第4集抢先看$https://b.com/4_sneak.m3u8#",
            "番外彩蛋$https://b.com/egg.m3u8#",
            "先导片花$https://b.com/teaser.m3u8#",
            "制作特辑$https://b.com/sp.m3u8#",
            "陪看直播$https://b.com/live.m3u8"
        );

        let (count, latest) = count_real_episodes(vod_play_url);
        assert_eq!(count, 3);
        assert_eq!(latest, "第3集");
    }
}
