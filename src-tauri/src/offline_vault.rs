//! Desktop App-Private Encrypted Offline Video Vault & Authenticated Loopback Streamer.
//!
//! Security & Isolation Guarantees:
//! - Zero complete `.mp4` / `.mkv` / `.ts` files ever touch the filesystem.
//! - Progressive media is split into 2 MiB encrypted `.auvc` blocks (`b_XXXXXX.auvc`);
//!   HLS streams store encrypted `.auvc` segments, encrypted `.auvk` keys, encrypted init maps,
//!   and an encrypted template playlist (`playlist.auvp`).
//! - Per-entry random 256-bit DEK wrapped by a per-install 256-bit master key via AES-256-GCM;
//!   all payload bytes are encrypted with AES-256-CTR supporting O(1) arbitrary byte-offset Seek.
//! - Local loopback HTTP streamer binds strictly to `127.0.0.1:0` and requires a per-launch
//!   cryptographically random 256-bit in-RAM token (`?vt=<64hex>`) on EVERY request (403 otherwise).
//!   Both native `libmpv` (HDR) and WebView `<video>`/`hls.js` play offline seamlessly with zero
//!   temp plaintext files on disk.

use aes::cipher::{BlockEncrypt, KeyInit};
use aes::Aes256;
use aes_gcm::aead::{Aead, OsRng, rand_core::RngCore};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;
use url::Url;

