use crate::mpv_ffi::{
    MpvHandle, MpvLib, MpvPolledEvent, MPV_END_FILE_REASON_EOF, MPV_END_FILE_REASON_ERROR,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
use objc2::runtime::{AnyObject, Bool, Sel};
#[cfg(target_os = "macos")]
use objc2::{msg_send, sel, ClassType, MainThreadMarker};
#[cfg(target_os = "macos")]
use objc2_app_kit::{
    NSApplication, NSColor, NSScreen, NSView, NSWindow, NSWindowOrderingMode, NSWindowStyleMask,
};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
#[cfg(target_os = "macos")]
use objc2_quartz_core::CAMetalLayer;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvAvailability {
    pub available: bool,
    pub backend: String,
    pub library_path: String,
    pub api_version: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MpvExternalSubtitle {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub lang: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MpvMediaTrack {
    pub id: i64,
    pub track_type: String,
    pub title: String,
    pub lang: String,
    pub codec: String,
    pub selected: bool,
    pub external: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvPlaybackState {
    pub active: bool,
    pub paused: bool,
    pub buffering: bool,
    pub eof_reached: bool,
    pub time_pos: f64,
    pub duration: f64,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub width: i64,
    pub height: i64,
    pub video_codec: String,
    pub current_vo: String,
    pub hwdec_current: String,
    pub in_primaries: String,
    pub in_gamma: String,
    pub in_sig_peak: f64,
    pub is_hdr_source: bool,
    pub is_dolby_vision: bool,
    pub hdr_passthrough: bool,
    pub hdr_active: bool,
    pub edr_headroom: f64,
    pub metal_layer_info: String,
    pub video_surface_aligned: bool,
    pub audio_tracks: Vec<MpvMediaTrack>,
    pub sub_tracks: Vec<MpvMediaTrack>,
    pub last_error: Option<String>,
}

pub struct MpvState {
    lib: Mutex<Option<Arc<MpvLib>>>,
    #[allow(dead_code)]
    load_error: Mutex<Option<String>>,
    handle: Mutex<Option<usize>>,
    main_window_ptr: Mutex<usize>,
    attached_video_win_ptr: Mutex<usize>,
    edr_beacon_layer_ptr: Mutex<usize>,
    edr_beacon_enabled: AtomicBool,
    edr_nudge_done: AtomicBool,
    active: AtomicBool,
    surface_aligned: AtomicBool,
    shutting_down: AtomicBool,
    hdr_passthrough: AtomicBool,
    file_loaded: AtomicBool,
    eof_reached: AtomicBool,
    last_error: Mutex<Option<String>>,
    pending_external_subs: Mutex<Vec<MpvExternalSubtitle>>,
    event_loop_started: AtomicBool,
}

impl Default for MpvState {
    fn default() -> Self {
        Self {
            lib: Mutex::new(None),
            load_error: Mutex::new(None),
            handle: Mutex::new(None),
            main_window_ptr: Mutex::new(0),
            attached_video_win_ptr: Mutex::new(0),
            edr_beacon_layer_ptr: Mutex::new(0),
            edr_beacon_enabled: AtomicBool::new(false),
            edr_nudge_done: AtomicBool::new(false),
            active: AtomicBool::new(false),
            surface_aligned: AtomicBool::new(false),
            shutting_down: AtomicBool::new(false),
            hdr_passthrough: AtomicBool::new(true),
            file_loaded: AtomicBool::new(false),
            eof_reached: AtomicBool::new(false),
            last_error: Mutex::new(None),
            pending_external_subs: Mutex::new(Vec::new()),
            event_loop_started: AtomicBool::new(false),
        }
    }
}

/// Map player ratio mode (`contain` | `cover` | `fill`) into mpv video framing properties.
pub fn aspect_mode_to_mpv_props(mode: &str) -> (&'static str, &'static str) {
    match mode {
        "cover" => ("1.0", "yes"),   // panscan=1.0, keepaspect=yes
        "fill" => ("0.0", "no"),     // panscan=0.0, keepaspect=no (stretch to viewport)
        _ => ("0.0", "yes"),         // contain: panscan=0.0, keepaspect=yes
    }
}

/// Parse mpv's JSON `track-list` property into clean audio & subtitle track lists.
pub fn parse_track_list_json(raw: &str) -> (Vec<MpvMediaTrack>, Vec<MpvMediaTrack>) {
    let mut audio = Vec::new();
    let mut subs = Vec::new();
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return (audio, subs);
    };
    let Some(arr) = val.as_array() else {
        return (audio, subs);
    };
    for item in arr {
        let track_type = item
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if track_type != "audio" && track_type != "sub" {
            continue;
        }
        let id = item.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        if id <= 0 {
            continue;
        }
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let lang = item
            .get("lang")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let codec = item
            .get("codec")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let selected = item
            .get("selected")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let external = item
            .get("external")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let entry = MpvMediaTrack {
            id,
            track_type: track_type.clone(),
            title,
            lang,
            codec,
            selected,
            external,
        };
        if track_type == "audio" {
            audio.push(entry);
        } else {
            subs.push(entry);
        }
    }
    (audio, subs)
}

fn current_backend_label() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "libmpv + libplacebo (Vulkan/MoltenVK → Metal EDR)"
    }
    #[cfg(target_os = "windows")]
    {
        "libmpv + libplacebo (D3D11 HDR)"
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        "WebView (Linux)"
    }
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceGetName(space: *mut std::ffi::c_void) -> *const std::ffi::c_void;
    fn CGColorSpaceCreateWithName(name: *const std::ffi::c_void) -> *mut std::ffi::c_void;
    fn CGColorSpaceRelease(space: *mut std::ffi::c_void);
    static kCGColorSpaceExtendedLinearSRGB: *const std::ffi::c_void;
}

/// Flush pending CoreAnimation layer property changes on the macOS main thread so WindowServer
/// picks up MoltenVK / EDR state changes immediately without requiring a manual window resize.
#[cfg(target_os = "macos")]
unsafe fn flush_ca_transaction() {
    let cls = objc2::class!(CATransaction);
    let _: () = msg_send![cls, flush];
}

/// Manage a 1x1 transparent EDR beacon CAMetalLayer inside `main_win.contentView.layer` while
/// HDR passthrough is active. Because `mpv_win` is a borderless non-key child window beneath
/// `main_win`, macOS WindowServer will keep display EDR headroom clamped at 1.0 (SDR) unless
/// the key parent window (`main_win`) also advertises an EDR-capable layer.
///
/// The beacon is strictly enabled ONLY while playing HDR with `hdr_passthrough == true`,
/// immediately torn down when stopping or playing SDR, and always re-applies
/// `style_solid_dark_titlebar` so the macOS titlebar stays solid dark.
#[cfg(target_os = "macos")]
unsafe fn set_main_win_edr_beacon(
    main_win: &NSWindow,
    beacon_slot: &Mutex<usize>,
    enable: bool,
) {
    let mut slot = beacon_slot.lock().unwrap();
    let tx_cls = objc2::class!(CATransaction);
    let _: () = msg_send![tx_cls, begin];
    let _: () = msg_send![tx_cls, setDisableActions: Bool::YES];

    if enable {
        let cs_cls = objc2::class!(NSColorSpace);
        let ext_srgb: *mut AnyObject = msg_send![cs_cls, extendedSRGBColorSpace];
        if !ext_srgb.is_null() {
            let _: () = msg_send![main_win, setColorSpace: ext_srgb];
        }
        if *slot == 0 {
            if let Some(cv) = main_win.contentView() {
                let _: () = msg_send![&*cv, setWantsLayer: Bool::YES];
                let parent_layer: *mut AnyObject = msg_send![&*cv, layer];
                if !parent_layer.is_null() {
                    let ml: *mut AnyObject = msg_send![CAMetalLayer::class(), new];
                    if !ml.is_null() {
                        let tiny = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
                        let _: () = msg_send![ml, setFrame: tiny];
                        let _: () = msg_send![ml, setOpaque: Bool::NO];
                        let nil_cg: *mut std::ffi::c_void = std::ptr::null_mut();
                        let _: () = msg_send![ml, setBackgroundColor: nil_cg];
                        // MTLPixelFormatRGBA16Float = 115
                        let _: () = msg_send![ml, setPixelFormat: 115usize];
                        let cg_cs = CGColorSpaceCreateWithName(kCGColorSpaceExtendedLinearSRGB);
                        if !cg_cs.is_null() {
                            let _: () = msg_send![ml, setColorspace: cg_cs];
                            CGColorSpaceRelease(cg_cs);
                        }
                        let _: () = msg_send![ml, setWantsExtendedDynamicRangeContent: Bool::YES];
                        let _: () = msg_send![parent_layer, insertSublayer: ml, atIndex: 0u32];
                        *slot = ml as usize;
                    }
                }
            }
        } else {
            let ml = *slot as *mut AnyObject;
            let _: () = msg_send![ml, setWantsExtendedDynamicRangeContent: Bool::YES];
        }
    } else {
        if *slot != 0 {
            let ml = *slot as *mut AnyObject;
            let _: () = msg_send![ml, setWantsExtendedDynamicRangeContent: Bool::NO];
            let _: () = msg_send![ml, removeFromSuperlayer];
            let _: () = msg_send![ml, release];
            *slot = 0;
        }
        let nil_obj: *mut AnyObject = std::ptr::null_mut();
        let _: () = msg_send![main_win, setColorSpace: nil_obj];
    }

    style_solid_dark_titlebar(main_win);
    let _: () = msg_send![tx_cls, commit];
    let _: () = msg_send![tx_cls, flush];
}

/// Bypass `swift.Window`'s `constrainFrameRect:toScreen:` override in libmpv's CocoaCB.
/// Without this, macOS clamps `setFrame:display:` to whichever monitor `mpv` originally
/// spawned on (e.g. a secondary vertical monitor), leaving the transparent main window
/// on another display showing desktop wallpaper behind the OSD controls.
#[cfg(target_os = "macos")]
unsafe extern "C-unwind" fn unconstrained_mpv_frame_rect(
    _this: *mut AnyObject,
    _cmd: Sel,
    frame: NSRect,
    _screen: *mut AnyObject,
) -> NSRect {
    frame
}

#[cfg(target_os = "macos")]
unsafe fn install_unconstrained_frame_patch(mpv_win: &NSWindow) {
    static PATCH_ONCE: std::sync::Once = std::sync::Once::new();
    PATCH_ONCE.call_once(|| {
        let obj_ptr = (mpv_win as *const NSWindow).cast::<AnyObject>();
        let cls = objc2::ffi::object_getClass(obj_ptr) as *mut objc2::runtime::AnyClass;
        if cls.is_null() {
            return;
        }
        let sel = sel!(constrainFrameRect:toScreen:);
        let types = c"{CGRect={CGPoint=dd}{CGSize=dd}}@:{CGRect={CGPoint=dd}{CGSize=dd}}@";
        let imp: objc2::runtime::Imp = std::mem::transmute::<
            unsafe extern "C-unwind" fn(*mut AnyObject, Sel, NSRect, *mut AnyObject) -> NSRect,
            objc2::runtime::Imp,
        >(unconstrained_mpv_frame_rect);
        let _ = objc2::ffi::class_replaceMethod(cls, sel, imp, types.as_ptr());
    });
}

#[cfg(target_os = "macos")]
unsafe fn is_mpv_cocoa_window(w: &NSWindow) -> bool {
    let cls_name: *mut NSString = msg_send![w, className];
    let cls = if cls_name.is_null() {
        String::new()
    } else {
        (*cls_name).to_string()
    };
    if cls == "swift.Window" || cls.contains("MpvVideoWindow") {
        return true;
    }
    let title = w.title().to_string();
    if title.ends_with(" - mpv") || title == "mpv" {
        return true;
    }
    if let Some(cv) = w.contentView() {
        if find_metal_layer_in_view((&*cv as *const NSView) as *mut AnyObject, 0).is_some() {
            return true;
        }
    }
    false
}

#[cfg(target_os = "macos")]
unsafe fn style_solid_dark_titlebar(main_win: &NSWindow) {
    let _: () = msg_send![main_win, setTitlebarAppearsTransparent: Bool::NO];
    let dark_name = NSString::from_str("NSAppearanceNameDarkAqua");
    let appearance: *mut AnyObject =
        msg_send![objc2::class!(NSAppearance), appearanceNamed: &*dark_name];
    if !appearance.is_null() {
        let current_app: *mut AnyObject = msg_send![main_win, appearance];
        if current_app != appearance {
            let _: () = msg_send![main_win, setAppearance: appearance];
        }
    }

    // Explicitly paint NSTitlebarContainerView & NSTitlebarView with an opaque dark layer so the
    // 28px macOS titlebar stays solid even while main_win is non-opaque during libmpv HDR playback.
    let close_btn: *mut AnyObject = msg_send![main_win, standardWindowButton: 0usize];
    if close_btn.is_null() {
        return;
    }
    let titlebar_view: *mut AnyObject = msg_send![close_btn, superview];
    if titlebar_view.is_null() {
        return;
    }
    let titlebar_container: *mut AnyObject = msg_send![titlebar_view, superview];

    let bar_color = NSColor::colorWithSRGBRed_green_blue_alpha(0.086, 0.090, 0.106, 1.0);
    let cg_color: *mut std::ffi::c_void = msg_send![&*bar_color, CGColor];
    for view in [titlebar_container, titlebar_view] {
        if view.is_null() {
            continue;
        }
        let _: () = msg_send![view, setWantsLayer: Bool::YES];
        let layer: *mut AnyObject = msg_send![view, layer];
        if !layer.is_null() {
            let _: () = msg_send![layer, setBackgroundColor: cg_color];
            let _: () = msg_send![layer, setOpaque: Bool::YES];
        }
    }
}

#[cfg(target_os = "macos")]
unsafe fn apply_main_window_background(main_win: &NSWindow, transparent: bool) {
    style_solid_dark_titlebar(main_win);
    let currently_opaque: Bool = msg_send![main_win, isOpaque];
    let want_opaque = !transparent;
    if want_opaque {
        if !currently_opaque.as_bool() {
            let _: () = msg_send![main_win, setOpaque: Bool::YES];
            // Match obsidian app shell (#090a0d) so idle windows stay 100% solid opaque
            let dark = NSColor::colorWithSRGBRed_green_blue_alpha(0.035, 0.039, 0.051, 1.0);
            main_win.setBackgroundColor(Some(&dark));
            let _: () = msg_send![main_win, invalidateShadow];
            if let Some(cv) = main_win.contentView() {
                let _: () = msg_send![&*cv, setNeedsDisplay: Bool::YES];
            }
        }
    } else if currently_opaque.as_bool() {
        let _: () = msg_send![main_win, setOpaque: Bool::NO];
        let clear = NSColor::clearColor();
        main_win.setBackgroundColor(Some(&clear));
        let _: () = msg_send![main_win, invalidateShadow];
        if let Some(cv) = main_win.contentView() {
            let _: () = msg_send![&*cv, setNeedsDisplay: Bool::YES];
        }
    }
}

#[cfg(target_os = "macos")]
fn rects_close(a: NSRect, b: NSRect, tolerance: f64) -> bool {
    (a.origin.x - b.origin.x).abs() <= tolerance
        && (a.origin.y - b.origin.y).abs() <= tolerance
        && (a.size.width - b.size.width).abs() <= tolerance
        && (a.size.height - b.size.height).abs() <= tolerance
}

#[cfg(target_os = "macos")]
fn macos_pixel_format_name(fmt: usize) -> &'static str {
    match fmt {
        80 => "BGRA8Unorm",
        81 => "BGRA8Unorm_sRGB",
        90 => "RGB10A2Unorm",
        94 => "BGR10A2Unorm",
        115 => "RGBA16Float",
        554 => "BGR10_XR",
        555 => "BGR10_XR_sRGB",
        _ => "Other",
    }
}

