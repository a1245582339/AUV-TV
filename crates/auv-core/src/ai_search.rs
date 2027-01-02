//! Cross-Platform AI Natural-Language Smart Media Discovery (`ai_search.rs`).
//! Resolves fuzzy plot memories, scene descriptions, or genre/mood preferences into
//! up-to-9 canonical Chinese film/series cards with exclusion-based "换一批" pagination
//! and real Douban HD poster & rating hydration.

use crate::ai_vault::{
    load_existing_local_identity, load_local_encrypted_ai_config, sanitize_ai_provider_config,
    AiProviderConfig,
};
use crate::error::{AuvError, AuvResult};
use crate::health::now_unix_ms;
use crate::host::SecretStore;
use crate::http::{HttpRequest, HttpTransport};
use crate::sync::SyncedDeviceInfo;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

pub const MAX_AI_DISCOVER_BATCH_SIZE: usize = 9;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSmartSearchCandidate {
    pub title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub score: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSmartSearchResult {
    pub summary: String,
    pub candidates: Vec<AiSmartSearchCandidate>,
    #[serde(default)]
    pub has_more: bool,
    pub model: String,
    pub latency_ms: u64,
}

const AI_SMART_SEARCH_SYSTEM_PROMPT: &str = r#"你是影视片单推荐与检索助手，负责根据用户的剧情记忆、场景描述、角色特征、系列名称或观影偏好，返回真实存在的电影、剧集、动漫、综艺或纪录片。

请严格只输出一个合法的 JSON 对象（不要输出 Markdown 代码块，不要输出额外解释文字），格式如下：
{
  "summary": "推荐原因：直接点明这批作品与用户需求契合的共同看点、时代背景、叙事风格或核心设定（一两句自然完整的话，严禁出现“排除已展示”“换一批”“根据您的描述”“为您推荐”“匹配到”“以下是”等流程说明或客套话）",
  "hasMore": true,
  "candidates": [
    {
      "title": "标准中文影视片名",
      "year": "四位年份如2012，不确定填空字符串",
      "category": "电影/剧集/动漫/综艺/纪录片"
    }
  ]
}

核心规则（必须严格遵守）：
1. 每次最多返回 9 部真实影视作品（0 <= candidates.length <= 9），按契合度从高到低排列，严禁虚构不存在的作品。
2. 明确数量或特定作品查询（严禁凑数）：若用户明确指定了某一部具体作品或固定数量的系列（例如"复仇者联盟前四部"、"指环王三部曲"、或指向唯一一部剧的剧情），只返回真正符合要求的那几部（例如"复仇者联盟前四部"只返回前 4 部），严禁塞入其他续作或无关作品凑满 9 部，且必须将 "hasMore" 设为 false。
3. 开放式题材或类型推荐：若用户搜索的是开放式题材，当符合条件的作品充足时优先返回满 9 部代表作；若除本次返回的 9 部外仍有其他符合条件的作品，将 "hasMore" 设为 true，否则设为 false。
4. 去重过滤：若用户消息中提供了「不可重复片名」，本次 candidates 必须严格避开其中所有作品（含同名及同部作品的不同译名）。若过滤后已无其他真正符合要求的作品，请直接返回 "candidates": [] 且 "hasMore": false，严禁强行凑数。
5. summary 仅写作品本身的看点与推荐原因，严禁提及“排除”“已展示”“换一批”“补充”“为您推荐”“根据描述”等过程字眼。
6. title 必须是国内主流影视库收录的纯净标准中文片名（如"复仇者联盟"、"开端"、"火星救援"），严禁带书名号《》、引号、年份后缀或多余标点。"#;

pub fn has_local_ai_provider_config(
    store: &dyn SecretStore,
    self_device: &SyncedDeviceInfo,
) -> bool {
    load_local_ai_provider_config(store, self_device).is_some()
}

pub fn load_local_ai_provider_config(
    store: &dyn SecretStore,
    self_device: &SyncedDeviceInfo,
) -> Option<AiProviderConfig> {
    let clean_id = self_device.device_id.trim();
    if clean_id.is_empty() {
        return None;
    }
    let identity = load_existing_local_identity(store, clean_id)?;
    let cfg = load_local_encrypted_ai_config(store, &identity)?;
    sanitize_ai_provider_config(&cfg, now_unix_ms())
}

fn is_reasoning_model_name(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.contains("reasoner")
        || lower.contains("qwq")
        || lower == "r1"
        || lower.ends_with("-r1")
        || lower.ends_with("/r1")
        || lower.contains("-r1-")
        || lower == "o1"
        || lower.starts_with("o1-")
        || lower.contains("/o1")
        || lower == "o3"
        || lower.starts_with("o3-")
        || lower.contains("/o3")
        || lower == "o4"
        || lower.starts_with("o4-")
        || lower.contains("/o4")
}

fn is_quote_or_book_mark(ch: char) -> bool {
    matches!(
        ch,
        '《' | '》' | '「' | '」' | '『' | '』' | '【' | '】' | '"' | '\'' | '“' | '”' | '‘' | '’'
    )
}

pub fn normalize_title_for_dedup(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .chars()
        .filter(|ch| {
            !ch.is_whitespace()
                && !is_quote_or_book_mark(*ch)
                && !matches!(
                    *ch,
                    '·' | '•' | '・' | ':' | '：' | '-' | '—' | '_' | ',' | '.' | '，' | '。'
                        | '!' | '！' | '?' | '？' | '(' | ')' | '（' | '）' | '[' | ']'
                )
        })
        .collect()
}

fn extract_four_digit_year(raw: &str) -> String {
    let bytes = raw.as_bytes();
    if bytes.len() < 4 {
        return String::new();
    }
    for i in 0..=(bytes.len() - 4) {
        if let Ok(sub) = std::str::from_utf8(&bytes[i..i + 4]) {
            if (sub.starts_with("19") || sub.starts_with("20"))
                && sub.chars().all(|c| c.is_ascii_digit())
            {
                return sub.to_string();
            }
        }
    }
    String::new()
}

fn clean_candidate_title(raw_title: &str) -> (String, String) {
    let mut text = raw_title
        .trim()
        .trim_matches(is_quote_or_book_mark)
        .trim()
        .to_string();
    let mut extracted_year = String::new();

    for (open, close) in [('(', ')'), ('（', '）'), ('[', ']'), ('【', '】')] {
        if text.ends_with(close) {
            if let Some(open_idx) = text.rfind(open) {
                if open_idx > 0 {
                    let inside = text[open_idx + open.len_utf8()..text.len() - close.len_utf8()].trim();
                    if inside.len() == 4
                        && (inside.starts_with("19") || inside.starts_with("20"))
                        && inside.chars().all(|c| c.is_ascii_digit())
                    {
                        extracted_year = inside.to_string();
                        text = text[..open_idx].trim().to_string();
                        break;
                    }
                }
            }
        }
    }

    let final_title = text
        .trim()
        .trim_matches(is_quote_or_book_mark)
        .trim()
        .to_string();
    (final_title, extracted_year)
}

fn strip_thinking_and_fences(raw: &str) -> String {
    let mut cleaned = raw.trim().to_string();
    loop {
        let lower = cleaned.to_ascii_lowercase();
        if let Some(start) = lower.find("<think>") {
            if let Some(rel_end) = lower[start + 7..].find("</think>") {
                let end = start + 7 + rel_end + 8;
                cleaned = format!("{}{}", &cleaned[..start], &cleaned[end..])
                    .trim()
                    .to_string();
                continue;
            } else {
                if let Some(json_rel) = cleaned[start + 7..].find(['{', '[']) {
                    cleaned = cleaned[start + 7 + json_rel..].trim().to_string();
                }
                break;
            }
        }
        break;
    }

    if let Some(fence_start) = cleaned.find("```") {
        let after_ticks = &cleaned[fence_start + 3..];
        let after_lang = if let Some(nl) = after_ticks.find('\n') {
            let first_line = after_ticks[..nl].trim();
            if first_line.is_empty() || first_line.eq_ignore_ascii_case("json") {
                &after_ticks[nl + 1..]
            } else {
                after_ticks
            }
        } else {
            after_ticks
        };
        if let Some(fence_end) = after_lang.find("```") {
            let inner = after_lang[..fence_end].trim();
            if inner.starts_with('{') || inner.starts_with('[') {
                return inner.to_string();
            }
        }
    }

    cleaned
}

fn extract_balanced_json_substring(text: &str) -> Option<&str> {
    let mut start_byte = None;
    let mut open_ch = '{';
    let mut close_ch = '}';

    for (idx, ch) in text.char_indices() {
        if ch == '{' {
            start_byte = Some(idx);
            open_ch = '{';
            close_ch = '}';
            break;
        }
        if ch == '[' {
            start_byte = Some(idx);
            open_ch = '[';
            close_ch = ']';
            break;
        }
    }
    let start = start_byte?;

    let mut depth: i32 = 0;
    let mut in_string = false;
    let mut escaped = false;
    for (rel_idx, ch) in text[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        if ch == '"' {
            in_string = true;
        } else if ch == open_ch {
            depth += 1;
        } else if ch == close_ch {
            depth -= 1;
            if depth == 0 {
                let end = start + rel_idx + ch.len_utf8();
                return Some(&text[start..end]);
            }
        }
    }
    None
}

fn normalize_candidate_value(val: &Value) -> Option<AiSmartSearchCandidate> {
    let obj = val.as_object()?;
    let raw_title = obj
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| obj.get("name").and_then(Value::as_str))
        .or_else(|| obj.get("vod_name").and_then(Value::as_str))
        .or_else(|| obj.get("movie").and_then(Value::as_str))?;
    if raw_title.trim().is_empty() {
        return None;
    }

    let (title, extracted_year) = clean_candidate_title(raw_title);
    if title.is_empty() || title.chars().count() > 48 {
        return None;
    }

    let raw_year = obj
        .get("year")
        .and_then(|v| {
            v.as_str()
                .map(str::to_string)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        })
        .unwrap_or_default();
    let year = {
        let y = extract_four_digit_year(&raw_year);
        if !y.is_empty() {
            y
        } else {
            extracted_year
        }
    };

    let category = obj
        .get("category")
        .and_then(Value::as_str)
        .or_else(|| obj.get("type").and_then(Value::as_str))
        .map(|s| s.trim().chars().take(12).collect::<String>())
        .unwrap_or_default();

    let reason = obj
        .get("reason")
        .and_then(Value::as_str)
        .or_else(|| obj.get("description").and_then(Value::as_str))
        .or_else(|| obj.get("desc").and_then(Value::as_str))
        .or_else(|| obj.get("matchReason").and_then(Value::as_str))
        .map(|s| s.trim().chars().take(96).collect::<String>())
        .unwrap_or_default();

    Some(AiSmartSearchCandidate {
        title,
        year,
        category,
        reason,
        poster: String::new(),
        score: String::new(),
    })
}

