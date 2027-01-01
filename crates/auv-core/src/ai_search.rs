//! Cross-Platform AI Natural-Language Smart Media Search (`ai_search.rs`).
//! Resolves fuzzy plot memories, scene descriptions, or genre/mood preferences into
//! clean canonical Chinese film/series titles using the user's locally decrypted AI model key.

use crate::ai_vault::{
    load_existing_local_identity, load_local_encrypted_ai_config, sanitize_ai_provider_config,
    AiProviderConfig,
};
use crate::error::{AuvError, AuvResult};
use crate::health::now_unix_ms;
use crate::host::SecretStore;
use crate::http::{HttpRequest, HttpTransport};
use crate::sync::SyncedDeviceInfo;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSmartSearchResult {
    pub summary: String,
    pub candidates: Vec<AiSmartSearchCandidate>,
    pub model: String,
    pub latency_ms: u64,
}

const AI_SMART_SEARCH_SYSTEM_PROMPT: &str = r#"你是影视资料检索助手，负责根据用户的剧情记忆、场景描述、角色特征或观影偏好，精准匹配对应的电影、剧集、动漫、综艺或纪录片片名，供点播搜索引擎检索片源。

请严格只输出一个合法的 JSON 对象（不要输出 Markdown 代码块，不要输出额外解释文字），格式如下：
{
  "summary": "简短总结匹配结果（12~36字）",
  "candidates": [
    {
      "title": "标准中文影视片名",
      "year": "四位年份如2022，不确定填空字符串",
      "category": "电影/剧集/动漫/综艺/纪录片",
      "reason": "一句话说明与用户描述的契合点（15~42字）"
    }
  ]
}

规则：
1. 返回 1 到 5 部最契合的真实影视作品，按匹配度从高到低排列。若用户描述的是具体某一部作品，将最准确的那部排在第一位；若用户寻求推荐，给出 4 到 5 部高契合度代表作。
2. title 必须是国内主流影视库收录的纯净标准中文译名或原名（例如"开端"、"火星救援"、"盗梦空间"），严禁带书名号《》、引号、年份后缀或多余标点。
3. 严禁虚构不存在的影视作品。"#;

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
    // Strip closed <think>...</think> blocks (case-insensitive)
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
                // Unclosed <think>: jump to the first '{' or '[' after <think>
                if let Some(json_rel) = cleaned[start + 7..].find(['{', '[']) {
                    cleaned = cleaned[start + 7 + json_rel..].trim().to_string();
                }
                break;
            }
        }
        break;
    }

    // Strip markdown ```json ... ``` fences if present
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
    })
}

