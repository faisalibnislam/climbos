//! Sparkle updates, the way the Macloving apps do them (MaclovingKit's MaclovingUpdates and MaclovingCommands):
//! the feed is macloving.app's appcast for the `climbos` slug, set at run time rather than with SUFeedURL;
//! "Get Beta Updates" adds the beta channel; the app menu gets "Check for Updates…" and "Get Beta Updates" after
//! About. The Sparkle side is native/Updates.swift (built by build.rs). macOS only: other platforms (Windows
//! later) get the stubs at the bottom and no menu items.

use tauri::AppHandle;

/// The appcast for the Macloving slug `climbos` (also the Sparkle key's Keychain account,
/// `generate_keys --account climbos`).
pub const FEED_URL: &str = "https://macloving.app/api/v1/apps/climbos/appcast.xml";

const CHECK_ID: &str = "check-for-updates";
const BETA_ID: &str = "get-beta-updates";

/// Release builds check for updates; development builds only with CLIMBOS_UPDATES=on. CLIMBOS_UPDATES=off turns
/// them off in a release build (launch checks).
pub fn wanted(release: bool, setting: Option<&str>) -> bool {
    match setting {
        Some("on") => true,
        Some("off") => false,
        _ => release,
    }
}

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::{c_char, CString};

    extern "C" {
        fn climbos_updates_start(feed_url: *const c_char) -> bool;
        fn climbos_updates_check();
        fn climbos_updates_can_check() -> bool;
        fn climbos_updates_set_beta(on: bool);
        fn climbos_updates_beta() -> bool;
    }

    pub fn start(feed_url: &str) -> bool {
        let url = CString::new(feed_url).expect("feed URL has no NUL");
        // SAFETY: the pointer is valid for the call; Swift copies the string.
        unsafe { climbos_updates_start(url.as_ptr()) }
    }
    pub fn check() {
        // SAFETY: no arguments; Swift runs it on the main thread.
        unsafe { climbos_updates_check() }
    }
    pub fn can_check() -> bool {
        // SAFETY: as above.
        unsafe { climbos_updates_can_check() }
    }
    pub fn set_beta(on: bool) {
        // SAFETY: writes one UserDefaults key.
        unsafe { climbos_updates_set_beta(on) }
    }
    pub fn beta() -> bool {
        // SAFETY: reads one UserDefaults key.
        unsafe { climbos_updates_beta() }
    }
}

/// Starts Sparkle (when wanted) and adds the update items to the app menu. Call from `setup` (main thread).
#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, MenuItemKind};

    let setting = std::env::var("CLIMBOS_UPDATES").ok();
    let running = wanted(!cfg!(debug_assertions), setting.as_deref()) && native::start(FEED_URL);

    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        let check = MenuItem::with_id(app, CHECK_ID, "Check for Updates…", running, None::<&str>)?;
        let beta = CheckMenuItem::with_id(app, BETA_ID, "Get Beta Updates", true, native::beta(), None::<&str>)?;
        // Right after About, like MaclovingCommands' CommandGroup(after: .appInfo).
        app_menu.insert(&check, 1)?;
        app_menu.insert(&beta, 2)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        CHECK_ID => {
            if native::can_check() {
                native::check();
            }
        }
        BETA_ID => {
            // The menu has already flipped the tick; save what it shows now.
            let on = app
                .menu()
                .and_then(|m| m.get(BETA_ID))
                .and_then(|item| item.as_check_menuitem().map(|c| c.is_checked().unwrap_or(false)))
                .unwrap_or(!native::beta());
            native::set_beta(on);
        }
        _ => {}
    });
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn install(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_builds_check_unless_turned_off() {
        assert!(wanted(true, None));
        assert!(!wanted(true, Some("off")));
        assert!(!wanted(false, None));
        assert!(wanted(false, Some("on")));
        assert!(wanted(true, Some("anything else")));
    }

    #[test]
    fn feed_is_the_slugs_macloving_appcast() {
        assert_eq!(FEED_URL, "https://macloving.app/api/v1/apps/climbos/appcast.xml");
    }
}