fn strip_leading_meta_clause(s: &str) -> &str {
    let trimmed = s.trim_start();
    let clause_prefixes = [
        "在排除",
        "已排除",
        "排除",
        "在剔除",
        "已剔除",
        "剔除",
        "在过滤",
        "已过滤",
        "过滤",
        "跳过",
        "避开",
        "本次换一批",
        "换一批",
        "根据您",
        "根据你",
        "根据用户",
        "按照您",
        "按照你",
        "结合您",
        "结合你",
    ];
    if clause_prefixes.iter().any(|p| trimmed.starts_with(p)) {
        for (byte_idx, ch) in trimmed.char_indices() {
            let char_pos = trimmed[..byte_idx].chars().count();
            if char_pos > 40 {
                break;
            }
            if matches!(ch, '，' | ',' | '；' | ';' | '：' | ':') {
                return trimmed[byte_idx + ch.len_utf8()..].trim_start();
            }
        }
    }

    let direct_boilerplate = [
        "继续为您推荐以下",
        "继续为你推荐以下",
        "继续为您精选以下",
        "继续为你精选以下",
        "继续为您推荐",
        "继续为你推荐",
        "为您推荐以下",
        "为你推荐以下",
        "为您精选以下",
        "为你精选以下",
        "为您挑选了以下",
        "为你挑选了以下",
        "为您推荐",
        "为你推荐",
        "为您精选",
        "为你精选",
        "以下是为您推荐的",
        "以下是为你推荐的",
        "以下是推荐的",
        "以下是",
    ];
    for bp in direct_boilerplate {
        if let Some(rest) = trimmed.strip_prefix(bp) {
            let mut r = rest.trim_start();
            // Strip optional leading "<digits>部(其他/更多/新的)?"
            let digits_bytes = r.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digits_bytes > 0 {
                let after_num = r[digits_bytes..].trim_start();
                if let Some(after_bu) = after_num.strip_prefix('部') {
                    r = after_bu.trim_start();
                }
            }
            for adj in ["其他", "更多", "新的"] {
                if let Some(after_adj) = r.strip_prefix(adj) {
                    r = after_adj.trim_start();
                }
            }
            return r;
        }
    }

    trimmed
}

