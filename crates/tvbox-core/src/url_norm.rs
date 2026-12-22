use url::Url;

/// Normalizes a user-entered TVBox subscription or resource URL:
/// - Trims whitespace and zero-width characters
/// - Converts Chinese/IDN domain names into standard ASCII Punycode via RFC 3492 / UTS #46
pub fn normalize_url(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(*c, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}'))
        .collect();

    if cleaned.is_empty() {
        return Err("URL 不能为空".to_string());
    }

    let has_scheme = cleaned.contains("://");
    let with_scheme = if has_scheme {
        cleaned
    } else {
        let mut s = String::from("http");
        s.push_str("://");
        s.push_str(&cleaned);
        s
    };

    if with_scheme.starts_with("clan:") || with_scheme.starts_with("file:") {
        return Ok(with_scheme);
    }

    let parsed = Url::parse(&with_scheme).map_err(|e| format!("无效的 URL: {}", e))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL 缺少主机域名".to_string())?;

    let ascii_host =
        idna::domain_to_ascii(host).map_err(|_| format!("域名 Punycode 转换失败: {}", host))?;

    let mut rebuilt = parsed.clone();
    rebuilt
        .set_host(Some(&ascii_host))
        .map_err(|_| format!("无法设置规范化域名: {}", ascii_host))?;

    Ok(rebuilt.to_string())
}

/// Resolves a relative TVBox asset path (e.g. `./jar/fan.txt;md5;5912...` or `./FTY/drpy2.min.js`)
/// against the subscription base URL, preserving any `;md5;...` suffix metadata.
pub fn resolve_relative_tvbox_url(base_config_url: &str, target: &str) -> String {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let (path_part, meta_suffix) = match trimmed.find(';') {
        Some(idx) => (&trimmed[..idx], &trimmed[idx..]),
        None => (trimmed, ""),
    };

    if path_part.starts_with("csp_") || path_part.starts_with("assets:") {
        return trimmed.to_string();
    }

    if path_part.contains("://") {
        if let Ok(norm) = normalize_url(path_part) {
            return format!("{}{}", norm, meta_suffix);
        }
        return trimmed.to_string();
    }

    let normalized_base = match normalize_url(base_config_url) {
        Ok(u) => u,
        Err(_) => return trimmed.to_string(),
    };

    let base = match Url::parse(&normalized_base) {
        Ok(u) => u,
        Err(_) => return trimmed.to_string(),
    };

    match base.join(path_part) {
        Ok(joined) => format!("{}{}", joined, meta_suffix),
        Err(_) => trimmed.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_chinese_idn() {
        let norm = normalize_url("Http://www.饭太硬.cc/tv").unwrap();
        assert!(norm.contains("xn--sss604efuw.cc/tv"));
    }

    #[test]
    fn test_resolve_relative_spider_and_drpy() {
        let base = "Http://www.饭太硬.cc/tv";
        let spider = resolve_relative_tvbox_url(
            base,
            "./jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb",
        );
        assert!(spider.contains("xn--sss604efuw.cc/jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb"));

        let drpy = resolve_relative_tvbox_url(base, "./FTY/drpy2.min.js");
        assert!(drpy.ends_with("/FTY/drpy2.min.js"));
    }
}
