//! Updates on the Mac come from Sparkle (native/Updates.swift), climbOS's own appcast on R2
//! (`https://updates.climbos.app/appcast.xml`, Info.plist `SUFeedURL`, EdDSA-signed): automatic checks every 4 hours,
//! silent download, installed when climbOS quits or relaunches; "Check for Updates…" shows Sparkle's window. The
//! owner chose Sparkle again on 2026-12-02 (1.2.00-1.2.05 used Tauri's updater by default).
//!
//! Tauri's updater stays as the fallback, and for Windows later: `https://updates.climbos.app/tauri/latest.json`
//! (stable) or `…/tauri/beta.json` ("Get Beta Updates"), a signed `.app.tar.gz` (minisign, public key in
//! tauri.conf.json `plugins.updater.pubkey`, version bound into the signature); checks a minute after launch and then
//! daily, downloads and verifies without asking, asks once whether to relaunch ("Later" installs it at quit). It runs
//! when Sparkle can't start, or when asked for (`defaults write <identifier> climbos.updater tauri`, or
//! CLIMBOS_UPDATER=tauri). release.mjs keeps publishing both feeds. The app menu has "Check for Updates…" and
//! "Get Beta Updates" after About.
//!
//! Dev builds (identifier `.dev`, scripts/build-local.mjs) never update.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The Tauri updater's feeds (release.mjs writes both; beta.json also carries the newest stable release).
pub const FEED_URL: &str = "https://updates.climbos.app/tauri/latest.json";
pub const BETA_FEED_URL: &str = "https://updates.climbos.app/tauri/beta.json";
/// The Sparkle appcast (Info.plist `SUFeedURL`), the Mac's updates.
#[allow(dead_code)]
pub const SPARKLE_FEED_URL: &str = "https://updates.climbos.app/appcast.xml";

const CHECK_ID: &str = "check-for-updates";
const BETA_ID: &str = "get-beta-updates";
/// The first check waits a minute so it never competes with launch.
const FIRST_CHECK: Duration = Duration::from_secs(60);
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// Saved in UserDefaults under the key Sparkle's "Get Beta Updates" used, so the choice carries over.
const BETA_KEY: &str = "climbos.betaUpdates";
const UPDATER_KEY: &str = "climbos.updater";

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

/// Which updater runs: Sparkle on the Mac, unless Tauri's is asked for (environment first, then UserDefaults); Tauri's
/// elsewhere.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Which {
    Tauri,
    Sparkle,
}

pub fn which(env: Option<&str>, defaults: Option<&str>) -> Which {
    match env.or(defaults) {
        Some(v) if v.eq_ignore_ascii_case("tauri") => Which::Tauri,
        _ if cfg!(target_os = "macos") => Which::Sparkle,
        _ => Which::Tauri,
    }
}

pub fn feed_url(beta: bool) -> &'static str {
    if beta {
        BETA_FEED_URL
    } else {
        FEED_URL
    }
}

/// An update downloaded and verified, waiting to be installed (on "Relaunch Now" or at quit).
struct Ready {
    update: Update,
    file: PathBuf,
}

#[derive(Default)]
struct State {
    ready: Mutex<Option<Ready>>,
    /// One check at a time (the daily one and the menu's).
    busy: Mutex<bool>,
}

#[cfg(target_os = "macos")]
mod defaults {
    use objc2_foundation::{NSString, NSUserDefaults};

    pub fn get_bool(key: &str) -> bool {
        NSUserDefaults::standardUserDefaults().boolForKey(&NSString::from_str(key))
    }
    pub fn set_bool(key: &str, on: bool) {
        NSUserDefaults::standardUserDefaults().setBool_forKey(on, &NSString::from_str(key));
    }
    pub fn get_string(key: &str) -> Option<String> {
        NSUserDefaults::standardUserDefaults().stringForKey(&NSString::from_str(key)).map(|s| s.to_string())
    }
}

#[cfg(not(target_os = "macos"))]
mod defaults {
    // Windows (stage 6) keeps these in the app's config folder; until then nothing is saved.
    pub fn get_bool(_key: &str) -> bool {
        false
    }
    pub fn set_bool(_key: &str, _on: bool) {}
    pub fn get_string(_key: &str) -> Option<String> {
        None
    }
}

