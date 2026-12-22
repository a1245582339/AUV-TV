pub mod live;
pub mod m3u8;
pub mod unwrap;
pub mod url_norm;

use wasm_bindgen::prelude::*;

/// Wasm & native entry: normalizes IDN / Punycode URLs (e.g. `http://www.饭太硬.cc/tv`).
#[wasm_bindgen]
pub fn wasm_normalize_url(raw: &str) -> Result<String, JsValue> {
    url_norm::normalize_url(raw).map_err(|e| JsValue::from_str(&e))
}

/// Wasm & native entry: resolves relative `./jar/...` or `./FTY/...` paths against config URL.
#[wasm_bindgen]
pub fn wasm_resolve_relative_url(base_url: &str, target: &str) -> String {
    url_norm::resolve_relative_tvbox_url(base_url, target)
}

/// Wasm & native entry: unwraps raw subscription bytes (Gzip, PNG+`**`+Base64, 2423 Hex-AES, loose JSON)
/// and returns serialized `UnwrapOutcome` JSON.
#[wasm_bindgen]
pub fn wasm_unwrap_subscription(raw_bytes: &[u8]) -> Result<String, JsValue> {
    let outcome =
        unwrap::unwrap_subscription_bytes(raw_bytes).map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&outcome).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Wasm & native entry: purifies HLS `.m3u8` manifest (rewrites relative URLs & strips ad discontinuities).
#[wasm_bindgen]
pub fn wasm_purify_m3u8(
    raw_m3u8: &str,
    base_url: &str,
    extra_ads_json: &str,
) -> Result<String, JsValue> {
    let extra: Vec<String> = serde_json::from_str(extra_ads_json).unwrap_or_default();
    let purified = m3u8::purify_hls_manifest(raw_m3u8, base_url, &extra);
    serde_json::to_string(&purified).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Wasm & native entry: parses M3U or TVBox `#genre#` TXT live playlists into grouped JSON.
#[wasm_bindgen]
pub fn wasm_parse_live(raw_text: &str, default_ua: Option<String>) -> Result<String, JsValue> {
    let groups = live::parse_live_content(raw_text, default_ua.as_deref());
    serde_json::to_string(&groups).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Wasm & native entry: AES-128-CBC Base64 decrypt helper for encrypted spider payloads.
#[wasm_bindgen]
pub fn wasm_aes128_cbc_decrypt(cipher_b64: &str, key: &str, iv: &str) -> Result<String, JsValue> {
    unwrap::aes128_cbc_decrypt_base64(cipher_b64, key, iv).map_err(|e| JsValue::from_str(&e))
}
