#![allow(dead_code)]

use libloading::{Library, Symbol};
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_double, c_int, c_ulong, c_void};
use std::path::{Path, PathBuf};
use std::ptr;

#[repr(C)]
pub struct MpvHandle {
    _private: [u8; 0],
}

#[repr(C)]
pub struct MpvEvent {
    pub event_id: c_int,
    pub error: c_int,
    pub reply_userdata: u64,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct MpvEventLogMessage {
    pub prefix: *const c_char,
    pub level: *const c_char,
    pub text: *const c_char,
    pub log_level: c_int,
}

#[repr(C)]
pub struct MpvEventEndFile {
    pub reason: c_int,
    pub error: c_int,
    pub playlist_entry_id: i64,
    pub file_error: c_int,
    pub playlist_insert_id: i64,
    pub playlist_insert_num_entries: c_int,
}

pub const MPV_FORMAT_STRING: c_int = 1;
pub const MPV_FORMAT_FLAG: c_int = 3;
pub const MPV_FORMAT_INT64: c_int = 4;
pub const MPV_FORMAT_DOUBLE: c_int = 5;

pub const MPV_EVENT_NONE: c_int = 0;
pub const MPV_EVENT_SHUTDOWN: c_int = 1;
pub const MPV_EVENT_LOG_MESSAGE: c_int = 2;
pub const MPV_EVENT_START_FILE: c_int = 6;
pub const MPV_EVENT_END_FILE: c_int = 7;
pub const MPV_EVENT_FILE_LOADED: c_int = 8;

pub const MPV_END_FILE_REASON_EOF: c_int = 0;
pub const MPV_END_FILE_REASON_STOP: c_int = 2;
pub const MPV_END_FILE_REASON_QUIT: c_int = 3;
pub const MPV_END_FILE_REASON_ERROR: c_int = 4;

type FnClientApiVersion = unsafe extern "C" fn() -> c_ulong;
type FnCreate = unsafe extern "C" fn() -> *mut MpvHandle;
type FnInitialize = unsafe extern "C" fn(*mut MpvHandle) -> c_int;
type FnSetOptionString = unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type FnSetOption = unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnSetPropertyString =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type FnGetPropertyString = unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut c_char;
type FnGetProperty =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnCommand = unsafe extern "C" fn(*mut MpvHandle, *const *const c_char) -> c_int;
type FnFree = unsafe extern "C" fn(*mut c_void);
type FnTerminateDestroy = unsafe extern "C" fn(*mut MpvHandle);
type FnRequestLogMessages = unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> c_int;
type FnWaitEvent = unsafe extern "C" fn(*mut MpvHandle, c_double) -> *mut MpvEvent;
type FnErrorString = unsafe extern "C" fn(c_int) -> *const c_char;

pub enum MpvPolledEvent {
    None,
    Shutdown,
    Log {
        prefix: String,
        level: String,
        text: String,
    },
    FileLoaded,
    EndFile {
        reason: c_int,
        error: c_int,
    },
    Other(c_int),
}

pub struct MpvLib {
    _lib: Library,
    pub loaded_path: String,
    client_api_version: Option<FnClientApiVersion>,
    create: FnCreate,
    initialize: FnInitialize,
    set_option_string: FnSetOptionString,
    set_option: FnSetOption,
    set_property_string: FnSetPropertyString,
    get_property_string: FnGetPropertyString,
    get_property: FnGetProperty,
    command: FnCommand,
    free: FnFree,
    terminate_destroy: FnTerminateDestroy,
    request_log_messages: FnRequestLogMessages,
    wait_event: FnWaitEvent,
    error_string: FnErrorString,
}

unsafe impl Send for MpvLib {}
unsafe impl Sync for MpvLib {}

/// Resolve candidate filesystem paths for bundled or system `libmpv` libraries.
pub fn resolve_libmpv_candidates(exe_dir: Option<&Path>) -> Vec<String> {
    let mut out = Vec::new();

    if let Ok(env_path) = std::env::var("AUV_LIBMPV_PATH") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(dir) = exe_dir {
            // Standard macOS .app layout: Contents/MacOS/<exe> -> Contents/Frameworks/libmpv.2.dylib
            out.push(
                dir.join("../Frameworks/libmpv.2.dylib")
                    .to_string_lossy()
                    .into_owned(),
            );
            out.push(
                dir.join("../Frameworks/libmpv.dylib")
                    .to_string_lossy()
                    .into_owned(),
            );
            out.push(
                dir.join("../Resources/libmpv/libmpv.2.dylib")
                    .to_string_lossy()
                    .into_owned(),
            );
            out.push(
                dir.join("libmpv.2.dylib")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        out.push("/opt/homebrew/lib/libmpv.2.dylib".to_string());
        out.push("/opt/homebrew/lib/libmpv.dylib".to_string());
        out.push("/usr/local/lib/libmpv.2.dylib".to_string());
        out.push("/usr/local/lib/libmpv.dylib".to_string());
        out.push("libmpv.2.dylib".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(dir) = exe_dir {
            out.push(dir.join("libmpv-2.dll").to_string_lossy().into_owned());
            out.push(dir.join("mpv-2.dll").to_string_lossy().into_owned());
            out.push(
                dir.join("resources/libmpv-2.dll")
                    .to_string_lossy()
                    .into_owned(),
            );
            out.push(
                dir.join("vendor/windows/libmpv-2.dll")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        out.push("libmpv-2.dll".to_string());
        out.push("mpv-2.dll".to_string());
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        if let Some(dir) = exe_dir {
            out.push(dir.join("libmpv.so.2").to_string_lossy().into_owned());
            out.push(
                dir.join("../lib/libmpv.so.2")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        out.push("libmpv.so.2".to_string());
        out.push("libmpv.so".to_string());
    }

    out
}

/// On macOS, ensure Vulkan loader locates our bundled (or Homebrew) MoltenVK ICD manifest.
pub fn configure_macos_vulkan_icd(exe_dir: Option<&Path>) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(dir) = exe_dir {
            candidates.push(dir.join("../Resources/vulkan/icd.d/MoltenVK_icd.json"));
            candidates.push(dir.join("../Resources/MoltenVK_icd.json"));
            candidates.push(dir.join("../Frameworks/MoltenVK_icd.json"));
        }
        candidates.push(PathBuf::from(
            "/opt/homebrew/etc/vulkan/icd.d/MoltenVK_icd.json",
        ));
        candidates.push(PathBuf::from(
            "/opt/homebrew/opt/molten-vk/etc/vulkan/icd.d/MoltenVK_icd.json",
        ));
        candidates.push(PathBuf::from(
            "/usr/local/etc/vulkan/icd.d/MoltenVK_icd.json",
        ));
        candidates.push(PathBuf::from(
            "/usr/local/opt/molten-vk/etc/vulkan/icd.d/MoltenVK_icd.json",
        ));

        for candidate in candidates {
            if candidate.is_file() {
                let resolved = candidate.canonicalize().unwrap_or(candidate);
                let val = resolved.to_string_lossy().into_owned();
                if std::env::var("VK_ICD_FILENAMES").is_err() {
                    unsafe {
                        std::env::set_var("VK_ICD_FILENAMES", &val);
                    }
                }
                if std::env::var("VK_DRIVER_FILES").is_err() {
                    unsafe {
                        std::env::set_var("VK_DRIVER_FILES", &val);
                    }
                }
                return Some(resolved);
            }
        }
        None
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = exe_dir;
        None
    }
}

impl MpvLib {
    pub fn load() -> Result<Self, String> {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()));

        configure_macos_vulkan_icd(exe_dir.as_deref());

        let candidates = resolve_libmpv_candidates(exe_dir.as_deref());
        let mut errors = Vec::new();

        for path in candidates {
            // Skip explicit filesystem paths that obviously don't exist
            let looks_like_path = path.contains('/') || path.contains('\\');
            if looks_like_path && !Path::new(&path).exists() {
                continue;
            }

            match unsafe { Library::new(&path) } {
                Ok(lib) => unsafe {
                    let client_api_version: Option<FnClientApiVersion> = lib
                        .get::<FnClientApiVersion>(b"mpv_client_api_version\0")
                        .ok()
                        .map(|s| *s);
                    let create: Symbol<FnCreate> =
                        lib.get(b"mpv_create\0").map_err(|e| e.to_string())?;
                    let initialize: Symbol<FnInitialize> =
                        lib.get(b"mpv_initialize\0").map_err(|e| e.to_string())?;
                    let set_option_string: Symbol<FnSetOptionString> = lib
                        .get(b"mpv_set_option_string\0")
                        .map_err(|e| e.to_string())?;
                    let set_option: Symbol<FnSetOption> =
                        lib.get(b"mpv_set_option\0").map_err(|e| e.to_string())?;
                    let set_property_string: Symbol<FnSetPropertyString> = lib
                        .get(b"mpv_set_property_string\0")
                        .map_err(|e| e.to_string())?;
                    let get_property_string: Symbol<FnGetPropertyString> = lib
                        .get(b"mpv_get_property_string\0")
                        .map_err(|e| e.to_string())?;
                    let get_property: Symbol<FnGetProperty> =
                        lib.get(b"mpv_get_property\0").map_err(|e| e.to_string())?;
                    let command: Symbol<FnCommand> =
                        lib.get(b"mpv_command\0").map_err(|e| e.to_string())?;
                    let free: Symbol<FnFree> =
                        lib.get(b"mpv_free\0").map_err(|e| e.to_string())?;
                    let terminate_destroy: Symbol<FnTerminateDestroy> = lib
                        .get(b"mpv_terminate_destroy\0")
                        .map_err(|e| e.to_string())?;
                    let request_log_messages: Symbol<FnRequestLogMessages> = lib
                        .get(b"mpv_request_log_messages\0")
                        .map_err(|e| e.to_string())?;
                    let wait_event: Symbol<FnWaitEvent> =
                        lib.get(b"mpv_wait_event\0").map_err(|e| e.to_string())?;
                    let error_string: Symbol<FnErrorString> =
                        lib.get(b"mpv_error_string\0").map_err(|e| e.to_string())?;

                    let resolved_path = Path::new(&path)
                        .canonicalize()
                        .map(|p| p.to_string_lossy().into_owned())
                        .unwrap_or(path);

                    return Ok(Self {
                        loaded_path: resolved_path,
                        client_api_version,
                        create: *create,
                        initialize: *initialize,
                        set_option_string: *set_option_string,
                        set_option: *set_option,
                        set_property_string: *set_property_string,
                        get_property_string: *get_property_string,
                        get_property: *get_property,
                        command: *command,
                        free: *free,
                        terminate_destroy: *terminate_destroy,
                        request_log_messages: *request_log_messages,
                        wait_event: *wait_event,
                        error_string: *error_string,
                        _lib: lib,
                    });
                },
                Err(e) => {
                    errors.push(format!("{} ({})", path, e));
                }
            }
        }

        Err(format!(
            "未能加载 libmpv 动态库: {}",
            if errors.is_empty() {
                "未找到任何可用路径".to_string()
            } else {
                errors.join("; ")
            }
        ))
    }

    pub fn api_version_string(&self) -> String {
        if let Some(f) = self.client_api_version {
            let v = unsafe { f() };
            let major = (v >> 16) & 0xffff;
            let minor = v & 0xffff;
            return format!("{}.{}", major, minor);
        }
        "2.x".to_string()
    }

    pub fn err_str(&self, code: c_int) -> String {
        unsafe {
            let p = (self.error_string)(code);
            if p.is_null() {
                format!("mpv error {}", code)
            } else {
                CStr::from_ptr(p).to_string_lossy().into_owned()
            }
        }
    }

    fn check(&self, ctx_name: &str, code: c_int) -> Result<(), String> {
        if code < 0 {
            Err(format!("{}: {} ({})", ctx_name, self.err_str(code), code))
        } else {
            Ok(())
        }
    }

    pub fn create(&self) -> Result<*mut MpvHandle, String> {
        let h = unsafe { (self.create)() };
        if h.is_null() {
            Err("mpv_create returned NULL".to_string())
        } else {
            Ok(h)
        }
    }

    pub fn initialize(&self, handle: *mut MpvHandle) -> Result<(), String> {
        let rc = unsafe { (self.initialize)(handle) };
        self.check("mpv_initialize", rc)
    }

    pub fn set_option_string(
        &self,
        handle: *mut MpvHandle,
        name: &str,
        val: &str,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_val = CString::new(val).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.set_option_string)(handle, c_name.as_ptr(), c_val.as_ptr()) };
        self.check(&format!("set_option_string({})", name), rc)
    }

    pub fn set_option_i64(
        &self,
        handle: *mut MpvHandle,
        name: &str,
        mut val: i64,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let rc = unsafe {
            (self.set_option)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_INT64,
                (&mut val as *mut i64).cast::<c_void>(),
            )
        };
        self.check(&format!("set_option_i64({})", name), rc)
    }

