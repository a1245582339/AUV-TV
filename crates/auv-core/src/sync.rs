use crate::error::{AuvError, AuvResult};
use crate::follow::normalize_media_title;
use crate::health::now_unix_ms;
use crate::host::SecretStore;
use crate::http::{HttpRequest, HttpTransport};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub const DEFAULT_SYNC_API_BASE: &str = "https://sync.auvtv.ccwu.cc";
pub const PBKDF2_ITERATIONS: u32 = 100_000;
pub const PAIR_TTL_SEC: u32 = 600;
pub const PAIR_CLOCK_SKEW_TOLERANCE_MS: i64 = 30_000;
pub const SYNC_HTTP_TIMEOUT_MS: u64 = 7_000;
pub const MAX_SYNC_HISTORY_ITEMS: usize = 80;
pub const MAX_SYNC_FOLLOW_ITEMS: usize = 50;
pub const MAX_SYNC_HEALTH_ITEMS: usize = 200;
pub const MAX_CIPHERTEXT_BYTES: usize = 262_144;

const SYNC_STORAGE_KEY: &str = "auv_e2ee_sync_config_v1";

fn default_schema_version() -> u32 {
    1
}

/// Deserializes either an integer (`120`) or floating-point (`120.7`) JSON number into `i64`,
/// ensuring seamless interoperability with Web `video.currentTime` / `Date.now()` and Kotlin `Long`/`Double`.
fn deserialize_num_as_i64<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_u64().map(|u| u.min(i64::MAX as u64) as i64))
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .unwrap_or(0),
        _ => 0,
    })
}

