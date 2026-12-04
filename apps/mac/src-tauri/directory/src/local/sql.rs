//! SQL helpers shared by the Directory's steps (src/engine/directory/duck.ts): literals, the newest row per key,
//! partitioned writes with memory that doesn't grow with the number of partitions, progress for long statements, and
//! the text clean-up macros shared by the import and the search.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{Map, Value};

use super::duckdb::{Duck, DuckConn};

/// A SQL string literal.
pub fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// A path as a SQL string literal.
pub fn lit_path(p: &Path) -> String {
    lit(&p.to_string_lossy())
}

/// The newest row per `key` (highest `seq`) of a relation of change rows (people, search rows or companies deltas).
/// A semi join to the small (key, max seq) list, not a window over whole rows.
pub fn latest_per_key(rel: &str, key: &str) -> String {
    format!("(select d.* from {rel} d semi join (select {key} as k, max(seq) as s from {rel} group by {key}) m on m.k = d.{key} and m.s = d.seq)")
}

const PARTITION_BUDGET_BYTES: f64 = 512.0 * 1024.0 * 1024.0;

/// Before a partitioned write: keeps the rows DuckDB holds per thread and partition within about 512 MB in all
/// (partitions x threads x threshold x row bytes), whatever the size. Small writes keep the full threshold.
pub fn partition_budget_sql(partitions: u64, threads: u64, row_bytes: u64, rows: Option<u64>) -> String {
    let allowed = (PARTITION_BUDGET_BYTES / row_bytes.max(1) as f64).floor();
    let per = match rows {
        Some(r) if (r as f64) <= allowed => 50_000,
        _ => ((allowed / (partitions * threads).max(1) as f64).floor() as u64).clamp(512, 50_000),
    };
    format!("set partitioned_write_flush_threshold = {per}")
}

/// At most this many partitions are written by one statement (wider writes slowed down sharply with size).
pub const MAX_PARTITIONS_PER_WRITE: u64 = 16;

/// A partitioned COPY (see `partitioned_copy`).
pub struct PartitionedCopy<'a> {
    pub select: String,
    /// An integer expression column of `select` (kept in the output as the folder name, like PARTITION_BY).
    pub col: String,
    /// The number of partitions expected (values base..base+n-1).
    pub n: u64,
    pub out: &'a Path,
    pub tmp: std::path::PathBuf,
    /// The COPY options (format, compression, filename pattern...).
    pub options: String,
    pub threads: u64,
    /// About how big a row is in memory (index keys ~64, people ~350).
    pub row_bytes: u64,
    pub rows: Option<u64>,
    /// The first value of `col` (inner levels of the split).
    pub base: i64,
    /// Split the groups this many at a time, each on a connection of its own (each holds one partition budget).
    pub parallel: Option<(&'a Duck, usize)>,
    /// The COPY options of the groups' own files (read once, then removed).
    pub group_options: String,
}

impl<'a> PartitionedCopy<'a> {
    pub fn new(select: impl Into<String>, col: impl Into<String>, n: u64, out: &'a Path, tmp: impl Into<std::path::PathBuf>, options: impl Into<String>) -> Self {
        PartitionedCopy { select: select.into(), col: col.into(), n, out, tmp: tmp.into(), options: options.into(), threads: 8, row_bytes: 350, rows: None, base: 0, parallel: None, group_options: "format parquet, compression zstd, row_group_size 100000".into() }
    }
}

