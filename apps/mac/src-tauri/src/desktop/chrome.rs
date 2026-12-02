//! The window around the page (docs/native-rust-plan.md section 5, items 1, 3 and 4), after Folevi for Mac's
//! TitleBar.swift and chrome-page.js:
//!
//! - **Window buttons**: the page keeps an empty spot for them and reports it (`Window.placeButtons`); they go there
//!   (native/Chrome.swift) and the system's own bar holds them in full screen.
//! - **Drag areas**: the page measures its `.ui-drag` areas (apps/web/src/desktop/shell/mac-chrome.ts) and reports them
//!   with what's clickable inside (`Window.setDragRegions`); a mouse-down there moves the window, a double-click zooms.
//! - **The window's state on `<html>`**: `data-window-active`, `data-fullscreen` (present only in full screen) and
//!   `data-keyboard-navigation`, set through `window.__climbosChrome` whenever they change.
//! - **Theme**: the page says light, dark or match system (`Window.setTheme`); the window's appearance and background
//!   follow, so its native parts (title bar, sheets, the colour before the page paints) match.

use serde_json::{json, Value};
use tauri::{Runtime, Theme, WebviewWindow};

use super::{native, tokens};

/// Rects from the page: `[[x, y, width, height], …]`, finite, not negative, at most `max`.
pub fn parse_rects(v: Option<&Value>, max: usize) -> Vec<[f64; 4]> {
    let Some(list) = v.and_then(Value::as_array) else { return vec![] };
    list.iter()
        .filter_map(|r| {
            let a = r.as_array()?;
            if a.len() != 4 {
                return None;
            }
            let n: Vec<f64> = a.iter().filter_map(Value::as_f64).filter(|x| x.is_finite()).collect();
            (n.len() == 4 && n[2] >= 0.0 && n[3] >= 0.0 && n[0].abs() < 1e5 && n[1].abs() < 1e5).then(|| [n[0], n[1], n[2], n[3]])
        })
        .take(max)
        .collect()
}

/// The page's spot for the window buttons, kept inside the window's top left corner.
pub fn parse_spot(o: &Value) -> Option<(f64, f64, f64)> {
    let x = o.get("x").and_then(Value::as_f64)?;
    let y = o.get("y").and_then(Value::as_f64)?;
    let h = o.get("height").and_then(Value::as_f64)?;
    (x.is_finite() && y.is_finite() && h.is_finite()).then(|| (x.clamp(0.0, 400.0), y.clamp(0.0, 200.0), h.clamp(4.0, 200.0)))
}

/// The page's attributes for its window.
pub fn marks(active: bool, fullscreen: bool, keyboard: bool) -> Value {
    json!({ "active": active, "fullscreen": fullscreen, "keyboard": keyboard })
}

/// Tells the page about its window (active, full screen, keyboard navigation).
pub fn mark<R: Runtime>(w: &WebviewWindow<R>) {
    let m = marks(w.is_focused().unwrap_or(true) || w.label() == "quick-add", w.is_fullscreen().unwrap_or(false), native::keyboard_access());
    let _ = w.eval(format!("window.__climbosChrome&&window.__climbosChrome({m})"));
}

/// The window buttons where they sit before the page reports its spot (the launch and sign-in screens too).
pub fn default_buttons<R: Runtime>(w: &WebviewWindow<R>) {
    let (x, y, h) = tokens::WINDOW_BUTTONS;
    native::place_buttons(w, x, y, h);
}

/// The page's theme: `system` follows the Mac; otherwise light or dark is pinned.
pub fn theme_of(o: &Value) -> Option<Theme> {
    if o.get("system").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    match o.get("theme").and_then(Value::as_str) {
        Some("dark") => Some(Theme::Dark),
        Some("light") => Some(Theme::Light),
        _ => None,
    }
}

/// The window follows the page's theme, and its background is the shell colour of the theme it shows.
pub fn set_theme<R: Runtime>(w: &WebviewWindow<R>, o: &Value) {
    let pinned = theme_of(o);
    let _ = w.set_theme(pinned);
    let dark = match pinned {
        Some(t) => t == Theme::Dark,
        None => o.get("theme").and_then(Value::as_str) == Some("dark"),
    };
    let (r, g, b) = tokens::rgb(if dark { tokens::SHELL_DARK } else { tokens::SHELL_LIGHT });
    let _ = w.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
}

// ── Quick Add's shortcut ───────────────────────────────────────────────────────────────────────────────────────────

/// Quick Add's shortcut unless someone picks another: ⌥⇧Space (⌥Space is Folevi's Quick Add, also on this Mac, and
/// Raycast's and Alfred's).
pub const DEFAULT_SHORTCUT: &str = "Alt+Shift+Space";

const CMD: u32 = 1 << 8;
const SHIFT: u32 = 1 << 9;
const OPTION: u32 = 1 << 11;
const CONTROL: u32 = 1 << 12;

