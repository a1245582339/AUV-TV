use auv_core::{
    count_real_episodes as core_count_real_episodes, merge_sync_states,
    normalize_media_title as core_normalize_media_title, AiProviderConfig, AuvEngine, AuvError,
    CloudCredentials, CloudProvider, CloudQrSession, FollowSeriesRecord, LanAiSearchEvent,
    LanAiSearchStatus, PlayCandidateInput, ProxyProfile, SecretStore, SiteHealthLedger, SpiderHost,
    SyncStateV2, SyncedDeviceInfo, TvBoxLiveSource, TvBoxSubscription,
};
use std::collections::HashMap;
use std::sync::Arc;
use thiserror::Error;
use tokio::runtime::Runtime;

uniffi::setup_scaffolding!();

#[derive(Debug, Error, uniffi::Error)]
pub enum NativeCoreError {
    #[error("{reason}")]
    AuthRequired { provider: String, reason: String },
    #[error("{reason}")]
    ShareDead { reason: String },
    #[error("{reason}")]
    Failure { reason: String },
}

impl From<AuvError> for NativeCoreError {
    fn from(err: AuvError) -> Self {
        match err {
            AuvError::AuthRequired { provider, message } => NativeCoreError::AuthRequired {
                provider: provider.as_str().to_string(),
                reason: message,
            },
            AuvError::ShareDead(reason) => NativeCoreError::ShareDead { reason },
            other => NativeCoreError::Failure {
                reason: other.to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, uniffi::Enum)]
pub enum NativeProxyProfile {
    Desktop,
    Mobile,
    TvLowMem,
}

impl From<NativeProxyProfile> for ProxyProfile {
    fn from(p: NativeProxyProfile) -> Self {
        match p {
            NativeProxyProfile::Desktop => ProxyProfile::Desktop,
            NativeProxyProfile::Mobile => ProxyProfile::Mobile,
            NativeProxyProfile::TvLowMem => ProxyProfile::TvLowMem,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct NativeProxyStats {
    pub bps: u64,
    pub active_workers: u32,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct NativeLanPushInfo {
    pub url: String,
    pub ip: String,
    pub port: u16,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct NativeRealEpisodeCount {
    pub count: u32,
    pub latest_name: String,
}

#[uniffi::export(callback_interface)]
pub trait NativeSpiderCallback: Send + Sync {
    fn is_available(&self) -> bool;
    fn invoke_spider(
        &self,
        jar_url: String,
        api_class: String,
        site_key: String,
        ext: String,
        action: String,
        args_json: String,
    ) -> Result<String, NativeCoreError>;
}

#[uniffi::export(callback_interface)]
pub trait NativeSecretStoreCallback: Send + Sync {
    fn get_string(&self, key: String) -> Option<String>;
    fn set_string(&self, key: String, value: String);
    fn remove(&self, key: String);
}

#[uniffi::export(callback_interface)]
pub trait NativeLanPushCallback: Send + Sync {
    fn on_config_pushed(&self, payload_json: String);
}

#[uniffi::export(callback_interface)]
pub trait NativeLanAiSearchCallback: Send + Sync {
    fn on_ai_prompt_submitted(&self, seq: u64, prompt: String);
    fn on_ai_next_batch_requested(&self, seq: u64);
    fn on_ai_candidate_selected(&self, title: String);
}

struct BridgedSpiderHost {
    cb: Box<dyn NativeSpiderCallback>,
}

impl SpiderHost for BridgedSpiderHost {
    fn is_available(&self) -> bool {
        self.cb.is_available()
    }

    fn invoke_spider(
        &self,
        jar_url: String,
        api_class: String,
        site_key: String,
        ext: String,
        action: String,
        args_json: String,
    ) -> Result<String, String> {
        self.cb
            .invoke_spider(jar_url, api_class, site_key, ext, action, args_json)
            .map_err(|e| e.to_string())
    }
}

struct BridgedSecretStore {
    cb: Box<dyn NativeSecretStoreCallback>,
}

impl SecretStore for BridgedSecretStore {
    fn get_string(&self, key: String) -> Option<String> {
        self.cb.get_string(key)
    }

    fn set_string(&self, key: String, value: String) {
        self.cb.set_string(key, value);
    }

    fn remove(&self, key: String) {
        self.cb.remove(key);
    }
}

#[derive(uniffi::Object)]
pub struct AuvNativeCore {
    runtime: Runtime,
    engine: Arc<AuvEngine>,
}

fn to_json<T: serde::Serialize>(val: &T) -> Result<String, NativeCoreError> {
    serde_json::to_string(val).map_err(|e| NativeCoreError::Failure {
        reason: e.to_string(),
    })
}

fn parse_provider(raw: &str) -> Result<CloudProvider, NativeCoreError> {
    CloudProvider::from_key(raw).ok_or_else(|| NativeCoreError::Failure {
        reason: format!("Unknown cloud provider: {}", raw),
    })
}

#[uniffi::export]
impl AuvNativeCore {
    #[uniffi::constructor]
    pub fn new(
        spider_callback: Box<dyn NativeSpiderCallback>,
        store_callback: Box<dyn NativeSecretStoreCallback>,
    ) -> Result<Arc<Self>, NativeCoreError> {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(4, 8))
            .unwrap_or(6);
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(threads)
            .enable_all()
            .build()
            .map_err(|e| NativeCoreError::Failure {
                reason: format!("Failed to initialize Tokio runtime: {}", e),
            })?;
        let engine = AuvEngine::new(
            Arc::new(BridgedSpiderHost { cb: spider_callback }),
            Arc::new(BridgedSecretStore { cb: store_callback }),
        )?;
        Ok(Arc::new(Self { runtime, engine }))
    }

    pub fn start_local_proxy(&self, profile: NativeProxyProfile) -> Result<u16, NativeCoreError> {
        self.runtime
            .block_on(self.engine.start_local_proxy(profile.into()))
            .map_err(Into::into)
    }

    pub fn get_proxy_stats(&self) -> NativeProxyStats {
        let s = self.engine.get_proxy_stats();
        NativeProxyStats {
            bps: s.bps,
            active_workers: s.active_workers as u32,
        }
    }

    pub fn build_media_proxy_url(
        &self,
        raw_url: String,
        ua: Option<String>,
        referer: Option<String>,
        cookie: Option<String>,
        is_live: bool,
    ) -> String {
        self.engine
            .build_media_proxy_url(&raw_url, ua, referer, cookie, is_live)
    }

    pub fn start_lan_config_push(
        &self,
        device_name: String,
        listener: Box<dyn NativeLanPushCallback>,
    ) -> Result<NativeLanPushInfo, NativeCoreError> {
        let cb_arc = Arc::new(listener);
        let (url, ip, port) = self
            .runtime
            .block_on(self.engine.start_lan_config_push(
                device_name,
                Arc::new(move |payload| {
                    if let Ok(json) = serde_json::to_string(&payload) {
                        cb_arc.on_config_pushed(json);
                    }
                }),
            ))?;
        Ok(NativeLanPushInfo { url, ip, port })
    }

    pub fn stop_lan_config_push(&self) {
        self.engine.stop_lan_config_push();
    }

    pub fn start_lan_ai_search_push(
        &self,
        device_name: String,
        listener: Box<dyn NativeLanAiSearchCallback>,
    ) -> Result<NativeLanPushInfo, NativeCoreError> {
        let cb_arc = Arc::new(listener);
        let (url, ip, port) = self
            .runtime
            .block_on(self.engine.start_lan_ai_search_push(
                device_name,
                Arc::new(move |event| match event {
                    LanAiSearchEvent::PromptSubmitted { seq, prompt } => {
                        cb_arc.on_ai_prompt_submitted(seq, prompt);
                    }
                    LanAiSearchEvent::NextBatchRequested { seq } => {
                        cb_arc.on_ai_next_batch_requested(seq);
                    }
                    LanAiSearchEvent::CandidateSelected { title } => {
                        cb_arc.on_ai_candidate_selected(title.unwrap_or_default());
                    }
                }),
            ))?;
        Ok(NativeLanPushInfo { url, ip, port })
    }

    pub fn update_lan_ai_search_status_json(
        &self,
        status_json: String,
    ) -> Result<(), NativeCoreError> {
        let status: LanAiSearchStatus =
            serde_json::from_str(&status_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        self.engine.update_lan_ai_search_status(status);
        Ok(())
    }

    pub fn stop_lan_ai_search_push(&self) {
        self.engine.stop_lan_ai_search_push();
    }

    pub fn get_credentials_json(&self) -> Result<String, NativeCoreError> {
        to_json(&self.engine.get_credentials())
    }

    pub fn set_credentials_json(&self, creds_json: String) -> Result<(), NativeCoreError> {
        let creds: CloudCredentials =
            serde_json::from_str(&creds_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        self.engine.set_credentials(creds);
        Ok(())
    }

    pub fn set_active_subscription_json(&self, sub_json: String) -> Result<(), NativeCoreError> {
        let sub: TvBoxSubscription =
            serde_json::from_str(&sub_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        self.engine.set_active_subscription(sub);
        Ok(())
    }

    pub fn load_subscription_json(&self, raw_url: String) -> Result<String, NativeCoreError> {
        let res = self
            .runtime
            .block_on(self.engine.load_subscription(&raw_url))?;
        to_json(&res)
    }

    pub fn resolve_custom_live_json(&self, raw_url: String) -> Result<String, NativeCoreError> {
        let res = self
            .runtime
            .block_on(self.engine.resolve_custom_live(&raw_url))?;
        to_json(&res)
    }

    pub fn load_live_groups_json(&self, source_json: String) -> Result<String, NativeCoreError> {
        let src: TvBoxLiveSource =
            serde_json::from_str(&source_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let groups = self.runtime.block_on(self.engine.load_live_groups(&src))?;
        to_json(&groups)
    }

    pub fn vod_home_json(&self, site_key: String) -> Result<String, NativeCoreError> {
        let home = self.runtime.block_on(self.engine.vod_home(&site_key))?;
        to_json(&home)
    }

    pub fn vod_category_json(
        &self,
        site_key: String,
        type_id: String,
        page: u32,
    ) -> Result<String, NativeCoreError> {
        let cat = self
            .runtime
            .block_on(self.engine.vod_category(&site_key, &type_id, page))?;
        to_json(&cat)
    }

    pub fn vod_search_json(
        &self,
        keyword: String,
        site_keys: Vec<String>,
    ) -> Result<String, NativeCoreError> {
        let hits = self
            .runtime
            .block_on(self.engine.vod_search(&keyword, site_keys))?;
        to_json(&hits)
    }

    pub fn vod_detail_json(
        &self,
        site_key: String,
        vod_id: String,
    ) -> Result<String, NativeCoreError> {
        let det = self
            .runtime
            .block_on(self.engine.vod_detail(&site_key, &vod_id))?;
        to_json(&det)
    }

    pub fn aggregate_pan_drives_json(&self, keyword: String) -> Result<String, NativeCoreError> {
        let groups = self
            .runtime
            .block_on(self.engine.aggregate_pan_drives(&keyword))?;
        to_json(&groups)
    }

    pub fn aggregate_pan_share_detail_json(
        &self,
        provider: String,
        share_url: String,
        title: String,
        site_key: String,
        site_name: String,
    ) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let det = self.runtime.block_on(
            self.engine
                .aggregate_pan_share_detail(p, &share_url, &title, &site_key, &site_name),
        )?;
        to_json(&det)
    }

    pub fn resolve_playable_stream_json(
        &self,
        episode_url: String,
        site_key: String,
        prefer_raw: bool,
    ) -> Result<String, NativeCoreError> {
        let resolved = self.runtime.block_on(self.engine.resolve_playable_stream(
            &episode_url,
            &site_key,
            prefer_raw,
        ))?;
        to_json(&resolved)
    }

    pub fn cloud_qr_start_json(&self, provider: String) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let session = self.runtime.block_on(self.engine.cloud_qr_start(p))?;
        to_json(&session)
    }

    pub fn cloud_qr_poll_json(&self, session_json: String) -> Result<String, NativeCoreError> {
        let session: CloudQrSession =
            serde_json::from_str(&session_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let outcome = self.runtime.block_on(self.engine.cloud_qr_poll(&session))?;
        to_json(&outcome)
    }

    pub fn cloud_pan123_login(
        &self,
        passport: String,
        password: String,
    ) -> Result<String, NativeCoreError> {
        self.runtime
            .block_on(self.engine.cloud_pan123_login(&passport, &password))
            .map_err(Into::into)
    }

    pub fn cloud_list_dir_json(
        &self,
        provider: String,
        dir_id: String,
    ) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let files = self
            .runtime
            .block_on(self.engine.cloud_list_dir(p, &dir_id))?;
        to_json(&files)
    }

    // =========================================================================
    // 1. Site Health Patrol, 24h Circuit Breaker & 256KB Stream Probing
    // =========================================================================

    pub fn probe_sites_health_json(
        &self,
        force_refresh: bool,
        concurrency: u32,
    ) -> Result<String, NativeCoreError> {
        let outcomes = self
            .runtime
            .block_on(self.engine.probe_sites_health(force_refresh, concurrency))?;
        to_json(&outcomes)
    }

    pub fn get_healthy_sites_json(&self, include_dead: bool) -> Result<String, NativeCoreError> {
        let ranked = self.engine.get_sites_with_health(include_dead);
        to_json(&ranked)
    }

    pub fn get_site_health_ledger_json(&self) -> Result<String, NativeCoreError> {
        to_json(&self.engine.get_site_health_ledger())
    }

    pub fn import_site_health_ledger_json(
        &self,
        ledger_json: String,
    ) -> Result<(), NativeCoreError> {
        let ledger: SiteHealthLedger =
            serde_json::from_str(&ledger_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        self.engine.import_site_health_ledger(ledger);
        Ok(())
    }

    pub fn reset_site_health(&self, site_key: Option<String>) {
        self.engine.reset_site_health(site_key.as_deref());
    }

    pub fn probe_stream_url_json(
        &self,
        url: String,
        site_key: String,
        headers_json: Option<String>,
    ) -> Result<String, NativeCoreError> {
        let headers: Option<HashMap<String, String>> = match headers_json {
            Some(ref raw) if !raw.trim().is_empty() => {
                Some(serde_json::from_str(raw).map_err(|e| NativeCoreError::Failure {
                    reason: e.to_string(),
                })?)
            }
            _ => None,
        };
        let res = self
            .runtime
            .block_on(self.engine.probe_stream_url(&url, &site_key, headers))?;
        to_json(&res)
    }

    pub fn probe_play_candidates_json(
        &self,
        candidates_json: String,
        concurrency: u32,
    ) -> Result<String, NativeCoreError> {
        let candidates: Vec<PlayCandidateInput> =
            serde_json::from_str(&candidates_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let res = self
            .runtime
            .block_on(self.engine.probe_play_candidates(candidates, concurrency))?;
        to_json(&res)
    }

    // =========================================================================
    // 2. Title Normalization & Anti-Fake-Trailer Series Follow Updates
    // =========================================================================

    pub fn normalize_media_title(&self, raw_title: String) -> String {
        core_normalize_media_title(&raw_title)
    }

    pub fn count_real_episodes(&self, vod_play_url: String) -> NativeRealEpisodeCount {
        let (count, latest_name) = core_count_real_episodes(&vod_play_url);
        NativeRealEpisodeCount { count, latest_name }
    }

    pub fn check_followed_updates_json(
        &self,
        follows_json: String,
        max_sites_per_item: u32,
    ) -> Result<String, NativeCoreError> {
        let follows: Vec<FollowSeriesRecord> =
            serde_json::from_str(&follows_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let updates = self
            .runtime
            .block_on(self.engine.check_followed_updates(follows, max_sites_per_item))?;
        to_json(&updates)
    }

    // =========================================================================
    // 3. Personal Netdisk Multi-Device Sync Protocol v2
    // =========================================================================

    pub fn sync_create_netdisk_pairing_json(
        &self,
        provider: String,
        device_json: String,
        local_state_json: String,
    ) -> Result<String, NativeCoreError> {
        let p = if provider.trim().is_empty() {
            None
        } else {
            Some(parse_provider(&provider)?)
        };
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let local_state: SyncStateV2 =
            serde_json::from_str(&local_state_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let res = self
            .runtime
            .block_on(
                self.engine
                    .sync_create_netdisk_pairing_code(p, &device, &local_state),
            )?;
        to_json(&res)
    }

    pub fn sync_poll_netdisk_pairing_json(
        &self,
        provider: String,
        code: String,
        group_id: String,
    ) -> Result<String, NativeCoreError> {
        let p = if provider.trim().is_empty() {
            None
        } else {
            Some(parse_provider(&provider)?)
        };
        let res = self.runtime.block_on(
            self.engine
                .sync_poll_netdisk_pairing_status(p, &code, &group_id),
        )?;
        to_json(&res)
    }

    pub fn sync_claim_netdisk_pairing_json(
        &self,
        provider: String,
        code: String,
        device_json: String,
        local_state_json: String,
        overwrite_source_conflict: bool,
    ) -> Result<String, NativeCoreError> {
        let p = if provider.trim().is_empty() {
            None
        } else {
            Some(parse_provider(&provider)?)
        };
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let local_state: SyncStateV2 =
            serde_json::from_str(&local_state_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let res = self.runtime.block_on(self.engine.sync_claim_netdisk_pairing_code(
            p,
            &code,
            &device,
            &local_state,
            overwrite_source_conflict,
        ))?;
        to_json(&res)
    }

    pub fn sync_netdisk_now_json(
        &self,
        provider: String,
        device_json: String,
        local_state_json: String,
        force_push: bool,
    ) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let local_state: SyncStateV2 =
            serde_json::from_str(&local_state_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let res = self.runtime.block_on(self.engine.sync_netdisk_now(
            p,
            &device,
            &local_state,
            force_push,
        ))?;
        to_json(&res)
    }

    pub fn sync_remove_netdisk_device_json(
        &self,
        provider: String,
        group_id: String,
        target_device_id: String,
    ) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let res = self.runtime.block_on(self.engine.sync_remove_netdisk_device(
            p,
            &group_id,
            &target_device_id,
        ))?;
        to_json(&res)
    }

    pub fn sync_merge_states_json(
        &self,
        local_state_json: String,
        remote_state_json: String,
        sync_sources: bool,
    ) -> Result<String, NativeCoreError> {
        let local: SyncStateV2 =
            serde_json::from_str(&local_state_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let remote: SyncStateV2 =
            serde_json::from_str(&remote_state_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let merged = merge_sync_states(&local, &remote, sync_sources);
        to_json(&merged)
    }

    pub fn cloud_cleanup_temp_json(
        &self,
        provider: String,
        keep: Vec<String>,
    ) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let res = self.runtime.block_on(
            auv_core::netdisk::cleanup::cleanup_provider_temp(&self.engine.netdisk, p, &keep),
        )?;
        to_json(&res)
    }

    pub fn cloud_purge_all_temp(&self) -> Result<String, NativeCoreError> {
        let res = self
            .runtime
            .block_on(auv_core::netdisk::cleanup::purge_all_temp(
                &self.engine.netdisk,
                true,
            ));
        to_json(&res)
    }

    pub fn cloud_release_temp_for_episode_json(
        &self,
        episode_url: String,
    ) -> Result<String, NativeCoreError> {
        let res = self.runtime.block_on(
            auv_core::netdisk::cleanup::release_temp_for_episode(
                &self.engine.netdisk,
                &episode_url,
            ),
        )?;
        to_json(&res)
    }

    // =========================================================================
    // 4. Multi-Device E2EE AI Key Vault & Connectivity Verification
    // =========================================================================

    pub fn ai_get_vault_status_json(
        &self,
        device_json: String,
        sync_provider: String,
        group_id: String,
    ) -> Result<String, NativeCoreError> {
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let prov = if sync_provider.trim().is_empty() {
            None
        } else {
            CloudProvider::from_key(sync_provider.trim())
        };
        let res = self
            .runtime
            .block_on(self.engine.ai_get_vault_status(&device, prov, &group_id))?;
        to_json(&res)
    }

    pub fn ai_save_provider_config_json(
        &self,
        config_json: String,
        device_json: String,
        sync_provider: String,
        group_id: String,
    ) -> Result<String, NativeCoreError> {
        let config: AiProviderConfig =
            serde_json::from_str(&config_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let prov = if sync_provider.trim().is_empty() {
            None
        } else {
            CloudProvider::from_key(sync_provider.trim())
        };
        let res = self.runtime.block_on(self.engine.ai_save_provider_config(
            &config,
            &device,
            prov,
            &group_id,
        ))?;
        to_json(&res)
    }

    pub fn ai_clear_provider_config_json(
        &self,
        device_json: String,
        sync_provider: String,
        group_id: String,
    ) -> Result<String, NativeCoreError> {
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let prov = if sync_provider.trim().is_empty() {
            None
        } else {
            CloudProvider::from_key(sync_provider.trim())
        };
        let res = self
            .runtime
            .block_on(self.engine.ai_clear_provider_config(&device, prov, &group_id))?;
        to_json(&res)
    }

    pub fn ai_sync_vault_now_json(
        &self,
        provider: String,
        device_json: String,
        group_id: String,
    ) -> Result<String, NativeCoreError> {
        let p = parse_provider(&provider)?;
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let res = self
            .runtime
            .block_on(self.engine.ai_sync_vault_now(p, &device, &group_id))?;
        to_json(&res)
    }

    pub fn ai_test_provider_connection_json(
        &self,
        config_json: String,
    ) -> Result<String, NativeCoreError> {
        let config: AiProviderConfig =
            serde_json::from_str(&config_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let res = self
            .runtime
            .block_on(self.engine.ai_test_provider_connection(&config))?;
        to_json(&res)
    }

    pub fn ai_has_local_config(&self, device_json: String) -> bool {
        let Ok(device) = serde_json::from_str::<SyncedDeviceInfo>(&device_json) else {
            return false;
        };
        self.engine.ai_has_local_config(&device)
    }

    pub fn ai_smart_search_json(
        &self,
        device_json: String,
        prompt: String,
        exclude_titles_json: String,
    ) -> Result<String, NativeCoreError> {
        let device: SyncedDeviceInfo =
            serde_json::from_str(&device_json).map_err(|e| NativeCoreError::Failure {
                reason: e.to_string(),
            })?;
        let exclude_titles: Vec<String> = if exclude_titles_json.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(&exclude_titles_json).unwrap_or_default()
        };
        let res = self.runtime.block_on(self.engine.ai_smart_search(
            &device,
            &prompt,
            &exclude_titles,
        ))?;
        to_json(&res)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    struct DummySpider;
    impl NativeSpiderCallback for DummySpider {
        fn is_available(&self) -> bool {
            false
        }
        fn invoke_spider(
            &self,
            _jar_url: String,
            _api_class: String,
            _site_key: String,
            _ext: String,
            _action: String,
            _args_json: String,
        ) -> Result<String, NativeCoreError> {
            Err(NativeCoreError::Failure {
                reason: "noop".into(),
            })
        }
    }

    #[derive(Default)]
    struct DummyStore {
        data: Mutex<HashMap<String, String>>,
    }
    impl NativeSecretStoreCallback for DummyStore {
        fn get_string(&self, key: String) -> Option<String> {
            self.data.lock().unwrap().get(&key).cloned()
        }
        fn set_string(&self, key: String, value: String) {
            self.data.lock().unwrap().insert(key, value);
        }
        fn remove(&self, key: String) {
            self.data.lock().unwrap().remove(&key);
        }
    }

    #[test]
    fn test_ffi_surface_smoke() {
        let core = AuvNativeCore::new(Box::new(DummySpider), Box::new(DummyStore::default()))
            .expect("init AuvNativeCore");
        assert_eq!(
            core.normalize_media_title("[4K] 庆余年 第二季 (2024) HD中字".into()),
            "庆余年第二季"
        );
        let ep = core.count_real_episodes(
            "第1集$http://a/1.m3u8#第2集$http://a/2.m3u8#第3集预告$http://a/3p.m3u8".into(),
        );
        assert_eq!(ep.count, 2);
        assert_eq!(ep.latest_name, "第2集");

        let merged_json = core
            .sync_merge_states_json(
                r#"{"schemaVersion":1,"updatedAt":100,"history":[{"title":"繁花","positionSec":50,"updatedAt":100}],"follows":[],"siteHealth":{}}"#.into(),
                r#"{"schemaVersion":2,"groupId":"g_smoke","version":3,"updatedAt":200,"devices":[{"deviceId":"d1","name":"TV","platform":"tv","pairedAt":100,"lastSeenAt":200}],"history":[{"title":"[4K] 繁花 (2023)","positionSec":300,"updatedAt":200}],"follows":[],"siteHealth":{}}"#.into(),
                true,
            )
            .unwrap();
        assert!(merged_json.contains("\"schemaVersion\":2"));
        assert!(merged_json.contains("\"groupId\":\"g_smoke\""));
        assert!(merged_json.contains("\"positionSec\":300"));

        // Verify unauthenticated netdisk sync FFI calls return structured AuthRequired error
        let dev_json = r#"{"deviceId":"d_mobile","name":"Pixel 7","platform":"mobile"}"#;
        let auth_err = core
            .sync_create_netdisk_pairing_json("quark".into(), dev_json.into(), "{}".into())
            .unwrap_err();
        assert!(matches!(
            auth_err,
            NativeCoreError::AuthRequired { ref provider, .. } if provider == "quark"
        ));

        let poll_err = core
            .sync_poll_netdisk_pairing_json("ali".into(), "087309".into(), "g1".into())
            .unwrap_err();
        assert!(matches!(
            poll_err,
            NativeCoreError::AuthRequired { ref provider, .. } if provider == "ali"
        ));

        let claim_err = core
            .sync_claim_netdisk_pairing_json(
                "baidu".into(),
                "087309".into(),
                dev_json.into(),
                "{}".into(),
                false,
            )
            .unwrap_err();
        assert!(matches!(
            claim_err,
            NativeCoreError::AuthRequired { ref provider, .. } if provider == "baidu"
        ));

        let sync_err = core
            .sync_netdisk_now_json("pan123".into(), dev_json.into(), "{}".into(), false)
            .unwrap_err();
        assert!(matches!(
            sync_err,
            NativeCoreError::AuthRequired { ref provider, .. } if provider == "pan123"
        ));

        let rem_err = core
            .sync_remove_netdisk_device_json("uc".into(), "g1".into(), "d_other".into())
            .unwrap_err();
        assert!(matches!(
            rem_err,
            NativeCoreError::AuthRequired { ref provider, .. } if provider == "uc"
        ));

        // Verify cloud temp cleanup FFI exports work cleanly with empty credentials (skipped, no error)
        let purge_json = core.cloud_purge_all_temp().expect("cloud_purge_all_temp");
        assert!(purge_json.contains("\"provider\":\"quark\""));
        assert!(purge_json.contains("\"provider\":\"baidu\""));
        assert!(purge_json.contains("\"skipped\":true"));

        let clean_json = core
            .cloud_cleanup_temp_json("quark".into(), vec![])
            .expect("cloud_cleanup_temp_json");
        assert!(clean_json.contains("\"skipped\":true"));

        let release_json = core
            .cloud_release_temp_for_episode_json("https://example.com/normal.m3u8".into())
            .expect("cloud_release_temp_for_episode_json");
        assert_eq!(release_json, "[]");
    }
}
