//! The menu bar from data (docs/native-rust-plan.md section 5, item 2), after Folevi for Mac's MenuModel.swift.
//!
//! Every menu, item, shortcut and what it does is described once in [`menus`]; [`build`] turns it into the app's
//! menu and the tests below check it (ids and shortcuts unique, every page command known to the page). Three kinds of
//! item:
//!
//! - [`Action::Page`]: a command for the interface, sent to it as `Menu.command {id}`
//!   (apps/web/src/desktop/shell/desktop-commands.tsx). WKWebView hands a shortcut to the page first, so when the page
//!   has the same key itself it takes it and the menu only runs on a click.
//! - [`Action::App`]: done by the app (Quick Add, print, updates, Quit with the clean database shutdown).
//! - [`Action::System`]: AppKit's standard item (Cut, Undo, Hide, Full Screen…).
//!
//! The page tells the menu what it can do now with `Menu.setState {disabled, checked, sidebar, route}` ([`PageState`]),
//! so Go › Leads ticks on the Leads page and View › Hide Sidebar says Show when it's hidden.

use std::collections::HashSet;
use std::sync::Mutex;

use serde_json::Value;

/// The existing ids of updates.rs and lib.rs (their handlers keep working).
pub const CHECK_UPDATES_ID: &str = "check-for-updates";
pub const BETA_UPDATES_ID: &str = "get-beta-updates";
pub const QUIT_ID: &str = "climbos-quit";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum System {
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    CloseWindow,
    Minimize,
    Zoom,
    Fullscreen,
    BringAllToFront,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Page(&'static str),
    App(&'static str),
    System(System),
}

#[derive(Clone, Debug)]
pub struct Item {
    pub id: &'static str,
    pub title: &'static str,
    /// A Tauri accelerator ("CmdOrCtrl+Shift+E").
    pub key: Option<&'static str>,
    pub action: Action,
    /// Shown with a tick when the page says so (Go's pages, Appearance).
    pub check: bool,
    /// Needs the interface on screen (signed in); off on the sign-in screen.
    pub needs_interface: bool,
}

#[derive(Clone, Debug)]
pub enum Node {
    Item(Item),
    Separator,
    Submenu { id: &'static str, title: &'static str, nodes: Vec<Node> },
}

#[derive(Clone, Debug)]
pub struct MenuSpec {
    pub id: &'static str,
    pub title: &'static str,
    pub nodes: Vec<Node>,
}

fn page(id: &'static str, title: &'static str, key: Option<&'static str>) -> Node {
    Node::Item(Item { id, title, key, action: Action::Page(id), check: false, needs_interface: true })
}

fn go(id: &'static str, title: &'static str, key: Option<&'static str>) -> Node {
    Node::Item(Item { id, title, key, action: Action::Page(id), check: true, needs_interface: true })
}

fn app(id: &'static str, title: &'static str, key: Option<&'static str>) -> Node {
    Node::Item(Item { id, title, key, action: Action::App(id), check: false, needs_interface: false })
}

fn sys(id: &'static str, title: &'static str, system: System) -> Node {
    Node::Item(Item { id, title, key: None, action: Action::System(system), check: false, needs_interface: false })
}

/// The Go menu's pages, in the sidebar's order (apps/web/src/app/app/[slug]/nav-links.tsx, mirrored by GO_PATHS in
/// apps/web/src/lib/desktop/menu.ts): (command, title, path under /app/<workspace>, shortcut). ⌘1–⌘9 go to the
/// most-used pages, numbered in sidebar order; Overview, Leads and Outreach keep ⌘1–⌘3.
pub const GO_PAGES: [(&str, &str, &str, Option<&str>); 19] = [
    ("go.overview", "Overview", "", Some("CmdOrCtrl+1")),
    ("go.ask", "Ask climbOS", "/ask", None),
    // Grow
    ("go.leads", "Leads", "/leads", Some("CmdOrCtrl+2")),
    ("go.outreach", "Outreach", "/outreach", Some("CmdOrCtrl+3")),
    ("go.plan", "Growth Plan", "/plan", Some("CmdOrCtrl+4")),
    ("go.partners", "Partners", "/partners", None),
    ("go.ads", "Ads", "/ads", None),
    // Engage
    ("go.journeys", "Journeys", "/journeys", None),
    ("go.content", "Content", "/calendar", Some("CmdOrCtrl+5")),
    ("go.pages", "Landing Pages", "/pages", None),
    // Understand
    ("go.measure", "Measure", "/measure", Some("CmdOrCtrl+6")),
    ("go.money", "Money", "/money", None),
    ("go.forecast", "Forecast", "/forecast", None),
    ("go.insights", "Customer Insights", "/insights", None),
    ("go.experiments", "Experiments", "/experiments", None),
    // Workspace
    ("go.tasks", "My Tasks", "/tasks", Some("CmdOrCtrl+7")),
    ("go.approvals", "Approvals", "/approvals", Some("CmdOrCtrl+8")),
    ("go.notifications", "Notifications", "/notifications", Some("CmdOrCtrl+9")),
    ("go.trash", "Trash", "/trash", None),
];

/// The first page of each sidebar group after the first (Grow, Engage, Understand, Workspace): a separator goes
/// before each. Same as GO_GROUP_STARTS in apps/web/src/lib/desktop/menu.ts.
pub const GO_GROUP_STARTS: [&str; 4] = ["go.leads", "go.journeys", "go.measure", "go.tasks"];

/// Every menu of the menu bar. `dev`: climbOS Dev's Debug menu.
pub fn menus(dev: bool) -> Vec<MenuSpec> {
    let mut go_nodes = vec![page("go.back", "Back", Some("CmdOrCtrl+[")), page("go.forward", "Forward", Some("CmdOrCtrl+]")), Node::Separator];
    for (id, title, _, key) in GO_PAGES.iter() {
        // Groups as the sidebar has them: Overview and Ask, Grow, Engage, Understand, Workspace.
        if GO_GROUP_STARTS.contains(id) {
            go_nodes.push(Node::Separator);
        }
        go_nodes.push(go(id, title, *key));
    }
    let mut all = vec![
        MenuSpec {
            id: "app",
            title: "climbOS",
            nodes: vec![
                sys("app.about", "About climbOS", System::About),
                app(CHECK_UPDATES_ID, "Check for Updates…", None),
                Node::Item(Item { id: BETA_UPDATES_ID, title: "Get Beta Updates", key: None, action: Action::App(BETA_UPDATES_ID), check: true, needs_interface: false }),
                Node::Separator,
                page("app.settings", "Settings…", Some("CmdOrCtrl+,")),
                Node::Separator,
                sys("app.services", "Services", System::Services),
                Node::Separator,
                sys("app.hide", "Hide climbOS", System::Hide),
                sys("app.hide-others", "Hide Others", System::HideOthers),
                sys("app.show-all", "Show All", System::ShowAll),
                Node::Separator,
                app(QUIT_ID, "Quit climbOS", Some("CmdOrCtrl+Q")),
            ],
        },
        MenuSpec {
            id: "file",
            title: "File",
            nodes: vec![
                page("file.new-company", "New Company…", Some("CmdOrCtrl+N")),
                page("file.new-note", "New Note…", Some("CmdOrCtrl+Shift+N")),
                // Its shortcut is the global one from Settings (filled in by [`set_quick_add_key`]).
                app("file.quick-add", "Quick Add…", None),
                Node::Separator,
                page("file.import", "Import Leads…", None),
                page("file.export", "Export Leads…", Some("CmdOrCtrl+Shift+E")),
                Node::Separator,
                page("file.share", "Share…", None),
                Node::Separator,
                sys("file.close-window", "Close Window", System::CloseWindow),
                app("file.print", "Print…", Some("CmdOrCtrl+P")),
            ],
        },
        MenuSpec {
            id: "edit",
            title: "Edit",
            nodes: vec![
                sys("edit.undo", "Undo", System::Undo),
                sys("edit.redo", "Redo", System::Redo),
                Node::Separator,
                sys("edit.cut", "Cut", System::Cut),
                sys("edit.copy", "Copy", System::Copy),
                sys("edit.paste", "Paste", System::Paste),
                sys("edit.select-all", "Select All", System::SelectAll),
                Node::Separator,
                page("edit.find", "Find…", Some("CmdOrCtrl+F")),
                page("edit.search", "Search climbOS…", Some("CmdOrCtrl+K")),
            ],
        },
        MenuSpec {
            id: "view",
            title: "View",
            nodes: vec![
                page("view.sidebar", "Hide Sidebar", Some("CmdOrCtrl+Ctrl+S")),
                Node::Separator,
                Node::Submenu {
                    id: "view.appearance",
                    title: "Appearance",
                    nodes: vec![
                        go("view.appearance-light", "Light", None),
                        go("view.appearance-dark", "Dark", None),
                        go("view.appearance-system", "Match System", None),
                    ],
                },
                page("view.sync", "Sync Status", None),
                Node::Separator,
                sys("view.full-screen", "Enter Full Screen", System::Fullscreen),
            ],
        },
        MenuSpec { id: "go", title: "Go", nodes: go_nodes },
        MenuSpec {
            id: "window",
            title: "Window",
            nodes: vec![
                sys("window.minimize", "Minimize", System::Minimize),
                sys("window.zoom", "Zoom", System::Zoom),
                Node::Separator,
                sys("window.front", "Bring All to Front", System::BringAllToFront),
            ],
        },
        MenuSpec {
            id: "help",
            title: "Help",
            nodes: vec![
                page("help.ask", "Ask climbOS", Some("CmdOrCtrl+/")),
                app("help.website", "climbOS Website", None),
            ],
        },
    ];
    if dev {
        all.push(MenuSpec {
            id: "debug",
            title: "Debug",
            nodes: vec![app("debug.reload", "Reload Page", Some("CmdOrCtrl+Alt+R")), app("debug.data-folder", "Show Data Folder in Finder", None)],
        });
    }
    all
}

/// Every item in `nodes`, submenus included.
pub fn items(nodes: &[Node]) -> Vec<Item> {
    nodes
        .iter()
        .flat_map(|n| match n {
            Node::Item(i) => vec![i.clone()],
            Node::Submenu { nodes, .. } => items(nodes),
            Node::Separator => vec![],
        })
        .collect()
}

pub fn all_items(dev: bool) -> Vec<Item> {
    menus(dev).iter().flat_map(|m| items(&m.nodes)).collect()
}

/// The page commands (what desktop-commands.tsx handles).
pub fn page_commands(dev: bool) -> Vec<&'static str> {
    all_items(dev).into_iter().filter_map(|i| if let Action::Page(id) = i.action { Some(id) } else { None }).collect()
}

pub fn find(id: &str) -> Option<Item> {
    all_items(true).into_iter().find(|i| i.id == id)
}

/// What the page said it can do now (`Menu.setState`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PageState {
    pub disabled: HashSet<String>,
    pub checked: HashSet<String>,
    /// The sidebar is showing (None: the page has none).
    pub sidebar: Option<bool>,
    /// The Go item of the page on screen.
    pub route: Option<String>,
    /// The workspace on screen (Quick Add adds to it).
    pub workspace: Option<String>,
}