pub const BLOCK_SIZE_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB encrypted blocks
pub const MIN_FREE_SPACE_BYTES: u64 = 500 * 1024 * 1024; // 500 MiB headroom
const HLS_CONCURRENCY: usize = 4;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OfflineCacheStatus {
    Queued,
    Resolving,
    Downloading,
    Paused,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OfflineStreamKind {
    Progressive,
    Hls,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CachedSubtitleMeta {
    pub index: usize,
    pub name: String,
    pub lang: Option<String>,
    pub format: Option<String>,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedEntryKey {
    pub wrapped_key_b64: String,
    pub gcm_iv_b64: String,
    pub salt_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineCacheManifest {
    pub version: u32,
    pub entry_id: String,
    pub wrapped_key: WrappedEntryKey,
    pub stream_kind: OfflineStreamKind,
    pub mime_type: String,
    pub total_bytes: u64,
    pub block_size_bytes: u64,
    pub total_blocks: usize,
    pub completed_blocks: usize,
    pub hls_key_count: usize,
    pub hls_map_count: usize,
    pub subtitles: Vec<CachedSubtitleMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineCacheEntry {
    pub entry_id: String,
    pub series_key: String,
    pub vod_id: String,
    pub site_key: String,
    pub site_name: String,
    pub vod_name: String,
    pub vod_pic: String,
    pub vod_year: Option<String>,
    pub vod_remarks: Option<String>,
    pub line_name: String,
    pub episode_index: usize,
    pub episode_name: String,
    pub episode_url: String,
    pub prefer_raw: bool,
    pub total_real_episodes: usize,
    pub stream_kind: OfflineStreamKind,
    pub mime_type: String,
    pub resolution_label: Option<String>,
    pub is_hdr: bool,
    pub status: OfflineCacheStatus,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub completed_blocks: usize,
    pub total_blocks: usize,
    pub speed_bps: u64,
    pub error_message: Option<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub include_danmaku: bool,
    pub danmaku_count: u32,
    pub danmaku_ready: bool,
    pub cached_subtitles: Vec<CachedSubtitleMeta>,
    pub last_position_ms: u64,
    pub duration_ms: u64,
    pub cover_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OfflineCacheIndex {
    version: u32,
    entries: Vec<OfflineCacheEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineCacheEnqueueInput {
    pub series_key: String,
    pub vod_id: String,
    pub site_key: String,
    pub site_name: String,
    pub vod_name: String,
    pub vod_pic: String,
    pub vod_year: Option<String>,
    pub vod_remarks: Option<String>,
    pub line_name: String,
    pub episode_index: usize,
    pub episode_name: String,
    pub episode_url: String,
    pub prefer_raw: bool,
    pub total_real_episodes: usize,
    pub include_danmaku: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineSubtitleInput {
    pub url: String,
    pub name: String,
    pub lang: Option<String>,
    pub format: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineResolvedStreamInput {
    pub stream_url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub content_type: Option<String>,
    pub resolution_label: Option<String>,
    #[serde(default)]
    pub is_hdr: bool,
    pub cover_url: Option<String>,
    #[serde(default)]
    pub subtitles: Vec<OfflineSubtitleInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDanmakuItem {
    pub time_ms: u64,
    pub text: String,
    pub color: String,
    pub mode: u8,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineCacheStats {
    pub vault_used_bytes: u64,
    pub device_available_bytes: u64,
    pub vault_port: u16,
    pub vault_token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflinePlaybackSubtitle {
    pub url: String,
    pub name: String,
    pub lang: Option<String>,
    pub format: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflinePlaybackInfo {
    pub entry_id: String,
    pub playback_url: String,
    pub stream_kind: OfflineStreamKind,
    pub mime_type: String,
    pub cover_url: Option<String>,
    pub subtitles: Vec<OfflinePlaybackSubtitle>,
    pub last_position_ms: u64,
    pub duration_ms: u64,
    pub danmaku_count: u32,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    OsRng.fill_bytes(&mut buf);
    buf
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn sanitize_entry_id(id: &str) -> Result<&str, String> {
    if id.is_empty() || id.len() > 64 {
        return Err("invalid entry id".to_string());
    }
    if !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return Err("invalid entry id characters".to_string());
    }
    Ok(id)
}

/// Pure-Rust NIST AES-256-CTR with exact arbitrary byte-offset Seek.
/// Counter IV = SHA-256(salt || file_id)[0..16] interpreted as big-endian u128,
/// incremented by `byte_offset / 16`. Encryption and decryption are identical XOR.
pub fn derive_file_iv(salt: &[u8], file_id: &str) -> [u8; 16] {
    let mut hasher = Sha256::new();
    hasher.update(salt);
    hasher.update(file_id.as_bytes());
    let digest = hasher.finalize();
    let mut iv = [0u8; 16];
    iv.copy_from_slice(&digest[..16]);
    iv
}

pub fn aes256_ctr_xor_at_offset(
    dek: &[u8; 32],
    base_iv: &[u8; 16],
    byte_offset: u64,
    data: &mut [u8],
) {
    if data.is_empty() {
        return;
    }
    let cipher = Aes256::new(dek.into());
    let base_counter = u128::from_be_bytes(*base_iv);
    let mut pos = 0usize;
    let mut cur_offset = byte_offset;

    while pos < data.len() {
        let block_idx = cur_offset / 16;
        let in_block = (cur_offset % 16) as usize;
        let ctr = base_counter.wrapping_add(block_idx as u128).to_be_bytes();
        let mut ks = aes::Block::from(ctr);
        cipher.encrypt_block(&mut ks);

        let take = (16 - in_block).min(data.len() - pos);
        for i in 0..take {
            data[pos + i] ^= ks[in_block + i];
        }
        pos += take;
        cur_offset += take as u64;
    }
}

pub fn wrap_dek(master_key: &[u8; 32], dek: &[u8; 32], salt: &[u8; 16]) -> Result<WrappedEntryKey, String> {
    let cipher = Aes256Gcm::new(master_key.into());
    let iv = random_bytes::<12>();
    let nonce = Nonce::from_slice(&iv);
    let wrapped = cipher
        .encrypt(nonce, dek.as_ref())
        .map_err(|e| format!("wrap dek failed: {}", e))?;
    Ok(WrappedEntryKey {
        wrapped_key_b64: B64.encode(wrapped),
        gcm_iv_b64: B64.encode(iv),
        salt_b64: B64.encode(salt),
    })
}

pub fn unwrap_dek(master_key: &[u8; 32], wrapped: &WrappedEntryKey) -> Result<([u8; 32], Vec<u8>), String> {
    let cipher = Aes256Gcm::new(master_key.into());
    let iv_bytes = B64
        .decode(&wrapped.gcm_iv_b64)
        .map_err(|e| format!("bad gcm iv: {}", e))?;
    if iv_bytes.len() != 12 {
        return Err("invalid gcm iv length".to_string());
    }
    let ct = B64
        .decode(&wrapped.wrapped_key_b64)
        .map_err(|e| format!("bad wrapped key: {}", e))?;
    let pt = cipher
        .decrypt(Nonce::from_slice(&iv_bytes), ct.as_ref())
        .map_err(|e| format!("unwrap dek failed: {}", e))?;
    if pt.len() != 32 {
        return Err("invalid dek length".to_string());
    }
    let mut dek = [0u8; 32];
    dek.copy_from_slice(&pt);
    let salt = B64
        .decode(&wrapped.salt_b64)
        .map_err(|e| format!("bad salt: {}", e))?;
    Ok((dek, salt))
}

#[cfg(unix)]
pub fn available_disk_space(path: &Path) -> u64 {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = match CString::new(path.as_os_str().as_bytes()) {
        Ok(p) => p,
        Err(_) => return u64::MAX,
    };
    unsafe {
        let mut st: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(c_path.as_ptr(), &mut st) == 0 {
            (st.f_bavail as u64).saturating_mul(st.f_frsize as u64)
        } else {
            u64::MAX
        }
    }
}

#[cfg(windows)]
pub fn available_disk_space(path: &Path) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut avail: u64 = 0;
    let mut total: u64 = 0;
    let mut free: u64 = 0;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    if ok != 0 {
        avail
    } else {
        u64::MAX
    }
}

#[cfg(not(any(unix, windows)))]
pub fn available_disk_space(_path: &Path) -> u64 {
    u64::MAX
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(rd) = fs::read_dir(dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p));
            } else if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("write tmp failed: {}", e))?;
    fs::rename(&tmp, path).map_err(|e| format!("rename atomic failed: {}", e))
}

pub struct VaultCore {
    root_dir: PathBuf,
    master_key: [u8; 32],
    index_lock: Mutex<()>,
    key_cache: Mutex<HashMap<String, ([u8; 32], Vec<u8>)>>,
    manifest_cache: Mutex<HashMap<String, OfflineCacheManifest>>,
}

impl VaultCore {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        let root_dir = app_data_dir.join("auv_vault");
        fs::create_dir_all(&root_dir).map_err(|e| format!("create vault dir failed: {}", e))?;

        let key_path = root_dir.join(".vault_master.key");
        let master_key = if key_path.exists() {
            let bytes = fs::read(&key_path).map_err(|e| format!("read master key failed: {}", e))?;
            if bytes.len() == 32 {
                let mut k = [0u8; 32];
                k.copy_from_slice(&bytes);
                k
            } else {
                let k = random_bytes::<32>();
                write_master_key_file(&key_path, &k)?;
                k
            }
        } else {
            let k = random_bytes::<32>();
            write_master_key_file(&key_path, &k)?;
            k
        };

        let vault = Self {
            root_dir,
            master_key,
            index_lock: Mutex::new(()),
            key_cache: Mutex::new(HashMap::new()),
            manifest_cache: Mutex::new(HashMap::new()),
        };

        // Mark any entries interrupted by previous crash/kill as PAUSED
        let entries = vault.load_entries();
        let mut changed = false;
        let normalized: Vec<OfflineCacheEntry> = entries
            .into_iter()
            .map(|mut e| {
                if matches!(e.status, OfflineCacheStatus::Downloading | OfflineCacheStatus::Resolving) {
                    e.status = OfflineCacheStatus::Paused;
                    e.speed_bps = 0;
                    changed = true;
                }
                e
            })
            .collect();
        if changed {
            let _ = vault.save_entries(&normalized);
        }

        Ok(vault)
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    fn index_path(&self) -> PathBuf {
        self.root_dir.join("index.json")
    }

    pub fn entry_dir(&self, entry_id: &str) -> Result<PathBuf, String> {
        let clean = sanitize_entry_id(entry_id)?;
        Ok(self.root_dir.join(clean))
    }

    pub fn block_path(&self, entry_id: &str, block_idx: usize) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join(format!("b_{:06}.auvc", block_idx)))
    }

    pub fn hls_segment_path(&self, entry_id: &str, seg_idx: usize) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join(format!("s_{:06}.auvc", seg_idx)))
    }

    pub fn hls_key_path(&self, entry_id: &str, key_idx: usize) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join(format!("k_{:04}.auvk", key_idx)))
    }

    pub fn hls_map_path(&self, entry_id: &str, map_idx: usize) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join(format!("m_{:04}.auvc", map_idx)))
    }

    pub fn playlist_path(&self, entry_id: &str) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join("playlist.auvp"))
    }

    pub fn danmaku_path(&self, entry_id: &str) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join("danmaku.auvd"))
    }

    pub fn cover_path(&self, entry_id: &str) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join("cover.auvi"))
    }

    pub fn subtitle_path(&self, entry_id: &str, sub_idx: usize) -> Result<PathBuf, String> {
        Ok(self.entry_dir(entry_id)?.join(format!("sub_{}.auvs", sub_idx)))
    }

    pub fn load_entries(&self) -> Vec<OfflineCacheEntry> {
        let _guard = self.index_lock.lock().unwrap();
        let path = self.index_path();
        if !path.exists() {
            return Vec::new();
        }
        fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<OfflineCacheIndex>(&b).ok())
            .map(|idx| idx.entries)
            .unwrap_or_default()
    }

    pub fn save_entries(&self, entries: &[OfflineCacheEntry]) -> Result<(), String> {
        let _guard = self.index_lock.lock().unwrap();
        let idx = OfflineCacheIndex {
            version: 1,
            entries: entries.to_vec(),
        };
        let bytes = serde_json::to_vec(&idx).map_err(|e| e.to_string())?;
        write_atomic(&self.index_path(), &bytes)
    }

    pub fn update_entry<F>(&self, entry_id: &str, f: F) -> Vec<OfflineCacheEntry>
    where
        F: FnOnce(&mut OfflineCacheEntry),
    {
        let _guard = self.index_lock.lock().unwrap();
        let path = self.index_path();
        let mut entries = if path.exists() {
            fs::read(&path)
                .ok()
                .and_then(|b| serde_json::from_slice::<OfflineCacheIndex>(&b).ok())
                .map(|i| i.entries)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let mut found = false;
        for e in &mut entries {
            if e.entry_id == entry_id {
                f(e);
                found = true;
                break;
            }
        }
        if found {
            let idx = OfflineCacheIndex {
                version: 1,
                entries: entries.clone(),
            };
            if let Ok(bytes) = serde_json::to_vec(&idx) {
                let _ = write_atomic(&path, &bytes);
            }
        }
        entries
    }

    pub fn get_entry(&self, entry_id: &str) -> Option<OfflineCacheEntry> {
        self.load_entries().into_iter().find(|e| e.entry_id == entry_id)
    }

    pub fn load_manifest(&self, entry_id: &str) -> Result<OfflineCacheManifest, String> {
        if let Some(m) = self.manifest_cache.lock().unwrap().get(entry_id).cloned() {
            return Ok(m);
        }
        let path = self.entry_dir(entry_id)?.join("manifest.auvm");
        let bytes = fs::read(&path).map_err(|e| format!("read manifest failed: {}", e))?;
        let m: OfflineCacheManifest =
            serde_json::from_slice(&bytes).map_err(|e| format!("parse manifest failed: {}", e))?;
        self.manifest_cache
            .lock()
            .unwrap()
            .insert(entry_id.to_string(), m.clone());
        Ok(m)
    }

    pub fn save_manifest(&self, manifest: &OfflineCacheManifest) -> Result<(), String> {
        let dir = self.entry_dir(&manifest.entry_id)?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec(manifest).map_err(|e| e.to_string())?;
        write_atomic(&dir.join("manifest.auvm"), &bytes)?;
        self.manifest_cache
            .lock()
            .unwrap()
            .insert(manifest.entry_id.clone(), manifest.clone());
        Ok(())
    }

    pub fn get_or_create_manifest(
        &self,
        entry_id: &str,
        stream_kind: OfflineStreamKind,
        mime_type: &str,
        total_bytes: u64,
        total_blocks: usize,
    ) -> Result<OfflineCacheManifest, String> {
        if let Ok(mut existing) = self.load_manifest(entry_id) {
            existing.stream_kind = stream_kind;
            if !mime_type.is_empty() {
                existing.mime_type = mime_type.to_string();
            }
            if total_bytes > 0 {
                existing.total_bytes = total_bytes;
            }
            if total_blocks > 0 {
                existing.total_blocks = total_blocks;
            }
            self.save_manifest(&existing)?;
            return Ok(existing);
        }
        let dek = random_bytes::<32>();
        let salt = random_bytes::<16>();
        let wrapped = wrap_dek(&self.master_key, &dek, &salt)?;
        let m = OfflineCacheManifest {
            version: 1,
            entry_id: entry_id.to_string(),
            wrapped_key: wrapped,
            stream_kind,
            mime_type: mime_type.to_string(),
            total_bytes,
            block_size_bytes: BLOCK_SIZE_BYTES,
            total_blocks,
            completed_blocks: 0,
            hls_key_count: 0,
            hls_map_count: 0,
            subtitles: Vec::new(),
        };
        self.save_manifest(&m)?;
        self.key_cache
            .lock()
            .unwrap()
            .insert(entry_id.to_string(), (dek, salt.to_vec()));
        Ok(m)
    }

    fn get_dek_and_salt(&self, entry_id: &str) -> Result<([u8; 32], Vec<u8>), String> {
        if let Some(pair) = self.key_cache.lock().unwrap().get(entry_id).cloned() {
            return Ok(pair);
        }
        let m = self.load_manifest(entry_id)?;
        let pair = unwrap_dek(&self.master_key, &m.wrapped_key)?;
        self.key_cache
            .lock()
            .unwrap()
            .insert(entry_id.to_string(), pair.clone());
        Ok(pair)
    }

    pub fn write_encrypted_file(
        &self,
        entry_id: &str,
        file_id: &str,
        path: &Path,
        plaintext: &[u8],
    ) -> Result<(), String> {
        let (dek, salt) = self.get_dek_and_salt(entry_id)?;
        let iv = derive_file_iv(&salt, file_id);
        let mut buf = plaintext.to_vec();
        aes256_ctr_xor_at_offset(&dek, &iv, 0, &mut buf);
        write_atomic(path, &buf)
    }

    pub fn read_encrypted_file_range(
        &self,
        entry_id: &str,
        file_id: &str,
        path: &Path,
        offset: u64,
        length: usize,
    ) -> Result<Vec<u8>, String> {
        let meta = fs::metadata(path).map_err(|e| format!("missing encrypted file: {}", e))?;
        let file_len = meta.len();
        if offset >= file_len {
            return Ok(Vec::new());
        }
        let avail = (file_len - offset) as usize;
        let to_read = if length == 0 { avail } else { length.min(avail) };
        let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; to_read];
        f.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let (dek, salt) = self.get_dek_and_salt(entry_id)?;
        let iv = derive_file_iv(&salt, file_id);
        aes256_ctr_xor_at_offset(&dek, &iv, offset, &mut buf);
        Ok(buf)
    }

    /// Reads an arbitrary byte range `[start, end_inclusive]` across encrypted 2 MiB `.auvc` blocks
    /// with O(1) seek time and zero temporary files.
    pub fn read_progressive_range(
        &self,
        entry_id: &str,
        start: u64,
        end_inclusive: u64,
    ) -> Result<Vec<u8>, String> {
        let manifest = self.load_manifest(entry_id)?;
        if manifest.total_bytes == 0 || start >= manifest.total_bytes || end_inclusive < start {
            return Ok(Vec::new());
        }
        let clamped_end = end_inclusive.min(manifest.total_bytes - 1);
        let total_len = (clamped_end - start + 1) as usize;
        let block_size = manifest.block_size_bytes.max(1);
        let (dek, salt) = self.get_dek_and_salt(entry_id)?;

        let mut out = Vec::with_capacity(total_len);
        let mut cursor = start;
        while cursor <= clamped_end {
            let block_idx = (cursor / block_size) as usize;
            let in_block_offset = cursor % block_size;
            let block_rem = block_size - in_block_offset;
            let want = (clamped_end - cursor + 1).min(block_rem) as usize;
            let b_path = self.block_path(entry_id, block_idx)?;
            let mut f = fs::File::open(&b_path)
                .map_err(|e| format!("missing block {}: {}", block_idx, e))?;
            f.seek(SeekFrom::Start(in_block_offset))
                .map_err(|e| e.to_string())?;
            let mut chunk = vec![0u8; want];
            f.read_exact(&mut chunk).map_err(|e| e.to_string())?;
            let file_id = format!("b_{:06}", block_idx);
            let iv = derive_file_iv(&salt, &file_id);
            aes256_ctr_xor_at_offset(&dek, &iv, in_block_offset, &mut chunk);
            out.extend_from_slice(&chunk);
            cursor += want as u64;
        }
        Ok(out)
    }

    pub fn save_danmaku(
        &self,
        entry_id: &str,
        comments: &[OfflineDanmakuItem],
    ) -> Result<u32, String> {
        let _ = self.get_or_create_manifest(
            entry_id,
            OfflineStreamKind::Progressive,
            "video/mp4",
            0,
            0,
        )?;
        let json = serde_json::to_vec(comments).map_err(|e| e.to_string())?;
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&json).map_err(|e| e.to_string())?;
        let gz = encoder.finish().map_err(|e| e.to_string())?;
        let path = self.danmaku_path(entry_id)?;
        self.write_encrypted_file(entry_id, "danmaku", &path, &gz)?;
        let count = comments.len() as u32;
        self.update_entry(entry_id, |e| {
            e.danmaku_count = count;
            e.danmaku_ready = true;
            e.updated_at_ms = now_ms();
        });
        Ok(count)
    }

    pub fn load_danmaku(&self, entry_id: &str) -> Result<Vec<OfflineDanmakuItem>, String> {
        let path = self.danmaku_path(entry_id)?;
        if !path.exists() {
            return Ok(Vec::new());
        }
        let gz = self.read_encrypted_file_range(entry_id, "danmaku", &path, 0, 0)?;
        let mut dec = GzDecoder::new(gz.as_slice());
        let mut raw = Vec::new();
        dec.read_to_end(&mut raw).map_err(|e| e.to_string())?;
        serde_json::from_slice(&raw).map_err(|e| e.to_string())
    }

    pub fn delete_entries(&self, entry_ids: &HashSet<String>) -> Vec<OfflineCacheEntry> {
        for id in entry_ids {
            if let Ok(dir) = self.entry_dir(id) {
                let _ = fs::remove_dir_all(&dir);
            }
            self.key_cache.lock().unwrap().remove(id);
            self.manifest_cache.lock().unwrap().remove(id);
        }
        let entries: Vec<OfflineCacheEntry> = self
            .load_entries()
            .into_iter()
            .filter(|e| !entry_ids.contains(&e.entry_id))
            .collect();
        let _ = self.save_entries(&entries);
        entries
    }

    pub fn used_bytes(&self) -> u64 {
        dir_size_bytes(&self.root_dir)
    }

    pub fn available_bytes(&self) -> u64 {
        available_disk_space(&self.root_dir)
    }

    pub fn has_sufficient_free_space(&self) -> bool {
        self.available_bytes() >= MIN_FREE_SPACE_BYTES
    }
}

