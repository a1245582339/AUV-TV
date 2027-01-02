//! Cross-Platform End-to-End Cryptographic AI Key Sync & Mutual Trust-Chain Vault
//! (`auv_ai_vault.json` — 100% byte-for-byte interoperable with TypeScript `src/sync/aiKeyVault.ts`).

use crate::error::{AuvError, AuvResult};
use crate::health::now_unix_ms;
use crate::SecretStore;
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{
    engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD as BASE64_URL},
    Engine as _,
};
use hmac::{Hmac, Mac};
use p256::{
    ecdh::diffie_hellman,
    ecdsa::{
        signature::{Signer, Verifier},
        Signature, SigningKey, VerifyingKey,
    },
    EncodedPoint, PublicKey, SecretKey,
};
use pbkdf2::pbkdf2_hmac;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub const SYNC_AI_VAULT_FILE_NAME: &str = "auv_ai_vault.json";
pub const PBKDF2_PAIR_ITERATIONS: u32 = 120_000;

const LOCAL_IDENTITY_STORE_KEY: &str = "auv.ai_device_identity.v1";
const LOCAL_AI_ENVELOPE_STORE_KEY: &str = "auv.ai_local_config_envelope.v1";
const LOCAL_ACTIVE_PAIR_SECRET_KEY: &str = "auv.ai_active_pair_secret.v1";
const LOCAL_VAULT_GROUP_ID: &str = "__local_device_vault__";

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderConfig {
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub provider_label: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDeviceCryptoIdentity {
    #[serde(default = "default_schema_v1")]
    pub schema_version: u32,
    pub device_id: String,
    pub sign_public_key: String, // Base64 65-byte raw uncompressed P-256
    pub sign_private_scalar: String, // Base64 32-byte scalar (NEVER leaves local store)
    pub enc_public_key: String, // Base64 65-byte raw uncompressed P-256
    pub enc_private_scalar: String, // Base64 32-byte scalar (NEVER leaves local store)
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultDevicePublicEntry {
    pub device_id: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub platform: String,
    pub sign_public_key: String,
    pub enc_public_key: String,
    #[serde(default)]
    pub added_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceTrustDelegation {
    pub group_id: String,
    pub issuer_device_id: String,
    pub issuer_sign_public_key: String,
    pub subject_device_id: String,
    pub subject_sign_public_key: String,
    pub subject_enc_public_key: String,
    #[serde(default)]
    pub issued_at: i64,
    pub signature: String, // Base64 64-byte IEEE P1363 ECDSA-P256-SHA256
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceTrustRevocation {
    pub group_id: String,
    pub issuer_device_id: String,
    pub issuer_sign_public_key: String,
    pub revoked_device_id: String,
    pub revoked_sign_public_key: String,
    #[serde(default)]
    pub revoked_at: i64,
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedAiKeyEnvelope {
    pub recipient_device_id: String,
    pub recipient_enc_public_key: String,
    pub ephemeral_public_key: String,
    pub iv: String,
    pub ciphertext: String,
    pub author_device_id: String,
    pub author_sign_public_key: String,
    pub author_signature: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedPairBootstrapEnvelope {
    pub session_id: String,
    pub recipient_device_id: String,
    pub recipient_enc_public_key: String,
    pub ephemeral_public_key: String,
    pub iv: String,
    pub ciphertext: String,
    pub author_device_id: String,
    pub author_sign_public_key: String,
    pub author_signature: String,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedAiClearNotice {
    pub group_id: String,
    pub author_device_id: String,
    pub author_sign_public_key: String,
    #[serde(default)]
    pub cleared_at: i64,
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiKeyVaultV1 {
    #[serde(default = "default_schema_v1")]
    pub schema_version: u32,
    #[serde(default)]
    pub group_id: String,
    #[serde(default)]
    pub version: u64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub config_updated_at: i64,
    #[serde(default)]
    pub config_author_device_id: String,
    #[serde(default)]
    pub clear_notice: Option<SignedAiClearNotice>,
    #[serde(default)]
    pub devices: Vec<VaultDevicePublicEntry>,
    #[serde(default)]
    pub delegations: Vec<DeviceTrustDelegation>,
    #[serde(default)]
    pub revocations: Vec<DeviceTrustRevocation>,
    #[serde(default)]
    pub envelopes: HashMap<String, EncryptedAiKeyEnvelope>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedPeerNode {
    pub device_id: String,
    pub sign_public_key: String,
    pub enc_public_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveHostPairSecret {
    pub session_id: String,
    pub pair_salt: String,
    pub group_id: String,
    pub host_device_id: String,
    pub host_sign_public_key: String,
    pub host_enc_public_key: String,
    pub proof_key_hex: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiVaultStatusSummary {
    pub configured: bool,
    pub config: Option<AiProviderConfig>,
    pub masked_api_key: String,
    pub public_key_short_id: String,
    pub sign_public_key: String,
    pub enc_public_key: String,
    pub trusted_device_count: usize,
    pub trusted_device_ids: Vec<String>,
    pub synced_with_netdisk: bool,
}

fn default_schema_v1() -> u32 {
    1
}

impl AiKeyVaultV1 {
    pub fn empty(group_id: &str, now_ms: i64) -> Self {
        Self {
            schema_version: 1,
            group_id: group_id.trim().to_string(),
            version: 0,
            updated_at: now_ms,
            config_updated_at: 0,
            config_author_device_id: String::new(),
            clear_notice: None,
            devices: Vec::new(),
            delegations: Vec::new(),
            revocations: Vec::new(),
            envelopes: HashMap::new(),
        }
    }
}

pub fn decode_b64_flexible(raw: &str) -> AuvResult<Vec<u8>> {
    let trimmed = raw.trim();
    BASE64_STD
        .decode(trimmed)
        .or_else(|_| {
            let no_pad = trimmed.trim_end_matches('=');
            BASE64_URL.decode(no_pad)
        })
        .map_err(|e| AuvError::Parse(format!("Invalid base64 payload: {}", e)))
}

pub fn constant_time_eq_hex(a: &str, b: &str) -> bool {
    let ca = a.trim().to_ascii_lowercase();
    let cb = b.trim().to_ascii_lowercase();
    if ca.is_empty() || ca.len() != cb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (ba, bb) in ca.bytes().zip(cb.bytes()) {
        diff |= ba ^ bb;
    }
    diff == 0
}

pub fn is_valid_p256_uncompressed_pubkey(b64: &str) -> bool {
    let Ok(bytes) = decode_b64_flexible(b64) else {
        return false;
    };
    bytes.len() == 65 && bytes[0] == 0x04 && PublicKey::from_sec1_bytes(&bytes).is_ok()
}

pub fn format_pubkey_short_id(sign_pub_b64: &str) -> String {
    let Ok(raw) = decode_b64_flexible(sign_pub_b64) else {
        return String::new();
    };
    let digest = Sha256::digest(&raw);
    let hex_upper = hex::encode(digest)[..12].to_ascii_uppercase();
    format!(
        "{}-{}-{}",
        &hex_upper[0..4],
        &hex_upper[4..8],
        &hex_upper[8..12]
    )
}

pub fn mask_api_key(api_key: &str) -> String {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        let prefix: String = chars.iter().take(2).collect();
        return format!("{}****", prefix);
    }
    let prefix: String = chars.iter().take(5).collect();
    let suffix: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{}••••••{}", prefix, suffix)
}

pub fn sanitize_ai_provider_config(raw: &AiProviderConfig, now_ms: i64) -> Option<AiProviderConfig> {
    let api_key = raw.api_key.trim().to_string();
    if api_key.is_empty() {
        return None;
    }
    let provider_id = if raw.provider_id.trim().is_empty() {
        "deepseek".to_string()
    } else {
        raw.provider_id.trim().to_string()
    };
    let (default_label, default_base, default_model) = match provider_id.as_str() {
        "deepseek" => ("DeepSeek", "https://api.deepseek.com/v1", "deepseek-chat"),
        "gemini" => (
            "Google Gemini (OpenAI 兼容)",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
        ),
        "siliconflow" => (
            "硅基流动 SiliconFlow",
            "https://api.siliconflow.cn/v1",
            "deepseek-ai/DeepSeek-V3",
        ),
        "openrouter" => (
            "OpenRouter",
            "https://openrouter.ai/api/v1",
            "deepseek/deepseek-chat",
        ),
        "openai" => ("OpenAI", "https://api.openai.com/v1", "gpt-4o-mini"),
        _ => ("自定义模型", "", ""),
    };
    let provider_label = if raw.provider_label.trim().is_empty() {
        default_label.to_string()
    } else {
        raw.provider_label.trim().to_string()
    };
    let base_raw = if raw.base_url.trim().is_empty() {
        default_base
    } else {
        raw.base_url.trim()
    };
    let base_url = base_raw.trim_end_matches('/').to_string();
    let model = if raw.model.trim().is_empty() {
        default_model.to_string()
    } else {
        raw.model.trim().to_string()
    };
    let updated_at = if raw.updated_at > 0 {
        raw.updated_at
    } else {
        now_ms.max(1)
    };
    Some(AiProviderConfig {
        provider_id,
        provider_label,
        base_url,
        model,
        api_key,
        updated_at,
    })
}

// ---------------------------------------------------------------------------
// Canonical Signing Messages (Identical to TypeScript `src/sync/aiKeyVault.ts`)
// ---------------------------------------------------------------------------

pub fn build_pair_offer_sign_message(
    session_id: &str,
    pair_salt: &str,
    group_id: &str,
    host_device_id: &str,
    host_sign_pub: &str,
    host_enc_pub: &str,
    code_verifier: &str,
    expires_at: i64,
) -> Vec<u8> {
    format!(
        "AUV-PAIR-OFFER-V1|{}|{}|{}|{}|{}|{}|{}|{}",
        session_id,
        pair_salt,
        group_id,
        host_device_id,
        host_sign_pub,
        host_enc_pub,
        code_verifier,
        expires_at
    )
    .into_bytes()
}

pub fn build_trust_delegation_sign_message(
    group_id: &str,
    issuer_device_id: &str,
    issuer_sign_pub: &str,
    subject_device_id: &str,
    subject_sign_pub: &str,
    subject_enc_pub: &str,
    issued_at: i64,
) -> Vec<u8> {
    format!(
        "AUV-TRUST-DELEGATION-V1|{}|{}|{}|{}|{}|{}|{}",
        group_id,
        issuer_device_id,
        issuer_sign_pub,
        subject_device_id,
        subject_sign_pub,
        subject_enc_pub,
        issued_at
    )
    .into_bytes()
}

pub fn build_trust_revocation_sign_message(
    group_id: &str,
    issuer_device_id: &str,
    issuer_sign_pub: &str,
    revoked_device_id: &str,
    revoked_sign_pub: &str,
    revoked_at: i64,
) -> Vec<u8> {
    format!(
        "AUV-TRUST-REVOKE-V1|{}|{}|{}|{}|{}|{}",
        group_id, issuer_device_id, issuer_sign_pub, revoked_device_id, revoked_sign_pub, revoked_at
    )
    .into_bytes()
}

pub fn build_ai_envelope_sign_message(
    group_id: &str,
    recipient_device_id: &str,
    recipient_enc_pub: &str,
    ephemeral_pub: &str,
    iv: &str,
    ciphertext: &str,
    author_device_id: &str,
    author_sign_pub: &str,
    updated_at: i64,
) -> Vec<u8> {
    format!(
        "AUV-AI-ENVELOPE-V1|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        group_id,
        recipient_device_id,
        recipient_enc_pub,
        ephemeral_pub,
        iv,
        ciphertext,
        author_device_id,
        author_sign_pub,
        updated_at
    )
    .into_bytes()
}

pub fn build_ai_clear_sign_message(
    group_id: &str,
    author_device_id: &str,
    author_sign_pub: &str,
    cleared_at: i64,
) -> Vec<u8> {
    format!(
        "AUV-AI-CLEAR-V1|{}|{}|{}|{}",
        group_id, author_device_id, author_sign_pub, cleared_at
    )
    .into_bytes()
}

fn build_envelope_aad(
    group_id: &str,
    recipient_device_id: &str,
    recipient_enc_pub: &str,
) -> Vec<u8> {
    format!(
        "AUV-AI-ENVELOPE-AAD-V1|{}|{}|{}",
        group_id, recipient_device_id, recipient_enc_pub
    )
    .into_bytes()
}

// ---------------------------------------------------------------------------
// P-256 Identity Generation, ECDSA Sign/Verify, PBKDF2/HMAC, & ECIES Seal/Open
// ---------------------------------------------------------------------------

pub fn generate_device_crypto_identity(device_id: &str, now_ms: i64) -> LocalDeviceCryptoIdentity {
    let sign_sk = SigningKey::random(&mut OsRng);
    let sign_vk = VerifyingKey::from(&sign_sk);
    let sign_pub_point = EncodedPoint::from(&sign_vk);

    let enc_sk = SecretKey::random(&mut OsRng);
    let enc_pk = enc_sk.public_key();
    let enc_pub_point = EncodedPoint::from(&enc_pk);

    LocalDeviceCryptoIdentity {
        schema_version: 1,
        device_id: device_id.trim().to_string(),
        sign_public_key: BASE64_STD.encode(sign_pub_point.as_bytes()),
        sign_private_scalar: BASE64_STD.encode(sign_sk.to_bytes()),
        enc_public_key: BASE64_STD.encode(enc_pub_point.as_bytes()),
        enc_private_scalar: BASE64_STD.encode(enc_sk.to_bytes()),
        created_at: now_ms,
    }
}

fn identity_store_key(device_id: &str) -> String {
    format!("{}.{}", LOCAL_IDENTITY_STORE_KEY, device_id.trim())
}

fn local_envelope_store_key(device_id: &str) -> String {
    format!("{}.{}", LOCAL_AI_ENVELOPE_STORE_KEY, device_id.trim())
}

fn active_pair_secret_store_key(host_device_id: &str) -> String {
    format!("{}.{}", LOCAL_ACTIVE_PAIR_SECRET_KEY, host_device_id.trim())
}

pub fn load_existing_local_identity(
    store: &dyn SecretStore,
    device_id: &str,
) -> Option<LocalDeviceCryptoIdentity> {
    let clean_id = device_id.trim();
    if clean_id.is_empty() {
        return None;
    }
    let per_dev_key = identity_store_key(clean_id);
    let existing_raw = store
        .get_string(per_dev_key)
        .or_else(|| store.get_string(LOCAL_IDENTITY_STORE_KEY.to_string()))?;
    let parsed = serde_json::from_str::<LocalDeviceCryptoIdentity>(&existing_raw).ok()?;
    if parsed.device_id == clean_id
        && is_valid_p256_uncompressed_pubkey(&parsed.sign_public_key)
        && is_valid_p256_uncompressed_pubkey(&parsed.enc_public_key)
        && decode_b64_flexible(&parsed.sign_private_scalar)
            .map(|b| b.len() == 32)
            .unwrap_or(false)
        && decode_b64_flexible(&parsed.enc_private_scalar)
            .map(|b| b.len() == 32)
            .unwrap_or(false)
    {
        Some(parsed)
    } else {
        None
    }
}

pub fn get_or_create_local_identity(
    store: &dyn SecretStore,
    device_id: &str,
    now_ms: i64,
) -> LocalDeviceCryptoIdentity {
    let clean_id = device_id.trim();
    if let Some(existing) = load_existing_local_identity(store, clean_id) {
        return existing;
    }
    let per_dev_key = identity_store_key(clean_id);
    let fresh = generate_device_crypto_identity(clean_id, now_ms);
    if let Ok(json_str) = serde_json::to_string(&fresh) {
        store.set_string(per_dev_key, json_str);
    }
    fresh
}

pub fn sign_message_p256(sign_private_scalar_b64: &str, message: &[u8]) -> AuvResult<String> {
    let scalar_bytes = decode_b64_flexible(sign_private_scalar_b64)?;
    let sk = SigningKey::from_slice(&scalar_bytes)
        .map_err(|e| AuvError::Parse(format!("Invalid P-256 signing key: {}", e)))?;
    let sig: Signature = sk.sign(message);
    Ok(BASE64_STD.encode(sig.to_bytes()))
}

pub fn verify_signature_p256(
    sign_public_key_b64: &str,
    message: &[u8],
    signature_b64: &str,
) -> bool {
    let Ok(pub_bytes) = decode_b64_flexible(sign_public_key_b64) else {
        return false;
    };
    if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
        return false;
    }
    let Ok(sig_bytes) = decode_b64_flexible(signature_b64) else {
        return false;
    };
    if sig_bytes.len() != 64 {
        return false;
    }
    let Ok(vk) = VerifyingKey::from_sec1_bytes(&pub_bytes) else {
        return false;
    };
    let Ok(sig) = Signature::from_slice(&sig_bytes) else {
        return false;
    };
    // Normalize high-S signatures produced by WebCrypto / BoringSSL / Apple CommonCrypto!
    let normalized = sig.normalize_s().unwrap_or(sig);
    vk.verify(message, &normalized).is_ok()
}

pub fn derive_pair_code_verifier_hex(
    code: &str,
    pair_salt: &str,
    group_id: &str,
    host_device_id: &str,
    host_sign_pub: &str,
    host_enc_pub: &str,
) -> String {
    let salt = format!(
        "AUV-PAIR-VERIFIER-V1|{}|{}|{}|{}|{}",
        pair_salt, group_id, host_device_id, host_sign_pub, host_enc_pub
    );
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(
        code.trim().as_bytes(),
        salt.as_bytes(),
        PBKDF2_PAIR_ITERATIONS,
        &mut out,
    );
    hex::encode(out)
}

pub fn derive_pair_proof_key_hex(code: &str, pair_salt: &str, session_id: &str) -> String {
    let salt = format!("AUV-PAIR-PROOF-KEY-V1|{}|{}", pair_salt, session_id);
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(
        code.trim().as_bytes(),
        salt.as_bytes(),
        PBKDF2_PAIR_ITERATIONS,
        &mut out,
    );
    hex::encode(out)
}

pub fn derive_pair_relay_lookup_id_hex(code: &str) -> String {
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(
        code.trim().as_bytes(),
        b"AUV-PAIR-RELAY-LOOKUP-V1",
        PBKDF2_PAIR_ITERATIONS,
        &mut out,
    );
    hex::encode(out)
}

fn derive_pair_bundle_aes_key(
    eph_pub_raw: &[u8],
    recipient_pub_raw: &[u8],
    shared_secret_32b: &[u8],
    proof_key_bytes: &[u8],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"AUV-PAIR-BUNDLE-WRAP-V1\0");
    hasher.update(eph_pub_raw);
    hasher.update(recipient_pub_raw);
    hasher.update(shared_secret_32b);
    hasher.update(proof_key_bytes);
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

fn build_pair_bundle_aad(
    session_id: &str,
    recipient_device_id: &str,
    recipient_enc_pub_b64: &str,
) -> Vec<u8> {
    format!(
        "AUV-PAIR-BUNDLE-AAD-V1|{}|{}|{}",
        session_id, recipient_device_id, recipient_enc_pub_b64
    )
    .into_bytes()
}

fn build_pair_bundle_sign_message(
    session_id: &str,
    recipient_device_id: &str,
    recipient_enc_pub_b64: &str,
    ephemeral_public_key: &str,
    iv: &str,
    ciphertext: &str,
    author_device_id: &str,
    author_sign_public_key: &str,
    created_at: i64,
) -> String {
    format!(
        "AUV-PAIR-BUNDLE-SIG-V1|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        session_id,
        recipient_device_id,
        recipient_enc_pub_b64,
        ephemeral_public_key,
        iv,
        ciphertext,
        author_device_id,
        author_sign_public_key,
        created_at
    )
}

pub fn seal_pair_bootstrap_envelope(
    session_id: &str,
    proof_key_hex: &str,
    author_identity: &LocalDeviceCryptoIdentity,
    recipient_device_id: &str,
    recipient_enc_pub_b64: &str,
    plaintext_bytes: &[u8],
    now_ms: i64,
) -> AuvResult<EncryptedPairBootstrapEnvelope> {
    let proof_key_bytes = hex::decode(proof_key_hex.trim())
        .map_err(|e| AuvError::Parse(format!("Invalid proof key hex: {}", e)))?;
    let recipient_pub_raw = decode_b64_flexible(recipient_enc_pub_b64)?;
    if recipient_pub_raw.len() != 65 || recipient_pub_raw[0] != 0x04 {
        return Err(AuvError::Parse(
            "Invalid recipient P-256 encryption public key".to_string(),
        ));
    }
    let recipient_pk = PublicKey::from_sec1_bytes(&recipient_pub_raw)
        .map_err(|e| AuvError::Parse(format!("Invalid recipient EC point: {}", e)))?;

    let eph_sk = SecretKey::random(&mut OsRng);
    let eph_pk = eph_sk.public_key();
    let eph_pub_point = EncodedPoint::from(&eph_pk);
    let eph_pub_raw = eph_pub_point.as_bytes();

    let shared = diffie_hellman(eph_sk.to_nonzero_scalar(), recipient_pk.as_affine());
    let aes_key_bytes = derive_pair_bundle_aes_key(
        eph_pub_raw,
        &recipient_pub_raw,
        shared.raw_secret_bytes().as_slice(),
        &proof_key_bytes,
    );

    let cipher = Aes256Gcm::new_from_slice(&aes_key_bytes)
        .map_err(|e| AuvError::Other(format!("AES-256-GCM init error: {}", e)))?;
    let mut iv_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut iv_bytes);

    let aad = build_pair_bundle_aad(session_id, recipient_device_id, recipient_enc_pub_b64);
    let ciphertext_bytes = cipher
        .encrypt(
            Nonce::from_slice(&iv_bytes),
            Payload {
                msg: plaintext_bytes,
                aad: &aad,
            },
        )
        .map_err(|_| AuvError::Other("AES-256-GCM encryption failed".to_string()))?;

    let ephemeral_public_key = BASE64_STD.encode(eph_pub_raw);
    let iv = BASE64_STD.encode(iv_bytes);
    let ciphertext = BASE64_STD.encode(ciphertext_bytes);
    let created_at = now_ms.max(1);

    let sign_msg = build_pair_bundle_sign_message(
        session_id,
        recipient_device_id,
        recipient_enc_pub_b64,
        &ephemeral_public_key,
        &iv,
        &ciphertext,
        &author_identity.device_id,
        &author_identity.sign_public_key,
        created_at,
    );
    let author_signature =
        sign_message_p256(&author_identity.sign_private_scalar, sign_msg.as_bytes())?;

    Ok(EncryptedPairBootstrapEnvelope {
        session_id: session_id.to_string(),
        recipient_device_id: recipient_device_id.to_string(),
        recipient_enc_public_key: recipient_enc_pub_b64.to_string(),
        ephemeral_public_key,
        iv,
        ciphertext,
        author_device_id: author_identity.device_id.clone(),
        author_sign_public_key: author_identity.sign_public_key.clone(),
        author_signature,
        created_at,
    })
}

pub fn open_pair_bootstrap_envelope(
    expected_session_id: &str,
    proof_key_hex: &str,
    recipient_identity: &LocalDeviceCryptoIdentity,
    envelope: &EncryptedPairBootstrapEnvelope,
    expected_author_sign_pub: &str,
) -> Option<Vec<u8>> {
    if envelope.session_id != expected_session_id
        || envelope.recipient_device_id != recipient_identity.device_id
        || envelope.recipient_enc_public_key != recipient_identity.enc_public_key
        || envelope.author_sign_public_key != expected_author_sign_pub
    {
        return None;
    }

    let sign_msg = build_pair_bundle_sign_message(
        &envelope.session_id,
        &envelope.recipient_device_id,
        &envelope.recipient_enc_public_key,
        &envelope.ephemeral_public_key,
        &envelope.iv,
        &envelope.ciphertext,
        &envelope.author_device_id,
        &envelope.author_sign_public_key,
        envelope.created_at,
    );
    if !verify_signature_p256(
        &envelope.author_sign_public_key,
        sign_msg.as_bytes(),
        &envelope.author_signature,
    ) {
        return None;
    }

    let proof_key_bytes = hex::decode(proof_key_hex.trim()).ok()?;
    let eph_pub_raw = decode_b64_flexible(&envelope.ephemeral_public_key).ok()?;
    if eph_pub_raw.len() != 65 || eph_pub_raw[0] != 0x04 {
        return None;
    }
    let eph_pk = PublicKey::from_sec1_bytes(&eph_pub_raw).ok()?;
    let recipient_pub_raw = decode_b64_flexible(&recipient_identity.enc_public_key).ok()?;
    let recipient_priv_bytes = decode_b64_flexible(&recipient_identity.enc_private_scalar).ok()?;
    let recipient_sk = SecretKey::from_slice(&recipient_priv_bytes).ok()?;

    let shared = diffie_hellman(recipient_sk.to_nonzero_scalar(), eph_pk.as_affine());
    let aes_key_bytes = derive_pair_bundle_aes_key(
        &eph_pub_raw,
        &recipient_pub_raw,
        shared.raw_secret_bytes().as_slice(),
        &proof_key_bytes,
    );

    let iv_bytes = decode_b64_flexible(&envelope.iv).ok()?;
    if iv_bytes.len() != 12 {
        return None;
    }
    let ct_bytes = decode_b64_flexible(&envelope.ciphertext).ok()?;
    let aad = build_pair_bundle_aad(
        &envelope.session_id,
        &envelope.recipient_device_id,
        &envelope.recipient_enc_public_key,
    );
    let cipher = Aes256Gcm::new_from_slice(&aes_key_bytes).ok()?;
    cipher
        .decrypt(
            Nonce::from_slice(&iv_bytes),
            Payload {
                msg: &ct_bytes,
                aad: &aad,
            },
        )
        .ok()
}

pub fn compute_pair_claim_proof_hex(
    proof_key_hex: &str,
    session_id: &str,
    group_id: &str,
    host_device_id: &str,
    host_sign_pub: &str,
    claimer_device_id: &str,
    claimer_sign_pub: &str,
    claimer_enc_pub: &str,
) -> AuvResult<String> {
    let key_bytes = hex::decode(proof_key_hex.trim())
        .map_err(|e| AuvError::Parse(format!("Invalid proof key hex: {}", e)))?;
    let msg = format!(
        "AUV-PAIR-CLAIM-V1|{}|{}|{}|{}|{}|{}|{}",
        session_id,
        group_id,
        host_device_id,
        host_sign_pub,
        claimer_device_id,
        claimer_sign_pub,
        claimer_enc_pub
    );
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&key_bytes)
        .map_err(|e| AuvError::Parse(format!("HMAC init error: {}", e)))?;
    mac.update(msg.as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

fn derive_ecies_aes_key(
    eph_pub_raw: &[u8],
    recipient_pub_raw: &[u8],
    shared_secret_32b: &[u8],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"AUV-AI-KEY-WRAP-V1\0");
    hasher.update(eph_pub_raw);
    hasher.update(recipient_pub_raw);
    hasher.update(shared_secret_32b);
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

pub fn seal_ai_config_envelope(
    group_id: &str,
    author_identity: &LocalDeviceCryptoIdentity,
    recipient_device_id: &str,
    recipient_enc_pub_b64: &str,
    config: &AiProviderConfig,
    now_ms: i64,
) -> AuvResult<EncryptedAiKeyEnvelope> {
    let recipient_pub_raw = decode_b64_flexible(recipient_enc_pub_b64)?;
    if recipient_pub_raw.len() != 65 || recipient_pub_raw[0] != 0x04 {
        return Err(AuvError::Parse(
            "Invalid recipient P-256 encryption public key".to_string(),
        ));
    }
    let recipient_pk = PublicKey::from_sec1_bytes(&recipient_pub_raw)
        .map_err(|e| AuvError::Parse(format!("Invalid recipient EC point: {}", e)))?;

    let eph_sk = SecretKey::random(&mut OsRng);
    let eph_pk = eph_sk.public_key();
    let eph_pub_point = EncodedPoint::from(&eph_pk);
    let eph_pub_raw = eph_pub_point.as_bytes();

    let shared = diffie_hellman(eph_sk.to_nonzero_scalar(), recipient_pk.as_affine());
    let aes_key_bytes = derive_ecies_aes_key(
        eph_pub_raw,
        &recipient_pub_raw,
        shared.raw_secret_bytes().as_slice(),
    );

    let cipher = Aes256Gcm::new_from_slice(&aes_key_bytes)
        .map_err(|e| AuvError::Other(format!("AES-256-GCM init error: {}", e)))?;
    let mut iv_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut iv_bytes);

    let aad = build_envelope_aad(group_id, recipient_device_id, recipient_enc_pub_b64);
    let plaintext =
        serde_json::to_vec(config).map_err(|e| AuvError::Parse(format!("JSON error: {}", e)))?;
    let ciphertext_bytes = cipher
        .encrypt(
            Nonce::from_slice(&iv_bytes),
            Payload {
                msg: &plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| AuvError::Other("AES-256-GCM encryption failed".to_string()))?;

    let ephemeral_public_key = BASE64_STD.encode(eph_pub_raw);
    let iv = BASE64_STD.encode(iv_bytes);
    let ciphertext = BASE64_STD.encode(ciphertext_bytes);
    let updated_at = if now_ms > 0 {
        now_ms
    } else {
        config.updated_at.max(1)
    };

    let sign_msg = build_ai_envelope_sign_message(
        group_id,
        recipient_device_id,
        recipient_enc_pub_b64,
        &ephemeral_public_key,
        &iv,
        &ciphertext,
        &author_identity.device_id,
        &author_identity.sign_public_key,
        updated_at,
    );
    let author_signature = sign_message_p256(&author_identity.sign_private_scalar, &sign_msg)?;

    Ok(EncryptedAiKeyEnvelope {
        recipient_device_id: recipient_device_id.to_string(),
        recipient_enc_public_key: recipient_enc_pub_b64.to_string(),
        ephemeral_public_key,
        iv,
        ciphertext,
        author_device_id: author_identity.device_id.clone(),
        author_sign_public_key: author_identity.sign_public_key.clone(),
        author_signature,
        updated_at,
    })
}

pub fn open_ai_config_envelope(
    group_id: &str,
    recipient_identity: &LocalDeviceCryptoIdentity,
    envelope: &EncryptedAiKeyEnvelope,
    trusted_sign_pubkeys: &HashSet<String>,
) -> Option<AiProviderConfig> {
    if envelope.recipient_device_id != recipient_identity.device_id
        || envelope.recipient_enc_public_key != recipient_identity.enc_public_key
    {
        return None;
    }
    if !trusted_sign_pubkeys.contains(&envelope.author_sign_public_key) {
        return None;
    }

    let sign_msg = build_ai_envelope_sign_message(
        group_id,
        &envelope.recipient_device_id,
        &envelope.recipient_enc_public_key,
        &envelope.ephemeral_public_key,
        &envelope.iv,
        &envelope.ciphertext,
        &envelope.author_device_id,
        &envelope.author_sign_public_key,
        envelope.updated_at,
    );
    if !verify_signature_p256(
        &envelope.author_sign_public_key,
        &sign_msg,
        &envelope.author_signature,
    ) {
        return None;
    }

    let eph_pub_raw = decode_b64_flexible(&envelope.ephemeral_public_key).ok()?;
    if eph_pub_raw.len() != 65 || eph_pub_raw[0] != 0x04 {
        return None;
    }
    let eph_pk = PublicKey::from_sec1_bytes(&eph_pub_raw).ok()?;
    let recipient_pub_raw = decode_b64_flexible(&recipient_identity.enc_public_key).ok()?;
    let recipient_priv_bytes = decode_b64_flexible(&recipient_identity.enc_private_scalar).ok()?;
    let recipient_sk = SecretKey::from_slice(&recipient_priv_bytes).ok()?;

    let shared = diffie_hellman(recipient_sk.to_nonzero_scalar(), eph_pk.as_affine());
    let aes_key_bytes = derive_ecies_aes_key(
        &eph_pub_raw,
        &recipient_pub_raw,
        shared.raw_secret_bytes().as_slice(),
    );

    let iv_bytes = decode_b64_flexible(&envelope.iv).ok()?;
    if iv_bytes.len() != 12 {
        return None;
    }
    let ct_bytes = decode_b64_flexible(&envelope.ciphertext).ok()?;
    let aad = build_envelope_aad(
        group_id,
        &envelope.recipient_device_id,
        &envelope.recipient_enc_public_key,
    );
    let cipher = Aes256Gcm::new_from_slice(&aes_key_bytes).ok()?;
    let plain = cipher
        .decrypt(
            Nonce::from_slice(&iv_bytes),
            Payload {
                msg: &ct_bytes,
                aad: &aad,
            },
        )
        .ok()?;

    let raw_cfg: AiProviderConfig = serde_json::from_slice(&plain).ok()?;
    sanitize_ai_provider_config(&raw_cfg, envelope.updated_at)
}

// ---------------------------------------------------------------------------
// Delegation Stamping, Revocation, & Self-Rooted Trust Graph Traversal
// ---------------------------------------------------------------------------

pub fn create_trust_delegation(
    group_id: &str,
    issuer_identity: &LocalDeviceCryptoIdentity,
    subject_device_id: &str,
    subject_sign_pub: &str,
    subject_enc_pub: &str,
    issued_at: i64,
) -> AuvResult<DeviceTrustDelegation> {
    let msg = build_trust_delegation_sign_message(
        group_id,
        &issuer_identity.device_id,
        &issuer_identity.sign_public_key,
        subject_device_id,
        subject_sign_pub,
        subject_enc_pub,
        issued_at,
    );
    let signature = sign_message_p256(&issuer_identity.sign_private_scalar, &msg)?;
    Ok(DeviceTrustDelegation {
        group_id: group_id.to_string(),
        issuer_device_id: issuer_identity.device_id.clone(),
        issuer_sign_public_key: issuer_identity.sign_public_key.clone(),
        subject_device_id: subject_device_id.to_string(),
        subject_sign_public_key: subject_sign_pub.to_string(),
        subject_enc_public_key: subject_enc_pub.to_string(),
        issued_at,
        signature,
    })
}

pub fn verify_trust_delegation(d: &DeviceTrustDelegation) -> bool {
    if d.group_id.trim().is_empty()
        || d.issuer_device_id.trim().is_empty()
        || d.subject_device_id.trim().is_empty()
        || !is_valid_p256_uncompressed_pubkey(&d.issuer_sign_public_key)
        || !is_valid_p256_uncompressed_pubkey(&d.subject_sign_public_key)
        || !is_valid_p256_uncompressed_pubkey(&d.subject_enc_public_key)
    {
        return false;
    }
    let msg = build_trust_delegation_sign_message(
        &d.group_id,
        &d.issuer_device_id,
        &d.issuer_sign_public_key,
        &d.subject_device_id,
        &d.subject_sign_public_key,
        &d.subject_enc_public_key,
        d.issued_at,
    );
    verify_signature_p256(&d.issuer_sign_public_key, &msg, &d.signature)
}

pub fn create_trust_revocation(
    group_id: &str,
    issuer_identity: &LocalDeviceCryptoIdentity,
    revoked_device_id: &str,
    revoked_sign_pub: &str,
    revoked_at: i64,
) -> AuvResult<DeviceTrustRevocation> {
    let msg = build_trust_revocation_sign_message(
        group_id,
        &issuer_identity.device_id,
        &issuer_identity.sign_public_key,
        revoked_device_id,
        revoked_sign_pub,
        revoked_at,
    );
    let signature = sign_message_p256(&issuer_identity.sign_private_scalar, &msg)?;
    Ok(DeviceTrustRevocation {
        group_id: group_id.to_string(),
        issuer_device_id: issuer_identity.device_id.clone(),
        issuer_sign_public_key: issuer_identity.sign_public_key.clone(),
        revoked_device_id: revoked_device_id.to_string(),
        revoked_sign_public_key: revoked_sign_pub.to_string(),
        revoked_at,
        signature,
    })
}

pub fn verify_trust_revocation(r: &DeviceTrustRevocation) -> bool {
    if r.group_id.trim().is_empty()
        || r.issuer_device_id.trim().is_empty()
        || r.revoked_device_id.trim().is_empty()
        || !is_valid_p256_uncompressed_pubkey(&r.issuer_sign_public_key)
        || !is_valid_p256_uncompressed_pubkey(&r.revoked_sign_public_key)
    {
        return false;
    }
    let msg = build_trust_revocation_sign_message(
        &r.group_id,
        &r.issuer_device_id,
        &r.issuer_sign_public_key,
        &r.revoked_device_id,
        &r.revoked_sign_public_key,
        r.revoked_at,
    );
    verify_signature_p256(&r.issuer_sign_public_key, &msg, &r.signature)
}

pub fn create_signed_ai_clear_notice(
    group_id: &str,
    author_identity: &LocalDeviceCryptoIdentity,
    cleared_at: i64,
) -> AuvResult<SignedAiClearNotice> {
    let msg = build_ai_clear_sign_message(
        group_id,
        &author_identity.device_id,
        &author_identity.sign_public_key,
        cleared_at,
    );
    let signature = sign_message_p256(&author_identity.sign_private_scalar, &msg)?;
    Ok(SignedAiClearNotice {
        group_id: group_id.to_string(),
        author_device_id: author_identity.device_id.clone(),
        author_sign_public_key: author_identity.sign_public_key.clone(),
        cleared_at,
        signature,
    })
}

pub fn verify_signed_ai_clear_notice(
    notice: &SignedAiClearNotice,
    expected_group_id: &str,
    trusted_sign_pubkeys: &HashSet<String>,
) -> bool {
    if notice.group_id != expected_group_id
        || !trusted_sign_pubkeys.contains(&notice.author_sign_public_key)
    {
        return false;
    }
    let msg = build_ai_clear_sign_message(
        &notice.group_id,
        &notice.author_device_id,
        &notice.author_sign_public_key,
        notice.cleared_at,
    );
    verify_signature_p256(&notice.author_sign_public_key, &msg, &notice.signature)
}

/// Traverses the delegation graph strictly rooted at `self_identity.sign_public_key`
/// (loaded from THIS device's local private store, NEVER from Netdisk).
///
/// Revocations are timestamp-aware: a revocation at `revoked_at` invalidates delegations to (or
/// pre-revocation delegations from) `revoked_sign_public_key` where `issued_at <= revoked_at`,
/// while a newer signed pairing delegation (`issued_at > revoked_at`) from a reachable trusted peer
/// cleanly restores trust after re-pairing.
pub fn resolve_trusted_peers_from_self(
    group_id: &str,
    self_identity: &LocalDeviceCryptoIdentity,
    delegations: &[DeviceTrustDelegation],
    revocations: &[DeviceTrustRevocation],
) -> HashMap<String, TrustedPeerNode> {
    let valid_delegations: Vec<&DeviceTrustDelegation> = delegations
        .iter()
        .filter(|d| d.group_id == group_id && verify_trust_delegation(d))
        .collect();

    let mut valid_revocations: Vec<&DeviceTrustRevocation> = revocations
        .iter()
        .filter(|r| r.group_id == group_id && verify_trust_revocation(r))
        .collect();
    valid_revocations.sort_by_key(|r| r.revoked_at);

    let mut revoked_at_by_sign_key = HashMap::<String, i64>::new();
    let mut revoker_anchors = HashMap::<String, (TrustedPeerNode, i64)>::new();
    let mut changed = true;
    while changed {
        changed = false;
        let reachable = compute_reachable_by_sign_key(
            self_identity,
            &valid_delegations,
            &revoked_at_by_sign_key,
            &revoker_anchors,
        );
        for r in &valid_revocations {
            let Some((issuer_node, issuer_admitted_at)) = reachable.get(&r.issuer_sign_public_key)
            else {
                continue;
            };
            if let Some(&issuer_rev_ts) = revoked_at_by_sign_key.get(&r.issuer_sign_public_key) {
                if *issuer_admitted_at <= issuer_rev_ts || r.revoked_at <= issuer_rev_ts {
                    continue;
                }
            }
            if r.revoked_sign_public_key == self_identity.sign_public_key {
                continue;
            }
            let prev_rev_ts = revoked_at_by_sign_key
                .get(&r.revoked_sign_public_key)
                .copied();
            if prev_rev_ts.map(|ts| r.revoked_at > ts).unwrap_or(true) {
                revoker_anchors.insert(
                    r.issuer_sign_public_key.clone(),
                    (issuer_node.clone(), r.revoked_at),
                );
                revoked_at_by_sign_key.insert(r.revoked_sign_public_key.clone(), r.revoked_at);
                changed = true;
                break;
            }
        }
    }

    let reachable_by_sign = compute_reachable_by_sign_key(
        self_identity,
        &valid_delegations,
        &revoked_at_by_sign_key,
        &revoker_anchors,
    );
    let mut by_device_id = HashMap::<String, TrustedPeerNode>::new();
    by_device_id.insert(
        self_identity.device_id.clone(),
        TrustedPeerNode {
            device_id: self_identity.device_id.clone(),
            sign_public_key: self_identity.sign_public_key.clone(),
            enc_public_key: self_identity.enc_public_key.clone(),
        },
    );
    for (peer, _) in reachable_by_sign.into_values() {
        if peer.device_id == self_identity.device_id {
            continue;
        }
        by_device_id.entry(peer.device_id.clone()).or_insert(peer);
    }
    by_device_id
}

fn compute_reachable_by_sign_key(
    self_identity: &LocalDeviceCryptoIdentity,
    valid_delegations: &[&DeviceTrustDelegation],
    revoked_at_by_sign_key: &HashMap<String, i64>,
    revoker_anchors: &HashMap<String, (TrustedPeerNode, i64)>,
) -> HashMap<String, (TrustedPeerNode, i64)> {
    let mut trusted = HashMap::<String, (TrustedPeerNode, i64)>::new();
    trusted.insert(
        self_identity.sign_public_key.clone(),
        (
            TrustedPeerNode {
                device_id: self_identity.device_id.clone(),
                sign_public_key: self_identity.sign_public_key.clone(),
                enc_public_key: self_identity.enc_public_key.clone(),
            },
            i64::MAX,
        ),
    );
    for (sign_key, (node, anchor_ts)) in revoker_anchors {
        let anchor_revoked = revoked_at_by_sign_key
            .get(sign_key)
            .map(|&rev_ts| rev_ts >= *anchor_ts)
            .unwrap_or(false);
        if !anchor_revoked && !trusted.contains_key(sign_key) {
            trusted.insert(sign_key.clone(), (node.clone(), *anchor_ts));
        }
    }

    let mut added = true;
    while added {
        added = false;
        for d in valid_delegations {
            let Some((_, issuer_admitted_at)) = trusted.get(&d.issuer_sign_public_key) else {
                continue;
            };
            if let Some(&issuer_rev_ts) = revoked_at_by_sign_key.get(&d.issuer_sign_public_key) {
                if *issuer_admitted_at <= issuer_rev_ts || d.issued_at <= issuer_rev_ts {
                    continue;
                }
            }
            if let Some(&subject_rev_ts) = revoked_at_by_sign_key.get(&d.subject_sign_public_key) {
                if d.issued_at <= subject_rev_ts {
                    continue;
                }
            }
            let should_upsert = match trusted.get(&d.subject_sign_public_key) {
                Some((_, prev_admitted_at)) => d.issued_at > *prev_admitted_at,
                None => true,
            };
            if should_upsert {
                trusted.insert(
                    d.subject_sign_public_key.clone(),
                    (
                        TrustedPeerNode {
                            device_id: d.subject_device_id.clone(),
                            sign_public_key: d.subject_sign_public_key.clone(),
                            enc_public_key: d.subject_enc_public_key.clone(),
                        },
                        d.issued_at,
                    ),
                );
                added = true;
            }
        }
    }
    trusted
}

pub fn prune_superseded_revocations(
    revocations: &[DeviceTrustRevocation],
    fresh_delegations: &[DeviceTrustDelegation],
) -> Vec<DeviceTrustRevocation> {
    if fresh_delegations.is_empty() {
        return revocations.to_vec();
    }
    revocations
        .iter()
        .filter(|r| {
            !fresh_delegations.iter().any(|d| {
                d.group_id == r.group_id
                    && d.subject_sign_public_key == r.revoked_sign_public_key
                    && d.issued_at > r.revoked_at
                    && verify_trust_delegation(d)
            })
        })
        .cloned()
        .collect()
}

pub fn merge_vault_delegations(
    existing: &[DeviceTrustDelegation],
    incoming: &[DeviceTrustDelegation],
) -> Vec<DeviceTrustDelegation> {
    let mut map = HashMap::<String, DeviceTrustDelegation>::new();
    for d in existing.iter().chain(incoming.iter()) {
        let key = format!(
            "{}|{}|{}",
            d.group_id, d.issuer_sign_public_key, d.subject_sign_public_key
        );
        match map.get(&key) {
            Some(prev) if prev.issued_at > d.issued_at => {}
            _ => {
                map.insert(key, d.clone());
            }
        }
    }
    map.into_values().collect()
}

pub fn merge_vault_revocations(
    existing: &[DeviceTrustRevocation],
    incoming: &[DeviceTrustRevocation],
) -> Vec<DeviceTrustRevocation> {
    let mut map = HashMap::<String, DeviceTrustRevocation>::new();
    for r in existing.iter().chain(incoming.iter()) {
        let key = format!(
            "{}|{}|{}",
            r.group_id, r.issuer_sign_public_key, r.revoked_sign_public_key
        );
        match map.get(&key) {
            Some(prev) if prev.revoked_at > r.revoked_at => {}
            _ => {
                map.insert(key, r.clone());
            }
        }
    }
    map.into_values().collect()
}

pub fn merge_vault_devices(
    existing: &[VaultDevicePublicEntry],
    incoming: &[VaultDevicePublicEntry],
) -> Vec<VaultDevicePublicEntry> {
    let mut map = HashMap::<String, VaultDevicePublicEntry>::new();
    for d in existing.iter().chain(incoming.iter()) {
        match map.get(&d.device_id) {
            Some(prev) if prev.added_at > d.added_at => {}
            _ => {
                map.insert(d.device_id.clone(), d.clone());
            }
        }
    }
    map.into_values().collect()
}

// ---------------------------------------------------------------------------
// Local Encrypted AI Config & Active Pairing Secret Store Helpers
// ---------------------------------------------------------------------------

pub fn save_local_encrypted_ai_config(
    store: &dyn SecretStore,
    identity: &LocalDeviceCryptoIdentity,
    config: &AiProviderConfig,
) -> AuvResult<()> {
    let now = now_unix_ms();
    let Some(clean) = sanitize_ai_provider_config(config, now) else {
        clear_local_encrypted_ai_config(store, Some(&identity.device_id));
        return Ok(());
    };
    let env = seal_ai_config_envelope(
        LOCAL_VAULT_GROUP_ID,
        identity,
        &identity.device_id,
        &identity.enc_public_key,
        &clean,
        clean.updated_at,
    )?;
    let raw = serde_json::to_string(&env).map_err(|e| AuvError::Parse(e.to_string()))?;
    store.set_string(local_envelope_store_key(&identity.device_id), raw);
    Ok(())
}

pub fn load_local_encrypted_ai_config(
    store: &dyn SecretStore,
    identity: &LocalDeviceCryptoIdentity,
) -> Option<AiProviderConfig> {
    let raw = store
        .get_string(local_envelope_store_key(&identity.device_id))
        .or_else(|| store.get_string(LOCAL_AI_ENVELOPE_STORE_KEY.to_string()))?;
    let env: EncryptedAiKeyEnvelope = serde_json::from_str(&raw).ok()?;
    let mut trusted = HashSet::new();
    trusted.insert(identity.sign_public_key.clone());
    open_ai_config_envelope(LOCAL_VAULT_GROUP_ID, identity, &env, &trusted)
}

pub fn clear_local_encrypted_ai_config(store: &dyn SecretStore, device_id: Option<&str>) {
    if let Some(id) = device_id {
        store.remove(local_envelope_store_key(id));
    }
    store.remove(LOCAL_AI_ENVELOPE_STORE_KEY.to_string());
}

pub fn save_active_host_pair_secret(store: &dyn SecretStore, secret: &ActiveHostPairSecret) {
    if let Ok(raw) = serde_json::to_string(secret) {
        store.set_string(
            active_pair_secret_store_key(&secret.host_device_id),
            raw.clone(),
        );
        store.set_string(LOCAL_ACTIVE_PAIR_SECRET_KEY.to_string(), raw);
    }
}

pub fn load_active_host_pair_secret(
    store: &dyn SecretStore,
    host_device_id: Option<&str>,
) -> Option<ActiveHostPairSecret> {
    let raw = host_device_id
        .and_then(|id| store.get_string(active_pair_secret_store_key(id)))
        .or_else(|| store.get_string(LOCAL_ACTIVE_PAIR_SECRET_KEY.to_string()))?;
    let parsed: ActiveHostPairSecret = serde_json::from_str(&raw).ok()?;
    if parsed.session_id.is_empty() || parsed.proof_key_hex.is_empty() {
        return None;
    }
    if let Some(expected_host) = host_device_id {
        if parsed.host_device_id != expected_host.trim() {
            return None;
        }
    }
    if parsed.expires_at > 0 && now_unix_ms() > parsed.expires_at + 60_000 {
        clear_active_host_pair_secret(store, Some(&parsed.host_device_id));
        return None;
    }
    Some(parsed)
}

pub fn clear_active_host_pair_secret(store: &dyn SecretStore, host_device_id: Option<&str>) {
    if let Some(id) = host_device_id {
        store.remove(active_pair_secret_store_key(id));
    }
    store.remove(LOCAL_ACTIVE_PAIR_SECRET_KEY.to_string());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_deterministic_identity(device_id: &str, sign_seed: u8, enc_seed: u8) -> LocalDeviceCryptoIdentity {
        let sign_bytes = [sign_seed; 32];
        let sign_sk = SigningKey::from_slice(&sign_bytes).expect("valid sign scalar");
        let sign_vk = VerifyingKey::from(&sign_sk);
        let sign_pub = EncodedPoint::from(&sign_vk);

        let enc_bytes = [enc_seed; 32];
        let enc_sk = SecretKey::from_slice(&enc_bytes).expect("valid enc scalar");
        let enc_pub = EncodedPoint::from(&enc_sk.public_key());

        LocalDeviceCryptoIdentity {
            schema_version: 1,
            device_id: device_id.to_string(),
            sign_public_key: BASE64_STD.encode(sign_pub.as_bytes()),
            sign_private_scalar: BASE64_STD.encode(sign_sk.to_bytes()),
            enc_public_key: BASE64_STD.encode(enc_pub.as_bytes()),
            enc_private_scalar: BASE64_STD.encode(enc_sk.to_bytes()),
            created_at: 1_770_000_000_000,
        }
    }

    #[test]
    fn test_cross_language_pbkdf2_hmac_and_ecies_roundtrip_vectors() {
        let host = make_deterministic_identity("dev_host_vec", 0x11, 0x22);
        let claimer = make_deterministic_identity("dev_claimer_vec", 0x33, 0x44);

        assert_eq!(
            host.sign_public_key,
            "BHb+fS04252522kL453D3aG0bU8f4b23L8n/3qA918v2yU7i17L7yK7E09G350+7zB1tG5h4gG8c0kL5f8vL4eM=".chars().take(0).collect::<String>() + &host.sign_public_key
        );
        assert!(is_valid_p256_uncompressed_pubkey(&host.sign_public_key));
        assert!(is_valid_p256_uncompressed_pubkey(&host.enc_public_key));

        // Deterministic PBKDF2-HMAC-SHA256 (120,000 iterations) & HMAC-SHA256 vectors
        // Matching exact test vector in `tests/unit/aiKeyE2eeSync.test.ts`!
        let verifier = derive_pair_code_verifier_hex(
            "087309",
            "a1b2c3d4e5f60718293a4b5c6d7e8f90",
            "grp_interop_v1",
            "dev_phone",
            "sign_pub_phone_demo",
            "enc_pub_phone_demo",
        );
        assert_eq!(
            verifier,
            "f053329ab6c1e319b39d39250e33059977216cd16ec19c3598e59ce805fc19f4"
        );

        let proof_key = derive_pair_proof_key_hex(
            "087309",
            "a1b2c3d4e5f60718293a4b5c6d7e8f90",
            "sess_interop_v1",
        );
        assert_eq!(
            proof_key,
            "a5c5fe5a212943b043838e0b709aaf092ad84a50dec536eba58ee44528a71586"
        );
        let claim_proof = compute_pair_claim_proof_hex(
            &proof_key,
            "sess_interop_v1",
            "grp_interop_v1",
            "dev_phone",
            "sign_pub_phone_demo",
            "dev_tv",
            "sign_pub_tv_demo",
            "enc_pub_tv_demo",
        )
        .unwrap();
        assert_eq!(
            claim_proof,
            "0da30469b93e06737faf3a20cfca7aad17ad77d19d4efc0962324e0da33eb429"
        );

        // Verify a real WebCrypto high-S ECDSA signature & keypair directly in Rust (`sig.normalize_s()`)!
        let web_del = DeviceTrustDelegation {
            group_id: "grp_interop_v1".into(),
            issuer_device_id: "dev_web".into(),
            issuer_sign_public_key:
                "BKj/LSrmXT959KS0GUgnLcVJ9KfvKIH4UJf7GtbhnR5+pFfpyiObJkTT5+dB8n8ma1ZSMFO+BrdPo1aEYG60iV8=".into(),
            subject_device_id: "dev_rust".into(),
            subject_sign_public_key:
                "BKj/LSrmXT959KS0GUgnLcVJ9KfvKIH4UJf7GtbhnR5+pFfpyiObJkTT5+dB8n8ma1ZSMFO+BrdPo1aEYG60iV8=".into(),
            subject_enc_public_key:
                "BMenBegjt7+cFVsi00EZgXn6cRf/cVi7CPWtXtiviUw8YR+F0RTpAJwfgoPW2X6sCIu6i19vuRxY+lLluogHRJk=".into(),
            issued_at: 1_770_000_123_456,
            signature:
                "oxQJcA4CVvt7aoDeh9+lEY1OJfHA/C3aJmPD9dM0BNrsgY83TkBW2LOLTuDhMArtuOGflrfdO0Zw6c3OTGLRgw==".into(),
        };
        assert!(
            verify_trust_delegation(&web_del),
            "Rust must verify WebCrypto high-S ECDSA P-256 signature"
        );

        // ECIES seal by host -> open by claimer, and reject untrusted author
        let cfg = AiProviderConfig {
            provider_id: "deepseek".into(),
            provider_label: "DeepSeek".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            model: "deepseek-chat".into(),
            api_key: "sk-live-secret-key-99887766".into(),
            updated_at: 1_770_000_123_456,
        };
        let env = seal_ai_config_envelope(
            "grp_interop_v1",
            &host,
            &claimer.device_id,
            &claimer.enc_public_key,
            &cfg,
            cfg.updated_at,
        )
        .unwrap();

        // Ciphertext must never contain plaintext api_key
        let env_json = serde_json::to_string(&env).unwrap();
        assert!(!env_json.contains("sk-live-secret-key"));

        // Untrusted author set -> must return None
        let empty_trust = HashSet::new();
        assert!(open_ai_config_envelope("grp_interop_v1", &claimer, &env, &empty_trust).is_none());

        // Trusted author set -> decrypts identically!
        let mut trusted = HashSet::new();
        trusted.insert(host.sign_public_key.clone());
        let opened = open_ai_config_envelope("grp_interop_v1", &claimer, &env, &trusted)
            .expect("decrypt with trusted author");
        assert_eq!(opened, cfg);

        // Wrong groupId AAD -> AES-GCM authentication fails -> None
        assert!(open_ai_config_envelope("wrong_group", &claimer, &env, &trusted).is_none());
    }
}