pub fn b64url_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64url_decode(encoded: &str) -> AuvResult<Vec<u8>> {
    let clean = encoded.trim().trim_end_matches('=');
    URL_SAFE_NO_PAD
        .decode(clean)
        .map_err(|e| AuvError::Parse(format!("Base64URL 解码失败: {}", e)))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCredentials {
    pub box_id: String,
    pub master_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSyncConfig {
    #[serde(default = "default_api_base_string")]
    pub api_base: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credentials: Option<SyncCredentials>,
    #[serde(default)]
    pub last_version: u64,
    #[serde(default)]
    pub last_synced_at_ms: i64,
}

fn default_api_base_string() -> String {
    DEFAULT_SYNC_API_BASE.to_string()
}

impl Default for StoredSyncConfig {
    fn default() -> Self {
        Self {
            api_base: default_api_base_string(),
            credentials: None,
            last_version: 0,
            last_synced_at_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfigStatus {
    pub configured: bool,
    pub api_base: String,
    pub box_id: Option<String>,
    pub last_version: u64,
    pub last_synced_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingCodeSession {
    pub code: String,
    pub qr_payload: String,
    pub expires_at_ms: i64,
    pub box_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPushResult {
    pub version: u64,
    pub updated_at: i64,
    pub box_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPullResult {
    pub found: bool,
    pub not_modified: bool,
    pub version: u64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<SyncStateV1>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncMergeOutcome {
    pub merged_state: SyncStateV1,
    pub remote_found: bool,
    pub not_modified: bool,
    pub version: u64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSubscriptions {
    #[serde(default)]
    pub vod_url: String,
    #[serde(default)]
    pub live_url: String,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedHistoryItem {
    #[serde(default)]
    pub norm_key: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub site_key: String,
    #[serde(default)]
    pub site_name: String,
    #[serde(default)]
    pub vod_id: String,
    #[serde(default)]
    pub line_index: u32,
    #[serde(default)]
    pub line_name: String,
    #[serde(default)]
    pub episode_index: u32,
    #[serde(default)]
    pub episode_name: String,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub position_sec: i64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub duration_sec: i64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedFollowItem {
    #[serde(default)]
    pub norm_key: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub known_max_episode: u32,
    #[serde(default)]
    pub latest_episode_count: u32,
    #[serde(default)]
    pub latest_episode_name: String,
    #[serde(default)]
    pub has_unread_update: bool,
    #[serde(default)]
    pub preferred_site_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_best_site_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_best_site_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_best_vod_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub added_at: i64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSiteHealth {
    #[serde(default)]
    pub score: u8,
    #[serde(default)]
    pub avg_latency_ms: u32,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub cooldown_until: i64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStateV1 {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscriptions: Option<SyncedSubscriptions>,
    #[serde(default)]
    pub history: Vec<SyncedHistoryItem>,
    #[serde(default)]
    pub follows: Vec<SyncedFollowItem>,
    #[serde(default)]
    pub site_health: HashMap<String, SyncedSiteHealth>,
}

impl Default for SyncStateV1 {
    fn default() -> Self {
        Self {
            schema_version: 1,
            updated_at: 0,
            subscriptions: None,
            history: Vec::new(),
            follows: Vec::new(),
            site_health: HashMap::new(),
        }
    }
}

pub fn load_sync_config(store: &dyn SecretStore) -> StoredSyncConfig {
    store
        .get_string(SYNC_STORAGE_KEY.to_string())
        .and_then(|raw| serde_json::from_str::<StoredSyncConfig>(&raw).ok())
        .map(|mut cfg| {
            if cfg.api_base.trim().is_empty() {
                cfg.api_base = DEFAULT_SYNC_API_BASE.to_string();
            }
            cfg
        })
        .unwrap_or_default()
}

pub fn save_sync_config(store: &dyn SecretStore, cfg: &StoredSyncConfig) {
    if let Ok(raw) = serde_json::to_string(cfg) {
        store.set_string(SYNC_STORAGE_KEY.to_string(), raw);
    }
}

/// Generates a fresh sync box:
/// - `box_id` = 32-char lowercase hex of 16 random bytes
/// - `master_key` = `base64url_nopad` of 32 random bytes
pub fn generate_sync_credentials() -> SyncCredentials {
    let mut rng = rand::thread_rng();
    let mut box_bytes = [0u8; 16];
    let mut key_bytes = [0u8; 32];
    rng.fill_bytes(&mut box_bytes);
    rng.fill_bytes(&mut key_bytes);
    SyncCredentials {
        box_id: hex::encode(box_bytes),
        master_key: b64url_encode(&key_bytes),
    }
}

pub fn decode_master_key_32(master_key_b64: &str) -> AuvResult<[u8; 32]> {
    let raw = b64url_decode(master_key_b64)?;
    if raw.len() != 32 {
        return Err(AuvError::Parse(format!(
            "masterKey 长度必须为 32 字节（实际 {} 字节）",
            raw.len()
        )));
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&raw);
    Ok(arr)
}

/// `auth_token = hex(SHA-256("auv-auth-v1:" + master_key_b64))`
pub fn derive_box_auth_token(master_key_b64: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"auv-auth-v1:");
    hasher.update(master_key_b64.trim().as_bytes());
    hex::encode(hasher.finalize())
}

/// `code_hash = hex(SHA-256("auv-pair-v1:" + code))`
pub fn derive_pairing_code_hash(code: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"auv-pair-v1:");
    hasher.update(code.trim().as_bytes());
    hex::encode(hasher.finalize())
}

pub fn is_acceptable_pairing_code(code: &str) -> bool {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    if code.starts_with('0') || code == "123456" || code == "654321" {
        return false;
    }
    let first = code.as_bytes()[0];
    if code.bytes().all(|b| b == first) {
        return false;
    }
    true
}

pub fn generate_pairing_code() -> String {
    let mut rng = rand::thread_rng();
    loop {
        let n = 100_000u32 + (rng.next_u32() % 900_000u32);
        let s = format!("{:06}", n);
        if is_acceptable_pairing_code(&s) {
            return s;
        }
    }
}

/// Extracts and validates a 6-digit pairing code from user input (e.g. `"583 921"` or `"auvsync://pair?code=583921"`).
pub fn sanitize_pairing_code(raw: &str) -> AuvResult<String> {
    let trimmed = raw.trim();
    let candidate_source = if let Some(idx) = trimmed.find("code=") {
        &trimmed[idx + 5..]
    } else {
        trimmed
    };
    let digits: String = candidate_source
        .chars()
        .filter(|c| c.is_ascii_digit())
        .take(7)
        .collect();
    if digits.len() != 6 {
        return Err(AuvError::Parse("请输入有效的 6 位数字接力码".to_string()));
    }
    Ok(digits)
}

/// `PBKDF2-HMAC-SHA256(password = code.as_bytes(), salt = raw_16_bytes, iterations = 100_000, 32 bytes)`
pub fn derive_pairing_aes_key(code: &str, salt_bytes: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(code.as_bytes(), salt_bytes, PBKDF2_ITERATIONS, &mut out);
    out
}

pub fn encrypt_v1_aes_gcm_with_iv(
    key_32: &[u8; 32],
    iv_12: &[u8; 12],
    plaintext: &[u8],
) -> AuvResult<String> {
    let cipher = Aes256Gcm::new_from_slice(key_32)
        .map_err(|e| AuvError::Other(format!("AES-256-GCM 初始化失败: {}", e)))?;
    let nonce = Nonce::from_slice(iv_12);
    let ct_with_tag = cipher
        .encrypt(nonce, plaintext)
        .map_err(|_| AuvError::Other("AES-256-GCM 加密失败".to_string()))?;
    Ok(format!(
        "v1.{}.{}",
        b64url_encode(iv_12),
        b64url_encode(&ct_with_tag)
    ))
}

pub fn encrypt_v1_aes_gcm(key_32: &[u8; 32], plaintext: &[u8]) -> AuvResult<String> {
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    encrypt_v1_aes_gcm_with_iv(key_32, &iv, plaintext)
}

pub fn decrypt_v1_aes_gcm(key_32: &[u8; 32], token: &str) -> AuvResult<Vec<u8>> {
    let mut parts = token.trim().split('.');
    let ver = parts.next().unwrap_or("");
    let iv_b64 = parts.next().unwrap_or("");
    let ct_b64 = parts.next().unwrap_or("");
    if ver != "v1" || iv_b64.is_empty() || ct_b64.is_empty() || parts.next().is_some() {
        return Err(AuvError::Parse("密文格式无效（需为 v1.<iv>.<ct>）".to_string()));
    }

    let iv_bytes = b64url_decode(iv_b64)?;
    if iv_bytes.len() != 12 {
        return Err(AuvError::Parse(format!(
            "AES-GCM IV 长度错误（需 12 字节，实际 {} 字节）",
            iv_bytes.len()
        )));
    }
    let ct_with_tag = b64url_decode(ct_b64)?;
    if ct_with_tag.len() < 16 {
        return Err(AuvError::Parse("AES-GCM 密文长度不足（缺少 16 字节认证标签）".to_string()));
    }

    let cipher = Aes256Gcm::new_from_slice(key_32)
        .map_err(|e| AuvError::Other(format!("AES-256-GCM 初始化失败: {}", e)))?;
    let nonce = Nonce::from_slice(&iv_bytes);
    cipher
        .decrypt(nonce, ct_with_tag.as_ref())
        .map_err(|_| AuvError::Parse("端到端解密校验失败（配对码或主密钥不匹配）".to_string()))
}

pub fn encrypt_pairing_credentials(
    code: &str,
    salt_16: &[u8; 16],
    creds: &SyncCredentials,
) -> AuvResult<String> {
    let derived_key = derive_pairing_aes_key(code, salt_16);
    let payload = serde_json::to_vec(creds).map_err(|e| AuvError::Parse(e.to_string()))?;
    encrypt_v1_aes_gcm(&derived_key, &payload)
}

pub fn decrypt_pairing_credentials(
    code: &str,
    salt_b64: &str,
    encrypted_credentials: &str,
) -> AuvResult<SyncCredentials> {
    let salt_bytes = b64url_decode(salt_b64)?;
    if salt_bytes.len() < 8 {
        return Err(AuvError::Parse("配对盐值长度无效".to_string()));
    }
    let derived_key = derive_pairing_aes_key(code, &salt_bytes);
    let plain = decrypt_v1_aes_gcm(&derived_key, encrypted_credentials)?;
    let creds: SyncCredentials = serde_json::from_slice(&plain)
        .map_err(|e| AuvError::Parse(format!("配对凭证解析失败: {}", e)))?;
    if creds.box_id.trim().len() != 32 || decode_master_key_32(&creds.master_key).is_err() {
        return Err(AuvError::Parse("配对凭证字段格式不合法".to_string()));
    }
    Ok(creds)
}

async fn encrypt_pairing_credentials_async(
    code: String,
    salt_16: [u8; 16],
    creds: SyncCredentials,
) -> AuvResult<String> {
    if tokio::runtime::Handle::try_current().is_ok() {
        tokio::task::spawn_blocking(move || encrypt_pairing_credentials(&code, &salt_16, &creds))
            .await
            .map_err(|e| AuvError::Other(format!("配对密钥派生任务异常: {}", e)))?
    } else {
        encrypt_pairing_credentials(&code, &salt_16, &creds)
    }
}

async fn decrypt_pairing_credentials_async(
    code: String,
    salt_b64: String,
    encrypted_credentials: String,
) -> AuvResult<SyncCredentials> {
    if tokio::runtime::Handle::try_current().is_ok() {
        tokio::task::spawn_blocking(move || {
            decrypt_pairing_credentials(&code, &salt_b64, &encrypted_credentials)
        })
        .await
        .map_err(|e| AuvError::Other(format!("配对密钥解密任务异常: {}", e)))?
    } else {
        decrypt_pairing_credentials(&code, &salt_b64, &encrypted_credentials)
    }
}

pub fn encrypt_sync_state(master_key_b64: &str, state: &SyncStateV1) -> AuvResult<String> {
    let key = decode_master_key_32(master_key_b64)?;
    let plain = serde_json::to_vec(state).map_err(|e| AuvError::Parse(e.to_string()))?;
    encrypt_v1_aes_gcm(&key, &plain)
}

pub fn decrypt_sync_state(master_key_b64: &str, ciphertext: &str) -> AuvResult<SyncStateV1> {
    let key = decode_master_key_32(master_key_b64)?;
    let plain = decrypt_v1_aes_gcm(&key, ciphertext)?;
    serde_json::from_slice(&plain)
        .map_err(|e| AuvError::Parse(format!("同步箱数据反序列化失败: {}", e)))
}

fn resolve_norm_key(existing_key: &str, title: &str) -> String {
    let k = existing_key.trim();
    if !k.is_empty() {
        let norm = normalize_media_title(k);
        if !norm.is_empty() {
            return norm;
        }
        return k.to_lowercase();
    }
    let from_title = normalize_media_title(title);
    if !from_title.is_empty() {
        from_title
    } else {
        title.trim().to_lowercase()
    }
}

/// Normalizes a subscription source URL for equality checks (`trim()` + strip trailing `'/'`).
pub fn normalize_sync_source_url(raw: &str) -> &str {
    raw.trim().trim_end_matches('/')
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PairingSourceResolution {
    /// Branch 1: Either local or remote has neither VOD nor custom Live configured -> auto merge.
    OneSideEmptyAutoMerge,
    /// Branch 2: Both configured, same VOD URL, and custom Live URL matches or one side is empty -> auto merge.
    SameSourceAutoMerge,
    /// Branch 3: Both configured with conflicting sources -> prompt user before overwriting local with remote.
    ConflictPromptOverwrite,
}

pub fn classify_pairing_source_conflict(
    local_subs: Option<&SyncedSubscriptions>,
    remote_subs: Option<&SyncedSubscriptions>,
) -> PairingSourceResolution {
    let (l_vod, l_live) = local_subs
        .map(|s| {
            (
                normalize_sync_source_url(&s.vod_url),
                normalize_sync_source_url(&s.live_url),
            )
        })
        .unwrap_or(("", ""));
    let (r_vod, r_live) = remote_subs
        .map(|s| {
            (
                normalize_sync_source_url(&s.vod_url),
                normalize_sync_source_url(&s.live_url),
            )
        })
        .unwrap_or(("", ""));

    let l_empty = l_vod.is_empty() && l_live.is_empty();
    let r_empty = r_vod.is_empty() && r_live.is_empty();
    if l_empty || r_empty {
        return PairingSourceResolution::OneSideEmptyAutoMerge;
    }

    let vod_same = l_vod == r_vod;
    let live_compatible = l_live == r_live || l_live.is_empty() || r_live.is_empty();
    if vod_same && live_compatible {
        PairingSourceResolution::SameSourceAutoMerge
    } else {
        PairingSourceResolution::ConflictPromptOverwrite
    }
}

/// Conflict-free LWW + tombstone merge across local & remote `SyncStateV1`.
/// - `history` (cap 80) and `follows` (cap 50) align by `normKey` (falling back to `normalize_media_title(&title)`).
/// - Higher `updatedAt` wins; soft-delete tombstones (`deleted: true`) prevent resurrection of older records.
/// - `subscriptions` merges by `updatedAt` when `sync_sources == true`, otherwise retains `local.subscriptions`.
pub fn merge_sync_states(
    local: &SyncStateV1,
    remote: &SyncStateV1,
    sync_sources: bool,
) -> SyncStateV1 {
    let subscriptions = if !sync_sources {
        local.subscriptions.clone()
    } else {
        match (&local.subscriptions, &remote.subscriptions) {
            (Some(l), Some(r)) => {
                let l_vod = normalize_sync_source_url(&l.vod_url);
                let l_live = normalize_sync_source_url(&l.live_url);
                let r_vod = normalize_sync_source_url(&r.vod_url);
                let r_live = normalize_sync_source_url(&r.live_url);
                let l_empty = l_vod.is_empty() && l_live.is_empty();
                let r_empty = r_vod.is_empty() && r_live.is_empty();
                if l_empty && !r_empty {
                    Some(r.clone())
                } else if !l_empty && r_empty {
                    Some(l.clone())
                } else {
                    let mut chosen = if r.updated_at > l.updated_at {
                        r.clone()
                    } else {
                        l.clone()
                    };
                    if !l_vod.is_empty()
                        && l_vod == r_vod
                        && normalize_sync_source_url(&chosen.live_url).is_empty()
                    {
                        if !l_live.is_empty() {
                            chosen.live_url = l.live_url.clone();
                        } else if !r_live.is_empty() {
                            chosen.live_url = r.live_url.clone();
                        }
                    }
                    Some(chosen)
                }
            }
            (None, Some(r)) => Some(r.clone()),
            (Some(l), None) => Some(l.clone()),
            (None, None) => None,
        }
    };

    let mut history_map: HashMap<String, SyncedHistoryItem> = HashMap::new();
    for item in local.history.iter().chain(remote.history.iter()) {
        let key = resolve_norm_key(&item.norm_key, &item.title);
        if key.is_empty() {
            continue;
        }
        let mut normalized_item = item.clone();
        normalized_item.norm_key = key.clone();
        match history_map.get(&key) {
            Some(existing) => {
                let take = if normalized_item.updated_at != existing.updated_at {
                    normalized_item.updated_at > existing.updated_at
                } else if normalized_item.deleted != existing.deleted {
                    normalized_item.deleted
                } else {
                    normalized_item.position_sec > existing.position_sec
                };
                if take {
                    history_map.insert(key, normalized_item);
                }
            }
            None => {
                history_map.insert(key, normalized_item);
            }
        }
    }
    let mut history: Vec<SyncedHistoryItem> = history_map.into_values().collect();
    history.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.norm_key.cmp(&b.norm_key))
    });
    history.truncate(MAX_SYNC_HISTORY_ITEMS);

    let mut follow_map: HashMap<String, SyncedFollowItem> = HashMap::new();
    for item in local.follows.iter().chain(remote.follows.iter()) {
        let key = resolve_norm_key(&item.norm_key, &item.title);
        if key.is_empty() {
            continue;
        }
        let mut normalized_item = item.clone();
        normalized_item.norm_key = key.clone();
        match follow_map.get(&key) {
            Some(existing) => {
                let take = if normalized_item.updated_at != existing.updated_at {
                    normalized_item.updated_at > existing.updated_at
                } else if normalized_item.deleted != existing.deleted {
                    normalized_item.deleted
                } else {
                    normalized_item.latest_episode_count > existing.latest_episode_count
                };
                if take {
                    follow_map.insert(key, normalized_item);
                }
            }
            None => {
                follow_map.insert(key, normalized_item);
            }
        }
    }
    let mut follows: Vec<SyncedFollowItem> = follow_map.into_values().collect();
    follows.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.norm_key.cmp(&b.norm_key))
    });
    follows.truncate(MAX_SYNC_FOLLOW_ITEMS);

    let mut health_entries: HashMap<String, SyncedSiteHealth> = HashMap::new();
    for (k, v) in local.site_health.iter().chain(remote.site_health.iter()) {
        let clean_k = k.trim();
        if clean_k.is_empty() {
            continue;
        }
        let take = match health_entries.get(clean_k) {
            Some(existing) => v.updated_at > existing.updated_at,
            None => true,
        };
        if take {
            health_entries.insert(clean_k.to_string(), v.clone());
        }
    }
    if health_entries.len() > MAX_SYNC_HEALTH_ITEMS {
        let mut pairs: Vec<(String, SyncedSiteHealth)> = health_entries.into_iter().collect();
        pairs.sort_by(|a, b| b.1.updated_at.cmp(&a.1.updated_at));
        pairs.truncate(MAX_SYNC_HEALTH_ITEMS);
        health_entries = pairs.into_iter().collect();
    }

    let max_item_ts = history
        .first()
        .map(|h| h.updated_at)
        .unwrap_or(0)
        .max(follows.first().map(|f| f.updated_at).unwrap_or(0))
        .max(subscriptions.as_ref().map(|s| s.updated_at).unwrap_or(0));

    SyncStateV1 {
        schema_version: 1,
        updated_at: local.updated_at.max(remote.updated_at).max(max_item_ts),
        subscriptions,
        history,
        follows,
        site_health: health_entries,
    }
}

fn clean_api_base(api_base: Option<&str>) -> String {
    let raw = api_base.unwrap_or("").trim();
    let base = if raw.is_empty() {
        DEFAULT_SYNC_API_BASE
    } else {
        raw
    };
    base.trim_end_matches('/').to_string()
}

fn resolve_pairing_expires_at_ms(server_expires_at_ms: Option<i64>, local_now_ms: i64) -> i64 {
    let ttl_ms = PAIR_TTL_SEC as i64 * 1000;
    let local_expected = local_now_ms + ttl_ms;
    let candidate = match server_expires_at_ms {
        Some(srv) if srv.saturating_sub(local_expected).abs() <= PAIR_CLOCK_SKEW_TOLERANCE_MS => srv,
        _ => local_expected,
    };
    candidate.clamp(local_now_ms + 1_000, local_expected)
}

pub async fn create_pairing_code_remote(
    transport: &dyn HttpTransport,
    api_base: Option<&str>,
    creds: &SyncCredentials,
) -> AuvResult<PairingCodeSession> {
    let base = clean_api_base(api_base);
    let url = format!("{}/v1/pair/create", base);

    for attempt in 0..4 {
        let code = generate_pairing_code();
        let code_hash = derive_pairing_code_hash(&code);
        let mut salt_16 = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut salt_16);
        let salt_b64 = b64url_encode(&salt_16);
        let encrypted_credentials =
            encrypt_pairing_credentials_async(code.clone(), salt_16, creds.clone()).await?;

        let body = json!({
            "codeHash": code_hash,
            "salt": salt_b64,
            "encryptedCredentials": encrypted_credentials,
            "ttlSec": PAIR_TTL_SEC,
        })
        .to_string();

        let mut req = HttpRequest::post_json(&url, body);
        req.timeout_ms = Some(SYNC_HTTP_TIMEOUT_MS);
        let res = transport.send(req).await?;

        if res.status == 409 && attempt < 3 {
            continue;
        }
        if !res.is_ok() {
            return Err(AuvError::Network(format!(
                "创建配对码失败 (HTTP {}): {}",
                res.status,
                res.text()
            )));
        }

        let val: Value = res.json().unwrap_or_else(|_| json!({}));
        let local_now = now_unix_ms();
        let server_expires = val
            .get("expiresAt")
            .or_else(|| val.get("expiresAtMs"))
            .and_then(|v| v.as_i64());
        let expires_at_ms = resolve_pairing_expires_at_ms(server_expires, local_now);

        return Ok(PairingCodeSession {
            qr_payload: format!("auvsync://pair?code={}", code),
            code,
            expires_at_ms,
            box_id: creds.box_id.clone(),
        });
    }

    Err(AuvError::Other("配对码撞号重试已达上限，请重试".to_string()))
}

pub async fn claim_pairing_code_remote(
    transport: &dyn HttpTransport,
    api_base: Option<&str>,
    raw_code: &str,
) -> AuvResult<SyncCredentials> {
    let code = sanitize_pairing_code(raw_code)?;
    let code_hash = derive_pairing_code_hash(&code);
    let base = clean_api_base(api_base);
    let url = format!("{}/v1/pair/claim", base);

    let mut req = HttpRequest::post_json(&url, json!({ "codeHash": code_hash }).to_string());
    req.timeout_ms = Some(SYNC_HTTP_TIMEOUT_MS);
    let res = transport.send(req).await?;

    if res.status == 404 {
        return Err(AuvError::Other(
            "接力码不存在或已过期，请在原设备重新生成".to_string(),
        ));
    }
    if res.status == 429 {
        return Err(AuvError::Other(
            "输错次数过多触发保护，请 1 分钟后再试".to_string(),
        ));
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "认领配对码失败 (HTTP {})",
            res.status
        )));
    }

    let val: Value = res.json()?;
    let salt_b64 = val
        .get("salt")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AuvError::Parse("服务端响应缺少 salt".to_string()))?;
    let encrypted_credentials = val
        .get("encryptedCredentials")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AuvError::Parse("服务端响应缺少 encryptedCredentials".to_string()))?;

    decrypt_pairing_credentials_async(
        code,
        salt_b64.to_string(),
        encrypted_credentials.to_string(),
    )
    .await
}

pub async fn push_sync_state_remote(
    transport: &dyn HttpTransport,
    api_base: Option<&str>,
    creds: &SyncCredentials,
    state: &SyncStateV1,
) -> AuvResult<SyncPushResult> {
    let mut normalized_state = state.clone();
    normalized_state.schema_version = 1;
    if normalized_state.updated_at <= 0 {
        normalized_state.updated_at = now_unix_ms();
    }
    if normalized_state.history.len() > MAX_SYNC_HISTORY_ITEMS {
        normalized_state.history.truncate(MAX_SYNC_HISTORY_ITEMS);
    }
    if normalized_state.follows.len() > MAX_SYNC_FOLLOW_ITEMS {
        normalized_state.follows.truncate(MAX_SYNC_FOLLOW_ITEMS);
    }

    let mut ciphertext = encrypt_sync_state(&creds.master_key, &normalized_state)?;
    if ciphertext.len() > MAX_CIPHERTEXT_BYTES {
        normalized_state.site_health.clear();
        normalized_state.history.truncate(40);
        ciphertext = encrypt_sync_state(&creds.master_key, &normalized_state)?;
    }

    let base = clean_api_base(api_base);
    let url = format!("{}/v1/box/{}", base, creds.box_id.trim());
    let auth_token = derive_box_auth_token(&creds.master_key);

    let body = json!({
        "ciphertext": ciphertext,
        "updatedAt": normalized_state.updated_at,
        "schemaVersion": 1,
    })
    .to_string();

    let mut req = HttpRequest::put_json(url, body);
    req.timeout_ms = Some(SYNC_HTTP_TIMEOUT_MS);
    req.extra_headers.insert("X-Box-Auth".to_string(), auth_token);

    let res = transport.send(req).await?;
    if res.status == 403 {
        return Err(AuvError::Other("同步箱鉴权失败（密钥不匹配）".to_string()));
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "推送同步数据失败 (HTTP {})",
            res.status
        )));
    }

    let val: Value = res.json().unwrap_or_else(|_| json!({}));
    let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
    let updated_at = val
        .get("updatedAt")
        .and_then(|v| v.as_i64())
        .unwrap_or(normalized_state.updated_at);

    Ok(SyncPushResult {
        version,
        updated_at,
        box_id: creds.box_id.clone(),
    })
}