/// Sparkle (native/Updates.swift), the Mac's updater.
#[cfg(target_os = "macos")]
mod sparkle {
    extern "C" {
        fn climbos_updates_start() -> bool;
        fn climbos_updates_check();
        fn climbos_updates_can_check() -> bool;
    }
    pub fn start() -> bool {
        // SAFETY: no arguments; Swift runs it on the main thread and reads the feed from Info.plist.
        unsafe { climbos_updates_start() }
    }
    pub fn check() {
        // SAFETY: no arguments; Swift hops to the main thread itself.
        unsafe {
            if climbos_updates_can_check() {
                climbos_updates_check()
            }
        }
    }
}

/// Whether Get Beta Updates is ticked (the menu bar starts with it).
pub fn beta() -> bool {
    defaults::get_bool(BETA_KEY)
}

/// Starts the updater (when wanted) and adds the update items to the app menu. Call from `setup` (main thread).
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, MenuItemKind};

    let setting = std::env::var("CLIMBOS_UPDATES").ok();
    // Dev builds (build-local.mjs, their own identifier and data folder) never update themselves into a release.
    let release = !cfg!(debug_assertions) && !is_dev_identifier(&app.config().identifier);
    let on = wanted(release, setting.as_deref());
    #[allow(unused_mut)] // reassigned only on the Mac
    let mut updater = which(std::env::var("CLIMBOS_UPDATER").ok().as_deref(), defaults::get_string(UPDATER_KEY).as_deref());
    app.manage(State::default());

    // Sparkle that can't start (no feed or key in Info.plist): Tauri's updater instead, so updates never just stop.
    #[cfg(target_os = "macos")]
    if on && updater == Which::Sparkle && !sparkle::start() {
        eprintln!("Updates: Sparkle didn't start; using Tauri's updater");
        updater = Which::Tauri;
    }
    let running = on;

    // The menu bar is built from data (desktop/menu.rs) with these two items in it; without it, the default menu gets them.
    if let Some(MenuItemKind::MenuItem(check)) = crate::desktop::menu::item(app, CHECK_ID) {
        check.set_enabled(running)?;
        if let Some(MenuItemKind::Check(item)) = crate::desktop::menu::item(app, BETA_ID) {
            item.set_checked(beta())?;
        }
    } else {
        let menu = Menu::default(app)?;
        if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
            let check = MenuItem::with_id(app, CHECK_ID, "Check for Updates…", running, None::<&str>)?;
            let beta_item = CheckMenuItem::with_id(app, BETA_ID, "Get Beta Updates", true, beta(), None::<&str>)?;
            // Right after About.
            app_menu.insert(&check, 1)?;
            app_menu.insert(&beta_item, 2)?;
        }
        app.set_menu(menu)?;
    }
    app.on_menu_event(move |app, event| match event.id().as_ref() {
        CHECK_ID => {
            #[cfg(target_os = "macos")]
            if updater == Which::Sparkle {
                sparkle::check();
                return;
            }
            let app = app.clone();
            tauri::async_runtime::spawn(async move { check(&app, true).await });
        }
        BETA_ID => {
            // The menu has already flipped the tick; save what it shows now.
            // (The item sits in the app menu, not at the top level: found anywhere in the menu bar.)
            let on = crate::desktop::menu::item(app, BETA_ID)
                .and_then(|item| item.as_check_menuitem().map(|c| c.is_checked().unwrap_or(false)))
                .unwrap_or(!beta());
            defaults::set_bool(BETA_KEY, on);
        }
        _ => {}
    });

    if running && updater == Which::Tauri {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FIRST_CHECK).await;
            loop {
                check(&app, false).await;
                tokio::time::sleep(EVERY).await;
            }
        });
    }
    Ok(())
}

fn note(app: &AppHandle, title: &str, message: String, kind: MessageDialogKind) {
    app.dialog().message(message).title(title).kind(kind).show(|_| {});
}

/// One check: download and verify a newer version, then ask to relaunch. `asked` (the menu) also says when there's
/// nothing new or the check failed; the daily check stays silent and logs.
async fn check(app: &AppHandle, asked: bool) {
    let state = app.state::<State>();
    {
        let mut busy = state.busy.lock().unwrap();
        if *busy {
            return;
        }
        *busy = true;
    }
    let result = check_inner(app, asked).await;
    *state.busy.lock().unwrap() = false;
    if let Err(e) = result {
        eprintln!("Updates: {e}");
        if asked {
            note(app, "Couldn't check for updates", format!("climbOS couldn't check for updates: {e}"), MessageDialogKind::Warning);
        }
    }
}

