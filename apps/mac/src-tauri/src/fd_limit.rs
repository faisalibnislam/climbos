//! The open-file limit. macOS starts an app at 256 open files; climbOS keeps the keyword index's segment files open
//! (about 130) and DuckDB opens a file per Parquet file it reads (a Directory version has a folder per country), so a
//! large import reached the limit and link ranks failed with "Too many open files" (2026-12-04).

/// The soft limit asked for: macOS's per-process ceiling for setrlimit (OPEN_MAX).
pub const WANT: u64 = 10_240;

/// Raises the soft open-file limit to WANT (or the hard limit, if lower). Returns the limit now in force.
pub fn raise() -> Option<u64> {
    // SAFETY: getrlimit/setrlimit read and fill the struct they are given.
    unsafe {
        let mut r: libc::rlimit = std::mem::zeroed();
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut r) != 0 {
            return None;
        }
        let want = (WANT as libc::rlim_t).min(r.rlim_max);
        if r.rlim_cur < want {
            let next = libc::rlimit { rlim_cur: want, rlim_max: r.rlim_max };
            if libc::setrlimit(libc::RLIMIT_NOFILE, &next) == 0 {
                r.rlim_cur = want;
            }
        }
        Some(r.rlim_cur as u64)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_open_file_limit_is_raised() {
        let now = super::raise().unwrap();
        assert!(now >= 1024, "{now}");
        // Again changes nothing.
        assert_eq!(super::raise(), Some(now));
    }
}