fn write_master_key_file(path: &Path, key: &[u8; 32]) -> Result<(), String> {
    write_atomic(path, key)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Shared Tauri state owning the vault core, loopback HTTP server port & random per-launch token,
/// and active download cancellation handles.
#[derive(Clone)]
pub struct OfflineVaultState {
    inner: Arc<Mutex<Option<Arc<VaultCore>>>>,
    vault_port: Arc<AtomicU16>,
    vault_token: Arc<String>,
    active_downloads: Arc<Mutex<HashMap<String, (Arc<AtomicBool>, JoinHandle<()>)>>>,
    http_client: Client,
}

impl Default for OfflineVaultState {
    fn default() -> Self {
        let token_bytes = random_bytes::<32>();
        let token = hex::encode(token_bytes);
        let http_client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            inner: Arc::new(Mutex::new(None)),
            vault_port: Arc::new(AtomicU16::new(0)),
            vault_token: Arc::new(token),
            active_downloads: Arc::new(Mutex::new(HashMap::new())),
            http_client,
        }
    }
}

impl OfflineVaultState {
    pub fn init_with_dir(&self, app_data_dir: &Path) -> Result<Arc<VaultCore>, String> {
        let mut guard = self.inner.lock().unwrap();
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }
        let core = Arc::new(VaultCore::open(app_data_dir)?);
        *guard = Some(core.clone());
        Ok(core)
    }

    pub fn vault(&self) -> Result<Arc<VaultCore>, String> {
        self.inner
            .lock()
            .unwrap()
            .as_ref()
            .cloned()
            .ok_or_else(|| "离线缓存库尚未初始化".to_string())
    }

    pub fn port(&self) -> u16 {
        self.vault_port.load(Ordering::Relaxed)
    }

    pub fn token(&self) -> &str {
        self.vault_token.as_str()
    }

    pub async fn spawn_loopback_server(&self, app_data_dir: PathBuf) -> Result<u16, String> {
        let core = self.init_with_dir(&app_data_dir)?;
        let token = self.vault_token.clone();
        let port_holder = self.vault_port.clone();

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("bind vault loopback failed: {}", e))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("local_addr failed: {}", e))?
            .port();
        port_holder.store(port, Ordering::Relaxed);

        let router_state = LoopbackServerState {
            vault: core,
            token,
            port,
        };

        let app = Router::new()
            .route(
                "/vault/:entry_id/stream",
                get(serve_progressive).head(serve_progressive),
            )
            .route("/vault/:entry_id/playlist.m3u8", get(serve_playlist))
            .route("/vault/:entry_id/seg/:idx", get(serve_hls_segment))
            .route("/vault/:entry_id/key/:idx", get(serve_hls_key))
            .route("/vault/:entry_id/map/:idx", get(serve_hls_map))
            .route("/vault/:entry_id/sub/:sub_name", get(serve_subtitle))
            .route("/vault/:entry_id/cover", get(serve_cover))
            .with_state(router_state);

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Ok(port)
    }

    pub fn stats(&self) -> Result<OfflineCacheStats, String> {
        let vault = self.vault()?;
        Ok(OfflineCacheStats {
            vault_used_bytes: vault.used_bytes(),
            device_available_bytes: vault.available_bytes(),
            vault_port: self.port(),
            vault_token: self.token().to_string(),
        })
    }

    pub fn list(&self) -> Result<Vec<OfflineCacheEntry>, String> {
        Ok(self.vault()?.load_entries())
    }

    pub fn enqueue(&self, inputs: Vec<OfflineCacheEnqueueInput>) -> Result<Vec<OfflineCacheEntry>, String> {
        let vault = self.vault()?;
        let mut entries = vault.load_entries();
        let now = now_ms();
        let mut added = 0u64;

        for inp in inputs {
            if inp.episode_url.trim().is_empty() {
                continue;
            }
            if let Some(prev) = entries.iter_mut().find(|e| {
                e.series_key == inp.series_key
                    && e.line_name == inp.line_name
                    && e.episode_url == inp.episode_url
            }) {
                if matches!(
                    prev.status,
                    OfflineCacheStatus::Completed
                        | OfflineCacheStatus::Queued
                        | OfflineCacheStatus::Resolving
                        | OfflineCacheStatus::Downloading
                ) {
                    continue;
                }
                prev.status = OfflineCacheStatus::Queued;
                prev.error_message = None;
                prev.speed_bps = 0;
                prev.include_danmaku = inp.include_danmaku;
                prev.updated_at_ms = now + added;
                added += 1;
                continue;
            }

            let id_bytes = random_bytes::<8>();
            let entry_id = format!("auv_{}", hex::encode(id_bytes));
            entries.push(OfflineCacheEntry {
                entry_id,
                series_key: inp.series_key,
                vod_id: inp.vod_id,
                site_key: inp.site_key,
                site_name: inp.site_name,
                vod_name: inp.vod_name,
                vod_pic: inp.vod_pic,
                vod_year: inp.vod_year,
                vod_remarks: inp.vod_remarks,
                line_name: inp.line_name,
                episode_index: inp.episode_index,
                episode_name: inp.episode_name,
                episode_url: inp.episode_url,
                prefer_raw: inp.prefer_raw,
                total_real_episodes: inp.total_real_episodes,
                stream_kind: OfflineStreamKind::Progressive,
                mime_type: "video/mp4".to_string(),
                resolution_label: None,
                is_hdr: false,
                status: OfflineCacheStatus::Queued,
                downloaded_bytes: 0,
                total_bytes: 0,
                completed_blocks: 0,
                total_blocks: 0,
                speed_bps: 0,
                error_message: None,
                created_at_ms: now + added,
                updated_at_ms: now + added,
                include_danmaku: inp.include_danmaku,
                danmaku_count: 0,
                danmaku_ready: false,
                cached_subtitles: Vec::new(),
                last_position_ms: 0,
                duration_ms: 0,
                cover_ready: false,
            });
            added += 1;
        }

        vault.save_entries(&entries)?;
        Ok(entries)
    }

    pub fn mark_resolving(&self, entry_id: &str) -> Result<Vec<OfflineCacheEntry>, String> {
        let vault = self.vault()?;
        Ok(vault.update_entry(entry_id, |e| {
            if e.status != OfflineCacheStatus::Completed {
                e.status = OfflineCacheStatus::Resolving;
                e.error_message = None;
                e.updated_at_ms = now_ms();
            }
        }))
    }

    pub fn mark_failed(&self, entry_id: &str, message: String) -> Result<Vec<OfflineCacheEntry>, String> {
        let vault = self.vault()?;
        Ok(vault.update_entry(entry_id, |e| {
            if e.status != OfflineCacheStatus::Completed && e.status != OfflineCacheStatus::Paused {
                e.status = OfflineCacheStatus::Failed;
                e.speed_bps = 0;
                e.error_message = Some(message);
                e.updated_at_ms = now_ms();
            }
        }))
    }

    pub fn pause(&self, entry_id: &str) -> Result<Vec<OfflineCacheEntry>, String> {
        self.cancel_active_download(entry_id);
        let vault = self.vault()?;
        Ok(vault.update_entry(entry_id, |e| {
            if e.status != OfflineCacheStatus::Completed {
                e.status = OfflineCacheStatus::Paused;
                e.speed_bps = 0;
                e.updated_at_ms = now_ms();
            }
        }))
    }

    pub fn resume(&self, entry_id: &str) -> Result<Vec<OfflineCacheEntry>, String> {
        let vault = self.vault()?;
        Ok(vault.update_entry(entry_id, |e| {
            if e.status != OfflineCacheStatus::Completed {
                e.status = OfflineCacheStatus::Queued;
                e.error_message = None;
                e.speed_bps = 0;
                e.updated_at_ms = now_ms();
            }
        }))
    }

    pub fn pause_all(&self) -> Result<Vec<OfflineCacheEntry>, String> {
        let ids: Vec<String> = self.active_downloads.lock().unwrap().keys().cloned().collect();
        for id in ids {
            self.cancel_active_download(&id);
        }
        let vault = self.vault()?;
        let mut entries = vault.load_entries();
        for e in &mut entries {
            if matches!(
                e.status,
                OfflineCacheStatus::Queued
                    | OfflineCacheStatus::Resolving
                    | OfflineCacheStatus::Downloading
            ) {
                e.status = OfflineCacheStatus::Paused;
                e.speed_bps = 0;
                e.updated_at_ms = now_ms();
            }
        }
        vault.save_entries(&entries)?;
        Ok(entries)
    }

    pub fn resume_all(&self) -> Result<Vec<OfflineCacheEntry>, String> {
        let vault = self.vault()?;
        let mut entries = vault.load_entries();
        for e in &mut entries {
            if matches!(e.status, OfflineCacheStatus::Paused | OfflineCacheStatus::Failed) {
                e.status = OfflineCacheStatus::Queued;
                e.error_message = None;
                e.speed_bps = 0;
                e.updated_at_ms = now_ms();
            }
        }
        vault.save_entries(&entries)?;
        Ok(entries)
    }

    pub fn delete_entries(&self, entry_ids: Vec<String>) -> Result<Vec<OfflineCacheEntry>, String> {
        for id in &entry_ids {
            self.cancel_active_download(id);
        }
        let vault = self.vault()?;
        let set: HashSet<String> = entry_ids.into_iter().collect();
        Ok(vault.delete_entries(&set))
    }

    pub fn delete_series(&self, series_key: &str) -> Result<Vec<OfflineCacheEntry>, String> {
        let vault = self.vault()?;
        let ids: Vec<String> = vault
            .load_entries()
            .into_iter()
            .filter(|e| e.series_key == series_key)
            .map(|e| e.entry_id)
            .collect();
        self.delete_entries(ids)
    }

    pub fn update_progress(&self, entry_id: &str, position_ms: u64, duration_ms: u64) -> Result<(), String> {
        let vault = self.vault()?;
        vault.update_entry(entry_id, |e| {
            e.last_position_ms = position_ms;
            if duration_ms > 0 {
                e.duration_ms = duration_ms;
            }
            e.updated_at_ms = now_ms();
        });
        Ok(())
    }

    pub fn get_playback(&self, entry_id: &str) -> Result<OfflinePlaybackInfo, String> {
        let vault = self.vault()?;
        let entry = vault
            .get_entry(entry_id)
            .ok_or_else(|| "离线缓存条目不存在".to_string())?;
        if entry.status != OfflineCacheStatus::Completed {
            return Err("该集尚未缓存完成".to_string());
        }
        let port = self.port();
        if port == 0 {
            return Err("离线加密播放服务尚未就绪".to_string());
        }
        let vt = self.token();
        let base = format!("http://127.0.0.1:{}/vault/{}", port, entry.entry_id);
        let playback_url = match entry.stream_kind {
            OfflineStreamKind::Hls => format!("{}/playlist.m3u8?vt={}", base, vt),
            OfflineStreamKind::Progressive => format!("{}/stream?vt={}", base, vt),
        };
        let cover_url = if entry.cover_ready {
            Some(format!("{}/cover?vt={}", base, vt))
        } else {
            None
        };
        let subtitles = entry
            .cached_subtitles
            .iter()
            .map(|s| {
                let ext = s.format.as_deref().unwrap_or("srt");
                OfflinePlaybackSubtitle {
                    url: format!("{}/sub/{}.{}?vt={}", base, s.index, ext, vt),
                    name: s.name.clone(),
                    lang: s.lang.clone(),
                    format: s.format.clone(),
                }
            })
            .collect();

        Ok(OfflinePlaybackInfo {
            entry_id: entry.entry_id,
            playback_url,
            stream_kind: entry.stream_kind,
            mime_type: entry.mime_type,
            cover_url,
            subtitles,
            last_position_ms: entry.last_position_ms,
            duration_ms: entry.duration_ms,
            danmaku_count: entry.danmaku_count,
        })
    }

    fn cancel_active_download(&self, entry_id: &str) {
        if let Some((flag, handle)) = self.active_downloads.lock().unwrap().remove(entry_id) {
            flag.store(true, Ordering::SeqCst);
            handle.abort();
        }
    }

    pub fn shutdown_cleanly(&self) {
        let mut map = self.active_downloads.lock().unwrap();
        for (_, (flag, handle)) in map.drain() {
            flag.store(true, Ordering::SeqCst);
            handle.abort();
        }
    }

    /// Executes the full encrypted download of one episode into the vault, returning when
    /// completed, paused/cancelled, or failed.
    pub async fn run_download(
        &self,
        entry_id: String,
        resolved: OfflineResolvedStreamInput,
    ) -> Result<OfflineCacheEntry, String> {
        let vault = self.vault()?;
        if !vault.has_sufficient_free_space() {
            let msg = "磁盘剩余空间不足（需保留至少 500 MB）".to_string();
            let _ = self.mark_failed(&entry_id, msg.clone());
            return Err(msg);
        }

        self.cancel_active_download(&entry_id);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let client = self.http_client.clone();
        let vault_clone = vault.clone();
        let eid = entry_id.clone();
        let flag_clone = cancel_flag.clone();

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let handle = tokio::spawn(async move {
            let res = download_entry_task(vault_clone, client, eid, resolved, flag_clone).await;
            let _ = tx.send(res);
        });

        self.active_downloads
            .lock()
            .unwrap()
            .insert(entry_id.clone(), (cancel_flag.clone(), handle));

        let result = match rx.await {
            Ok(r) => r,
            Err(_) => Err("下载已取消".to_string()),
        };

        self.active_downloads.lock().unwrap().remove(&entry_id);

        if cancel_flag.load(Ordering::SeqCst) {
            return vault
                .get_entry(&entry_id)
                .ok_or_else(|| "条目已删除".to_string());
        }

        if let Err(err_msg) = result {
            let _ = self.mark_failed(&entry_id, err_msg.clone());
            return Err(err_msg);
        }

        vault
            .get_entry(&entry_id)
            .ok_or_else(|| "条目已删除".to_string())
    }
}

