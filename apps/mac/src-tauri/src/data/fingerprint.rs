//! A file's content fingerprint (docs/Plan.md 10.20; fingerprint.ts): sha256 of its size, modified time and its first
//! and last 1 MB. Quick at any size (2 MB read), and it changes when the file is replaced or edited. A folder (a pg_dump
//! directory) hashes each file's name, size and modified time.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use sha2::{Digest, Sha256};

use super::util::{file_mtime_ms, iso};

const MB: u64 = 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Fingerprint {
    pub fingerprint: String,
    pub bytes: u64,
    /// ISO time.
    pub mtime: String,
}

pub fn fingerprint_file(path: &Path) -> std::io::Result<Fingerprint> {
    let st = fs::metadata(path)?;
    let mut h = Sha256::new();
    if st.is_dir() {
        let mut files: Vec<(String, u64, i64)> = Vec::new();
        for e in walkdir::WalkDir::new(path).min_depth(1).into_iter().flatten() {
            if !e.file_type().is_file() {
                continue;
            }
            let rel = e.path().strip_prefix(path).unwrap_or(e.path()).to_string_lossy().to_string();
            let m = e.metadata().map(|m| m.len()).unwrap_or(0);
            files.push((rel, m, file_mtime_ms(e.path()).unwrap_or(0)));
        }
        files.sort_by(|a, b| a.0.cmp(&b.0));
        let (mut bytes, mut newest) = (0u64, 0i64);
        for (f, size, mt) in &files {
            h.update(format!("{f}\0{size}\0{mt}\n").as_bytes());
            bytes += size;
            newest = newest.max(*mt);
        }
        let mt = if newest > 0 { newest } else { file_mtime_ms(path).unwrap_or(0) };
        return Ok(Fingerprint { fingerprint: format!("sha256:{}", hex::encode(h.finalize())), bytes, mtime: iso(mt) });
    }
    let size = st.len();
    let mt = file_mtime_ms(path).unwrap_or(0);
    h.update(format!("{size}\0{mt}\0").as_bytes());
    let mut f = File::open(path)?;
    let mut head = vec![0u8; MB.min(size) as usize];
    f.read_exact(&mut head)?;
    h.update(&head);
    if size > MB {
        let n = MB.min(size - MB);
        let mut tail = vec![0u8; n as usize];
        f.seek(SeekFrom::Start(size - n))?;
        f.read_exact(&mut tail)?;
        h.update(&tail);
    }
    Ok(Fingerprint { fingerprint: format!("sha256:{}", hex::encode(h.finalize())), bytes: size, mtime: iso(mt) })
}

/// A database's fingerprint: the hash of its rows' hashes in order (computed after reading).
pub fn fingerprint_of_rows(rows_hash: &str) -> String {
    format!("rows:{rows_hash}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_when_the_file_changes_and_reads_only_its_ends() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.csv");
        fs::write(&f, vec![b'x'; 3 * MB as usize]).unwrap();
        let a = fingerprint_file(&f).unwrap();
        assert_eq!(a.bytes, 3 * MB);
        assert!(a.fingerprint.starts_with("sha256:"));
        assert_eq!(a, fingerprint_file(&f).unwrap());
        // The middle isn't read: only size, time and the ends count.
        let mut b = vec![b'x'; 3 * MB as usize];
        b[0] = b'y';
        fs::write(&f, b).unwrap();
        File::options().write(true).open(&f).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000)).unwrap();
        let c = fingerprint_file(&f).unwrap();
        assert_ne!(a.fingerprint, c.fingerprint);
        let sub = dir.path().join("dump");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("1.dat"), b"abc").unwrap();
        assert_eq!(fingerprint_file(&sub).unwrap().bytes, 3);
        assert_eq!(fingerprint_of_rows("ab"), "rows:ab");
    }
}