fn strings(v: Option<&Value>, max: usize) -> HashSet<String> {
    v.and_then(Value::as_array).map(|a| a.iter().take(max).filter_map(|s| s.as_str()).filter(|s| s.len() <= 60).map(str::to_string).collect()).unwrap_or_default()
}

/// Reads `Menu.setState`'s options, keeping only well-formed values.
pub fn parse_state(o: &Value) -> PageState {
    let slug = o.get("workspace").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 80 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    PageState {
        disabled: strings(o.get("disabled"), 200),
        checked: strings(o.get("checked"), 200),
        sidebar: o.get("sidebar").and_then(Value::as_bool),
        route: o.get("route").and_then(Value::as_str).filter(|r| r.len() <= 60).map(str::to_string),
        workspace: slug.map(str::to_string),
    }
}

/// An item's state for the page's state: (enabled, ticked, title).
pub fn item_state(item: &Item, state: &PageState, interface: bool) -> (bool, bool, &'static str) {
    let id = item.id;
    let enabled = match item.action {
        Action::Page(_) => interface && !state.disabled.contains(id),
        _ => true,
    };
    let ticked = state.checked.contains(id) || state.route.as_deref() == Some(id);
    let title = match id {
        "view.sidebar" if state.sidebar == Some(false) => "Show Sidebar",
        _ => item.title,
    };
    (enabled, ticked, title)
}