pub async fn pull_sync_state_remote(
    transport: &dyn HttpTransport,
    api_base: Option<&str>,
    creds: &SyncCredentials,
    since_version: Option<u64>,
) -> AuvResult<SyncPullResult> {
    let base = clean_api_base(api_base);
    let url = match since_version {
        Some(v) if v > 0 => format!("{}/v1/box/{}?sinceVersion={}", base, creds.box_id.trim(), v),
        _ => format!("{}/v1/box/{}", base, creds.box_id.trim()),
    };
    let auth_token = derive_box_auth_token(&creds.master_key);

    let mut req = HttpRequest::get(url);
    req.timeout_ms = Some(SYNC_HTTP_TIMEOUT_MS);
    req.extra_headers.insert("X-Box-Auth".to_string(), auth_token);

    let res = transport.send(req).await?;
    if res.status == 404 {
        return Ok(SyncPullResult {
            found: false,
            not_modified: false,
            version: 0,
            updated_at: 0,
            state: None,
        });
    }
    if res.status == 403 {
        return Err(AuvError::Other("同步箱鉴权失败（密钥不匹配）".to_string()));
    }
    if res.status == 304 {
        return Ok(SyncPullResult {
            found: true,
            not_modified: true,
            version: since_version.unwrap_or(0),
            updated_at: 0,
            state: None,
        });
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "拉取同步数据失败 (HTTP {})",
            res.status
        )));
    }

    let val: Value = res.json()?;
    let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    let updated_at = val.get("updatedAt").and_then(|v| v.as_i64()).unwrap_or(0);
    let not_modified = val
        .get("notModified")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if not_modified {
        return Ok(SyncPullResult {
            found: true,
            not_modified: true,
            version,
            updated_at,
            state: None,
        });
    }

    let ciphertext = val
        .get("ciphertext")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AuvError::Parse("同步箱响应缺少 ciphertext".to_string()))?;
    let state = decrypt_sync_state(&creds.master_key, ciphertext)?;

    Ok(SyncPullResult {
        found: true,
        not_modified: false,
        version,
        updated_at,
        state: Some(state),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::HttpResponse;
    use async_trait::async_trait;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };

    #[test]
    fn test_deterministic_webcrypto_aes_256_gcm_and_pbkdf2_vectors() {
        // Exact deterministic test vector generated by WebCrypto (`crypto.subtle`):
        // code = "583921"
        // salt = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]
        // iv   = [1,2,3,4,5,6,7,8,9,10,11,12]
        let code = "583921";
        let salt: [u8; 16] = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
            0x0e, 0x0f,
        ];
        assert_eq!(b64url_encode(&salt), "AAECAwQFBgcICQoLDA0ODw");
        assert_eq!(
            derive_pairing_code_hash(code),
            "3d367afe31758a36106c0b96a68e1983cc881865974ef99af6f8e5dd7430c5c5"
        );

        let derived_key = derive_pairing_aes_key(code, &salt);
        assert_eq!(
            hex::encode(derived_key),
            "47550e1f5cea3dd696d34e146c7fc30b520792303c32ac347c1178b23cf6b02e"
        );

        let iv: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        let creds = SyncCredentials {
            box_id: "0123456789abcdef0123456789abcdef".to_string(),
            master_key: b64url_encode(&[0x42u8; 32]),
        };
        assert_eq!(
            derive_box_auth_token(&creds.master_key),
            "f30f81f4436c0fa79c88063ef2b061b217c2cd220bf29d5c354ebe7100e916f5"
        );

        let plain_json = serde_json::to_vec(&creds).unwrap();
        let token = encrypt_v1_aes_gcm_with_iv(&derived_key, &iv, &plain_json).unwrap();
        let expected_webcrypto_token = "v1.AQIDBAUGBwgJCgsM.jv9Oirk4KhTAVJ4UQlggi62gZq-16fSfl-ygzSAdtQzYlrTQh7_Ws1uJ7eInxWmibTUvRjJ4GpB5ZcfyWoMaQ4lOsbCtoWOs6tgCNoVcWoPNFRNQ8QwTEZxZ9gOeAiPIgHKPjOiPV7nRtILJ7qdSUFVgxac8DQ";
        assert_eq!(token, expected_webcrypto_token);

        let decrypted =
            decrypt_pairing_credentials(code, &b64url_encode(&salt), expected_webcrypto_token)
                .unwrap();
        assert_eq!(decrypted, creds);

        // Wrong 6-digit code must fail AES-GCM authentication tag verification!
        assert!(
            decrypt_pairing_credentials("583922", &b64url_encode(&salt), expected_webcrypto_token)
                .is_err()
        );
    }

    #[test]
    fn test_pairing_code_generator_avoids_weak_patterns() {
        for _ in 0..500 {
            let code = generate_pairing_code();
            assert!(is_acceptable_pairing_code(&code), "bad code: {}", code);
        }
        assert!(!is_acceptable_pairing_code("111111"));
        assert!(!is_acceptable_pairing_code("999999"));
        assert!(!is_acceptable_pairing_code("123456"));
        assert!(!is_acceptable_pairing_code("654321"));
        assert!(!is_acceptable_pairing_code("012345"));
        assert_eq!(
            sanitize_pairing_code("auvsync://pair?code=583 921").unwrap(),
            "583921"
        );
    }

    #[test]
    fn test_merge_sync_states_lww_tombstone_and_caps() {
        let local = SyncStateV1 {
            schema_version: 1,
            updated_at: 1000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://old.vod".into(),
                live_url: "https://old.live".into(),
                updated_at: 1000,
            }),
            history: vec![
                SyncedHistoryItem {
                    norm_key: String::new(),
                    title: "[4K] 庆余年 第二季 (2024)".into(),
                    episode_index: 3,
                    position_sec: 120,
                    updated_at: 1000,
                    deleted: false,
                    ..Default::default()
                },
                SyncedHistoryItem {
                    norm_key: "繁花".into(),
                    title: "繁花".into(),
                    episode_index: 8,
                    position_sec: 900,
                    updated_at: 2500,
                    deleted: false,
                    ..Default::default()
                },
            ],
            follows: vec![SyncedFollowItem {
                norm_key: "漫长的季节".into(),
                title: "漫长的季节".into(),
                known_max_episode: 12,
                updated_at: 1500,
                deleted: false,
                ..Default::default()
            }],
            site_health: HashMap::new(),
        };

        let remote = SyncStateV1 {
            schema_version: 1,
            updated_at: 3000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://new.vod".into(),
                live_url: "https://new.live".into(),
                updated_at: 2000,
            }),
            history: vec![
                // Newer progress on another device with Traditional Chinese title aligns on "庆余年第二季"!
                SyncedHistoryItem {
                    norm_key: String::new(),
                    title: "慶餘年 第二季 HD中字".into(),
                    episode_index: 5,
                    position_sec: 640,
                    updated_at: 2200,
                    deleted: false,
                    ..Default::default()
                },
                // Older entry for "繁花" must NOT overwrite local ts=2500
                SyncedHistoryItem {
                    norm_key: "繁花".into(),
                    title: "繁花".into(),
                    episode_index: 2,
                    position_sec: 50,
                    updated_at: 1100,
                    deleted: false,
                    ..Default::default()
                },
            ],
            follows: vec![
                // Soft-delete tombstone at ts=2800 prevents resurrection of ts=1500!
                SyncedFollowItem {
                    norm_key: "漫长的季节".into(),
                    title: "漫长的季节".into(),
                    known_max_episode: 12,
                    updated_at: 2800,
                    deleted: true,
                    ..Default::default()
                },
            ],
            site_health: HashMap::new(),
        };

        let merged = merge_sync_states(&local, &remote, true);
        assert_eq!(
            merged.subscriptions.as_ref().unwrap().vod_url,
            "https://new.vod"
        );
        assert_eq!(merged.history.len(), 2);
        let qyn = merged
            .history
            .iter()
            .find(|h| h.norm_key == "庆余年第二季")
            .unwrap();
        assert_eq!(qyn.episode_index, 5);
        assert_eq!(qyn.position_sec, 640);

        let fh = merged.history.iter().find(|h| h.norm_key == "繁花").unwrap();
        assert_eq!(fh.episode_index, 8);
        assert_eq!(fh.position_sec, 900);

        assert_eq!(merged.follows.len(), 1);
        assert!(merged.follows[0].deleted);

        // With sync_sources == false, local subscriptions remain untouched
        let merged_no_src = merge_sync_states(&local, &remote, false);
        assert_eq!(
            merged_no_src.subscriptions.as_ref().unwrap().vod_url,
            "https://old.vod"
        );

        // Verify float-seconds tolerance when deserializing JSON produced by Web `<video>.currentTime`
        let web_json = r#"{"schemaVersion":1,"updatedAt":1700000000123,"history":[{"normKey":"三体","title":"三体","positionSec":142.6,"durationSec":2700.2,"updatedAt":1700000000000,"deleted":false}],"follows":[],"siteHealth":{}}"#;
        let parsed: SyncStateV1 = serde_json::from_str(web_json).unwrap();
        assert_eq!(parsed.history[0].position_sec, 143);
        assert_eq!(parsed.history[0].duration_sec, 2700);
    }

    #[test]
    fn test_merge_sync_states_preserves_non_empty_subscriptions_against_newer_empty() {
        // Case 1: Fresh unconfigured device (empty subscriptions with brand-new `now` timestamp)
        // claims a 6-digit code from an already-configured sender device (older timestamp).
        let fresh_claiming_local = SyncStateV1 {
            schema_version: 1,
            updated_at: 2_000_000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: String::new(),
                live_url: "   ".into(),
                updated_at: 2_000_000,
            }),
            ..Default::default()
        };
        let configured_sender_remote = SyncStateV1 {
            schema_version: 1,
            updated_at: 1_000_000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://sender.example.com/vod.json".into(),
                live_url: "https://sender.example.com/live.m3u".into(),
                updated_at: 1_000_000,
            }),
            ..Default::default()
        };

        let merged_on_fresh =
            merge_sync_states(&fresh_claiming_local, &configured_sender_remote, true);
        let subs1 = merged_on_fresh.subscriptions.expect("must keep sender subs");
        assert_eq!(subs1.vod_url, "https://sender.example.com/vod.json");
        assert_eq!(subs1.live_url, "https://sender.example.com/live.m3u");
        assert_eq!(subs1.updated_at, 1_000_000);

        // Case 2: Configured device (older subscription timestamp) claims a 6-digit code
        // generated by a brand-new empty device (newer empty subscription timestamp).
        let merged_on_configured =
            merge_sync_states(&configured_sender_remote, &fresh_claiming_local, true);
        let subs2 = merged_on_configured
            .subscriptions
            .expect("must keep local real subs");
        assert_eq!(subs2.vod_url, "https://sender.example.com/vod.json");
        assert_eq!(subs2.live_url, "https://sender.example.com/live.m3u");
        assert_eq!(subs2.updated_at, 1_000_000);

        // Case 3: Both non-empty still resolves by `updated_at` LWW.
        let newer_configured = SyncStateV1 {
            schema_version: 1,
            updated_at: 3_000_000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://newer.example.com/vod.json".into(),
                live_url: String::new(),
                updated_at: 3_000_000,
            }),
            ..Default::default()
        };
        let merged_both_non_empty =
            merge_sync_states(&configured_sender_remote, &newer_configured, true);
        assert_eq!(
            merged_both_non_empty.subscriptions.unwrap().vod_url,
            "https://newer.example.com/vod.json"
        );
    }

    #[test]
    fn test_classify_pairing_source_conflict_three_branches_and_trailing_slash() {
        let empty_subs = SyncedSubscriptions {
            vod_url: "  ".into(),
            live_url: "".into(),
            updated_at: 100,
        };
        let vod_a_with_live = SyncedSubscriptions {
            vod_url: "https://example.com/vod.json/".into(),
            live_url: "https://example.com/live.m3u/".into(),
            updated_at: 100,
        };
        let vod_a_without_live = SyncedSubscriptions {
            vod_url: "  https://example.com/vod.json  ".into(),
            live_url: "".into(),
            updated_at: 200,
        };
        let vod_a_diff_live = SyncedSubscriptions {
            vod_url: "https://example.com/vod.json".into(),
            live_url: "https://other.example.com/live.m3u".into(),
            updated_at: 200,
        };
        let vod_b = SyncedSubscriptions {
            vod_url: "https://another.example.com/vod.json".into(),
            live_url: "".into(),
            updated_at: 200,
        };

        // Branch 1: Either side has neither VOD nor custom Live
        assert_eq!(
            classify_pairing_source_conflict(None, Some(&vod_a_with_live)),
            PairingSourceResolution::OneSideEmptyAutoMerge
        );
        assert_eq!(
            classify_pairing_source_conflict(Some(&empty_subs), Some(&vod_a_with_live)),
            PairingSourceResolution::OneSideEmptyAutoMerge
        );
        assert_eq!(
            classify_pairing_source_conflict(Some(&vod_a_with_live), None),
            PairingSourceResolution::OneSideEmptyAutoMerge
        );

        // Branch 2: Same VOD (ignoring trailing slash & whitespace) + same Live or one side empty Live
        assert_eq!(
            classify_pairing_source_conflict(Some(&vod_a_with_live), Some(&vod_a_without_live)),
            PairingSourceResolution::SameSourceAutoMerge
        );

        // Branch 3: Different VOD or both have conflicting custom Live URLs
        assert_eq!(
            classify_pairing_source_conflict(Some(&vod_a_with_live), Some(&vod_b)),
            PairingSourceResolution::ConflictPromptOverwrite
        );
        assert_eq!(
            classify_pairing_source_conflict(Some(&vod_a_with_live), Some(&vod_a_diff_live)),
            PairingSourceResolution::ConflictPromptOverwrite
        );
    }

    #[tokio::test]
    async fn test_pair_409_retry_claim_and_box_push_pull_roundtrip() {
        #[derive(Default)]
        struct InMemorySyncServer {
            create_calls: AtomicUsize,
            pairs: Mutex<HashMap<String, (String, String)>>,
            boxes: Mutex<HashMap<String, (String, u64, i64, String)>>,
        }

        struct ServerTransport(Arc<InMemorySyncServer>);

        #[async_trait]
        impl HttpTransport for ServerTransport {
            async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
                assert_eq!(req.timeout_ms, Some(SYNC_HTTP_TIMEOUT_MS));
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);

                if req.url.ends_with("/v1/pair/create") {
                    let call_idx = self.0.create_calls.fetch_add(1, Ordering::SeqCst);
                    if call_idx == 0 {
                        // Simulate 409 collision on 1st attempt!
                        return Ok(HttpResponse {
                            status: 409,
                            body: json!({"ok": false, "error": "CODE_COLLISION"})
                                .to_string()
                                .into_bytes(),
                            ..Default::default()
                        });
                    }
                    let ch = body_val["codeHash"].as_str().unwrap().to_string();
                    let salt = body_val["salt"].as_str().unwrap().to_string();
                    let enc = body_val["encryptedCredentials"].as_str().unwrap().to_string();
                    self.0.pairs.lock().unwrap().insert(ch, (salt, enc));
                    return Ok(HttpResponse {
                        status: 200,
                        body: json!({"ok": true, "expiresAt": 1700000600000i64})
                            .to_string()
                            .into_bytes(),
                        ..Default::default()
                    });
                }

                if req.url.ends_with("/v1/pair/claim") {
                    let ch = body_val["codeHash"].as_str().unwrap();
                    if let Some((salt, enc)) = self.0.pairs.lock().unwrap().remove(ch) {
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({"ok": true, "salt": salt, "encryptedCredentials": enc})
                                .to_string()
                                .into_bytes(),
                            ..Default::default()
                        });
                    }
                    return Ok(HttpResponse {
                        status: 404,
                        body: json!({"ok": false, "error": "CODE_NOT_FOUND_OR_EXPIRED"})
                            .to_string()
                            .into_bytes(),
                        ..Default::default()
                    });
                }

                if req.url.contains("/v1/box/") {
                    let auth = req.extra_headers.get("X-Box-Auth").cloned().unwrap_or_default();
                    let path_part = req.url.split("/v1/box/").nth(1).unwrap();
                    let (box_id, query) = match path_part.split_once('?') {
                        Some((b, q)) => (b.to_string(), Some(q.to_string())),
                        None => (path_part.to_string(), None),
                    };

                    if req.method == "PUT" {
                        let ct = body_val["ciphertext"].as_str().unwrap().to_string();
                        let ts = body_val["updatedAt"].as_i64().unwrap();
                        let mut map = self.0.boxes.lock().unwrap();
                        let ver = match map.get(&box_id) {
                            Some((saved_auth, v, _, _)) => {
                                if *saved_auth != auth {
                                    return Ok(HttpResponse {
                                        status: 403,
                                        ..Default::default()
                                    });
                                }
                                v + 1
                            }
                            None => 1,
                        };
                        map.insert(box_id, (auth, ver, ts, ct));
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({"ok": true, "version": ver, "updatedAt": ts})
                                .to_string()
                                .into_bytes(),
                            ..Default::default()
                        });
                    } else {
                        let map = self.0.boxes.lock().unwrap();
                        let Some((saved_auth, ver, ts, ct)) = map.get(&box_id) else {
                            return Ok(HttpResponse {
                                status: 404,
                                ..Default::default()
                            });
                        };
                        if *saved_auth != auth {
                            return Ok(HttpResponse {
                                status: 403,
                                ..Default::default()
                            });
                        }
                        if let Some(q) = query {
                            if q == format!("sinceVersion={}", ver) {
                                return Ok(HttpResponse {
                                    status: 200,
                                    body: json!({"ok": true, "notModified": true, "version": ver, "updatedAt": ts})
                                        .to_string()
                                        .into_bytes(),
                                    ..Default::default()
                                });
                            }
                        }
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({"ok": true, "notModified": false, "version": ver, "updatedAt": ts, "ciphertext": ct})
                                .to_string()
                                .into_bytes(),
                            ..Default::default()
                        });
                    }
                }

                Ok(HttpResponse {
                    status: 500,
                    ..Default::default()
                })
            }
        }

        let srv = Arc::new(InMemorySyncServer::default());
        let transport = ServerTransport(srv.clone());

        let device_a_creds = generate_sync_credentials();
        let session = create_pairing_code_remote(&transport, None, &device_a_creds)
            .await
            .unwrap();
        assert_eq!(srv.create_calls.load(Ordering::SeqCst), 2); // retried after 409!
        assert_eq!(
            session.qr_payload,
            format!("auvsync://pair?code={}", session.code)
        );

        // Device B claims the 6-digit code
        let device_b_creds = claim_pairing_code_remote(&transport, None, &session.code)
            .await
            .unwrap();
        assert_eq!(device_b_creds, device_a_creds);

        // One-time burn: claiming a 2nd time fails with 404!
        assert!(claim_pairing_code_remote(&transport, None, &session.code)
            .await
            .is_err());

        // Device A pushes encrypted state
        let state_a = SyncStateV1 {
            schema_version: 1,
            updated_at: 1700000010000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://sub.example.com/tv.json".into(),
                live_url: "https://sub.example.com/live.m3u".into(),
                updated_at: 1700000010000,
            }),
            history: vec![SyncedHistoryItem {
                norm_key: "庆余年第二季".into(),
                title: "庆余年 第二季".into(),
                episode_index: 6,
                episode_name: "第07集".into(),
                position_sec: 432,
                duration_sec: 2700,
                updated_at: 1700000010000,
                deleted: false,
                ..Default::default()
            }],
            follows: Vec::new(),
            site_health: HashMap::new(),
        };
        let pushed = push_sync_state_remote(&transport, None, &device_a_creds, &state_a)
            .await
            .unwrap();
        assert_eq!(pushed.version, 1);

        // Device B pulls and decrypts identical state
        let pulled = pull_sync_state_remote(&transport, None, &device_b_creds, None)
            .await
            .unwrap();
        assert!(pulled.found);
        assert!(!pulled.not_modified);
        assert_eq!(pulled.version, 1);
        assert_eq!(pulled.state.unwrap(), state_a);

        // Pulling again with sinceVersion=1 returns notModified=true
        let not_mod = pull_sync_state_remote(&transport, None, &device_b_creds, Some(1))
            .await
            .unwrap();
        assert!(not_mod.not_modified);
        assert!(not_mod.state.is_none());
    }

    #[tokio::test]
    async fn test_pairing_expires_at_anchors_on_local_clock_skew_2h_fast_or_slow() {
        let base_now: i64 = 1_766_000_000_000;
        let ttl_ms = PAIR_TTL_SEC as i64 * 1000;
        let two_hours_ms: i64 = 2 * 3_600 * 1_000;

        // 1) Local clock 2 hours slower than server UTC -> must anchor to local_now + 600s (not 130m)
        let slow_clock_srv = base_now + two_hours_ms + ttl_ms;
        assert_eq!(
            resolve_pairing_expires_at_ms(Some(slow_clock_srv), base_now),
            base_now + ttl_ms
        );

        // 2) Local clock 2 hours faster than server UTC -> must anchor to local_now + 600s (not expired)
        let fast_clock_srv = base_now - two_hours_ms + ttl_ms;
        assert_eq!(
            resolve_pairing_expires_at_ms(Some(fast_clock_srv), base_now),
            base_now + ttl_ms
        );

        // 3) Synchronized clock within 30s tolerance -> preserves valid server expiry and clamps upper bound
        assert_eq!(
            resolve_pairing_expires_at_ms(Some(base_now + ttl_ms - 1_500), base_now),
            base_now + ttl_ms - 1_500
        );
        assert_eq!(
            resolve_pairing_expires_at_ms(Some(base_now + ttl_ms + 5_000), base_now),
            base_now + ttl_ms
        );
        assert_eq!(
            resolve_pairing_expires_at_ms(None, base_now),
            base_now + ttl_ms
        );

        // 4) End-to-end remote pairing creation with +2h and -2h skewed server timestamps
        struct SkewedTransport(i64);

        #[async_trait]
        impl HttpTransport for SkewedTransport {
            async fn send(&self, _req: HttpRequest) -> AuvResult<HttpResponse> {
                let skewed_expires = now_unix_ms() + self.0 + (PAIR_TTL_SEC as i64 * 1000);
                Ok(HttpResponse {
                    status: 200,
                    body: json!({ "ok": true, "expiresAt": skewed_expires })
                        .to_string()
                        .into_bytes(),
                    ..Default::default()
                })
            }
        }

        let creds = generate_sync_credentials();
        for offset_ms in [two_hours_ms, -two_hours_ms] {
            let before = now_unix_ms();
            let session = create_pairing_code_remote(&SkewedTransport(offset_ms), None, &creds)
                .await
                .unwrap();
            let after = now_unix_ms();
            assert!(session.expires_at_ms >= before + ttl_ms);
            assert!(session.expires_at_ms <= after + ttl_ms);
        }
    }
}
