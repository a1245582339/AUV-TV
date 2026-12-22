use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurifiedM3u8 {
    pub manifest: String,
    pub removed_segments: usize,
    pub total_segments: usize,
    pub is_live: bool,
}

#[derive(Debug, Clone)]
struct SegmentGroup {
    lines: Vec<String>,
    segment_count: usize,
    total_duration: f64,
    hosts: Vec<String>,
    has_ad_keyword: bool,
}

/// Rewrites relative segment/key/map URLs in an HLS `.m3u8` manifest to absolute URLs
/// and intelligently strips injected `#EXT-X-DISCONTINUITY` ad groups on VOD playlists
/// without harming live streams or legitimate uniform multi-part VOD encodings.
pub fn purify_hls_manifest(
    raw_m3u8: &str,
    base_url: &str,
    extra_ad_keywords: &[String],
) -> PurifiedM3u8 {
    let base = Url::parse(base_url).ok();
    let is_live = !raw_m3u8.contains("#EXT-X-ENDLIST");

    let mut header_lines: Vec<String> = Vec::new();
    let mut groups: Vec<SegmentGroup> = vec![SegmentGroup {
        lines: Vec::new(),
        segment_count: 0,
        total_duration: 0.0,
        hosts: Vec::new(),
        has_ad_keyword: false,
    }];

    let mut seen_first_segment_or_disc = false;
    let mut pending_seg_lines: Vec<String> = Vec::new();
    let mut pending_duration: f64 = 0.0;
    let mut has_extinf = false;

    for raw_line in raw_m3u8.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        if line.starts_with("#EXT-X-ENDLIST") {
            continue;
        }

        if line.starts_with("#EXT-X-DISCONTINUITY")
            && !line.starts_with("#EXT-X-DISCONTINUITY-SEQUENCE")
        {
            seen_first_segment_or_disc = true;
            if groups.last().map(|g| !g.lines.is_empty()).unwrap_or(false) {
                groups.push(SegmentGroup {
                    lines: vec!["#EXT-X-DISCONTINUITY".to_string()],
                    segment_count: 0,
                    total_duration: 0.0,
                    hosts: Vec::new(),
                    has_ad_keyword: false,
                });
            }
            continue;
        }

        if line.starts_with("#EXTINF:") {
            seen_first_segment_or_disc = true;
            has_extinf = true;
            pending_duration = parse_extinf_duration(line);
            pending_seg_lines.push(line.to_string());
            continue;
        }

        if line.starts_with("#EXT-X-KEY:") || line.starts_with("#EXT-X-MAP:") {
            let rewritten = rewrite_uri_attribute(line, base.as_ref());
            if seen_first_segment_or_disc {
                pending_seg_lines.push(rewritten);
            } else {
                header_lines.push(rewritten);
            }
            continue;
        }

        if line.starts_with('#') {
            if seen_first_segment_or_disc {
                pending_seg_lines.push(line.to_string());
            } else {
                header_lines.push(line.to_string());
            }
            continue;
        }

        let abs_uri = resolve_uri(line, base.as_ref());
        if has_extinf {
            let grp = groups.last_mut().unwrap();
            if matches_ad_pattern(&abs_uri, extra_ad_keywords) {
                grp.has_ad_keyword = true;
            }
            if let Ok(u) = Url::parse(&abs_uri) {
                if let Some(h) = u.host_str() {
                    let hs = h.to_ascii_lowercase();
                    if !grp.hosts.contains(&hs) {
                        grp.hosts.push(hs);
                    }
                }
            }
            grp.lines.append(&mut pending_seg_lines);
            grp.lines.push(abs_uri);
            grp.segment_count += 1;
            grp.total_duration += pending_duration;
            pending_duration = 0.0;
            has_extinf = false;
        } else {
            header_lines.push(abs_uri);
        }
    }

    let total_segments: usize = groups.iter().map(|g| g.segment_count).sum();

    if is_live || groups.len() <= 1 || total_segments == 0 {
        let mut out = header_lines;
        for g in &groups {
            out.extend(g.lines.clone());
        }
        if !is_live && raw_m3u8.contains("#EXT-X-ENDLIST") {
            out.push("#EXT-X-ENDLIST".to_string());
        }
        return PurifiedM3u8 {
            manifest: out.join("\n"),
            removed_segments: 0,
            total_segments,
            is_live,
        };
    }

    let max_group_segments = groups.iter().map(|g| g.segment_count).max().unwrap_or(0);
    let dominant_host = groups
        .iter()
        .max_by_key(|g| g.segment_count)
        .and_then(|g| g.hosts.first().cloned());

    let mut kept_groups: Vec<&SegmentGroup> = Vec::new();
    let mut removed_segments = 0usize;

    for g in &groups {
        if g.segment_count == 0 {
            continue;
        }
        let is_short_island = g.segment_count <= 8
            && g.total_duration <= 36.0
            && max_group_segments >= g.segment_count * 3;
        let is_foreign_host = match (&dominant_host, g.hosts.first()) {
            (Some(dom), Some(cur)) => dom != cur,
            _ => false,
        };

        let should_prune = g.has_ad_keyword
            || (is_short_island
                && (is_foreign_host
                    || (g.segment_count <= 4
                        && g.total_duration <= 20.0
                        && max_group_segments >= 20)));

        if should_prune {
            removed_segments += g.segment_count;
        } else {
            kept_groups.push(g);
        }
    }

    if kept_groups.is_empty() {
        kept_groups = groups.iter().collect();
        removed_segments = 0;
    }

    let mut out = header_lines;
    for (idx, g) in kept_groups.iter().enumerate() {
        for line in &g.lines {
            if idx == 0 && line == "#EXT-X-DISCONTINUITY" {
                continue;
            }
            out.push(line.clone());
        }
    }
    out.push("#EXT-X-ENDLIST".to_string());

    PurifiedM3u8 {
        manifest: out.join("\n"),
        removed_segments,
        total_segments,
        is_live,
    }
}

