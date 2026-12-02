//! The import dialog's up-front space check (import-space.ts; the owner, 2026-12-02): from the file's size and its rows
//! (sampled), about how much the Directory grows on the Mac and how much temporary space the import needs at its
//! peak, against the free space of the disks it will use; a warning when they look short (with the working space
//! suggested), never a block.

use std::io::Read;
use std::path::Path;

use serde_json::{json, Value};

use climbos_directory::local::limits::{free_bytes, free_floor};
use climbos_directory::local::working_space::WorkingSpaceView;

use super::rpc::jnum;

/// Measured on Apollo-style CSVs (12M rows, 6.1 GB and 4M rows, 2.0 GB, 37 columns): the Directory grew by 0.18-0.23
/// of the file's size without its source rows, and 0.08-0.09 more with them; staging and spill files peaked at
/// 0.5-0.8. Rounded up, so a warning comes before a stop rather than after.
pub const FINAL_PER_BYTE: f64 = 0.25;
pub const SOURCE_PER_BYTE: f64 = 0.1;
pub const TEMP_PER_BYTE: f64 = 0.8;

/// import.ts: above this many rows or bytes an import keeps no copy of its source rows.
// TODO(native-directory): use the import slice's constants once it lands.
pub const HUGE_IMPORT_ROWS: f64 = 10_000_000.0;
pub const HUGE_IMPORT_BYTES: f64 = 5e9;