async fn check_inner(app: &AppHandle, asked: bool) -> Result<(), String> {
    let state = app.state::<State>();
    let waiting = state.ready.lock().unwrap().as_ref().map(|r| r.update.version.clone());
    if let Some(version) = waiting {
        // Already downloaded: the menu asks again; the daily check leaves it for quit.
        if asked {
            ask_to_relaunch(app, version);
        }
        return Ok(());
    }
    let url = feed_url(beta()).parse().map_err(|e| format!("{e}"))?;
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(30 * 60))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        if asked {
            let version = app.package_info().version.to_string();
            note(app, "You're up to date", format!("climbOS {version} is the newest version."), MessageDialogKind::Info);
        }
        return Ok(());
    };
    eprintln!("Updates: downloading climbOS {}", update.version);
    // download() verifies the signature (and the version signed into it) before returning the bytes.
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("climbOS-{}.app.tar.gz", update.version));
    std::fs::write(&file, &bytes).map_err(|e| e.to_string())?;
    drop(bytes);
    let version = update.version.clone();
    *state.ready.lock().unwrap() = Some(Ready { update, file });
    ask_to_relaunch(app, version);
    Ok(())
}

fn ask_to_relaunch(app: &AppHandle, version: String) {
    let handle = app.clone();
    app.dialog()
        .message(format!("climbOS {version} is ready. Relaunch now to start using it, or it's installed when you quit climbOS."))
        .title("A new version of climbOS is ready")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Relaunch Now".into(), "Later".into()))
        .show(move |now| {
            if now {
                match install_ready(&handle) {
                    // Quits like Cmd-Q (the engine stops, lib.rs RunEvent::Exit), then opens the new version.
                    Ok(true) => handle.request_restart(),
                    Ok(false) => {}
                    Err(e) => note(&handle, "Couldn't install the update", format!("climbOS couldn't install the update: {e}"), MessageDialogKind::Warning),
                }
            }
        });
}

/// Installs a downloaded update in place of this app (true when one was installed). Called on "Relaunch Now" and
/// when climbOS quits (lib.rs, RunEvent::Exit).
pub fn install_ready(app: &AppHandle) -> Result<bool, String> {
    let Some(state) = app.try_state::<State>() else { return Ok(false) };
    let Some(ready) = state.ready.lock().unwrap().take() else { return Ok(false) };
    let bytes = std::fs::read(&ready.file).map_err(|e| e.to_string())?;
    // install() verifies the bytes again before replacing the app.
    let result = ready.update.install(&bytes).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&ready.file);
    result.map(|_| true)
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
    fn sparkle_on_the_mac_unless_tauri_is_asked_for() {
        assert_eq!(which(None, None), Which::Sparkle);
        assert_eq!(which(Some("sparkle"), None), Which::Sparkle);
        assert_eq!(which(None, Some("Tauri")), Which::Tauri);
        assert_eq!(which(Some("tauri"), Some("sparkle")), Which::Tauri);
        assert_eq!(which(Some("sparkle"), Some("tauri")), Which::Sparkle);
    }

    #[test]
    fn feeds_are_climbos_own() {
        assert_eq!(feed_url(false), "https://updates.climbos.app/tauri/latest.json");
        assert_eq!(feed_url(true), "https://updates.climbos.app/tauri/beta.json");
    }

    #[test]
    fn config_has_the_updater_key_and_binds_versions() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        let pubkey = updater["pubkey"].as_str().unwrap_or("");
        assert!(pubkey.len() > 100, "no updater public key in tauri.conf.json");
        assert_eq!(updater["requireSignedVersion"], serde_json::Value::Bool(true));
    }

    #[test]
    fn sparkle_feed_and_key_are_in_info_plist() {
        let plist = include_str!("../Info.plist");
        assert!(plist.contains(&format!("<key>SUFeedURL</key>\n  <string>{SPARKLE_FEED_URL}</string>")));
        assert!(plist.contains("<key>SUPublicEDKey</key>"));
        assert!(plist.contains("<key>SUAutomaticallyUpdate</key>\n  <true/>"));
    }
}
