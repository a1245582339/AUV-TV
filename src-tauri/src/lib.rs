pub mod local_proxy;
pub mod mpv_ffi;
pub mod mpv_player;

use mpv_player::{MpvAvailability, MpvPlaybackState, MpvState};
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
    let outcome = tvbox_core::unwrap::unwrap_subscription_bytes(&raw_bytes)?;
    serde_json::to_string(&outcome).map_err(|e| e.to_string())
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
) -> Result<(), String> {
    state.open(
        &app,
        &url,
        hdr_passthrough,
        start_sec.unwrap_or(0.0),
        speed.unwrap_or(1.0),
        aspect_mode.as_deref().unwrap_or("contain"),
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
) -> Result<(), String> {
    state.open_playlist(
        &app,
        &m3u8_content,
        hdr_passthrough,
        start_sec.unwrap_or(0.0),
        speed.unwrap_or(1.0),
        aspect_mode.as_deref().unwrap_or("contain"),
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
    state: tauri::State<'_, MpvState>,
    enabled: bool,
) -> Result<(), String> {
    state.set_hdr_passthrough(enabled)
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
async fn mpv_get_state(
    app: tauri::AppHandle,
    state: tauri::State<'_, MpvState>,
) -> Result<MpvPlaybackState, String> {
    Ok(state.get_state(&app))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LocalProxyState::default())
        .manage(MpvState::default())
        .setup(|app| {
            let proxy_state = app.state::<LocalProxyState>().inner().clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(port) = local_proxy::spawn_local_proxy().await {
                    proxy_state.set_port(port);
                }
            });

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
                    | WindowEvent::Focused(true) => {
                        let st = app_handle_evt.state::<MpvState>();
                        st.sync_video_window(&app_handle_evt);
                    }
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                        let st = app_handle_evt.state::<MpvState>();
                        st.shutdown_cleanly(&app_handle_evt);
                    }
                    _ => {}
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_local_proxy_port,
            native_unwrap_subscription,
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
            mpv_get_state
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
