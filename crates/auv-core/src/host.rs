use crate::model::CloudCredentials;
use std::collections::HashMap;
use std::sync::Mutex;

/// Native spider bridge implemented by the platform host:
/// - Android: native `DexClassLoader` executing TVBox `.jar` DEX bytecode directly (zero JRE)
/// - Desktop: isolated JRE sidecar (`java_spider.rs`)
/// - Web / Tests: optional no-op host
pub trait SpiderHost: Send + Sync {
    fn is_available(&self) -> bool;

    /// Invokes a TVBox `com.github.catvod.crawler.Spider` method:
    /// `action`: `"home"` | `"category"` | `"detail"` | `"search"` | `"player"`
    fn invoke_spider(
        &self,
        jar_url: String,
        api_class: String,
        site_key: String,
        ext: String,
        action: String,
        args_json: String,
    ) -> Result<String, String>;
}

pub struct NoopSpiderHost;

impl SpiderHost for NoopSpiderHost {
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
    ) -> Result<String, String> {
        Err("SpiderHost not available on this platform".to_string())
    }
}

/// Persistent key-value / credential store provided by the platform host
/// (Android DataStore/EncryptedSharedPreferences, Desktop disk store, or in-memory for tests).
pub trait SecretStore: Send + Sync {
    fn get_string(&self, key: String) -> Option<String>;
    fn set_string(&self, key: String, value: String);
    fn remove(&self, key: String);
}

#[derive(Default)]
pub struct MemorySecretStore {
    map: Mutex<HashMap<String, String>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for MemorySecretStore {
    fn get_string(&self, key: String) -> Option<String> {
        self.map.lock().ok()?.get(&key).cloned()
    }

    fn set_string(&self, key: String, value: String) {
        if let Ok(mut g) = self.map.lock() {
            g.insert(key, value);
        }
    }

    fn remove(&self, key: String) {
        if let Ok(mut g) = self.map.lock() {
            g.remove(&key);
        }
    }
}

const CREDENTIALS_STORE_KEY: &str = "auv_cloud_credentials_v1";
const SHARE_PASSCODES_STORE_KEY: &str = "auv_share_passcodes_v1";

pub fn load_credentials(store: &dyn SecretStore) -> CloudCredentials {
    store
        .get_string(CREDENTIALS_STORE_KEY.to_string())
        .and_then(|raw| serde_json::from_str::<CloudCredentials>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_credentials(store: &dyn SecretStore, creds: &CloudCredentials) {
    if let Ok(raw) = serde_json::to_string(creds) {
        store.set_string(CREDENTIALS_STORE_KEY.to_string(), raw);
    }
}

pub fn load_share_passcodes(store: &dyn SecretStore) -> HashMap<String, String> {
    store
        .get_string(SHARE_PASSCODES_STORE_KEY.to_string())
        .and_then(|raw| serde_json::from_str::<HashMap<String, String>>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_share_passcodes(store: &dyn SecretStore, passcodes: &HashMap<String, String>) {
    if let Ok(raw) = serde_json::to_string(passcodes) {
        store.set_string(SHARE_PASSCODES_STORE_KEY.to_string(), raw);
    }
}