static STATE: Mutex<Option<PageState>> = Mutex::new(None);

// ── The app's menu ──────────────────────────────────────────────────────────────────────────────────────────────

use tauri::menu::{CheckMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Wry};

fn predefined(app: &AppHandle, system: System, title: &str) -> tauri::Result<PredefinedMenuItem<Wry>> {
    let t = Some(title);
    match system {
        System::About => PredefinedMenuItem::about(app, t, None),
        System::Services => PredefinedMenuItem::services(app, t),
        System::Hide => PredefinedMenuItem::hide(app, t),
        System::HideOthers => PredefinedMenuItem::hide_others(app, t),
        System::ShowAll => PredefinedMenuItem::show_all(app, t),
        System::Undo => PredefinedMenuItem::undo(app, t),
        System::Redo => PredefinedMenuItem::redo(app, t),
        System::Cut => PredefinedMenuItem::cut(app, t),
        System::Copy => PredefinedMenuItem::copy(app, t),
        System::Paste => PredefinedMenuItem::paste(app, t),
        System::SelectAll => PredefinedMenuItem::select_all(app, t),
        System::CloseWindow => PredefinedMenuItem::close_window(app, t),
        System::Minimize => PredefinedMenuItem::minimize(app, t),
        System::Zoom => PredefinedMenuItem::maximize(app, t),
        System::Fullscreen => PredefinedMenuItem::fullscreen(app, t),
        System::BringAllToFront => PredefinedMenuItem::bring_all_to_front(app, t),
    }
}