pub fn parse_ai_smart_search_output(
    raw_text: &str,
) -> AuvResult<(String, Vec<AiSmartSearchCandidate>)> {
    let cleaned = strip_thinking_and_fences(raw_text);

    let push_dedup = |list: &mut Vec<AiSmartSearchCandidate>,
                      seen: &mut HashSet<String>,
                      cand: Option<AiSmartSearchCandidate>| {
        if list.len() >= 6 {
            return;
        }
        if let Some(c) = cand {
            let norm: String = c
                .title
                .to_lowercase()
                .chars()
                .filter(|ch| !ch.is_whitespace())
                .collect();
            if !norm.is_empty() && seen.insert(norm) {
                list.push(c);
            }
        }
    };

    if let Some(json_sub) = extract_balanced_json_substring(&cleaned) {
        if let Ok(parsed) = serde_json::from_str::<Value>(json_sub) {
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            let mut summary = String::new();

            if let Some(arr) = parsed.as_array() {
                for item in arr {
                    push_dedup(&mut out, &mut seen, normalize_candidate_value(item));
                }
            } else if let Some(obj) = parsed.as_object() {
                if let Some(s) = obj.get("summary").and_then(Value::as_str) {
                    summary = s.trim().chars().take(120).collect();
                }
                let arr_opt = obj
                    .get("candidates")
                    .and_then(Value::as_array)
                    .or_else(|| obj.get("movies").and_then(Value::as_array))
                    .or_else(|| obj.get("items").and_then(Value::as_array))
                    .or_else(|| obj.get("results").and_then(Value::as_array));
                if let Some(arr) = arr_opt {
                    for item in arr {
                        push_dedup(&mut out, &mut seen, normalize_candidate_value(item));
                    }
                }
            }

            if !out.is_empty() {
                let final_summary = if summary.is_empty() {
                    format!("匹配到 {} 部相关作品", out.len())
                } else {
                    summary
                };
                return Ok((final_summary, out));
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
        let norm: String = title
            .to_lowercase()
            .chars()
            .filter(|ch| !ch.is_whitespace())
            .collect();
        if !seen.insert(norm) {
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
        });
        if fallback.len() >= 5 {
            break;
        }
    }

    if !fallback.is_empty() {
        let summary = format!("匹配到 {} 部相关作品", fallback.len());
        return Ok((summary, fallback));
    }

    Err(AuvError::Parse(
        "AI 未能识别出对应的影视片名，请换一种方式描述剧情或特征".to_string(),
    ))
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

pub async fn ai_smart_search(
    transport: &dyn HttpTransport,
    store: &dyn SecretStore,
    self_device: &SyncedDeviceInfo,
    user_prompt: &str,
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
    if !clean.base_url.starts_with("http://") && !clean.base_url.starts_with("https://") {
        return Err(AuvError::Parse(
            "AI 模型服务地址无效，请在「设置」中检查 Base URL".to_string(),
        ));
    }
    if clean.model.is_empty() {
        return Err(AuvError::Parse(
            "AI 模型名称未填写，请在「设置」中检查".to_string(),
        ));
    }

    let endpoint = if clean.base_url.ends_with("/chat/completions") {
        clean.base_url.clone()
    } else {
        format!("{}/chat/completions", clean.base_url.trim_end_matches('/'))
    };

    let truncated_prompt: String = prompt.chars().take(600).collect();
    let reasoning = is_reasoning_model_name(&clean.model);
    let payload = if reasoning {
        json!({
            "model": clean.model,
            "messages": [
                { "role": "system", "content": AI_SMART_SEARCH_SYSTEM_PROMPT },
                { "role": "user", "content": truncated_prompt }
            ],
            "max_tokens": 1600,
            "stream": false
        })
    } else {
        json!({
            "model": clean.model,
            "messages": [
                { "role": "system", "content": AI_SMART_SEARCH_SYSTEM_PROMPT },
                { "role": "user", "content": truncated_prompt }
            ],
            "max_tokens": 900,
            "temperature": 0.3,
            "stream": false
        })
    };

    let mut req = HttpRequest::post_json(endpoint, payload.to_string());
    req.timeout_ms = Some(35_000);
    req.extra_headers
        .insert("Authorization".to_string(), format!("Bearer {}", clean.api_key));

    let started = now_unix_ms();
    let resp = transport.send(req).await?;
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

    let (summary, candidates) = parse_ai_smart_search_output(&content)?;
    let actual_model = val
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or(clean.model);

    Ok(AiSmartSearchResult {
        summary,
        candidates,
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
    fn test_parse_ai_smart_search_handles_clean_json_thinking_and_fences() {
        let raw_with_think = r#"<think>
用户想找程序员和女大学生在公交车爆炸循环的国产剧，显然是2022年的《开端》。
</think>
```json
{
  "summary": "为你找到公交车时间循环题材剧集",
  "candidates": [
    {
      "title": "《开端》 (2022)",
      "year": "",
      "category": "剧集",
      "reason": "游戏架构师肖鹤云与李诗情在45路公交车爆炸时间循环中寻找真相"
    },
    {
      "title": "源代码",
      "year": 2011,
      "category": "电影",
      "reason": "列车爆炸8分钟时间循环悬疑科幻经典"
    }
  ]
}
```"#;

        let (summary, cands) = parse_ai_smart_search_output(raw_with_think).unwrap();
        assert_eq!(summary, "为你找到公交车时间循环题材剧集");
        assert_eq!(cands.len(), 2);
        assert_eq!(cands[0].title, "开端");
        assert_eq!(cands[0].year, "2022");
        assert_eq!(cands[0].category, "剧集");
        assert_eq!(cands[1].title, "源代码");
        assert_eq!(cands[1].year, "2011");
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
                        "content": "<think>分析剧情...</think>{\"summary\":\"匹配到梦境潜入科幻电影\",\"candidates\":[{\"title\":\"盗梦空间\",\"year\":\"2010\",\"category\":\"电影\",\"reason\":\"诺兰执导的多层梦境潜入经典\"}]}"
                    }
                }]
            }),
        };

        let res = ai_smart_search(&transport, &store, &dev, "诺兰拍的多层梦境潜入电影")
            .await
            .unwrap();
        assert_eq!(res.model, "deepseek-reasoner");
        assert_eq!(res.candidates.len(), 1);
        assert_eq!(res.candidates[0].title, "盗梦空间");
        assert_eq!(res.candidates[0].year, "2010");

        let reqs = seen.lock().unwrap();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].url, "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(
            reqs[0].extra_headers.get("Authorization").map(String::as_str),
            Some("Bearer sk-test-secret-key")
        );
        // Reasoning model must omit temperature
        let body_str = String::from_utf8_lossy(reqs[0].body.as_deref().unwrap());
        assert!(!body_str.contains("\"temperature\""));
    }
}