pub fn sanitize_ai_summary(raw: &str) -> String {
    let collapsed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut cur = collapsed.as_str().trim();
    for _ in 0..4 {
        let next = strip_leading_meta_clause(cur);
        if next.len() == cur.len() {
            break;
        }
        cur = next;
    }
    let cleaned = cur
        .trim_end_matches(|c: char| matches!(c, '：' | ':' | '；' | ';' | '，' | ',') || c.is_whitespace())
        .trim();
    if cleaned.is_empty() || cleaned == "没有更多了" {
        return String::new();
    }
    cleaned.chars().take(300).collect()
}

pub fn parse_ai_smart_search_output(
    raw_text: &str,
) -> AuvResult<(String, Vec<AiSmartSearchCandidate>)> {
    let (summary, cands, _) = parse_ai_smart_search_output_with_exclusions(raw_text, &[], false)?;
    Ok((summary, cands))
}

pub fn parse_ai_smart_search_output_with_exclusions(
    raw_text: &str,
    exclude_titles: &[String],
    allow_empty: bool,
) -> AuvResult<(String, Vec<AiSmartSearchCandidate>, bool)> {
    let cleaned = strip_thinking_and_fences(raw_text);
    let excluded_norms: HashSet<String> = exclude_titles
        .iter()
        .map(|t| normalize_title_for_dedup(t))
        .filter(|n| !n.is_empty())
        .collect();

    let push_dedup = |list: &mut Vec<AiSmartSearchCandidate>,
                      seen: &mut HashSet<String>,
                      cand: Option<AiSmartSearchCandidate>| {
        if list.len() >= MAX_AI_DISCOVER_BATCH_SIZE {
            return;
        }
        if let Some(c) = cand {
            let norm = normalize_title_for_dedup(&c.title);
            if !norm.is_empty() && !excluded_norms.contains(&norm) && seen.insert(norm) {
                list.push(c);
            }
        }
    };

    if let Some(json_sub) = extract_balanced_json_substring(&cleaned) {
        if let Ok(parsed) = serde_json::from_str::<Value>(json_sub) {
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            let mut summary = String::new();
            let mut explicit_has_more: Option<bool> = None;
            let mut had_structured_array = false;

            if let Some(arr) = parsed.as_array() {
                had_structured_array = true;
                for item in arr {
                    push_dedup(&mut out, &mut seen, normalize_candidate_value(item));
                }
            } else if let Some(obj) = parsed.as_object() {
                if let Some(s) = obj.get("summary").and_then(Value::as_str) {
                    summary = sanitize_ai_summary(s);
                }
                explicit_has_more = obj
                    .get("hasMore")
                    .and_then(Value::as_bool)
                    .or_else(|| obj.get("has_more").and_then(Value::as_bool));

                let arr_opt = obj
                    .get("candidates")
                    .and_then(Value::as_array)
                    .or_else(|| obj.get("movies").and_then(Value::as_array))
                    .or_else(|| obj.get("items").and_then(Value::as_array))
                    .or_else(|| obj.get("results").and_then(Value::as_array));
                if let Some(arr) = arr_opt {
                    had_structured_array = true;
                    for item in arr {
                        push_dedup(&mut out, &mut seen, normalize_candidate_value(item));
                    }
                }
            }

            if !out.is_empty() {
                let has_more = explicit_has_more.unwrap_or(true)
                    && out.len() >= MAX_AI_DISCOVER_BATCH_SIZE;
                return Ok((summary, out, has_more));
            }

            if allow_empty && had_structured_array {
                return Ok((String::new(), Vec::new(), false));
            }
        }
    }

    // Fallback: extract 《片名》 from prose lines
    let mut fallback = Vec::new();
    let mut seen = HashSet::new();
    let mut rest = cleaned.as_str();
    while let Some(open_idx) = rest.find('《') {
        let after_open = &rest[open_idx + '《'.len_utf8()..];
        let Some(close_rel) = after_open.find('》') else {
            break;
        };
        let raw_inside = &after_open[..close_rel];
        rest = &after_open[close_rel + '》'.len_utf8()..];
        if raw_inside.contains('\n') || raw_inside.chars().count() > 36 {
            continue;
        }
        let (title, extracted_year) = clean_candidate_title(raw_inside);
        if title.is_empty() {
            continue;
        }
        let norm = normalize_title_for_dedup(&title);
        if norm.is_empty() || excluded_norms.contains(&norm) || !seen.insert(norm) {
            continue;
        }
        let line_tail = rest.lines().next().unwrap_or("").trim();
        let year = {
            let y = extract_four_digit_year(line_tail);
            if !y.is_empty() {
                y
            } else {
                extracted_year
            }
        };
        let reason = line_tail
            .trim_start_matches(|c: char| {
                c.is_whitespace()
                    || matches!(c, '(' | ')' | '（' | '）' | '-' | '—' | ':' | '：' | '·')
                    || c.is_ascii_digit()
            })
            .trim()
            .chars()
            .take(80)
            .collect::<String>();
        fallback.push(AiSmartSearchCandidate {
            title,
            year,
            category: String::new(),
            reason,
            poster: String::new(),
            score: String::new(),
        });
        if fallback.len() >= MAX_AI_DISCOVER_BATCH_SIZE {
            break;
        }
    }

    if !fallback.is_empty() {
        let has_more = fallback.len() >= MAX_AI_DISCOVER_BATCH_SIZE;
        return Ok((String::new(), fallback, has_more));
    }

    if allow_empty {
        return Ok((String::new(), Vec::new(), false));
    }

    Err(AuvError::Parse(
        "AI 未能识别出对应的影视片名，请换一种方式描述剧情或特征".to_string(),
    ))
}

