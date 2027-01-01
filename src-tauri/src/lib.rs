pub mod fast_updater;
pub mod java_spider;
pub mod local_proxy;
pub mod mpv_ffi;
pub mod mpv_player;
pub mod offline_vault;

use fast_updater::{
    desktop_cancel_update, desktop_check_update, desktop_download_and_install_update,
    FastUpdaterState,
};

use java_spider::{JavaSpiderInvokeRequest, JavaSpiderState, JavaSpiderStatus};
use mpv_player::{MpvAvailability, MpvExternalSubtitle, MpvPlaybackState, MpvState};
use offline_vault::{
    OfflineCacheEnqueueInput, OfflineCacheEntry, OfflineCacheStats, OfflineDanmakuItem,
    OfflinePlaybackInfo, OfflineResolvedStreamInput, OfflineVaultState,
};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicU16, Ordering},
    Arc,
};
use tauri::{Manager, WindowEvent};
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, Default)]
pub struct LocalProxyState {
    port: Arc<AtomicU16>,
}

#[derive(Clone)]
pub struct DesktopAiClientState {
    client: Result<auv_proxy::StrictAiHttpClient, String>,
}

impl Default for DesktopAiClientState {
    fn default() -> Self {
        Self {
            client: auv_proxy::StrictAiHttpClient::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAiHttpResponse {
    pub status: u16,
    pub body: String,
}

#[tauri::command]
async fn desktop_ai_chat_completions(
    state: tauri::State<'_, DesktopAiClientState>,
    base_url: String,
    api_key: String,
    body_json: String,
    timeout_ms: Option<u64>,
) -> Result<DesktopAiHttpResponse, String> {
    let client = state.client.as_ref().map_err(|e| e.clone())?;
    let (status, body) = client
        .post_chat_completions(&base_url, &api_key, &body_json, timeout_ms.unwrap_or(35_000))
        .await?;
    Ok(DesktopAiHttpResponse { status, body })
}

impl LocalProxyState {
    pub fn port(&self) -> u16 {
        self.port.load(Ordering::Relaxed)
    }

    pub fn set_port(&self, port: u16) {
        self.port.store(port, Ordering::Relaxed);
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopEnvInfo {
    pub version: String,
    pub os: String,
    pub arch: String,
    pub platform_label: String,
    pub proxy_port: u16,
    pub app_data_dir: String,
}

pub fn format_platform_label(os: &str, arch: &str) -> String {
    match (os, arch) {
        ("macos", "aarch64") => "macOS Apple Silicon".to_string(),
        ("macos", "x86_64") => "macOS Intel".to_string(),
        ("macos", other) => format!("macOS ({})", other),
        ("windows", "x86_64") => "Windows 64位".to_string(),
        ("windows", "aarch64") => "Windows ARM64".to_string(),
        ("windows", "x86") => "Windows 32位".to_string(),
        ("windows", other) => format!("Windows ({})", other),
        ("linux", "x86_64") => "Linux 64位".to_string(),
        ("linux", "aarch64") => "Linux ARM64".to_string(),
        ("linux", other) => format!("Linux ({})", other),
        (other_os, other_arch) => format!("{} ({})", other_os, other_arch),
    }
}

#[tauri::command]
fn get_local_proxy_port(state: tauri::State<'_, LocalProxyState>) -> u16 {
    state.port()
}

#[tauri::command]
fn native_unwrap_subscription(raw_bytes: Vec<u8>) -> Result<String, String> {
    core_unwrap_subscription(raw_bytes)
}

#[tauri::command]
fn core_normalize_url(raw: String) -> Result<String, String> {
    tvbox_core::url_norm::normalize_url(&raw)
}

#[tauri::command]
fn core_resolve_relative_url(base_url: String, target: String) -> String {
    tvbox_core::url_norm::resolve_relative_tvbox_url(&base_url, &target)
}

#[tauri::command]
fn core_unwrap_subscription(raw_bytes: Vec<u8>) -> Result<String, String> {
    let outcome = tvbox_core::unwrap::unwrap_subscription_bytes(&raw_bytes)?;
    serde_json::to_string(&outcome).map_err(|e| e.to_string())
}

#[tauri::command]
fn core_purify_m3u8(
    raw_m3u8: String,
    base_url: String,
    extra_ads: Vec<String>,
) -> Result<String, String> {
    let purified = tvbox_core::m3u8::purify_hls_manifest(&raw_m3u8, &base_url, &extra_ads);
    serde_json::to_string(&purified).map_err(|e| e.to_string())
}

#[tauri::command]
fn core_parse_live(raw_text: String, default_ua: Option<String>) -> Result<String, String> {
    let groups = tvbox_core::live::parse_live_content(&raw_text, default_ua.as_deref());
    serde_json::to_string(&groups).map_err(|e| e.to_string())
}

#[tauri::command]
fn core_aes128_cbc_decrypt(cipher_b64: String, key: String, iv: String) -> Result<String, String> {
    tvbox_core::unwrap::aes128_cbc_decrypt_base64(&cipher_b64, &key, &iv)
}

#[tauri::command]
fn get_desktop_env_info(
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalProxyState>,
) -> DesktopEnvInfo {
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let platform_label = format_platform_label(&os, &arch);
    let version = app.package_info().version.to_string();
    let app_data_dir = app
        .path()
        .app_data_dir()
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    DesktopEnvInfo {
        version,
        os,
        arch,
        platform_label,
        proxy_port: state.port(),
        app_data_dir,
    }
}

#[tauri::command]
fn open_app_data_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {}", e))?;
    let dir_str = dir.to_string_lossy().into_owned();
    app.opener()
        .open_path(dir_str.clone(), None::<&str>)
        .map_err(|e| format!("无法打开应用数据目录: {}", e))?;
    Ok(dir_str)
}

#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
        .ok_or_else(|| "Main window not found".to_string())?;
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_window_fullscreen(app: tauri::AppHandle, fullscreen: bool) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
        .ok_or_else(|| "Main window not found".to_string())?;
    window.set_fullscreen(fullscreen).map_err(|e| e.to_string())?;
    let st = app.state::<MpvState>();
    st.sync_video_window(&app);
    Ok(window.is_fullscreen().unwrap_or(fullscreen))
}

#[tauri::command]
fn get_window_fullscreen(app: tauri::AppHandle) -> bool {
    app.get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false)
}

// --- Native libmpv + libplacebo HDR engine commands (all async to keep macOS main thread unblocked) ---

#[tauri::command]
async fn mpv_check_availability(state: tauri::State<'_, MpvState>) -> Result<MpvAvailability, String> {
    Ok(state.availability())
}

#[tauri::command]
async fn mpv_open(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
    url: String,
    hdr_passthrough: bool,
    start_sec: Option<f64>,
    speed: Option<f64>,
    aspect_mode: Option<String>,
    subtitles: Option<Vec<MpvExternalSubtitle>>,
) -> Result<(), String> {
    state.open(
        &app,
        &url,
        hdr_passthrough,
        start_sec.unwrap_or(0.0),
        speed.unwrap_or(1.0),
        aspect_mode.as_deref().unwrap_or("contain"),
        subtitles.unwrap_or_default(),
    )
}

#[tauri::command]
async fn mpv_open_playlist(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
    m3u8_content: String,
    hdr_passthrough: bool,
    start_sec: Option<f64>,
    speed: Option<f64>,
    aspect_mode: Option<String>,
    subtitles: Option<Vec<MpvExternalSubtitle>>,
) -> Result<(), String> {
    state.open_playlist(
        &app,
        &m3u8_content,
        hdr_passthrough,
        start_sec.unwrap_or(0.0),
        speed.unwrap_or(1.0),
        aspect_mode.as_deref().unwrap_or("contain"),
        subtitles.unwrap_or_default(),
    )
}

#[tauri::command]
async fn mpv_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
) -> Result<(), String> {
    state.stop_and_hide(&app)
}

#[tauri::command]
async fn mpv_set_paused(state: tauri::State<'_, MpvState>, paused: bool) -> Result<(), String> {
    state.set_paused(paused)
}

#[tauri::command]
async fn mpv_toggle_pause(state: tauri::State<'_, MpvState>) -> Result<(), String> {
    state.toggle_pause()
}

#[tauri::command]
async fn mpv_seek(state: tauri::State<'_, MpvState>, seconds: f64) -> Result<(), String> {
    state.seek(seconds)
}

#[tauri::command]
async fn mpv_set_muted(state: tauri::State<'_, MpvState>, muted: bool) -> Result<(), String> {
    state.set_muted(muted)
}

#[tauri::command]
async fn mpv_set_volume(state: tauri::State<'_, MpvState>, volume: f64) -> Result<(), String> {
    state.set_volume(volume)
}

#[tauri::command]
async fn mpv_set_speed(state: tauri::State<'_, MpvState>, speed: f64) -> Result<(), String> {
    state.set_speed(speed)
}

#[tauri::command]
async fn mpv_set_aspect_mode(state: tauri::State<'_, MpvState>, mode: String) -> Result<(), String> {
    state.set_aspect_mode(&mode)
}

#[tauri::command]
async fn mpv_set_hdr_passthrough(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
    enabled: bool,
) -> Result<(), String> {
    state.set_hdr_passthrough(&app, enabled)
}

#[tauri::command]
async fn mpv_select_audio_track(
    state: tauri::State<'_, MpvState>,
    track_id: i64,
) -> Result<(), String> {
    state.select_audio_track(track_id)
}

#[tauri::command]
async fn mpv_select_sub_track(
    state: tauri::State<'_, MpvState>,
    track_id: i64,
) -> Result<(), String> {
    state.select_sub_track(track_id)
}

#[tauri::command]
async fn mpv_add_sub_track(
    state: tauri::State<'_, MpvState>,
    url: String,
    title: Option<String>,
    lang: Option<String>,
    select: Option<bool>,
) -> Result<(), String> {
    state.add_sub_track(&url, title.as_deref(), lang.as_deref(), select.unwrap_or(true))
}

#[tauri::command]
async fn mpv_add_sub_content(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
    bytes: Vec<u8>,
    filename: String,
    title: Option<String>,
    select: Option<bool>,
) -> Result<(), String> {
    state.add_sub_content(&app, &bytes, &filename, title.as_deref(), select.unwrap_or(true))
}

#[tauri::command]
async fn mpv_get_state(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
) -> Result<MpvPlaybackState, String> {
    Ok(state.get_state(&app))
}

// --- Native Desktop Java spider.jar Sidecar commands ---

#[tauri::command]
async fn java_spider_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, JavaSpiderState>,
) -> Result<JavaSpiderStatus, String> {
    Ok(state.status(&app))
}