/// COPY ... PARTITION_BY (col) with memory that doesn't grow with the number of partitions: up to 16 partitions are
/// written directly; more are first split into up to 16 groups of neighbouring values, and each group is split the same
/// way in turn. `run` runs the big statements (a caller's progress wrapper); `on_pass(done, total)` is called as
/// top-level groups finish.
pub fn partitioned_copy(
    c: &DuckConn,
    o: &PartitionedCopy,
    run: &mut dyn FnMut(&str) -> Result<(), String>,
    on_pass: &mut dyn FnMut(usize, usize),
) -> Result<(), String> {
    std::fs::create_dir_all(o.out).map_err(|e| e.to_string())?;
    if o.n <= MAX_PARTITIONS_PER_WRITE {
        c.run(&partition_budget_sql(o.n, o.threads, o.row_bytes, o.rows))?;
        return run(&format!("copy ({}) to {} ({}, partition_by ({}), overwrite_or_ignore true)", o.select, lit_path(o.out), o.options, o.col));
    }
    let per = o.n.div_ceil(MAX_PARTITIONS_PER_WRITE);
    let _ = std::fs::remove_dir_all(&o.tmp);
    c.run(&partition_budget_sql(MAX_PARTITIONS_PER_WRITE, o.threads, o.row_bytes, o.rows))?;
    run(&format!(
        "copy (select *, (({}) - {}) // {per} as pgroup from ({})) to {} ({}, partition_by (pgroup))",
        o.col,
        o.base,
        o.select,
        lit_path(&o.tmp),
        o.group_options
    ))?;
    let mut groups: Vec<String> = std::fs::read_dir(&o.tmp)
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|d| d.starts_with("pgroup=")).collect())
        .unwrap_or_default();
    groups.sort();
    let total = groups.len();
    let split = |c: &DuckConn, gname: &str| -> Result<(), String> {
        let g: i64 = gname["pgroup=".len()..].parse().unwrap_or(0);
        let files = lit(&format!("{}/{gname}/*.parquet", o.tmp.to_string_lossy()));
        let cnt = c.rows(&format!("select coalesce(sum(num_rows), 0)::bigint as n from parquet_file_metadata({files})"), &[])?;
        let n = cnt.first().and_then(|r| r.get("n")).and_then(Value::as_u64);
        let inner = PartitionedCopy {
            select: format!("select * from read_parquet({files}, hive_partitioning = false)"),
            col: o.col.clone(),
            n: per,
            out: o.out,
            tmp: format!("{}-{g}", o.tmp.to_string_lossy()).into(),
            options: o.options.clone(),
            threads: o.threads,
            row_bytes: o.row_bytes,
            rows: n,
            base: o.base + g * per as i64,
            parallel: None,
            group_options: o.group_options.clone(),
        };
        partitioned_copy(c, &inner, &mut |s| c.run(s), &mut |_, _| {})?;
        let _ = std::fs::remove_dir_all(o.tmp.join(gname));
        Ok(())
    };
    match o.parallel {
        Some((duck, workers)) if workers > 1 => {
            let mut done = 0;
            in_parallel(duck, workers, total, None, &|w, i| split(w, &groups[i]), &mut |_| {
                done += 1;
                on_pass(done, total);
            })?;
        }
        _ => {
            for (i, gname) in groups.iter().enumerate() {
                split(c, gname)?;
                on_pass(i + 1, total);
            }
        }
    }
    let _ = std::fs::remove_dir_all(&o.tmp);
    Ok(())
}