// ---------------------------------------------------------------------------
// Douban Poster & Score Hydration for AI Waterfall Cards
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct CachedDoubanCardMeta {
    poster: String,
    score: String,
    year: String,
}

static DOUBAN_CARD_META_CACHE: OnceLock<Mutex<HashMap<String, CachedDoubanCardMeta>>> =
    OnceLock::new();

const MOBILE_DOUBAN_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const DESKTOP_DOUBAN_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn normalize_douban_poster_url(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    // Extract stable Douban photo ID `p1469137689.jpg` so signed mobile CDN URLs never expire
    if let Some(p_idx) = trimmed.find("/public/p") {
        let after = &trimmed[p_idx + "/public/".len()..];
        let end_idx = after.find(['?', '#', '/']).unwrap_or(after.len());
        let file_part = &after[..end_idx];
        if file_part.starts_with('p')
            && file_part[1..].chars().take_while(|c| c.is_ascii_digit()).count() >= 5
            && (file_part.ends_with(".jpg")
                || file_part.ends_with(".webp")
                || file_part.ends_with(".png"))
        {
            return format!(
                "https://img9.doubanio.com/view/photo/s_ratio_poster/public/{}",
                file_part
            );
        }
    }
    trimmed.to_string()
}

fn score_douban_candidate_match(
    query_norm: &str,
    query_year: &str,
    cand_title: &str,
    cand_year: &str,
    has_poster: bool,
    has_score: bool,
) -> i32 {
    let cand_norm = normalize_title_for_dedup(cand_title);
    if cand_norm.is_empty() || query_norm.is_empty() {
        return -1;
    }
    let mut pts = if cand_norm == query_norm {
        110
    } else if cand_norm.starts_with(query_norm) || query_norm.starts_with(&cand_norm) {
        62
    } else if cand_norm.contains(query_norm) || query_norm.contains(&cand_norm) {
        38
    } else {
        0
    };
    if pts == 0 {
        return -1;
    }
    if !query_year.is_empty() && !cand_year.is_empty() {
        if query_year == cand_year {
            pts += 45;
        } else if let (Ok(qy), Ok(cy)) = (query_year.parse::<i32>(), cand_year.parse::<i32>()) {
            if (qy - cy).abs() <= 1 {
                pts += 22;
            } else {
                pts -= 12;
            }
        }
    }
    if has_poster {
        pts += 10;
    }
    if has_score {
        pts += 5;
    }
    pts
}

