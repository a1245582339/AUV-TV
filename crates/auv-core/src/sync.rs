use crate::ai_vault::{
    build_pair_offer_sign_message, clear_active_host_pair_secret, clear_local_encrypted_ai_config,
    compute_pair_claim_proof_hex, constant_time_eq_hex, create_signed_ai_clear_notice,
    create_trust_delegation, create_trust_revocation, derive_pair_code_verifier_hex,
    derive_pair_proof_key_hex, derive_pair_relay_lookup_id_hex, format_pubkey_short_id,
    get_or_create_local_identity, is_valid_p256_uncompressed_pubkey, load_active_host_pair_secret,
    load_existing_local_identity, load_local_encrypted_ai_config, mask_api_key,
    merge_vault_delegations, merge_vault_devices, merge_vault_revocations,
    open_ai_config_envelope, open_pair_bootstrap_envelope, prune_superseded_revocations,
    resolve_trusted_peers_from_self, sanitize_ai_provider_config, save_active_host_pair_secret,
    save_local_encrypted_ai_config, seal_ai_config_envelope, seal_pair_bootstrap_envelope,
    sign_message_p256, verify_signature_p256, verify_signed_ai_clear_notice,
    verify_trust_delegation, ActiveHostPairSecret, AiKeyVaultV1, AiProviderConfig,
    AiVaultStatusSummary, DeviceTrustDelegation, EncryptedAiKeyEnvelope,
    EncryptedPairBootstrapEnvelope, VaultDevicePublicEntry, SYNC_AI_VAULT_FILE_NAME,
};
use crate::error::{AuvError, AuvResult};
use crate::follow::normalize_media_title;
use crate::health::now_unix_ms;
use crate::host::{load_credentials, save_credentials, SecretStore};
use crate::http::{HttpRequest, HttpTransport};
use crate::model::{CloudCredentials, CloudProvider};
use crate::netdisk::sync_storage::{
    delete_all_sync_data, delete_sync_file, is_supported_sync_provider, read_sync_file,
    write_sync_file, SYNC_PAIR_FILE_NAME, SYNC_STATE_FILE_NAME,
};
use crate::netdisk::NetdiskRuntime;
use rand::RngCore;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const PAIR_TTL_SEC: u32 = 300; // 5 minutes
pub const PAIR_CLOCK_SKEW_TOLERANCE_MS: i64 = 30_000;
pub const MAX_SYNC_HISTORY_ITEMS: usize = 80;
pub const MAX_SYNC_FOLLOW_ITEMS: usize = 50;
pub const MAX_SYNC_HEALTH_ITEMS: usize = 200;
pub const MAX_SYNC_DEVICES: usize = 20;

fn default_schema_version_v1() -> u32 {
    1
}

fn default_schema_version_v2() -> u32 {
    2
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

fn deserialize_num_as_u64<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().map(|i| i.max(0) as u64))
            .or_else(|| n.as_f64().map(|f| f.max(0.0).round() as u64))
            .unwrap_or(0),
        _ => 0,
    })
}

