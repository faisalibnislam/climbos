//! The Swift half of the Mac chrome (native/Chrome.swift, built by build.rs), as safe functions. Windows are passed as
//! their NSWindow pointers; Swift does the AppKit work on the main thread itself.

#[cfg(target_os = "macos")]
mod ffi {
    use std::ffi::{c_char, c_void};
    extern "C" {
        pub fn climbos_chrome_place_buttons(window: *mut c_void, x: f64, y: f64, height: f64);
        pub fn climbos_chrome_set_regions(window: *mut c_void, drag: *const f64, drag_count: isize, no_drag: *const f64, no_drag_count: isize);
        pub fn climbos_chrome_forget(window: *mut c_void);
        pub fn climbos_chrome_keyboard_access() -> bool;
        pub fn climbos_chrome_hotkey(key_code: u32, modifiers: u32, callback: Option<extern "C" fn()>) -> i32;
        pub fn climbos_chrome_make_panel(window: *mut c_void);
        pub fn climbos_chrome_show_panel(window: *mut c_void, width: f64, height: f64);
        pub fn climbos_chrome_size_panel(window: *mut c_void, height: f64);
        pub fn climbos_chrome_hide_panel(window: *mut c_void);
        pub fn climbos_chrome_share(window: *mut c_void, x: f64, y: f64, w: f64, h: f64, text: *const c_char, url: *const c_char, file: *const c_char) -> bool;
        pub fn climbos_chrome_set_promise_writer(f: Option<extern "C" fn(*const c_char, *const c_char) -> bool>);
        pub fn climbos_chrome_drag_file(window: *mut c_void, token: *const c_char, name: *const c_char) -> bool;
        pub fn climbos_chrome_tray_icon(state: *const c_char, size: f64, out: *mut u8, cap: isize) -> isize;
    }
}

use std::ffi::CString;

use tauri::{Runtime, WebviewWindow};

#[cfg(target_os = "macos")]
fn ns_window<R: Runtime>(w: &WebviewWindow<R>) -> Option<*mut std::ffi::c_void> {
    w.ns_window().ok().filter(|p| !p.is_null())
}

fn cstr(s: Option<&str>) -> Option<CString> {
    s.filter(|s| !s.is_empty()).and_then(|s| CString::new(s.replace('\0', "")).ok())
}

/// Puts the window buttons on the page's spot (CSS px from the top left).
pub fn place_buttons<R: Runtime>(w: &WebviewWindow<R>, x: f64, y: f64, height: f64) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        // SAFETY: a live NSWindow pointer from Tauri; Swift only reads it on the main thread.
        unsafe { ffi::climbos_chrome_place_buttons(p, x, y, height) }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (w, x, y, height);
}

/// The page's drag areas and the clickable areas inside them, each [x, y, width, height] in CSS px.
pub fn set_regions<R: Runtime>(w: &WebviewWindow<R>, drag: &[[f64; 4]], no_drag: &[[f64; 4]]) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        let d: Vec<f64> = drag.iter().flatten().copied().collect();
        let n: Vec<f64> = no_drag.iter().flatten().copied().collect();
        // SAFETY: the slices outlive the call; Swift copies them before returning.
        unsafe { ffi::climbos_chrome_set_regions(p, d.as_ptr(), drag.len() as isize, n.as_ptr(), no_drag.len() as isize) }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (w, drag, no_drag);
}

pub fn forget<R: Runtime>(w: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        // SAFETY: as above.
        unsafe { ffi::climbos_chrome_forget(p) }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = w;
}

pub fn keyboard_access() -> bool {
    #[cfg(target_os = "macos")]
    // SAFETY: no arguments.
    return unsafe { ffi::climbos_chrome_keyboard_access() };
    #[cfg(not(target_os = "macos"))]
    false
}