pub fn parse_douban_rexxar_meta(raw_json: &str, title: &str, year_hint: &str) -> Option<(String, String, String)> {
    let root: Value = serde_json::from_str(raw_json).ok()?;
    let cards = root.get("cards")?.as_array()?;
    let query_norm = normalize_title_for_dedup(title);
    let mut best: Option<(i32, String, String, String)> = None;

    for card in cards {
        let target_type = card.get("target_type").and_then(Value::as_str).unwrap_or("");
        if target_type != "movie" && target_type != "tv" {
            continue;
        }
        let Some(target) = card.get("target").and_then(Value::as_object) else {
            continue;
        };
        let cand_title = target.get("title").and_then(Value::as_str).unwrap_or("");
        let cand_year = target
            .get("year")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let raw_cover = target.get("cover_url").and_then(Value::as_str).unwrap_or("");
        let poster = normalize_douban_poster_url(raw_cover);
        let score = target
            .get("rating")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_f64)
            .filter(|v| *v > 0.0)
            .map(|v| format!("{:.1}", v))
            .unwrap_or_default();

        let pts = score_douban_candidate_match(
            &query_norm,
            year_hint,
            cand_title,
            cand_year,
            !poster.is_empty(),
            !score.is_empty(),
        );
        if pts < 0 {
            continue;
        }
        if best.as_ref().map(|b| pts > b.0).unwrap_or(true) {
            best = Some((pts, poster, score, cand_year.to_string()));
        }
    }

    best.map(|(_, poster, score, yr)| (poster, score, yr))
}

pub fn parse_douban_subject_suggest_meta(
    raw_json: &str,
    title: &str,
    year_hint: &str,
) -> Option<(String, String)> {
    let arr: Vec<Value> = serde_json::from_str(raw_json).ok()?;
    let query_norm = normalize_title_for_dedup(title);
    let mut best: Option<(i32, String, String)> = None;

    for item in &arr {
        let cand_title = item.get("title").and_then(Value::as_str).unwrap_or("");
        let cand_year = item
            .get("year")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let raw_img = item.get("img").and_then(Value::as_str).unwrap_or("");
        let poster = normalize_douban_poster_url(raw_img);
        let pts = score_douban_candidate_match(
            &query_norm,
            year_hint,
            cand_title,
            cand_year,
            !poster.is_empty(),
            false,
        );
        if pts < 0 {
            continue;
        }
        if best.as_ref().map(|b| pts > b.0).unwrap_or(true) {
            best = Some((pts, poster, cand_year.to_string()));
        }
    }

    best.map(|(_, poster, yr)| (poster, yr))
}

