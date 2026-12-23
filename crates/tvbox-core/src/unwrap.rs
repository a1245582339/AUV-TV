//! Clean-room Rust implementation of the TVBox subscription unwrapping & JSON sanitization
//! pipeline, interoperating with the open configuration envelope formats (`**` Base64 image
//! steganography, `2423...2324` Hex-AES-128-CBC, `$#key#$` inline AES, single/multi-repo JSON)
//! established by the upstream TVBox open-source ecosystem:
//! - CatVodTVOfficial/TVBoxOSC (https://github.com/CatVodTVOfficial/TVBoxOSC)
//! - FongMi/TV (https://github.com/FongMi/TV) & takagen99/Box (https://github.com/takagen99/Box)

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD},
    Engine as _,
};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Read;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;
type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;

const MAX_GZIP_UNCOMPRESSED_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnwrapOutcome {
    /// `"single"` (sites/lives subscription) or `"multi"` (storeHouse / urls repository)
    pub kind: String,
    /// Detected wrapper chain, e.g. `["image_stego_base64", "json_sanitize"]`
    pub layers: Vec<String>,
    /// Cleaned, strictly valid JSON string
    pub clean_json: String,
}

/// Unwraps any TVBox subscription binary payload into clean, strictly valid JSON:
/// - Transparent GZIP (`1f 8b`) with 8 MiB bomb cap
/// - UTF-8 / UTF-16 BOM stripping
/// - Image steganography (`PNG`/`JPG`/`GIF`/`BMP` + `**` + Base64)
/// - Raw `**` + Base64 obfuscation
/// - `2423` Hex-AES-128-CBC envelope
/// - `$#key#$` inline AES-128-CBC envelope
/// - Plain Base64 JSON
/// - Non-standard JSON cleanup (`//` line comments, `/* */` block comments, trailing commas)
pub fn unwrap_subscription_bytes(raw: &[u8]) -> Result<UnwrapOutcome, String> {
    if raw.is_empty() {
        return Err("订阅响应内容为空".to_string());
    }

    let mut layers = Vec::new();
    let mut working = raw.to_vec();

    if working.len() >= 2 && working[0] == 0x1f && working[1] == 0x8b {
        working = gunzip_bounded(&working)?;
        layers.push("gzip".to_string());
    }

    if let Some(decoded) = try_extract_star_stego(&working) {
        layers.push("image_stego_base64".to_string());
        working = decoded;
    }

    let mut text = decode_text_stripping_bom(&working)?;
    let trimmed_check = text.trim_start();

    if trimmed_check.starts_with("<!DOCTYPE")
        || trimmed_check.starts_with("<!doctype")
        || trimmed_check.starts_with("<html")
        || trimmed_check.starts_with("<HTML")
    {
        return Err(
            "上游返回了 HTML 网页而非 TVBox 配置（可能需要 okhttp 请求头或地址被网关拦截）"
                .to_string(),
        );
    }

    for _ in 0..4 {
        let t = text.trim();
        if t.starts_with('{') || t.starts_with('[') {
            break;
        }
        if let Some(rest) = t.strip_prefix("**") {
            if let Some(b) = decode_flexible_base64(rest.trim()) {
                if let Ok(s) = String::from_utf8(b) {
                    layers.push("star_prefix_base64".to_string());
                    text = s;
                    continue;
                }
            }
        }
        if is_hex_2423_envelope(t) {
            let decrypted = decrypt_tvbox_2423_hex(t)?;
            layers.push("hex_2423_aes128cbc".to_string());
            text = decrypted;
            continue;
        }
        if t.starts_with("$#") {
            if let Ok(decrypted) = decrypt_dollar_hash_aes(t) {
                layers.push("dollar_hash_aes128cbc".to_string());
                text = decrypted;
                continue;
            }
        }
        if let Some(b) = decode_flexible_base64(t) {
            if let Ok(s) = String::from_utf8(b) {
                let st = s.trim();
                if st.starts_with('{')
                    || st.starts_with('[')
                    || is_hex_2423_envelope(st)
                    || st.starts_with("**")
                {
                    layers.push("base64".to_string());
                    text = s;
                    continue;
                }
            }
        }
        break;
    }

    let sanitized = sanitize_loose_json(&text);
    if sanitized.len() != text.trim().len() {
        layers.push("json_sanitize".to_string());
    }

    let parsed: Value =
        serde_json::from_str(&sanitized).map_err(|e| format!("配置 JSON 解析失败: {}", e))?;

    let kind = classify_config_kind(&parsed)?;
    let clean_json =
        serde_json::to_string(&parsed).map_err(|e| format!("JSON 序列化失败: {}", e))?;

    Ok(UnwrapOutcome {
        kind,
        layers,
        clean_json,
    })
}