fn build_request_with_headers(
    client: &Client,
    method: reqwest::Method,
    url: &str,
    headers: &HashMap<String, String>,
) -> reqwest::RequestBuilder {
    let mut rb = client.request(method, url);
    for (k, v) in headers {
        if !k.eq_ignore_ascii_case("range") && !k.eq_ignore_ascii_case("host") {
            rb = rb.header(k, v);
        }
    }
    rb
}

fn looks_like_hls(url: &str, content_type: Option<&str>) -> bool {
    let lower_u = url.to_ascii_lowercase();
    if lower_u.contains(".m3u8") || lower_u.contains("type=m3u8") {
        return true;
    }
    if let Some(ct) = content_type {
        let lct = ct.to_ascii_lowercase();
        if lct.contains("mpegurl") || lct.contains("x-mpegurl") {
            return true;
        }
    }
    false
}

fn guess_mime(url: &str, content_type: Option<&str>, is_hls: bool) -> String {
    if is_hls {
        return "application/vnd.apple.mpegurl".to_string();
    }
    if let Some(ct) = content_type {
        let base = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if base.starts_with("video/") {
            return base;
        }
    }
    let lower = url.to_ascii_lowercase();
    if lower.contains(".mkv") {
        "video/x-matroska".to_string()
    } else if lower.contains(".webm") {
        "video/webm".to_string()
    } else if lower.contains(".ts") {
        "video/mp2t".to_string()
    } else {
        "video/mp4".to_string()
    }
}

