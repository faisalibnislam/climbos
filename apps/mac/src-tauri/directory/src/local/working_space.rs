//! "Working space for big imports" (src/engine/directory/working-space.ts; the owner, 2026-12-02): a folder on
//! another drive where big imports put their temporary, spill and staging files; the Directory itself stays on the
//! Mac. Kept per Mac in <directory>/working-space.json (never synced: another Mac's drives aren't this one's). When
//! the drive is unplugged or read-only, imports work on the Mac and say so.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value};

use super::limits::{free_bytes, free_floor};

/// What Admin › Directory shows (the RPC's answer).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct WorkingSpaceView {
    /// The chosen folder, or None for the Mac.
    pub path: Option<String>,
    /// The chosen folder can be written to now.
    pub available: bool,
    /// Free space on it (bytes), None when it can't be read.
    pub free: Option<f64>,
    /// Why it isn't used, in plain words (None when it is, or when none is set).
    pub note: Option<String>,
    /// The Directory's own folder on the Mac and its free space.
    pub mac_path: String,
    pub mac_free: Option<f64>,
    /// What every disk keeps free (bytes).
    pub floor: f64,
}

/// Where a job's working files go: `root` (a working space, or the Directory's folder), and a note when it fell back.
#[derive(Clone, Debug, PartialEq)]
pub struct WorkPlace {
    pub root: PathBuf,
    pub on_working_space: bool,
    pub note: Option<String>,
}

fn finite(n: f64) -> Option<f64> {
    n.is_finite().then_some(n)
}

pub struct WorkingSpace {
    directory_root: PathBuf,
    file: PathBuf,
}

impl WorkingSpace {
    pub fn new(directory_root: &Path) -> WorkingSpace {
        WorkingSpace { directory_root: directory_root.to_path_buf(), file: directory_root.join("working-space.json") }
    }

    /// The chosen folder, or None.
    pub fn get(&self) -> Option<String> {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&self.file).ok()?).ok()?;
        v.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()).map(str::to_string)
    }

    /// Chooses a folder (checked first: it must exist and be writable), or goes back to the Mac with None.
    pub fn set(&self, path: Option<&str>) -> Result<WorkingSpaceView, String> {
        let Some(path) = path else {
            let _ = std::fs::remove_file(&self.file);
            return Ok(self.view());
        };
        if let Some(why) = unusable(path) {
            return Err(why);
        }
        let tmp = PathBuf::from(format!("{}.tmp", self.file.display()));
        let text = serde_json::to_string_pretty(&json!({ "path": path, "set_at": super::store::iso_now() })).unwrap_or_default();
        std::fs::write(&tmp, text).map_err(|e| format!("Couldn't save the working space: {e}."))?;
        std::fs::rename(&tmp, &self.file).map_err(|e| format!("Couldn't save the working space: {e}."))?;
        Ok(self.view())
    }

    pub fn view(&self) -> WorkingSpaceView {
        let path = self.get();
        let why = path.as_deref().and_then(unusable);
        WorkingSpaceView {
            available: path.is_some() && why.is_none(),
            free: match (&path, &why) {
                (Some(p), None) => finite(free_bytes(Path::new(p))),
                _ => None,
            },
            note: why.map(|w| format!("{w} Big imports work on this Mac until it's back.")),
            path,
            mac_path: self.directory_root.to_string_lossy().into_owned(),
            mac_free: finite(free_bytes(&self.directory_root)),
            floor: free_floor(),
        }
    }

    /// Checked before each job: the working space's climbos-work folder when usable, else the Directory's folder
    /// with a note.
    pub fn place(&self) -> WorkPlace {
        let Some(path) = self.get() else {
            return WorkPlace { root: self.directory_root.clone(), on_working_space: false, note: None };
        };
        if let Some(why) = unusable(&path) {
            return WorkPlace { root: self.directory_root.clone(), on_working_space: false, note: Some(format!("{why} This import works on this Mac instead.")) };
        }
        let root = Path::new(&path).join("climbos-work");
        let _ = std::fs::create_dir_all(&root);
        WorkPlace { root, on_working_space: true, note: None }
    }
}

/// Why a folder can't be the working space (missing, not a folder, read-only), or None when it can.
pub fn unusable(path: &str) -> Option<String> {
    if !path.starts_with('/') {
        return Some("Choose a folder on a drive (a full path).".into());
    }
    let p = Path::new(path);
    if !p.exists() {
        return Some(format!("The working space {path} isn't there (is the drive plugged in?)."));
    }
    let read_only = || Some(format!("climbOS can't write to the working space {path} (it may be read-only)."));
    match std::fs::metadata(p) {
        Ok(m) if !m.is_dir() => return Some(format!("The working space {path} isn't a folder.")),
        Ok(_) => {}
        Err(_) => return read_only(),
    }
    let probe = p.join(format!(".climbos-probe-{}", std::process::id()));
    if std::fs::write(&probe, "").is_err() {
        return read_only();
    }
    let _ = std::fs::remove_file(&probe);
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn chosen_kept_reset_and_falls_back_to_the_mac_with_a_plain_note() {
        let tmp = std::env::temp_dir().join(format!("climbos-ws-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (root, picked) = (tmp.join("directory"), tmp.join("picked"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&picked).unwrap();
        let ws = WorkingSpace::new(&root);
        assert_eq!(ws.place(), WorkPlace { root: root.clone(), on_working_space: false, note: None });

        let v = ws.set(Some(picked.to_str().unwrap())).unwrap();
        assert_eq!((v.path.as_deref(), v.available, v.mac_path.as_str(), v.floor), (picked.to_str(), true, root.to_str().unwrap(), 10e9));
        assert!(v.free.unwrap() > 0.0 && v.mac_free.unwrap() > 0.0);
        assert!(root.join("working-space.json").exists());
        let p = ws.place();
        assert!(p.on_working_space && p.root == picked.join("climbos-work") && p.root.is_dir());

        let nowhere = tmp.join("nowhere");
        assert!(ws.set(Some(nowhere.to_str().unwrap())).unwrap_err().contains("isn't there"));
        assert!(ws.set(Some("relative/folder")).unwrap_err().contains("a full path"));
        std::fs::write(tmp.join("file"), "").unwrap();
        assert!(ws.set(Some(tmp.join("file").to_str().unwrap())).unwrap_err().contains("isn't a folder"));
        let ro = tmp.join("read-only");
        std::fs::create_dir_all(&ro).unwrap();
        std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o555)).unwrap();
        assert!(ws.set(Some(ro.to_str().unwrap())).unwrap_err().contains("read-only"));
        std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o755)).unwrap();

        // The drive goes away: the view and the next job say so, and the job works on the Mac.
        let unplugged = tmp.join("unplugged");
        std::fs::create_dir_all(&unplugged).unwrap();
        ws.set(Some(unplugged.to_str().unwrap())).unwrap();
        std::fs::remove_dir_all(&unplugged).unwrap();
        let v = ws.view();
        assert!(!v.available && v.free.is_none());
        let note = v.note.unwrap();
        assert!(note.contains("isn't there") && note.ends_with("Big imports work on this Mac until it's back."), "{note}");
        let p = ws.place();
        assert!(!p.on_working_space && p.root == root && p.note.unwrap().ends_with("This import works on this Mac instead."));

        assert_eq!(ws.set(None).unwrap().path, None);
        assert!(!root.join("working-space.json").exists());
        let j = serde_json::to_value(ws.view()).unwrap();
        assert!(j["path"].is_null() && j["note"].is_null() && j["floor"] == 10e9);
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