fn fill(app: &AppHandle, sub: &Submenu<Wry>, nodes: &[Node], beta: bool) -> tauri::Result<()> {
    for node in nodes {
        match node {
            Node::Separator => sub.append(&PredefinedMenuItem::separator(app)?)?,
            Node::Submenu { id, title, nodes } => {
                let inner = Submenu::with_id(app, *id, *title, true)?;
                fill(app, &inner, nodes, beta)?;
                sub.append(&inner)?;
            }
            Node::Item(i) => match i.action {
                Action::System(system) => sub.append(&predefined(app, system, i.title)?)?,
                _ if i.check => {
                    let on = i.id == BETA_UPDATES_ID && beta;
                    sub.append(&CheckMenuItem::with_id(app, i.id, i.title, !i.needs_interface, on, i.key)?)?
                }
                _ => sub.append(&MenuItem::with_id(app, i.id, i.title, !i.needs_interface, i.key)?)?,
            },
        }
    }
    Ok(())
}

/// Builds the menu bar from [`menus`] and sets it on the app. `beta`: Get Beta Updates starts ticked.
pub fn install(app: &AppHandle, dev: bool, beta: bool) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    let mut windows = None;
    let mut help = None;
    for spec in menus(dev) {
        let sub = Submenu::with_id(app, format!("menu.{}", spec.id), spec.title, true)?;
        fill(app, &sub, &spec.nodes, beta)?;
        menu.append(&sub)?;
        match spec.id {
            "window" => windows = Some(sub),
            "help" => help = Some(sub),
            _ => {}
        }
    }
    app.set_menu(menu)?;
    #[cfg(target_os = "macos")]
    {
        if let Some(w) = windows {
            w.set_as_windows_menu_for_nsapp()?;
        }
        if let Some(h) = help {
            h.set_as_help_menu_for_nsapp()?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (windows, help);
    Ok(())
}

/// The item `id` anywhere in the app's menu bar (Tauri's `Menu::get` looks at the top level only).
pub fn item(app: &AppHandle, id: &str) -> Option<MenuItemKind<Wry>> {
    fn search(items: Vec<MenuItemKind<Wry>>, id: &str) -> Option<MenuItemKind<Wry>> {
        for i in items {
            if i.id().as_ref() == id {
                return Some(i);
            }
            if let MenuItemKind::Submenu(s) = &i {
                if let Some(found) = s.items().ok().and_then(|inner| search(inner, id)) {
                    return Some(found);
                }
            }
        }
        None
    }
    search(app.menu()?.items().ok()?, id)
}

/// Applies the page's state to every page item (and remembers it). `interface`: the interface is on screen.
pub fn apply(app: &AppHandle, next: Option<PageState>, interface: bool) {
    let state = {
        let mut g = STATE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = next {
            *g = Some(n);
        }
        g.clone().unwrap_or_default()
    };
    for spec in all_items(true) {
        if !matches!(spec.action, Action::Page(_)) {
            continue;
        }
        let (enabled, ticked, title) = item_state(&spec, &state, interface);
        match item(app, spec.id) {
            Some(MenuItemKind::MenuItem(m)) => {
                let _ = m.set_enabled(enabled);
                if m.text().ok().as_deref() != Some(title) {
                    let _ = m.set_text(title);
                }
            }
            Some(MenuItemKind::Check(c)) => {
                let _ = c.set_enabled(enabled);
                let _ = c.set_checked(ticked);
            }
            _ => {}
        }
    }
}

/// Shows the global Quick Add shortcut beside File › Quick Add (None: no shortcut).
pub fn set_quick_add_key(app: &AppHandle, accelerator: Option<&str>) {
    if let Some(MenuItemKind::MenuItem(m)) = item(app, "file.quick-add") {
        let _ = m.set_accelerator(accelerator);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_and_shortcuts_are_unique() {
        let all = all_items(true);
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        for i in &all {
            assert!(ids.insert(i.id), "id {} twice", i.id);
            if let Some(k) = i.key {
                assert!(keys.insert(k), "shortcut {k} twice");
            }
        }
    }

    #[test]
    fn every_menu_is_there_and_quit_keeps_the_clean_shutdown() {
        let titles: Vec<_> = menus(false).iter().map(|m| m.title).collect();
        assert_eq!(titles, ["climbOS", "File", "Edit", "View", "Go", "Window", "Help"]);
        let quit = find(QUIT_ID).unwrap();
        assert_eq!(quit.action, Action::App(QUIT_ID));
        assert_eq!(quit.key, Some("CmdOrCtrl+Q"));
        assert!(find(CHECK_UPDATES_ID).is_some() && find(BETA_UPDATES_ID).unwrap().check);
        assert!(menus(false).iter().all(|m| m.id != "debug"));
    }

    #[test]
    fn every_page_command_is_handled_by_the_page() {
        // The page's list (apps/web/src/lib/desktop/menu.ts) names every command the menus send.
        let page = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/src/lib/desktop/menu.ts")).unwrap();
        for id in page_commands(true) {
            assert!(page.contains(&format!("\"{id}\"")), "the page doesn't handle {id}");
        }
        // And the Go pages match the sidebar's paths, in the same order, with the same groups.
        let mut last = 0;
        for (id, _, path, _) in GO_PAGES {
            let at = page.find(&format!("\"{id}\": \"{path}\"")).unwrap_or_else(|| panic!("{id} → {path}"));
            assert!(at > last, "{id} is out of the sidebar's order");
            last = at;
        }
        let starts = page.split("GO_GROUP_STARTS = [").nth(1).and_then(|x| x.split(']').next()).unwrap_or_default();
        let named: Vec<&str> = starts.split('"').skip(1).step_by(2).collect();
        assert_eq!(named, GO_GROUP_STARTS);
    }

    #[test]
    fn the_go_menu_is_grouped_like_the_sidebar_with_cmd_1_to_9_in_its_order() {
        let go = menus(false).into_iter().find(|m| m.id == "go").unwrap();
        // Back, Forward, then the pages: a separator before each group.
        let mut groups: Vec<Vec<&str>> = vec![vec![]];
        for n in go.nodes.iter().skip(3) {
            match n {
                Node::Separator => groups.push(vec![]),
                Node::Item(i) => groups.last_mut().unwrap().push(i.title),
                Node::Submenu { .. } => panic!("no submenus in Go"),
            }
        }
        assert_eq!(groups.iter().map(Vec::len).collect::<Vec<_>>(), [2, 5, 3, 5, 4]);
        assert_eq!(groups[1][0], "Leads");
        assert_eq!(groups[4], ["My Tasks", "Approvals", "Notifications", "Trash"]);
        // ⌘1–⌘9, each once, rising down the menu.
        let keys: Vec<&str> = GO_PAGES.iter().filter_map(|p| p.3).collect();
        assert_eq!(keys, (1..=9).map(|d| format!("CmdOrCtrl+{d}")).collect::<Vec<_>>());
        assert_eq!(find("go.overview").unwrap().key, Some("CmdOrCtrl+1"));
        assert_eq!(find("go.leads").unwrap().key, Some("CmdOrCtrl+2"));
        assert_eq!(find("go.outreach").unwrap().key, Some("CmdOrCtrl+3"));
    }

    #[test]
    fn the_page_state_enables_ticks_and_retitles() {
        let s = parse_state(&json!({ "disabled": ["file.export"], "checked": ["view.appearance-dark"], "sidebar": false, "route": "go.leads", "workspace": "acme" }));
        let leads = find("go.leads").unwrap();
        let export = find("file.export").unwrap();
        let sidebar = find("view.sidebar").unwrap();
        assert_eq!(item_state(&leads, &s, true), (true, true, "Leads"));
        assert!(!item_state(&export, &s, true).0);
        assert_eq!(item_state(&sidebar, &s, true).2, "Show Sidebar");
        assert!(item_state(&find("view.appearance-dark").unwrap(), &s, true).1);
        // On the sign-in screen page commands are off; the app's own items stay on.
        assert!(!item_state(&leads, &s, false).0);
        assert!(item_state(&find(QUIT_ID).unwrap(), &s, false).0);
        assert_eq!(s.workspace.as_deref(), Some("acme"));
        // Badly formed values are dropped.
        let bad = parse_state(&json!({ "workspace": "../x", "route": "x".repeat(100), "disabled": "all" }));
        assert_eq!(bad, PageState::default());
    }
}