async fn lookup_single_douban_meta(
    transport: &dyn HttpTransport,
    title: &str,
    year_hint: &str,
) -> Option<CachedDoubanCardMeta> {
    let cache_key = format!("{}::{}", normalize_title_for_dedup(title), year_hint.trim());
    let cache_lock = DOUBAN_CARD_META_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache_lock.lock() {
        if let Some(hit) = guard.get(&cache_key) {
            return Some(hit.clone());
        }
    }

    let encoded = utf8_percent_encode(title.trim(), NON_ALPHANUMERIC).to_string();
    let rexxar_url = format!(
        "https://m.douban.com/rexxar/api/v2/search/suggestion?q={}",
        encoded
    );
    let mut req = HttpRequest::get(rexxar_url);
    req.ua = Some(MOBILE_DOUBAN_UA.to_string());
    req.referer = Some("https://m.douban.com/movie/".to_string());
    req.timeout_ms = Some(1_600);

    let mut found: Option<CachedDoubanCardMeta> = None;
    if let Ok(Ok(res)) = tokio::time::timeout(Duration::from_millis(1_700), transport.send(req)).await {
        if res.is_ok() {
            if let Some((poster, score, yr)) =
                parse_douban_rexxar_meta(&res.text(), title, year_hint)
            {
                if !poster.is_empty() || !score.is_empty() {
                    found = Some(CachedDoubanCardMeta {
                        poster,
                        score,
                        year: yr,
                    });
                }
            }
        }
    }

    if found.as_ref().map(|m| m.poster.is_empty()).unwrap_or(true) {
        let suggest_url = format!("https://movie.douban.com/j/subject_suggest?q={}", encoded);
        let mut sreq = HttpRequest::get(suggest_url);
        sreq.ua = Some(DESKTOP_DOUBAN_UA.to_string());
        sreq.referer = Some("https://movie.douban.com/".to_string());
        sreq.timeout_ms = Some(1_500);
        if let Ok(Ok(res)) =
            tokio::time::timeout(Duration::from_millis(1_600), transport.send(sreq)).await
        {
            if res.is_ok() {
                if let Some((poster, yr)) =
                    parse_douban_subject_suggest_meta(&res.text(), title, year_hint)
                {
                    found = Some(CachedDoubanCardMeta {
                        poster,
                        score: found.as_ref().map(|f| f.score.clone()).unwrap_or_default(),
                        year: if yr.is_empty() {
                            found.as_ref().map(|f| f.year.clone()).unwrap_or_default()
                        } else {
                            yr
                        },
                    });
                }
            }
        }
    }

    if let Some(ref meta) = found {
        if !meta.poster.is_empty() {
            if let Ok(mut guard) = cache_lock.lock() {
                if guard.len() > 256 {
                    guard.clear();
                }
                guard.insert(cache_key, meta.clone());
            }
        }
    }

    found
}

async fn enrich_candidates_with_douban_meta(
    transport: &dyn HttpTransport,
    candidates: &mut [AiSmartSearchCandidate],
) {
    if candidates.is_empty() {
        return;
    }
    let queries: Vec<(String, String)> = candidates
        .iter()
        .map(|c| (c.title.clone(), c.year.clone()))
        .collect();
    let futs = queries
        .iter()
        .map(|(title, year)| lookup_single_douban_meta(transport, title, year));
    let results = futures_util::future::join_all(futs).await;

    for (cand, meta_opt) in candidates.iter_mut().zip(results.into_iter()) {
        if let Some(meta) = meta_opt {
            if cand.poster.is_empty() && !meta.poster.is_empty() {
                cand.poster = meta.poster;
            }
            if cand.score.is_empty() && !meta.score.is_empty() {
                cand.score = meta.score;
            }
            if cand.year.is_empty() && !meta.year.is_empty() {
                cand.year = meta.year;
            }
        }
    }
}

fn extract_chat_completion_content(parsed: &Value) -> String {
    let Some(content) = parsed.pointer("/choices/0/message/content") else {
        return String::new();
    };
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    if let Some(arr) = content.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                parts.push(s.to_string());
            } else if let Some(t) = item.get("text").and_then(Value::as_str) {
                parts.push(t.to_string());
            }
        }
        return parts.join("\n");
    }
    String::new()
}

pub fn build_ai_discover_user_message(prompt: &str, exclude_titles: &[String]) -> String {
    let truncated_prompt: String = prompt.trim().chars().take(600).collect();
    let clean_excludes: Vec<String> = exclude_titles
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(120)
        .collect();
    if clean_excludes.is_empty() {
        return truncated_prompt;
    }
    let numbered = clean_excludes
        .iter()
        .enumerate()
        .map(|(i, t)| format!("{}. {}", i + 1, t))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "搜片需求：{}\n\n不可重复片名：\n{}\n\n要求：candidates 严禁包含上述不可重复片名（含同部作品的其他译名）；若不可重复名单之外已无其他真正符合需求的作品，直接返回 \"candidates\": [] 且 \"hasMore\": false，严禁凑数；summary 仅写作品本身的看点与契合原因，严禁出现“排除”“已展示”“换一批”“补充”等字眼。",
        truncated_prompt, numbered
    )
}

pub async fn ai_smart_search(
    transport: &dyn HttpTransport,
    store: &dyn SecretStore,
    self_device: &SyncedDeviceInfo,
    user_prompt: &str,
) -> AuvResult<AiSmartSearchResult> {
    ai_smart_search_with_options(transport, None, store, self_device, user_prompt, &[]).await
}