    pub fn set_property_string(
        &self,
        handle: *mut MpvHandle,
        name: &str,
        val: &str,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_val = CString::new(val).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.set_property_string)(handle, c_name.as_ptr(), c_val.as_ptr()) };
        self.check(&format!("set_property_string({})", name), rc)
    }

    pub fn get_property_string(&self, handle: *mut MpvHandle, name: &str) -> Option<String> {
        let c_name = CString::new(name).ok()?;
        unsafe {
            let ptr = (self.get_property_string)(handle, c_name.as_ptr());
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            (self.free)(ptr.cast::<c_void>());
            Some(s)
        }
    }

    pub fn get_property_f64(&self, handle: *mut MpvHandle, name: &str) -> Option<f64> {
        let c_name = CString::new(name).ok()?;
        let mut out: f64 = 0.0;
        let rc = unsafe {
            (self.get_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut out as *mut f64).cast::<c_void>(),
            )
        };
        if rc == 0 {
            Some(out)
        } else {
            None
        }
    }

    pub fn get_property_bool(&self, handle: *mut MpvHandle, name: &str) -> Option<bool> {
        let c_name = CString::new(name).ok()?;
        let mut out: c_int = 0;
        let rc = unsafe {
            (self.get_property)(
                handle,
                c_name.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut out as *mut c_int).cast::<c_void>(),
            )
        };
        if rc == 0 {
            Some(out != 0)
        } else {
            None
        }
    }

    pub fn command(&self, handle: *mut MpvHandle, args: &[&str]) -> Result<(), String> {
        let cstrings: Vec<CString> = args
            .iter()
            .map(|s| CString::new(*s).map_err(|e| e.to_string()))
            .collect::<Result<_, _>>()?;
        let mut ptrs: Vec<*const c_char> = cstrings.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(ptr::null());
        let rc = unsafe { (self.command)(handle, ptrs.as_ptr()) };
        self.check(&format!("command({:?})", args), rc)
    }

    pub fn request_log_messages(&self, handle: *mut MpvHandle, level: &str) -> Result<(), String> {
        let c_lvl = CString::new(level).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.request_log_messages)(handle, c_lvl.as_ptr()) };
        self.check("request_log_messages", rc)
    }

    pub fn wait_event(&self, handle: *mut MpvHandle, timeout: f64) -> MpvPolledEvent {
        unsafe {
            let ev = (self.wait_event)(handle, timeout);
            if ev.is_null() {
                return MpvPolledEvent::None;
            }
            let id = (*ev).event_id;
            match id {
                MPV_EVENT_NONE => MpvPolledEvent::None,
                MPV_EVENT_SHUTDOWN => MpvPolledEvent::Shutdown,
                MPV_EVENT_FILE_LOADED => MpvPolledEvent::FileLoaded,
                MPV_EVENT_END_FILE => {
                    if !(*ev).data.is_null() {
                        let ef = &*((*ev).data.cast::<MpvEventEndFile>());
                        MpvPolledEvent::EndFile {
                            reason: ef.reason,
                            error: ef.error,
                        }
                    } else {
                        MpvPolledEvent::EndFile {
                            reason: MPV_END_FILE_REASON_STOP,
                            error: 0,
                        }
                    }
                }
                MPV_EVENT_LOG_MESSAGE => {
                    if !(*ev).data.is_null() {
                        let msg = &*((*ev).data.cast::<MpvEventLogMessage>());
                        let prefix = if msg.prefix.is_null() {
                            String::new()
                        } else {
                            CStr::from_ptr(msg.prefix).to_string_lossy().into_owned()
                        };
                        let level = if msg.level.is_null() {
                            String::new()
                        } else {
                            CStr::from_ptr(msg.level).to_string_lossy().into_owned()
                        };
                        let text = if msg.text.is_null() {
                            String::new()
                        } else {
                            CStr::from_ptr(msg.text)
                                .to_string_lossy()
                                .trim_end()
                                .to_string()
                        };
                        MpvPolledEvent::Log {
                            prefix,
                            level,
                            text,
                        }
                    } else {
                        MpvPolledEvent::None
                    }
                }
                other => MpvPolledEvent::Other(other),
            }
        }
    }

    pub fn terminate_destroy(&self, handle: *mut MpvHandle) {
        unsafe {
            (self.terminate_destroy)(handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_libmpv_candidates_includes_exe_relative() {
        let dir = Path::new("/Applications/地道影视.app/Contents/MacOS");
        let list = resolve_libmpv_candidates(Some(dir));
        assert!(!list.is_empty());
        #[cfg(target_os = "macos")]
        assert!(list.iter().any(|p| p.contains("../Frameworks/libmpv.2.dylib")));
        #[cfg(target_os = "windows")]
        assert!(list.iter().any(|p| p.ends_with("libmpv-2.dll")));
    }
}