/// Runs `job(conn, i)` for i in 0..n on up to `workers` connections of their own, calling `done(i)` (on this thread) as
/// each finishes. With `weights` (each job's size, and a budget), a job waits until the running ones leave room for it
/// (one runs alone when it is bigger than the budget). Stops handing out work at the first error, and returns it once
/// the running jobs are done.
pub fn in_parallel(
    duck: &Duck,
    workers: usize,
    n: usize,
    weights: Option<(&[u64], u64)>,
    job: &(dyn Fn(&DuckConn, usize) -> Result<(), String> + Sync),
    done: &mut dyn FnMut(usize),
) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    let failed = AtomicBool::new(false);
    let running = (std::sync::Mutex::new(0u64), std::sync::Condvar::new());
    let (tx, rx) = std::sync::mpsc::channel::<Result<usize, String>>();
    std::thread::scope(|s| {
        for _ in 0..workers.clamp(1, n.max(1)) {
            let tx = tx.clone();
            let (next, failed, running) = (&next, &failed, &running);
            s.spawn(move || {
                // As the callers run write_version: the splits have no order of their own, and each sort says its own.
                let conn = match duck.connect().and_then(|c| c.run("set preserve_insertion_order = false").map(|_| c)) {
                    Ok(c) => c,
                    Err(e) => {
                        failed.store(true, Ordering::SeqCst);
                        let _ = tx.send(Err(e));
                        return;
                    }
                };
                while !failed.load(Ordering::SeqCst) {
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= n {
                        break;
                    }
                    let w = weights.map_or(0, |(ws, _)| ws[i]);
                    if let Some((_, budget)) = weights {
                        let mut held = running.0.lock().unwrap();
                        while *held > 0 && *held + w > budget && !failed.load(Ordering::SeqCst) {
                            held = running.1.wait(held).unwrap();
                        }
                        if failed.load(Ordering::SeqCst) {
                            break;
                        }
                        *held += w;
                    }
                    let r = job(&conn, i).map(|_| i);
                    if weights.is_some() {
                        *running.0.lock().unwrap() -= w;
                        running.1.notify_all();
                    }
                    if r.is_err() {
                        failed.store(true, Ordering::SeqCst);
                        running.1.notify_all();
                    }
                    let _ = tx.send(r);
                }
            });
        }
        drop(tx);
        let mut first_err = None;
        for r in rx {
            match r {
                Ok(i) => done(i),
                Err(e) => first_err = first_err.or(Some(e)),
            }
        }
        first_err.map_or(Ok(()), Err)
    })
}

/// DuckDB's estimate for a running statement.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct QueryProgress {
    pub percent: Option<f64>,
    pub rows: u64,
    pub total: u64,
}

/// Runs a long statement and calls `on_progress` about every `every` with DuckDB's own estimate, so a 300M-row step
/// still moves a progress bar. `should_stop` lets the caller stop it (the statement then fails with an interrupt error).
pub fn run_with_progress(
    c: &DuckConn,
    sql: &str,
    on_progress: &(dyn Fn(QueryProgress) + Sync),
    every: Duration,
    should_stop: Option<&(dyn Fn() -> bool + Sync)>,
) -> Result<(), String> {
    let handle = c.handle();
    let done = AtomicBool::new(false);
    std::thread::scope(|s| {
        let watcher = s.spawn(|| {
            while !done.load(Ordering::SeqCst) {
                std::thread::park_timeout(every);
                if done.load(Ordering::SeqCst) {
                    break;
                }
                if should_stop.is_some_and(|f| f()) {
                    handle.interrupt();
                    continue;
                }
                let (p, rows, total) = handle.progress();
                on_progress(QueryProgress { percent: (p >= 0.0).then_some(p), rows, total });
            }
        });
        let out = c.run(sql);
        done.store(true, Ordering::SeqCst);
        // Wake the watcher now: the scope waits for it, and a parked watcher held every statement up to `every` longer
        // (the import's 48 merge batches of about 0.5 s each took 35-49 s instead of 25 s at 0.5 s).
        watcher.thread().unpark();
        out
    })
}

/// A number from a row (DuckDB gives BIGINT as a number when it fits, HUGEINT as text).
pub fn num(row: &Map<String, Value>, key: &str) -> f64 {
    match row.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        _ => 0.0,
    }
}

/// The first row's number (counts).
pub fn first_num(rows: &[Map<String, Value>], key: &str) -> f64 {
    rows.first().map(|r| num(r, key)).unwrap_or(0.0)
}

const WS: &str = r"[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";
const WS_INNER: &str = r"\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";
const EMAIL_RE: &str = r"[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)";
const DOMAIN_RE: &str = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}";