#[tauri::command]
async fn java_spider_invoke(
    app: tauri::AppHandle,
    state: tauri::State<'_, JavaSpiderState>,
    req: JavaSpiderInvokeRequest,
) -> Result<String, String> {
    state.invoke(&app, req).await
}

// --- Desktop App-Private Encrypted Offline Video Vault commands ---

#[tauri::command]
async fn offline_cache_list(
    state: tauri::State<'_, OfflineVaultState>,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.list()
}

#[tauri::command]
async fn offline_cache_stats(
    state: tauri::State<'_, OfflineVaultState>,
) -> Result<OfflineCacheStats, String> {
    state.stats()
}

#[tauri::command]
async fn offline_cache_enqueue(
    state: tauri::State<'_, OfflineVaultState>,
    entries: Vec<OfflineCacheEnqueueInput>,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.enqueue(entries)
}

#[tauri::command]
async fn offline_cache_mark_resolving(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.mark_resolving(&entry_id)
}

#[tauri::command]
async fn offline_cache_mark_failed(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
    error: String,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.mark_failed(&entry_id, error)
}

#[tauri::command]
async fn offline_cache_start_download(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
    resolved: OfflineResolvedStreamInput,
) -> Result<OfflineCacheEntry, String> {
    state.run_download(entry_id, resolved).await
}