pub async fn ai_smart_search_with_options(
    ai_transport: &dyn HttpTransport,
    meta_transport: Option<&dyn HttpTransport>,
    store: &dyn SecretStore,
    self_device: &SyncedDeviceInfo,
    user_prompt: &str,
    exclude_titles: &[String],
) -> AuvResult<AiSmartSearchResult> {
    let prompt = user_prompt.trim();
    if prompt.is_empty() {
        return Err(AuvError::Parse(
            "请输入想找的影片剧情、角色特征或类型描述".to_string(),
        ));
    }

    let clean = load_local_ai_provider_config(store, self_device).ok_or_else(|| {
        AuvError::Parse("请先在「设置」中配置 AI 模型与 API Key".to_string())
    })?;
    if clean.model.is_empty() {
        return Err(AuvError::Parse(
            "AI 模型名称未填写，请在「设置」中检查".to_string(),
        ));
    }

    let endpoint =
        auv_proxy::resolve_strict_ai_chat_endpoint(&clean.base_url).map_err(AuvError::Parse)?;

    let user_message = build_ai_discover_user_message(prompt, exclude_titles);
    let reasoning = is_reasoning_model_name(&clean.model);
    let payload = if reasoning {
        json!({
            "model": clean.model,
            "messages": [
                { "role": "system", "content": AI_SMART_SEARCH_SYSTEM_PROMPT },
                { "role": "user", "content": user_message }
            ],
            "max_tokens": 3200,
            "stream": false
        })
    } else {
        json!({
            "model": clean.model,
            "messages": [
                { "role": "system", "content": AI_SMART_SEARCH_SYSTEM_PROMPT },
                { "role": "user", "content": user_message }
            ],
            "max_tokens": 1800,
            "temperature": 0.3,
            "stream": false
        })
    };

    let mut req = HttpRequest::post_json(endpoint, payload.to_string());
    req.timeout_ms = Some(40_000);
    req.extra_headers
        .insert("Authorization".to_string(), format!("Bearer {}", clean.api_key));

    let started = now_unix_ms();
    let resp = ai_transport.send(req).await?;
    let latency_ms = (now_unix_ms() - started).max(1) as u64;
    let body_text = resp.text();
    let parsed = serde_json::from_str::<Value>(&body_text).ok();

    if resp.status < 200 || resp.status >= 300 {
        let err_msg = parsed
            .as_ref()
            .and_then(|v| {
                v.pointer("/error/message")
                    .and_then(Value::as_str)
                    .or_else(|| v.get("error").and_then(Value::as_str))
                    .or_else(|| v.get("message").and_then(Value::as_str))
            })
            .map(str::to_string)
            .unwrap_or_else(|| format!("HTTP {}", resp.status));
        let human = if resp.status == 401 || resp.status == 403 {
            format!("AI 模型鉴权失败：{}", err_msg)
        } else {
            format!("AI 模型请求失败：{}", err_msg)
        };
        return Err(AuvError::Other(human));
    }

    let val = parsed.ok_or_else(|| AuvError::Parse("AI 模型响应格式异常".to_string()))?;
    let content = extract_chat_completion_content(&val);
    if content.trim().is_empty() {
        return Err(AuvError::Parse(
            "AI 模型返回了空内容，请稍后重试".to_string(),
        ));
    }

    let allow_empty = !exclude_titles.is_empty();
    let (summary, mut candidates, has_more) =
        parse_ai_smart_search_output_with_exclusions(&content, exclude_titles, allow_empty)?;

    if let Some(meta_http) = meta_transport {
        enrich_candidates_with_douban_meta(meta_http, &mut candidates).await;
    }

    let actual_model = val
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or(clean.model);

    Ok(AiSmartSearchResult {
        summary,
        candidates,
        has_more,
        model: actual_model,
        latency_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_vault::{get_or_create_local_identity, save_local_encrypted_ai_config};
    use crate::host::MemorySecretStore;
    use crate::http::HttpResponse;
    use async_trait::async_trait;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    #[test]
    fn test_parse_ai_smart_search_handles_up_to_10_batch_exclusions_and_exhaustion() {
        let raw_with_think = r#"<think>
用户想要复仇者联盟前四部，只有4部，不能凑数。
</think>
```json
{
  "summary": "复仇者联盟前四部系列电影",
  "hasMore": false,
  "candidates": [
    {"title": "《复仇者联盟》 (2012)", "year": "", "category": "电影", "reason": "初代复联集结纽约大战"},
    {"title": "复仇者联盟2：奥创纪元", "year": 2015, "category": "电影", "reason": "复联对抗人工智能奥创"},
    {"title": "复仇者联盟3：无限战争", "year": "2018", "category": "电影", "reason": "灭霸集齐无限宝石响指之战"},
    {"title": "复仇者联盟4：终局之战", "year": "2019", "category": "电影", "reason": "时空劫持逆转终局之战"}
  ]
}
```"#;

        let (summary, cands, has_more) =
            parse_ai_smart_search_output_with_exclusions(raw_with_think, &[], false).unwrap();
        assert_eq!(summary, "复仇者联盟前四部系列电影");
        assert_eq!(cands.len(), 4);
        assert!(!has_more);
        assert_eq!(cands[0].title, "复仇者联盟");
        assert_eq!(cands[0].year, "2012");

        // Excluding all 4 on "换一批" with allow_empty=true yields empty list + has_more=false
        let excluded = vec![
            "复仇者联盟".to_string(),
            "复仇者联盟2：奥创纪元".to_string(),
            "复仇者联盟3：无限战争".to_string(),
            "复仇者联盟4：终局之战".to_string(),
        ];
        let (_, next_cands, next_more) =
            parse_ai_smart_search_output_with_exclusions(raw_with_think, &excluded, true).unwrap();
        assert!(next_cands.is_empty());
        assert!(!next_more);

        assert_eq!(
            sanitize_ai_summary("排除已展示片单后，跨越解放前后至当代的家庭伦理年代剧"),
            "跨越解放前后至当代的家庭伦理年代剧"
        );
        assert_eq!(
            sanitize_ai_summary("在排除了前面已展示的9部作品之后，继续为您推荐更多漫威与DC高分超级英雄电影："),
            "漫威与DC高分超级英雄电影"
        );
        assert_eq!(
            sanitize_ai_summary("根据您的描述，为您推荐以下诺兰执导的硬核太空科幻电影"),
            "诺兰执导的硬核太空科幻电影"
        );
    }

    #[test]
    fn test_parse_douban_rexxar_meta_picks_exact_title_and_year_over_sequel() {
        let sample = r#"{
          "cards": [
            {
              "target_type": "movie",
              "target": {
                "title": "复仇者联盟5",
                "year": "2026",
                "cover_url": "https://qnmob3-sign.doubanio.com/view/photo/large/public/p2936595686.jpg?sa_cv=1",
                "rating": {"value": 5.7}
              }
            },
            {
              "target_type": "movie",
              "target": {
                "title": "复仇者联盟",
                "year": "2012",
                "cover_url": "https://qnmob3-sign.doubanio.com/view/photo/large/public/p1469137689.jpg?sa_cv=2",
                "rating": {"value": 8.3}
              }
            }
          ]
        }"#;
        let (poster, score, yr) =
            parse_douban_rexxar_meta(sample, "复仇者联盟", "2012").unwrap();
        assert_eq!(
            poster,
            "https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1469137689.jpg"
        );
        assert_eq!(score, "8.3");
        assert_eq!(yr, "2012");
    }

    #[test]
    fn test_parse_ai_smart_search_prose_book_marks_fallback() {
        let prose = "根据你的描述，最符合的是：\n1. 《火星救援》（2015）—— 宇航员独自被困火星种土豆求生\n2. 《星际穿越》(2014) —— 穿越虫洞寻找人类新家园";
        let (_, cands) = parse_ai_smart_search_output(prose).unwrap();
        assert_eq!(cands.len(), 2);
        assert_eq!(cands[0].title, "火星救援");
        assert_eq!(cands[0].year, "2015");
        assert_eq!(cands[1].title, "星际穿越");
        assert_eq!(cands[1].year, "2014");
    }

    struct MockAiTransport {
        seen_reqs: Arc<Mutex<Vec<HttpRequest>>>,
        reply_json: Value,
    }

    #[async_trait]
    impl HttpTransport for MockAiTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            self.seen_reqs.lock().unwrap().push(req);
            Ok(HttpResponse {
                status: 200,
                final_url: String::new(),
                headers: HashMap::new(),
                set_cookies: String::new(),
                body: self.reply_json.to_string().into_bytes(),
            })
        }
    }

    #[tokio::test]
    async fn test_ai_smart_search_end_to_end_with_local_vault() {
        let store = MemorySecretStore::default();
        let dev = SyncedDeviceInfo {
            device_id: "tv_living_room".to_string(),
            name: "客厅电视".to_string(),
            platform: "tv".to_string(),
            paired_at: 1000,
            last_seen_at: 1000,
        };
        assert!(!has_local_ai_provider_config(&store, &dev));

        let identity = get_or_create_local_identity(&store, &dev.device_id, 1000);
        save_local_encrypted_ai_config(
            &store,
            &identity,
            &AiProviderConfig {
                provider_id: "deepseek".to_string(),
                provider_label: "DeepSeek".to_string(),
                base_url: "https://api.deepseek.com/v1".to_string(),
                model: "deepseek-reasoner".to_string(),
                api_key: "sk-test-secret-key".to_string(),
                updated_at: 1000,
            },
        )
        .unwrap();
        assert!(has_local_ai_provider_config(&store, &dev));

        let seen = Arc::new(Mutex::new(Vec::new()));
        let transport = MockAiTransport {
            seen_reqs: seen.clone(),
            reply_json: json!({
                "model": "deepseek-reasoner",
                "choices": [{
                    "message": {
                        "content": "<think>分析剧情...</think>{\"summary\":\"匹配到梦境潜入科幻电影\",\"hasMore\":false,\"candidates\":[{\"title\":\"盗梦空间\",\"year\":\"2010\",\"category\":\"电影\",\"reason\":\"诺兰执导的多层梦境潜入经典\"}]}"
                    }
                }]
            }),
        };

        let res = ai_smart_search(&transport, &store, &dev, "诺兰拍的多层梦境潜入电影")
            .await
            .unwrap();
        assert_eq!(res.model, "deepseek-reasoner");
        assert_eq!(res.candidates.len(), 1);
        assert!(!res.has_more);
        assert_eq!(res.candidates[0].title, "盗梦空间");
        assert_eq!(res.candidates[0].year, "2010");

        let reqs = seen.lock().unwrap();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].url, "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(
            reqs[0].extra_headers.get("Authorization").map(String::as_str),
            Some("Bearer sk-test-secret-key")
        );
        let body_str = String::from_utf8_lossy(reqs[0].body.as_deref().unwrap());
        assert!(!body_str.contains("\"temperature\""));
    }
}