pub fn is_huge_import(rows: f64, bytes: f64) -> bool {
    rows > HUGE_IMPORT_ROWS || bytes > HUGE_IMPORT_BYTES
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImportSpaceCheck {
    pub bytes: f64,
    pub rows: f64,
    /// More than HUGE_IMPORT_ROWS rows or HUGE_IMPORT_BYTES: its source rows won't be kept.
    pub huge: bool,
    pub huge_rows: f64,
    pub huge_bytes: f64,
    /// About what the Directory grows by on the Mac.
    pub final_bytes: f64,
    /// About the most temporary space the import uses at once.
    pub temp_bytes: f64,
    /// Where the temporary files go: "working_space" (on another drive) or "mac".
    pub temp_on: &'static str,
    pub working_space: Option<String>,
    pub mac_free: Option<f64>,
    pub temp_free: Option<f64>,
    /// What each disk keeps free.
    pub floor: f64,
    /// The disks look short: the import may stop for space (it can still be started).
    pub short: bool,
    /// Plain words for the dialog.
    pub message: String,
}

impl ImportSpaceCheck {
    /// As the preview's `space` (whole numbers as JSON integers, as JavaScript wrote them).
    pub fn json(&self) -> Value {
        let opt = |x: Option<f64>| x.map(jnum).unwrap_or(Value::Null);
        json!({
            "bytes": jnum(self.bytes), "rows": jnum(self.rows), "huge": self.huge, "huge_rows": jnum(self.huge_rows), "huge_bytes": jnum(self.huge_bytes),
            "final_bytes": jnum(self.final_bytes), "temp_bytes": jnum(self.temp_bytes), "temp_on": self.temp_on, "working_space": self.working_space,
            "mac_free": opt(self.mac_free), "temp_free": opt(self.temp_free), "floor": jnum(self.floor), "short": self.short, "message": self.message,
        })
    }
}

/// About how many rows a text file has, from its first few MB (lines per byte), when nothing better is known.
pub fn sample_rows(path: &Path, bytes: f64) -> f64 {
    let want = bytes.clamp(0.0, 4.0 * 1024.0 * 1024.0) as usize;
    if want == 0 {
        return 0.0;
    }
    let Ok(f) = std::fs::File::open(path) else { return 0.0 };
    let mut buf = Vec::with_capacity(want);
    let n = f.take(want as u64).read_to_end(&mut buf).unwrap_or(0);
    let lines = buf[..n].iter().filter(|b| **b == b'\n').count() as f64;
    // The whole file: its lines (the last may have no line break) less the header; else lines per byte, scaled.
    if n as f64 >= bytes {
        let last = if n > 0 && buf[n - 1] != b'\n' { 1.0 } else { 0.0 };
        return (lines + last - 1.0).max(0.0);
    }
    ((lines - 1.0).max(1.0) / n as f64 * bytes).round()
}

fn gb(b: f64) -> String {
    if b < 1e10 { format!("{:.1} GB", b / 1e9) } else { format!("{:.0} GB", b / 1e9) }
}

fn finite(n: f64) -> Option<f64> {
    n.is_finite().then_some(n)
}

/// Math.round for byte counts.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub fn import_space_check(bytes: f64, rows: f64, directory_root: &Path, ws: Option<&WorkingSpaceView>) -> ImportSpaceCheck {
    let huge = is_huge_import(rows, bytes);
    let final_bytes = round(bytes * (FINAL_PER_BYTE + if huge { 0.0 } else { SOURCE_PER_BYTE }));
    let temp = round(bytes * TEMP_PER_BYTE);
    let floor = free_floor();
    let mac_free = finite(free_bytes(directory_root));
    let on_ws = ws.is_some_and(|w| w.available && w.path.is_some());
    let ws_path = if on_ws { ws.and_then(|w| w.path.clone()) } else { None };
    let temp_free = if on_ws { ws.and_then(|w| w.free) } else { mac_free };
    // On one disk the final data and the temporary files add up; on two, each disk has its own share.
    let mac_need = final_bytes + if on_ws { 0.0 } else { temp };
    let mac_short = mac_free.is_some_and(|f| f - floor < mac_need);
    let temp_short = on_ws && temp_free.is_some_and(|f| f - floor < temp);
    let short = mac_short || temp_short;
    let mut parts = vec![format!(
        "About {} more on this Mac when done, and up to {} of temporary files {} while it runs.",
        gb(final_bytes),
        gb(temp),
        if on_ws { format!("on the working space ({})", ws_path.clone().unwrap_or_default()) } else { "on this Mac".into() }
    )];
    if huge {
        parts.push(format!("This file is very large (more than {:.0}M rows or {}): climbOS won't keep a separate copy of its original rows.", HUGE_IMPORT_ROWS / 1e6, gb(HUGE_IMPORT_BYTES)));
    }
    if mac_short {
        parts.push(format!(
            "This Mac has {} free and always keeps {}: that looks short.{}",
            gb(mac_free.unwrap_or(0.0)),
            gb(floor),
            if on_ws { "" } else { " Choosing a working space on another drive (Settings) moves the temporary files there." }
        ));
    }
    if temp_short {
        parts.push(format!("The working space has {} free and keeps {}: that looks short.", gb(temp_free.unwrap_or(0.0)), gb(floor)));
    }
    if short {
        parts.push("You can still start it; if a disk gets down to its last 10 GB the import stops and says how much more it needed.".into());
    }
    ImportSpaceCheck {
        bytes,
        rows,
        huge,
        huge_rows: HUGE_IMPORT_ROWS,
        huge_bytes: HUGE_IMPORT_BYTES,
        final_bytes,
        temp_bytes: temp,
        temp_on: if on_ws { "working_space" } else { "mac" },
        working_space: ws_path,
        mac_free,
        temp_free,
        floor,
        short,
        message: parts.join(" "),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_one_disk_splits_two_warns_when_short_and_flags_very_large_files() {
        let root = std::env::temp_dir();
        let plenty = import_space_check(1e9, 1e6, &root, None);
        assert!(!plenty.huge);
        assert_eq!(plenty.temp_on, "mac");
        assert_eq!(plenty.final_bytes, 350_000_000.0);
        assert_eq!(plenty.temp_bytes, 800_000_000.0);
        assert!(plenty.message.starts_with("About 0.3 GB more on this Mac when done, and up to 0.8 GB of temporary files on this Mac while it runs."), "{}", plenty.message);
        let huge = import_space_check(20.8e9, 93_223_762.0, &root, None);
        assert!(huge.huge);
        assert!(huge.message.contains("This file is very large (more than 10M rows or 5.0 GB): climbOS won't keep a separate copy of its original rows"), "{}", huge.message);
        assert_eq!(huge.final_bytes, 5.2e9);
        let ws = WorkingSpaceView { path: Some("/Volumes/Big".into()), available: true, free: Some(1e9), note: None, mac_path: root.to_string_lossy().into(), mac_free: Some(1e12), floor: 10e9 };
        let on_drive = import_space_check(1e9, 1e6, &root, Some(&ws));
        assert_eq!((on_drive.temp_on, on_drive.working_space.as_deref(), on_drive.short), ("working_space", Some("/Volumes/Big"), true));
        assert!(on_drive.message.contains("The working space has 1.0 GB free and keeps 10 GB: that looks short. You can still start it"), "{}", on_drive.message);
        assert!(on_drive.message.contains("on the working space (/Volumes/Big)"));
        // Not available: back to the Mac.
        let gone = WorkingSpaceView { available: false, ..ws };
        assert_eq!(import_space_check(1e9, 1e6, &root, Some(&gone)).temp_on, "mac");
    }

    #[test]
    fn samples_rows_from_the_start_of_a_file() {
        let d = super::super::testing::Scratch::new("sample-rows");
        let f = d.0.join("a.csv");
        let lines: Vec<String> = std::iter::once("email,name".to_string()).chain((0..50).map(|i| format!("p{i}@x.io,P {i}"))).collect();
        std::fs::write(&f, lines.join("\n")).unwrap();
        let bytes = std::fs::metadata(&f).unwrap().len() as f64;
        assert_eq!(sample_rows(&f, bytes), 50.0);
        std::fs::write(&f, format!("{}\n", lines.join("\n"))).unwrap();
        assert_eq!(sample_rows(&f, bytes + 1.0), 50.0);
        // Only part of a larger file read: lines per byte, scaled.
        assert_eq!(sample_rows(&f, (bytes + 1.0) * 2.0), 100.0);
        assert_eq!(sample_rows(&f, 0.0), 0.0);
    }
}