#[tauri::command]
async fn offline_cache_pause(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.pause(&entry_id)
}

#[tauri::command]
async fn offline_cache_resume(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.resume(&entry_id)
}

#[tauri::command]
async fn offline_cache_pause_all(
    state: tauri::State<'_, OfflineVaultState>,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.pause_all()
}

#[tauri::command]
async fn offline_cache_resume_all(
    state: tauri::State<'_, OfflineVaultState>,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.resume_all()
}

#[tauri::command]
async fn offline_cache_delete(
    state: tauri::State<'_, OfflineVaultState>,
    entry_ids: Vec<String>,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.delete_entries(entry_ids)
}

#[tauri::command]
async fn offline_cache_delete_series(
    state: tauri::State<'_, OfflineVaultState>,
    series_key: String,
) -> Result<Vec<OfflineCacheEntry>, String> {
    state.delete_series(&series_key)
}

#[tauri::command]
async fn offline_cache_save_danmaku(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
    comments: Vec<OfflineDanmakuItem>,
) -> Result<u32, String> {
    state.vault()?.save_danmaku(&entry_id, &comments)
}

#[tauri::command]
async fn offline_cache_load_danmaku(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
) -> Result<Vec<OfflineDanmakuItem>, String> {
    state.vault()?.load_danmaku(&entry_id)
}

#[tauri::command]
async fn offline_cache_update_progress(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
    position_ms: u64,
    duration_ms: u64,
) -> Result<(), String> {
    state.update_progress(&entry_id, position_ms, duration_ms)
}

