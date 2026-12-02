//! What the computer can afford: its memory tier, memory pressure and battery,
//! so model work pauses on battery below 20% and under memory pressure.

use serde::Serialize;

/// Memory tiers (docs/mac-architecture-plan.md 2b): the ceiling on which language model a Mac may load. 8 GB Macs get
/// embeddings and GLiNER only, 16 GB up to a ~2B model, 24 GB up to a ~9B model, 32 GB or more up to the ~35B
/// mixture-of-experts model. Which model a feature uses below the ceiling is the engine's choice (smallest that passes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Tier {
    #[serde(rename = "8gb")]
    Small,
    #[serde(rename = "16gb")]
    Medium,
    #[serde(rename = "24gb")]
    Large,
    #[serde(rename = "32gb")]
    XLarge,
}

pub fn tier_for(total_bytes: u64) -> Tier {
    let gib = total_bytes as f64 / (1u64 << 30) as f64;
    if gib < 12.0 {
        Tier::Small
    } else if gib < 20.0 {
        Tier::Medium
    } else if gib < 30.0 {
        Tier::Large
    } else {
        Tier::XLarge
    }
}

/// `CLIMBOS_MODELS_TIER=8gb|16gb|24gb|32gb` pretends to be a smaller (or larger) Mac, for testing the tiers.
pub fn tier() -> Tier {
    match std::env::var("CLIMBOS_MODELS_TIER").as_deref() {
        Ok("8gb") => Tier::Small,
        Ok("16gb") => Tier::Medium,
        Ok("24gb") => Tier::Large,
        Ok("32gb") => Tier::XLarge,
        _ => tier_for(total_memory()),
    }
}

#[cfg(target_os = "macos")]
fn sysctl_u64(name: &str) -> Option<u64> {
    let cname = std::ffi::CString::new(name).ok()?;
    let mut value: u64 = 0;
    let mut size = std::mem::size_of::<u64>();
    // SAFETY: value is a u64 buffer of `size` bytes; the name is NUL-terminated.
    let rc = unsafe { libc::sysctlbyname(cname.as_ptr(), (&mut value as *mut u64).cast(), &mut size, std::ptr::null_mut(), 0) };
    if rc != 0 {
        return None;
    }
    // Some keys are 32-bit: only the low bytes were written.
    Some(if size == 4 { value & 0xffff_ffff } else { value })
}

/// The Mac's chip, as macOS names it ("Apple M5 Pro"), for Admin › Local AI models.
pub fn chip() -> Option<String> {
    let cname = std::ffi::CString::new("machdep.cpu.brand_string").ok()?;
    let mut buf = vec![0u8; 128];
    let mut size = buf.len();
    // SAFETY: buf is `size` bytes long; the name is NUL-terminated.
    let rc = unsafe { libc::sysctlbyname(cname.as_ptr(), buf.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) };
    if rc != 0 || size == 0 {
        return None;
    }
    let s = String::from_utf8_lossy(&buf[..size]).trim_end_matches('\0').trim().to_string();
    (!s.is_empty()).then_some(s)
}

pub fn total_memory() -> u64 {
    #[cfg(target_os = "macos")]
    {
        sysctl_u64("hw.memsize").unwrap_or(8 << 30)
    }
    #[cfg(not(target_os = "macos"))]
    {
        8 << 30
    }
}

/// Memory macOS could hand out now without paging: the share of memory it reports as available
/// (`kern.memorystatus_level`, what `memory_pressure` prints as "System-wide memory free percentage") of the total.
pub fn available_memory() -> u64 {
    #[cfg(target_os = "macos")]
    {
        let percent = sysctl_u64("kern.memorystatus_level").unwrap_or(50).min(100);
        total_memory() / 100 * percent
    }
    #[cfg(not(target_os = "macos"))]
    {
        total_memory() / 2
    }
}

/// "normal", "warning" or "critical" (macOS's memory pressure level).
/// Hands memory the allocator holds but no longer uses back to macOS (malloc_zone_pressure_relief on every zone).
/// Freed small allocations otherwise stay in the process footprint: after a model or a value store is let go, the
/// shell kept ~450 MB of freed tokenizer and hash memory (the 1.2.03 release check). Returns the bytes released.
pub fn release_free_memory() -> usize {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut std::ffi::c_void, goal: usize) -> usize;
        }
        // SAFETY: a null zone means every zone, a goal of 0 means as much as possible; documented in malloc/malloc.h.
        unsafe { malloc_zone_pressure_relief(std::ptr::null_mut(), 0) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

pub fn memory_pressure() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        match sysctl_u64("kern.memorystatus_vm_pressure_level") {
            Some(4) => "critical",
            Some(2) => "warning",
            _ => "normal",
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        "normal"
    }
}

/// Peak memory of this process so far, in bytes.
pub fn peak_rss() -> u64 {
    #[cfg(unix)]
    {
        // SAFETY: getrusage fills the struct it is given.
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        if unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) } != 0 {
            return 0;
        }
        // Bytes on macOS, kilobytes elsewhere.
        let v = usage.ru_maxrss as u64;
        if cfg!(target_os = "macos") {
            v
        } else {
            v * 1024
        }
    }
    #[cfg(not(unix))]
    {
        0
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Power {
    pub on_battery: bool,
    pub battery_percent: Option<u8>,
}

/// From `pmset -g batt`: "Now drawing from 'Battery Power'" … "\t-InternalBattery-0 (id=…)\t83%; discharging; …".
pub fn parse_pmset(out: &str) -> Power {
    let on_battery = out.contains("'Battery Power'");
    let battery_percent = out
        .split(|c: char| c.is_whitespace() || c == ';')
        .find_map(|w| w.strip_suffix('%').and_then(|n| n.parse::<u8>().ok()));
    Power { on_battery, battery_percent }
}

pub fn power() -> Power {
    #[cfg(target_os = "macos")]
    {
        match std::process::Command::new("/usr/bin/pmset").args(["-g", "batt"]).output() {
            Ok(o) => parse_pmset(&String::from_utf8_lossy(&o.stdout)),
            Err(_) => Power { on_battery: false, battery_percent: None },
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Power { on_battery: false, battery_percent: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiers_follow_total_memory() {
        assert_eq!(tier_for(8 << 30), Tier::Small);
        assert_eq!(tier_for(16 << 30), Tier::Medium);
        assert_eq!(tier_for(18 << 30), Tier::Medium);
        assert_eq!(tier_for(24 << 30), Tier::Large);
        assert_eq!(tier_for(32 << 30), Tier::XLarge);
        assert_eq!(tier_for(36 << 30), Tier::XLarge);
        assert_eq!(tier_for(48 << 30), Tier::XLarge);
    }

    #[test]
    fn reads_pmset() {
        let batt = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4653155)\t17%; discharging; 1:02 remaining present: true\n";
        assert_eq!(parse_pmset(batt), Power { on_battery: true, battery_percent: Some(17) });
        let ac = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t100%; charged; 0:00 remaining present: true\n";
        assert_eq!(parse_pmset(ac), Power { on_battery: false, battery_percent: Some(100) });
        assert_eq!(parse_pmset("Now drawing from 'AC Power'\n"), Power { on_battery: false, battery_percent: None });
    }

    #[test]
    fn this_mac_has_memory() {
        assert!(total_memory() >= 4 << 30);
        assert!(available_memory() > 0 && available_memory() <= total_memory());
        assert!(["normal", "warning", "critical"].contains(&memory_pressure()));
    }
}