#[cfg(target_os = "macos")]
unsafe fn find_metal_layer_recursive(layer: *mut AnyObject, depth: usize) -> Option<String> {
    if layer.is_null() || depth > 6 {
        return None;
    }
    let is_metal: Bool = msg_send![layer, isKindOfClass: CAMetalLayer::class()];
    if is_metal.as_bool() {
        let wants_edr: Bool = msg_send![layer, wantsExtendedDynamicRangeContent];
        let fmt: usize = msg_send![layer, pixelFormat];
        let cs: *mut std::ffi::c_void = msg_send![layer, colorspace];
        let cs_desc = if cs.is_null() {
            "nil".to_string()
        } else {
            let name_ptr = CGColorSpaceGetName(cs);
            if name_ptr.is_null() {
                "custom".to_string()
            } else {
                let ns_str: *const NSString = name_ptr.cast();
                (*ns_str).to_string()
            }
        };
        let edr_meta: *mut AnyObject = msg_send![layer, EDRMetadata];
        return Some(format!(
            "EDR={} | {} | {} | meta={}",
            if wants_edr.as_bool() { "ON" } else { "OFF" },
            macos_pixel_format_name(fmt),
            cs_desc.replace("kCGColorSpace", ""),
            if edr_meta.is_null() { "none" } else { "set" }
        ));
    }
    let sublayers: *mut AnyObject = msg_send![layer, sublayers];
    if !sublayers.is_null() {
        let count: usize = msg_send![sublayers, count];
        for i in 0..count {
            let sub: *mut AnyObject = msg_send![sublayers, objectAtIndex: i];
            if let Some(found) = find_metal_layer_recursive(sub, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
unsafe fn find_metal_layer_ptr_recursive(
    layer: *mut AnyObject,
    depth: usize,
) -> Option<*mut AnyObject> {
    if layer.is_null() || depth > 6 {
        return None;
    }
    let is_metal: Bool = msg_send![layer, isKindOfClass: CAMetalLayer::class()];
    if is_metal.as_bool() {
        return Some(layer);
    }
    let sublayers: *mut AnyObject = msg_send![layer, sublayers];
    if !sublayers.is_null() {
        let count: usize = msg_send![sublayers, count];
        for i in 0..count {
            let sub: *mut AnyObject = msg_send![sublayers, objectAtIndex: i];
            if let Some(found) = find_metal_layer_ptr_recursive(sub, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
unsafe fn find_metal_layer_ptr_in_view(
    view: *mut AnyObject,
    depth: usize,
) -> Option<*mut AnyObject> {
    if view.is_null() || depth > 6 {
        return None;
    }
    let layer: *mut AnyObject = msg_send![view, layer];
    if let Some(found) = find_metal_layer_ptr_recursive(layer, 0) {
        return Some(found);
    }
    let subviews: *mut AnyObject = msg_send![view, subviews];
    if !subviews.is_null() {
        let count: usize = msg_send![subviews, count];
        for i in 0..count {
            let sub: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
            if let Some(found) = find_metal_layer_ptr_in_view(sub, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
unsafe fn find_metal_layer_in_view(view: *mut AnyObject, depth: usize) -> Option<String> {
    let layer = find_metal_layer_ptr_in_view(view, depth)?;
    find_metal_layer_recursive(layer, 0)
}

/// Windows minimal Win32 FFI for creating an UNOWNED borderless HWND placed strictly behind
/// the transparent Tauri WebView2 window so UI controls/progress bar always render on top.
#[cfg(target_os = "windows")]
mod win_host {
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::Once;

    pub type HWND = *mut c_void;
    type HINSTANCE = *mut c_void;
    type HMENU = *mut c_void;
    type HICON = *mut c_void;
    type HCURSOR = *mut c_void;
    type HBRUSH = *mut c_void;
    type WPARAM = usize;
    type LPARAM = isize;
    type LRESULT = isize;
    type BOOL = i32;

    const WS_POPUP: u32 = 0x80000000;
    const WS_CLIPSIBLINGS: u32 = 0x04000000;
    const WS_CLIPCHILDREN: u32 = 0x02000000;
    const WS_EX_TOOLWINDOW: u32 = 0x00000080;
    const WS_EX_NOACTIVATE: u32 = 0x08000000;
    const WS_EX_TRANSPARENT: u32 = 0x00000020;

    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_MOUSEACTIVATE: u32 = 0x0021;
    const WM_NCHITTEST: u32 = 0x0084;
    const MA_NOACTIVATEANDEAT: LRESULT = 4;
    const HTTRANSPARENT: LRESULT = -1;

    const SW_HIDE: i32 = 0;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_HIDEWINDOW: u32 = 0x0080;
    const SWP_NOOWNERZORDER: u32 = 0x0200;
    const BLACK_BRUSH: i32 = 4;

    #[repr(C)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct POINT {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct WNDCLASSW {
        style: u32,
        lpfn_wnd_proc: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: HINSTANCE,
        h_icon: HICON,
        h_cursor: HCURSOR,
        hbr_background: HBRUSH,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassW(lp_wnd_class: *const WNDCLASSW) -> u16;
        fn CreateWindowExW(
            dw_ex_style: u32,
            lp_class_name: *const u16,
            lp_window_name: *const u16,
            dw_style: u32,
            x: i32,
            y: i32,
            n_width: i32,
            n_height: i32,
            h_wnd_parent: HWND,
            h_menu: HMENU,
            h_instance: HINSTANCE,
            lp_param: *mut c_void,
        ) -> HWND;
        fn DefWindowProcW(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT;
        fn SetWindowPos(
            hwnd: HWND,
            hwnd_insert_after: HWND,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> BOOL;
        fn ShowWindow(hwnd: HWND, n_cmd_show: i32) -> BOOL;
        fn GetClientRect(hwnd: HWND, lp_rect: *mut RECT) -> BOOL;
        fn ClientToScreen(hwnd: HWND, lp_point: *mut POINT) -> BOOL;
        fn IsIconic(hwnd: HWND) -> BOOL;
        fn IsWindowVisible(hwnd: HWND) -> BOOL;
        fn DestroyWindow(hwnd: HWND) -> BOOL;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> HINSTANCE;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetStockObject(i: i32) -> HBRUSH;
    }

    static REGISTER_ONCE: Once = Once::new();

    fn class_name_wide() -> Vec<u16> {
        "AuvMpvVideoHost\0".encode_utf16().collect()
    }

    unsafe extern "system" fn video_host_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_MOUSEACTIVATE => MA_NOACTIVATEANDEAT,
            WM_NCHITTEST => HTTRANSPARENT,
            WM_ERASEBKGND => 1,
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn client_screen_bounds(main_hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
        if main_hwnd.is_null() {
            return None;
        }
        unsafe {
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetClientRect(main_hwnd, &mut rect) == 0 {
                return None;
            }
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            if width <= 1 || height <= 1 {
                return None;
            }
            let mut origin = POINT { x: 0, y: 0 };
            if ClientToScreen(main_hwnd, &mut origin) == 0 {
                return None;
            }
            Some((origin.x, origin.y, width, height))
        }
    }

    pub unsafe fn create_video_host_hwnd(main_hwnd: HWND) -> HWND {
        let cls = class_name_wide();
        let hinst = GetModuleHandleW(ptr::null());
        REGISTER_ONCE.call_once(|| {
            let wc = WNDCLASSW {
                style: 0,
                lpfn_wnd_proc: video_host_wnd_proc,
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance: hinst,
                h_icon: ptr::null_mut(),
                h_cursor: ptr::null_mut(),
                hbr_background: GetStockObject(BLACK_BRUSH),
                lpsz_menu_name: ptr::null(),
                lpsz_class_name: cls.as_ptr(),
            };
            let _ = RegisterClassW(&wc);
        });

        let (x, y, w, h) = client_screen_bounds(main_hwnd).unwrap_or((0, 0, 640, 360));
        let title: Vec<u16> = "AUV Video Surface\0".encode_utf16().collect();
        // IMPORTANT: h_wnd_parent MUST be NULL (unowned)! On Win32, an owned WS_POPUP window is
        // strictly forced ABOVE its owner in Z-order and can never be placed behind main_hwnd.
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
            cls.as_ptr(),
            title.as_ptr(),
            WS_POPUP | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
            x,
            y,
            w,
            h,
            ptr::null_mut(),
            ptr::null_mut(),
            hinst,
            ptr::null_mut(),
        );
        if !hwnd.is_null() && !main_hwnd.is_null() {
            let _ = SetWindowPos(
                hwnd,
                main_hwnd,
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_NOOWNERZORDER,
            );
        }
        hwnd
    }

    pub unsafe fn sync_video_hwnd(main_hwnd: HWND, mpv_hwnd: HWND, visible: bool) -> bool {
        if main_hwnd.is_null() || mpv_hwnd.is_null() {
            return false;
        }
        if !visible || IsIconic(main_hwnd) != 0 || IsWindowVisible(main_hwnd) == 0 {
            let _ = ShowWindow(mpv_hwnd, SW_HIDE);
            return false;
        }
        let Some((x, y, width, height)) = client_screen_bounds(main_hwnd) else {
            let _ = ShowWindow(mpv_hwnd, SW_HIDE);
            return false;
        };
        // Unowned mpv_hwnd placed directly AFTER (behind) main_hwnd in Win32 Z-order so the
        // transparent Tauri WebView2 UI controls always render cleanly on top of the video.
        let ok = SetWindowPos(
            mpv_hwnd,
            main_hwnd,
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
        );
        ok != 0
    }

    pub unsafe fn destroy_video_hwnd(mpv_hwnd: HWND) {
        if !mpv_hwnd.is_null() {
            let _ = DestroyWindow(mpv_hwnd);
        }
    }
}

impl MpvState {
    pub fn register_main_window(&self, window: &tauri::WebviewWindow) {
        #[cfg(target_os = "macos")]
        {
            if let Ok(raw_win) = window.ns_window() {
                *self.main_window_ptr.lock().unwrap() = raw_win as usize;
                // Keep main window & macOS titlebar solid dark when idle; switch content to clearColor only while native mpv surface is aligned behind it
                unsafe {
                    let ns_win: &NSWindow = &*(raw_win as *const NSWindow);
                    let _: () = msg_send![ns_win, setOpaque: Bool::YES];
                    let dark =
                        NSColor::colorWithSRGBRed_green_blue_alpha(0.035, 0.039, 0.051, 1.0);
                    ns_win.setBackgroundColor(Some(&dark));
                    style_solid_dark_titlebar(ns_win);
                    let _: () = msg_send![ns_win, invalidateShadow];
                    if let Some(content_view) = ns_win.contentView() {
                        let subviews = content_view.subviews();
                        for i in 0..subviews.count() {
                            let sub = subviews.objectAtIndex(i);
                            let cls_name: *mut NSString = msg_send![&*sub, className];
                            let cls = if cls_name.is_null() {
                                String::new()
                            } else {
                                (*cls_name).to_string()
                            };
                            if cls.contains("WebView") {
                                let k = NSString::from_str("drawsBackground");
                                let no_num: *mut AnyObject =
                                    msg_send![objc2::class!(NSNumber), numberWithBool: Bool::NO];
                                let _: () = msg_send![&*sub, setValue: no_num, forKey: &*k];
                            }
                        }
                    }
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            use raw_window_handle::{HasWindowHandle, RawWindowHandle};
            if let Ok(handle) = window.window_handle() {
                if let RawWindowHandle::Win32(win32) = handle.as_raw() {
                    *self.main_window_ptr.lock().unwrap() = win32.hwnd.get() as usize;
                }
            }
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let _ = window;
        }
    }

    fn ensure_lib(&self) -> Result<Arc<MpvLib>, String> {
        // Linux native embedding is disabled until dedicated Wayland/X11 integration is added
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            return Err("Linux 桌面端暂使用内置 WebView 播放引擎".to_string());
        }

        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            if let Some(lib) = self.lib.lock().unwrap().as_ref() {
                return Ok(lib.clone());
            }
            if let Some(err) = self.load_error.lock().unwrap().as_ref() {
                return Err(err.clone());
            }
            match MpvLib::load() {
                Ok(loaded) => {
                    let arc = Arc::new(loaded);
                    *self.lib.lock().unwrap() = Some(arc.clone());
                    Ok(arc)
                }
                Err(e) => {
                    *self.load_error.lock().unwrap() = Some(e.clone());
                    Err(e)
                }
            }
        }
    }

    pub fn availability(&self) -> MpvAvailability {
        match self.ensure_lib() {
            Ok(lib) => MpvAvailability {
                available: true,
                backend: current_backend_label().to_string(),
                library_path: lib.loaded_path.clone(),
                api_version: lib.api_version_string(),
                reason: String::new(),
            },
            Err(reason) => MpvAvailability {
                available: false,
                backend: current_backend_label().to_string(),
                library_path: String::new(),
                api_version: String::new(),
                reason,
            },
        }
    }

    fn handle_ptr(&self) -> Option<*mut MpvHandle> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return None;
        }
        (*self.handle.lock().unwrap()).map(|p| p as *mut MpvHandle)
    }

    fn ensure_initialized(&self, app: &AppHandle, hdr_passthrough: bool) -> Result<(Arc<MpvLib>, *mut MpvHandle), String> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err("播放器正在关闭".to_string());
        }
        let lib = self.ensure_lib()?;
        if let Some(h) = self.handle_ptr() {
            return Ok((lib, h));
        }

        // On Windows, create the owned borderless HWND on the main thread before initializing libmpv
        #[cfg(target_os = "windows")]
        let win_wid: i64 = {
            let existing = *self.attached_video_win_ptr.lock().unwrap();
            if existing != 0 {
                existing as i64
            } else {
                let main_p = *self.main_window_ptr.lock().unwrap();
                let (tx, rx) = std::sync::mpsc::channel();
                app.run_on_main_thread(move || unsafe {
                    let hwnd = win_host::create_video_host_hwnd(main_p as win_host::HWND);
                    let _ = tx.send(hwnd as usize);
                })
                .map_err(|e| e.to_string())?;
                let created = rx
                    .recv_timeout(std::time::Duration::from_secs(3))
                    .map_err(|e| format!("创建 Windows 视频层失败: {}", e))?;
                if created == 0 {
                    return Err("CreateWindowExW 返回空句柄".to_string());
                }
                *self.attached_video_win_ptr.lock().unwrap() = created;
                created as i64
            }
        };

        let handle = lib.create()?;
        let _ = lib.set_option_string(handle, "vo", "gpu-next");
        #[cfg(target_os = "macos")]
        {
            let _ = lib.set_option_string(handle, "gpu-api", "vulkan");
            let _ = lib.set_option_string(handle, "gpu-context", "macvk");
            let _ = lib.set_option_string(handle, "hwdec", "videotoolbox");
            // Prevent mpv CocoaCB from resizing/re-centering its NSWindow on loadfile or stop
            let _ = lib.set_option_string(handle, "auto-window-resize", "no");
            let _ = lib.set_option_string(handle, "keepaspect-window", "no");
        }
        #[cfg(target_os = "windows")]
        {
            let _ = lib.set_option_string(handle, "gpu-api", "d3d11");
            let _ = lib.set_option_string(handle, "hwdec", "d3d11va,auto-safe");
            let _ = lib.set_option_string(handle, "d3d11-exclusive-fs", "no");
            let _ = lib.set_option_string(handle, "auto-window-resize", "no");
            let _ = lib.set_option_string(handle, "keepaspect-window", "no");
            let _ = lib.set_option_string(handle, "fullscreen", "no");
            let _ = lib.set_option_string(handle, "ontop", "no");
            let _ = lib.set_option_string(handle, "input-cursor", "no");
            let _ = lib.set_option_string(handle, "window-dragging", "no");
            if let Err(e) = lib.set_option_i64(handle, "wid", win_wid) {
                lib.terminate_destroy(handle);
                return Err(format!("绑定 Windows 视频层失败: {}", e));
            }
        }

        let _ = lib.set_option_string(
            handle,
            "target-colorspace-hint",
            if hdr_passthrough { "yes" } else { "no" },
        );
        let _ = lib.set_option_string(handle, "hdr-compute-peak", "yes");
        let _ = lib.set_option_string(handle, "tone-mapping", "auto");
        let _ = lib.set_option_string(handle, "idle", "yes");
        let _ = lib.set_option_string(handle, "keep-open", "yes");
        let _ = lib.set_option_string(handle, "osc", "no");
        let _ = lib.set_option_string(handle, "osd-level", "0");
        let _ = lib.set_option_string(handle, "border", "no");
        let _ = lib.set_option_string(handle, "force-window", "yes");
        let _ = lib.set_option_string(handle, "input-default-bindings", "no");
        let _ = lib.set_option_string(handle, "input-vo-keyboard", "no");
        let _ = lib.set_option_string(handle, "cache", "yes");
        let _ = lib.set_option_string(handle, "demuxer-max-bytes", "384MiB");
        let _ = lib.set_option_string(handle, "demuxer-max-back-bytes", "80MiB");
        let _ = lib.set_option_string(handle, "demuxer-readahead-secs", "180");
        let _ = lib.set_option_string(handle, "stream-buffer-size", "8MiB");
        let _ = lib.set_option_string(handle, "network-timeout", "30");
        let _ = lib.set_option_string(
            handle,
            "stream-lavf-o",
            "reconnect=1,reconnect_streamed=1,reconnect_delay_max=3",
        );
        let _ = lib.set_option_string(handle, "sub-auto", "fuzzy");
        let _ = lib.set_option_string(handle, "sub-codepage", "utf-8:gb18030:big5");
        let _ = lib.set_option_string(handle, "audio-client-name", "地道影视");
        let _ = lib.request_log_messages(handle, "warn");

        if let Err(e) = lib.initialize(handle) {
            lib.terminate_destroy(handle);
            return Err(e);
        }

        *self.handle.lock().unwrap() = Some(handle as usize);
        self.hdr_passthrough.store(hdr_passthrough, Ordering::SeqCst);

        // Start a single background event pump for the lifetime of this handle
        if !self.event_loop_started.swap(true, Ordering::SeqCst) {
            let app_clone = app.clone();
            let lib_clone = lib.clone();
            let handle_addr = handle as usize;
            std::thread::spawn(move || {
                let h = handle_addr as *mut MpvHandle;
                loop {
                    let st = app_clone.state::<MpvState>();
                    if st.shutting_down.load(Ordering::SeqCst) {
                        break;
                    }
                    match lib_clone.wait_event(h, 0.25) {
                        MpvPolledEvent::Shutdown => break,
                        MpvPolledEvent::FileLoaded => {
                            st.file_loaded.store(true, Ordering::SeqCst);
                            st.eof_reached.store(false, Ordering::SeqCst);
                            *st.last_error.lock().unwrap() = None;
                            st.flush_pending_subtitles(&lib_clone, h);
                            st.sync_video_window(&app_clone);
                        }
                        MpvPolledEvent::EndFile { reason, error } => {
                            if reason == MPV_END_FILE_REASON_EOF {
                                st.eof_reached.store(true, Ordering::SeqCst);
                            } else if reason == MPV_END_FILE_REASON_ERROR && error < 0 {
                                let msg = format!("libmpv 播放失败: {}", lib_clone.err_str(error));
                                *st.last_error.lock().unwrap() = Some(msg);
                            }
                        }
                        MpvPolledEvent::Log { prefix, level, text } => {
                            if level == "error" || level == "fatal" {
                                eprintln!("[auv-mpv:{}:{}] {}", prefix, level, text);
                            }
                        }
                        _ => {}
                    }
                }
            });
        }

        // Trigger initial frame sync on macOS shortly after initialization
        #[cfg(target_os = "macos")]
        {
            let app_sync = app.clone();
            std::thread::spawn(move || {
                for _ in 0..16 {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                    let st = app_sync.state::<MpvState>();
                    if st.shutting_down.load(Ordering::SeqCst) {
                        break;
                    }
                    st.sync_video_window(&app_sync);
                    if *st.attached_video_win_ptr.lock().unwrap() != 0 {
                        break;
                    }
                }
            });
        }

        Ok((lib, handle))
    }

    pub fn sync_video_window(&self, app: &AppHandle) {
        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        let visible = self.active.load(Ordering::SeqCst);
        let main_p = *self.main_window_ptr.lock().unwrap();
        if main_p == 0 {
            return;
        }

        #[cfg(target_os = "macos")]
        {
            let app_clone = app.clone();
            let _ = app.run_on_main_thread(move || unsafe {
                let st = app_clone.state::<MpvState>();
                if st.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                let Some(mtm) = MainThreadMarker::new() else {
                    return;
                };
                let main_win: &NSWindow = &*(main_p as *const NSWindow);
                let mut mpv_win_ptr = *st.attached_video_win_ptr.lock().unwrap();

                if mpv_win_ptr == 0 {
                    let ns_app = NSApplication::sharedApplication(mtm);
                    let wins = ns_app.windows();
                    for i in 0..wins.count() {
                        let w = wins.objectAtIndex(i);
                        let p = (&*w as *const NSWindow) as usize;
                        if p == main_p {
                            continue;
                        }
                        if is_mpv_cocoa_window(&w) {
                            mpv_win_ptr = p;
                            *st.attached_video_win_ptr.lock().unwrap() = p;

                            install_unconstrained_frame_patch(&w);
                            w.setStyleMask(NSWindowStyleMask::Borderless);
                            w.setHasShadow(false);
                            w.setIgnoresMouseEvents(true);
                            w.setMinSize(NSSize::new(1.0, 1.0));
                            w.setMaxSize(NSSize::new(1_000_000.0, 1_000_000.0));
                            let _: () = msg_send![&*w, setExcludedFromWindowsMenu: Bool::YES];
                            let _: () = msg_send![&*w, setOpaque: Bool::YES];
                            // FullScreenAuxiliary (1 << 8) keeps the tethered HDR window in the same Space during macOS native fullscreen
                            let behavior: usize = 1usize << 8;
                            let _: () = msg_send![&*w, setCollectionBehavior: behavior];
                            let black = NSColor::blackColor();
                            w.setBackgroundColor(Some(&black));

                            // Hide mpv's built-in swift.TitleBar subview so it never obscures the top strip
                            if let Some(cv) = w.contentView() {
                                let subviews = cv.subviews();
                                for j in 0..subviews.count() {
                                    let sub = subviews.objectAtIndex(j);
                                    let cname: *mut NSString = msg_send![&*sub, className];
                                    if !cname.is_null() && (*cname).to_string().contains("TitleBar") {
                                        let _: () = msg_send![&*sub, setHidden: Bool::YES];
                                    }
                                }
                            }
                            break;
                        }
                    }
                }

                if mpv_win_ptr == 0 {
                    st.surface_aligned.store(false, Ordering::SeqCst);
                    apply_main_window_background(main_win, false);
                    return;
                }

                let mpv_win: &NSWindow = &*(mpv_win_ptr as *const NSWindow);
                let target_rect = main_win.contentRectForFrameRect(main_win.frame());
                if visible {
                    if !rects_close(mpv_win.frame(), target_rect, 0.5) {
                        mpv_win.setFrame_display(target_rect, true);
                    }
                    // Belt-and-suspenders: if macOS still constrained the frame across displays,
                    // temporarily orderOut so constrainFrameRect has no old screen, apply frame, then re-order below main_win.
                    if !rects_close(mpv_win.frame(), target_rect, 2.0) {
                        let parent: *mut AnyObject = msg_send![mpv_win, parentWindow];
                        if !parent.is_null() {
                            main_win.removeChildWindow(mpv_win);
                        }
                        mpv_win.orderOut(None);
                        mpv_win.setFrame_display(target_rect, true);
                    }

                    let _: () = msg_send![mpv_win, setAlphaValue: 1.0f64];
                    let parent: *mut AnyObject = msg_send![mpv_win, parentWindow];
                    if parent.is_null() {
                        main_win.addChildWindow_ordered(mpv_win, NSWindowOrderingMode::Below);
                    }
                    let is_vis: Bool = msg_send![mpv_win, isVisible];
                    let main_vis: Bool = msg_send![main_win, isVisible];
                    if main_vis.as_bool() && !is_vis.as_bool() {
                        mpv_win.orderWindow_relativeTo(
                            NSWindowOrderingMode::Below,
                            main_win.windowNumber(),
                        );
                    }
                    if !rects_close(mpv_win.frame(), target_rect, 1.0) {
                        mpv_win.setFrame_display(target_rect, true);
                    }

                    let final_vis: Bool = msg_send![mpv_win, isVisible];
                    let final_alpha: f64 = msg_send![mpv_win, alphaValue];
                    let aligned = final_vis.as_bool()
                        && final_alpha >= 0.99
                        && rects_close(mpv_win.frame(), target_rect, 4.0);
                    st.surface_aligned.store(aligned, Ordering::SeqCst);
                    // Only reveal transparency once mpv_win is confirmed aligned & visible;
                    // apply_main_window_background always keeps the macOS titlebar solid dark.
                    apply_main_window_background(main_win, aligned);
                    if aligned {
                        if let Some(cv) = mpv_win.contentView() {
                            let _: () = msg_send![&*cv, setNeedsDisplay: Bool::YES];
                        }
                        flush_ca_transaction();
                    } else {
                        st.edr_beacon_enabled.store(false, Ordering::SeqCst);
                        set_main_win_edr_beacon(main_win, &st.edr_beacon_layer_ptr, false);
                    }
                } else {
                    st.surface_aligned.store(false, Ordering::SeqCst);
                    st.edr_beacon_enabled.store(false, Ordering::SeqCst);
                    set_main_win_edr_beacon(main_win, &st.edr_beacon_layer_ptr, false);
                    // Immediately restore solid opaque main window & dark titlebar
                    apply_main_window_background(main_win, false);
                    // Keep mpv_win attached behind the solid opaque main window with alpha=0.0
                    // instead of orderOut(None): avoids macOS marking occlusionState=0 and freezing
                    // MoltenVK's CAMetalLayer on SDR (ITUR_709) when the next HDR video starts.
                    let _: () = msg_send![mpv_win, setAlphaValue: 0.0f64];
                    if !rects_close(mpv_win.frame(), target_rect, 2.0) {
                        mpv_win.setFrame_display(target_rect, false);
                    }
                    let parent: *mut AnyObject = msg_send![mpv_win, parentWindow];
                    if parent.is_null() {
                        main_win.addChildWindow_ordered(mpv_win, NSWindowOrderingMode::Below);
                    }
                    flush_ca_transaction();
                }
            });
        }

        #[cfg(target_os = "windows")]
        {
            let mpv_p = *self.attached_video_win_ptr.lock().unwrap();
            if mpv_p == 0 {
                self.surface_aligned.store(false, Ordering::SeqCst);
                return;
            }
            let app_clone = app.clone();
            let _ = app.run_on_main_thread(move || unsafe {
                let st = app_clone.state::<MpvState>();
                if st.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                let aligned = win_host::sync_video_hwnd(
                    main_p as win_host::HWND,
                    mpv_p as win_host::HWND,
                    visible,
                );
                st.surface_aligned.store(visible && aligned, Ordering::SeqCst);
            });
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let _ = (app, visible);
        }
    }

    fn flush_pending_subtitles(&self, lib: &MpvLib, h: *mut MpvHandle) {
        let pending: Vec<MpvExternalSubtitle> = {
            let mut guard = self.pending_external_subs.lock().unwrap();
            std::mem::take(&mut *guard)
        };
        for sub in pending {
            let url = sub.url.trim();
            if url.is_empty() {
                continue;
            }
            let title = sub.title.as_deref().unwrap_or("").trim();
            let lang = sub.lang.as_deref().unwrap_or("").trim();
            let _ = lib.command(h, &["sub-add", url, "auto", title, lang]);
        }
    }

    pub fn open(
        &self,
        app: &AppHandle,
        url: &str,
        hdr_passthrough: bool,
        start_sec: f64,
        speed: f64,
        aspect_mode: &str,
        subtitles: Vec<MpvExternalSubtitle>,
    ) -> Result<(), String> {
        let (lib, h) = self.ensure_initialized(app, hdr_passthrough)?;
        self.active.store(true, Ordering::SeqCst);
        self.file_loaded.store(false, Ordering::SeqCst);
        self.eof_reached.store(false, Ordering::SeqCst);
        self.edr_nudge_done.store(false, Ordering::SeqCst);
        *self.last_error.lock().unwrap() = None;
        *self.pending_external_subs.lock().unwrap() = subtitles
            .into_iter()
            .filter(|s| !s.url.trim().is_empty())
            .collect();

        self.apply_hdr_mode_inner(&lib, h, hdr_passthrough)?;
        let (panscan, keepaspect) = aspect_mode_to_mpv_props(aspect_mode);
        let _ = lib.set_property_string(h, "panscan", panscan);
        let _ = lib.set_property_string(h, "keepaspect", keepaspect);
        if speed > 0.1 && speed <= 8.0 {
            let _ = lib.set_property_string(h, "speed", &format!("{:.2}", speed));
        }
        if start_sec > 2.0 {
            let _ = lib.set_property_string(h, "start", &format!("+{:.1}", start_sec));
        } else {
            let _ = lib.set_property_string(h, "start", "none");
        }
        let _ = lib.set_property_string(h, "pause", "no");

        lib.command(h, &["loadfile", url, "replace"])?;
        self.sync_video_window(app);
        #[cfg(target_os = "windows")]
        {
            let app_sync = app.clone();
            std::thread::spawn(move || {
                for delay_ms in [120u64, 350, 800] {
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    let st = app_sync.state::<MpvState>();
                    if st.shutting_down.load(Ordering::SeqCst) || !st.active.load(Ordering::SeqCst) {
                        break;
                    }
                    st.sync_video_window(&app_sync);
                }
            });
        }
        Ok(())
    }

    pub fn open_playlist(
        &self,
        app: &AppHandle,
        m3u8_content: &str,
        hdr_passthrough: bool,
        start_sec: f64,
        speed: f64,
        aspect_mode: &str,
        subtitles: Vec<MpvExternalSubtitle>,
    ) -> Result<(), String> {
        let cache_dir = app
            .path()
            .app_cache_dir()
            .unwrap_or_else(|_| std::env::temp_dir());
        let _ = std::fs::create_dir_all(&cache_dir);
        let playlist_path: PathBuf = cache_dir.join("auv-mpv-active.m3u8");
        std::fs::write(&playlist_path, m3u8_content.as_bytes())
            .map_err(|e| format!("写入本地播放列表失败: {}", e))?;
        let path_str = playlist_path.to_string_lossy().into_owned();
        self.open(
            app,
            &path_str,
            hdr_passthrough,
            start_sec,
            speed,
            aspect_mode,
            subtitles,
        )
    }

    pub fn stop_and_hide(&self, app: &AppHandle) -> Result<(), String> {
        self.active.store(false, Ordering::SeqCst);
        self.surface_aligned.store(false, Ordering::SeqCst);
        self.file_loaded.store(false, Ordering::SeqCst);
        self.eof_reached.store(false, Ordering::SeqCst);
        *self.last_error.lock().unwrap() = None;
        self.pending_external_subs.lock().unwrap().clear();

        if let (Ok(lib), Some(h)) = (self.ensure_lib(), self.handle_ptr()) {
            let _ = lib.command(h, &["stop"]);
        }
        self.sync_video_window(app);
        Ok(())
    }

    fn apply_hdr_mode_inner(
        &self,
        lib: &MpvLib,
        h: *mut MpvHandle,
        enabled: bool,
    ) -> Result<(), String> {
        self.hdr_passthrough.store(enabled, Ordering::SeqCst);
        if enabled {
            let _ = lib.set_property_string(h, "target-prim", "auto");
            let _ = lib.set_property_string(h, "target-trc", "auto");
            let _ = lib.set_property_string(h, "target-peak", "auto");
            lib.set_property_string(h, "target-colorspace-hint", "yes")?;
        } else {
            lib.set_property_string(h, "target-colorspace-hint", "no")?;
            let _ = lib.set_property_string(h, "target-prim", "bt.709");
            let _ = lib.set_property_string(h, "target-trc", "srgb");
            let _ = lib.set_property_string(h, "target-peak", "100");
        }
        Ok(())
    }

    pub fn set_hdr_passthrough(&self, app: &AppHandle, enabled: bool) -> Result<(), String> {
        self.hdr_passthrough.store(enabled, Ordering::SeqCst);
        self.edr_nudge_done.store(false, Ordering::SeqCst);
        if let (Ok(lib), Some(h)) = (self.ensure_lib(), self.handle_ptr()) {
            self.apply_hdr_mode_inner(&lib, h, enabled)?;
        }
        if !enabled {
            self.sync_macos_edr_beacon(app, false, false);
        }
        Ok(())
    }

    pub fn set_paused(&self, paused: bool) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        lib.set_property_string(h, "pause", if paused { "yes" } else { "no" })
    }

    pub fn toggle_pause(&self) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        lib.command(h, &["cycle", "pause"])
    }

    pub fn seek(&self, seconds: f64) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let clamped = seconds.max(0.0);
        lib.command(h, &["seek", &format!("{:.2}", clamped), "absolute"])
    }

    pub fn set_muted(&self, muted: bool) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        lib.set_property_string(h, "mute", if muted { "yes" } else { "no" })
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let clamped = volume.clamp(0.0, 150.0);
        lib.set_property_string(h, "volume", &format!("{:.0}", clamped))
    }

    pub fn set_speed(&self, speed: f64) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let clamped = speed.clamp(0.25, 4.0);
        lib.set_property_string(h, "speed", &format!("{:.2}", clamped))
    }

    pub fn set_aspect_mode(&self, mode: &str) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let (panscan, keepaspect) = aspect_mode_to_mpv_props(mode);
        let _ = lib.set_property_string(h, "panscan", panscan);
        lib.set_property_string(h, "keepaspect", keepaspect)
    }

    pub fn select_audio_track(&self, track_id: i64) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let val = if track_id <= 0 {
            "no".to_string()
        } else {
            track_id.to_string()
        };
        lib.set_property_string(h, "aid", &val)
    }

    pub fn select_sub_track(&self, track_id: i64) -> Result<(), String> {
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let val = if track_id <= 0 {
            "no".to_string()
        } else {
            track_id.to_string()
        };
        lib.set_property_string(h, "sid", &val)
    }

    pub fn add_sub_track(
        &self,
        url: &str,
        title: Option<&str>,
        lang: Option<&str>,
        select: bool,
    ) -> Result<(), String> {
        let clean = url.trim();
        if clean.is_empty() {
            return Err("字幕地址为空".into());
        }
        let lib = self.ensure_lib()?;
        let h = self.handle_ptr().ok_or("mpv 未初始化")?;
        let mode = if select { "select" } else { "auto" };
        let t = title.unwrap_or("").trim();
        let l = lang.unwrap_or("").trim();
        lib.command(h, &["sub-add", clean, mode, t, l])
    }

    pub fn add_sub_content(
        &self,
        app: &AppHandle,
        bytes: &[u8],
        filename: &str,
        title: Option<&str>,
        select: bool,
    ) -> Result<(), String> {
        if bytes.is_empty() {
            return Err("字幕文件为空".into());
        }
        let cache_dir = app
            .path()
            .app_cache_dir()
            .unwrap_or_else(|_| std::env::temp_dir())
            .join("auv-mpv-subs");
        let _ = std::fs::create_dir_all(&cache_dir);
        let safe_name: String = filename
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let fname = if safe_name.trim_matches('_').is_empty() {
            format!("sub-{}.srt", stamp)
        } else {
            format!("{}-{}", stamp, safe_name)
        };
        let path = cache_dir.join(fname);
        std::fs::write(&path, bytes).map_err(|e| format!("写入外挂字幕临时文件失败: {}", e))?;
        let path_str = path.to_string_lossy().into_owned();
        let display = title
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| filename.trim());
        self.add_sub_track(&path_str, Some(display), None, select)
    }

    pub fn get_state(&self, app: &AppHandle) -> MpvPlaybackState {
        let active = self.active.load(Ordering::SeqCst);
        let hdr_passthrough = self.hdr_passthrough.load(Ordering::SeqCst);
        let last_error = self.last_error.lock().unwrap().clone();

        if !active {
            return MpvPlaybackState {
                active: false,
                paused: true,
                buffering: false,
                eof_reached: false,
                time_pos: 0.0,
                duration: 0.0,
                volume: 100.0,
                muted: false,
                speed: 1.0,
                width: 0,
                height: 0,
                video_codec: String::new(),
                current_vo: String::new(),
                hwdec_current: String::new(),
                in_primaries: String::new(),
                in_gamma: String::new(),
                in_sig_peak: 0.0,
                is_hdr_source: false,
                is_dolby_vision: false,
                hdr_passthrough,
                hdr_active: false,
                edr_headroom: 1.0,
                metal_layer_info: String::new(),
                video_surface_aligned: false,
                audio_tracks: Vec::new(),
                sub_tracks: Vec::new(),
                last_error,
            };
        }

        // Keep tethered video window aligned during active playback
        self.sync_video_window(app);

        let (edr_headroom, metal_layer_info) = self.inspect_macos_edr(app);

        let Ok(lib) = self.ensure_lib() else {
            return MpvPlaybackState {
                active,
                paused: false,
                buffering: true,
                eof_reached: false,
                time_pos: 0.0,
                duration: 0.0,
                volume: 100.0,
                muted: false,
                speed: 1.0,
                width: 0,
                height: 0,
                video_codec: String::new(),
                current_vo: String::new(),
                hwdec_current: String::new(),
                in_primaries: String::new(),
                in_gamma: String::new(),
                in_sig_peak: 0.0,
                is_hdr_source: false,
                is_dolby_vision: false,
                hdr_passthrough,
                hdr_active: false,
                edr_headroom,
                metal_layer_info,
                video_surface_aligned: self.surface_aligned.load(Ordering::SeqCst),
                audio_tracks: Vec::new(),
                sub_tracks: Vec::new(),
                last_error,
            };
        };

        let Some(h) = self.handle_ptr() else {
            return MpvPlaybackState {
                active,
                paused: false,
                buffering: true,
                eof_reached: false,
                time_pos: 0.0,
                duration: 0.0,
                volume: 100.0,
                muted: false,
                speed: 1.0,
                width: 0,
                height: 0,
                video_codec: String::new(),
                current_vo: String::new(),
                hwdec_current: String::new(),
                in_primaries: String::new(),
                in_gamma: String::new(),
                in_sig_peak: 0.0,
                is_hdr_source: false,
                is_dolby_vision: false,
                hdr_passthrough,
                hdr_active: false,
                edr_headroom,
                metal_layer_info,
                video_surface_aligned: self.surface_aligned.load(Ordering::SeqCst),
                audio_tracks: Vec::new(),
                sub_tracks: Vec::new(),
                last_error,
            };
        };

        let prop = |name: &str| lib.get_property_string(h, name).unwrap_or_default();
        let in_primaries = prop("video-params/primaries");
        let in_gamma = prop("video-params/gamma");
        let in_sig_peak = lib.get_property_f64(h, "video-params/sig-peak").unwrap_or(0.0);
        let in_max_luma = lib.get_property_f64(h, "video-params/max-luma").unwrap_or(0.0);
        let colormatrix = prop("video-params/colormatrix");
        let video_codec = prop("video-codec");
        let current_vo = prop("current-vo");
        let hwdec_current = prop("hwdec-current");
        let width = lib.get_property_f64(h, "video-params/w").unwrap_or(0.0) as i64;
        let height = lib.get_property_f64(h, "video-params/h").unwrap_or(0.0) as i64;
        let time_pos = lib.get_property_f64(h, "time-pos").unwrap_or(0.0);
        let duration = lib.get_property_f64(h, "duration").unwrap_or(0.0);
        let volume = lib.get_property_f64(h, "volume").unwrap_or(100.0);
        let speed = lib.get_property_f64(h, "speed").unwrap_or(1.0);
        let paused = lib.get_property_bool(h, "pause").unwrap_or(false);
        let muted = lib.get_property_bool(h, "mute").unwrap_or(false);
        let paused_for_cache = lib.get_property_bool(h, "paused-for-cache").unwrap_or(false);
        let core_idle = lib.get_property_bool(h, "core-idle").unwrap_or(false);
        let eof_prop = lib.get_property_bool(h, "eof-reached").unwrap_or(false);
        let eof_reached = eof_prop || self.eof_reached.load(Ordering::SeqCst);

        let is_dolby_vision = colormatrix.eq_ignore_ascii_case("dolbyvision")
            || prop("video-params/dolby-vision").eq_ignore_ascii_case("yes")
            || video_codec.to_ascii_lowercase().contains("dvhe")
            || video_codec.to_ascii_lowercase().contains("dvh1");
        let is_hdr_source = is_dolby_vision
            || in_gamma.eq_ignore_ascii_case("pq")
            || in_gamma.eq_ignore_ascii_case("st2084")
            || in_gamma.eq_ignore_ascii_case("hlg")
            || in_sig_peak > 1.2
            || in_max_luma > 250.0;

        #[cfg(target_os = "macos")]
        {
            let want_beacon = active
                && self.surface_aligned.load(Ordering::SeqCst)
                && hdr_passthrough
                && is_hdr_source;
            let need_nudge = want_beacon
                && width > 0
                && !metal_layer_info.contains("EDR=ON")
                && !self.edr_nudge_done.swap(true, Ordering::SeqCst);
            let prev_beacon = self.edr_beacon_enabled.load(Ordering::SeqCst);
            if want_beacon != prev_beacon || need_nudge {
                self.sync_macos_edr_beacon(app, want_beacon, need_nudge);
            }
        }

        #[cfg(target_os = "macos")]
        let hdr_active = hdr_passthrough
            && is_hdr_source
            && metal_layer_info.contains("EDR=ON")
            && edr_headroom > 1.05;
        #[cfg(not(target_os = "macos"))]
        let hdr_active = hdr_passthrough && is_hdr_source;

        let tracks_raw = prop("track-list");
        let (audio_tracks, sub_tracks) = parse_track_list_json(&tracks_raw);

        let buffering = paused_for_cache || (!self.file_loaded.load(Ordering::SeqCst) && width == 0 && !eof_reached && core_idle);

        MpvPlaybackState {
            active,
            paused,
            buffering,
            eof_reached,
            time_pos,
            duration,
            volume,
            muted,
            speed,
            width,
            height,
            video_codec,
            current_vo,
            hwdec_current,
            in_primaries,
            in_gamma,
            in_sig_peak,
            is_hdr_source,
            is_dolby_vision,
            hdr_passthrough,
            hdr_active,
            edr_headroom,
            metal_layer_info,
            video_surface_aligned: self.surface_aligned.load(Ordering::SeqCst),
            audio_tracks,
            sub_tracks,
            last_error,
        }
    }

    fn sync_macos_edr_beacon(&self, app: &AppHandle, enable: bool, nudge_mpv_layer: bool) {
        #[cfg(target_os = "macos")]
        {
            self.edr_beacon_enabled.store(enable, Ordering::SeqCst);
            let main_p = *self.main_window_ptr.lock().unwrap();
            let mpv_p = *self.attached_video_win_ptr.lock().unwrap();
            if main_p == 0 {
                return;
            }
            let app_clone = app.clone();
            let _ = app.run_on_main_thread(move || unsafe {
                let st = app_clone.state::<MpvState>();
                if st.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                let main_win: &NSWindow = &*(main_p as *const NSWindow);
                set_main_win_edr_beacon(main_win, &st.edr_beacon_layer_ptr, enable);
                if nudge_mpv_layer && mpv_p != 0 {
                    let mpv_win: &NSWindow = &*(mpv_p as *const NSWindow);
                    if let Some(cv) = mpv_win.contentView() {
                        if let Some(ml) =
                            find_metal_layer_ptr_in_view((&*cv as *const NSView) as *mut AnyObject, 0)
                        {
                            let _: () =
                                msg_send![ml, setWantsExtendedDynamicRangeContent: Bool::NO];
                            flush_ca_transaction();
                            let _: () =
                                msg_send![ml, setWantsExtendedDynamicRangeContent: Bool::YES];
                            flush_ca_transaction();
                        }
                        let _: () = msg_send![&*cv, setNeedsDisplay: Bool::YES];
                    }
                    flush_ca_transaction();
                }
            });
        }

        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app, enable, nudge_mpv_layer);
        }
    }

    fn inspect_macos_edr(&self, app: &AppHandle) -> (f64, String) {
        #[cfg(target_os = "macos")]
        {
            let main_p = *self.main_window_ptr.lock().unwrap();
            let mpv_p = *self.attached_video_win_ptr.lock().unwrap();
            if main_p == 0 {
                return (1.0, String::new());
            }
            let (tx, rx) = std::sync::mpsc::channel();
            let _ = app.run_on_main_thread(move || unsafe {
                let main_win: &NSWindow = &*(main_p as *const NSWindow);
                let mut layer_info = String::new();
                if mpv_p != 0 {
                    let mpv_win: &NSWindow = &*(mpv_p as *const NSWindow);
                    if let Some(cv) = mpv_win.contentView() {
                        if let Some(info) =
                            find_metal_layer_in_view((&*cv as *const NSView) as *mut AnyObject, 0)
                        {
                            layer_info = info;
                        }
                    }
                }
                let screen = main_win
                    .screen()
                    .or_else(|| MainThreadMarker::new().and_then(|mtm| NSScreen::mainScreen(mtm)));
                let cur_edr: f64 = if let Some(s) = screen {
                    msg_send![&*s, maximumExtendedDynamicRangeColorComponentValue]
                } else {
                    1.0
                };
                let _ = tx.send((cur_edr, layer_info));
            });
            rx.recv_timeout(std::time::Duration::from_millis(250))
                .unwrap_or((1.0, String::new()))
        }

        #[cfg(not(target_os = "macos"))]
        {
            let _ = app;
            (1.0, String::new())
        }
    }

    /// Safe teardown invoked on WindowEvent::CloseRequested (runs before NSWindow / HWND destruction).
    pub fn shutdown_cleanly(&self, app: &AppHandle) {
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return;
        }
        self.active.store(false, Ordering::SeqCst);
        self.surface_aligned.store(false, Ordering::SeqCst);

        // Detach and hide child window on main thread BEFORE terminating libmpv
        let main_p = *self.main_window_ptr.lock().unwrap();
        let mpv_p = *self.attached_video_win_ptr.lock().unwrap();
        *self.attached_video_win_ptr.lock().unwrap() = 0;
        self.edr_beacon_enabled.store(false, Ordering::SeqCst);

        #[cfg(target_os = "macos")]
        {
            let beacon_ptr = {
                let mut slot = self.edr_beacon_layer_ptr.lock().unwrap();
                let p = *slot;
                *slot = 0;
                p
            };
            let cleanup_macos = move || unsafe {
                if beacon_ptr != 0 {
                    let ml = beacon_ptr as *mut AnyObject;
                    let _: () = msg_send![ml, setWantsExtendedDynamicRangeContent: Bool::NO];
                    let _: () = msg_send![ml, removeFromSuperlayer];
                    let _: () = msg_send![ml, release];
                }
                if main_p != 0 {
                    let main_win: &NSWindow = &*(main_p as *const NSWindow);
                    let nil_obj: *mut AnyObject = std::ptr::null_mut();
                    let _: () = msg_send![main_win, setColorSpace: nil_obj];
                    if mpv_p != 0 {
                        let mpv_win: &NSWindow = &*(mpv_p as *const NSWindow);
                        let parent: *mut AnyObject = msg_send![mpv_win, parentWindow];
                        if !parent.is_null() {
                            main_win.removeChildWindow(mpv_win);
                        }
                        mpv_win.orderOut(None);
                    }
                }
            };
            if MainThreadMarker::new().is_some() {
                cleanup_macos();
            } else {
                let _ = app.run_on_main_thread(cleanup_macos);
            }
        }

        #[cfg(target_os = "windows")]
        {
            if mpv_p != 0 {
                let _ = app.run_on_main_thread(move || unsafe {
                    win_host::destroy_video_hwnd(mpv_p as win_host::HWND);
                });
            }
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let _ = (app, main_p, mpv_p);
        }

        // Take handle out under lock and destroy on a worker thread so macOS main thread never deadlocks
        let handle_opt = self.handle.lock().unwrap().take();
        let lib_opt = self.lib.lock().unwrap().clone();
        if let (Some(lib), Some(h_addr)) = (lib_opt, handle_opt) {
            std::thread::spawn(move || {
                let h = h_addr as *mut MpvHandle;
                let _ = lib.command(h, &["quit"]);
                lib.terminate_destroy(h);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_aspect_mode_mapping() {
        assert_eq!(aspect_mode_to_mpv_props("contain"), ("0.0", "yes"));
        assert_eq!(aspect_mode_to_mpv_props("cover"), ("1.0", "yes"));
        assert_eq!(aspect_mode_to_mpv_props("fill"), ("0.0", "no"));
        assert_eq!(aspect_mode_to_mpv_props("unknown"), ("0.0", "yes"));
    }

    #[test]
    fn test_parse_track_list_json() {
        let sample = r#"[
            {"id":1,"type":"video","codec":"hevc","selected":true},
            {"id":1,"type":"audio","title":"国语 TrueHD Atmos","lang":"chi","codec":"truehd","selected":true},
            {"id":2,"type":"audio","title":"English EAC3","lang":"eng","codec":"eac3","selected":false},
            {"id":1,"type":"sub","title":"简英双语 ASS","lang":"chi","codec":"ass","selected":true,"external":true},
            {"id":2,"type":"sub","title":"繁体 PGS","lang":"chi","codec":"hdmv_pgs_subtitle","selected":false,"external":false}
        ]"#;
        let (audio, subs) = parse_track_list_json(sample);
        assert_eq!(audio.len(), 2);
        assert_eq!(audio[0].title, "国语 TrueHD Atmos");
        assert!(audio[0].selected);
        assert_eq!(audio[1].codec, "eac3");
        assert_eq!(subs.len(), 2);
        assert_eq!(subs[0].title, "简英双语 ASS");
        assert!(subs[0].external);
        assert!(!subs[1].external);
        assert_eq!(subs[1].id, 2);
    }
}
