use auv_core::{
    AuvEngine, AuvError, CloudCredentials, CloudProvider, CloudQrSession, ProxyProfile,
    SecretStore, SpiderHost, TvBoxLiveSource, TvBoxSubscription,
};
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
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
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
}