fn classify_config_kind(val: &Value) -> Result<String, String> {
    let obj = val
        .as_object()
        .ok_or_else(|| "TVBox 配置根节点必须是 JSON 对象".to_string())?;

    if obj.contains_key("urls") || obj.contains_key("storeHouse") {
        return Ok("multi".to_string());
    }
    if obj.contains_key("sites") || obj.contains_key("lives") {
        return Ok("single".to_string());
    }
    Err("JSON 中未找到 sites、lives、urls 或 storeHouse 字段".to_string())
}

fn gunzip_bounded(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = GzDecoder::new(data);
    let mut out = Vec::new();
    let mut chunk = [0u8; 16384];
    loop {
        let n = decoder
            .read(&mut chunk)
            .map_err(|e| format!("GZIP 解压失败: {}", e))?;
        if n == 0 {
            break;
        }
        if out.len() + n > MAX_GZIP_UNCOMPRESSED_BYTES {
            return Err("GZIP 解压超过 8MB 安全上限".to_string());
        }
        out.extend_from_slice(&chunk[..n]);
    }
    Ok(out)
}

fn try_extract_star_stego(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() < 10 {
        return None;
    }
    let mut i = bytes.len() - 2;
    while i > 0 {
        if bytes[i] == b'*' && bytes[i + 1] == b'*' {
            let tail = &bytes[i + 2..];
            if let Ok(tail_str) = std::str::from_utf8(tail) {
                let cleaned: String = tail_str.chars().filter(|c| !c.is_whitespace()).collect();
                if cleaned.len() >= 16 {
                    if let Some(decoded) = decode_flexible_base64(&cleaned) {
                        if looks_like_config_payload(&decoded) {
                            return Some(decoded);
                        }
                    }
                }
            }
        }
        i -= 1;
    }
    None
}

fn looks_like_config_payload(decoded: &[u8]) -> bool {
    if let Ok(s) = std::str::from_utf8(decoded) {
        let t = s.trim_start_matches('\u{FEFF}').trim_start();
        return t.starts_with('{')
            || t.starts_with("//")
            || t.starts_with("/*")
            || is_hex_2423_envelope(t)
            || t.starts_with("$#");
    }
    false
}

fn decode_flexible_base64(input: &str) -> Option<Vec<u8>> {
    let clean: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.is_empty() {
        return None;
    }
    STANDARD
        .decode(&clean)
        .or_else(|_| STANDARD_NO_PAD.decode(clean.trim_end_matches('=')))
        .or_else(|_| URL_SAFE.decode(&clean))
        .or_else(|_| URL_SAFE_NO_PAD.decode(clean.trim_end_matches('=')))
        .ok()
}

fn decode_text_stripping_bom(bytes: &[u8]) -> Result<String, String> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(bytes[3..].to_vec())
            .map_err(|e| format!("UTF-8 解码失败: {}", e));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() % 2 == 0 {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16(&u16s).map_err(|e| format!("UTF-16LE 解码失败: {}", e));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() % 2 == 0 {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16(&u16s).map_err(|e| format!("UTF-16BE 解码失败: {}", e));
    }
    String::from_utf8(bytes.to_vec()).map_err(|e| format!("配置内容不是有效 UTF-8 文本: {}", e))
}

fn is_hex_2423_envelope(s: &str) -> bool {
    let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    clean.len() > 36
        && clean.len() % 2 == 0
        && clean[..4].eq_ignore_ascii_case("2423")
        && clean.chars().all(|c| c.is_ascii_hexdigit())
}

