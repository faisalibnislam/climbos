//! Generated from packages/design-tokens/src/tokens.json by `pnpm --filter @climbos/design-tokens build`. Don't edit by hand.
//!
//! The values the Mac app draws natively (window background, quick-add panel); the whole palette is here so native
//! pieces never copy a colour by hand.
#![allow(dead_code)]

pub const BRAND_GREEN: &str = "#698f35";
pub const SHELL_LIGHT: &str = "#f2f2f0";
pub const SIDEBAR_LIGHT: &str = "#f7f7f5";
pub const SURFACE_LIGHT: &str = "#ffffff";
pub const SURFACE_2_LIGHT: &str = "#fafaf8";
pub const LIME_LIGHT: &str = "#c3ef88";
pub const LIME_HOVER_LIGHT: &str = "#b3e273";
pub const LIME_INK_LIGHT: &str = "#1e2719";
pub const LIME_SOFT_LIGHT: &str = "#eef9dd";
pub const LEAF_LIGHT: &str = "#94c256";
pub const PINE_LIGHT: &str = "#2f3c29";
pub const SAGE_LIGHT: &str = "#4d6043";
pub const SAGE_SOFT_LIGHT: &str = "#f0f3ec";
pub const AMBER_LIGHT: &str = "#725506";
pub const AMBER_SOFT_LIGHT: &str = "#fbf0c4";
pub const RED_LIGHT: &str = "#a12f4b";
pub const RED_SOFT_LIGHT: &str = "#fbe1e6";
pub const BLUE_LIGHT: &str = "#2f6670";
pub const BLUE_SOFT_LIGHT: &str = "#e8f2f3";
pub const SHELL_DARK: &str = "#0f110e";
pub const SIDEBAR_DARK: &str = "#131611";
pub const SURFACE_DARK: &str = "#171a15";
pub const SURFACE_2_DARK: &str = "#1c2019";
pub const LIME_SOFT_DARK: &str = "#26331a";
pub const LEAF_DARK: &str = "#a2d462";
pub const PINE_DARK: &str = "#e3f7c4";
pub const SAGE_DARK: &str = "#b3e273";
pub const SAGE_SOFT_DARK: &str = "#1f2719";
pub const AMBER_DARK: &str = "#f2cf6f";
pub const AMBER_SOFT_DARK: &str = "#3a2f0f";
pub const RED_DARK: &str = "#f19aac";
pub const RED_SOFT_DARK: &str = "#3c1a22";
pub const BLUE_DARK: &str = "#9fd2d8";
pub const BLUE_SOFT_DARK: &str = "#16292c";

/// Where the window buttons sit until the page reports its own spot (CSS px from the window's top left).
pub const WINDOW_BUTTONS: (f64, f64, f64) = (16.0, 12.0, 20.0);
/// The quick-add panel: width, smallest and largest height (points).
pub const QUICK_ADD: (f64, f64, f64) = (560.0, 56.0, 520.0);

/// `#rrggbb` as its three channels.
pub fn rgb(hex: &str) -> (u8, u8, u8) {
    let n = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0);
    ((n >> 16) as u8, (n >> 8) as u8, n as u8)
}