/// Registers the global shortcut (Carbon key code and modifiers; None clears it): Ok, or why not in words.
pub fn hotkey(key: Option<(u32, u32)>, callback: extern "C" fn()) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let (code, mods) = key.unwrap_or((0xFFFF, 0));
        // SAFETY: a plain function pointer that lives as long as the app.
        match unsafe { ffi::climbos_chrome_hotkey(code, mods, Some(callback)) } {
            0 => Ok(()),
            1 => Err("Another app is already using this shortcut. Choose a different one.".into()),
            _ => Err("climbOS can't use that shortcut. Choose one with ⌘, ⌥ or ⌃.".into()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (key, callback);
        Ok(())
    }
}

pub fn make_panel<R: Runtime>(w: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        // SAFETY: as above.
        unsafe { ffi::climbos_chrome_make_panel(p) }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = w;
}

pub fn show_panel<R: Runtime>(w: &WebviewWindow<R>, width: f64, height: f64) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        // SAFETY: as above.
        unsafe { ffi::climbos_chrome_show_panel(p, width, height) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (width, height);
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn size_panel<R: Runtime>(w: &WebviewWindow<R>, height: f64) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        // SAFETY: as above.
        unsafe { ffi::climbos_chrome_size_panel(p, height) }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (w, height);
}

pub fn hide_panel<R: Runtime>(w: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        // SAFETY: as above.
        unsafe { ffi::climbos_chrome_hide_panel(p) }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = w.hide();
}

/// The Share menu under `rect` (CSS px) for some text, a web address and/or a file path.
pub fn share<R: Runtime>(w: &WebviewWindow<R>, rect: [f64; 4], text: Option<&str>, url: Option<&str>, file: Option<&str>) -> bool {
    #[cfg(target_os = "macos")]
    if let Some(p) = ns_window(w) {
        let (t, u, f) = (cstr(text), cstr(url), cstr(file));
        let ptr = |c: &Option<CString>| c.as_ref().map_or(std::ptr::null(), |c| c.as_ptr());
        // SAFETY: the strings outlive the call; Swift copies them.
        return unsafe { ffi::climbos_chrome_share(p, rect[0], rect[1], rect[2], rect[3], ptr(&t), ptr(&u), ptr(&f)) };
    }
    let _ = (w, rect, text, url, file);
    false
}

/// Who writes a dragged-out file when it's dropped: (token, destination path) → written.
pub fn set_promise_writer(f: extern "C" fn(*const std::ffi::c_char, *const std::ffi::c_char) -> bool) {
    #[cfg(target_os = "macos")]
    // SAFETY: a plain function pointer that lives as long as the app.
    unsafe {
        ffi::climbos_chrome_set_promise_writer(Some(f))
    }
    #[cfg(not(target_os = "macos"))]
    let _ = f;
}

pub fn drag_file<R: Runtime>(w: &WebviewWindow<R>, token: &str, name: &str) -> bool {
    #[cfg(target_os = "macos")]
    if let (Some(p), Some(t), Some(n)) = (ns_window(w), cstr(Some(token)), cstr(Some(name))) {
        // SAFETY: as above.
        return unsafe { ffi::climbos_chrome_drag_file(p, t.as_ptr(), n.as_ptr()) };
    }
    let _ = (w, token, name);
    false
}

/// The menu bar icon for a sync state: RGBA pixels and their width (a square, `points` at 2x).
pub fn tray_icon(state: &str, points: f64) -> Option<(Vec<u8>, u32)> {
    #[cfg(target_os = "macos")]
    {
        let px = (points * 2.0).round() as usize;
        let mut buf = vec![0u8; px * px * 4];
        let s = CString::new(state).ok()?;
        // SAFETY: `buf` holds `cap` bytes; Swift writes at most that.
        let w = unsafe { ffi::climbos_chrome_tray_icon(s.as_ptr(), points, buf.as_mut_ptr(), buf.len() as isize) };
        (w > 0).then_some((buf, w as u32))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (state, points);
        None
    }
}