fn pad_right_zero_16(raw: &[u8]) -> [u8; 16] {
    let mut out = [b'0'; 16];
    let n = raw.len().min(16);
    out[..n].copy_from_slice(&raw[..n]);
    out
}

pub fn decrypt_tvbox_2423_hex(raw_hex: &str) -> Result<String, String> {
    let clean: String = raw_hex
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect();

    if !clean.starts_with("2423") || clean.len() <= 34 || clean.len() % 2 != 0 {
        return Err("非法的 2423 十六进制密文头或长度".to_string());
    }

    let mut end_key_idx = None;
    let mut search_from = 4;
    while let Some(rel) = clean[search_from..].find("2324") {
        let abs = search_from + rel;
        if abs % 2 == 0 {
            end_key_idx = Some(abs);
            break;
        }
        search_from = abs + 1;
    }

    let key_end = end_key_idx.ok_or_else(|| "2423 密文缺少偶数对齐的 2324 结束符".to_string())?;
    let iv_start = clean.len() - 26;
    if key_end + 4 >= iv_start {
        return Err("2423 密文主体长度不足".to_string());
    }

    let key_bytes =
        hex::decode(&clean[4..key_end]).map_err(|e| format!("Key Hex 解码失败: {}", e))?;
    let cipher_bytes =
        hex::decode(&clean[key_end + 4..iv_start]).map_err(|e| format!("密文 Hex 解码失败: {}", e))?;
    let iv_bytes = hex::decode(&clean[iv_start..]).map_err(|e| format!("IV Hex 解码失败: {}", e))?;

    let key16 = pad_right_zero_16(&key_bytes);
    let iv16 = pad_right_zero_16(&iv_bytes);

    let decrypted = Aes128CbcDec::new(&key16.into(), &iv16.into())
        .decrypt_padded_vec_mut::<Pkcs7>(&cipher_bytes)
        .map_err(|_| "2423 AES-128-CBC 解密校验失败".to_string())?;

    String::from_utf8(decrypted).map_err(|e| format!("2423 解密结果非 UTF-8: {}", e))
}

pub fn encrypt_tvbox_2423_hex(plaintext: &str, key_ascii: &str, iv_13_ascii: &str) -> String {
    let key16 = pad_right_zero_16(key_ascii.as_bytes());
    let iv_trimmed = &iv_13_ascii.as_bytes()[..iv_13_ascii.len().min(13)];
    let mut iv13 = vec![b'0'; 13];
    iv13[..iv_trimmed.len()].copy_from_slice(iv_trimmed);
    let iv16 = pad_right_zero_16(&iv13);

    let encrypted = Aes128CbcEnc::new(&key16.into(), &iv16.into())
        .encrypt_padded_vec_mut::<Pkcs7>(plaintext.as_bytes());

    format!(
        "2423{}2324{}{}",
        hex::encode(key_ascii.as_bytes()),
        hex::encode(&encrypted),
        hex::encode(&iv13)
    )
}

fn decrypt_dollar_hash_aes(text: &str) -> Result<String, String> {
    let rest = text
        .strip_prefix("$#")
        .ok_or_else(|| "缺少 $# 前缀".to_string())?;
    let end = rest
        .find("#$")
        .ok_or_else(|| "缺少 #$ 结束标记".to_string())?;
    let key = pad_right_zero_16(&rest.as_bytes()[..end]);
    let body = rest[end + 2..].trim();
    let cipher_bytes = hex::decode(body)
        .ok()
        .or_else(|| decode_flexible_base64(body))
        .ok_or_else(|| "无法解码 $#...#$ 载荷".to_string())?;

    let decrypted = Aes128CbcDec::new(&key.into(), &key.into())
        .decrypt_padded_vec_mut::<Pkcs7>(&cipher_bytes)
        .map_err(|_| "$#...#$ AES 解密失败".to_string())?;
    String::from_utf8(decrypted).map_err(|e| format!("UTF-8 转换失败: {}", e))
}