async fn download_entry_task(
    vault: Arc<VaultCore>,
    client: Client,
    entry_id: String,
    resolved: OfflineResolvedStreamInput,
    cancel_flag: Arc<AtomicBool>,
) -> Result<(), String> {
    let entry_snapshot = vault
        .get_entry(&entry_id)
        .ok_or_else(|| "缓存条目已不存在".to_string())?;

    // Download & encrypt cover thumbnail in background (best effort)
    if !entry_snapshot.cover_ready {
        let cover_src = resolved
            .cover_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                if !entry_snapshot.vod_pic.trim().is_empty() {
                    Some(entry_snapshot.vod_pic.as_str())
                } else {
                    None
                }
            });
        if let Some(c_url) = cover_src {
            let _ = vault.get_or_create_manifest(
                &entry_id,
                OfflineStreamKind::Progressive,
                "video/mp4",
                0,
                0,
            );
            if let Ok(resp) = client.get(c_url).timeout(Duration::from_secs(12)).send().await {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        if !bytes.is_empty() && bytes.len() <= 5 * 1024 * 1024 {
                            if let Ok(c_path) = vault.cover_path(&entry_id) {
                                if vault
                                    .write_encrypted_file(&entry_id, "cover", &c_path, &bytes)
                                    .is_ok()
                                {
                                    vault.update_entry(&entry_id, |e| {
                                        e.cover_ready = true;
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Download & encrypt external subtitles (best effort)
    let mut cached_subs: Vec<CachedSubtitleMeta> = Vec::new();
    if !resolved.subtitles.is_empty() {
        let _ = vault.get_or_create_manifest(
            &entry_id,
            OfflineStreamKind::Progressive,
            "video/mp4",
            0,
            0,
        );
        for (idx, sub) in resolved.subtitles.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("已暂停".to_string());
            }
            if sub.url.trim().is_empty() {
                continue;
            }
            if let Ok(resp) =
                build_request_with_headers(&client, reqwest::Method::GET, &sub.url, &resolved.headers)
                    .timeout(Duration::from_secs(15))
                    .send()
                    .await
            {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        if !bytes.is_empty() && bytes.len() <= 20 * 1024 * 1024 {
                            if let Ok(s_path) = vault.subtitle_path(&entry_id, idx) {
                                let file_id = format!("sub_{}", idx);
                                if vault
                                    .write_encrypted_file(&entry_id, &file_id, &s_path, &bytes)
                                    .is_ok()
                                {
                                    cached_subs.push(CachedSubtitleMeta {
                                        index: idx,
                                        name: sub.name.clone(),
                                        lang: sub.lang.clone(),
                                        format: sub.format.clone(),
                                        file_name: format!("sub_{}.auvs", idx),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let is_hls = looks_like_hls(&resolved.stream_url, resolved.content_type.as_deref());
    let mime = guess_mime(&resolved.stream_url, resolved.content_type.as_deref(), is_hls);

    vault.update_entry(&entry_id, |e| {
        e.stream_kind = if is_hls {
            OfflineStreamKind::Hls
        } else {
            OfflineStreamKind::Progressive
        };
        e.mime_type = mime.clone();
        e.resolution_label = resolved.resolution_label.clone().or(e.resolution_label.clone());
        e.is_hdr = resolved.is_hdr || e.is_hdr;
        e.cached_subtitles = cached_subs.clone();
        e.status = OfflineCacheStatus::Downloading;
        e.error_message = None;
        e.updated_at_ms = now_ms();
    });

    if is_hls {
        download_hls_stream(
            vault.clone(),
            client,
            &entry_id,
            &resolved.stream_url,
            &resolved.headers,
            &mime,
            cached_subs,
            cancel_flag,
        )
        .await
    } else {
        download_progressive_stream(
            vault.clone(),
            client,
            &entry_id,
            &resolved.stream_url,
            &resolved.headers,
            &mime,
            cached_subs,
            cancel_flag,
        )
        .await
    }
}

async fn probe_progressive_length(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
) -> Result<(u64, bool, Option<String>), String> {
    // First try a 1-byte Range GET — works reliably on Quark/UC/Baidu/Aliyun/123 & auv-proxy
    let resp = build_request_with_headers(client, reqwest::Method::GET, url, headers)
        .header(header::RANGE, "bytes=0-0")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("探测视频大小失败: {}", e))?;

    let status = resp.status();
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    if status == StatusCode::PARTIAL_CONTENT {
        if let Some(cr) = resp
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
        {
            if let Some(total_str) = cr.rsplit('/').next() {
                if let Ok(total) = total_str.trim().parse::<u64>() {
                    if total > 0 {
                        return Ok((total, true, ct));
                    }
                }
            }
        }
    }
    if status.is_success() {
        let cl = resp
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        return Ok((cl, false, ct));
    }
    Err(format!("视频源返回 HTTP {}", status.as_u16()))
}

#[allow(clippy::too_many_arguments)]
async fn download_progressive_stream(
    vault: Arc<VaultCore>,
    client: Client,
    entry_id: &str,
    url: &str,
    headers: &HashMap<String, String>,
    mime_hint: &str,
    cached_subs: Vec<CachedSubtitleMeta>,
    cancel_flag: Arc<AtomicBool>,
) -> Result<(), String> {
    let (total_bytes, supports_range, probed_ct) = probe_progressive_length(&client, url, headers).await?;
    let mime = guess_mime(url, probed_ct.as_deref().or(Some(mime_hint)), false);

    if supports_range && total_bytes > 0 {
        let total_blocks = ((total_bytes + BLOCK_SIZE_BYTES - 1) / BLOCK_SIZE_BYTES) as usize;
        let mut manifest = vault.get_or_create_manifest(
            entry_id,
            OfflineStreamKind::Progressive,
            &mime,
            total_bytes,
            total_blocks,
        )?;
        manifest.subtitles = cached_subs;
        vault.save_manifest(&manifest)?;

        let mut downloaded_bytes = 0u64;
        let mut completed_blocks = 0usize;

        // Resumable scan: keep already-complete blocks
        for idx in 0..total_blocks {
            let expected = expected_block_len(idx, total_bytes, BLOCK_SIZE_BYTES);
            let p = vault.block_path(entry_id, idx)?;
            if let Ok(meta) = fs::metadata(&p) {
                if meta.len() == expected {
                    downloaded_bytes += expected;
                    completed_blocks += 1;
                }
            }
        }

        let mut speed_window_start = Instant::now();
        let mut speed_window_bytes = 0u64;

        for idx in 0..total_blocks {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("已暂停".to_string());
            }
            if !vault.has_sufficient_free_space() {
                return Err("磁盘剩余空间不足（需保留至少 500 MB）".to_string());
            }

            let start = (idx as u64) * BLOCK_SIZE_BYTES;
            let expected = expected_block_len(idx, total_bytes, BLOCK_SIZE_BYTES);
            let end_incl = start + expected - 1;
            let b_path = vault.block_path(entry_id, idx)?;
            if let Ok(meta) = fs::metadata(&b_path) {
                if meta.len() == expected {
                    continue;
                }
            }

            // Up to 3 attempts per 2 MiB block
            let mut last_err = String::new();
            let mut block_buf: Option<Vec<u8>> = None;
            for attempt in 0..3 {
                if cancel_flag.load(Ordering::SeqCst) {
                    return Err("已暂停".to_string());
                }
                let res = build_request_with_headers(&client, reqwest::Method::GET, url, headers)
                    .header(header::RANGE, format!("bytes={}-{}", start, end_incl))
                    .send()
                    .await;
                match res {
                    Ok(resp) if resp.status() == StatusCode::PARTIAL_CONTENT || resp.status().is_success() => {
                        match resp.bytes().await {
                            Ok(bytes) if bytes.len() as u64 == expected => {
                                block_buf = Some(bytes.to_vec());
                                break;
                            }
                            Ok(bytes) if bytes.len() as u64 > expected && start == 0 => {
                                block_buf = Some(bytes[..expected as usize].to_vec());
                                break;
                            }
                            Ok(bytes) => {
                                last_err = format!("分片 {} 长度异常 ({}/{})", idx, bytes.len(), expected);
                            }
                            Err(e) => last_err = format!("读取分片 {} 失败: {}", idx, e),
                        }
                    }
                    Ok(resp) => last_err = format!("分片 {} 返回 HTTP {}", idx, resp.status().as_u16()),
                    Err(e) => last_err = format!("请求分片 {} 失败: {}", idx, e),
                }
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(400 * (attempt as u64 + 1))).await;
                }
            }
            let plaintext = block_buf.ok_or_else(|| last_err)?;
            let file_id = format!("b_{:06}", idx);
            vault.write_encrypted_file(entry_id, &file_id, &b_path, &plaintext)?;

            downloaded_bytes += expected;
            completed_blocks += 1;
            speed_window_bytes += expected;

            let elapsed_ms = speed_window_start.elapsed().as_millis() as u64;
            let bps = if elapsed_ms >= 350 {
                let v = speed_window_bytes.saturating_mul(1000) / elapsed_ms.max(1);
                if elapsed_ms >= 1500 {
                    speed_window_start = Instant::now();
                    speed_window_bytes = 0;
                }
                v
            } else {
                0
            };

            vault.update_entry(entry_id, |e| {
                e.downloaded_bytes = downloaded_bytes;
                e.total_bytes = total_bytes;
                e.completed_blocks = completed_blocks;
                e.total_blocks = total_blocks;
                if bps > 0 {
                    e.speed_bps = bps;
                }
                e.updated_at_ms = now_ms();
            });
        }

        manifest.completed_blocks = total_blocks;
        vault.save_manifest(&manifest)?;
        vault.update_entry(entry_id, |e| {
            e.status = OfflineCacheStatus::Completed;
            e.downloaded_bytes = total_bytes;
            e.total_bytes = total_bytes;
            e.completed_blocks = total_blocks;
            e.total_blocks = total_blocks;
            e.speed_bps = 0;
            e.error_message = None;
            e.updated_at_ms = now_ms();
        });
        return Ok(());
    }

    // Fallback: single-stream sequential chunking into 2 MiB encrypted blocks when upstream lacks Range
    use futures_util::StreamExt;
    let mut manifest = vault.get_or_create_manifest(
        entry_id,
        OfflineStreamKind::Progressive,
        &mime,
        total_bytes,
        0,
    )?;
    manifest.subtitles = cached_subs;
    vault.save_manifest(&manifest)?;

    let resp = build_request_with_headers(&client, reqwest::Method::GET, url, headers)
        .send()
        .await
        .map_err(|e| format!("下载视频流失败: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("下载视频流返回 HTTP {}", resp.status().as_u16()));
    }

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::with_capacity(BLOCK_SIZE_BYTES as usize);
    let mut block_idx = 0usize;
    let mut downloaded_bytes = 0u64;
    let mut speed_start = Instant::now();
    let mut speed_bytes = 0u64;

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("已暂停".to_string());
        }
        let chunk = chunk_res.map_err(|e| format!("流中断: {}", e))?;
        buf.extend_from_slice(&chunk);
        while buf.len() >= BLOCK_SIZE_BYTES as usize {
            if !vault.has_sufficient_free_space() {
                return Err("磁盘剩余空间不足（需保留至少 500 MB）".to_string());
            }
            let block: Vec<u8> = buf.drain(..BLOCK_SIZE_BYTES as usize).collect();
            let b_path = vault.block_path(entry_id, block_idx)?;
            let file_id = format!("b_{:06}", block_idx);
            vault.write_encrypted_file(entry_id, &file_id, &b_path, &block)?;
            downloaded_bytes += block.len() as u64;
            speed_bytes += block.len() as u64;
            block_idx += 1;

            let elapsed_ms = speed_start.elapsed().as_millis() as u64;
            let bps = if elapsed_ms >= 500 {
                let v = speed_bytes.saturating_mul(1000) / elapsed_ms.max(1);
                if elapsed_ms >= 1500 {
                    speed_start = Instant::now();
                    speed_bytes = 0;
                }
                v
            } else {
                0
            };
            vault.update_entry(entry_id, |e| {
                e.downloaded_bytes = downloaded_bytes;
                if total_bytes > 0 {
                    e.total_bytes = total_bytes;
                }
                e.completed_blocks = block_idx;
                if bps > 0 {
                    e.speed_bps = bps;
                }
                e.updated_at_ms = now_ms();
            });
        }
    }

    if !buf.is_empty() {
        let b_path = vault.block_path(entry_id, block_idx)?;
        let file_id = format!("b_{:06}", block_idx);
        vault.write_encrypted_file(entry_id, &file_id, &b_path, &buf)?;
        downloaded_bytes += buf.len() as u64;
        block_idx += 1;
    }

    manifest.total_bytes = downloaded_bytes;
    manifest.total_blocks = block_idx;
    manifest.completed_blocks = block_idx;
    vault.save_manifest(&manifest)?;
    vault.update_entry(entry_id, |e| {
        e.status = OfflineCacheStatus::Completed;
        e.downloaded_bytes = downloaded_bytes;
        e.total_bytes = downloaded_bytes;
        e.completed_blocks = block_idx;
        e.total_blocks = block_idx;
        e.speed_bps = 0;
        e.error_message = None;
        e.updated_at_ms = now_ms();
    });
    Ok(())
}

fn expected_block_len(block_idx: usize, total_bytes: u64, block_size: u64) -> u64 {
    let start = (block_idx as u64) * block_size;
    (total_bytes.saturating_sub(start)).min(block_size)
}

fn resolve_url(base: &str, rel: &str) -> String {
    let trimmed = rel.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    Url::parse(base)
        .ok()
        .and_then(|u| u.join(trimmed).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| trimmed.to_string())
}

fn extract_m3u8_attr_uri(line: &str) -> Option<(usize, usize, String)> {
    let marker = "URI=\"";
    let start = line.find(marker)? + marker.len();
    let end = line[start..].find('"')? + start;
    Some((start, end, line[start..end].to_string()))
}

#[allow(clippy::too_many_arguments)]
async fn download_hls_stream(
    vault: Arc<VaultCore>,
    client: Client,
    entry_id: &str,
    playlist_url: &str,
    headers: &HashMap<String, String>,
    mime: &str,
    cached_subs: Vec<CachedSubtitleMeta>,
    cancel_flag: Arc<AtomicBool>,
) -> Result<(), String> {
    let mut current_url = playlist_url.to_string();
    let mut playlist_text = fetch_text(&client, &current_url, headers).await?;

    // Unwrap master playlist -> pick highest bandwidth variant
    if playlist_text.contains("#EXT-X-STREAM-INF") {
        let lines: Vec<&str> = playlist_text.lines().collect();
        let mut best_bw = 0u64;
        let mut best_uri: Option<String> = None;
        let mut i = 0;
        while i < lines.len() {
            let line = lines[i].trim();
            if line.starts_with("#EXT-X-STREAM-INF") {
                let bw = line
                    .split("BANDWIDTH=")
                    .nth(1)
                    .and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next())
                    .and_then(|n| n.parse::<u64>().ok())
                    .unwrap_or(1);
                let mut j = i + 1;
                while j < lines.len() && (lines[j].trim().is_empty() || lines[j].trim().starts_with('#')) {
                    j += 1;
                }
                if j < lines.len() && (best_uri.is_none() || bw >= best_bw) {
                    best_bw = bw;
                    best_uri = Some(resolve_url(&current_url, lines[j].trim()));
                }
                i = j;
            }
            i += 1;
        }
        if let Some(next_url) = best_uri {
            current_url = next_url;
            playlist_text = fetch_text(&client, &current_url, headers).await?;
        }
    }

    let mut key_urls: Vec<String> = Vec::new();
    let mut map_urls: Vec<String> = Vec::new();
    let mut seg_urls: Vec<String> = Vec::new();
    let mut template_lines: Vec<String> = Vec::new();

    for raw_line in playlist_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("#EXT-X-KEY") {
            if let Some((s, e, uri)) = extract_m3u8_attr_uri(line) {
                let abs = resolve_url(&current_url, &uri);
                let idx = key_urls.iter().position(|u| u == &abs).unwrap_or_else(|| {
                    key_urls.push(abs);
                    key_urls.len() - 1
                });
                let replaced = format!("{}{{{{BASE}}}}/key/{}?vt={{{{VT}}}}{}", &line[..s], idx, &line[e..]);
                template_lines.push(replaced);
            } else {
                template_lines.push(line.to_string());
            }
        } else if line.starts_with("#EXT-X-MAP") {
            if let Some((s, e, uri)) = extract_m3u8_attr_uri(line) {
                let abs = resolve_url(&current_url, &uri);
                let idx = map_urls.iter().position(|u| u == &abs).unwrap_or_else(|| {
                    map_urls.push(abs);
                    map_urls.len() - 1
                });
                let replaced = format!("{}{{{{BASE}}}}/map/{}?vt={{{{VT}}}}{}", &line[..s], idx, &line[e..]);
                template_lines.push(replaced);
            } else {
                template_lines.push(line.to_string());
            }
        } else if line.starts_with('#') {
            template_lines.push(line.to_string());
        } else {
            let abs = resolve_url(&current_url, line);
            let idx = seg_urls.len();
            seg_urls.push(abs);
            template_lines.push(format!("{{{{BASE}}}}/seg/{}?vt={{{{VT}}}}", idx));
        }
    }

    if seg_urls.is_empty() {
        return Err("播放列表未包含可缓存的分片".to_string());
    }

    let total_segs = seg_urls.len();
    let mut manifest = vault.get_or_create_manifest(
        entry_id,
        OfflineStreamKind::Hls,
        mime,
        0,
        total_segs,
    )?;
    manifest.hls_key_count = key_urls.len();
    manifest.hls_map_count = map_urls.len();
    manifest.subtitles = cached_subs;
    vault.save_manifest(&manifest)?;

    // Download & encrypt EXT-X-KEY files
    for (idx, k_url) in key_urls.iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("已暂停".to_string());
        }
        let k_path = vault.hls_key_path(entry_id, idx)?;
        if !k_path.exists() {
            let bytes = fetch_bytes_with_retry(&client, k_url, headers, &cancel_flag).await?;
            vault.write_encrypted_file(entry_id, &format!("k_{:04}", idx), &k_path, &bytes)?;
        }
    }

    // Download & encrypt EXT-X-MAP init segments
    for (idx, m_url) in map_urls.iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("已暂停".to_string());
        }
        let m_path = vault.hls_map_path(entry_id, idx)?;
        if !m_path.exists() {
            let bytes = fetch_bytes_with_retry(&client, m_url, headers, &cancel_flag).await?;
            vault.write_encrypted_file(entry_id, &format!("m_{:04}", idx), &m_path, &bytes)?;
        }
    }

    // Write encrypted template playlist
    let template_text = template_lines.join("\n") + "\n";
    let pl_path = vault.playlist_path(entry_id)?;
    vault.write_encrypted_file(entry_id, "playlist", &pl_path, template_text.as_bytes())?;

    // Download segments with 4-way concurrency (resumable!)
    let sem = Arc::new(Semaphore::new(HLS_CONCURRENCY));
    let completed_count = Arc::new(AtomicU64::new(0));
    let downloaded_bytes = Arc::new(AtomicU64::new(0));
    let first_err: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let start_time = Instant::now();

    let mut handles = Vec::with_capacity(total_segs);
    for (idx, s_url) in seg_urls.into_iter().enumerate() {
        let s_path = vault.hls_segment_path(entry_id, idx)?;
        if let Ok(meta) = fs::metadata(&s_path) {
            if meta.len() > 0 {
                completed_count.fetch_add(1, Ordering::Relaxed);
                downloaded_bytes.fetch_add(meta.len(), Ordering::Relaxed);
                continue;
            }
        }
        let sem_c = sem.clone();
        let vault_c = vault.clone();
        let client_c = client.clone();
        let headers_c = headers.clone();
        let eid = entry_id.to_string();
        let cancel_c = cancel_flag.clone();
        let comp_c = completed_count.clone();
        let bytes_c = downloaded_bytes.clone();
        let err_c = first_err.clone();

        handles.push(tokio::spawn(async move {
            let _permit = match sem_c.acquire().await {
                Ok(p) => p,
                Err(_) => return,
            };
            if cancel_c.load(Ordering::SeqCst) || err_c.lock().unwrap().is_some() {
                return;
            }
            if !vault_c.has_sufficient_free_space() {
                *err_c.lock().unwrap() = Some("磁盘剩余空间不足（需保留至少 500 MB）".to_string());
                return;
            }
            match fetch_bytes_with_retry(&client_c, &s_url, &headers_c, &cancel_c).await {
                Ok(data) => {
                    if let Err(e) = vault_c.write_encrypted_file(&eid, &format!("s_{:06}", idx), &s_path, &data) {
                        *err_c.lock().unwrap() = Some(e);
                        return;
                    }
                    let done = comp_c.fetch_add(1, Ordering::Relaxed) + 1;
                    let total_dl = bytes_c.fetch_add(data.len() as u64, Ordering::Relaxed) + data.len() as u64;
                    let elapsed = start_time.elapsed().as_millis().max(1) as u64;
                    let bps = total_dl.saturating_mul(1000) / elapsed;
                    vault_c.update_entry(&eid, |e| {
                        e.completed_blocks = done as usize;
                        e.total_blocks = total_segs;
                        e.downloaded_bytes = total_dl;
                        e.speed_bps = bps;
                        e.updated_at_ms = now_ms();
                    });
                }
                Err(e) => {
                    let mut g = err_c.lock().unwrap();
                    if g.is_none() {
                        *g = Some(e);
                    }
                }
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("已暂停".to_string());
    }
    if let Some(e) = first_err.lock().unwrap().take() {
        return Err(e);
    }

    let final_bytes = downloaded_bytes.load(Ordering::Relaxed);
    manifest.total_bytes = final_bytes;
    manifest.completed_blocks = total_segs;
    vault.save_manifest(&manifest)?;
    vault.update_entry(entry_id, |e| {
        e.status = OfflineCacheStatus::Completed;
        e.downloaded_bytes = final_bytes;
        e.total_bytes = final_bytes;
        e.completed_blocks = total_segs;
        e.total_blocks = total_segs;
        e.speed_bps = 0;
        e.error_message = None;
        e.updated_at_ms = now_ms();
    });
    Ok(())
}

async fn fetch_text(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
) -> Result<String, String> {
    let resp = build_request_with_headers(client, reqwest::Method::GET, url, headers)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("拉取播放列表失败: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("播放列表返回 HTTP {}", resp.status().as_u16()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

async fn fetch_bytes_with_retry(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
    cancel_flag: &AtomicBool,
) -> Result<Vec<u8>, String> {
    let mut last_err = String::new();
    for attempt in 0..3 {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("已暂停".to_string());
        }
        match build_request_with_headers(client, reqwest::Method::GET, url, headers)
            .timeout(Duration::from_secs(25))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(b) if !b.is_empty() => return Ok(b.to_vec()),
                Ok(_) => last_err = "分片响应为空".to_string(),
                Err(e) => last_err = e.to_string(),
            },
            Ok(resp) => last_err = format!("分片 HTTP {}", resp.status().as_u16()),
            Err(e) => last_err = e.to_string(),
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(350 * (attempt as u64 + 1))).await;
        }
    }
    Err(last_err)
}

// --- Authenticated Loopback HTTP Server (127.0.0.1:0) ---

#[derive(Clone)]
struct LoopbackServerState {
    vault: Arc<VaultCore>,
    token: Arc<String>,
    port: u16,
}

#[derive(Deserialize)]
struct VaultQuery {
    vt: Option<String>,
}

fn check_vault_token(state: &LoopbackServerState, q: &VaultQuery) -> Result<(), Response> {
    match q.vt.as_deref() {
        Some(vt) if constant_time_eq(vt.as_bytes(), state.token.as_bytes()) => Ok(()),
        _ => Err((StatusCode::FORBIDDEN, "forbidden").into_response()),
    }
}

fn with_cors(mut resp: Response) -> Response {
    let headers = resp.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn parse_byte_range(range_header: Option<&str>, total_len: u64) -> Option<(u64, u64)> {
    let raw = range_header?.trim();
    let rest = raw.strip_prefix("bytes=")?;
    let first = rest.split(',').next()?.trim();
    let (s_str, e_str) = first.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    if s_str.is_empty() {
        let suffix: u64 = e_str.parse().ok()?;
        let start = total_len.saturating_sub(suffix);
        Some((start, total_len - 1))
    } else {
        let start: u64 = s_str.parse().ok()?;
        if start >= total_len {
            return None;
        }
        let end = if e_str.is_empty() {
            total_len - 1
        } else {
            e_str.parse::<u64>().ok()?.min(total_len - 1)
        };
        if end < start {
            return None;
        }
        Some((start, end))
    }
}

async fn serve_progressive(
    State(state): State<LoopbackServerState>,
    AxumPath(entry_id): AxumPath<String>,
    Query(q): Query<VaultQuery>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let manifest = match state.vault.load_manifest(&entry_id) {
        Ok(m) => m,
        Err(_) => return with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    };
    let total = manifest.total_bytes;
    let mime = manifest.mime_type.clone();
    let range_hdr = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok());

    if method == Method::HEAD {
        let mut resp = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, total.to_string())
            .body(Body::empty())
            .unwrap();
        return with_cors({
            let _ = &mut resp;
            resp
        });
    }

    if let Some(rh) = range_hdr {
        let Some((start, end)) = parse_byte_range(Some(rh), total) else {
            return with_cors(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{}", total))
                    .body(Body::empty())
                    .unwrap(),
            );
        };
        // Cap single response chunk to 8 MiB if open-ended (`bytes=0-`), so libmpv/browser
        // never buffers a 10 GB movie into RAM in a single allocation!
        let capped_end = if rh.trim().ends_with('-') {
            end.min(start.saturating_add(8 * 1024 * 1024 - 1))
        } else {
            end
        };
        let data = match state.vault.read_progressive_range(&entry_id, start, capped_end) {
            Ok(d) => d,
            Err(e) => return with_cors((StatusCode::INTERNAL_SERVER_ERROR, e).into_response()),
        };
        let len = data.len();
        return with_cors(
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, mime)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", start, start + len as u64 - 1, total),
                )
                .header(header::CONTENT_LENGTH, len.to_string())
                .body(Body::from(data))
                .unwrap(),
        );
    }

    // No Range header: stream 2 MiB blocks sequentially so RAM stays O(1) even for 10 GB files!
    let vault_c = state.vault.clone();
    let eid = entry_id.clone();
    let block_size = manifest.block_size_bytes.max(1);
    let stream = futures_util::stream::unfold(0u64, move |offset| {
        let vault_i = vault_c.clone();
        let eid_i = eid.clone();
        async move {
            if offset >= total {
                return None;
            }
            let end_incl = (offset + block_size - 1).min(total - 1);
            match vault_i.read_progressive_range(&eid_i, offset, end_incl) {
                Ok(chunk) if !chunk.is_empty() => {
                    let next = offset + chunk.len() as u64;
                    Some((Ok::<Vec<u8>, std::io::Error>(chunk), next))
                }
                _ => None,
            }
        }
    });

    with_cors(
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, total.to_string())
            .body(Body::from_stream(stream))
            .unwrap(),
    )
}