/// Carbon's virtual key code for a key name ("A", "Space", "F5", "/", …).
fn key_code(key: &str) -> Option<u32> {
    let code = match key {
        "A" => 0x00, "S" => 0x01, "D" => 0x02, "F" => 0x03, "H" => 0x04, "G" => 0x05, "Z" => 0x06, "X" => 0x07, "C" => 0x08, "V" => 0x09,
        "B" => 0x0B, "Q" => 0x0C, "W" => 0x0D, "E" => 0x0E, "R" => 0x0F, "Y" => 0x10, "T" => 0x11, "1" => 0x12, "2" => 0x13, "3" => 0x14,
        "4" => 0x15, "6" => 0x16, "5" => 0x17, "=" => 0x18, "9" => 0x19, "7" => 0x1A, "-" => 0x1B, "8" => 0x1C, "0" => 0x1D, "]" => 0x1E,
        "O" => 0x1F, "U" => 0x20, "[" => 0x21, "I" => 0x22, "P" => 0x23, "Return" | "Enter" => 0x24, "L" => 0x25, "J" => 0x26, "'" => 0x27,
        "K" => 0x28, ";" => 0x29, "\\" => 0x2A, "," => 0x2B, "/" => 0x2C, "N" => 0x2D, "M" => 0x2E, "." => 0x2F, "Tab" => 0x30,
        "Space" => 0x31, "`" => 0x32, "Backspace" => 0x33, "Escape" => 0x35, "F1" => 0x7A, "F2" => 0x78, "F3" => 0x63, "F4" => 0x76,
        "F5" => 0x60, "F6" => 0x61, "F7" => 0x62, "F8" => 0x64, "F9" => 0x65, "F10" => 0x6D, "F11" => 0x67, "F12" => 0x6F,
        "Left" => 0x7B, "Right" => 0x7C, "Down" => 0x7D, "Up" => 0x7E,
        _ => return None,
    };
    Some(code)
}

/// An accelerator ("Alt+Shift+Space") as Carbon's key code and modifiers. It needs ⌘, ⌥ or ⌃ (⇧ alone would take a
/// letter from every app). None when it isn't one.
pub fn parse_shortcut(accelerator: &str) -> Option<(u32, u32)> {
    if accelerator.is_empty() || accelerator.len() > 40 {
        return None;
    }
    let mut parts: Vec<&str> = accelerator.split('+').collect();
    let key = parts.pop()?;
    let key = if key.len() == 1 { key.to_ascii_uppercase() } else { key.to_string() };
    let mut mods = 0;
    for p in parts {
        mods |= match p {
            "Cmd" | "Command" | "CmdOrCtrl" | "CommandOrControl" | "Super" => CMD,
            "Shift" => SHIFT,
            "Alt" | "Option" => OPTION,
            "Ctrl" | "Control" => CONTROL,
            _ => return None,
        };
    }
    if mods & (CMD | OPTION | CONTROL) == 0 {
        return None;
    }
    Some((key_code(&key)?, mods))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drag_areas_are_checked() {
        let v = json!([[0, 0, 240, 44], [10.5, 2, 30, 30], [1, 2, 3], ["a", 1, 2, 3], [0, 0, -1, 5], [1e9, 0, 1, 1]]);
        assert_eq!(parse_rects(Some(&v), 10), vec![[0.0, 0.0, 240.0, 44.0], [10.5, 2.0, 30.0, 30.0]]);
        assert_eq!(parse_rects(Some(&v), 1).len(), 1);
        assert!(parse_rects(Some(&json!("x")), 10).is_empty());
        assert!(parse_rects(None, 10).is_empty());
    }

    #[test]
    fn the_button_spot_stays_in_the_corner() {
        assert_eq!(parse_spot(&json!({ "x": 16, "y": 12, "height": 20 })), Some((16.0, 12.0, 20.0)));
        assert_eq!(parse_spot(&json!({ "x": 5000, "y": -3, "height": 1 })), Some((400.0, 0.0, 4.0)));
        assert_eq!(parse_spot(&json!({ "x": 1, "y": 2 })), None);
    }

    #[test]
    fn the_page_owns_the_theme() {
        assert_eq!(theme_of(&json!({ "theme": "dark", "system": false })), Some(Theme::Dark));
        assert_eq!(theme_of(&json!({ "theme": "light" })), Some(Theme::Light));
        // Match System pins nothing, so the window keeps following the Mac.
        assert_eq!(theme_of(&json!({ "theme": "dark", "system": true })), None);
        assert_eq!(theme_of(&json!({ "theme": "sepia" })), None);
    }

    #[test]
    fn shortcuts_need_a_modifier_and_a_known_key() {
        assert_eq!(parse_shortcut(DEFAULT_SHORTCUT), Some((0x31, OPTION | SHIFT)));
        assert_eq!(parse_shortcut("Alt+Space"), Some((0x31, OPTION)));
        assert_eq!(parse_shortcut("Cmd+Shift+k"), Some((0x28, CMD | SHIFT)));
        assert_eq!(parse_shortcut("Ctrl+Alt+F5"), Some((0x60, CONTROL | OPTION)));
        assert_eq!(parse_shortcut("Shift+A"), None);
        assert_eq!(parse_shortcut("Space"), None);
        assert_eq!(parse_shortcut("Hyper+A"), None);
        assert_eq!(parse_shortcut("Alt+Banana"), None);
        assert_eq!(parse_shortcut(""), None);
    }

    #[test]
    fn marks_say_what_the_page_needs() {
        assert_eq!(marks(false, true, true), json!({ "active": false, "fullscreen": true, "keyboard": true }));
    }
}