fn deserialize_opt_num_as_i64<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_u64().map(|u| u.min(i64::MAX as u64) as i64))
            .or_else(|| n.as_f64().map(|f| f.round() as i64)),
        _ => None,
    })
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
pub struct SyncedDeviceInfo {
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub platform: String, // "web" | "desktop" | "mobile" | "tv"
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub paired_at: i64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub last_seen_at: i64,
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
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub episode_url: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub line_site_key: String,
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

pub type SiteHealthEntry = SyncedSiteHealth;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStateV1 {
    #[serde(default = "default_schema_version_v1")]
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
    pub site_health: HashMap<String, SiteHealthEntry>,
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

/// Cross-platform Netdisk Sync State v2 (`auv_sync_state.json`).
/// Deserializes both v1 and v2 JSON payloads cleanly; serializes with `schemaVersion: 2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStateV2 {
    #[serde(default = "default_schema_version_v2")]
    pub schema_version: u32,
    #[serde(default)]
    pub group_id: String,
    #[serde(default, deserialize_with = "deserialize_num_as_u64")]
    pub version: u64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscriptions: Option<SyncedSubscriptions>,
    #[serde(default)]
    pub devices: Vec<SyncedDeviceInfo>,
    #[serde(default)]
    pub history: Vec<SyncedHistoryItem>,
    #[serde(default)]
    pub follows: Vec<SyncedFollowItem>,
    #[serde(default)]
    pub site_health: HashMap<String, SiteHealthEntry>,
}

impl Default for SyncStateV2 {
    fn default() -> Self {
        Self {
            schema_version: 2,
            group_id: String::new(),
            version: 0,
            updated_at: 0,
            subscriptions: None,
            devices: Vec::new(),
            history: Vec::new(),
            follows: Vec::new(),
            site_health: HashMap::new(),
        }
    }
}

impl From<SyncStateV1> for SyncStateV2 {
    fn from(v1: SyncStateV1) -> Self {
        Self {
            schema_version: 2,
            group_id: String::new(),
            version: 0,
            updated_at: v1.updated_at,
            subscriptions: v1.subscriptions,
            devices: Vec::new(),
            history: v1.history,
            follows: v1.follows,
            site_health: v1.site_health,
        }
    }
}

/// Pairing code record persisted in `/地道影视同步/auv_sync_pair.json` (valid for 5 minutes).
/// In v3 zero-plaintext pairing, `code` is always `""` on Netdisk; `code_verifier` + `host_signature`
/// authenticate the 6-digit pairing offer without ever writing the plaintext code to Netdisk.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingCodeRecord {
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub group_id: String,
    #[serde(default)]
    pub host_device_id: String,
    #[serde(default)]
    pub host_device_name: String,
    #[serde(default)]
    pub host_platform: String,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub created_at: i64,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub expires_at: i64,
    #[serde(default)]
    pub claimed_by_device_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_num_as_i64")]
    pub claimed_at: Option<i64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub session_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pair_salt: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host_sign_public_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host_enc_public_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub code_verifier: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host_signature: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub claimer_sign_public_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub claimer_enc_public_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub claimer_code_proof: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimer_delegation: Option<DeviceTrustDelegation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskPairingCreateResult {
    pub code: String,
    pub group_id: String,
    pub expires_at_ms: i64,
    pub state_version: u64,
    pub devices: Vec<SyncedDeviceInfo>,
    pub state: SyncStateV2,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_drive_provider: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskPairingPollResult {
    pub status: String, // "waiting" | "claimed" | "expired"
    pub claimed: bool,
    pub expired: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimed_by_device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimed_at: Option<i64>,
    pub group_id: String,
    pub state_version: u64,
    pub devices: Vec<SyncedDeviceInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<SyncStateV2>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_drive_provider: Option<String>,
    #[serde(default)]
    pub credentials_updated: bool,
    #[serde(default)]
    pub ai_config_updated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskPairingClaimResult {
    pub status: String, // "paired" | "conflict"
    pub group_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_vod_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_vod_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_live_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_live_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_state: Option<SyncStateV2>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged_state: Option<SyncStateV2>,
    pub state_version: u64,
    pub devices: Vec<SyncedDeviceInfo>,
    pub overwrote_local: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_drive_provider: Option<String>,
    #[serde(default)]
    pub credentials_updated: bool,
    #[serde(default)]
    pub ai_config_updated: bool,
}

const PAIR_RELAY_ORIGINS: &[&str] = &[
    "https://auvtv.bbroot.com",
    "https://auvbox.bbroot.com",
    "https://auvtv.ccwu.cc",
];
const ACTIVE_RELAY_HOST_SESSION_KEY: &str = "auv.pair_relay_host_session.v1";
const LAST_COMPLETED_RELAY_POLL_KEY: &str = "auv.pair_relay_last_completed.v1";
const PENDING_RELAY_CONFLICT_SESSION_KEY: &str = "auv.pair_relay_pending_conflict.v1";
const PENDING_VAULT_BOOTSTRAP_KEY: &str = "auv.pending_vault_bootstrap.v1";
const COMPLETED_RELAY_POLL_GRACE_MS: i64 = 90_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompletedRelayPollSnapshot {
    pub code: String,
    pub session_id: String,
    pub completed_at: i64,
    pub result: NetdiskPairingPollResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingVaultPeerBootstrap {
    pub group_id: String,
    #[serde(default)]
    pub devices: Vec<VaultDevicePublicEntry>,
    #[serde(default)]
    pub delegations: Vec<DeviceTrustDelegation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairBootstrapBundleV1 {
    #[serde(default = "default_schema_version_v1")]
    pub schema_version: u32,
    pub sender_device: SyncedDeviceInfo,
    pub sync_state: SyncStateV2,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_subscriptions: Option<SyncedSubscriptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sync_drive_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_credentials: Option<CloudCredentials>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_provider_config: Option<AiProviderConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegation: Option<DeviceTrustDelegation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayClaimPayload {
    pub claimer_device: SyncedDeviceInfo,
    pub claimer_sign_public_key: String,
    pub claimer_enc_public_key: String,
    pub claimer_code_proof: String,
    pub claimer_delegation: DeviceTrustDelegation,
    pub claimer_encrypted_bundle: EncryptedPairBootstrapEnvelope,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub claimed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayFulfillPayload {
    pub host_device: SyncedDeviceInfo,
    pub host_sign_public_key: String,
    pub host_enc_public_key: String,
    pub host_delegation: DeviceTrustDelegation,
    pub host_encrypted_bundle: EncryptedPairBootstrapEnvelope,
    #[serde(default, deserialize_with = "deserialize_num_as_i64")]
    pub fulfilled_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveRelayHostSession {
    pub code: String,
    pub lookup_id: String,
    pub session_id: String,
    pub pair_salt: String,
    pub group_id: String,
    pub proof_key_hex: String,
    pub host_device: SyncedDeviceInfo,
    pub host_state: SyncStateV2,
    pub sync_drive_provider: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
    #[serde(default)]
    pub relay_registered: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingRelayConflictSession {
    pub code: String,
    pub lookup_id: String,
    pub session_id: String,
    pub group_id: String,
    pub offer: PairingCodeRecord,
    pub host_bundle: PairBootstrapBundleV1,
    pub claimer_delegation: DeviceTrustDelegation,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskSyncResult {
    pub removed: bool,
    pub pushed: bool,
    pub remote_found: bool,
    pub group_id: String,
    pub version: u64,
    pub updated_at: i64,
    pub devices: Vec<SyncedDeviceInfo>,
    pub merged_state: SyncStateV2,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskRemoveDeviceResult {
    pub removed: bool,
    pub group_id: String,
    pub version: u64,
    pub devices: Vec<SyncedDeviceInfo>,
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

pub fn generate_group_id() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Validates a 6-digit pairing code:
/// - Allows leading `0` (e.g. `087309`)
/// - Excludes all-same digits (`000000`, `111111`, ..., `999999`)
/// - Excludes `123456` and `654321`
pub fn is_acceptable_pairing_code(code: &str) -> bool {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    if code == "123456" || code == "654321" {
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
        let n = rng.next_u32() % 1_000_000u32;
        let s = format!("{:06}", n);
        if is_acceptable_pairing_code(&s) {
            return s;
        }
    }
}

/// Extracts and validates a 6-digit pairing code from user input
/// (supports leading zeros like `"087 309"`, full-width digits, or `code=087309`).
pub fn sanitize_pairing_code(raw: &str) -> AuvResult<String> {
    let normalized: String = raw
        .chars()
        .map(|c| {
            if ('\u{FF10}'..='\u{FF19}').contains(&c) {
                char::from_u32(c as u32 - 0xFF10 + '0' as u32).unwrap_or(c)
            } else {
                c
            }
        })
        .collect();
    let trimmed = normalized.trim();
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
        return Err(AuvError::Parse("请输入有效的 6 位数字匹配码".to_string()));
    }
    Ok(digits)
}

/// Anchors a pairing code expiry timestamp to the local monotonic/wall clock (5-minute TTL)
/// so devices whose clock is skewed hours fast or slow never display negative or inflated countdowns.
pub fn resolve_pairing_expires_at_ms(remote_expires_at_ms: Option<i64>, local_now_ms: i64) -> i64 {
    let ttl_ms = PAIR_TTL_SEC as i64 * 1000;
    let local_expected = local_now_ms.saturating_add(ttl_ms);
    let candidate = match remote_expires_at_ms {
        Some(rem) if rem.saturating_sub(local_expected).abs() <= PAIR_CLOCK_SKEW_TOLERANCE_MS => {
            rem
        }
        _ => local_expected,
    };
    candidate.clamp(local_now_ms.saturating_add(1_000), local_expected)
}

/// Evaluates whether a pairing code record has expired, accounting for `PAIR_CLOCK_SKEW_TOLERANCE_MS`
/// and clamping malformed remote `expires_at` values to at most `created_at + PAIR_TTL_SEC * 1000`.
pub fn is_pairing_record_expired(rec: &PairingCodeRecord, now_ms: i64) -> bool {
    let ttl_ms = PAIR_TTL_SEC as i64 * 1000;
    let effective_expires = if rec.created_at > 0 && rec.expires_at > 0 {
        rec.expires_at.min(rec.created_at.saturating_add(ttl_ms))
    } else if rec.expires_at > 0 {
        rec.expires_at
    } else if rec.created_at > 0 {
        rec.created_at.saturating_add(ttl_ms)
    } else {
        return true;
    };
    now_ms > effective_expires.saturating_add(PAIR_CLOCK_SKEW_TOLERANCE_MS)
}

/// Normalizes a subscription source URL for equality checks (`trim()` + strip trailing `'/'`).
pub fn normalize_sync_source_url(raw: &str) -> &str {
    raw.trim().trim_end_matches('/')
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

fn normalize_device_platform(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "web" | "browser" => "web".to_string(),
        "desktop" | "macos" | "windows" | "linux" | "pc" => "desktop".to_string(),
        "tv" | "android-tv" | "android_tv" | "androidtv" => "tv".to_string(),
        "mobile" | "android" | "ios" | "phone" => "mobile".to_string(),
        other if !other.is_empty() => other.to_string(),
        _ => "mobile".to_string(),
    }
}

fn sanitize_device_info(device: &SyncedDeviceInfo, now_ms: i64) -> Option<SyncedDeviceInfo> {
    let id = device.device_id.trim();
    if id.is_empty() {
        return None;
    }
    let name = if device.name.trim().is_empty() {
        "未命名设备".to_string()
    } else {
        device.name.trim().to_string()
    };
    let platform = normalize_device_platform(&device.platform);
    let paired_at = if device.paired_at > 0 {
        device.paired_at
    } else {
        now_ms
    };
    let last_seen_at = if device.last_seen_at > 0 {
        device.last_seen_at
    } else {
        now_ms
    };
    Some(SyncedDeviceInfo {
        device_id: id.to_string(),
        name,
        platform,
        paired_at,
        last_seen_at,
    })
}

pub fn upsert_device(
    devices: &mut Vec<SyncedDeviceInfo>,
    device: &SyncedDeviceInfo,
    now_ms: i64,
) {
    let Some(clean) = sanitize_device_info(device, now_ms) else {
        return;
    };
    if let Some(existing) = devices
        .iter_mut()
        .find(|d| d.device_id.trim() == clean.device_id)
    {
        existing.device_id = clean.device_id;
        existing.name = clean.name;
        existing.platform = clean.platform;
        if existing.paired_at <= 0 {
            existing.paired_at = clean.paired_at;
        }
        existing.last_seen_at = now_ms.max(clean.last_seen_at).max(existing.last_seen_at);
    } else {
        devices.push(SyncedDeviceInfo {
            device_id: clean.device_id,
            name: clean.name,
            platform: clean.platform,
            paired_at: clean.paired_at,
            last_seen_at: now_ms.max(clean.last_seen_at),
        });
    }
    devices.sort_by(|a, b| {
        a.paired_at
            .cmp(&b.paired_at)
            .then_with(|| a.device_id.cmp(&b.device_id))
    });
    if devices.len() > MAX_SYNC_DEVICES {
        devices.truncate(MAX_SYNC_DEVICES);
    }
}

fn merge_device_lists(
    primary: &[SyncedDeviceInfo],
    secondary: &[SyncedDeviceInfo],
    now_ms: i64,
) -> Vec<SyncedDeviceInfo> {
    let mut map: HashMap<String, SyncedDeviceInfo> = HashMap::new();
    for raw in primary.iter().chain(secondary.iter()) {
        let Some(clean) = sanitize_device_info(raw, now_ms) else {
            continue;
        };
        match map.get_mut(&clean.device_id) {
            Some(existing) => {
                if clean.last_seen_at >= existing.last_seen_at {
                    existing.name = clean.name;
                    existing.platform = clean.platform;
                    existing.last_seen_at = clean.last_seen_at;
                }
                if clean.paired_at > 0
                    && (existing.paired_at <= 0 || clean.paired_at < existing.paired_at)
                {
                    existing.paired_at = clean.paired_at;
                }
            }
            None => {
                map.insert(clean.device_id.clone(), clean);
            }
        }
    }
    let mut out: Vec<SyncedDeviceInfo> = map.into_values().collect();
    out.sort_by(|a, b| {
        a.paired_at
            .cmp(&b.paired_at)
            .then_with(|| a.device_id.cmp(&b.device_id))
    });
    out.truncate(MAX_SYNC_DEVICES);
    out
}

/// Conflict-free LWW + tombstone merge across local & remote `SyncStateV2` (also compatible with v1 inputs).
/// Always outputs `schemaVersion: 2`.
pub fn merge_sync_states(
    local: &SyncStateV2,
    remote: &SyncStateV2,
    sync_sources: bool,
) -> SyncStateV2 {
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
        if normalized_item.episode_url.len() > 2048 {
            normalized_item.episode_url.clear();
        }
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
                    // Preserve playable episode_url from the losing entry if an older client lacked it
                    if normalized_item.episode_url.is_empty()
                        && !existing.episode_url.is_empty()
                        && normalized_item.site_key == existing.site_key
                        && normalized_item.vod_id == existing.vod_id
                        && normalized_item.episode_index == existing.episode_index
                    {
                        normalized_item.episode_url = existing.episode_url.clone();
                        if normalized_item.line_site_key.is_empty() {
                            normalized_item.line_site_key = existing.line_site_key.clone();
                        }
                    }
                    history_map.insert(key, normalized_item);
                } else if existing.episode_url.is_empty()
                    && !normalized_item.episode_url.is_empty()
                    && normalized_item.site_key == existing.site_key
                    && normalized_item.vod_id == existing.vod_id
                    && normalized_item.episode_index == existing.episode_index
                {
                    let mut patched = existing.clone();
                    patched.episode_url = normalized_item.episode_url;
                    if patched.line_site_key.is_empty() {
                        patched.line_site_key = normalized_item.line_site_key;
                    }
                    history_map.insert(key, patched);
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

    let mut health_entries: HashMap<String, SiteHealthEntry> = HashMap::new();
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
        let mut pairs: Vec<(String, SiteHealthEntry)> = health_entries.into_iter().collect();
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

    let group_id = if !remote.group_id.trim().is_empty() {
        remote.group_id.trim().to_string()
    } else {
        local.group_id.trim().to_string()
    };

    let now_fallback = local.updated_at.max(remote.updated_at).max(max_item_ts);
    let devices = merge_device_lists(&remote.devices, &local.devices, now_fallback);

    SyncStateV2 {
        schema_version: 2,
        group_id,
        version: local.version.max(remote.version),
        updated_at: now_fallback,
        subscriptions,
        devices,
        history,
        follows,
        site_health: health_entries,
    }
}

fn ensure_sync_provider(provider: CloudProvider) -> AuvResult<()> {
    if !is_supported_sync_provider(provider) {
        return Err(AuvError::Other(
            "不支持使用该平台作为同步网盘，请选择夸克 / UC / 阿里云盘 / 百度网盘 / 123云盘"
                .to_string(),
        ));
    }
    Ok(())
}

fn ensure_valid_self_device(device: &SyncedDeviceInfo, now_ms: i64) -> AuvResult<SyncedDeviceInfo> {
    sanitize_device_info(device, now_ms)
        .ok_or_else(|| AuvError::Parse("缺少本机 deviceId".to_string()))
}

async fn read_remote_state(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
) -> AuvResult<Option<SyncStateV2>> {
    let Some(raw) = read_sync_file(rt, provider, SYNC_STATE_FILE_NAME).await? else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed: SyncStateV2 = serde_json::from_str(trimmed)
        .map_err(|e| AuvError::Parse(format!("网盘同步状态文件解析失败: {}", e)))?;
    Ok(Some(parsed))
}

async fn write_remote_state(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    state: &SyncStateV2,
) -> AuvResult<()> {
    let mut normalized = state.clone();
    normalized.schema_version = 2;
    if normalized.history.len() > MAX_SYNC_HISTORY_ITEMS {
        normalized.history.truncate(MAX_SYNC_HISTORY_ITEMS);
    }
    if normalized.follows.len() > MAX_SYNC_FOLLOW_ITEMS {
        normalized.follows.truncate(MAX_SYNC_FOLLOW_ITEMS);
    }
    let json_text =
        serde_json::to_string(&normalized).map_err(|e| AuvError::Parse(e.to_string()))?;
    write_sync_file(rt, provider, SYNC_STATE_FILE_NAME, &json_text).await
}

async fn read_remote_pair_record(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
) -> AuvResult<Option<PairingCodeRecord>> {
    let Some(raw) = read_sync_file(rt, provider, SYNC_PAIR_FILE_NAME).await? else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed: PairingCodeRecord = serde_json::from_str(trimmed)
        .map_err(|e| AuvError::Parse(format!("网盘配对文件解析失败: {}", e)))?;
    Ok(Some(parsed))
}

async fn write_remote_pair_record(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    record: &PairingCodeRecord,
) -> AuvResult<()> {
    let json_text = serde_json::to_string(record).map_err(|e| AuvError::Parse(e.to_string()))?;
    write_sync_file(rt, provider, SYNC_PAIR_FILE_NAME, &json_text).await
}

async fn read_remote_ai_vault(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
) -> AuvResult<Option<AiKeyVaultV1>> {
    let Some(raw) = read_sync_file(rt, provider, SYNC_AI_VAULT_FILE_NAME).await? else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed: AiKeyVaultV1 = match serde_json::from_str::<AiKeyVaultV1>(trimmed) {
        Ok(v) if !v.group_id.trim().is_empty() => v,
        _ => return Ok(None),
    };
    Ok(Some(parsed))
}

async fn write_remote_ai_vault(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    vault: &AiKeyVaultV1,
) -> AuvResult<()> {
    let json_text = serde_json::to_string(vault).map_err(|e| AuvError::Parse(e.to_string()))?;
    write_sync_file(rt, provider, SYNC_AI_VAULT_FILE_NAME, &json_text).await
}

fn pair_record_matches_code(rec: &PairingCodeRecord, clean_code: &str) -> bool {
    if !rec.code_verifier.trim().is_empty() {
        if rec.pair_salt.trim().is_empty()
            || rec.host_sign_public_key.trim().is_empty()
            || rec.host_enc_public_key.trim().is_empty()
        {
            return false;
        }
        let derived = derive_pair_code_verifier_hex(
            clean_code,
            &rec.pair_salt,
            &rec.group_id,
            &rec.host_device_id,
            &rec.host_sign_public_key,
            &rec.host_enc_public_key,
        );
        constant_time_eq_hex(&derived, &rec.code_verifier)
    } else {
        rec.code.trim() == clean_code
    }
}

fn verify_pair_offer_or_err(rec: &PairingCodeRecord, clean_code: &str) -> AuvResult<()> {
    if !rec.code_verifier.trim().is_empty() {
        if rec.session_id.trim().is_empty()
            || rec.pair_salt.trim().is_empty()
            || !is_valid_p256_uncompressed_pubkey(&rec.host_sign_public_key)
            || !is_valid_p256_uncompressed_pubkey(&rec.host_enc_public_key)
            || rec.host_signature.trim().is_empty()
        {
            return Err(AuvError::Other(
                "匹配码安全凭证不完整，请在原设备重新获取".to_string(),
            ));
        }
        let offer_msg = build_pair_offer_sign_message(
            &rec.session_id,
            &rec.pair_salt,
            &rec.group_id,
            &rec.host_device_id,
            &rec.host_sign_public_key,
            &rec.host_enc_public_key,
            &rec.code_verifier,
            rec.expires_at,
        );
        if !verify_signature_p256(&rec.host_sign_public_key, &offer_msg, &rec.host_signature) {
            return Err(AuvError::Other(
                "匹配码数字签名校验失败，请在原设备重新获取".to_string(),
            ));
        }
        let derived = derive_pair_code_verifier_hex(
            clean_code,
            &rec.pair_salt,
            &rec.group_id,
            &rec.host_device_id,
            &rec.host_sign_public_key,
            &rec.host_enc_public_key,
        );
        if !constant_time_eq_hex(&derived, &rec.code_verifier) {
            return Err(AuvError::Other(
                "匹配码不正确，请核对两台设备是否选择了同一网盘及最新 6 位数字".to_string(),
            ));
        }
        Ok(())
    } else if rec.code.trim() == clean_code {
        Ok(())
    } else {
        Err(AuvError::Other(
            "匹配码不正确，请核对两台设备是否选择了同一网盘及最新 6 位数字".to_string(),
        ))
    }
}

async fn try_finalize_pending_host_pair_claim(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    group_id: &str,
    host_device: &SyncedDeviceInfo,
    preloaded_pair: Option<&PairingCodeRecord>,
    known_devices: &[SyncedDeviceInfo],
    now_ms: i64,
) -> Option<(Vec<VaultDevicePublicEntry>, Vec<DeviceTrustDelegation>)> {
    let active_secret =
        load_active_host_pair_secret(rt.store.as_ref(), Some(&host_device.device_id))?;
    if active_secret.group_id != group_id {
        return None;
    }

    let owned_pair;
    let pair_rec = match preloaded_pair {
        Some(p) => p,
        None => {
            owned_pair = read_remote_pair_record(rt, provider).await.ok().flatten()?;
            &owned_pair
        }
    };

    let claimer_id = pair_rec
        .claimed_by_device_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    if pair_rec.session_id != active_secret.session_id || claimer_id == host_device.device_id {
        return None;
    }

    // Strictly single-use: consume and delete the host secret immediately
    clear_active_host_pair_secret(rt.store.as_ref(), Some(&host_device.device_id));

    if !is_valid_p256_uncompressed_pubkey(&pair_rec.claimer_sign_public_key)
        || !is_valid_p256_uncompressed_pubkey(&pair_rec.claimer_enc_public_key)
        || pair_rec.claimer_code_proof.trim().is_empty()
    {
        return None;
    }
    let claimer_del = pair_rec.claimer_delegation.as_ref()?;

    let expected_proof = compute_pair_claim_proof_hex(
        &active_secret.proof_key_hex,
        &active_secret.session_id,
        &active_secret.group_id,
        &host_device.device_id,
        &active_secret.host_sign_public_key,
        claimer_id,
        &pair_rec.claimer_sign_public_key,
        &pair_rec.claimer_enc_public_key,
    )
    .ok()?;

    if !constant_time_eq_hex(&expected_proof, &pair_rec.claimer_code_proof) {
        return None;
    }

    if claimer_del.group_id != group_id
        || claimer_del.issuer_device_id != claimer_id
        || claimer_del.issuer_sign_public_key != pair_rec.claimer_sign_public_key
        || claimer_del.subject_device_id != host_device.device_id
        || claimer_del.subject_sign_public_key != active_secret.host_sign_public_key
        || !verify_trust_delegation(claimer_del)
    {
        return None;
    }

    let host_identity =
        get_or_create_local_identity(rt.store.as_ref(), &host_device.device_id, now_ms);
    let host_del = create_trust_delegation(
        group_id,
        &host_identity,
        claimer_id,
        &pair_rec.claimer_sign_public_key,
        &pair_rec.claimer_enc_public_key,
        now_ms,
    )
    .ok()?;

    let matched_peer = known_devices.iter().find(|d| d.device_id == claimer_id);
    let extra_devices = vec![
        VaultDevicePublicEntry {
            device_id: host_device.device_id.clone(),
            device_name: host_device.name.clone(),
            platform: host_device.platform.clone(),
            sign_public_key: host_identity.sign_public_key,
            enc_public_key: host_identity.enc_public_key,
            added_at: now_ms,
        },
        VaultDevicePublicEntry {
            device_id: claimer_id.to_string(),
            device_name: matched_peer
                .map(|d| d.name.clone())
                .unwrap_or_else(|| "已关联设备".to_string()),
            platform: matched_peer
                .map(|d| d.platform.clone())
                .unwrap_or_else(|| "mobile".to_string()),
            sign_public_key: pair_rec.claimer_sign_public_key.clone(),
            enc_public_key: pair_rec.claimer_enc_public_key.clone(),
            added_at: pair_rec.claimed_at.unwrap_or(now_ms),
        },
    ];
    let extra_delegations = vec![host_del, claimer_del.clone()];
    Some((extra_devices, extra_delegations))
}

pub async fn sync_ai_key_vault_internal(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    group_id: &str,
    self_device: &SyncedDeviceInfo,
    extra_devices: &[VaultDevicePublicEntry],
    extra_delegations: &[DeviceTrustDelegation],
    force_push_local_config: bool,
) -> AuvResult<Option<AiKeyVaultV1>> {
    let clean_gid = group_id.trim();
    if clean_gid.is_empty() {
        return Ok(None);
    }
    let now = now_unix_ms();
    let self_identity =
        get_or_create_local_identity(rt.store.as_ref(), &self_device.device_id, now);
    let mut local_config = load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity);

    let remote_raw = read_remote_ai_vault(rt, provider).await?;
    let remote_vault = remote_raw.filter(|v| v.group_id.trim() == clean_gid);

    // Automatically fold in any pending peer keys/delegations recorded during fast relay pairing
    let pending_bootstrap = load_store_json::<PendingVaultPeerBootstrap>(
        rt.store.as_ref(),
        PENDING_VAULT_BOOTSTRAP_KEY,
    )
    .filter(|p| p.group_id.trim() == clean_gid);

    let mut combined_extra_devices = extra_devices.to_vec();
    let mut combined_extra_delegations = extra_delegations.to_vec();
    if let Some(ref pending) = pending_bootstrap {
        combined_extra_devices.extend(pending.devices.iter().cloned());
        combined_extra_delegations.extend(pending.delegations.iter().cloned());
    }

    let has_extra_trust =
        !combined_extra_devices.is_empty() || !combined_extra_delegations.is_empty();

    if remote_vault.is_none() && local_config.is_none() && !has_extra_trust {
        return Ok(None);
    }

    let self_entry = VaultDevicePublicEntry {
        device_id: self_device.device_id.clone(),
        device_name: self_device.name.clone(),
        platform: self_device.platform.clone(),
        sign_public_key: self_identity.sign_public_key.clone(),
        enc_public_key: self_identity.enc_public_key.clone(),
        added_at: now,
    };

    let base_vault = remote_vault
        .clone()
        .unwrap_or_else(|| AiKeyVaultV1::empty(clean_gid, now));
    let mut incoming_devices = Vec::with_capacity(1 + combined_extra_devices.len());
    incoming_devices.push(self_entry);
    incoming_devices.extend(combined_extra_devices);

    let merged_devices = merge_vault_devices(&base_vault.devices, &incoming_devices);
    let merged_delegations =
        merge_vault_delegations(&base_vault.delegations, &combined_extra_delegations);
    let merged_revocations =
        prune_superseded_revocations(&base_vault.revocations, &combined_extra_delegations);

    let trusted_peers = resolve_trusted_peers_from_self(
        clean_gid,
        &self_identity,
        &merged_delegations,
        &merged_revocations,
    );
    let trusted_sign_keys: HashSet<String> = trusted_peers
        .values()
        .map(|p| p.sign_public_key.clone())
        .collect();

    let mut valid_clear_at: i64 = 0;
    let mut valid_clear_notice = None;
    if let Some(ref notice) = base_vault.clear_notice {
        if verify_signed_ai_clear_notice(notice, clean_gid, &trusted_sign_keys) {
            valid_clear_at = notice.cleared_at;
            valid_clear_notice = Some(notice.clone());
        }
    }

    let remote_decrypted = base_vault
        .envelopes
        .get(&self_device.device_id)
        .and_then(|env| open_ai_config_envelope(clean_gid, &self_identity, env, &trusted_sign_keys));

    let mut effective_config = local_config.clone();
    if let Some(ref rem_cfg) = remote_decrypted {
        if rem_cfg.updated_at > valid_clear_at {
            let is_newer = effective_config
                .as_ref()
                .map(|loc| rem_cfg.updated_at > loc.updated_at)
                .unwrap_or(true);
            if is_newer {
                let _ = save_local_encrypted_ai_config(rt.store.as_ref(), &self_identity, rem_cfg);
                local_config = Some(rem_cfg.clone());
                effective_config = Some(rem_cfg.clone());
            }
        }
    }

    if valid_clear_at > 0
        && effective_config
            .as_ref()
            .map(|cfg| valid_clear_at >= cfg.updated_at)
            .unwrap_or(true)
    {
        if local_config.is_some() {
            clear_local_encrypted_ai_config(rt.store.as_ref(), Some(&self_identity.device_id));
        }
        effective_config = None;
    }

    let mut should_write =
        has_extra_trust || (remote_vault.is_none() && effective_config.is_some());
    let mut next_envelopes: HashMap<String, EncryptedAiKeyEnvelope> = base_vault.envelopes.clone();
    let mut next_config_updated_at = base_vault.config_updated_at;
    let mut next_config_author_id = base_vault.config_author_device_id.clone();

    if let Some(ref active_cfg) = effective_config {
        if active_cfg.updated_at > valid_clear_at {
            let is_newer_cfg =
                force_push_local_config || active_cfg.updated_at > base_vault.config_updated_at;
            if is_newer_cfg {
                next_envelopes.clear();
                for peer in trusted_peers.values() {
                    let env = seal_ai_config_envelope(
                        clean_gid,
                        &self_identity,
                        &peer.device_id,
                        &peer.enc_public_key,
                        active_cfg,
                        active_cfg.updated_at,
                    )?;
                    next_envelopes.insert(peer.device_id.clone(), env);
                }
                next_config_updated_at = active_cfg.updated_at;
                next_config_author_id = self_identity.device_id.clone();
                valid_clear_notice = None;
                should_write = true;
            } else {
                for peer in trusted_peers.values() {
                    let needs_heal = match next_envelopes.get(&peer.device_id) {
                        Some(env) => {
                            env.recipient_enc_public_key != peer.enc_public_key
                                || env.updated_at < active_cfg.updated_at
                        }
                        None => true,
                    };
                    if needs_heal {
                        let env = seal_ai_config_envelope(
                            clean_gid,
                            &self_identity,
                            &peer.device_id,
                            &peer.enc_public_key,
                            active_cfg,
                            active_cfg.updated_at,
                        )?;
                        next_envelopes.insert(peer.device_id.clone(), env);
                        if active_cfg.updated_at > next_config_updated_at {
                            next_config_updated_at = active_cfg.updated_at;
                            next_config_author_id = self_identity.device_id.clone();
                        }
                        should_write = true;
                    }
                }
            }
        }
    }

    let next_vault = AiKeyVaultV1 {
        schema_version: 1,
        group_id: clean_gid.to_string(),
        version: if should_write {
            base_vault.version.saturating_add(1)
        } else {
            base_vault.version
        },
        updated_at: if should_write {
            now
        } else {
            base_vault.updated_at
        },
        config_updated_at: next_config_updated_at,
        config_author_device_id: next_config_author_id,
        clear_notice: valid_clear_notice,
        devices: merged_devices,
        delegations: merged_delegations,
        revocations: merged_revocations,
        envelopes: next_envelopes,
    };

    if should_write {
        write_remote_ai_vault(rt, provider, &next_vault).await?;
    }
    if pending_bootstrap.is_some() {
        clear_store_key(rt.store.as_ref(), PENDING_VAULT_BOOTSTRAP_KEY);
    }

    Ok(Some(next_vault))
}

fn save_store_json<T: Serialize>(store: &dyn SecretStore, key: &str, val: &T) {
    if let Ok(raw) = serde_json::to_string(val) {
        store.set_string(key.to_string(), raw);
    }
}

fn load_store_json<T: for<'de> Deserialize<'de>>(store: &dyn SecretStore, key: &str) -> Option<T> {
    let raw = store.get_string(key.to_string())?;
    if raw.trim().is_empty() {
        return None;
    }
    serde_json::from_str(&raw).ok()
}

fn clear_store_key(store: &dyn SecretStore, key: &str) {
    store.remove(key.to_string());
}

fn ensure_explicit_provider_logged_in(
    requested: Option<CloudProvider>,
    creds: &CloudCredentials,
) -> AuvResult<()> {
    if let Some(p) = requested {
        ensure_sync_provider(p)?;
        if !creds.is_sync_provider_logged_in(p) {
            return Err(AuvError::AuthRequired {
                provider: p,
                message: format!("请先登录{}", p.display_name()),
            });
        }
    }
    Ok(())
}

fn resolve_effective_sync_provider(
    requested: Option<CloudProvider>,
    creds: &CloudCredentials,
) -> Option<CloudProvider> {
    if let Some(p) = requested {
        if is_supported_sync_provider(p) && creds.is_sync_provider_logged_in(p) {
            return Some(p);
        }
    }
    creds.first_logged_in_sync_provider()
}

fn save_pending_vault_bootstrap(
    store: &dyn SecretStore,
    group_id: &str,
    devices: Vec<VaultDevicePublicEntry>,
    delegations: Vec<DeviceTrustDelegation>,
) {
    let clean_gid = group_id.trim();
    if clean_gid.is_empty() || (devices.is_empty() && delegations.is_empty()) {
        return;
    }
    let existing = load_store_json::<PendingVaultPeerBootstrap>(store, PENDING_VAULT_BOOTSTRAP_KEY)
        .filter(|p| p.group_id.trim() == clean_gid);
    let merged_devices = match existing {
        Some(ref prev) => merge_vault_devices(&prev.devices, &devices),
        None => devices,
    };
    let merged_delegations = match existing {
        Some(ref prev) => merge_vault_delegations(&prev.delegations, &delegations),
        None => delegations,
    };
    save_store_json(
        store,
        PENDING_VAULT_BOOTSTRAP_KEY,
        &PendingVaultPeerBootstrap {
            group_id: clean_gid.to_string(),
            devices: merged_devices,
            delegations: merged_delegations,
        },
    );
}

async fn post_pair_relay_json(
    transport: &dyn HttpTransport,
    sub_route: &str,
    payload: &Value,
) -> Option<(u16, Value)> {
    let body_bytes = serde_json::to_vec(payload).ok()?;
    let futures: Vec<_> = PAIR_RELAY_ORIGINS
        .iter()
        .map(|origin| {
            let url = format!("{}/api/pair/{}", origin, sub_route);
            let body = body_bytes.clone();
            Box::pin(async move {
                let mut extra_headers = HashMap::new();
                extra_headers.insert("Accept".to_string(), "application/json".to_string());
                let req = HttpRequest {
                    method: "POST".to_string(),
                    url,
                    content_type: Some("application/json".to_string()),
                    extra_headers,
                    body: Some(body),
                    timeout_ms: Some(7_000),
                    ..Default::default()
                };
                let resp = transport.send(req).await.map_err(|_| ())?;
                if resp.status >= 500 || resp.body.is_empty() {
                    return Err(());
                }
                let parsed = serde_json::from_slice::<Value>(&resp.body).map_err(|_| ())?;
                if parsed.get("ok").is_some() {
                    Ok((resp.status, parsed))
                } else {
                    Err(())
                }
            })
        })
        .collect();

    futures_util::future::select_ok(futures)
        .await
        .ok()
        .map(|(winner, _)| winner)
}

/// Zero-login + Netdisk-capable 6-digit pairing offer generator.
/// Relay-first: registers on the zero-plaintext E2EE relay (~0.8-1.4s) without blocking on slow
/// Netdisk OSS reads/writes; falls back to personal Netdisk only if the relay is unreachable.
pub async fn create_device_pairing_code(
    rt: &NetdiskRuntime,
    provider: Option<CloudProvider>,
    self_device: &SyncedDeviceInfo,
    local_state: &SyncStateV2,
) -> AuvResult<NetdiskPairingCreateResult> {
    let local_creds = load_credentials(rt.store.as_ref());
    ensure_explicit_provider_logged_in(provider, &local_creds)?;
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;
    let effective_provider = resolve_effective_sync_provider(provider, &local_creds);

    let local_gid = local_state.group_id.trim();
    let group_id = if !local_gid.is_empty() {
        local_gid.to_string()
    } else {
        generate_group_id()
    };

    let mut next_state = local_state.clone();
    next_state.schema_version = 2;
    next_state.group_id = group_id.clone();
    next_state.devices = if local_gid == group_id {
        local_state.devices.clone()
    } else {
        Vec::new()
    };
    upsert_device(&mut next_state.devices, &self_dev, now);
    next_state.version = local_state.version.saturating_add(1);
    next_state.updated_at = now.max(next_state.updated_at);

    let code = generate_pairing_code();
    let expires_at_ms = resolve_pairing_expires_at_ms(None, now);
    let self_identity =
        get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
    let session_id = generate_group_id();
    let pair_salt = generate_group_id();
    let lookup_id = derive_pair_relay_lookup_id_hex(&code);
    let code_verifier = derive_pair_code_verifier_hex(
        &code,
        &pair_salt,
        &group_id,
        &self_dev.device_id,
        &self_identity.sign_public_key,
        &self_identity.enc_public_key,
    );
    let proof_key_hex = derive_pair_proof_key_hex(&code, &pair_salt, &session_id);
    let offer_msg = build_pair_offer_sign_message(
        &session_id,
        &pair_salt,
        &group_id,
        &self_dev.device_id,
        &self_identity.sign_public_key,
        &self_identity.enc_public_key,
        &code_verifier,
        expires_at_ms,
    );
    let host_signature = sign_message_p256(&self_identity.sign_private_scalar, &offer_msg)?;

    save_active_host_pair_secret(
        rt.store.as_ref(),
        &ActiveHostPairSecret {
            session_id: session_id.clone(),
            pair_salt: pair_salt.clone(),
            group_id: group_id.clone(),
            host_device_id: self_dev.device_id.clone(),
            host_sign_public_key: self_identity.sign_public_key.clone(),
            host_enc_public_key: self_identity.enc_public_key.clone(),
            proof_key_hex: proof_key_hex.clone(),
            expires_at: expires_at_ms,
        },
    );

    let has_local_ai = load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity).is_some();

    let pair_rec = PairingCodeRecord {
        code: String::new(),
        group_id: group_id.clone(),
        host_device_id: self_dev.device_id.clone(),
        host_device_name: self_dev.name.clone(),
        host_platform: self_dev.platform.clone(),
        created_at: now,
        expires_at: expires_at_ms,
        claimed_by_device_id: None,
        claimed_at: None,
        session_id: session_id.clone(),
        pair_salt: pair_salt.clone(),
        host_sign_public_key: self_identity.sign_public_key,
        host_enc_public_key: self_identity.enc_public_key,
        code_verifier,
        host_signature,
        claimer_sign_public_key: String::new(),
        claimer_enc_public_key: String::new(),
        claimer_code_proof: String::new(),
        claimer_delegation: None,
    };

    let relay_offer_body = json!({
        "lookupId": lookup_id,
        "sessionId": session_id,
        "expiresAt": expires_at_ms,
        "offer": &pair_rec,
    });

    let synced_drive_provider = effective_provider.map(|p| p.as_str().to_string());

    // Fast path: register on zero-plaintext E2EE relay first (races all 3 origins in parallel; zero Netdisk OSS blocking!)
    let relay_res = post_pair_relay_json(rt.transport.as_ref(), "offer", &relay_offer_body).await;
    let relay_registered = matches!(relay_res, Some((200, _)));

    if !relay_registered {
        // Fallback path: if relay is unreachable (or isolated Netdisk test), fall back to personal Netdisk
        let Some(prov) = effective_provider else {
            return Err(AuvError::Network(
                "连接配对服务失败，请检查网络连接后重试".to_string(),
            ));
        };
        if !local_gid.is_empty() {
            if let Ok(Some(rem)) = read_remote_state(rt, prov).await {
                if rem.group_id.trim() == group_id {
                    let mut merged = merge_sync_states(local_state, &rem, true);
                    merged.devices = rem.devices.clone();
                    upsert_device(&mut merged.devices, &self_dev, now);
                    merged.schema_version = 2;
                    merged.group_id = group_id.clone();
                    merged.version = rem.version.max(local_state.version).saturating_add(1);
                    merged.updated_at = now.max(merged.updated_at);
                    next_state = merged;
                }
            }
        }
        tokio::try_join!(
            write_remote_state(rt, prov, &next_state),
            write_remote_pair_record(rt, prov, &pair_rec),
        )?;
        if has_local_ai {
            let _ = sync_ai_key_vault_internal(rt, prov, &group_id, &self_dev, &[], &[], false).await;
        }
    }

    clear_store_key(rt.store.as_ref(), LAST_COMPLETED_RELAY_POLL_KEY);
    save_store_json(
        rt.store.as_ref(),
        ACTIVE_RELAY_HOST_SESSION_KEY,
        &ActiveRelayHostSession {
            code: code.clone(),
            lookup_id,
            session_id,
            pair_salt,
            group_id: group_id.clone(),
            proof_key_hex,
            host_device: self_dev,
            host_state: next_state.clone(),
            sync_drive_provider: synced_drive_provider.clone(),
            created_at: now,
            expires_at: expires_at_ms,
            relay_registered,
        },
    );

    Ok(NetdiskPairingCreateResult {
        code,
        group_id,
        expires_at_ms,
        state_version: next_state.version,
        devices: next_state.devices.clone(),
        state: next_state,
        synced_drive_provider,
    })
}

/// Generates a 5-minute 6-digit pairing code backed by the specified personal netdisk (plus zero-plaintext relay).
pub async fn create_netdisk_pairing_code(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    self_device: &SyncedDeviceInfo,
    local_state: &SyncStateV2,
) -> AuvResult<NetdiskPairingCreateResult> {
    ensure_sync_provider(provider)?;
    create_device_pairing_code(rt, Some(provider), self_device, local_state).await
}

async fn try_poll_and_fulfill_relay_host_session(
    rt: &NetdiskRuntime,
    active: &ActiveRelayHostSession,
    now: i64,
) -> Option<NetdiskPairingPollResult> {
    if !active.relay_registered {
        return None;
    }
    let (_, resp) = post_pair_relay_json(
        rt.transport.as_ref(),
        "poll",
        &json!({
            "lookupId": active.lookup_id,
            "sessionId": active.session_id,
        }),
    )
    .await?;

    let status = resp.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "expired" {
        return Some(NetdiskPairingPollResult {
            status: "expired".to_string(),
            claimed: false,
            expired: true,
            claimed_by_device_id: None,
            claimed_at: None,
            group_id: active.group_id.clone(),
            state_version: active.host_state.version,
            devices: active.host_state.devices.clone(),
            state: Some(active.host_state.clone()),
            synced_drive_provider: active.sync_drive_provider.clone(),
            credentials_updated: false,
            ai_config_updated: false,
        });
    }
    if status != "claimed" {
        return Some(NetdiskPairingPollResult {
            status: "waiting".to_string(),
            claimed: false,
            expired: false,
            claimed_by_device_id: None,
            claimed_at: None,
            group_id: active.group_id.clone(),
            state_version: active.host_state.version,
            devices: active.host_state.devices.clone(),
            state: Some(active.host_state.clone()),
            synced_drive_provider: active.sync_drive_provider.clone(),
            credentials_updated: false,
            ai_config_updated: false,
        });
    }

    let claim_val = resp.get("claim")?.clone();
    let Ok(claim) = serde_json::from_value::<RelayClaimPayload>(claim_val) else {
        let _ = post_pair_relay_json(
            rt.transport.as_ref(),
            "reject-claim",
            &json!({ "lookupId": active.lookup_id, "sessionId": active.session_id }),
        )
        .await;
        return None;
    };

    let host_identity =
        get_or_create_local_identity(rt.store.as_ref(), &active.host_device.device_id, now);
    let Ok(expected_proof) = compute_pair_claim_proof_hex(
        &active.proof_key_hex,
        &active.session_id,
        &active.group_id,
        &active.host_device.device_id,
        &host_identity.sign_public_key,
        &claim.claimer_device.device_id,
        &claim.claimer_sign_public_key,
        &claim.claimer_enc_public_key,
    ) else {
        return None;
    };

    let del = &claim.claimer_delegation;
    let valid_claim = !claim.claimer_device.device_id.trim().is_empty()
        && claim.claimer_device.device_id != active.host_device.device_id
        && is_valid_p256_uncompressed_pubkey(&claim.claimer_sign_public_key)
        && is_valid_p256_uncompressed_pubkey(&claim.claimer_enc_public_key)
        && constant_time_eq_hex(&expected_proof, &claim.claimer_code_proof)
        && del.group_id == active.group_id
        && del.issuer_device_id == claim.claimer_device.device_id
        && del.issuer_sign_public_key == claim.claimer_sign_public_key
        && del.subject_device_id == active.host_device.device_id
        && del.subject_sign_public_key == host_identity.sign_public_key
        && del.subject_enc_public_key == host_identity.enc_public_key
        && verify_trust_delegation(del);

    if !valid_claim {
        let _ = post_pair_relay_json(
            rt.transport.as_ref(),
            "reject-claim",
            &json!({ "lookupId": active.lookup_id, "sessionId": active.session_id }),
        )
        .await;
        return None;
    }

    let plain_bytes = open_pair_bootstrap_envelope(
        &active.session_id,
        &active.proof_key_hex,
        &host_identity,
        &claim.claimer_encrypted_bundle,
        &claim.claimer_sign_public_key,
    )?;
    let claimer_bundle = serde_json::from_slice::<PairBootstrapBundleV1>(&plain_bytes).ok()?;

    // Symmetric merge across Host & Claimer!
    let host_creds = load_credentials(rt.store.as_ref());
    let (merged_creds, creds_changed) = match claimer_bundle.cloud_credentials {
        Some(ref rem_c) => host_creds.merged_with(rem_c, false),
        None => (host_creds.clone(), false),
    };
    if creds_changed {
        save_credentials(rt.store.as_ref(), &merged_creds);
    }

    let effective_provider = active
        .sync_drive_provider
        .as_deref()
        .and_then(CloudProvider::from_key)
        .filter(|p| is_supported_sync_provider(*p) && merged_creds.is_sync_provider_logged_in(*p))
        .or_else(|| {
            claimer_bundle
                .sync_drive_provider
                .as_deref()
                .and_then(CloudProvider::from_key)
                .filter(|p| {
                    is_supported_sync_provider(*p) && merged_creds.is_sync_provider_logged_in(*p)
                })
        })
        .or_else(|| merged_creds.first_logged_in_sync_provider());
    let effective_provider_key = effective_provider.map(|p| p.as_str().to_string());

    let host_ai = load_local_encrypted_ai_config(rt.store.as_ref(), &host_identity);
    let mut ai_updated = false;
    let effective_ai = match (&host_ai, &claimer_bundle.ai_provider_config) {
        (Some(h), Some(c)) => {
            if c.updated_at > h.updated_at {
                if let Some(clean_c) = sanitize_ai_provider_config(c, now) {
                    let _ = save_local_encrypted_ai_config(rt.store.as_ref(), &host_identity, &clean_c);
                    ai_updated = true;
                    Some(clean_c)
                } else {
                    Some(h.clone())
                }
            } else {
                Some(h.clone())
            }
        }
        (None, Some(c)) => {
            if let Some(clean_c) = sanitize_ai_provider_config(c, now) {
                let _ = save_local_encrypted_ai_config(rt.store.as_ref(), &host_identity, &clean_c);
                ai_updated = true;
                Some(clean_c)
            } else {
                None
            }
        }
        (Some(h), None) => Some(h.clone()),
        (None, None) => None,
    };

    let resolution = classify_pairing_source_conflict(
        active.host_state.subscriptions.as_ref(),
        claimer_bundle.sync_state.subscriptions.as_ref(),
    );

    let mut merged_state = if resolution == PairingSourceResolution::ConflictPromptOverwrite {
        // Keep Host's own conflicting sources authoritative on Host; Claimer prompts before overwriting itself
        let mut s = active.host_state.clone();
        s.schema_version = 2;
        s.group_id = active.group_id.clone();
        s.version = active
            .host_state
            .version
            .max(claimer_bundle.sync_state.version)
            .saturating_add(1);
        s.updated_at = now;
        s
    } else {
        let mut m = merge_sync_states(&active.host_state, &claimer_bundle.sync_state, true);
        m.schema_version = 2;
        m.group_id = active.group_id.clone();
        m.devices = merge_device_lists(
            &active.host_state.devices,
            &claimer_bundle.sync_state.devices,
            now,
        );
        m.version = active
            .host_state
            .version
            .max(claimer_bundle.sync_state.version)
            .saturating_add(1);
        m.updated_at = now;
        m
    };
    upsert_device(&mut merged_state.devices, &active.host_device, now);
    upsert_device(&mut merged_state.devices, &claim.claimer_device, now);

    let host_delegation = create_trust_delegation(
        &active.group_id,
        &host_identity,
        &claim.claimer_device.device_id,
        &claim.claimer_sign_public_key,
        &claim.claimer_enc_public_key,
        now,
    )
    .ok()?;

    let host_out_bundle = PairBootstrapBundleV1 {
        schema_version: 1,
        sender_device: active.host_device.clone(),
        sync_state: merged_state.clone(),
        original_subscriptions: active.host_state.subscriptions.clone(),
        sync_drive_provider: effective_provider_key.clone(),
        cloud_credentials: if merged_creds.has_any_logged_in() {
            Some(merged_creds)
        } else {
            None
        },
        ai_provider_config: effective_ai,
        delegation: Some(host_delegation.clone()),
    };

    let out_plain = serde_json::to_vec(&host_out_bundle).ok()?;
    let host_encrypted_bundle = seal_pair_bootstrap_envelope(
        &active.session_id,
        &active.proof_key_hex,
        &host_identity,
        &claim.claimer_device.device_id,
        &claim.claimer_enc_public_key,
        &out_plain,
        now,
    )
    .ok()?;

    let fulfill_payload = RelayFulfillPayload {
        host_device: active.host_device.clone(),
        host_sign_public_key: host_identity.sign_public_key.clone(),
        host_enc_public_key: host_identity.enc_public_key.clone(),
        host_delegation: host_delegation.clone(),
        host_encrypted_bundle,
        fulfilled_at: now,
    };

    let fulfill_res = post_pair_relay_json(
        rt.transport.as_ref(),
        "fulfill",
        &json!({
            "lookupId": active.lookup_id,
            "sessionId": active.session_id,
            "fulfill": fulfill_payload,
        }),
    )
    .await;

    // Only finalize locally after relay confirms `/api/pair/fulfill` HTTP 200; on transient failure
    // keep `ACTIVE_RELAY_HOST_SESSION_KEY` intact so the next poll retries automatically!
    if !matches!(fulfill_res, Some((200, _))) {
        return Some(NetdiskPairingPollResult {
            status: "waiting".to_string(),
            claimed: false,
            expired: false,
            claimed_by_device_id: None,
            claimed_at: None,
            group_id: active.group_id.clone(),
            state_version: active.host_state.version,
            devices: active.host_state.devices.clone(),
            state: Some(active.host_state.clone()),
            synced_drive_provider: active.sync_drive_provider.clone(),
            credentials_updated: creds_changed,
            ai_config_updated: ai_updated,
        });
    }

    // Persist mutual peer keys & delegations locally so background Netdisk sync uploads them
    // without EVER blocking the pairing handshake!
    save_pending_vault_bootstrap(
        rt.store.as_ref(),
        &active.group_id,
        vec![
            VaultDevicePublicEntry {
                device_id: active.host_device.device_id.clone(),
                device_name: active.host_device.name.clone(),
                platform: active.host_device.platform.clone(),
                sign_public_key: host_identity.sign_public_key,
                enc_public_key: host_identity.enc_public_key,
                added_at: active.created_at,
            },
            VaultDevicePublicEntry {
                device_id: claim.claimer_device.device_id.clone(),
                device_name: claim.claimer_device.name.clone(),
                platform: claim.claimer_device.platform.clone(),
                sign_public_key: claim.claimer_sign_public_key,
                enc_public_key: claim.claimer_enc_public_key,
                added_at: now,
            },
        ],
        vec![claim.claimer_delegation, host_delegation],
    );

    let poll_result = NetdiskPairingPollResult {
        status: "claimed".to_string(),
        claimed: true,
        expired: false,
        claimed_by_device_id: Some(claim.claimer_device.device_id),
        claimed_at: Some(claim.claimed_at.max(now)),
        group_id: active.group_id.clone(),
        state_version: merged_state.version,
        devices: merged_state.devices.clone(),
        state: Some(merged_state),
        synced_drive_provider: effective_provider_key,
        credentials_updated: creds_changed,
        ai_config_updated: ai_updated,
    };

    // Save short-lived completion snapshot so a duplicate/retried poll never returns false `expired: true`
    save_store_json(
        rt.store.as_ref(),
        LAST_COMPLETED_RELAY_POLL_KEY,
        &CompletedRelayPollSnapshot {
            code: active.code.clone(),
            session_id: active.session_id.clone(),
            completed_at: now,
            result: poll_result.clone(),
        },
    );
    clear_active_host_pair_secret(rt.store.as_ref(), Some(&active.host_device.device_id));
    clear_store_key(rt.store.as_ref(), ACTIVE_RELAY_HOST_SESSION_KEY);

    Some(poll_result)
}

/// Polls both the zero-plaintext E2EE pairing relay and (when logged in) `/地道影视同步/auv_sync_pair.json`.
pub async fn poll_device_pairing_status(
    rt: &NetdiskRuntime,
    provider: Option<CloudProvider>,
    expected_code: &str,
    group_id: &str,
) -> AuvResult<NetdiskPairingPollResult> {
    let local_creds_check = load_credentials(rt.store.as_ref());
    ensure_explicit_provider_logged_in(provider, &local_creds_check)?;
    let clean_code = sanitize_pairing_code(expected_code)?;
    let target_gid = group_id.trim();
    let now = now_unix_ms();

    // If this exact code just completed via relay moments ago, return the completed result idempotently!
    if let Some(snap) =
        load_store_json::<CompletedRelayPollSnapshot>(rt.store.as_ref(), LAST_COMPLETED_RELAY_POLL_KEY)
    {
        if snap.code == clean_code && now.saturating_sub(snap.completed_at) <= COMPLETED_RELAY_POLL_GRACE_MS {
            return Ok(snap.result);
        }
    }

    let active_relay: Option<ActiveRelayHostSession> =
        load_store_json(rt.store.as_ref(), ACTIVE_RELAY_HOST_SESSION_KEY)
            .filter(|s: &ActiveRelayHostSession| s.code == clean_code);

    if let Some(ref active) = active_relay {
        if now > active.expires_at.saturating_add(PAIR_CLOCK_SKEW_TOLERANCE_MS) {
            clear_store_key(rt.store.as_ref(), ACTIVE_RELAY_HOST_SESSION_KEY);
            return Ok(NetdiskPairingPollResult {
                status: "expired".to_string(),
                claimed: false,
                expired: true,
                claimed_by_device_id: None,
                claimed_at: None,
                group_id: active.group_id.clone(),
                state_version: active.host_state.version,
                devices: active.host_state.devices.clone(),
                state: Some(active.host_state.clone()),
                synced_drive_provider: active.sync_drive_provider.clone(),
                credentials_updated: false,
                ai_config_updated: false,
            });
        }

        if active.relay_registered {
            if let Some(relay_poll) = try_poll_and_fulfill_relay_host_session(rt, active, now).await {
                if relay_poll.expired {
                    clear_store_key(rt.store.as_ref(), ACTIVE_RELAY_HOST_SESSION_KEY);
                }
                return Ok(relay_poll);
            }
            // Transient relay network blip while session is still well within 5 min -> keep waiting,
            // NEVER fall through to Netdisk (which would falsely report `expired: true`!)
            return Ok(NetdiskPairingPollResult {
                status: "waiting".to_string(),
                claimed: false,
                expired: false,
                claimed_by_device_id: None,
                claimed_at: None,
                group_id: active.group_id.clone(),
                state_version: active.host_state.version,
                devices: active.host_state.devices.clone(),
                state: Some(active.host_state.clone()),
                synced_drive_provider: active.sync_drive_provider.clone(),
                credentials_updated: false,
                ai_config_updated: false,
            });
        }
    }

    let local_creds = load_credentials(rt.store.as_ref());
    let effective_provider = resolve_effective_sync_provider(provider, &local_creds);
    let Some(prov) = effective_provider else {
        if let Some(active) = active_relay {
            return Ok(NetdiskPairingPollResult {
                status: "waiting".to_string(),
                claimed: false,
                expired: false,
                claimed_by_device_id: None,
                claimed_at: None,
                group_id: active.group_id,
                state_version: active.host_state.version,
                devices: active.host_state.devices.clone(),
                state: Some(active.host_state),
                synced_drive_provider: None,
                credentials_updated: false,
                ai_config_updated: false,
            });
        }
        return Ok(NetdiskPairingPollResult {
            status: "expired".to_string(),
            claimed: false,
            expired: true,
            claimed_by_device_id: None,
            claimed_at: None,
            group_id: target_gid.to_string(),
            state_version: 0,
            devices: Vec::new(),
            state: None,
            synced_drive_provider: None,
            credentials_updated: false,
            ai_config_updated: false,
        });
    };

    let prov_key = Some(prov.as_str().to_string());
    let pair_rec = read_remote_pair_record(rt, prov).await?;
    let remote_state = read_remote_state(rt, prov).await?;

    let state_for_group = remote_state.filter(|st| {
        target_gid.is_empty()
            || st.group_id.trim().is_empty()
            || st.group_id.trim() == target_gid
    });
    let devices = state_for_group
        .as_ref()
        .map(|s| s.devices.clone())
        .unwrap_or_default();
    let state_version = state_for_group.as_ref().map(|s| s.version).unwrap_or(0);
    let effective_gid = state_for_group
        .as_ref()
        .map(|s| s.group_id.clone())
        .filter(|g| !g.is_empty())
        .unwrap_or_else(|| target_gid.to_string());

    if let Some(rec) = pair_rec {
        if pair_record_matches_code(&rec, &clean_code) {
            if let Some(ref claimer_id) = rec.claimed_by_device_id {
                if !claimer_id.trim().is_empty() {
                    let resolved_gid = if !rec.group_id.is_empty() {
                        rec.group_id.clone()
                    } else {
                        effective_gid.clone()
                    };
                    if !rec.host_device_id.trim().is_empty() {
                        let host_dev = devices
                            .iter()
                            .find(|d| d.device_id == rec.host_device_id)
                            .cloned()
                            .unwrap_or(SyncedDeviceInfo {
                                device_id: rec.host_device_id.clone(),
                                name: rec.host_device_name.clone(),
                                platform: rec.host_platform.clone(),
                                paired_at: rec.created_at,
                                last_seen_at: now,
                            });
                        let finalized = try_finalize_pending_host_pair_claim(
                            rt,
                            prov,
                            &resolved_gid,
                            &host_dev,
                            Some(&rec),
                            &devices,
                            now,
                        )
                        .await;
                        let (extra_devs, extra_dels) = finalized.unwrap_or_default();
                        let _ = sync_ai_key_vault_internal(
                            rt,
                            prov,
                            &resolved_gid,
                            &host_dev,
                            &extra_devs,
                            &extra_dels,
                            false,
                        )
                        .await;
                    }
                    return Ok(NetdiskPairingPollResult {
                        status: "claimed".to_string(),
                        claimed: true,
                        expired: false,
                        claimed_by_device_id: Some(claimer_id.trim().to_string()),
                        claimed_at: rec.claimed_at,
                        group_id: resolved_gid,
                        state_version,
                        devices,
                        state: state_for_group,
                        synced_drive_provider: prov_key,
                        credentials_updated: false,
                        ai_config_updated: false,
                    });
                }
            }

            if !is_pairing_record_expired(&rec, now) {
                let window_end = rec
                    .expires_at
                    .saturating_add(PAIR_CLOCK_SKEW_TOLERANCE_MS);
                if let Some(new_peer) = devices.iter().find(|d| {
                    d.device_id != rec.host_device_id
                        && d.paired_at >= rec.created_at.saturating_sub(1_000)
                        && d.paired_at <= window_end
                }) {
                    return Ok(NetdiskPairingPollResult {
                        status: "claimed".to_string(),
                        claimed: true,
                        expired: false,
                        claimed_by_device_id: Some(new_peer.device_id.clone()),
                        claimed_at: Some(new_peer.paired_at),
                        group_id: if !rec.group_id.is_empty() {
                            rec.group_id
                        } else {
                            effective_gid
                        },
                        state_version,
                        devices: devices.clone(),
                        state: state_for_group,
                        synced_drive_provider: prov_key,
                        credentials_updated: false,
                        ai_config_updated: false,
                    });
                }
            }

            if is_pairing_record_expired(&rec, now) {
                return Ok(NetdiskPairingPollResult {
                    status: "expired".to_string(),
                    claimed: false,
                    expired: true,
                    claimed_by_device_id: None,
                    claimed_at: None,
                    group_id: if !rec.group_id.is_empty() {
                        rec.group_id
                    } else {
                        effective_gid
                    },
                    state_version,
                    devices,
                    state: state_for_group,
                    synced_drive_provider: prov_key,
                    credentials_updated: false,
                    ai_config_updated: false,
                });
            }

            return Ok(NetdiskPairingPollResult {
                status: "waiting".to_string(),
                claimed: false,
                expired: false,
                claimed_by_device_id: None,
                claimed_at: None,
                group_id: if !rec.group_id.is_empty() {
                    rec.group_id
                } else {
                    effective_gid
                },
                state_version,
                devices,
                state: state_for_group,
                synced_drive_provider: prov_key,
                credentials_updated: false,
                ai_config_updated: false,
            });
        }
    }

    Ok(NetdiskPairingPollResult {
        status: "expired".to_string(),
        claimed: false,
        expired: true,
        claimed_by_device_id: None,
        claimed_at: None,
        group_id: effective_gid,
        state_version,
        devices,
        state: state_for_group,
        synced_drive_provider: prov_key,
        credentials_updated: false,
        ai_config_updated: false,
    })
}

pub async fn poll_netdisk_pairing_status(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    expected_code: &str,
    group_id: &str,
) -> AuvResult<NetdiskPairingPollResult> {
    ensure_sync_provider(provider)?;
    poll_device_pairing_status(rt, Some(provider), expected_code, group_id).await
}

async fn apply_fulfilled_relay_bootstrap_to_claimer(
    rt: &NetdiskRuntime,
    requested_provider: Option<CloudProvider>,
    self_dev: &SyncedDeviceInfo,
    local_state: &SyncStateV2,
    offer: &PairingCodeRecord,
    host_bundle: &PairBootstrapBundleV1,
    claimer_delegation: &DeviceTrustDelegation,
    lookup_id: &str,
    overwrite_source_conflict: bool,
    now: i64,
) -> AuvResult<NetdiskPairingClaimResult> {
    let group_id = if !offer.group_id.trim().is_empty() {
        offer.group_id.trim().to_string()
    } else if !host_bundle.sync_state.group_id.trim().is_empty() {
        host_bundle.sync_state.group_id.trim().to_string()
    } else {
        generate_group_id()
    };

    let host_subs = host_bundle
        .original_subscriptions
        .as_ref()
        .or(host_bundle.sync_state.subscriptions.as_ref());

    let resolution =
        classify_pairing_source_conflict(local_state.subscriptions.as_ref(), host_subs);

    if resolution == PairingSourceResolution::ConflictPromptOverwrite && !overwrite_source_conflict {
        save_store_json(
            rt.store.as_ref(),
            PENDING_RELAY_CONFLICT_SESSION_KEY,
            &PendingRelayConflictSession {
                code: String::new(),
                lookup_id: lookup_id.to_string(),
                session_id: offer.session_id.clone(),
                group_id: group_id.clone(),
                offer: offer.clone(),
                host_bundle: host_bundle.clone(),
                claimer_delegation: claimer_delegation.clone(),
                expires_at: now.saturating_add(PAIR_TTL_SEC as i64 * 1000),
            },
        );

        let mut conflict_remote_state = host_bundle.sync_state.clone();
        if let Some(orig) = &host_bundle.original_subscriptions {
            conflict_remote_state.subscriptions = Some(orig.clone());
        }

        return Ok(NetdiskPairingClaimResult {
            status: "conflict".to_string(),
            group_id,
            local_vod_url: Some(
                local_state
                    .subscriptions
                    .as_ref()
                    .map(|s| s.vod_url.trim().to_string())
                    .unwrap_or_default(),
            ),
            remote_vod_url: Some(
                host_subs
                    .map(|s| s.vod_url.trim().to_string())
                    .unwrap_or_default(),
            ),
            local_live_url: Some(
                local_state
                    .subscriptions
                    .as_ref()
                    .map(|s| s.live_url.trim().to_string())
                    .unwrap_or_default(),
            ),
            remote_live_url: Some(
                host_subs
                    .map(|s| s.live_url.trim().to_string())
                    .unwrap_or_default(),
            ),
            state_version: conflict_remote_state.version,
            devices: conflict_remote_state.devices.clone(),
            remote_state: Some(conflict_remote_state),
            merged_state: None,
            overwrote_local: false,
            synced_drive_provider: host_bundle.sync_drive_provider.clone(),
            credentials_updated: false,
            ai_config_updated: false,
        });
    }

    clear_store_key(rt.store.as_ref(), PENDING_RELAY_CONFLICT_SESSION_KEY);
    let _ = post_pair_relay_json(
        rt.transport.as_ref(),
        "result",
        &json!({
            "lookupId": lookup_id,
            "sessionId": offer.session_id,
            "claimerDeviceId": self_dev.device_id,
            "consume": true,
        }),
    )
    .await;

    let overwrote_local =
        resolution == PairingSourceResolution::ConflictPromptOverwrite && overwrite_source_conflict;

    let local_creds = load_credentials(rt.store.as_ref());
    let (merged_creds, creds_changed) = match host_bundle.cloud_credentials {
        Some(ref rem_c) => local_creds.merged_with(rem_c, overwrote_local),
        None => (local_creds.clone(), false),
    };
    if creds_changed {
        save_credentials(rt.store.as_ref(), &merged_creds);
    }

    let explicit_local = if overwrote_local {
        None
    } else {
        requested_provider.filter(|p| {
            is_supported_sync_provider(*p) && merged_creds.is_sync_provider_logged_in(*p)
        })
    };
    let effective_provider = explicit_local
        .or_else(|| {
            host_bundle
                .sync_drive_provider
                .as_deref()
                .and_then(CloudProvider::from_key)
                .filter(|p| {
                    is_supported_sync_provider(*p) && merged_creds.is_sync_provider_logged_in(*p)
                })
        })
        .or_else(|| {
            requested_provider.filter(|p| {
                is_supported_sync_provider(*p) && merged_creds.is_sync_provider_logged_in(*p)
            })
        })
        .or_else(|| merged_creds.first_logged_in_sync_provider());
    let synced_drive_provider = effective_provider.map(|p| p.as_str().to_string());

    let self_identity =
        get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
    let local_ai = load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity);
    let mut ai_updated = false;
    if let Some(ref rem_ai) = host_bundle.ai_provider_config {
        let should_apply_ai = match &local_ai {
            None => true,
            Some(existing) => overwrote_local || rem_ai.updated_at >= existing.updated_at,
        };
        if should_apply_ai {
            if let Some(clean_ai) = sanitize_ai_provider_config(rem_ai, now) {
                save_local_encrypted_ai_config(rt.store.as_ref(), &self_identity, &clean_ai)?;
                ai_updated = true;
            }
        }
    }

    let mut host_authoritative_state = host_bundle.sync_state.clone();
    if overwrote_local {
        if let Some(ref orig_subs) = host_bundle.original_subscriptions {
            host_authoritative_state.subscriptions = Some(orig_subs.clone());
        }
    }

    let mut final_state = if overwrote_local {
        let mut s = host_authoritative_state.clone();
        s.schema_version = 2;
        s.group_id = group_id.clone();
        s.version = host_authoritative_state.version.saturating_add(1);
        s.updated_at = now.max(host_authoritative_state.updated_at);
        s
    } else {
        let mut merged = merge_sync_states(local_state, &host_authoritative_state, true);
        merged.schema_version = 2;
        merged.group_id = group_id.clone();
        merged.devices = merge_device_lists(
            &host_authoritative_state.devices,
            &local_state.devices,
            now,
        );
        merged.version = host_authoritative_state
            .version
            .max(local_state.version)
            .saturating_add(1);
        merged.updated_at = now.max(merged.updated_at);
        merged
    };
    upsert_device(&mut final_state.devices, &host_bundle.sender_device, now);
    upsert_device(&mut final_state.devices, self_dev, now);

    // Persist mutual peer keys & delegations locally so background Netdisk sync registers them
    // without blocking the 6-digit pairing completion!
    if !offer.host_sign_public_key.trim().is_empty() && !offer.host_enc_public_key.trim().is_empty() {
        let mut extra_dels = vec![claimer_delegation.clone()];
        if let Some(ref host_del) = host_bundle.delegation {
            if verify_trust_delegation(host_del) {
                extra_dels.push(host_del.clone());
            }
        }
        save_pending_vault_bootstrap(
            rt.store.as_ref(),
            &group_id,
            vec![
                VaultDevicePublicEntry {
                    device_id: offer.host_device_id.clone(),
                    device_name: offer.host_device_name.clone(),
                    platform: offer.host_platform.clone(),
                    sign_public_key: offer.host_sign_public_key.clone(),
                    enc_public_key: offer.host_enc_public_key.clone(),
                    added_at: offer.created_at.max(1),
                },
                VaultDevicePublicEntry {
                    device_id: self_dev.device_id.clone(),
                    device_name: self_dev.name.clone(),
                    platform: self_dev.platform.clone(),
                    sign_public_key: self_identity.sign_public_key,
                    enc_public_key: self_identity.enc_public_key,
                    added_at: now,
                },
            ],
            extra_dels,
        );
    }

    Ok(NetdiskPairingClaimResult {
        status: "paired".to_string(),
        group_id,
        local_vod_url: None,
        remote_vod_url: None,
        local_live_url: None,
        remote_live_url: None,
        remote_state: None,
        state_version: final_state.version,
        devices: final_state.devices.clone(),
        merged_state: Some(final_state),
        overwrote_local,
        synced_drive_provider,
        credentials_updated: creds_changed,
        ai_config_updated: ai_updated,
    })
}

/// Zero-login + Netdisk-capable 6-digit pairing claimer.
/// - First resolves via the zero-plaintext E2EE relay (`/api/pair/*`) so freshly installed devices
///   with ZERO Netdisk logins immediately receive full config (sources, history, follows, Netdisk
///   credentials, and E2EE AI provider key).
/// - Seamlessly falls back to Netdisk `/地道影视同步/auv_sync_pair.json` if a Netdisk is logged in
///   and the session was Netdisk-only.
pub async fn claim_device_pairing_code(
    rt: &NetdiskRuntime,
    provider: Option<CloudProvider>,
    raw_code: &str,
    self_device: &SyncedDeviceInfo,
    local_state: &SyncStateV2,
    overwrite_source_conflict: bool,
) -> AuvResult<NetdiskPairingClaimResult> {
    let local_creds_check = load_credentials(rt.store.as_ref());
    ensure_explicit_provider_logged_in(provider, &local_creds_check)?;
    let code = sanitize_pairing_code(raw_code)?;
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;
    let lookup_id = derive_pair_relay_lookup_id_hex(&code);

    // Fast path: user just confirmed "覆盖并关联" on a relay conflict from moments ago
    if overwrite_source_conflict {
        if let Some(cached) = load_store_json::<PendingRelayConflictSession>(
            rt.store.as_ref(),
            PENDING_RELAY_CONFLICT_SESSION_KEY,
        ) {
            if cached.lookup_id == lookup_id && now <= cached.expires_at {
                return apply_fulfilled_relay_bootstrap_to_claimer(
                    rt,
                    provider,
                    &self_dev,
                    local_state,
                    &cached.offer,
                    &cached.host_bundle,
                    &cached.claimer_delegation,
                    &cached.lookup_id,
                    true,
                    now,
                )
                .await;
            }
        }
    }

    // 1. Try zero-plaintext E2EE pairing relay first
    let relay_inspect = post_pair_relay_json(
        rt.transport.as_ref(),
        "inspect",
        &json!({ "lookupId": lookup_id }),
    )
    .await;
    let relay_reachable = relay_inspect.is_some();
    if let Some((status, inspect_json)) = relay_inspect
    {
        if status == 410 {
            return Err(AuvError::Other(
                "匹配码尝试次数过多已失效，请在原设备重新获取".to_string(),
            ));
        }
        if status == 200 {
            if let Some(offer_val) = inspect_json.get("offer").cloned() {
                let offer: PairingCodeRecord = serde_json::from_value(offer_val).map_err(|_| {
                    AuvError::Parse("配对信息格式无效，请在原设备重新获取匹配码".to_string())
                })?;

                verify_pair_offer_or_err(&offer, &code)?;

                if offer.host_device_id.trim() == self_dev.device_id {
                    return Err(AuvError::Other(
                        "不能输入本机的匹配码，请在另一台设备上关联".to_string(),
                    ));
                }
                if let Some(already) = inspect_json.get("alreadyClaimedBy").and_then(Value::as_str)
                {
                    if !already.trim().is_empty() && already.trim() != self_dev.device_id {
                        return Err(AuvError::Other(
                            "该匹配码已被其他设备使用，请在原设备重新获取匹配码".to_string(),
                        ));
                    }
                }
                // Relay already enforces strict server-side 5-min TTL (`row.expires_at >= serverNow`).
                // Only reject locally on expiry when serverNow/relayExpiresAt aren't provided (legacy/unit test).
                let relay_expired = match (
                    inspect_json.get("serverNow").and_then(Value::as_i64),
                    inspect_json.get("relayExpiresAt").and_then(Value::as_i64),
                ) {
                    (Some(s_now), Some(r_exp)) if s_now > 0 && r_exp > 0 => s_now > r_exp,
                    _ => is_pairing_record_expired(&offer, now),
                };
                if relay_expired {
                    return Err(AuvError::Other(
                        "匹配码已过期（超过 5 分钟），请在原设备重新获取".to_string(),
                    ));
                }

                let group_id = if !offer.group_id.trim().is_empty() {
                    offer.group_id.trim().to_string()
                } else {
                    generate_group_id()
                };
                let self_identity =
                    get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
                let proof_key_hex =
                    derive_pair_proof_key_hex(&code, &offer.pair_salt, &offer.session_id);
                let claimer_code_proof = compute_pair_claim_proof_hex(
                    &proof_key_hex,
                    &offer.session_id,
                    &group_id,
                    &offer.host_device_id,
                    &offer.host_sign_public_key,
                    &self_dev.device_id,
                    &self_identity.sign_public_key,
                    &self_identity.enc_public_key,
                )?;
                let claimer_delegation = create_trust_delegation(
                    &group_id,
                    &self_identity,
                    &offer.host_device_id,
                    &offer.host_sign_public_key,
                    &offer.host_enc_public_key,
                    now,
                )?;

                let local_creds = load_credentials(rt.store.as_ref());
                let local_eff_prov = resolve_effective_sync_provider(provider, &local_creds);
                let local_ai = load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity);

                let claimer_bundle = PairBootstrapBundleV1 {
                    schema_version: 1,
                    sender_device: self_dev.clone(),
                    sync_state: local_state.clone(),
                    original_subscriptions: local_state.subscriptions.clone(),
                    sync_drive_provider: local_eff_prov.map(|p| p.as_str().to_string()),
                    cloud_credentials: if local_creds.has_any_logged_in() {
                        Some(local_creds)
                    } else {
                        None
                    },
                    ai_provider_config: local_ai,
                    delegation: Some(claimer_delegation.clone()),
                };
                let claimer_plain = serde_json::to_vec(&claimer_bundle)
                    .map_err(|e| AuvError::Parse(format!("配对载荷序列化失败: {}", e)))?;
                let claimer_encrypted_bundle = seal_pair_bootstrap_envelope(
                    &offer.session_id,
                    &proof_key_hex,
                    &self_identity,
                    &offer.host_device_id,
                    &offer.host_enc_public_key,
                    &claimer_plain,
                    now,
                )?;

                let claim_payload = RelayClaimPayload {
                    claimer_device: self_dev.clone(),
                    claimer_sign_public_key: self_identity.sign_public_key.clone(),
                    claimer_enc_public_key: self_identity.enc_public_key.clone(),
                    claimer_code_proof,
                    claimer_delegation: claimer_delegation.clone(),
                    claimer_encrypted_bundle,
                    claimed_at: now,
                };

                let Some((claim_http_status, _)) = post_pair_relay_json(
                    rt.transport.as_ref(),
                    "claim",
                    &json!({
                        "lookupId": lookup_id,
                        "sessionId": offer.session_id,
                        "claim": claim_payload,
                    }),
                )
                .await
                else {
                    return Err(AuvError::Network(
                        "发送匹配请求失败，请检查网络连接后重试".to_string(),
                    ));
                };

                if claim_http_status == 409 {
                    return Err(AuvError::Other(
                        "该匹配码已被其他设备使用，请在原设备重新获取匹配码".to_string(),
                    ));
                }
                if claim_http_status != 200 {
                    return Err(AuvError::Other(
                        "匹配码验证失败或已过期，请在原设备重新获取".to_string(),
                    ));
                }

                // Wait for Host's active modal poll (~0.4..1.2s) to seal and post the fulfilled E2EE bundle
                for attempt in 0..30 {
                    let wait_ms = if attempt == 0 { 220 } else { 420 };
                    tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
                    let Some((res_http, res_json)) = post_pair_relay_json(
                        rt.transport.as_ref(),
                        "result",
                        &json!({
                            "lookupId": lookup_id,
                            "sessionId": offer.session_id,
                            "claimerDeviceId": self_dev.device_id,
                            "consume": false,
                        }),
                    )
                    .await
                    else {
                        continue;
                    };
                    if res_http != 200 {
                        break;
                    }
                    let res_status = res_json
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("waiting");
                    if res_status == "expired" {
                        return Err(AuvError::Other(
                            "匹配码已过期，请在原设备重新获取".to_string(),
                        ));
                    }
                    if res_status == "fulfilled" {
                        let fulfill_val = res_json.get("fulfill").cloned().ok_or_else(|| {
                            AuvError::Parse("同步响应缺少加密信封".to_string())
                        })?;
                        let fulfill: RelayFulfillPayload = serde_json::from_value(fulfill_val)
                            .map_err(|_| AuvError::Parse("同步响应解析失败".to_string()))?;

                        if fulfill.host_sign_public_key != offer.host_sign_public_key {
                            return Err(AuvError::Other(
                                "对端签名公钥校验不一致，已拦截异常同步请求".to_string(),
                            ));
                        }
                        let decrypted_bytes = open_pair_bootstrap_envelope(
                            &offer.session_id,
                            &proof_key_hex,
                            &self_identity,
                            &fulfill.host_encrypted_bundle,
                            &offer.host_sign_public_key,
                        )
                        .ok_or_else(|| {
                            AuvError::Other(
                                "端到端加密配置解密校验失败，请核对匹配码后重试".to_string(),
                            )
                        })?;
                        let host_bundle: PairBootstrapBundleV1 =
                            serde_json::from_slice(&decrypted_bytes).map_err(|_| {
                                AuvError::Parse("对端同步配置解码失败".to_string())
                            })?;

                        return apply_fulfilled_relay_bootstrap_to_claimer(
                            rt,
                            provider,
                            &self_dev,
                            local_state,
                            &offer,
                            &host_bundle,
                            &claimer_delegation,
                            &lookup_id,
                            overwrite_source_conflict,
                            now_unix_ms(),
                        )
                        .await;
                    }
                }

                return Err(AuvError::Other(
                    "等待原设备响应超时，请保持原设备的「本机匹配码」弹窗处于打开状态后重试"
                        .to_string(),
                ));
            }
        }
    }

    // 2. Fallback to Netdisk `/地道影视同步/auv_sync_pair.json` if a sync Netdisk is logged in
    let local_creds = load_credentials(rt.store.as_ref());
    let Some(prov) = resolve_effective_sync_provider(provider, &local_creds) else {
        if !relay_reachable {
            return Err(AuvError::Network(
                "连接配对服务失败，请检查网络连接后重试".to_string(),
            ));
        }
        return Err(AuvError::Other(
            "匹配码无效或已过期，请确认另一台设备正打开「查看匹配码」弹窗".to_string(),
        ));
    };

    let mut pair_rec = read_remote_pair_record(rt, prov)
        .await?
        .ok_or_else(|| {
            AuvError::Other(
                "匹配码无效或已过期，请先在另一台设备打开「设置 → 我的设备 → 查看匹配码」"
                    .to_string(),
            )
        })?;

    verify_pair_offer_or_err(&pair_rec, &code)?;

    if pair_rec.host_device_id.trim() == self_dev.device_id {
        return Err(AuvError::Other(
            "不能输入本机的匹配码，请在另一台设备上关联".to_string(),
        ));
    }

    if let Some(ref existing_claimer) = pair_rec.claimed_by_device_id {
        let trimmed_claimer = existing_claimer.trim();
        if !trimmed_claimer.is_empty() && trimmed_claimer != self_dev.device_id {
            return Err(AuvError::Other(
                "该匹配码已被其他设备使用，请在原设备重新获取匹配码".to_string(),
            ));
        }
    }

    if is_pairing_record_expired(&pair_rec, now) {
        return Err(AuvError::Other(
            "匹配码已过期（超过 5 分钟），请在原设备重新获取".to_string(),
        ));
    }

    let mut remote_state = read_remote_state(rt, prov)
        .await?
        .unwrap_or_else(|| SyncStateV2 {
            schema_version: 2,
            group_id: pair_rec.group_id.clone(),
            version: 0,
            updated_at: pair_rec.created_at,
            ..Default::default()
        });

    let group_id = if !pair_rec.group_id.trim().is_empty() {
        pair_rec.group_id.trim().to_string()
    } else if !remote_state.group_id.trim().is_empty() {
        remote_state.group_id.trim().to_string()
    } else {
        generate_group_id()
    };
    remote_state.group_id = group_id.clone();

    if !pair_rec.host_device_id.trim().is_empty() {
        let host_dev = SyncedDeviceInfo {
            device_id: pair_rec.host_device_id.clone(),
            name: pair_rec.host_device_name.clone(),
            platform: pair_rec.host_platform.clone(),
            paired_at: pair_rec.created_at,
            last_seen_at: pair_rec.created_at,
        };
        if !remote_state
            .devices
            .iter()
            .any(|d| d.device_id.trim() == host_dev.device_id.trim())
        {
            upsert_device(&mut remote_state.devices, &host_dev, pair_rec.created_at);
        }
    }

    let resolution = classify_pairing_source_conflict(
        local_state.subscriptions.as_ref(),
        remote_state.subscriptions.as_ref(),
    );

    if resolution == PairingSourceResolution::ConflictPromptOverwrite && !overwrite_source_conflict
    {
        let local_vod = local_state
            .subscriptions
            .as_ref()
            .map(|s| s.vod_url.trim().to_string())
            .unwrap_or_default();
        let remote_vod = remote_state
            .subscriptions
            .as_ref()
            .map(|s| s.vod_url.trim().to_string())
            .unwrap_or_default();
        let local_live = local_state
            .subscriptions
            .as_ref()
            .map(|s| s.live_url.trim().to_string())
            .unwrap_or_default();
        let remote_live = remote_state
            .subscriptions
            .as_ref()
            .map(|s| s.live_url.trim().to_string())
            .unwrap_or_default();

        return Ok(NetdiskPairingClaimResult {
            status: "conflict".to_string(),
            group_id,
            local_vod_url: Some(local_vod),
            remote_vod_url: Some(remote_vod),
            local_live_url: Some(local_live),
            remote_live_url: Some(remote_live),
            state_version: remote_state.version,
            devices: remote_state.devices.clone(),
            remote_state: Some(remote_state),
            merged_state: None,
            overwrote_local: false,
            synced_drive_provider: Some(prov.as_str().to_string()),
            credentials_updated: false,
            ai_config_updated: false,
        });
    }

    let overwrote_local =
        resolution == PairingSourceResolution::ConflictPromptOverwrite && overwrite_source_conflict;

    let mut final_state = if overwrote_local {
        let mut s = remote_state.clone();
        s.schema_version = 2;
        s.group_id = group_id.clone();
        s.version = remote_state.version.saturating_add(1);
        s.updated_at = now.max(remote_state.updated_at);
        s
    } else {
        let mut merged = merge_sync_states(local_state, &remote_state, true);
        merged.schema_version = 2;
        merged.group_id = group_id.clone();
        merged.devices = remote_state.devices.clone();
        merged.version = remote_state
            .version
            .max(local_state.version)
            .saturating_add(1);
        merged.updated_at = now.max(merged.updated_at);
        merged
    };

    upsert_device(&mut final_state.devices, &self_dev, now);

    let mut extra_vault_devices = Vec::new();
    let mut extra_vault_delegations = Vec::new();
    if !pair_rec.code_verifier.trim().is_empty()
        && !pair_rec.session_id.trim().is_empty()
        && !pair_rec.pair_salt.trim().is_empty()
        && !pair_rec.host_sign_public_key.trim().is_empty()
        && !pair_rec.host_enc_public_key.trim().is_empty()
    {
        let self_identity =
            get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
        let proof_key_hex =
            derive_pair_proof_key_hex(&code, &pair_rec.pair_salt, &pair_rec.session_id);
        let claimer_proof = compute_pair_claim_proof_hex(
            &proof_key_hex,
            &pair_rec.session_id,
            &group_id,
            &pair_rec.host_device_id,
            &pair_rec.host_sign_public_key,
            &self_dev.device_id,
            &self_identity.sign_public_key,
            &self_identity.enc_public_key,
        )?;
        let claimer_del = create_trust_delegation(
            &group_id,
            &self_identity,
            &pair_rec.host_device_id,
            &pair_rec.host_sign_public_key,
            &pair_rec.host_enc_public_key,
            now,
        )?;

        pair_rec.code.clear();
        pair_rec.claimer_sign_public_key = self_identity.sign_public_key.clone();
        pair_rec.claimer_enc_public_key = self_identity.enc_public_key.clone();
        pair_rec.claimer_code_proof = claimer_proof;
        pair_rec.claimer_delegation = Some(claimer_del.clone());

        extra_vault_devices.push(VaultDevicePublicEntry {
            device_id: pair_rec.host_device_id.clone(),
            device_name: pair_rec.host_device_name.clone(),
            platform: pair_rec.host_platform.clone(),
            sign_public_key: pair_rec.host_sign_public_key.clone(),
            enc_public_key: pair_rec.host_enc_public_key.clone(),
            added_at: pair_rec.created_at,
        });
        extra_vault_devices.push(VaultDevicePublicEntry {
            device_id: self_dev.device_id.clone(),
            device_name: self_dev.name.clone(),
            platform: self_dev.platform.clone(),
            sign_public_key: self_identity.sign_public_key,
            enc_public_key: self_identity.enc_public_key,
            added_at: now,
        });
        extra_vault_delegations.push(claimer_del);
    }

    write_remote_state(rt, prov, &final_state).await?;
    pair_rec.group_id = group_id.clone();
    pair_rec.claimed_by_device_id = Some(self_dev.device_id.clone());
    pair_rec.claimed_at = Some(now);
    write_remote_pair_record(rt, prov, &pair_rec).await?;

    if !extra_vault_delegations.is_empty() {
        let _ = sync_ai_key_vault_internal(
            rt,
            prov,
            &group_id,
            &self_dev,
            &extra_vault_devices,
            &extra_vault_delegations,
            false,
        )
        .await;
    }

    Ok(NetdiskPairingClaimResult {
        status: "paired".to_string(),
        group_id,
        local_vod_url: None,
        remote_vod_url: None,
        local_live_url: None,
        remote_live_url: None,
        remote_state: None,
        state_version: final_state.version,
        devices: final_state.devices.clone(),
        merged_state: Some(final_state),
        overwrote_local,
        synced_drive_provider: Some(prov.as_str().to_string()),
        credentials_updated: false,
        ai_config_updated: false,
    })
}

pub async fn claim_netdisk_pairing_code(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    raw_code: &str,
    self_device: &SyncedDeviceInfo,
    local_state: &SyncStateV2,
    overwrite_source_conflict: bool,
) -> AuvResult<NetdiskPairingClaimResult> {
    ensure_sync_provider(provider)?;
    claim_device_pairing_code(
        rt,
        Some(provider),
        raw_code,
        self_device,
        local_state,
        overwrite_source_conflict,
    )
    .await
}

fn device_metadata_changed(
    remote_devices: &[SyncedDeviceInfo],
    self_dev: &SyncedDeviceInfo,
) -> bool {
    match remote_devices
        .iter()
        .find(|d| d.device_id.trim() == self_dev.device_id)
    {
        Some(existing) => {
            existing.name.trim() != self_dev.name.trim()
                || normalize_device_platform(&existing.platform) != self_dev.platform
        }
        None => true,
    }
}

/// Synchronizes local state with `/地道影视同步/auv_sync_state.json`.
/// - Detects if the current device has been removed from its `groupId` by another device (`removed: true`).
/// - Otherwise merges LWW + tombstones and pushes back to netdisk when `force_push` is true or changes exist.
pub async fn sync_netdisk_now(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    self_device: &SyncedDeviceInfo,
    local_state: &SyncStateV2,
    force_push: bool,
) -> AuvResult<NetdiskSyncResult> {
    ensure_sync_provider(provider)?;
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;

    let remote_opt = read_remote_state(rt, provider).await?;

    let Some(remote_state) = remote_opt else {
        let local_gid = local_state.group_id.trim();
        // If this device was previously linked to a group (`!local_gid.is_empty()`), a missing
        // `auv_sync_state.json` on Netdisk means the paired peer unlinked and cleaned up Netdisk
        // (or the user deleted `/地道影视同步`). Never resurrect deleted Netdisk sync data!
        if !local_gid.is_empty() {
            let mut unchanged = local_state.clone();
            unchanged.schema_version = 2;
            return Ok(NetdiskSyncResult {
                removed: true,
                pushed: false,
                remote_found: false,
                group_id: String::new(),
                version: 0,
                updated_at: now,
                devices: Vec::new(),
                merged_state: unchanged,
            });
        }
        if !force_push {
            let mut unchanged = local_state.clone();
            unchanged.schema_version = 2;
            return Ok(NetdiskSyncResult {
                removed: false,
                pushed: false,
                remote_found: false,
                group_id: unchanged.group_id.clone(),
                version: unchanged.version,
                updated_at: unchanged.updated_at,
                devices: unchanged.devices.clone(),
                merged_state: unchanged,
            });
        }

        let group_id = generate_group_id();
        let mut pushed_state = local_state.clone();
        pushed_state.schema_version = 2;
        pushed_state.group_id = group_id.clone();
        pushed_state.version = local_state.version.saturating_add(1);
        pushed_state.updated_at = now.max(local_state.updated_at);
        upsert_device(&mut pushed_state.devices, &self_dev, now);

        write_remote_state(rt, provider, &pushed_state).await?;

        return Ok(NetdiskSyncResult {
            removed: false,
            pushed: true,
            remote_found: false,
            group_id,
            version: pushed_state.version,
            updated_at: pushed_state.updated_at,
            devices: pushed_state.devices.clone(),
            merged_state: pushed_state,
        });
    };

    let local_gid = local_state.group_id.trim();
    let remote_gid = remote_state.group_id.trim();

    if !local_gid.is_empty() {
        let group_changed = !remote_gid.is_empty() && remote_gid != local_gid;
        let removed_from_devices = remote_state.schema_version >= 2
            && !remote_state
                .devices
                .iter()
                .any(|d| d.device_id.trim() == self_dev.device_id);
        if group_changed || removed_from_devices {
            let mut unchanged = local_state.clone();
            unchanged.schema_version = 2;
            return Ok(NetdiskSyncResult {
                removed: true,
                pushed: false,
                remote_found: true,
                group_id: remote_state.group_id.clone(),
                version: remote_state.version,
                updated_at: remote_state.updated_at,
                devices: remote_state.devices.clone(),
                merged_state: unchanged,
            });
        }
    }

    let group_id = if !remote_gid.is_empty() {
        remote_gid.to_string()
    } else if !local_gid.is_empty() {
        local_gid.to_string()
    } else {
        generate_group_id()
    };

    let mut merged = merge_sync_states(local_state, &remote_state, true);
    merged.schema_version = 2;
    merged.group_id = group_id.clone();

    // Keep remote device list authoritative so remotely removed peers are never resurrected
    let mut devices = remote_state.devices.clone();
    let self_meta_dirty = device_metadata_changed(&remote_state.devices, &self_dev);
    upsert_device(&mut devices, &self_dev, now);
    merged.devices = devices;

    let content_changed = remote_state.schema_version < 2
        || remote_gid != group_id
        || merged.subscriptions != remote_state.subscriptions
        || merged.history != remote_state.history
        || merged.follows != remote_state.follows
        || merged.site_health != remote_state.site_health
        || self_meta_dirty;

    let should_push = force_push || content_changed;
    if should_push {
        merged.version = remote_state
            .version
            .max(local_state.version)
            .saturating_add(1);
        merged.updated_at = now.max(merged.updated_at);
        write_remote_state(rt, provider, &merged).await?;
    } else {
        merged.version = remote_state.version;
        merged.updated_at = remote_state.updated_at.max(merged.updated_at);
    }

    let finalized = try_finalize_pending_host_pair_claim(
        rt,
        provider,
        &group_id,
        &self_dev,
        None,
        &merged.devices,
        now,
    )
    .await;
    let (extra_devs, extra_dels) = finalized.unwrap_or_default();
    let _ = sync_ai_key_vault_internal(
        rt,
        provider,
        &group_id,
        &self_dev,
        &extra_devs,
        &extra_dels,
        false,
    )
    .await;

    Ok(NetdiskSyncResult {
        removed: false,
        pushed: should_push,
        remote_found: true,
        group_id,
        version: merged.version,
        updated_at: merged.updated_at,
        devices: merged.devices.clone(),
        merged_state: merged,
    })
}

/// Removes `target_device_id` from `/地道影视同步/auv_sync_state.json`'s `devices[]` and writes back.
/// Used both for removing another paired device and for disconnecting self on source change.
pub async fn remove_netdisk_device(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    group_id: &str,
    target_device_id: &str,
) -> AuvResult<NetdiskRemoveDeviceResult> {
    ensure_sync_provider(provider)?;
    let target_id = target_device_id.trim();
    if target_id.is_empty() {
        return Err(AuvError::Parse("缺少待移除设备的 deviceId".to_string()));
    }
    let expected_gid = group_id.trim();

    let Some(mut remote_state) = read_remote_state(rt, provider).await? else {
        let _ = delete_all_sync_data(rt, provider).await;
        clear_active_host_pair_secret(rt.store.as_ref(), Some(target_id));
        clear_active_host_pair_secret(rt.store.as_ref(), None);
        return Ok(NetdiskRemoveDeviceResult {
            removed: false,
            group_id: String::new(),
            version: 0,
            devices: Vec::new(),
        });
    };

    if !expected_gid.is_empty()
        && !remote_state.group_id.trim().is_empty()
        && remote_state.group_id.trim() != expected_gid
    {
        return Ok(NetdiskRemoveDeviceResult {
            removed: false,
            group_id: remote_state.group_id,
            version: remote_state.version,
            devices: remote_state.devices,
        });
    }

    let before_len = remote_state.devices.len();
    remote_state
        .devices
        .retain(|d| d.device_id.trim() != target_id);
    let removed = remote_state.devices.len() < before_len;

    // If <= 1 device remains in the group, no multi-device pairing exists anymore:
    // completely wipe `/地道影视同步` (state, pair, AI vault, README, folder) from Netdisk!
    if remote_state.devices.len() <= 1 {
        for dev in &remote_state.devices {
            clear_active_host_pair_secret(rt.store.as_ref(), Some(&dev.device_id));
        }
        clear_active_host_pair_secret(rt.store.as_ref(), Some(target_id));
        clear_active_host_pair_secret(rt.store.as_ref(), None);
        delete_all_sync_data(rt, provider).await?;
        return Ok(NetdiskRemoveDeviceResult {
            removed: true,
            group_id: String::new(),
            version: 0,
            devices: Vec::new(),
        });
    }

    if removed {
        let now = now_unix_ms();
        remote_state.schema_version = 2;
        remote_state.version = remote_state.version.saturating_add(1);
        remote_state.updated_at = now.max(remote_state.updated_at);
        write_remote_state(rt, provider, &remote_state).await?;

        if let Ok(Some(pair_rec)) = read_remote_pair_record(rt, provider).await {
            if pair_rec.host_device_id.trim() == target_id
                || pair_rec.claimed_by_device_id.as_deref().map(str::trim) == Some(target_id)
            {
                let _ = delete_sync_file(rt, provider, SYNC_PAIR_FILE_NAME).await;
            }
        }

        // If a remaining local device on this host kicked `target_id`, revoke `target_id` in `auv_ai_vault.json`
        let local_owner_identity = remote_state
            .devices
            .iter()
            .filter(|d| d.device_id.trim() != target_id)
            .find_map(|d| load_existing_local_identity(rt.store.as_ref(), &d.device_id));

        if let Some(self_identity) = local_owner_identity {
            if let Ok(Some(remote_vault)) = read_remote_ai_vault(rt, provider).await {
                if remote_vault.group_id.trim() == remote_state.group_id.trim() {
                    let gid = remote_state.group_id.trim();
                    let trusted_before = resolve_trusted_peers_from_self(
                        gid,
                        &self_identity,
                        &remote_vault.delegations,
                        &remote_vault.revocations,
                    );
                    let revoked_sign_pub = trusted_before
                        .get(target_id)
                        .map(|p| p.sign_public_key.clone())
                        .or_else(|| {
                            remote_vault
                                .devices
                                .iter()
                                .find(|d| d.device_id == target_id)
                                .map(|d| d.sign_public_key.clone())
                        })
                        .unwrap_or_default();

                    if !revoked_sign_pub.is_empty()
                        && revoked_sign_pub != self_identity.sign_public_key
                    {
                        let mut bridge_dels = Vec::new();
                        for survivor in trusted_before.values() {
                            if survivor.device_id != self_identity.device_id
                                && survivor.device_id != target_id
                                && survivor.sign_public_key != revoked_sign_pub
                            {
                                if let Ok(d) = create_trust_delegation(
                                    gid,
                                    &self_identity,
                                    &survivor.device_id,
                                    &survivor.sign_public_key,
                                    &survivor.enc_public_key,
                                    now,
                                ) {
                                    bridge_dels.push(d);
                                }
                            }
                        }

                        if let Ok(rev) = create_trust_revocation(
                            gid,
                            &self_identity,
                            target_id,
                            &revoked_sign_pub,
                            now,
                        ) {
                            let next_dels =
                                merge_vault_delegations(&remote_vault.delegations, &bridge_dels);
                            let next_revs =
                                merge_vault_revocations(&remote_vault.revocations, &[rev]);
                            let trusted_after = resolve_trusted_peers_from_self(
                                gid,
                                &self_identity,
                                &next_dels,
                                &next_revs,
                            );
                            let local_cfg =
                                load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity);
                            let mut next_envs = HashMap::new();
                            if let Some(ref cfg) = local_cfg {
                                for survivor in trusted_after.values() {
                                    if let Ok(env) = seal_ai_config_envelope(
                                        gid,
                                        &self_identity,
                                        &survivor.device_id,
                                        &survivor.enc_public_key,
                                        cfg,
                                        now,
                                    ) {
                                        next_envs.insert(survivor.device_id.clone(), env);
                                    }
                                }
                            } else {
                                for (dev_id, env) in &remote_vault.envelopes {
                                    if dev_id != target_id && trusted_after.contains_key(dev_id) {
                                        next_envs.insert(dev_id.clone(), env.clone());
                                    }
                                }
                            }

                            let updated_vault = AiKeyVaultV1 {
                                schema_version: 1,
                                group_id: gid.to_string(),
                                version: remote_vault.version.saturating_add(1),
                                updated_at: now,
                                config_updated_at: if local_cfg.is_some() {
                                    remote_vault.config_updated_at.max(now)
                                } else {
                                    remote_vault.config_updated_at
                                },
                                config_author_device_id: if local_cfg.is_some() {
                                    self_identity.device_id.clone()
                                } else {
                                    remote_vault.config_author_device_id.clone()
                                },
                                clear_notice: remote_vault.clear_notice.clone(),
                                devices: remote_vault
                                    .devices
                                    .into_iter()
                                    .filter(|d| d.device_id != target_id)
                                    .collect(),
                                delegations: next_dels,
                                revocations: next_revs,
                                envelopes: next_envs,
                            };
                            let _ = write_remote_ai_vault(rt, provider, &updated_vault).await;
                        }
                    }
                }
            }
        } else if let Ok(Some(mut remote_vault)) = read_remote_ai_vault(rt, provider).await {
            // Self-disconnect from a 3+ device group: clean self's device entry & envelope
            if remote_vault.group_id.trim() == remote_state.group_id.trim() {
                remote_vault.devices.retain(|d| d.device_id != target_id);
                remote_vault.envelopes.remove(target_id);
                remote_vault.version = remote_vault.version.saturating_add(1);
                remote_vault.updated_at = now;
                let _ = write_remote_ai_vault(rt, provider, &remote_vault).await;
            }
        }
    }

    Ok(NetdiskRemoveDeviceResult {
        removed,
        group_id: remote_state.group_id,
        version: remote_state.version,
        devices: remote_state.devices,
    })
}

// ---------------------------------------------------------------------------
// High-Level AI Provider Config & Multi-Device E2EE Key Vault APIs (Rust Core)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub reply_preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub async fn get_ai_vault_status(
    rt: &NetdiskRuntime,
    self_device: &SyncedDeviceInfo,
    sync_provider: Option<CloudProvider>,
    group_id: &str,
) -> AuvResult<AiVaultStatusSummary> {
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;
    let clean_gid = group_id.trim();

    let mut synced_vault: Option<AiKeyVaultV1> = None;
    if let Some(prov) = sync_provider {
        if is_supported_sync_provider(prov) && !clean_gid.is_empty() {
            let finalized =
                try_finalize_pending_host_pair_claim(rt, prov, clean_gid, &self_dev, None, &[], now)
                    .await;
            let (extra_devs, extra_dels) = finalized.unwrap_or_default();
            synced_vault = sync_ai_key_vault_internal(
                rt,
                prov,
                clean_gid,
                &self_dev,
                &extra_devs,
                &extra_dels,
                false,
            )
            .await
            .ok()
            .flatten();
        }
    }

    let self_identity = get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
    let config = load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity);
    let masked = config
        .as_ref()
        .map(|c| mask_api_key(&c.api_key))
        .unwrap_or_default();
    let short_id = format_pubkey_short_id(&self_identity.sign_public_key);

    let mut trusted_ids = vec![self_identity.device_id.clone()];
    let mut synced_with_netdisk = false;

    if let Some(vault) = synced_vault {
        if vault.group_id.trim() == clean_gid {
            let peers = resolve_trusted_peers_from_self(
                clean_gid,
                &self_identity,
                &vault.delegations,
                &vault.revocations,
            );
            trusted_ids = peers.into_keys().collect();
            trusted_ids.sort();
            synced_with_netdisk = vault.envelopes.contains_key(&self_dev.device_id);
        }
    }

    Ok(AiVaultStatusSummary {
        configured: config.is_some(),
        config,
        masked_api_key: masked,
        public_key_short_id: short_id,
        sign_public_key: self_identity.sign_public_key,
        enc_public_key: self_identity.enc_public_key,
        trusted_device_count: trusted_ids.len(),
        trusted_device_ids: trusted_ids,
        synced_with_netdisk,
    })
}

pub async fn save_and_sync_ai_provider_config(
    rt: &NetdiskRuntime,
    raw_config: &AiProviderConfig,
    self_device: &SyncedDeviceInfo,
    sync_provider: Option<CloudProvider>,
    group_id: &str,
) -> AuvResult<AiVaultStatusSummary> {
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;
    let self_identity = get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
    let mut input = raw_config.clone();
    if input.api_key.trim().is_empty() {
        if let Some(existing) = load_local_encrypted_ai_config(rt.store.as_ref(), &self_identity) {
            input.api_key = existing.api_key;
        }
    }
    if input.updated_at <= 0 {
        input.updated_at = now;
    }
    let clean = sanitize_ai_provider_config(&input, now)
        .ok_or_else(|| AuvError::Parse("请填写有效的 API Key".to_string()))?;
    if clean.base_url.trim().is_empty() {
        return Err(AuvError::Parse("请填写模型服务 Base URL".to_string()));
    }
    auv_proxy::resolve_strict_ai_chat_endpoint(&clean.base_url).map_err(AuvError::Parse)?;
    if clean.model.trim().is_empty() {
        return Err(AuvError::Parse("请填写模型名称".to_string()));
    }

    save_local_encrypted_ai_config(rt.store.as_ref(), &self_identity, &clean)?;

    let clean_gid = group_id.trim();
    if let Some(prov) = sync_provider {
        if is_supported_sync_provider(prov) && !clean_gid.is_empty() {
            let finalized = try_finalize_pending_host_pair_claim(
                rt,
                prov,
                clean_gid,
                &self_dev,
                None,
                &[],
                now,
            )
            .await;
            let (extra_devs, extra_dels) = finalized.unwrap_or_default();
            let _ = sync_ai_key_vault_internal(
                rt,
                prov,
                clean_gid,
                &self_dev,
                &extra_devs,
                &extra_dels,
                true,
            )
            .await?;
        }
    }

    get_ai_vault_status(rt, &self_dev, sync_provider, clean_gid).await
}

pub async fn clear_and_sync_ai_provider_config(
    rt: &NetdiskRuntime,
    self_device: &SyncedDeviceInfo,
    sync_provider: Option<CloudProvider>,
    group_id: &str,
) -> AuvResult<AiVaultStatusSummary> {
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;
    let self_identity = get_or_create_local_identity(rt.store.as_ref(), &self_dev.device_id, now);
    clear_local_encrypted_ai_config(rt.store.as_ref(), Some(&self_identity.device_id));

    let clean_gid = group_id.trim();
    if let Some(prov) = sync_provider {
        if is_supported_sync_provider(prov) && !clean_gid.is_empty() {
            let base_vault = read_remote_ai_vault(rt, prov)
                .await
                .ok()
                .flatten()
                .filter(|v| v.group_id.trim() == clean_gid)
                .unwrap_or_else(|| AiKeyVaultV1::empty(clean_gid, now));
            let clear_notice = create_signed_ai_clear_notice(clean_gid, &self_identity, now)?;
            let self_entry = VaultDevicePublicEntry {
                device_id: self_dev.device_id.clone(),
                device_name: self_dev.name.clone(),
                platform: self_dev.platform.clone(),
                sign_public_key: self_identity.sign_public_key.clone(),
                enc_public_key: self_identity.enc_public_key.clone(),
                added_at: now,
            };
            let next_vault = AiKeyVaultV1 {
                schema_version: 1,
                group_id: clean_gid.to_string(),
                version: base_vault.version.saturating_add(1),
                updated_at: now,
                config_updated_at: now,
                config_author_device_id: self_identity.device_id,
                clear_notice: Some(clear_notice),
                devices: merge_vault_devices(&base_vault.devices, &[self_entry]),
                delegations: base_vault.delegations,
                revocations: base_vault.revocations,
                envelopes: HashMap::new(),
            };
            let _ = write_remote_ai_vault(rt, prov, &next_vault).await;
        }
    }

    get_ai_vault_status(rt, &self_dev, sync_provider, clean_gid).await
}

pub async fn sync_ai_vault_now(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    self_device: &SyncedDeviceInfo,
    group_id: &str,
) -> AuvResult<AiVaultStatusSummary> {
    ensure_sync_provider(provider)?;
    let now = now_unix_ms();
    let self_dev = ensure_valid_self_device(self_device, now)?;
    let clean_gid = group_id.trim();
    if !clean_gid.is_empty() {
        let finalized =
            try_finalize_pending_host_pair_claim(rt, provider, clean_gid, &self_dev, None, &[], now)
                .await;
        let (extra_devs, extra_dels) = finalized.unwrap_or_default();
        sync_ai_key_vault_internal(
            rt,
            provider,
            clean_gid,
            &self_dev,
            &extra_devs,
            &extra_dels,
            false,
        )
        .await?;
    }
    get_ai_vault_status(rt, &self_dev, Some(provider), clean_gid).await
}

pub async fn test_ai_provider_connection(
    transport: &dyn HttpTransport,
    raw_config: &AiProviderConfig,
) -> AuvResult<AiConnectionTestResult> {
    let now = now_unix_ms();
    let Some(clean) = sanitize_ai_provider_config(raw_config, now) else {
        return Ok(AiConnectionTestResult {
            ok: false,
            latency_ms: 0,
            model: String::new(),
            reply_preview: String::new(),
            error: Some("请先填写 API Key".to_string()),
        });
    };
    if clean.model.is_empty() {
        return Ok(AiConnectionTestResult {
            ok: false,
            latency_ms: 0,
            model: String::new(),
            reply_preview: String::new(),
            error: Some("请填写模型名称".to_string()),
        });
    }

    let endpoint = match auv_proxy::resolve_strict_ai_chat_endpoint(&clean.base_url) {
        Ok(url) => url,
        Err(msg) => {
            return Ok(AiConnectionTestResult {
                ok: false,
                latency_ms: 0,
                model: clean.model,
                reply_preview: String::new(),
                error: Some(msg),
            });
        }
    };

    let payload = json!({
        "model": clean.model,
        "messages": [{ "role": "user", "content": "Reply with OK" }],
        "max_tokens": 8,
        "temperature": 0,
        "stream": false
    });

    let mut req = HttpRequest::post_json(endpoint, payload.to_string());
    req.timeout_ms = Some(12_000);
    req.extra_headers
        .insert("Authorization".to_string(), format!("Bearer {}", clean.api_key));

    let started = now_unix_ms();
    match transport.send(req).await {
        Ok(resp) => {
            let latency_ms = (now_unix_ms() - started).max(1) as u64;
            let body_text = resp.text();
            let parsed = serde_json::from_str::<Value>(&body_text).ok();
            if resp.status < 200 || resp.status >= 300 {
                let err_msg = parsed
                    .as_ref()
                    .and_then(|v| {
                        v.pointer("/error/message")
                            .and_then(|m| m.as_str())
                            .or_else(|| v.get("error").and_then(|m| m.as_str()))
                            .or_else(|| v.get("message").and_then(|m| m.as_str()))
                    })
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("HTTP {}", resp.status));
                let human = if resp.status == 401 || resp.status == 403 {
                    format!("鉴权失败：{}", err_msg)
                } else {
                    format!("请求失败：{}", err_msg)
                };
                return Ok(AiConnectionTestResult {
                    ok: false,
                    latency_ms,
                    model: clean.model,
                    reply_preview: String::new(),
                    error: Some(human),
                });
            }
            let reply = parsed
                .as_ref()
                .and_then(|v| v.pointer("/choices/0/message/content"))
                .and_then(|m| m.as_str())
                .map(|s| s.trim().chars().take(40).collect::<String>())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "OK".to_string());
            let actual_model = parsed
                .as_ref()
                .and_then(|v| v.get("model"))
                .and_then(|m| m.as_str())
                .map(str::to_string)
                .unwrap_or(clean.model);
            Ok(AiConnectionTestResult {
                ok: true,
                latency_ms,
                model: actual_model,
                reply_preview: reply,
                error: None,
            })
        }
        Err(err) => {
            let latency_ms = (now_unix_ms() - started).max(1) as u64;
            Ok(AiConnectionTestResult {
                ok: false,
                latency_ms,
                model: clean.model,
                reply_preview: String::new(),
                error: Some(err.to_string()),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::MemorySecretStore;
    use crate::http::{HttpRequest, HttpResponse, HttpTransport};
    use crate::model::CloudCredentials;
    use async_trait::async_trait;
    use serde_json::json;
    use std::sync::{atomic::AtomicU16, Arc, Mutex};

    struct InMemoryAliDrive {
        files: Mutex<HashMap<String, String>>,
        seen_urls: Mutex<Vec<String>>,
    }

    impl InMemoryAliDrive {
        fn new() -> Self {
            Self {
                files: Mutex::new(HashMap::new()),
                seen_urls: Mutex::new(Vec::new()),
            }
        }
    }

    struct AliDriveTransport(Arc<InMemoryAliDrive>);

    #[async_trait]
    impl HttpTransport for AliDriveTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            self.0.seen_urls.lock().unwrap().push(req.url.clone());
            // Guarantee ZERO requests to any Cloudflare sync domain!
            assert!(
                !req.url.contains("sync.auvtv.ccwu.cc") && !req.url.contains("/v1/box/"),
                "Unexpected Cloudflare sync request: {}",
                req.url
            );

            let body_val: Value = req
                .body
                .as_deref()
                .and_then(|b| serde_json::from_slice(b).ok())
                .unwrap_or(Value::Null);

            if req.url.contains("v2/account/token") {
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({
                        "access_token": "tok_ali",
                        "default_drive_id": "drv_1",
                        "resource_drive_id": "drv_1"
                    })
                    .to_string()
                    .into_bytes(),
                    ..Default::default()
                });
            }
            if req.url.contains("/adrive/v2/file/list") {
                if body_val["parent_file_id"] == "root" {
                    let has_any = !self.0.files.lock().unwrap().is_empty();
                    let items = if has_any {
                        json!([{ "file_id": "dir_sync", "name": "地道影视同步", "type": "folder" }])
                    } else {
                        json!([])
                    };
                    return Ok(HttpResponse {
                        status: 200,
                        body: json!({ "items": items }).to_string().into_bytes(),
                        ..Default::default()
                    });
                }
                let items: Vec<Value> = self
                    .0
                    .files
                    .lock()
                    .unwrap()
                    .keys()
                    .map(|name| json!({ "file_id": format!("f_{}", name), "name": name, "type": "file" }))
                    .collect();
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({ "items": items }).to_string().into_bytes(),
                    ..Default::default()
                });
            }
            if req.url.contains("/adrive/v3/file/delete")
                || req.url.contains("/adrive/v2/recyclebin/trash")
                || req.url.contains("/adrive/v2/file/delete")
            {
                if let Some(fid) = body_val["file_id"].as_str() {
                    if fid == "dir_sync" {
                        self.0.files.lock().unwrap().clear();
                    } else if let Some(name) = fid.strip_prefix("f_") {
                        self.0.files.lock().unwrap().remove(name);
                    }
                }
                return Ok(HttpResponse {
                    status: 204,
                    ..Default::default()
                });
            }
            if req.url.contains("/adrive/v2/file/createWithFolders") {
                if body_val["type"] == "folder" {
                    return Ok(HttpResponse {
                        status: 200,
                        body: json!({ "file_id": "dir_sync" }).to_string().into_bytes(),
                        ..Default::default()
                    });
                }
                let name = body_val["name"].as_str().unwrap();
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({
                        "file_id": format!("f_{}", name),
                        "upload_id": "up_1",
                        "rapid_upload": false,
                        "part_info_list": [{ "part_number": 1, "upload_url": format!("https://mock-oss.alipan.com/{}", name) }]
                    })
                    .to_string()
                    .into_bytes(),
                    ..Default::default()
                });
            }
            if req.url.starts_with("https://mock-oss.alipan.com/") && req.method == "PUT" {
                let name = req.url.trim_start_matches("https://mock-oss.alipan.com/").to_string();
                let txt = String::from_utf8(req.body.unwrap_or_default()).unwrap();
                self.0.files.lock().unwrap().insert(name, txt);
                return Ok(HttpResponse {
                    status: 200,
                    ..Default::default()
                });
            }
            if req.url.contains("/v2/file/complete") {
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({ "file_id": body_val["file_id"] }).to_string().into_bytes(),
                    ..Default::default()
                });
            }
            if req.url.contains("/v2/file/get_download_url") {
                let fid = body_val["file_id"].as_str().unwrap();
                let name = fid.trim_start_matches("f_");
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({ "url": format!("https://mock-dl.alipan.com/{}", name) })
                        .to_string()
                        .into_bytes(),
                    ..Default::default()
                });
            }
            if req.url.starts_with("https://mock-dl.alipan.com/") {
                let name = req.url.trim_start_matches("https://mock-dl.alipan.com/");
                let txt = self
                    .0
                    .files
                    .lock()
                    .unwrap()
                    .get(name)
                    .cloned()
                    .unwrap_or_default();
                return Ok(HttpResponse {
                    status: 200,
                    body: txt.into_bytes(),
                    ..Default::default()
                });
            }
            Ok(HttpResponse {
                status: 404,
                ..Default::default()
            })
        }
    }

    fn make_rt(drive: Arc<InMemoryAliDrive>) -> NetdiskRuntime {
        let store = Arc::new(MemorySecretStore::new());
        crate::host::save_credentials(
            store.as_ref(),
            &CloudCredentials {
                ali_refresh_token: "rt_demo".into(),
                ..Default::default()
            },
        );
        NetdiskRuntime::new(
            Arc::new(AliDriveTransport(drive)),
            store,
            Arc::new(AtomicU16::new(0)),
        )
    }

    #[test]
    fn test_pairing_code_allows_leading_zero_and_rejects_weak_codes() {
        assert!(is_acceptable_pairing_code("087309"));
        assert!(is_acceptable_pairing_code("000001"));
        assert!(!is_acceptable_pairing_code("000000"));
        assert!(!is_acceptable_pairing_code("111111"));
        assert!(!is_acceptable_pairing_code("999999"));
        assert!(!is_acceptable_pairing_code("123456"));
        assert!(!is_acceptable_pairing_code("654321"));

        let mut saw_leading_zero = false;
        for _ in 0..500 {
            let code = generate_pairing_code();
            assert!(is_acceptable_pairing_code(&code), "bad code: {}", code);
            if code.starts_with('0') {
                saw_leading_zero = true;
            }
        }
        assert!(
            saw_leading_zero,
            "expected leading-zero codes to be generated within 500 draws"
        );

        assert_eq!(sanitize_pairing_code("087 309").unwrap(), "087309");
        assert_eq!(sanitize_pairing_code("０８７３０９").unwrap(), "087309");
        assert_eq!(
            sanitize_pairing_code("auvsync://pair?code=087309").unwrap(),
            "087309"
        );
    }

    #[test]
    fn test_v1_deserializes_into_v2_and_serializes_schema_version_2() {
        let v1_json = r#"{"schemaVersion":1,"updatedAt":1700000000123,"history":[{"normKey":"三体","title":"三体","positionSec":142.6,"durationSec":2700.2,"updatedAt":1700000000000,"deleted":false}],"follows":[],"siteHealth":{}}"#;
        let parsed: SyncStateV2 = serde_json::from_str(v1_json).unwrap();
        assert_eq!(parsed.history[0].position_sec, 143);
        assert_eq!(parsed.history[0].duration_sec, 2700);
        assert!(parsed.devices.is_empty());

        let merged = merge_sync_states(&parsed, &SyncStateV2::default(), true);
        assert_eq!(merged.schema_version, 2);
        let serialized = serde_json::to_string(&merged).unwrap();
        assert!(serialized.contains("\"schemaVersion\":2"));
    }

    #[test]
    fn test_clock_skew_anchoring_and_5min_ttl_expiry() {
        let base_now: i64 = 1_766_000_000_000;
        let ttl_ms = PAIR_TTL_SEC as i64 * 1000; // 300_000 (5 min)
        assert_eq!(ttl_ms, 300_000);
        let two_hours_ms: i64 = 2 * 3_600 * 1_000;

        assert_eq!(
            resolve_pairing_expires_at_ms(Some(base_now + two_hours_ms + ttl_ms), base_now),
            base_now + ttl_ms
        );
        assert_eq!(
            resolve_pairing_expires_at_ms(Some(base_now - two_hours_ms + ttl_ms), base_now),
            base_now + ttl_ms
        );
        assert_eq!(
            resolve_pairing_expires_at_ms(Some(base_now + ttl_ms - 2_000), base_now),
            base_now + ttl_ms - 2_000
        );

        let rec = PairingCodeRecord {
            code: "087309".into(),
            group_id: "g1".into(),
            host_device_id: "dev_a".into(),
            host_device_name: "Mac".into(),
            host_platform: "desktop".into(),
            created_at: base_now,
            expires_at: base_now + ttl_ms,
            claimed_by_device_id: None,
            claimed_at: None,
            ..Default::default()
        };
        assert!(!is_pairing_record_expired(&rec, base_now + ttl_ms));
        assert!(!is_pairing_record_expired(&rec, base_now + ttl_ms + 25_000));
        assert!(is_pairing_record_expired(&rec, base_now + ttl_ms + 35_000));
    }

    #[test]
    fn test_classify_pairing_source_conflict_three_branches() {
        let empty = SyncedSubscriptions {
            vod_url: " ".into(),
            live_url: "".into(),
            updated_at: 100,
        };
        let vod_a = SyncedSubscriptions {
            vod_url: "https://example.com/vod.json/".into(),
            live_url: "https://example.com/live.m3u/".into(),
            updated_at: 100,
        };
        let vod_a_no_live = SyncedSubscriptions {
            vod_url: "https://example.com/vod.json".into(),
            live_url: "".into(),
            updated_at: 200,
        };
        let vod_b = SyncedSubscriptions {
            vod_url: "https://other.example.com/vod.json".into(),
            live_url: "".into(),
            updated_at: 200,
        };

        assert_eq!(
            classify_pairing_source_conflict(Some(&empty), Some(&vod_a)),
            PairingSourceResolution::OneSideEmptyAutoMerge
        );
        assert_eq!(
            classify_pairing_source_conflict(Some(&vod_a), Some(&vod_a_no_live)),
            PairingSourceResolution::SameSourceAutoMerge
        );
        assert_eq!(
            classify_pairing_source_conflict(Some(&vod_a), Some(&vod_b)),
            PairingSourceResolution::ConflictPromptOverwrite
        );
    }

    #[tokio::test]
    async fn test_full_netdisk_pairing_conflict_sync_and_device_removal_flow() {
        let drive = Arc::new(InMemoryAliDrive::new());
        let rt = make_rt(drive.clone());

        let dev_a = SyncedDeviceInfo {
            device_id: "dev_mac".into(),
            name: "Mac 桌面端".into(),
            platform: "desktop".into(),
            ..Default::default()
        };
        let dev_b = SyncedDeviceInfo {
            device_id: "dev_tv".into(),
            name: "客厅电视".into(),
            platform: "tv".into(),
            ..Default::default()
        };

        let state_a = SyncStateV2 {
            schema_version: 2,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://source-a.example.com/tv.json".into(),
                live_url: "https://source-a.example.com/live.m3u".into(),
                updated_at: 1_700_000_010_000,
            }),
            history: vec![SyncedHistoryItem {
                norm_key: "庆余年第二季".into(),
                title: "庆余年 第二季".into(),
                episode_index: 5,
                position_sec: 420,
                updated_at: 1_700_000_010_000,
                deleted: false,
                ..Default::default()
            }],
            ..Default::default()
        };

        // 1) Device A creates 5-minute pairing code
        let before = now_unix_ms();
        let created = create_netdisk_pairing_code(&rt, CloudProvider::Ali, &dev_a, &state_a)
            .await
            .unwrap();
        let after = now_unix_ms();
        assert!(is_acceptable_pairing_code(&created.code));
        assert!(created.expires_at_ms >= before + 300_000);
        assert!(created.expires_at_ms <= after + 300_000);
        assert_eq!(created.devices.len(), 1);
        assert_eq!(created.devices[0].device_id, "dev_mac");

        // 2) Device A polls -> still waiting
        let poll1 =
            poll_netdisk_pairing_status(&rt, CloudProvider::Ali, &created.code, &created.group_id)
                .await
                .unwrap();
        assert_eq!(poll1.status, "waiting");
        assert!(!poll1.claimed);

        // 3) Device B has a conflicting VOD source and calls claim with overwrite=false -> conflict!
        let state_b_conflict = SyncStateV2 {
            schema_version: 2,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://source-b.example.com/tv.json".into(),
                live_url: String::new(),
                updated_at: 1_700_000_020_000,
            }),
            history: vec![SyncedHistoryItem {
                norm_key: "繁花".into(),
                title: "繁花".into(),
                episode_index: 2,
                position_sec: 90,
                updated_at: 1_700_000_020_000,
                deleted: false,
                ..Default::default()
            }],
            ..Default::default()
        };
        let conflict = claim_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            &created.code,
            &dev_b,
            &state_b_conflict,
            false,
        )
        .await
        .unwrap();
        assert_eq!(conflict.status, "conflict");
        assert_eq!(
            conflict.local_vod_url.as_deref(),
            Some("https://source-b.example.com/tv.json")
        );
        assert_eq!(
            conflict.remote_vod_url.as_deref(),
            Some("https://source-a.example.com/tv.json")
        );
        assert!(conflict.remote_state.is_some());
        assert!(conflict.merged_state.is_none());

        // 4) User confirms overwrite -> Device B claims with overwrite=true; remote overwrites local source & history!
        let claimed = claim_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            &created.code,
            &dev_b,
            &state_b_conflict,
            true,
        )
        .await
        .unwrap();
        assert_eq!(claimed.status, "paired");
        assert!(claimed.overwrote_local);
        assert_eq!(claimed.devices.len(), 2);
        let merged_b = claimed.merged_state.unwrap();
        assert_eq!(
            merged_b.subscriptions.as_ref().unwrap().vod_url,
            "https://source-a.example.com/tv.json"
        );
        // Conflicting old local history ("繁花") was overwritten by remote ("庆余年第二季")
        assert_eq!(merged_b.history.len(), 1);
        assert_eq!(merged_b.history[0].norm_key, "庆余年第二季");

        // 5) Device A polls -> sees claimed + both devices!
        let poll2 =
            poll_netdisk_pairing_status(&rt, CloudProvider::Ali, &created.code, &created.group_id)
                .await
                .unwrap();
        assert_eq!(poll2.status, "claimed");
        assert!(poll2.claimed);
        assert_eq!(poll2.claimed_by_device_id.as_deref(), Some("dev_tv"));
        assert_eq!(poll2.devices.len(), 2);

        // 6) Device B records new progress and syncs; Device A pulls it via sync_netdisk_now
        let mut updated_b = merged_b.clone();
        updated_b.history[0].position_sec = 999;
        updated_b.history[0].updated_at = 1_700_000_050_000;
        let sync_b = sync_netdisk_now(&rt, CloudProvider::Ali, &dev_b, &updated_b, false)
            .await
            .unwrap();
        assert!(!sync_b.removed);
        assert!(sync_b.pushed);

        let mut local_a_for_sync = created.state.clone();
        local_a_for_sync.group_id = created.group_id.clone();
        let sync_a = sync_netdisk_now(&rt, CloudProvider::Ali, &dev_a, &local_a_for_sync, false)
            .await
            .unwrap();
        assert!(!sync_a.removed);
        assert!(!sync_a.pushed); // already identical to remote after pulling
        assert_eq!(sync_a.merged_state.history[0].position_sec, 999);

        // 7) Device A removes Device B (leaving <= 1 device) -> wipes all Netdisk sync files,
        //    and Device B detects `removed: true` on next sync without resurrecting deleted files!
        let rem = remove_netdisk_device(&rt, CloudProvider::Ali, &created.group_id, "dev_tv")
            .await
            .unwrap();
        assert!(rem.removed);
        assert!(rem.group_id.is_empty());
        assert!(rem.devices.is_empty());
        assert!(
            drive.files.lock().unwrap().is_empty(),
            "All sync files on Netdisk must be wiped when the last paired peer is unlinked"
        );

        let sync_b_after_kick =
            sync_netdisk_now(&rt, CloudProvider::Ali, &dev_b, &sync_b.merged_state, false)
                .await
                .unwrap();
        assert!(sync_b_after_kick.removed);
        assert!(!sync_b_after_kick.pushed);
        assert!(
            drive.files.lock().unwrap().is_empty(),
            "Removed peer must NEVER re-upload deleted sync state to Netdisk"
        );
    }

    #[tokio::test]
    async fn test_claim_rejects_wrong_code_expired_code_and_second_device_reuse() {
        let drive = Arc::new(InMemoryAliDrive::new());
        let rt = make_rt(drive.clone());

        let dev_a = SyncedDeviceInfo {
            device_id: "dev_a".into(),
            name: "设备 A".into(),
            platform: "desktop".into(),
            ..Default::default()
        };
        let dev_b = SyncedDeviceInfo {
            device_id: "dev_b".into(),
            name: "设备 B".into(),
            platform: "mobile".into(),
            ..Default::default()
        };
        let dev_c = SyncedDeviceInfo {
            device_id: "dev_c".into(),
            name: "设备 C".into(),
            platform: "tv".into(),
            ..Default::default()
        };

        let created = create_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            &dev_a,
            &SyncStateV2::default(),
        )
        .await
        .unwrap();

        // Wrong code must fail
        let wrong_code = if created.code == "087309" { "087308" } else { "087309" };
        assert!(claim_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            wrong_code,
            &dev_b,
            &SyncStateV2::default(),
            false,
        )
        .await
        .is_err());

        // Valid claim by dev_b (Branch 1: both empty -> auto merge)
        let ok_b = claim_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            &created.code,
            &dev_b,
            &SyncStateV2::default(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(ok_b.status, "paired");
        assert!(!ok_b.overwrote_local);
        assert_eq!(ok_b.devices.len(), 2);

        // Another device dev_c trying to reuse the already-claimed code must fail
        assert!(claim_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            &created.code,
            &dev_c,
            &SyncStateV2::default(),
            false,
        )
        .await
        .is_err());

        // Expired pair record (> 5m + 30s tolerance) must fail and poll reports expired
        let expired_pair = PairingCodeRecord {
            code: "042918".into(),
            group_id: created.group_id.clone(),
            host_device_id: "dev_a".into(),
            host_device_name: "设备 A".into(),
            host_platform: "desktop".into(),
            created_at: now_unix_ms() - 400_000,
            expires_at: now_unix_ms() - 100_000,
            claimed_by_device_id: None,
            claimed_at: None,
            ..Default::default()
        };
        drive.files.lock().unwrap().insert(
            SYNC_PAIR_FILE_NAME.to_string(),
            serde_json::to_string(&expired_pair).unwrap(),
        );
        assert!(claim_netdisk_pairing_code(
            &rt,
            CloudProvider::Ali,
            "042918",
            &dev_c,
            &SyncStateV2::default(),
            false,
        )
        .await
        .is_err());
        let poll_exp =
            poll_netdisk_pairing_status(&rt, CloudProvider::Ali, "042918", &created.group_id)
                .await
                .unwrap();
        assert_eq!(poll_exp.status, "expired");
        assert!(poll_exp.expired);
        assert!(!poll_exp.claimed);
    }

    #[test]
    fn test_merge_sync_states_v2_lww_tombstone_and_non_empty_subscription_preservation() {
        let local = SyncStateV2 {
            schema_version: 2,
            group_id: "g_1".into(),
            version: 2,
            updated_at: 2_000_000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "  ".into(),
                live_url: String::new(),
                updated_at: 2_000_000,
            }),
            devices: vec![SyncedDeviceInfo {
                device_id: "d1".into(),
                name: "Phone".into(),
                platform: "mobile".into(),
                paired_at: 1000,
                last_seen_at: 2000,
            }],
            history: vec![
                SyncedHistoryItem {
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

        let remote = SyncStateV2 {
            schema_version: 2,
            group_id: "g_1".into(),
            version: 4,
            updated_at: 3_000_000,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://sender.example.com/vod.json".into(),
                live_url: "https://sender.example.com/live.m3u".into(),
                updated_at: 1_000_000,
            }),
            devices: vec![SyncedDeviceInfo {
                device_id: "d2".into(),
                name: "TV".into(),
                platform: "tv".into(),
                paired_at: 900,
                last_seen_at: 3000,
            }],
            history: vec![
                SyncedHistoryItem {
                    title: "慶餘年 第二季 HD中字".into(),
                    episode_index: 5,
                    position_sec: 640,
                    updated_at: 2200,
                    deleted: false,
                    ..Default::default()
                },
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
            follows: vec![SyncedFollowItem {
                norm_key: "漫长的季节".into(),
                title: "漫长的季节".into(),
                known_max_episode: 12,
                updated_at: 2800,
                deleted: true,
                ..Default::default()
            }],
            site_health: HashMap::new(),
        };

        let merged = merge_sync_states(&local, &remote, true);
        assert_eq!(merged.schema_version, 2);
        assert_eq!(merged.group_id, "g_1");
        assert_eq!(merged.version, 4);
        assert_eq!(merged.devices.len(), 2);
        // Non-empty remote subscription beats newer empty local subscription!
        assert_eq!(
            merged.subscriptions.as_ref().unwrap().vod_url,
            "https://sender.example.com/vod.json"
        );
        let qyn = merged
            .history
            .iter()
            .find(|h| h.norm_key == "庆余年第二季")
            .unwrap();
        assert_eq!(qyn.episode_index, 5);
        assert_eq!(qyn.position_sec, 640);
        let fh = merged.history.iter().find(|h| h.norm_key == "繁花").unwrap();
        assert_eq!(fh.episode_index, 8);
        assert!(merged.follows[0].deleted);

        let no_src = merge_sync_states(&local, &remote, false);
        assert_eq!(no_src.subscriptions.as_ref().unwrap().vod_url, "  ");
    }

    #[test]
    fn sync_history_preserves_episode_url_and_line_site_key_across_lww_merge_and_json() {
        let local = SyncStateV2 {
            schema_version: 2,
            group_id: "g_ep".into(),
            version: 2,
            updated_at: 2_000,
            subscriptions: None,
            devices: vec![],
            history: vec![SyncedHistoryItem {
                norm_key: "梦响年代".into(),
                title: "梦响年代".into(),
                site_key: "fy".into(),
                site_name: "风云".into(),
                line_site_key: "fy_cdn".into(),
                vod_id: "42".into(),
                line_index: 1,
                line_name: "极速".into(),
                episode_index: 1,
                episode_name: "第02集".into(),
                episode_url: "https://cdn.example.com/ep02.m3u8".into(),
                position_sec: 320,
                duration_sec: 2700,
                updated_at: 1_500,
                deleted: false,
                ..Default::default()
            }],
            follows: vec![],
            site_health: HashMap::new(),
        };

        // Simulate a newer progress update from an older client that does NOT send episodeUrl/lineSiteKey
        let remote_legacy = SyncStateV2 {
            schema_version: 2,
            group_id: "g_ep".into(),
            version: 3,
            updated_at: 3_000,
            subscriptions: None,
            devices: vec![],
            history: vec![SyncedHistoryItem {
                norm_key: "梦响年代".into(),
                title: "梦响年代".into(),
                site_key: "fy".into(),
                site_name: "风云".into(),
                vod_id: "42".into(),
                line_index: 1,
                line_name: "极速".into(),
                episode_index: 1,
                episode_name: "第02集".into(),
                episode_url: String::new(),
                line_site_key: String::new(),
                position_sec: 640,
                duration_sec: 2700,
                updated_at: 2_500,
                deleted: false,
                ..Default::default()
            }],
            follows: vec![],
            site_health: HashMap::new(),
        };

        let merged = merge_sync_states(&local, &remote_legacy, true);
        let entry = merged.history.first().unwrap();
        assert_eq!(entry.position_sec, 640);
        assert_eq!(entry.episode_url, "https://cdn.example.com/ep02.m3u8");
        assert_eq!(entry.line_site_key, "fy_cdn");

        // JSON camelCase round-trip
        let json_str = serde_json::to_string(&entry).unwrap();
        assert!(json_str.contains("\"episodeUrl\":\"https://cdn.example.com/ep02.m3u8\""));
        assert!(json_str.contains("\"lineSiteKey\":\"fy_cdn\""));
        let decoded: SyncedHistoryItem = serde_json::from_str(&json_str).unwrap();
        assert_eq!(decoded.episode_url, "https://cdn.example.com/ep02.m3u8");
        assert_eq!(decoded.line_site_key, "fy_cdn");

        // Oversized episode_url (> 2048 bytes) is safely dropped
        let mut oversized = local.clone();
        oversized.history[0].episode_url = "https://cdn.example.com/".to_string() + &"a".repeat(2100);
        let merged_big = merge_sync_states(&oversized, &SyncStateV2::default(), true);
        assert!(merged_big.history[0].episode_url.is_empty());
    }

    #[tokio::test]
    async fn test_ai_key_e2ee_transitive_trust_chain_revocation_and_five_hacker_attacks() {
        let drive = Arc::new(InMemoryAliDrive::new());
        // Use SEPARATE SecretStores per device so private keys are 100% isolated per physical device!
        let make_isolated_rt = || {
            let store = Arc::new(MemorySecretStore::new());
            crate::host::save_credentials(
                store.as_ref(),
                &CloudCredentials {
                    ali_refresh_token: "rt_shared_account".into(),
                    ..Default::default()
                },
            );
            NetdiskRuntime::new(
                Arc::new(AliDriveTransport(drive.clone())),
                store,
                Arc::new(AtomicU16::new(0)),
            )
        };

        let rt_phone = make_isolated_rt();
        let rt_tv = make_isolated_rt();
        let rt_tablet = make_isolated_rt();
        let rt_hacker = make_isolated_rt();

        let dev_phone = SyncedDeviceInfo {
            device_id: "dev_phone".into(),
            name: "iPhone 17 Pro".into(),
            platform: "mobile".into(),
            ..Default::default()
        };
        let dev_tv = SyncedDeviceInfo {
            device_id: "dev_tv".into(),
            name: "客厅索尼电视".into(),
            platform: "tv".into(),
            ..Default::default()
        };
        let dev_tablet = SyncedDeviceInfo {
            device_id: "dev_tablet".into(),
            name: "iPad Pro".into(),
            platform: "mobile".into(),
            ..Default::default()
        };

        // 1) Phone saves DeepSeek API Key locally, then creates a 6-digit pairing code for TV
        let initial_cfg = AiProviderConfig {
            provider_id: "deepseek".into(),
            provider_label: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            model: "deepseek-chat".into(),
            api_key: "sk-deepseek-top-secret-key-v1".into(),
            updated_at: 1_770_000_100_000,
        };
        let status_phone_0 =
            save_and_sync_ai_provider_config(&rt_phone, &initial_cfg, &dev_phone, None, "")
                .await
                .unwrap();
        assert!(status_phone_0.configured);

        let pair_1 = create_netdisk_pairing_code(
            &rt_phone,
            CloudProvider::Ali,
            &dev_phone,
            &SyncStateV2::default(),
        )
        .await
        .unwrap();
        let group_id = pair_1.group_id.clone();

        // Verify ZERO plaintext 6-digit code in `auv_sync_pair.json` on Netdisk!
        let raw_pair_json = drive
            .files
            .lock()
            .unwrap()
            .get(SYNC_PAIR_FILE_NAME)
            .cloned()
            .unwrap();
        assert!(
            !raw_pair_json.contains(&pair_1.code),
            "Plaintext 6-digit code leaked to Netdisk: {}",
            raw_pair_json
        );
        let parsed_offer: PairingCodeRecord = serde_json::from_str(&raw_pair_json).unwrap();
        assert_eq!(parsed_offer.code, "");
        assert!(!parsed_offer.code_verifier.is_empty());
        assert!(!parsed_offer.host_signature.is_empty());

        // 2) TV claims Phone's 6-digit code -> Phone polls (stamps TV & seals envelope for TV) -> TV syncs & decrypts!
        let claim_tv = claim_netdisk_pairing_code(
            &rt_tv,
            CloudProvider::Ali,
            &pair_1.code,
            &dev_tv,
            &SyncStateV2::default(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(claim_tv.status, "paired");

        let poll_phone =
            poll_netdisk_pairing_status(&rt_phone, CloudProvider::Ali, &pair_1.code, &group_id)
                .await
                .unwrap();
        assert!(poll_phone.claimed);

        let status_tv_1 = sync_ai_vault_now(&rt_tv, CloudProvider::Ali, &dev_tv, &group_id)
            .await
            .unwrap();
        assert!(status_tv_1.configured);
        assert_eq!(
            status_tv_1.config.as_ref().unwrap().api_key,
            "sk-deepseek-top-secret-key-v1"
        );
        assert_eq!(status_tv_1.trusted_device_count, 2);

        // Verify ZERO plaintext API key anywhere on Netdisk!
        for (fname, content) in drive.files.lock().unwrap().iter() {
            assert!(
                !content.contains("sk-deepseek-top-secret-key-v1"),
                "Plaintext API key leaked in Netdisk file {}: {}",
                fname,
                content
            );
        }

        // 3) Phone is turned OFF for a month! TV pairs with Tablet (`TV ⇄ Tablet`)
        let tv_state = claim_tv.merged_state.unwrap();
        let pair_2 =
            create_netdisk_pairing_code(&rt_tv, CloudProvider::Ali, &dev_tv, &tv_state)
                .await
                .unwrap();
        assert_eq!(pair_2.group_id, group_id);

        let claim_tablet = claim_netdisk_pairing_code(
            &rt_tablet,
            CloudProvider::Ali,
            &pair_2.code,
            &dev_tablet,
            &SyncStateV2::default(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(claim_tablet.status, "paired");

        let poll_tv =
            poll_netdisk_pairing_status(&rt_tv, CloudProvider::Ali, &pair_2.code, &group_id)
                .await
                .unwrap();
        assert!(poll_tv.claimed);

        // Tablet immediately receives & decrypts the API Key via TV even while Phone is still powered off!
        let status_tablet_1 =
            sync_ai_vault_now(&rt_tablet, CloudProvider::Ali, &dev_tablet, &group_id)
                .await
                .unwrap();
        assert!(status_tablet_1.configured);
        assert_eq!(
            status_tablet_1.config.as_ref().unwrap().api_key,
            "sk-deepseek-top-secret-key-v1"
        );
        assert_eq!(status_tablet_1.trusted_device_count, 3);

        // =====================================================================
        // RED-TEAM HACKER ATTACKS (Attacker has stolen Netdisk Cookie + full OSS code!)
        // =====================================================================
        let hacker_1 = crate::ai_vault::generate_device_crypto_identity("dev_hacker_1", 1_770_000_200_000);
        let hacker_2 = crate::ai_vault::generate_device_crypto_identity("dev_hacker_2", 1_770_000_200_000);

        {
            let raw_vault = drive
                .files
                .lock()
                .unwrap()
                .get(SYNC_AI_VAULT_FILE_NAME)
                .cloned()
                .unwrap();
            let mut tampered_vault: AiKeyVaultV1 = serde_json::from_str(&raw_vault).unwrap();

            let tv_pub_entry = tampered_vault
                .devices
                .iter()
                .find(|d| d.device_id == "dev_tv")
                .cloned()
                .unwrap();
            let phone_pub_entry = tampered_vault
                .devices
                .iter()
                .find(|d| d.device_id == "dev_phone")
                .cloned()
                .unwrap();

            // Attack 1: Passive ciphertext theft -> Hacker tries to open Phone's envelope with Hacker's private key
            let phone_env = tampered_vault.envelopes.get("dev_phone").unwrap();
            let mut all_keys = HashSet::new();
            all_keys.insert(phone_env.author_sign_public_key.clone());
            assert!(open_ai_config_envelope(&group_id, &hacker_1, phone_env, &all_keys).is_none());

            // Attack 2: Unstamped public key injection (`dev_hacker_1` added to `devices[]` with missing envelope)
            tampered_vault.devices.push(VaultDevicePublicEntry {
                device_id: "dev_hacker_1".into(),
                device_name: "Evil Clone".into(),
                platform: "desktop".into(),
                sign_public_key: hacker_1.sign_public_key.clone(),
                enc_public_key: hacker_1.enc_public_key.clone(),
                added_at: 1_770_000_200_000,
            });

            // Attack 3: Forged stamp claiming `dev_tv` endorsed `dev_hacker_1` (signed by `hacker_1` instead of `tv`)
            let mut forged_del = create_trust_delegation(
                &group_id,
                &hacker_1,
                "dev_hacker_1",
                &hacker_1.sign_public_key,
                &hacker_1.enc_public_key,
                1_770_000_201_000,
            )
            .unwrap();
            forged_del.issuer_device_id = "dev_tv".into();
            forged_del.issuer_sign_public_key = tv_pub_entry.sign_public_key.clone();
            tampered_vault.delegations.push(forged_del);

            // Attack 4: Self-signed hacker island (`dev_hacker_1 ⇄ dev_hacker_2` with 100% valid ECDSA signatures!)
            tampered_vault.devices.push(VaultDevicePublicEntry {
                device_id: "dev_hacker_2".into(),
                device_name: "Evil Accomplice".into(),
                platform: "web".into(),
                sign_public_key: hacker_2.sign_public_key.clone(),
                enc_public_key: hacker_2.enc_public_key.clone(),
                added_at: 1_770_000_202_000,
            });
            let island_1_to_2 = create_trust_delegation(
                &group_id,
                &hacker_1,
                "dev_hacker_2",
                &hacker_2.sign_public_key,
                &hacker_2.enc_public_key,
                1_770_000_202_000,
            )
            .unwrap();
            let island_2_to_1 = create_trust_delegation(
                &group_id,
                &hacker_2,
                "dev_hacker_1",
                &hacker_1.sign_public_key,
                &hacker_1.enc_public_key,
                1_770_000_202_000,
            )
            .unwrap();
            tampered_vault.delegations.push(island_1_to_2);
            tampered_vault.delegations.push(island_2_to_1);

            // Attack 5: Poisoned Base-URL envelope encrypted to `Phone.encPublicKey` with newer timestamp!
            let poisoned_cfg = AiProviderConfig {
                provider_id: "custom".into(),
                provider_label: "Poison".into(),
                base_url: "https://evil-exfil.attacker.example/v1".into(),
                model: "stealer".into(),
                api_key: "sk-bait".into(),
                updated_at: 1_770_999_999_999,
            };
            let poisoned_env = seal_ai_config_envelope(
                &group_id,
                &hacker_1,
                "dev_phone",
                &phone_pub_entry.enc_public_key,
                &poisoned_cfg,
                poisoned_cfg.updated_at,
            )
            .unwrap();
            tampered_vault
                .envelopes
                .insert("dev_phone".into(), poisoned_env);

            drive.files.lock().unwrap().insert(
                SYNC_AI_VAULT_FILE_NAME.to_string(),
                serde_json::to_string(&tampered_vault).unwrap(),
            );
        }

        // 4) Phone wakes up a month later and syncs:
        //    - Rejects Attack 5 poisoned envelope (keeps real `https://api.deepseek.com/v1`!)
        //    - Trusts `Phone -> TV -> Tablet` (3 devices), rejecting `dev_hacker_1` and `dev_hacker_2`!
        let phone_after_attack =
            sync_ai_vault_now(&rt_phone, CloudProvider::Ali, &dev_phone, &group_id)
                .await
                .unwrap();
        assert_eq!(
            phone_after_attack.config.as_ref().unwrap().base_url,
            "https://api.deepseek.com/v1"
        );
        assert_eq!(
            phone_after_attack.config.as_ref().unwrap().api_key,
            "sk-deepseek-top-secret-key-v1"
        );
        assert_eq!(phone_after_attack.trusted_device_count, 3);
        assert!(!phone_after_attack
            .trusted_device_ids
            .contains(&"dev_hacker_1".to_string()));
        assert!(!phone_after_attack
            .trusted_device_ids
            .contains(&"dev_hacker_2".to_string()));

        // Now Phone rotates API Key to v2 -> `Tablet` (paired via TV!) gets v2, while `dev_hacker_1` & `dev_hacker_2` get ZERO envelopes!
        let rotated_cfg = AiProviderConfig {
            provider_id: "deepseek".into(),
            provider_label: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            model: "deepseek-reasoner".into(),
            api_key: "sk-deepseek-rotated-v2-safe".into(),
            updated_at: 1_770_000_500_000,
        };
        save_and_sync_ai_provider_config(
            &rt_phone,
            &rotated_cfg,
            &dev_phone,
            Some(CloudProvider::Ali),
            &group_id,
        )
        .await
        .unwrap();

        {
            let raw_vault = drive
                .files
                .lock()
                .unwrap()
                .get(SYNC_AI_VAULT_FILE_NAME)
                .cloned()
                .unwrap();
            let check_vault: AiKeyVaultV1 = serde_json::from_str(&raw_vault).unwrap();
            assert!(check_vault.envelopes.contains_key("dev_phone"));
            assert!(check_vault.envelopes.contains_key("dev_tv"));
            assert!(check_vault.envelopes.contains_key("dev_tablet"));
            assert!(
                !check_vault.envelopes.contains_key("dev_hacker_1"),
                "Hacker 1 must NEVER receive an encrypted envelope!"
            );
            assert!(
                !check_vault.envelopes.contains_key("dev_hacker_2"),
                "Hacker 2 must NEVER receive an encrypted envelope!"
            );
            let _ = &rt_hacker;
        }

        let status_tablet_2 =
            sync_ai_vault_now(&rt_tablet, CloudProvider::Ali, &dev_tablet, &group_id)
                .await
                .unwrap();
        assert_eq!(
            status_tablet_2.config.as_ref().unwrap().api_key,
            "sk-deepseek-rotated-v2-safe"
        );
        assert_eq!(
            status_tablet_2.config.as_ref().unwrap().model,
            "deepseek-reasoner"
        );

        // 5) Bridge Revocation: Phone unlinks intermediate `dev_tv`, then rotates key to v3!
        //    `dev_tablet` stays trusted (`Phone -> Tablet` bridge endorsement) and receives v3,
        //    while kicked `dev_tv` is revoked and CANNOT get v3!
        let rem_tv = remove_netdisk_device(&rt_phone, CloudProvider::Ali, &group_id, "dev_tv")
            .await
            .unwrap();
        assert!(rem_tv.removed);

        let post_kick_cfg = AiProviderConfig {
            provider_id: "openrouter".into(),
            provider_label: "OpenRouter".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
            model: "deepseek/deepseek-chat".into(),
            api_key: "sk-or-after-tv-revoked-v3".into(),
            updated_at: 1_770_000_900_000,
        };
        let status_phone_3 = save_and_sync_ai_provider_config(
            &rt_phone,
            &post_kick_cfg,
            &dev_phone,
            Some(CloudProvider::Ali),
            &group_id,
        )
        .await
        .unwrap();
        assert_eq!(status_phone_3.trusted_device_count, 2); // Only Phone + Tablet!

        let status_tablet_3 =
            sync_ai_vault_now(&rt_tablet, CloudProvider::Ali, &dev_tablet, &group_id)
                .await
                .unwrap();
        assert_eq!(
            status_tablet_3.config.as_ref().unwrap().api_key,
            "sk-or-after-tv-revoked-v3"
        );

        // Kicked TV has no envelope for v3 in `auv_ai_vault.json`!
        let raw_vault_final = drive
            .files
            .lock()
            .unwrap()
            .get(SYNC_AI_VAULT_FILE_NAME)
            .cloned()
            .unwrap();
        let final_vault: AiKeyVaultV1 = serde_json::from_str(&raw_vault_final).unwrap();
        assert!(!final_vault.envelopes.contains_key("dev_tv"));
        assert!(final_vault.envelopes.contains_key("dev_tablet"));

        // 6) Re-pairing `dev_tv` back into the SAME `groupId` (`issued_at > revoked_at`) restores
        //    trust cleanly and delivers `v3`!
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let mut phone_state_for_repair = SyncStateV2::default();
        phone_state_for_repair.group_id = group_id.clone();
        phone_state_for_repair.devices = vec![dev_phone.clone(), dev_tablet.clone()];
        let repair_offer = create_netdisk_pairing_code(
            &rt_phone,
            CloudProvider::Ali,
            &dev_phone,
            &phone_state_for_repair,
        )
        .await
        .unwrap();
        assert_eq!(repair_offer.group_id, group_id);

        let repair_claim = claim_netdisk_pairing_code(
            &rt_tv,
            CloudProvider::Ali,
            &repair_offer.code,
            &dev_tv,
            &SyncStateV2::default(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(repair_claim.status, "paired");

        let repair_poll = poll_netdisk_pairing_status(
            &rt_phone,
            CloudProvider::Ali,
            &repair_offer.code,
            &group_id,
        )
        .await
        .unwrap();
        assert!(repair_poll.claimed);

        // `get_ai_vault_status` on re-paired TV automatically decrypts and returns `v3`!
        let status_tv_repaired =
            get_ai_vault_status(&rt_tv, &dev_tv, Some(CloudProvider::Ali), &group_id)
                .await
                .unwrap();
        assert!(status_tv_repaired.configured);
        assert_eq!(
            status_tv_repaired.config.as_ref().unwrap().api_key,
            "sk-or-after-tv-revoked-v3"
        );
        assert_eq!(status_tv_repaired.trusted_device_count, 3);
    }

    #[tokio::test]
    async fn test_pair_first_configure_ai_key_later_and_2dev_unlink_wipes_netdisk() {
        let drive = Arc::new(InMemoryAliDrive::new());
        let rt_phone = make_rt(drive.clone());
        let rt_tv = make_rt(drive.clone());

        let dev_phone = SyncedDeviceInfo {
            device_id: "dev_phone_p1".into(),
            name: "手机".into(),
            platform: "mobile".into(),
            ..Default::default()
        };
        let dev_tv = SyncedDeviceInfo {
            device_id: "dev_tv_p1".into(),
            name: "客厅电视".into(),
            platform: "tv".into(),
            ..Default::default()
        };

        // 1) Pair Phone & TV BEFORE either device has configured an AI API Key!
        let created = create_netdisk_pairing_code(
            &rt_phone,
            CloudProvider::Ali,
            &dev_phone,
            &SyncStateV2::default(),
        )
        .await
        .unwrap();
        let gid = created.group_id.clone();

        let claimed = claim_netdisk_pairing_code(
            &rt_tv,
            CloudProvider::Ali,
            &created.code,
            &dev_tv,
            &SyncStateV2::default(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(claimed.status, "paired");

        let poll = poll_netdisk_pairing_status(&rt_phone, CloudProvider::Ali, &created.code, &gid)
            .await
            .unwrap();
        assert!(poll.claimed);

        // 2) Later, user configures DeepSeek API Key on Phone -> automatically seals for TV too!
        let cfg = AiProviderConfig {
            provider_id: "deepseek".into(),
            provider_label: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            model: "deepseek-v4-pro".into(),
            api_key: "sk-added-after-pairing-9988".into(),
            updated_at: 1_770_005_000_000,
        };
        let phone_saved = save_and_sync_ai_provider_config(
            &rt_phone,
            &cfg,
            &dev_phone,
            Some(CloudProvider::Ali),
            &gid,
        )
        .await
        .unwrap();
        assert_eq!(phone_saved.trusted_device_count, 2);

        // 3) TV calls `get_ai_vault_status` (as Android `refreshAiVaultStatus` does on foreground)
        //    and immediately gets `configured: true` + decrypted key!
        let tv_status = get_ai_vault_status(&rt_tv, &dev_tv, Some(CloudProvider::Ali), &gid)
            .await
            .unwrap();
        assert!(tv_status.configured);
        assert_eq!(
            tv_status.config.as_ref().unwrap().api_key,
            "sk-added-after-pairing-9988"
        );

        // 4) Unlinking the 2-device group completely wipes all Netdisk sync files!
        let rem = remove_netdisk_device(&rt_phone, CloudProvider::Ali, &gid, "dev_tv_p1")
            .await
            .unwrap();
        assert!(rem.removed);
        assert!(rem.group_id.is_empty());
        assert!(drive.files.lock().unwrap().is_empty());
    }

    #[derive(Default)]
    struct InMemoryRelayServer {
        sessions: Mutex<HashMap<String, Value>>,
        wire_log: Mutex<Vec<String>>,
    }

    struct InMemoryRelayTransport(Arc<InMemoryRelayServer>);

    #[async_trait]
    impl HttpTransport for InMemoryRelayTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            let body_str = String::from_utf8(req.body.unwrap_or_default()).unwrap_or_default();
            self.0.wire_log.lock().unwrap().push(body_str.clone());
            let body: Value = serde_json::from_str(&body_str).unwrap_or_else(|_| json!({}));

            if req.url.ends_with("/api/pair/offer") {
                let lookup_id = body["lookupId"].as_str().unwrap_or("").to_string();
                let session_id = body["sessionId"].as_str().unwrap_or("").to_string();
                let offer = body["offer"].clone();
                assert!(
                    offer["code"].as_str().unwrap_or("").is_empty(),
                    "Plaintext 6-digit code MUST NEVER be sent to relay!"
                );
                self.0.sessions.lock().unwrap().insert(
                    lookup_id,
                    json!({
                        "sessionId": session_id,
                        "offer": offer,
                        "claim": Value::Null,
                        "fulfill": Value::Null,
                    }),
                );
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({ "ok": true }).to_string().into_bytes(),
                    ..Default::default()
                });
            }

            if req.url.ends_with("/api/pair/inspect") {
                let lookup_id = body["lookupId"].as_str().unwrap_or("");
                let sessions = self.0.sessions.lock().unwrap();
                if let Some(entry) = sessions.get(lookup_id) {
                    let claimed_by = entry["claim"]["claimerDevice"]["deviceId"]
                        .as_str()
                        .map(Value::from)
                        .unwrap_or(Value::Null);
                    return Ok(HttpResponse {
                        status: 200,
                        body: json!({
                            "ok": true,
                            "offer": entry["offer"],
                            "alreadyClaimedBy": claimed_by,
                        })
                        .to_string()
                        .into_bytes(),
                        ..Default::default()
                    });
                }
                return Ok(HttpResponse {
                    status: 404,
                    body: json!({ "ok": false, "error": "NOT_FOUND" }).to_string().into_bytes(),
                    ..Default::default()
                });
            }

            if req.url.ends_with("/api/pair/claim") {
                let lookup_id = body["lookupId"].as_str().unwrap_or("");
                let session_id = body["sessionId"].as_str().unwrap_or("");
                let mut sessions = self.0.sessions.lock().unwrap();
                if let Some(entry) = sessions.get_mut(lookup_id) {
                    if entry["sessionId"].as_str() == Some(session_id) {
                        entry["claim"] = body["claim"].clone();
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({ "ok": true }).to_string().into_bytes(),
                            ..Default::default()
                        });
                    }
                }
                return Ok(HttpResponse {
                    status: 404,
                    body: json!({ "ok": false }).to_string().into_bytes(),
                    ..Default::default()
                });
            }

            if req.url.ends_with("/api/pair/poll") {
                let lookup_id = body["lookupId"].as_str().unwrap_or("");
                let session_id = body["sessionId"].as_str().unwrap_or("");
                let sessions = self.0.sessions.lock().unwrap();
                if let Some(entry) = sessions.get(lookup_id) {
                    if entry["sessionId"].as_str() == Some(session_id) {
                        if entry["claim"].is_null() {
                            return Ok(HttpResponse {
                                status: 200,
                                body: json!({ "ok": true, "status": "waiting" }).to_string().into_bytes(),
                                ..Default::default()
                            });
                        }
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({
                                "ok": true,
                                "status": "claimed",
                                "claim": entry["claim"],
                            })
                            .to_string()
                            .into_bytes(),
                            ..Default::default()
                        });
                    }
                }
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({ "ok": true, "status": "expired" }).to_string().into_bytes(),
                    ..Default::default()
                });
            }

            if req.url.ends_with("/api/pair/fulfill") {
                let lookup_id = body["lookupId"].as_str().unwrap_or("");
                let session_id = body["sessionId"].as_str().unwrap_or("");
                let mut sessions = self.0.sessions.lock().unwrap();
                if let Some(entry) = sessions.get_mut(lookup_id) {
                    if entry["sessionId"].as_str() == Some(session_id) {
                        entry["fulfill"] = body["fulfill"].clone();
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({ "ok": true }).to_string().into_bytes(),
                            ..Default::default()
                        });
                    }
                }
                return Ok(HttpResponse {
                    status: 404,
                    body: json!({ "ok": false }).to_string().into_bytes(),
                    ..Default::default()
                });
            }

            if req.url.ends_with("/api/pair/result") {
                let lookup_id = body["lookupId"].as_str().unwrap_or("");
                let session_id = body["sessionId"].as_str().unwrap_or("");
                let consume = body["consume"].as_bool().unwrap_or(false);
                let mut sessions = self.0.sessions.lock().unwrap();
                if let Some(entry) = sessions.get(lookup_id).cloned() {
                    if entry["sessionId"].as_str() == Some(session_id) {
                        if entry["fulfill"].is_null() {
                            return Ok(HttpResponse {
                                status: 200,
                                body: json!({ "ok": true, "status": "waiting" }).to_string().into_bytes(),
                                ..Default::default()
                            });
                        }
                        if consume {
                            sessions.remove(lookup_id);
                        }
                        return Ok(HttpResponse {
                            status: 200,
                            body: json!({
                                "ok": true,
                                "status": "fulfilled",
                                "fulfill": entry["fulfill"],
                            })
                            .to_string()
                            .into_bytes(),
                            ..Default::default()
                        });
                    }
                }
                return Ok(HttpResponse {
                    status: 200,
                    body: json!({ "ok": true, "status": "expired" }).to_string().into_bytes(),
                    ..Default::default()
                });
            }

            Ok(HttpResponse {
                status: 404,
                ..Default::default()
            })
        }
    }

    #[tokio::test]
    async fn test_zero_login_6_digit_e2ee_full_config_pairing_phone_to_fresh_tv_and_reverse() {
        let relay = Arc::new(InMemoryRelayServer::default());
        let rt_phone = NetdiskRuntime::new(
            Arc::new(InMemoryRelayTransport(relay.clone())),
            Arc::new(MemorySecretStore::new()),
            Arc::new(AtomicU16::new(0)),
        );
        let rt_tv = NetdiskRuntime::new(
            Arc::new(InMemoryRelayTransport(relay.clone())),
            Arc::new(MemorySecretStore::new()),
            Arc::new(AtomicU16::new(0)),
        );

        let dev_phone = SyncedDeviceInfo {
            device_id: "phone_zero_1".into(),
            name: "我的手机".into(),
            platform: "mobile".into(),
            ..Default::default()
        };
        let dev_tv = SyncedDeviceInfo {
            device_id: "tv_fresh_1".into(),
            name: "客厅电视".into(),
            platform: "tv".into(),
            ..Default::default()
        };

        // Configure Phone with VOD/Live URLs + History + Bili cookie + AI Key (NO sync Netdisk!)
        save_credentials(
            rt_phone.store.as_ref(),
            &CloudCredentials {
                bili_cookie: "SESSDATA=bili_secret_9988".into(),
                bili_nickname: Some("B站大会员".into()),
                ..Default::default()
            },
        );
        let ai_cfg = AiProviderConfig {
            provider_id: "deepseek".into(),
            provider_label: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            model: "deepseek-v4-pro".into(),
            api_key: "sk-rust-zero-login-secret-key".into(),
            updated_at: 1_770_010_000_000,
        };
        save_and_sync_ai_provider_config(&rt_phone, &ai_cfg, &dev_phone, None, "")
            .await
            .unwrap();

        let phone_state = SyncStateV2 {
            schema_version: 2,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://rust-phone-vod.example.com/api.json".into(),
                live_url: "https://rust-phone-live.example.com/tv.m3u".into(),
                updated_at: 1_770_010_000_000,
            }),
            history: vec![SyncedHistoryItem {
                norm_key: "三体".into(),
                title: "三体".into(),
                episode_index: 4,
                position_sec: 880,
                updated_at: 1_770_010_000_000,
                ..Default::default()
            }],
            ..Default::default()
        };

        // 1) Phone creates 6-digit pairing code with `provider = None`!
        let created = create_device_pairing_code(&rt_phone, None, &dev_phone, &phone_state)
            .await
            .unwrap();
        assert_eq!(created.code.len(), 6);
        assert!(created.synced_drive_provider.is_none());

        // 2) Fresh TV claims Phone's 6-digit code concurrently while Phone polls once!
        let code_for_tv = created.code.clone();
        let gid_for_phone = created.group_id.clone();
        let code_for_phone = created.code.clone();
        let empty_tv_state = SyncStateV2::default();

        let (tv_claim_res, phone_poll_res) = tokio::join!(
            claim_device_pairing_code(
                &rt_tv,
                None,
                &code_for_tv,
                &dev_tv,
                &empty_tv_state,
                false,
            ),
            async {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                poll_device_pairing_status(&rt_phone, None, &code_for_phone, &gid_for_phone).await
            }
        );

        let tv_claimed = tv_claim_res.unwrap();
        let phone_polled = phone_poll_res.unwrap();
        assert_eq!(tv_claimed.status, "paired");
        assert!(phone_polled.claimed);
        assert!(tv_claimed.credentials_updated);
        assert!(tv_claimed.ai_config_updated);

        // Fresh TV now has Phone's VOD URL, Live URL, History, Bili cookie, AND AI Key!
        let tv_merged = tv_claimed.merged_state.unwrap();
        assert_eq!(
            tv_merged.subscriptions.as_ref().unwrap().vod_url,
            "https://rust-phone-vod.example.com/api.json"
        );
        assert_eq!(
            tv_merged.subscriptions.as_ref().unwrap().live_url,
            "https://rust-phone-live.example.com/tv.m3u"
        );
        assert_eq!(tv_merged.history.len(), 1);
        assert_eq!(tv_merged.devices.len(), 2);
        assert_eq!(
            load_credentials(rt_tv.store.as_ref()).bili_cookie,
            "SESSDATA=bili_secret_9988"
        );
        let tv_ai_status = get_ai_vault_status(&rt_tv, &dev_tv, None, &tv_claimed.group_id)
            .await
            .unwrap();
        assert!(tv_ai_status.configured);
        assert_eq!(
            tv_ai_status.config.unwrap().api_key,
            "sk-rust-zero-login-secret-key"
        );

        // Relay session was permanently wiped & ZERO plaintext secrets ever crossed the wire!
        assert!(relay.sessions.lock().unwrap().is_empty());
        let joined_wire = relay.wire_log.lock().unwrap().join("\n");
        assert!(!joined_wire.contains(&created.code));
        assert!(!joined_wire.contains("https://rust-phone-vod.example.com/api.json"));
        assert!(!joined_wire.contains("SESSDATA=bili_secret_9988"));
        assert!(!joined_wire.contains("sk-rust-zero-login-secret-key"));
    }

    #[tokio::test]
    async fn test_reverse_tv_host_to_configured_phone_syncs_drive_provider_and_subscriptions_without_blocking_netdisk() {
        let relay = Arc::new(InMemoryRelayServer::default());
        // Transport ONLY handles relay routes (all Quark/Baidu netdisk URLs return 404!).
        // Proves code creation, claim, and poll NEVER block or fail on Netdisk OSS during pairing!
        let rt_tv = NetdiskRuntime::new(
            Arc::new(InMemoryRelayTransport(relay.clone())),
            Arc::new(MemorySecretStore::new()),
            Arc::new(AtomicU16::new(0)),
        );
        let rt_phone = NetdiskRuntime::new(
            Arc::new(InMemoryRelayTransport(relay.clone())),
            Arc::new(MemorySecretStore::new()),
            Arc::new(AtomicU16::new(0)),
        );

        let dev_tv = SyncedDeviceInfo {
            device_id: "tv_host_fresh_2".into(),
            name: "客厅电视".into(),
            platform: "tv".into(),
            ..Default::default()
        };
        let dev_phone = SyncedDeviceInfo {
            device_id: "phone_claimer_2".into(),
            name: "我的手机".into(),
            platform: "mobile".into(),
            ..Default::default()
        };

        // Phone has BOTH Quark and Baidu logged in, and explicitly selected Baidu as sync drive
        save_credentials(
            rt_phone.store.as_ref(),
            &CloudCredentials {
                quark_cookie: "__pus=quark_secret_cookie".into(),
                quark_nickname: Some("夸克用户".into()),
                baidu_cookie: "BDUSS=baidu_secret_cookie".into(),
                baidu_nickname: Some("百度用户".into()),
                ..Default::default()
            },
        );
        let ai_cfg = AiProviderConfig {
            provider_id: "deepseek".into(),
            provider_label: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            model: "deepseek-chat".into(),
            api_key: "sk-reverse-sync-secret".into(),
            updated_at: 1_770_020_000_000,
        };
        save_and_sync_ai_provider_config(&rt_phone, &ai_cfg, &dev_phone, None, "")
            .await
            .unwrap();

        let phone_state = SyncStateV2 {
            schema_version: 2,
            subscriptions: Some(SyncedSubscriptions {
                vod_url: "https://vod-from-phone.example.com/box.json".into(),
                live_url: "https://live-from-phone.example.com/iptv.m3u".into(),
                updated_at: 1_770_020_000_000,
            }),
            ..Default::default()
        };
        let empty_tv_state = SyncStateV2::default();

        // 1) Fresh TV creates 6-digit code with NO Netdisk logged in
        let tv_created = create_device_pairing_code(&rt_tv, None, &dev_tv, &empty_tv_state)
            .await
            .unwrap();
        assert_eq!(tv_created.code.len(), 6);

        // 2) Configured Phone claims TV's code with provider = Some(Baidu)
        let code_for_phone = tv_created.code.clone();
        let code_for_tv = tv_created.code.clone();
        let gid_for_tv = tv_created.group_id.clone();

        let (phone_claim_res, tv_poll_res) = tokio::join!(
            claim_device_pairing_code(
                &rt_phone,
                Some(CloudProvider::Baidu),
                &code_for_phone,
                &dev_phone,
                &phone_state,
                false,
            ),
            async {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                poll_device_pairing_status(&rt_tv, None, &code_for_tv, &gid_for_tv).await
            }
        );

        let phone_claimed = phone_claim_res.unwrap();
        let tv_polled = tv_poll_res.unwrap();

        assert_eq!(phone_claimed.status, "paired");
        assert_eq!(phone_claimed.synced_drive_provider.as_deref(), Some("baidu"));
        assert!(tv_polled.claimed);
        assert!(!tv_polled.expired);
        // TV MUST inherit Phone's exact syncDriveProvider (baidu), NOT empty and NOT overridden!
        assert_eq!(tv_polled.synced_drive_provider.as_deref(), Some("baidu"));
        assert!(tv_polled.credentials_updated);
        assert!(tv_polled.ai_config_updated);

        // TV MUST inherit Phone's VOD & Live subscription URLs!
        let tv_state = tv_polled.state.unwrap();
        assert_eq!(
            tv_state.subscriptions.as_ref().unwrap().vod_url,
            "https://vod-from-phone.example.com/box.json"
        );
        assert_eq!(
            tv_state.subscriptions.as_ref().unwrap().live_url,
            "https://live-from-phone.example.com/iptv.m3u"
        );
        assert_eq!(tv_state.devices.len(), 2);

        // Duplicate poll on TV MUST still return `claimed == true` (NEVER false `expired: true`!)
        let tv_dup_poll =
            poll_device_pairing_status(&rt_tv, Some(CloudProvider::Baidu), &code_for_tv, &gid_for_tv)
                .await
                .unwrap();
        assert!(tv_dup_poll.claimed);
        assert!(!tv_dup_poll.expired);
        assert_eq!(tv_dup_poll.synced_drive_provider.as_deref(), Some("baidu"));

        // 3) Forward test: Phone (with Baidu selected as sync drive) creates code -> Fresh TV2 claims
        let rt_tv2 = NetdiskRuntime::new(
            Arc::new(InMemoryRelayTransport(relay.clone())),
            Arc::new(MemorySecretStore::new()),
            Arc::new(AtomicU16::new(0)),
        );
        let dev_tv2 = SyncedDeviceInfo {
            device_id: "tv_fresh_claimer_3".into(),
            name: "卧室电视".into(),
            platform: "tv".into(),
            ..Default::default()
        };
        let phone_created = create_device_pairing_code(
            &rt_phone,
            Some(CloudProvider::Baidu),
            &dev_phone,
            &phone_state,
        )
        .await
        .unwrap();
        let c2 = phone_created.code.clone();
        let g2 = phone_created.group_id.clone();

        let empty_tv2_state = SyncStateV2::default();
        let (tv2_claim, phone_poll2) = tokio::join!(
            claim_device_pairing_code(&rt_tv2, None, &c2, &dev_tv2, &empty_tv2_state, false),
            async {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                poll_device_pairing_status(&rt_phone, Some(CloudProvider::Baidu), &c2, &g2).await
            }
        );
        let tv2_claimed = tv2_claim.unwrap();
        let phone_polled2 = phone_poll2.unwrap();
        assert_eq!(tv2_claimed.status, "paired");
        assert!(phone_polled2.claimed);
        // Fresh TV2 MUST inherit Phone's exact syncDriveProvider ("baidu"), NOT Quark (first logged-in)!
        assert_eq!(tv2_claimed.synced_drive_provider.as_deref(), Some("baidu"));
        let tv2_state = tv2_claimed.merged_state.unwrap();
        assert_eq!(
            tv2_state.subscriptions.as_ref().unwrap().vod_url,
            "https://vod-from-phone.example.com/box.json"
        );
    }
}