/// Text clean-up shared by the import and the search, kept identical to packages/leads/src/directory.ts.
pub fn macros() -> &'static str {
    static M: OnceLock<String> = OnceLock::new();
    M.get_or_init(|| {
        let t = r#"
create or replace macro jtrim(s) as regexp_replace(s, '^@WS@+|@WS@+$', '', 'g');
create or replace macro field(s) as nullif(jtrim(s), '');
create or replace macro cut(s, n) as nullif(left(trim(regexp_replace(s, '@WS@+', ' ', 'g')), n), '');

create or replace macro email_pick(raw) as lower(regexp_replace(jtrim(list_filter(regexp_split_to_array(regexp_replace(raw, '^mailto:', '', 'i'), '[;,@WSI@]+'), x -> contains(x, '@'))[1]), '^<|>$', '', 'g'));
create or replace macro email_ok(e) as case when length(e) <= 254 and regexp_full_match(e, '@EMAIL@') and length(split_part(e, '@', 1)) <= 64 then e end;
create or replace macro norm_email(raw) as email_ok(email_pick(raw));

create or replace macro domain_pick(raw) as regexp_replace(regexp_replace(regexp_extract(regexp_replace(regexp_replace(lower(jtrim(raw)), '^[a-z][a-z0-9+.-]*://', ''), '^[^@/]*@', ''), '^[^/?#:@WSI@]*'), '^www\d?\.', ''), '\.$', '');
create or replace macro domain_ok(d) as case when length(d) <= 253 and regexp_full_match(d, '@DOMAIN@') then d end;
create or replace macro domain_from(raw) as domain_ok(domain_pick(raw));

create or replace macro url_of(t) as case when regexp_matches(t, '^https?://', 'i') then t else 'https://' || t end;
create or replace macro url_rest(u) as regexp_replace(u, '^[a-zA-Z][a-zA-Z0-9+.-]*://', '');
create or replace macro url_host(u) as lower(regexp_replace(regexp_replace(regexp_extract(url_rest(u), '^[^/?#]*'), '^.*@', ''), ':\d*$', ''));
create or replace macro url_path(u) as regexp_extract(url_rest(u), '^[^/?#]*(/[^?#]*)?', 1);
create or replace macro norm_website(raw) as case when domain_from(raw) is not null then left(
  (case when regexp_matches(jtrim(raw), '^http://', 'i') then 'http' else 'https' end) || '://' || url_host(url_of(jtrim(raw)))
  || (case when url_path(url_of(jtrim(raw))) in ('', '/') then '' else url_path(url_of(jtrim(raw))) end), 300) end;

create or replace macro phone_t(raw) as regexp_replace(jtrim(raw), '\s*(?:ext\.?|x|#)\s*\d+$', '', 'i');
create or replace macro phone_d1(plus, d) as case when not plus and starts_with(d, '00') then substr(d, 3) else d end;
create or replace macro phone_p1(plus, d) as plus or starts_with(d, '00');
create or replace macro phone_p2(p1, d1, cc) as p1 or (cc in ('US', 'CA') and (length(d1) = 10 or (length(d1) = 11 and starts_with(d1, '1'))));
create or replace macro phone_d2(p1, d1, cc) as case when not p1 and cc in ('US', 'CA') and length(d1) = 10 then '1' || d1 else d1 end;
create or replace macro phone_fin(p, d) as case when length(d) between 6 and 15 then (case when p then '+' || d else d end) end;
create or replace macro phone_x(plus, d, cc) as phone_fin(phone_p2(phone_p1(plus, d), phone_d1(plus, d), cc), phone_d2(phone_p1(plus, d), phone_d1(plus, d), cc));
create or replace macro norm_phone(raw, cc) as case when raw is not null then phone_x(starts_with(phone_t(raw), '+'), regexp_replace(phone_t(raw), '\D', '', 'g'), cc) end;

create or replace macro li_slug(raw) as lower(try(url_decode(regexp_extract(url_path(url_of(jtrim(raw))), '^/[iI][nN]/([^/?#]+)', 1))));
create or replace macro norm_linkedin(raw) as case when raw is not null
  and regexp_full_match(url_host(url_of(jtrim(raw))), '(?:.*\.)?linkedin\.com')
  and length(li_slug(raw)) between 2 and 100 and regexp_full_match(li_slug(raw), '[\p{L}\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug(raw) end;

create or replace macro name_part(s) as regexp_replace(lower(replace(replace(replace(replace(replace(replace(replace(strip_accents(s), 'ß', 'ss'), 'æ', 'ae'), 'Æ', 'ae'), 'ø', 'o'), 'Ø', 'o'), 'ł', 'l'), 'Ł', 'l')), '[^a-z]', '', 'g');
create or replace macro name_clean(nm) as trim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(nm, '\s*\([^)]*\)', '', 'g'), ',\s*(jr|sr)\.?\b', '', 'i'), ',.*$', ''), '\s+', ' ', 'g'));
create or replace macro name_bare(w) as regexp_replace(lower(w), '\.$', '');
create or replace macro name_words(nm) as list_filter(string_split(name_clean(nm), ' '), w -> w <> '' and not list_contains(['dr', 'mr', 'mrs', 'ms', 'miss', 'mx', 'prof', 'professor', 'sir', 'dame', 'rev', 'gov', 'sen', 'rep', 'hon', 'col', 'gen', 'lt', 'ret', 'capt', 'cpt', 'maj', 'sgt', 'adm', 'cmdr', 'fr', 'judge', 'amb'], name_bare(w)));
-- Drops trailing "Jr", "III"... but keeps at least one word. Takes a column, not an expression: macros repeat their arguments.
create or replace macro name_pop(ws) as ws[1:greatest(coalesce(list_max(list_transform(ws, (w, i) -> case when list_contains(['jr', 'sr', 'ii', 'iii', 'iv'], name_bare(w)) then 0 else i end)), 0), least(len(ws), 1))];
create or replace macro name_kept(ws) as list_filter(ws, (w, i) -> i = 1 or i = len(ws) or not regexp_full_match(w, '\p{Lu}\.?'));
create or replace macro split_first(k) as case when len(k) > 0 and name_part(k[1]) <> '' then k[1] end;
create or replace macro split_last(k) as case when len(k) > 1 and name_part(k[1]) <> '' and name_part(k[-1]) <> '' then k[-1] end;

