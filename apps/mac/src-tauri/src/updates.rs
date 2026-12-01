//! Sparkle updates from climbOS's own feed (`SUFeedURL` in src-tauri/Info.plist, an R2 bucket served at
//! updates.climbos.app), silent: Sparkle checks every 4 hours, downloads by itself and installs on quit or
//! relaunch. "Get Beta Updates" adds the beta channel; the app menu gets "Check for Updates…" and "Get Beta
//! Updates" after About. The Sparkle side is native/Updates.swift (built by build.rs). macOS only: other
//! platforms (Windows later) get the stubs at the bottom and no menu items.

use tauri::AppHandle;

/// The appcast Info.plist's `SUFeedURL` points at (kept here so a test catches the two drifting apart).
#[allow(dead_code)]
pub const FEED_URL: &str = "https://updates.climbos.app/appcast.xml";

const CHECK_ID: &str = "check-for-updates";
const BETA_ID: &str = "get-beta-updates";

/// The identifier local Dev builds get (scripts/build-local.mjs): their own data folder beside the installed app's.
pub const DEV_IDENTIFIER_SUFFIX: &str = ".dev";

pub fn is_dev_identifier(identifier: &str) -> bool {
    identifier.ends_with(DEV_IDENTIFIER_SUFFIX)
}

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
    extern "C" {
        fn climbos_updates_start() -> bool;
        fn climbos_updates_check();
        fn climbos_updates_can_check() -> bool;
        fn climbos_updates_set_beta(on: bool);
        fn climbos_updates_beta() -> bool;
    }

    pub fn start() -> bool {
        // SAFETY: no arguments; Swift runs it on the main thread and reads the feed from Info.plist.
        unsafe { climbos_updates_start() }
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
    // Dev builds (build-local.mjs, their own identifier and data folder) never update themselves into a release.
    let release = !cfg!(debug_assertions) && !is_dev_identifier(&app.config().identifier);
    let running = wanted(release, setting.as_deref()) && native::start();

    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        let check = MenuItem::with_id(app, CHECK_ID, "Check for Updates…", running, None::<&str>)?;
        let beta = CheckMenuItem::with_id(app, BETA_ID, "Get Beta Updates", true, native::beta(), None::<&str>)?;
        // Right after About.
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
    fn dev_builds_are_told_apart_by_identifier() {
        assert!(is_dev_identifier("app.climbos.climbOS.dev"));
        assert!(!is_dev_identifier("app.climbos.climbOS"));
    }

    #[test]
    fn feed_is_climbos_own_appcast_in_info_plist() {
        assert_eq!(FEED_URL, "https://updates.climbos.app/appcast.xml");
        let plist = include_str!("../Info.plist");
        assert!(plist.contains(&format!("<key>SUFeedURL</key>\n  <string>{FEED_URL}</string>")));
        for key in ["SUEnableAutomaticChecks", "SUAutomaticallyUpdate", "SUAllowsAutomaticUpdates"] {
            assert!(plist.contains(&format!("<key>{key}</key>\n  <true/>")), "{key} isn't on");
        }
    }
}