#[tauri::command]
async fn offline_cache_get_playback(
    state: tauri::State<'_, OfflineVaultState>,
    entry_id: String,
) -> Result<OfflinePlaybackInfo, String> {
    state.get_playback(&entry_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LocalProxyState::default())
        .manage(MpvState::default())
        .manage(JavaSpiderState::default())
        .manage(OfflineVaultState::default())
        .manage(FastUpdaterState::default())
        .manage(DesktopAiClientState::default())
        .setup(|app| {
            let proxy_state = app.state::<LocalProxyState>().inner().clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(port) = local_proxy::spawn_local_proxy().await {
                    proxy_state.set_port(port);
                }
            });

            if let Ok(data_dir) = app.path().app_data_dir() {
                let vault_state = app.state::<OfflineVaultState>().inner().clone();
                let _ = vault_state.init_with_dir(&data_dir);
                tauri::async_runtime::spawn(async move {
                    let _ = vault_state.spawn_loopback_server(data_dir).await;
                });
            }

            if let Some(main_win) = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().into_values().next())
            {
                let mpv_state = app.state::<MpvState>();
                mpv_state.register_main_window(&main_win);

                let app_handle_evt = app.handle().clone();
                main_win.on_window_event(move |event| match event {
                    WindowEvent::Moved(_)
                    | WindowEvent::Resized(_)
                    | WindowEvent::ScaleFactorChanged { .. }
                    | WindowEvent::Focused(_) => {
                        let st = app_handle_evt.state::<MpvState>();
                        st.sync_video_window(&app_handle_evt);
                    }
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                        let st = app_handle_evt.state::<MpvState>();
                        st.shutdown_cleanly(&app_handle_evt);
                        let jst = app_handle_evt.state::<JavaSpiderState>();
                        jst.shutdown_cleanly();
                        let vst = app_handle_evt.state::<OfflineVaultState>();
                        vst.shutdown_cleanly();
                    }
                    _ => {}
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_local_proxy_port,
            native_unwrap_subscription,
            core_normalize_url,
            core_resolve_relative_url,
            core_unwrap_subscription,
            core_purify_m3u8,
            core_parse_live,
            core_aes128_cbc_decrypt,
            get_desktop_env_info,
            open_app_data_dir,
            focus_main_window,
            set_window_fullscreen,
            get_window_fullscreen,
            mpv_check_availability,
            mpv_open,
            mpv_open_playlist,
            mpv_stop,
            mpv_set_paused,
            mpv_toggle_pause,
            mpv_seek,
            mpv_set_muted,
            mpv_set_volume,
            mpv_set_speed,
            mpv_set_aspect_mode,
            mpv_set_hdr_passthrough,
            mpv_select_audio_track,
            mpv_select_sub_track,
            mpv_add_sub_track,
            mpv_add_sub_content,
            mpv_get_state,
            java_spider_status,
            java_spider_invoke,
            offline_cache_list,
            offline_cache_stats,
            offline_cache_enqueue,
            offline_cache_mark_resolving,
            offline_cache_mark_failed,
            offline_cache_start_download,
            offline_cache_pause,
            offline_cache_resume,
            offline_cache_pause_all,
            offline_cache_resume_all,
            offline_cache_delete,
            offline_cache_delete_series,
            offline_cache_save_danmaku,
            offline_cache_load_danmaku,
            offline_cache_update_progress,
            offline_cache_get_playback,
            desktop_check_update,
            desktop_download_and_install_update,
            desktop_cancel_update,
            desktop_ai_chat_completions
        ])
        .run(tauri::generate_context!())
        .expect("error while running AUV desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_format_platform_label() {
        assert_eq!(format_platform_label("macos", "aarch64"), "macOS Apple Silicon");
        assert_eq!(format_platform_label("macos", "x86_64"), "macOS Intel");
        assert_eq!(format_platform_label("windows", "x86_64"), "Windows 64位");
        assert_eq!(format_platform_label("linux", "x86_64"), "Linux 64位");
    }

    #[test]
    fn test_local_proxy_state_roundtrip() {
        let state = LocalProxyState::default();
        assert_eq!(state.port(), 0);
        state.set_port(45123);
        assert_eq!(state.port(), 45123);
    }

    #[test]
    fn test_desktop_env_info_camel_case_json() {
        let info = DesktopEnvInfo {
            version: "1.3.0".to_string(),
            os: "macos".to_string(),
            arch: "aarch64".to_string(),
            platform_label: "macOS Apple Silicon".to_string(),
            proxy_port: 51234,
            app_data_dir: "/tmp/auv".to_string(),
        };
        let val = serde_json::to_value(&info).unwrap();
        assert_eq!(val["version"], "1.3.0");
        assert_eq!(val["os"], "macos");
        assert_eq!(val["arch"], "aarch64");
        assert_eq!(val["platformLabel"], "macOS Apple Silicon");
        assert_eq!(val["proxyPort"], 51234);
        assert_eq!(val["appDataDir"], "/tmp/auv");
    }
}