create or replace macro tld_of(d) as lower(regexp_extract(d, '\.([^.]*)$', 1));
create or replace macro mask_email(e) as case when e is null or strpos(e, '@') < 2 then null else left(e, 1) || '•••@' || split_part(e, '@', 2) end;
"#;
        t.replace("@WSI@", WS_INNER).replace("@WS@", WS).replace("@EMAIL@", EMAIL_RE).replace("@DOMAIN@", DOMAIN_RE)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_watcher_never_holds_a_statement_up() {
        // A quick statement returns at once, not after the next progress tick (the watcher used to sleep it out).
        let (_d, duck) = super::super::testkit::test_duck("progress-watch");
        let c = duck.connect().unwrap();
        let ticks = std::sync::atomic::AtomicUsize::new(0);
        let t = std::time::Instant::now();
        for _ in 0..5 {
            run_with_progress(&c, "select 42", &|_| { ticks.fetch_add(1, Ordering::SeqCst); }, Duration::from_secs(5), Some(&|| false)).unwrap();
        }
        assert!(t.elapsed() < Duration::from_secs(2), "5 quick statements took {:?}", t.elapsed());
        assert_eq!(ticks.load(Ordering::SeqCst), 0);
        // A long one still reports progress.
        run_with_progress(&c, "select count(*) from range(600000000) a, range(2) b", &|_| { ticks.fetch_add(1, Ordering::SeqCst); }, Duration::from_millis(20), None).unwrap();
        assert!(ticks.load(Ordering::SeqCst) > 0);
    }

    #[test]
    fn literals_and_budgets() {
        assert_eq!(lit("o'neil"), "'o''neil'");
        assert_eq!(partition_budget_sql(32, 8, 350, None), "set partitioned_write_flush_threshold = 5991");
        assert_eq!(partition_budget_sql(32, 8, 350, Some(10)), "set partitioned_write_flush_threshold = 50000");
        assert_eq!(partition_budget_sql(10_000, 16, 350, None), "set partitioned_write_flush_threshold = 512");
        assert!(macros().contains(r"regexp_replace(s, '^[\s\x{00A0}"));
        assert!(!macros().contains('@') || !macros().contains("@WS"));
    }
}