async fn serve_playlist(
    State(state): State<LoopbackServerState>,
    AxumPath(entry_id): AxumPath<String>,
    Query(q): Query<VaultQuery>,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let path = match state.vault.playlist_path(&entry_id) {
        Ok(p) => p,
        Err(e) => return with_cors((StatusCode::BAD_REQUEST, e).into_response()),
    };
    let raw = match state.vault.read_encrypted_file_range(&entry_id, "playlist", &path, 0, 0) {
        Ok(b) => b,
        Err(_) => return with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    };
    let template = String::from_utf8_lossy(&raw);
    let base = format!("http://127.0.0.1:{}/vault/{}", state.port, entry_id);
    let rendered = template
        .replace("{{BASE}}", &base)
        .replace("{{VT}}", state.token.as_str());

    with_cors(
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .body(Body::from(rendered))
            .unwrap(),
    )
}

async fn serve_hls_segment(
    State(state): State<LoopbackServerState>,
    AxumPath((entry_id, idx)): AxumPath<(String, usize)>,
    Query(q): Query<VaultQuery>,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let path = match state.vault.hls_segment_path(&entry_id, idx) {
        Ok(p) => p,
        Err(e) => return with_cors((StatusCode::BAD_REQUEST, e).into_response()),
    };
    match state
        .vault
        .read_encrypted_file_range(&entry_id, &format!("s_{:06}", idx), &path, 0, 0)
    {
        Ok(bytes) => with_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "video/mp2t")
                .header(header::CONTENT_LENGTH, bytes.len().to_string())
                .body(Body::from(bytes))
                .unwrap(),
        ),
        Err(_) => with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    }
}

