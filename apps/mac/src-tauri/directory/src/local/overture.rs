//! Overture Maps Places for Find in the Mac app (src/engine/directory/overture.ts; apps/worker/src/overture.ts on
//! servers): the same SQL on DuckDB, in a small database of its own with httpfs reading Overture's public S3 bucket.
//! Opened on the first query, at most `max_parallel` queries at once, each with a time limit.

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Map, Value};

use crate::engine::Db;

pub struct OvertureOptions {
    pub memory_limit: String,
    pub threads: u64,
    pub max_parallel: usize,
}

impl Default for OvertureOptions {
    fn default() -> Self {
        OvertureOptions { memory_limit: "192MB".into(), threads: 2, max_parallel: 2 }
    }
}

/// makeRustOvertureQuery(): query(sql, timeout) gives the rows as objects.
pub struct OvertureQuery {
    opts: OvertureOptions,
    db: Mutex<Option<Arc<Db>>>,
    active: Mutex<usize>,
    freed: Condvar,
}

impl OvertureQuery {
    pub fn new(opts: OvertureOptions) -> OvertureQuery {
        OvertureQuery { opts, db: Mutex::new(None), active: Mutex::new(0), freed: Condvar::new() }
    }

    fn open(&self) -> Result<Arc<Db>, String> {
        let mut slot = self.db.lock().unwrap();
        if let Some(db) = &*slot {
            return Ok(db.clone());
        }
        let db = Db::open(&[("memory_limit".into(), self.opts.memory_limit.clone()), ("threads".into(), self.opts.threads.to_string())])?;
        let c = db.connect()?;
        c.run("INSTALL httpfs; LOAD httpfs;")?;
        c.run("SET GLOBAL s3_region = 'us-west-2'; SET GLOBAL parquet_metadata_cache = true; SET GLOBAL enable_http_metadata_cache = true; SET GLOBAL preserve_insertion_order = false;")?;
        drop(c);
        let db = Arc::new(db);
        *slot = Some(db.clone());
        Ok(db)
    }

    /// Runs one query, stopped after `timeout` (counted from the call, waiting included).
    pub fn query(&self, sql: &str, timeout: Duration) -> Result<Vec<Map<String, Value>>, String> {
        let deadline = Instant::now() + timeout;
        let db = self.open()?;
        {
            let mut active = self.active.lock().unwrap();
            while *active >= self.opts.max_parallel.max(1) {
                active = self.freed.wait(active).unwrap();
            }
            *active += 1;
        }
        let out = Self::run(&db, sql, deadline, timeout);
        *self.active.lock().unwrap() -= 1;
        self.freed.notify_one();
        out
    }

    fn run(db: &Db, sql: &str, deadline: Instant, timeout: Duration) -> Result<Vec<Map<String, Value>>, String> {
        let conn = db.connect()?;
        let handle = conn.handle();
        // (finished, timed out): the timer only interrupts a statement still running on a connection still open.
        let state = Arc::new((Mutex::new((false, false)), Condvar::new()));
        let timer = {
            let state = state.clone();
            std::thread::spawn(move || {
                let (lock, cv) = &*state;
                let mut st = lock.lock().unwrap();
                while !st.0 {
                    let now = Instant::now();
                    if now >= deadline {
                        st.1 = true;
                        handle.interrupt();
                        return;
                    }
                    st = cv.wait_timeout(st, deadline - now).unwrap().0;
                }
            })
        };
        let got = conn.read(sql, &[]);
        let timed_out = {
            let (lock, cv) = &*state;
            let mut st = lock.lock().unwrap();
            st.0 = true;
            cv.notify_all();
            st.1
        };
        let _ = timer.join();
        drop(conn);
        if timed_out {
            return Err(format!("Overture query took longer than {} s", (timeout.as_secs_f64()).round() as u64));
        }
        Ok(got?.objects())
    }

    /// Closes the database (the next query opens it again).
    pub fn close(&self) {
        *self.db.lock().unwrap() = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_queries_a_few_at_a_time_and_stops_slow_ones() {
        // No httpfs download in tests: the setup step is what touches the network, so this checks the parts after it.
        let q = OvertureQuery::new(OvertureOptions::default());
        let db = Db::open(&[("threads".into(), "1".into())]).unwrap();
        *q.db.lock().unwrap() = Some(Arc::new(db));
        let rows = q.query("select 42 as n, 'x' as s", Duration::from_secs(10)).unwrap();
        assert_eq!(rows[0]["n"], 42);
        assert_eq!(rows[0]["s"], "x");
        let slow = q.query("select count(*) from range(100000000000) a", Duration::from_millis(300)).unwrap_err();
        assert_eq!(slow, "Overture query took longer than 0 s");
        assert_eq!(*q.active.lock().unwrap(), 0);
        q.close();
        assert!(q.db.lock().unwrap().is_none());
    }
}