pub fn aes128_cbc_decrypt_base64(
    cipher_b64: &str,
    key_utf8: &str,
    iv_utf8: &str,
) -> Result<String, String> {
    let cipher_bytes =
        decode_flexible_base64(cipher_b64).ok_or_else(|| "Base64 密文无效".to_string())?;
    let key16 = pad_right_zero_16(key_utf8.as_bytes());
    let iv16 = pad_right_zero_16(iv_utf8.as_bytes());

    let plain = Aes128CbcDec::new(&key16.into(), &iv16.into())
        .decrypt_padded_vec_mut::<Pkcs7>(&cipher_bytes)
        .map_err(|_| "AES-128-CBC 解密失败".to_string())?;
    String::from_utf8(plain).map_err(|e| format!("UTF-8 解码失败: {}", e))
}

pub fn sanitize_loose_json(input: &str) -> String {
    let trimmed = input.trim_start_matches('\u{FEFF}').trim();
    let chars: Vec<char> = trimmed.chars().collect();
    let mut no_comments = String::with_capacity(chars.len());
    let mut i = 0;
    let mut in_string = false;
    let mut escape = false;

    while i < chars.len() {
        let c = chars[i];
        if in_string {
            no_comments.push(c);
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if c == '"' {
            in_string = true;
            no_comments.push(c);
            i += 1;
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        }

        no_comments.push(c);
        i += 1;
    }

    let pass2_chars: Vec<char> = no_comments.chars().collect();
    let mut out = String::with_capacity(pass2_chars.len());
    in_string = false;
    escape = false;
    let mut j = 0;

    while j < pass2_chars.len() {
        let c = pass2_chars[j];
        if in_string {
            out.push(c);
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_string = false;
            }
            j += 1;
            continue;
        }

        if c == '"' {
            in_string = true;
            out.push(c);
            j += 1;
            continue;
        }

        if c == ',' {
            let mut k = j + 1;
            while k < pass2_chars.len() && pass2_chars[k].is_whitespace() {
                k += 1;
            }
            if k < pass2_chars.len() && (pass2_chars[k] == '}' || pass2_chars[k] == ']') {
                j += 1;
                continue;
            }
        }

        out.push(c);
        j += 1;
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    #[test]
    fn test_image_stego_unwrap() {
        let mut fake_png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0xFF, 0x42];
        let raw_cfg = r#"{
            // 行注释清理测试，同时保留双斜杠字符串 "proto://keep"
            "spider": "./jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb",
            "sites": [
                {"key": "豆豆", "name": "片单", "type": 3, "api": "csp_DouDouGuard",},
            ],
            "lives": [{"name": "直播", "url": "./live.m3u",}]
        }"#;
        fake_png.extend_from_slice(b"**");
        fake_png.extend_from_slice(STANDARD.encode(raw_cfg.as_bytes()).as_bytes());

        let res = unwrap_subscription_bytes(&fake_png).unwrap();
        assert_eq!(res.kind, "single");
        assert!(res.layers.contains(&"image_stego_base64".to_string()));
        let v: Value = serde_json::from_str(&res.clean_json).unwrap();
        assert_eq!(v["sites"][0]["api"], "csp_DouDouGuard");
        assert_eq!(v["lives"][0]["url"], "./live.m3u");
    }

    #[test]
    fn test_2423_hex_aes_roundtrip_and_gzip() {
        let plain = r#"{"urls":[{"url":"http://www.饭太硬.cc/tv","name":"饭太硬"}]}"#;
        let hex_cipher = encrypt_tvbox_2423_hex(plain, "tvboxkey", "1234567890abc");

        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(hex_cipher.as_bytes()).unwrap();
        let compressed = gz.finish().unwrap();

        let res = unwrap_subscription_bytes(&compressed).unwrap();
        assert_eq!(res.kind, "multi");
        assert!(res.layers.contains(&"gzip".to_string()));
        assert!(res.layers.contains(&"hex_2423_aes128cbc".to_string()));
        let v: Value = serde_json::from_str(&res.clean_json).unwrap();
        assert_eq!(v["urls"][0]["name"], "饭太硬");
    }

    #[test]
    fn test_reject_html_decoy_page() {
        let html = b"<!DOCTYPE html><html><head><title>Nav</title></head></html>";
        let err = unwrap_subscription_bytes(html).unwrap_err();
        assert!(err.contains("HTML"));
    }
}