async fn serve_hls_key(
    State(state): State<LoopbackServerState>,
    AxumPath((entry_id, idx)): AxumPath<(String, usize)>,
    Query(q): Query<VaultQuery>,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let path = match state.vault.hls_key_path(&entry_id, idx) {
        Ok(p) => p,
        Err(e) => return with_cors((StatusCode::BAD_REQUEST, e).into_response()),
    };
    match state
        .vault
        .read_encrypted_file_range(&entry_id, &format!("k_{:04}", idx), &path, 0, 0)
    {
        Ok(bytes) => with_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(bytes))
                .unwrap(),
        ),
        Err(_) => with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    }
}

async fn serve_hls_map(
    State(state): State<LoopbackServerState>,
    AxumPath((entry_id, idx)): AxumPath<(String, usize)>,
    Query(q): Query<VaultQuery>,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let path = match state.vault.hls_map_path(&entry_id, idx) {
        Ok(p) => p,
        Err(e) => return with_cors((StatusCode::BAD_REQUEST, e).into_response()),
    };
    match state
        .vault
        .read_encrypted_file_range(&entry_id, &format!("m_{:04}", idx), &path, 0, 0)
    {
        Ok(bytes) => with_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "video/mp4")
                .body(Body::from(bytes))
                .unwrap(),
        ),
        Err(_) => with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    }
}

