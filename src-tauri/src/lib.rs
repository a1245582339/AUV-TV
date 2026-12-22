pub mod local_proxy;

use std::sync::atomic::{AtomicU16, Ordering};

static LOCAL_PROXY_PORT: AtomicU16 = AtomicU16::new(0);

#[tauri::command]
fn get_local_proxy_port() -> u16 {
    LOCAL_PROXY_PORT.load(Ordering::Relaxed)
}

#[tauri::command]
fn native_unwrap_subscription(raw_bytes: Vec<u8>) -> Result<String, String> {
    let outcome = tvbox_core::unwrap::unwrap_subscription_bytes(&raw_bytes)?;
    serde_json::to_string(&outcome).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            tauri::async_runtime::spawn(async {
                if let Ok(port) = local_proxy::spawn_local_proxy().await {
                    LOCAL_PROXY_PORT.store(port, Ordering::Relaxed);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_local_proxy_port,
            native_unwrap_subscription
        ])
        .run(tauri::generate_context!())
        .expect("error while running TVBox desktop application");
}