fn parse_extinf_duration(line: &str) -> f64 {
    let rest = line.trim_start_matches("#EXTINF:");
    let num_part = rest.split(',').next().unwrap_or("0").trim();
    num_part.parse::<f64>().unwrap_or(0.0)
}

fn resolve_uri(raw_uri: &str, base: Option<&Url>) -> String {
    if raw_uri.contains("://") {
        return raw_uri.to_string();
    }
    if let Some(b) = base {
        if let Ok(joined) = b.join(raw_uri) {
            return joined.to_string();
        }
    }
    raw_uri.to_string()
}

fn rewrite_uri_attribute(tag_line: &str, base: Option<&Url>) -> String {
    let Some(start) = tag_line.find("URI=\"") else {
        return tag_line.to_string();
    };
    let uri_start = start + 5;
    let Some(end_rel) = tag_line[uri_start..].find('"') else {
        return tag_line.to_string();
    };
    let uri_end = uri_start + end_rel;
    let resolved = resolve_uri(&tag_line[uri_start..uri_end], base);
    format!(
        "{}{}{}",
        &tag_line[..uri_start],
        resolved,
        &tag_line[uri_end..]
    )
}

fn matches_ad_pattern(uri: &str, extra: &[String]) -> bool {
    let lower = uri.to_ascii_lowercase();
    let builtin = ["/adjump/", "/ad_ts/", "advert", "/ads/"];
    if builtin.iter().any(|p| lower.contains(p)) {
        return true;
    }
    extra
        .iter()
        .filter(|k| !k.trim().is_empty())
        .any(|k| lower.contains(&k.to_ascii_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_purify_vod_discontinuity_ads() {
        let mut raw = String::from("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n");
        for i in 0..12 {
            raw.push_str(&format!("#EXTINF:5.0,\nseg_{}.ts\n", i));
        }
        raw.push_str("#EXT-X-DISCONTINUITY\n");
        raw.push_str("#EXTINF:3.33,\n/adjump/clip1.ts\n");
        raw.push_str("#EXTINF:3.33,\n/adjump/clip2.ts\n");
        raw.push_str("#EXT-X-DISCONTINUITY\n");
        for i in 12..25 {
            raw.push_str(&format!("#EXTINF:5.0,\nseg_{}.ts\n", i));
        }
        raw.push_str("#EXT-X-ENDLIST\n");

        let res = purify_hls_manifest(&raw, "http://www.饭太硬.cc/tv", &[]);
        assert!(!res.is_live);
        assert_eq!(res.total_segments, 27);
        assert_eq!(res.removed_segments, 2);
        assert!(!res.manifest.contains("/adjump/"));
        assert!(res.manifest.contains("/seg_0.ts"));
    }
}