async fn serve_subtitle(
    State(state): State<LoopbackServerState>,
    AxumPath((entry_id, sub_name)): AxumPath<(String, String)>,
    Query(q): Query<VaultQuery>,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let idx: usize = match sub_name.split('.').next().and_then(|s| s.parse().ok()) {
        Some(i) => i,
        None => return with_cors((StatusCode::BAD_REQUEST, "bad sub index").into_response()),
    };
    let path = match state.vault.subtitle_path(&entry_id, idx) {
        Ok(p) => p,
        Err(e) => return with_cors((StatusCode::BAD_REQUEST, e).into_response()),
    };
    let ct = if sub_name.to_ascii_lowercase().ends_with(".vtt") {
        "text/vtt; charset=utf-8"
    } else {
        "text/plain; charset=utf-8"
    };
    match state
        .vault
        .read_encrypted_file_range(&entry_id, &format!("sub_{}", idx), &path, 0, 0)
    {
        Ok(bytes) => with_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, ct)
                .body(Body::from(bytes))
                .unwrap(),
        ),
        Err(_) => with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    }
}

async fn serve_cover(
    State(state): State<LoopbackServerState>,
    AxumPath(entry_id): AxumPath<String>,
    Query(q): Query<VaultQuery>,
) -> Response {
    if let Err(r) = check_vault_token(&state, &q) {
        return with_cors(r);
    }
    let path = match state.vault.cover_path(&entry_id) {
        Ok(p) => p,
        Err(e) => return with_cors((StatusCode::BAD_REQUEST, e).into_response()),
    };
    match state
        .vault
        .read_encrypted_file_range(&entry_id, "cover", &path, 0, 0)
    {
        Ok(bytes) => {
            let ct = if bytes.starts_with(b"\x89PNG") {
                "image/png"
            } else if bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
                "image/webp"
            } else {
                "image/jpeg"
            };
            with_cors(
                Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, ct)
                    .body(Body::from(bytes))
                    .unwrap(),
            )
        }
        Err(_) => with_cors((StatusCode::NOT_FOUND, "not found").into_response()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "auv_vault_test_{}_{}",
            tag,
            hex::encode(random_bytes::<6>())
        ));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn test_aes256_ctr_arbitrary_offset_seek_roundtrip() {
        let dek = random_bytes::<32>();
        let salt = random_bytes::<16>();
        let iv = derive_file_iv(&salt, "b_000000");

        let mut plain = vec![0u8; 4099];
        for (i, b) in plain.iter_mut().enumerate() {
            *b = ((i * 31 + 17) & 0xFF) as u8;
        }
        let mut cipher = plain.clone();
        aes256_ctr_xor_at_offset(&dek, &iv, 0, &mut cipher);
        assert_ne!(cipher, plain);

        // Decrypt arbitrary unaligned sub-slices (not multiples of 16)
        for &(offset, len) in &[(0usize, 17), (1, 31), (15, 2), (16, 16), (33, 519), (4090, 9)] {
            let mut slice = cipher[offset..offset + len].to_vec();
            aes256_ctr_xor_at_offset(&dek, &iv, offset as u64, &mut slice);
            assert_eq!(slice, plain[offset..offset + len], "mismatch at offset={offset}");
        }
    }

    #[test]
    fn test_progressive_vault_hides_mp4_magic_and_reads_cross_block_ranges() {
        let dir = temp_test_dir("prog");
        let vault = VaultCore::open(&dir).unwrap();
        let entry_id = "auv_testprog01";

        // Synthetic 4.5 MiB MP4 payload starting with `....ftypisom`
        let total = (BLOCK_SIZE_BYTES as usize) * 2 + 524_288;
        let mut plain = vec![0u8; total];
        plain[..12].copy_from_slice(b"\x00\x00\x00\x20ftypisom");
        for i in 12..total {
            plain[i] = ((i * 13 + 7) & 0xFF) as u8;
        }

        let mut manifest = vault
            .get_or_create_manifest(entry_id, OfflineStreamKind::Progressive, "video/mp4", total as u64, 3)
            .unwrap();
        for idx in 0..3 {
            let s = idx * (BLOCK_SIZE_BYTES as usize);
            let e = ((idx + 1) * (BLOCK_SIZE_BYTES as usize)).min(total);
            let p = vault.block_path(entry_id, idx).unwrap();
            vault
                .write_encrypted_file(entry_id, &format!("b_{:06}", idx), &p, &plain[s..e])
                .unwrap();
        }
        manifest.completed_blocks = 3;
        vault.save_manifest(&manifest).unwrap();

        // Raw file on disk MUST NOT contain plaintext `ftypisom` magic or `.mp4` extension!
        let b0 = fs::read(vault.block_path(entry_id, 0).unwrap()).unwrap();
        assert!(!b0[..64].windows(8).any(|w| w == b"ftypisom"));
        for f in fs::read_dir(vault.entry_dir(entry_id).unwrap()).unwrap().flatten() {
            let name = f.file_name().to_string_lossy().to_ascii_lowercase();
            assert!(!name.ends_with(".mp4") && !name.ends_with(".mkv") && !name.ends_with(".ts"));
        }

        // Cross-block range seek across block 0 -> block 1 -> block 2
        let cross_start = BLOCK_SIZE_BYTES - 1234;
        let cross_end = BLOCK_SIZE_BYTES * 2 + 777;
        let decrypted = vault
            .read_progressive_range(entry_id, cross_start, cross_end)
            .unwrap();
        assert_eq!(
            decrypted,
            plain[cross_start as usize..=cross_end as usize]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_danmaku_gzip_encryption_roundtrip_and_delete() {
        let dir = temp_test_dir("dm");
        let vault = VaultCore::open(&dir).unwrap();
        let entry_id = "auv_dmtest01";
        let comments = vec![
            OfflineDanmakuItem {
                time_ms: 1200,
                text: "名场面打卡".to_string(),
                color: "#FFFFFF".to_string(),
                mode: 1,
            },
            OfflineDanmakuItem {
                time_ms: 48500,
                text: "画质真清晰".to_string(),
                color: "#22D3EE".to_string(),
                mode: 1,
            },
        ];
        let count = vault.save_danmaku(entry_id, &comments).unwrap();
        assert_eq!(count, 2);

        // Plaintext Chinese string must NOT appear on disk
        let raw_on_disk = fs::read(vault.danmaku_path(entry_id).unwrap()).unwrap();
        assert!(!raw_on_disk
            .windows("名场面打卡".len())
            .any(|w| w == "名场面打卡".as_bytes()));

        let loaded = vault.load_danmaku(entry_id).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].text, "名场面打卡");
        assert_eq!(loaded[1].time_ms, 48500);

        // Delete removes directory completely
        let mut del = HashSet::new();
        del.insert(entry_id.to_string());
        vault.delete_entries(&del);
        assert!(!vault.entry_dir(entry_id).unwrap().exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_authenticated_loopback_enforces_token_and_serves_206_range() {
        let dir = temp_test_dir("http");
        let state = OfflineVaultState::default();
        let port = state.spawn_loopback_server(dir.clone()).await.unwrap();
        let vault = state.vault().unwrap();

        let entry_id = "auv_http01";
        let payload: Vec<u8> = (0..100_000).map(|i| (i % 251) as u8).collect();
        let mut m = vault
            .get_or_create_manifest(entry_id, OfflineStreamKind::Progressive, "video/mp4", payload.len() as u64, 1)
            .unwrap();
        let b0 = vault.block_path(entry_id, 0).unwrap();
        vault
            .write_encrypted_file(entry_id, "b_000000", &b0, &payload)
            .unwrap();
        m.completed_blocks = 1;
        vault.save_manifest(&m).unwrap();

        let client = Client::new();
        // Missing token -> 403 Forbidden
        let r_unauth = client
            .get(format!("http://127.0.0.1:{}/vault/{}/stream", port, entry_id))
            .send()
            .await
            .unwrap();
        assert_eq!(r_unauth.status(), StatusCode::FORBIDDEN);

        // Wrong token -> 403 Forbidden
        let r_bad = client
            .get(format!("http://127.0.0.1:{}/vault/{}/stream?vt=wrongtoken", port, entry_id))
            .send()
            .await
            .unwrap();
        assert_eq!(r_bad.status(), StatusCode::FORBIDDEN);

        // Valid token + Range -> 206 Partial Content with exact decrypted bytes
        let r_ok = client
            .get(format!(
                "http://127.0.0.1:{}/vault/{}/stream?vt={}",
                port,
                entry_id,
                state.token()
            ))
            .header(header::RANGE, "bytes=1234-5678")
            .send()
            .await
            .unwrap();
        assert_eq!(r_ok.status(), StatusCode::PARTIAL_CONTENT);
        let body = r_ok.bytes().await.unwrap();
        assert_eq!(body.as_ref(), &payload[1234..=5678]);

        let _ = fs::remove_dir_all(&dir);
    }
}
